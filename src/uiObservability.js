import {
  eventDelayTelemetryMode,
  fetchTelemetryMode,
  routineNetworkPath,
  summarizeTimingSamples,
  uiEventSummaryDescriptor,
  uiNetworkDetailEnabled,
} from './uiTelemetryPolicy.js';
import {
  createInputLatencyRecorder,
  longAnimationFrameFacts,
  longTaskFacts,
  LONG_ANIMATION_FRAME_MIN_BLOCKING_MS,
} from './uiInputLatency.js';
import {
  DEFAULT_REFRESH_MODE,
  normalizeRefreshMode,
  refreshModeTelemetryFlushDelay,
  refreshModeTelemetrySummaryInterval,
} from './features/workbench-runtime/refreshModePolicy.js';
import { backgroundFetch } from './features/workbench-runtime/networkPriority.js';
import { networkDiagnosticFor, overviewCancellationReason, setRefreshDiagnosticObserver, traceResponseBody } from './features/workbench-runtime/refreshDiagnostics.js';
import { cloudflareRayId, responseMediaType } from '../shared/http_response_facts.js';

const TELEMETRY_STORAGE_KEY = 'hashi-workbench-ui-telemetry-v2';
const TELEMETRY_ENDPOINT = '/api/chat/unread-state/telemetry';
const MAX_BUFFERED_EVENTS = 1000;
const MAX_BATCH_EVENTS = 50;
const ERROR_FLUSH_DELAY_MS = 250;
const INTERACTION_TTL_MS = 5000;
const BUFFER_PERSIST_DELAY_MS = 5000;
const MAX_SUMMARY_TIMING_SAMPLES = 512;
const INPUT_BURST_IDLE_MS = 750;
const RECENT_ACTIVITY_LIMIT = 12;
const RECENT_ACTIVITY_IGNORED = /^performance\.(input_latency|input_probe|long_task|long_animation_frame)/u;

let deliveryState = 'unknown';
let observabilityInstalled = false;
let fetchTracingInstalled = false;
let telemetrySequence = 0;
let droppedEvents = 0;
let flushTimer = null;
let flushInFlight = false;
let persistTimer = null;
let summaryTimer = null;
let inputBurstTimer = null;
let inputBurst = null;
let originalFetch = null;
let sessionId = null;
let currentInteraction = null;
const bufferedEvents = [];
const summaryBuckets = new Map();
const recentActivity = [];

function noteRecentActivity(event, atMonotonic) {
  const name = String(event || '').slice(0, 120);
  if (!name || RECENT_ACTIVITY_IGNORED.test(name)) return;
  recentActivity.push({ name, at: Number(atMonotonic) || 0 });
  if (recentActivity.length > RECENT_ACTIVITY_LIMIT) recentActivity.shift();
}

// The few telemetry events logged just before a slow frame, with their distance
// from it. Names and monotonic deltas only, so a reader can line a slow input up
// against a chat refresh or a draft sync without trusting a written narrative.
function recentActivityFacts(atMonotonic) {
  const at = Number(atMonotonic) || 0;
  const facts = [];
  for (let index = recentActivity.length - 1; index >= 0 && facts.length < 3; index -= 1) {
    const item = recentActivity[index];
    if (item.at > at) continue;
    facts.push(`${item.name}@-${Math.round(at - item.at)}ms`);
  }
  return facts;
}

function currentRefreshMode() {
  try {
    return normalizeRefreshMode(
      globalThis.localStorage?.getItem?.('workbench-refresh-mode') || DEFAULT_REFRESH_MODE,
    );
  } catch {
    return DEFAULT_REFRESH_MODE;
  }
}

function routineFlushDelay() {
  return refreshModeTelemetryFlushDelay(currentRefreshMode());
}

function summaryFlushDelay() {
  return refreshModeTelemetrySummaryInterval(currentRefreshMode());
}

function randomId(prefix = '') {
  return `${prefix}${createBrowserUuid()}`;
}

function nowMonotonic() {
  try { return Math.round(globalThis.performance?.now?.() || 0); }
  catch { return 0; }
}

function boundedAttribute(element, attribute) {
  return String(element.getAttribute(attribute) || '').trim().slice(0, 240);
}

function valueLength(element) {
  if (!element || !['INPUT', 'TEXTAREA'].includes(element.tagName)) return undefined;
  if (String(element.type || '').toLowerCase() === 'password') return undefined;
  return String(element.value || '').length;
}

export function summarizeUiElement(target) {
  const element = typeof Element !== 'undefined' && target instanceof Element
    ? target.closest('button,a,input,textarea,select,[role],[data-testid]')
    : null;
  if (!element) return { tag: 'non_interactive' };
  return {
    tag: element.tagName.toLowerCase(),
    element_id: String(element.id || '').slice(0, 160),
    class_name: typeof element.className === 'string' ? element.className.slice(0, 400) : '',
    role: boundedAttribute(element, 'role'),
    input_type: boundedAttribute(element, 'type'),
    test_id: boundedAttribute(element, 'data-testid'),
    accessible_label: boundedAttribute(element, 'aria-label')
      || boundedAttribute(element, 'title')
      || boundedAttribute(element, 'placeholder'),
    value_length: valueLength(element),
  };
}

function safeExceptionType(value) {
  const candidate = value?.constructor?.name;
  return /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(String(candidate || '')) ? candidate : 'Error';
}

function safeScriptName(value) {
  try {
    const pathname = new URL(String(value || ''), window.location.href).pathname;
    return pathname.split('/').filter(Boolean).at(-1)?.slice(0, 120) || '';
  } catch { return ''; }
}

function loadPersistedEvents() {
  try {
    const raw = globalThis.sessionStorage?.getItem?.(TELEMETRY_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const event of parsed.slice(-MAX_BUFFERED_EVENTS)) {
      if (event && typeof event === 'object' && typeof event.event === 'string') bufferedEvents.push(event);
    }
  } catch {
    // Diagnostics must not prevent the application from booting.
  }
}

function persistBufferedEvents() {
  if (persistTimer !== null) {
    globalThis.clearTimeout?.(persistTimer);
    persistTimer = null;
  }
  try {
    if (!bufferedEvents.length) globalThis.sessionStorage?.removeItem?.(TELEMETRY_STORAGE_KEY);
    else globalThis.sessionStorage?.setItem?.(
      TELEMETRY_STORAGE_KEY,
      JSON.stringify(bufferedEvents.slice(-MAX_BUFFERED_EVENTS)),
    );
  } catch {
    // Storage can be unavailable in private/embedded contexts.
  }
}

function scheduleBufferedPersistence(delay = BUFFER_PERSIST_DELAY_MS) {
  if (persistTimer !== null) return;
  persistTimer = globalThis.setTimeout?.(() => {
    persistTimer = null;
    persistBufferedEvents();
  }, delay) ?? null;
}

function severityForEvent(event) {
  const name = String(event || '').toLowerCase();
  if (name === 'call.transport.route_unavailable_summary') return 'info';
  if (/^error\.|\.failed$|_failed$|unhandled|process_gone/.test(name)) return 'error';
  if (/rejected|unavailable|degraded|offline|dropped|timeout/.test(name)) return 'warning';
  return 'info';
}

export function currentUiTraceContext() {
  if (currentInteraction && Date.now() - currentInteraction.startedAt <= INTERACTION_TTL_MS) {
    return { ...currentInteraction };
  }
  currentInteraction = null;
  return null;
}

export function beginUiInteraction(kind, target = null, details = {}) {
  const interactionId = randomId('interaction-');
  currentInteraction = {
    interactionId,
    traceId: randomId('trace-'),
    kind: String(kind || 'interaction').slice(0, 80),
    startedAt: Date.now(),
  };
  emitDebugUiEvent('interaction.started', {
    interaction_id: interactionId,
    trace_id: currentInteraction.traceId,
    interaction_type: currentInteraction.kind,
    ...summarizeUiElement(target),
    ...details,
  });
  return { ...currentInteraction };
}

export function isUiObservabilityInstalled() {
  return observabilityInstalled;
}

function flushInputBurst() {
  if (inputBurstTimer !== null) {
    globalThis.clearTimeout?.(inputBurstTimer);
    inputBurstTimer = null;
  }
  if (!inputBurst) return;
  const burst = inputBurst;
  inputBurst = null;
  emitDebugUiEvent('interaction.input_burst', {
    ...burst.element,
    interaction_id: burst.interactionId,
    trace_id: burst.traceId,
    event_count: burst.count,
    duration_ms: Math.max(0, burst.lastMonotonic - burst.startedMonotonic),
    value_length: burst.valueLength,
  });
}

function recordInputActivity(event) {
  const element = summarizeUiElement(event.target);
  const signature = [element.tag, element.element_id, element.test_id, element.accessible_label].join('|');
  if (inputBurst && inputBurst.signature !== signature) flushInputBurst();
  // One input burst is one interaction. While a burst is open, every input it
  // contains reuses its identifiers and keeps that interaction current, so a
  // burst longer than the generic interaction TTL cannot end up with its slow
  // samples on a second trace while the burst record stays on the first.
  let interaction = currentUiTraceContext();
  if (inputBurst) {
    if (!interaction || interaction.interactionId !== inputBurst.interactionId) {
      interaction = {
        interactionId: inputBurst.interactionId,
        traceId: inputBurst.traceId,
        kind: 'typing',
        startedAt: Date.now(),
      };
      currentInteraction = interaction;
    } else {
      currentInteraction.startedAt = Date.now();
    }
  } else if (!interaction || interaction.kind !== 'typing') {
    interaction = beginUiInteraction('typing', event.target, { input_burst: true });
  }
  const monotonic = globalThis.performance?.now?.() ?? Date.now();
  if (!inputBurst) {
    inputBurst = {
      signature,
      element,
      interactionId: interaction.interactionId,
      traceId: interaction.traceId,
      count: 0,
      startedMonotonic: monotonic,
      lastMonotonic: monotonic,
      valueLength: element.value_length,
    };
  }
  inputBurst.count += 1;
  inputBurst.lastMonotonic = monotonic;
  inputBurst.valueLength = element.value_length;
  if (inputBurstTimer !== null) globalThis.clearTimeout?.(inputBurstTimer);
  inputBurstTimer = globalThis.setTimeout?.(flushInputBurst, INPUT_BURST_IDLE_MS) ?? null;
}

function makeTelemetryEvent(event, details = {}) {
  const context = currentUiTraceContext();
  return {
    schema_version: 2,
    event_id: randomId('ui-'),
    client_sequence: ++telemetrySequence,
    renderer_session_id: sessionId,
    event: String(event || 'unknown').slice(0, 120),
    severity: severityForEvent(event),
    page: String(globalThis.location?.pathname || '').slice(0, 200),
    at: new Date().toISOString(),
    monotonic_ms: nowMonotonic(),
    interaction_id: details.interaction_id || context?.interactionId || null,
    trace_id: details.trace_id || context?.traceId || null,
    ...details,
  };
}

function enqueueEvent(event) {
  if (bufferedEvents.length >= MAX_BUFFERED_EVENTS) {
    bufferedEvents.shift();
    droppedEvents += 1;
  }
  bufferedEvents.push(event);
  scheduleBufferedPersistence();
}

function summaryKey(event, dimensions) {
  return JSON.stringify([event, Object.entries(dimensions).sort(([left], [right]) => left.localeCompare(right))]);
}

function recordSummaryEvent(event, dimensions = {}, durationMs = null) {
  if (!observabilityInstalled) return;
  const key = summaryKey(event, dimensions);
  let bucket = summaryBuckets.get(key);
  if (!bucket) {
    bucket = {
      event,
      dimensions,
      count: 0,
      timingSamples: [],
      timingOverflow: 0,
      startedAt: Date.now(),
    };
    summaryBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (Number.isFinite(Number(durationMs)) && Number(durationMs) >= 0) {
    if (bucket.timingSamples.length < MAX_SUMMARY_TIMING_SAMPLES) {
      bucket.timingSamples.push(Number(durationMs));
    } else {
      bucket.timingOverflow += 1;
    }
  }
  if (summaryTimer === null) {
    summaryTimer = globalThis.setTimeout?.(flushSummaryEvents, summaryFlushDelay()) ?? null;
  }
}

function emitEventImmediately(event, details = {}) {
  const telemetryEvent = makeTelemetryEvent(event, details);
  noteRecentActivity(telemetryEvent.event, telemetryEvent.monotonic_ms);
  enqueueEvent(telemetryEvent);
  if (bufferedEvents.length >= MAX_BATCH_EVENTS) void flushUiDiagnostics();
  else scheduleFlush(telemetryEvent.severity === 'error' ? ERROR_FLUSH_DELAY_MS : routineFlushDelay());
  return telemetryEvent;
}

function flushSummaryEvents() {
  if (summaryTimer !== null) {
    globalThis.clearTimeout?.(summaryTimer);
    summaryTimer = null;
  }
  const buckets = [...summaryBuckets.values()];
  summaryBuckets.clear();
  for (const bucket of buckets) {
    const timing = bucket.timingSamples.length ? summarizeTimingSamples(bucket.timingSamples) : {};
    emitEventImmediately(bucket.event, {
      ...bucket.dimensions,
      event_count: bucket.count,
      summary_window_ms: Math.max(0, Date.now() - bucket.startedAt),
      ...timing,
      ...(bucket.timingOverflow ? { timing_sample_overflow_count: bucket.timingOverflow } : {}),
    });
  }
}

function scheduleFlush(delay = routineFlushDelay()) {
  if (globalThis.document?.visibilityState === 'hidden') return;
  if (flushTimer !== null || flushInFlight) return;
  flushTimer = globalThis.setTimeout?.(() => {
    flushTimer = null;
    void flushUiDiagnostics();
  }, delay) ?? null;
}

export function emitDebugUiEvent(event, details = {}) {
  // Only an operator who switched per-request network diagnostics on gets the
  // per-request detail path for a routine poll that happens to carry data.
  const summary = uiEventSummaryDescriptor(event, details, { networkDetail: uiNetworkDetailEnabled(globalThis) });
  if (summary) {
    recordSummaryEvent(summary.event, summary.dimensions, summary.durationMs);
    return null;
  }
  return emitEventImmediately(event, details);
}

function deliveryPayload(events) {
  return {
    schema_version: 2,
    renderer_session_id: sessionId,
    dropped_event_count: droppedEvents,
    events,
  };
}

export async function flushUiDiagnostics({ keepalive = false } = {}) {
  if (!keepalive && globalThis.document?.visibilityState === 'hidden') return false;
  if (flushInFlight || !bufferedEvents.length || typeof originalFetch !== 'function') return false;
  flushInFlight = true;
  const batch = bufferedEvents.splice(0, MAX_BATCH_EVENTS);
  scheduleBufferedPersistence(0);
  try {
    const correlationId = batch[0]?.trace_id || batch[0]?.event_id || randomId('telemetry-');
    const response = await backgroundFetch(TELEMETRY_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-HASHI-Correlation-Id': correlationId,
        'X-HASHI-Trace-Id': correlationId,
      },
      body: JSON.stringify(deliveryPayload(batch)),
      keepalive,
    }, originalFetch);
    let acknowledgement = null;
    try { acknowledgement = await response.json(); } catch { acknowledgement = null; }
    if (!response.ok || acknowledgement?.ok !== true || acknowledgement?.persisted !== true
        || Number(acknowledgement.accepted_count) !== batch.length) {
      throw Object.assign(new Error(`telemetry_not_persisted_${response.status}`), {
        code: acknowledgement?.error_code || 'telemetry_not_persisted',
      });
    }
    if (deliveryState === 'unavailable') console.info('[HASHI Workbench] UI diagnostics delivery recovered');
    deliveryState = 'available';
    droppedEvents = 0;
    scheduleBufferedPersistence(0);
    if (bufferedEvents.length) scheduleFlush(0);
    return true;
  } catch (error) {
    bufferedEvents.unshift(...batch);
    if (bufferedEvents.length > MAX_BUFFERED_EVENTS) {
      droppedEvents += bufferedEvents.length - MAX_BUFFERED_EVENTS;
      bufferedEvents.splice(0, bufferedEvents.length - MAX_BUFFERED_EVENTS);
    }
    scheduleBufferedPersistence(0);
    if (deliveryState !== 'unavailable') {
      console.warn('[HASHI Workbench] UI diagnostics delivery unavailable', {
        exception_type: safeExceptionType(error),
      });
    }
    deliveryState = 'unavailable';
    scheduleFlush(routineFlushDelay());
    return false;
  } finally {
    flushInFlight = false;
  }
}

function apiUrl(input) {
  try {
    const raw = typeof input === 'string' || input instanceof URL ? input : input?.url;
    if (!raw) return null;
    const url = new URL(raw, globalThis.location?.origin || 'http://localhost');
    if (globalThis.location?.origin && url.origin !== globalThis.location.origin) return null;
    return url.pathname.startsWith('/api/') ? url : null;
  } catch { return null; }
}

function tracedRequest(input, init, headers) {
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return [new Request(input, { ...(init || {}), headers }), undefined];
  }
  return [input, { ...(init || {}), headers }];
}

export function installUiFetchTracing(target = globalThis) {
  if (fetchTracingInstalled) return false;
  const baseFetch = target?.fetch?.bind(target);
  if (typeof baseFetch !== 'function') return false;
  fetchTracingInstalled = true;
  originalFetch = baseFetch;
  setRefreshDiagnosticObserver(emitDebugUiEvent);
  target.fetch = async (input, init = {}) => {
    const url = apiUrl(input);
    if (!url || url.pathname === TELEMETRY_ENDPOINT || url.pathname === '/api/debug/ui-event') return baseFetch(input, init);
    const method = String(init?.method || input?.method || 'GET').toUpperCase();
    const network = networkDiagnosticFor(init);
    const background = network.priority === 'background';
    const context = background ? null : currentUiTraceContext();
    const correlationId = randomId('request-');
    const traceId = context?.traceId || correlationId;
    const spanId = randomId('span-');
    const started = globalThis.performance?.now?.() ?? Date.now();
    const signal = init?.signal || input?.signal;
    const headers = new Headers(init?.headers || input?.headers || {});
    headers.set('X-HASHI-Correlation-Id', correlationId);
    headers.set('X-HASHI-Trace-Id', traceId);
    headers.set('X-HASHI-Span-Id', spanId);
    if (context?.interactionId) headers.set('X-HASHI-Interaction-Id', context.interactionId);
    const networkDetail = uiNetworkDetailEnabled(globalThis);
    if (context?.interactionId && networkDetail) {
      emitDebugUiEvent('network.fetch_started', {
        correlation_id: correlationId,
        trace_id: traceId,
        span_id: spanId,
        interaction_id: context.interactionId,
        method,
        path: url.pathname,
      });
    }
    try {
      const args = tracedRequest(input, init, headers);
      const response = await baseFetch(...args);
      const durationMs = Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - started);
      const responseFacts = url.pathname === '/api/chat/unread-state/sync' ? {
        cf_ray: cloudflareRayId(response.headers?.get?.('cf-ray')),
        response_content_type: responseMediaType(response.headers?.get?.('content-type')),
      } : {};
      const details = {
        ...network,
        correlation_id: correlationId,
        trace_id: traceId,
        span_id: spanId,
        interaction_id: context?.interactionId || null,
        method,
        path: url.pathname,
        status: response.status,
        ok: response.ok,
        duration_ms: durationMs,
        ...responseFacts,
      };
      if (fetchTelemetryMode({
        status: response.status,
        durationMs,
        interactionId: context?.interactionId,
        networkDetail,
      }) === 'detail') {
        emitDebugUiEvent('network.fetch_completed', details);
      } else if (!background) {
        // Keep the slow-frame context that per-request tracing used to supply,
        // without writing one journal record per request.
        noteRecentActivity('network.fetch_summary', nowMonotonic());
        // The background scheduler already records the same successful headers phase.
        recordSummaryEvent('network.fetch_summary', {
          method,
          path: routineNetworkPath(url.pathname),
          status: response.status,
          ok: response.ok,
        }, durationMs);
      }
      return traceResponseBody(response, { ...network, ...responseFacts, interaction_id: context?.interactionId || null,
        correlation_id: correlationId, method, path: url.pathname, status: response.status }, url.href, started, target, signal);
    } catch (error) {
      const reason = overviewCancellationReason(url.pathname, error, signal);
      emitDebugUiEvent(reason ? 'network.fetch_cancelled' : 'network.fetch_failed', {
        ...network,
        ...(reason ? { reason } : {}),
        correlation_id: correlationId,
        trace_id: traceId,
        span_id: spanId,
        interaction_id: context?.interactionId || null,
        method,
        path: url.pathname,
        exception_type: safeExceptionType(error),
        duration_ms: Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - started),
      });
      throw error;
    }
  };
  return true;
}

function installPerformanceObservers(inputLatency) {
  if (typeof PerformanceObserver === 'undefined') return;
  const observe = (type, options, callback) => {
    try {
      const observer = new PerformanceObserver((list) => callback(list.getEntries()));
      observer.observe({ type, ...options });
      return true;
    } catch {
      // Browser support differs by platform/WebView.
      return false;
    }
  };
  observe('longtask', { buffered: true }, (entries) => {
    for (const entry of entries) emitDebugUiEvent('performance.long_task', longTaskFacts(entry));
  });
  // A long task says how long the main thread was blocked, not what stalled the
  // frame; long animation frames add the render phases and the scripts inside.
  observe('long-animation-frame', { buffered: true }, (entries) => {
    for (const entry of entries) {
      if (Number(entry.blockingDuration || 0) < LONG_ANIMATION_FRAME_MIN_BLOCKING_MS
        && Number(entry.duration || 0) < 100) continue;
      emitDebugUiEvent('performance.long_animation_frame', longAnimationFrameFacts(entry));
    }
  });
  observe('event', { buffered: true, durationThreshold: 16 }, (entries) => {
    for (const entry of entries) {
      if (entry.duration < 16) continue;
      // A keystroke the input segmenter already measured is not described again
      // as a flat event delay; anything it did not claim keeps that evidence.
      if ((entry.name === 'input' || entry.name === 'keydown') && inputLatency?.handleEventTimingEntry(entry)) {
        continue;
      }
      const details = {
        event_type: entry.name,
        duration_ms: entry.duration,
        start_ms: entry.startTime,
        interaction_id_numeric: entry.interactionId || 0,
      };
      if (eventDelayTelemetryMode(entry.duration) === 'detail') {
        emitDebugUiEvent('performance.event_delay', details);
      } else {
        recordSummaryEvent('performance.event_delay_summary', {
          event_type: entry.name,
        }, entry.duration);
      }
    }
  });
}

export function installUiObservability() {
  if (observabilityInstalled) return false;
  observabilityInstalled = true;
  sessionId = randomId('renderer-');
  loadPersistedEvents();
  installUiFetchTracing();

  const inputLatency = createInputLatencyRecorder({
    emitDetail: emitDebugUiEvent,
    recordSummary: recordSummaryEvent,
    describeElement: summarizeUiElement,
    describeInteraction: currentUiTraceContext,
    describeRecentActivity: recentActivityFacts,
  });

  const interaction = (kind, event) => beginUiInteraction(kind, event.target);
  document.addEventListener('click', (event) => {
    interaction('click', event);
    emitDebugUiEvent('interaction.click', summarizeUiElement(event.target));
  }, true);
  document.addEventListener('change', (event) => {
    interaction('change', event);
    emitDebugUiEvent('interaction.change', summarizeUiElement(event.target));
  }, true);
  document.addEventListener('keydown', (event) => {
    // Every key, so a following input event can report how long the keystroke
    // itself waited before the text reached the field.
    inputLatency.noteKeydown(event);
    if (!['Enter', 'Escape', 'Tab'].includes(event.key)) return;
    const key = String(event.key || '').slice(0, 40);
    interaction(`key:${key}`, event);
    emitDebugUiEvent('interaction.keydown', {
      ...summarizeUiElement(event.target), key, repeat: event.repeat,
      composing: event.isComposing === true,
    });
  }, true);
  document.addEventListener('input', (event) => {
    // The typing interaction has to exist before the measurement starts, so the
    // slow record inherits the same interaction and trace identifiers.
    recordInputActivity(event);
    inputLatency.handleInputEvent(event);
  }, true);
  document.addEventListener('paste', (event) => {
    interaction('paste', event);
    emitDebugUiEvent('interaction.paste', {
      ...summarizeUiElement(event.target),
      item_count: event.clipboardData?.items?.length || 0,
      file_count: Array.from(event.clipboardData?.files || []).length,
    });
  }, true);
  document.addEventListener('dragend', (event) => {
    interaction('dragend', event);
    emitDebugUiEvent('interaction.dragend', summarizeUiElement(event.target));
  }, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushInputBurst();
      inputLatency.flush();
    }
    emitDebugUiEvent('lifecycle.visibility_changed', { visibility_state: document.visibilityState });
  });
  document.addEventListener('freeze', () => {
    emitDebugUiEvent('lifecycle.freeze', { visibility_state: document.visibilityState });
    persistBufferedEvents();
  });
  document.addEventListener('resume', () => emitDebugUiEvent('lifecycle.resume', {
    visibility_state: document.visibilityState, refresh_mode: currentRefreshMode(),
  }));
  window.addEventListener('online', () => emitDebugUiEvent('lifecycle.browser_online', { online: true }));
  window.addEventListener('offline', () => emitDebugUiEvent('lifecycle.browser_offline', { online: false }));
  window.addEventListener('focus', () => emitDebugUiEvent('lifecycle.window_focus', { focused: true }));
  window.addEventListener('blur', () => emitDebugUiEvent('lifecycle.window_blur', { focused: false }));
  window.addEventListener('pagehide', () => {
    flushInputBurst();
    inputLatency.flush();
    flushSummaryEvents();
    emitDebugUiEvent('lifecycle.pagehide');
    persistBufferedEvents();
    void flushUiDiagnostics({ keepalive: true });
  });
  window.addEventListener('pageshow', (event) => emitDebugUiEvent('lifecycle.pageshow', { persisted: event.persisted === true }));
  window.addEventListener('error', (event) => emitDebugUiEvent('error.javascript', {
    exception_type: safeExceptionType(event.error),
    script_name: safeScriptName(event.filename),
    line: Number(event.lineno || 0),
    column: Number(event.colno || 0),
  }));
  window.addEventListener('unhandledrejection', (event) => emitDebugUiEvent('error.unhandled_rejection', {
    exception_type: safeExceptionType(event.reason),
  }));

  installPerformanceObservers(inputLatency);
  emitDebugUiEvent('lifecycle.renderer_started', {
    renderer_session_id: sessionId,
    build_id: typeof __WORKBENCH_BUILD_ID__ === 'undefined' ? 'unknown' : __WORKBENCH_BUILD_ID__,
    refresh_mode: currentRefreshMode(),
    visibility_state: document.visibilityState,
    was_discarded: document.wasDiscarded === true,
    language: navigator.language,
    online: navigator.onLine,
    screen_width: window.screen.width,
    screen_height: window.screen.height,
    device_pixel_ratio: window.devicePixelRatio,
    persisted_event_count: bufferedEvents.length,
  });
  return true;
}
import { createBrowserUuid } from './browserId.js';
