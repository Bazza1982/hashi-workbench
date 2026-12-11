/** Same-origin adapter. No model key, arbitrary URL, legacy fallback or implicit replay. */
export class LiveCallApiError extends Error {
  constructor(code, { status = 0, accepted = false } = {}) {
    super(code); this.name = 'LiveCallApiError'; this.code = code;
    this.status = status; this.accepted = accepted;
  }
}
export function createLiveCallApi(fetchImpl = globalThis.fetch, timeoutMs = 25000, entrypoint = 'phone') {
  const paths = { phone: '/api/live-voice/operation', translate: '/api/translate/operation' };
  if (!Object.hasOwn(paths, entrypoint)) throw new TypeError('live_entrypoint_invalid');
  async function request(body, requestTimeoutMs = timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    const write = !['context', 'snapshot', 'events', 'attempt'].includes(body.operation);
    let response;
    try {
      response = await fetchImpl(paths[entrypoint], {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body), signal: controller.signal,
      });
      if (!(response.headers.get('content-type') || '').includes('application/json')) throw new Error('invalid_response');
      const reader = response.body?.getReader();
      let text = '';
      if (reader) {
        const decoder = new TextDecoder(); let bytes = 0;
        try {
          for (;;) {
            const { value, done } = await reader.read(); if (done) break;
            bytes += value.byteLength;
            if (bytes > 1048576) { await reader.cancel(); throw new Error('response_too_large'); }
            text += decoder.decode(value, { stream: true });
          }
          text += decoder.decode();
        } finally { reader.releaseLock(); }
      } else { // Test/custom fetch implementations must still respect the bound.
        text = await response.text();
        if (new TextEncoder().encode(text).length > 1048576) throw new Error('response_too_large');
      }
      const value = JSON.parse(text);
      if (!response.ok || value.ok !== true) {
        throw new LiveCallApiError(value.error_code || 'live_request_failed', {
          status: response.status, accepted: value.accepted ?? (write && response.status >= 500 ? null : false),
        });
      }
      return value;
    } catch (error) {
      if (error instanceof LiveCallApiError) throw error;
      throw new LiveCallApiError(write ? 'live_outcome_unknown' : 'live_read_failed', { accepted: write ? null : false });
    } finally { clearTimeout(timer); }
  }
  const base = scope => ({ connection_id: scope.connection_id,
    ...(typeof scope.connection_key === 'string' && scope.connection_key ? { connection_key: scope.connection_key } : {}),
    ...(Number.isSafeInteger(scope.call_epoch) ? { call_epoch: scope.call_epoch } : {}),
    agent_id: scope.agent_id, session_id: scope.session_id, context_generation: scope.context_generation,
    instance_id: scope.instance_id, instance_generation: scope.instance_generation });
  return {
    context: scope => request({ operation: 'context', connection_id: scope.connection_id,
      agent_id: scope.agent_id, session_id: scope.session_id, context_generation: scope.context_generation }),
    start: (scope, sdp, key) => request({ ...base(scope), operation: 'start', sdp, idempotency_key: key,
      phone_revision: scope.phone_revision }),
    resume: (scope, callId, sdp, key) => request({ ...base(scope), operation: 'resume', call_id: callId,
      sdp, idempotency_key: key, phone_revision: scope.phone_revision }, Math.max(timeoutMs, 60000)),
    cancelStart: (scope, key, termination = {}) => request({ ...base(scope), operation: 'cancel_start', idempotency_key: key, ...termination }),
    attempt: (scope, key) => request({ ...base(scope), operation: 'attempt', idempotency_key: key }),
    snapshot: (scope, callId) => request({ ...base(scope), operation: 'snapshot', call_id: callId }),
    events: (scope, callId, after = 0) => request({ ...base(scope), operation: 'events', call_id: callId, after, limit: 200 }),
    observe: (scope, callId, event, detail, key, observedAt, clientSequence) => request({
      ...base(scope), operation: 'observe', call_id: callId, event, detail,
      event_id: key, observed_at: observedAt, client_sequence: clientSequence,
    }),
    control: (scope, callId, action, key, termination = {}) => request({
      ...base(scope), operation: 'control', call_id: callId, action, idempotency_key: key,
      ...(action === 'end' ? termination : {}),
    }),
  };
}
