// Content-free timing evidence. Observers cannot change request or render outcomes.
let observer = null;
let operationSequence = 0;
const networkContexts = new WeakMap();
const payloadContexts = new WeakMap();
const stateContexts = new WeakMap();

export const diagnosticNow = () => globalThis.performance?.now?.() ?? Date.now();

export function setRefreshDiagnosticObserver(next) {
  observer = next;
  return () => { if (observer === next) observer = null; };
}

export function observeRefresh(event, details = {}) {
  if (details.path === '/api/chat/unread-state/telemetry' || details.path === '/api/debug/ui-event') return;
  try { observer?.(event, details); } catch { /* Diagnostics never own product work. */ }
}

export function createNetworkDiagnostic(input, init, priority) {
  let path = '';
  try { path = new URL(typeof input === 'string' ? input : input?.url,
    globalThis.location?.origin || 'http://localhost').pathname; } catch { /* Unknown input. */ }
  return { operation_id: `network-${++operationSequence}`, priority,
    method: String(init?.method || input?.method || 'GET').toUpperCase(), path };
}

export function attachNetworkDiagnostic(init, context) { networkContexts.set(init, context); }
export function networkDiagnosticFor(init) { return networkContexts.get(init) || {}; }

function nativeTiming(url, started, environment) {
  try {
    const entries = environment.performance?.getEntriesByName?.(url, 'resource') || [];
    const matches = entries.filter(entry => entry.startTime >= started - 1
      && entry.responseEnd >= entry.startTime);
    // Concurrent identical URLs cannot safely be assigned to one request.
    if (matches.length !== 1) return { resource_timing_available: false };
    const entry = matches[0];
    return { resource_timing_available: true,
      native_total_ms: Math.max(0, entry.responseEnd - entry.startTime),
      native_request_start_wait_ms: Math.max(0, entry.requestStart - entry.startTime),
      native_server_wait_ms: Math.max(0, entry.responseStart - entry.requestStart),
      native_download_ms: Math.max(0, entry.responseEnd - entry.responseStart),
      native_response_to_js_ms: Math.max(0, diagnosticNow() - entry.responseEnd) };
  } catch { return { resource_timing_available: false }; }
}

export function overviewCancellationReason(path, error, signal) {
  if (!/^\/api\/agents\/[^/]+\/overview$/u.test(path || '') || !signal?.aborted
      || (error?.name !== 'AbortError' && error?.code !== 'ABORT_ERR')
      || signal.reason?.name === 'TimeoutError') return null;
  const reason = signal.reason?.overviewReason;
  return ['connection_changed', 'agent_changed', 'refresh_mode_changed', 'manual_refresh',
    'transcript_changed', 'panel_closed'].includes(reason) ? reason : 'request_aborted';
}

export function traceResponseBody(response, context, url, requestStarted, environment = globalThis, signal) {
  if (typeof response?.json !== 'function') return response;
  const json = response.json.bind(response);
  try {
    response.json = async (...args) => {
      const started = diagnosticNow();
      try {
        const payload = await json(...args);
        const parsed = diagnosticNow();
        const receipt = { ...context, received_ms: parsed };
        if (payload && typeof payload === 'object') payloadContexts.set(payload, receipt);
        observeRefresh('network.body_completed', { ...context,
          has_payload_items: ['messages', 'events', 'durable_events', 'ephemeral_events']
            .some(key => Array.isArray(payload?.[key]) && payload[key].length > 0),
          duration_ms: Math.max(0, parsed - started),
          request_to_parsed_ms: Math.max(0, parsed - requestStarted),
          ...nativeTiming(url, requestStarted, environment) });
        return payload;
      } catch (error) {
        const reason = overviewCancellationReason(context.path, error, signal);
        observeRefresh(reason ? 'network.body_cancelled' : 'network.body_failed', { ...context,
          ...(reason ? { reason } : {}),
          duration_ms: Math.max(0, diagnosticNow() - started),
          exception_type: String(error?.name || 'Error').slice(0, 60) });
        throw error;
      }
    };
  } catch { /* A non-extensible response remains usable without instrumentation. */ }
  return response;
}

export function traceReceptionState(state, payload, channel) {
  const context = payload && payloadContexts.get(payload);
  if (context && state && typeof state === 'object') stateContexts.set(state, { ...context, channel });
  return state;
}

export function observeReceptionCommit(state, selected, environment = globalThis, isCurrent = () => true) {
  const context = state && stateContexts.get(state);
  if (!context) return;
  stateContexts.delete(state);
  const { received_ms: received, ...details } = context;
  const visible = selected && environment.document?.visibilityState !== 'hidden';
  observeRefresh('reception.state_committed', { ...details, visible,
    duration_ms: Math.max(0, diagnosticNow() - received) });
  if (!visible || typeof environment.requestAnimationFrame !== 'function') return;
  // Two frames indicate a paint opportunity, not proof of pixels on a physical screen.
  let secondFrame = null;
  const firstFrame = environment.requestAnimationFrame(() => { secondFrame = environment.requestAnimationFrame(() => {
    if (environment.document?.visibilityState === 'hidden' || !isCurrent()) return;
    observeRefresh('reception.paint_opportunity', { ...details,
      duration_ms: Math.max(0, diagnosticNow() - received) });
  }); });
  return () => {
    environment.cancelAnimationFrame?.(firstFrame);
    if (secondFrame !== null) environment.cancelAnimationFrame?.(secondFrame);
  };
}
