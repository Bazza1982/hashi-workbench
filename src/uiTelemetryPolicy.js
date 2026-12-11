export const UI_SLOW_FETCH_THRESHOLD_MS = 1_000;
export const UI_SLOW_EVENT_DELAY_THRESHOLD_MS = 250;

/**
 * Per-request network tracing is a diagnostic, not routine evidence: one live
 * day of it wrote ~300 MB. It stays off unless an operator turns it on for the
 * browser profile they are debugging. Failures, slow requests and cancelled
 * requests are unaffected — those stay visible either way.
 */
export const UI_NETWORK_DIAGNOSTICS_STORAGE_KEY = 'workbench-ui-network-diagnostics';

export function uiNetworkDetailEnabled(environment = globalThis) {
  try {
    return String(environment?.localStorage?.getItem?.(UI_NETWORK_DIAGNOSTICS_STORAGE_KEY) || '') === 'on';
  } catch {
    return false;
  }
}

function finiteDuration(value) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration >= 0 ? duration : 0;
}

export function fetchTelemetryMode({
  status = 0,
  durationMs = 0,
  interactionId = null,
  failed = false,
  networkDetail = false,
} = {}) {
  if (failed || Number(status) >= 400) return 'detail';
  if (finiteDuration(durationMs) >= UI_SLOW_FETCH_THRESHOLD_MS) return 'detail';
  return networkDetail && interactionId ? 'detail' : 'summary';
}

export function eventDelayTelemetryMode(durationMs) {
  return finiteDuration(durationMs) >= UI_SLOW_EVENT_DELAY_THRESHOLD_MS
    ? 'detail'
    : 'summary';
}

export function routineNetworkPath(value) {
  const path = String(value || '').slice(0, 200);
  return path
    .replace(/^\/api\/transcript\/[^/]+\/poll$/u, '/api/transcript/:agent/poll')
    .replace(/^\/api\/agents\/[^/]+\/(activity|overview)$/u, '/api/agents/:agent/$1')
    .replace(/^\/api\/frontend\/sessions\/[^/]+\/feed$/u, '/api/frontend/sessions/:session/feed')
    .replace(/^\/api\/runtime\/reboot\/operations\/[^/]+$/u, '/api/runtime/reboot/operations/:operation');
}

function percentile(sorted, ratio) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index];
}

export function summarizeTimingSamples(values = []) {
  const samples = values.map(finiteDuration).sort((left, right) => left - right);
  if (!samples.length) {
    return {
      sample_count: 0,
      duration_min_ms: 0,
      duration_p50_ms: 0,
      duration_p95_ms: 0,
      duration_max_ms: 0,
      duration_mean_ms: 0,
    };
  }
  const sum = samples.reduce((total, value) => total + value, 0);
  return {
    sample_count: samples.length,
    duration_min_ms: samples[0],
    duration_p50_ms: percentile(samples, 0.5),
    duration_p95_ms: percentile(samples, 0.95),
    duration_max_ms: samples.at(-1),
    duration_mean_ms: sum / samples.length,
  };
}

// A probe that reached this many transport phases without an outcome of its
// own is routine cadence; the phases that carry a verdict are judged below.
const ROUTE_PROBE_OUTCOME_PHASES = new Set([
  'response_headers', 'response_body_started', 'response_body_completed', 'request_completed',
]);

/**
 * Which route-probe phase, if any, is routine enough to fold into a bucket.
 * Phases that carry an outcome need a positively observed success, so a
 * network rejection (no status) or a 200 the caller then rejected keeps its own
 * row with its error code, request id and level.
 */
function routineRouteProbePhase(event, details = {}) {
  if (!event.startsWith('call.transport.') || details.operation !== 'route') return null;
  const phase = event.slice('call.transport.'.length);
  if (phase === 'request_started') return phase;
  if (!ROUTE_PROBE_OUTCOME_PHASES.has(phase)) return null;
  const status = Number(details.status);
  return Number.isFinite(status) && status > 0 && status < 400 ? phase : null;
}

/** Collapse only routine, repeatable events. Exceptional decisions remain individual evidence. */
export function uiEventSummaryDescriptor(event, details = {}, { networkDetail = false } = {}) {
  if (event === 'network.fetch_cancelled' || event === 'network.body_cancelled') {
    return { event: `${event}_summary`, dimensions: {
      path: String(details.path || '').slice(0, 200),
      reason: String(details.reason || ''),
    }, durationMs: finiteDuration(details.duration_ms) };
  }
  if (event === 'call.transport.route_unavailable') {
    return { event: 'call.transport.route_unavailable_summary',
      dimensions: { operation: 'route', status: 409, error_code: 'call_target_unavailable' },
      durationMs: finiteDuration(details.duration_ms) };
  }
  // Live-call route probes run on a fixed cadence and write transport phases
  // per probe. Once a probe reaches a routine phase the row is routine
  // evidence: one bucket per phase keeps its count and timing. Failures, slow
  // probes and an operator's per-request diagnostic stay individual.
  //
  // A failed probe has no HTTP status at all, and a 200 whose body the caller
  // rejects is not a success either. Reading a missing status as 0 made both
  // look routine, which folded the error code, the request id and the error
  // level into an info-level bucket. Only a positively observed success may be
  // folded; everything else keeps its original row.
  const routeProbePhase = routineRouteProbePhase(event, details);
  if (routeProbePhase && !networkDetail
      && finiteDuration(details.duration_ms) < UI_SLOW_FETCH_THRESHOLD_MS) {
    return { event: 'call.transport.route_probe_summary', dimensions: {
      phase: routeProbePhase,
      operation: 'route',
    }, durationMs: finiteDuration(details.duration_ms) };
  }
  // Each poller announces its own pause/resume on visibility and focus churn.
  // The start/stop itself is not per-instance evidence; the poll's outcome
  // still lands as poll_completed / poll_waiting.
  if (event === 'refresh.poll_paused' || event === 'refresh.poll_resumed') {
    return { event: `${event}_summary`, dimensions: {
      poller: String(details.poller || '').slice(0, 40),
      receive_in_background: details.receive_in_background === true,
      hidden: details.hidden === true,
      in_flight: details.in_flight === true,
    } };
  }
  if (['network.queue_waiting', 'network.queue_dispatched', 'network.priority_completed', 'network.body_completed',
    'refresh.poll_completed'].includes(event)
      && Number(details.duration_ms || 0) < UI_SLOW_FETCH_THRESHOLD_MS
      && Number(details.blocking_duration_ms || 0) < UI_SLOW_FETCH_THRESHOLD_MS
      && Number(details.queue_wait_ms || 0) < UI_SLOW_FETCH_THRESHOLD_MS
      && Number(details.request_to_parsed_ms || 0) < UI_SLOW_FETCH_THRESHOLD_MS
      && Number(details.status || 0) < 400
      // A data-carrying poll is still a routine poll. Only an operator who has
      // switched per-request network diagnostics on needs it row by row; by
      // default the payload fact survives as a dimension plus the bucket count,
      // instead of one journal row per poll.
      && !(details.has_payload_items === true && networkDetail === true)) {
    return { event: `${event}_summary`, dimensions: {
      path: details.priority === 'background' ? routineNetworkPath(details.path) : String(details.path || '').slice(0, 200),
      priority: String(details.priority || ''), poller: String(details.poller || ''),
      hidden: details.hidden === true,
      page_hidden: details.page_hidden === true,
      frozen: details.frozen === true,
      receive_in_background: details.receive_in_background === true,
      resumed: details.resumed === true,
      status: Number(details.status || 0),
      payload: details.has_payload_items === true ? 'items' : 'empty',
    }, durationMs: finiteDuration(details.duration_ms) };
  }
  if (event === 'performance.long_task'
      && eventDelayTelemetryMode(details.duration_ms) === 'summary') {
    return {
      event: 'performance.long_task_summary',
      dimensions: { entry_type: String(details.entry_type || 'longtask').slice(0, 40) },
      durationMs: finiteDuration(details.duration_ms),
    };
  }
  if (event === 'transcript.decoded'
      && Number(details.source_message_count) === 0
      && Number(details.normalized_message_count) === 0) {
    return {
      event: 'transcript.decoded_summary',
      dimensions: { source_message_count: 0, normalized_message_count: 0 },
    };
  }
  if (event === 'transcript.merge_decision'
      && ['message_appended', 'message_replaced'].includes(details.decision)) {
    return {
      event: 'transcript.merge_decision_summary',
      dimensions: {
        decision: String(details.decision),
        role: String(details.role || '').slice(0, 40),
        channel: String(details.channel || '').slice(0, 40),
      },
    };
  }
  if (event === 'transcript.merge_completed') {
    return {
      event: 'transcript.merge_completed_summary',
      dimensions: {},
      durationMs: finiteDuration(details.duration_ms),
    };
  }
  if (event === 'connection.cache_updated') {
    return {
      event: 'connection.cache_updated_summary',
      dimensions: {
        path: String(details.path || '').slice(0, 200),
        status: Number(details.status || 0),
      },
    };
  }
  return null;
}
