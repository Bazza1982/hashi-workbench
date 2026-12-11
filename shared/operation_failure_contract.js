/** Public failure presentation only; never authorizes execution or retry. */
const REF = /^(?:operr|fcerr)_[a-f0-9]{24}$/u;
const TOKEN = /^[a-z][a-z0-9_]{0,100}$/u;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
export function operationFailureDetails(value) {
  if (!value || typeof value !== 'object' || value.ok !== false) return {};
  const reference = value.diagnostic_ref;
  const message = value.message;
  const effect = value.effect_state;
  if (typeof reference !== 'string' || !REF.test(reference)
      || typeof message !== 'string' || !message.trim() || message.length > 2800
      || CONTROL.test(message) || !message.includes(reference)
      || !TOKEN.test(value.cause_code || '') || !TOKEN.test(value.failure_phase || '')
      || !['not_started', 'not_requested', 'unconfirmed'].includes(effect)
      || value.retry_safe !== false
      || (effect === 'unconfirmed' ? value.accepted !== null : value.accepted !== false)) return {};
  return { ok: false, message: message.trim(), diagnostic_ref: reference,
    cause_code: value.cause_code, failure_phase: value.failure_phase,
    effect_state: effect, accepted: value.accepted, retry_safe: false };
}
export function operationFailureMessage(value) {
  return operationFailureDetails(value).message || '';
}
