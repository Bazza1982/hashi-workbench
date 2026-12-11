/**
 * A Session-management command may move the channel's active Session.
 *
 * The browser pins whichever Session the user is looking at, so it keeps
 * asking about the one the user has just left unless it follows the switch.
 * The only trustworthy source is the server's own binding record (`active_session`),
 * never rendered card copy. Anything malformed or already current is ignored, so
 * a response can never move the view by accident.
 */
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/u;

export function commandSessionAdoption(payload = {}, view = {}) {
  const active = payload?.active_session;
  if (!active || typeof active !== 'object' || Array.isArray(active)) return null;
  const sessionId = typeof active.session_id === 'string' ? active.session_id : '';
  const contextGeneration = active.context_generation;
  if (!SESSION_ID.test(sessionId)) return null;
  if (!Number.isSafeInteger(contextGeneration) || contextGeneration < 1) return null;
  if (String(view?.sessionId || '') === sessionId) return null;
  return { sessionId, contextGeneration };
}
