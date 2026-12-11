/**
 * Classifies an Agent document exchange so the dialog can say which instance,
 * which Agent and which reason failed. Presentation only; never authorizes a
 * write or a retry.
 */
const CONNECTION_CHANGED = new Set(['connection_changed', 'hashi_connection_changed']);

// The exchange stopped before the instance was asked: a credential or a
// connection was missing, so nothing was written.
const NEVER_SENT = new Set([
  'hashi_connection_unavailable',
  'hashi_shared_token_missing',
  'hashi_connection_disabled',
  'hashi_connection_not_found',
  'hashi_fetch_unavailable',
  'hashi_api_path_invalid',
  'hashi_instance_identity_unavailable',
  'not_authenticated',
  'auth_required',
  'auth_failed',
  'remote_authentication',
  'management_required',
]);

// The instance stated its refusal outright: the outcome of the write is known.
const REJECTED_STATUS = new Set([401, 403, 404, 405, 409, 410, 422]);

const CODE = /^[a-z][a-z0-9_]{0,60}$/u;

// The Remote gateway states whether a write could have taken effect. Unlike a
// status code, "not_started" is a fact about this one request: the instance
// never received it, so nothing may be read back or replayed on that basis.
const EFFECT_STATES = new Set(['not_started', 'not_requested', 'unconfirmed']);

export function documentEffectState(value) {
  return typeof value === 'string' && EFFECT_STATES.has(value) ? value : '';
}

export function isConnectionChanged(code) {
  return CONNECTION_CHANGED.has(typeof code === 'string' ? code : '');
}

/** A reason the user can act on, or '' when the failure carried no code. */
export function documentFailureCode(value) {
  return typeof value === 'string' && CODE.test(value) ? value : '';
}

/**
 * Read failures, refusals, and writes whose outcome is unknown are different
 * situations: only the last one may be checked by reading the document back.
 */
export function classifyDocumentWrite({ accepted = false, status = 0, code = '', effect = '' } = {}) {
  if (accepted) return 'saved';
  const reason = documentFailureCode(code);
  if (reason === 'pcm_conflict') return 'conflict';
  if (status === 400 || status === 413) return 'invalid';
  if (CONNECTION_CHANGED.has(reason)) return 'connection_changed';
  // A declared effect state describes this exact request, so it outranks the
  // status: a 5xx that never reached the instance is not an unknown outcome.
  const declared = documentEffectState(effect);
  if (declared === 'not_started' || declared === 'not_requested') return 'not_started';
  if (declared === 'unconfirmed') return 'uncertain';
  if (NEVER_SENT.has(reason) || REJECTED_STATUS.has(status)) return 'rejected';
  return 'uncertain';
}

/** "Unable to open… (instance · agent · reason)" — never a bare apology. */
export function documentFailureMessage({ code = '', status = 0, instanceId = '', agentId = '', unavailable = '', reasonText = '' } = {}) {
  const parts = [instanceId, agentId].filter(part => typeof part === 'string' && part.trim());
  const reason = reasonText || documentFailureCode(code);
  if (reason) parts.push(reason);
  else if (Number.isFinite(status) && status > 0) parts.push(`HTTP ${status}`);
  const prefix = typeof unavailable === 'string' ? unavailable : '';
  if (!parts.length) return prefix;
  return `${prefix} (${parts.join(' · ')})`;
}
