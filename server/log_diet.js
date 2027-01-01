// Log diet: routine healthy traffic stays out of the JSONL journals by default.
// Slow, failed and state-changing traffic keeps its exact evidence. One switch,
// HASHI_WORKBENCH_VERBOSE_LOGS=1, restores the previous full-volume behaviour.
import debugLogging from '../debug_log.cjs';

export const SLOW_REQUEST_MS = 1000;
export const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Poll routes the Workbench UI calls on a fixed cadence.
const HIGH_FREQUENCY_POLL_ROUTES = [
  /^\/api\/conversation-previews$/u,
  /^\/api\/transcript\/[^/]+\/poll$/u,
  /^\/api\/chat\/ingress-confirmations$/u,
  /^\/api\/frontend\/sessions\/[^/]+(?:\/.*)?$/u,
  /\/sync$/u,
];

// UI telemetry events that are worth a row even at info severity: SSE
// disconnect/reconnect, request failures and slow-render/stall alerts.
const KEY_UI_TELEMETRY_EVENT = /(?:^error\.|^sse\.|^performance\.|(?:\.|_)(?:failed|cancelled)$|unhandled|process_gone|stall|slow|reconnect|disconnect)/iu;

// Diagnostic incidents are rare and are the evidence an operator asks for
// after a report. They are named exactly: the iOS IME probe reports at info
// severity with neither an HTTP status nor a duration to infer from.
const ALWAYS_RECORDED_UI_TELEMETRY_EVENTS = new Set(['ime.incident']);

export function verboseLogsEnabled(env = process.env) {
  return debugLogging.verboseLogsEnabled(env);
}

// Only a genuine 2xx is routine. Redirects (302) and cache revalidations (304)
// are non-2xx outcomes an operator still needs to see.
export function isNonSuccessStatus(status) {
  const value = Number(status);
  // An unknown outcome is never routine: keep the row rather than lose it.
  if (!Number.isFinite(value)) return true;
  return value < 200 || value >= 300;
}

const TELEMETRY_HTTP_STATUS_KEYS = ['status', 'http_status', 'response_status'];
// Fields that describe how long a request or a render took. A slow one is
// evidence even when the event name itself is routine.
const TELEMETRY_DURATION_KEYS = [
  'duration_ms', 'total_ms', 'handling_ms', 'presentation_wait_ms', 'queue_wait_ms',
  'render_delay_ms', 'blocking_duration_ms', 'keydown_to_input_ms',
];

// A routine-looking `info` event still carries its own failure evidence when
// the front end reports an HTTP failure (e.g. `network.fetch_completed` with
// status 503 / ok:false) or a slow operation. Those rows are never dropped.
export function uiTelemetryCarriesFailure(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  if (body.ok === false || body.success === false || body.failed === true) return true;
  if (body.error !== undefined && body.error !== null && body.error !== '' && body.error !== false) return true;
  if (typeof body.error_code === 'string' && body.error_code.trim() !== '') return true;
  for (const key of TELEMETRY_HTTP_STATUS_KEYS) {
    const raw = body[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const value = Number(raw);
    if (Number.isFinite(value) && (value < 200 || value >= 300)) return true;
  }
  for (const key of TELEMETRY_DURATION_KEYS) {
    const value = Number(body[key]);
    if (Number.isFinite(value) && value >= SLOW_REQUEST_MS) return true;
  }
  return false;
}

export function isHighFrequencyPollRoute(method, requestPath) {
  if (String(method || '').toUpperCase() !== 'GET') return false;
  const value = String(requestPath || '');
  return HIGH_FREQUENCY_POLL_ROUTES.some((pattern) => pattern.test(value));
}

// Outbound upstream fetch: a healthy fast GET is routine at any path.
export function shouldRecordUpstreamCompletion({
  method, status, durationMs, verbose = verboseLogsEnabled(),
}) {
  if (verbose) return true;
  if (isNonSuccessStatus(status)) return true;
  if (Number(durationMs) >= SLOW_REQUEST_MS) return true;
  return WRITE_METHODS.has(String(method || '').toUpperCase());
}

// Inbound Workbench request: only the fixed-cadence poll routes are silenced
// while healthy. An early close or a non-200 outcome keeps its row.
export function shouldRecordServerRequestCompletion({
  method, requestPath, status, durationMs, completionEvent = 'completed', verbose = verboseLogsEnabled(),
}) {
  if (verbose) return true;
  if (completionEvent !== 'completed') return true;
  if (isNonSuccessStatus(status)) return true;
  if (Number(durationMs) >= SLOW_REQUEST_MS) return true;
  if (WRITE_METHODS.has(String(method || '').toUpperCase())) return true;
  return !isHighFrequencyPollRoute(method, requestPath);
}

export function uiTelemetrySeverity(name, explicit) {
  if (['info', 'warning', 'error', 'critical'].includes(explicit)) return explicit;
  const value = String(name || '').toLowerCase();
  if (/^error\.|\.failed$|_failed$|unhandled|process_gone/.test(value)) return 'error';
  if (/rejected|unavailable|degraded|offline|dropped|timeout/.test(value)) return 'warning';
  return 'info';
}

export function shouldPersistUiTelemetryEvent(name, explicitSeverity, { verbose = verboseLogsEnabled(), body = null } = {}) {
  if (verbose) return true;
  if (uiTelemetrySeverity(name, explicitSeverity) !== 'info') return true;
  if (ALWAYS_RECORDED_UI_TELEMETRY_EVENTS.has(String(name || ''))) return true;
  if (KEY_UI_TELEMETRY_EVENT.test(String(name || ''))) return true;
  // An info event that reports an HTTP failure, an error or a slow operation is
  // fault evidence, not routine noise.
  return uiTelemetryCarriesFailure(body);
}
