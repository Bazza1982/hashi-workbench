import { emitDebugUiEvent } from '../../uiObservability.js';
import { createBrowserUuid } from '../../browserId.js';

const ERROR_TYPES = new Set(['Error', 'TypeError', 'SyntaxError', 'RangeError', 'AbortError', 'NotAllowedError',
  'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError',
  'InvalidStateError', 'NotSupportedError']);

// Native device messages can contain labels or URLs. Only typed facts leave media.
export function callErrorFacts(error) {
  const code = typeof error==='string'?error:error?.diagnostic_code || error?.code || error?.message;
  return {
    error_code: /^call_[a-z0-9_]{1,100}$/.test(code || '') ? code : 'call_browser_failed',
    error_type: ERROR_TYPES.has(error?.name) ? error.name : 'Error',
  };
}

export const callNow = () => globalThis.performance?.now?.() || 0;
export const callDuration = start => Math.max(0, Math.round(callNow() - start));
export const noCallDiagnostics = { bind() {}, capture: () => () => {} };

/** Reuse the buffered, acknowledged renderer journal; never await it in media. */
export function createCallDiagnostics({ emit = emitDebugUiEvent,
  makeId = createBrowserUuid } = {}) {
  const mediaId = makeId();
  let binding = {}, sequence = 0;
  return {
    bind(value = {}) {
      binding = Object.fromEntries(['connection_id', 'client_id', 'agent_id', 'session_id',
        'call_id', 'generation', 'attempt_id', 'turn_id'].filter(key => value[key] != null)
        .map(key => [key === 'generation' ? 'function_generation_id' : key, value[key]]));
      if (Number.isSafeInteger(value.context_generation)) binding.context_revision = value.context_generation;
    },
    capture() {
      // Late callbacks keep the call that produced them, even after another dial.
      const frozen = { ...binding };
      return (event, facts = {}) => {
        try {
          emit(`call.${event}`, { ...facts, ...frozen, media_lifetime_id: mediaId,
            call_event_sequence: ++sequence,
            trace_id: frozen.call_id || frozen.attempt_id || mediaId });
        } catch { /* Diagnostic failure must never alter the call. */ }
      };
    },
  };
}
