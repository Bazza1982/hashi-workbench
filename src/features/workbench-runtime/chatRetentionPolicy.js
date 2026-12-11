// Body retention is separate from the Workbench unread ledger and DOM window.
export const SETTLED_ACTIVITY_BLOCKS = 1024;
export const FINISHED_REQUESTS = 128;
export const SETTLED_ACTIVITY_CHARACTERS = 16 * 1024 * 1024;
// Historical pages are loaded only by an explicit user scroll and are already
// rendered through the bounded conversation window. Dropping the oldest page
// here makes an opaque server cursor impossible to continue correctly.
export const MAX_RETAINED_HISTORICAL_MESSAGES = Number.POSITIVE_INFINITY;
const TERMINAL = new Set(['complete', 'failed', 'cancelled']);

export function retainChatMessages(messages, historicalLimit = MAX_RETAINED_HISTORICAL_MESSAGES) {
  const standardHistory = new Set(
    messages
      .filter((message) => !message.activityTransient && !message.optimistic && !message.isHistorical)
      .slice(-200),
  );
  const historicalMessages = messages
    .filter((message) => message.isHistorical && !message.activityTransient && !message.optimistic);
  const backfilledHistory = new Set(Number.isFinite(historicalLimit)
    ? historicalMessages.slice(-historicalLimit)
    : historicalMessages);
  return messages.filter(
    (message) =>
      message.activityTransient
      || message.optimistic
      || standardHistory.has(message)
      || backfilledHistory.has(message),
  );
}

/** Called only after the captured render has observed every received revision.
 * Object identity fences updates arriving between that render and this effect.
 * Frozen reading windows retain their own existing references until resumed.
 */
export function compactObservedChatState(current, observed = current) {
  if (!current || !observed || current.sessionId !== observed.sessionId
      || current.contextGeneration !== observed.contextGeneration) return current;
  const observedMessages = new Set(observed.messages || []);
  const records = current.requestPresentations || {};
  const settled = (current.messages || []).filter(message => message.activityTransient
    && (!message.commandUI || message.commandUI.closed) && observedMessages.has(message)
    && (message.channel === 'command' || records[message.activityRequestId]?.activityComplete));
  const remove = new Set();
  let kept = 0, characters = 0;
  for (const message of [...settled].reverse()) {
    const length = String(message.content || '').length;
    if (kept >= SETTLED_ACTIVITY_BLOCKS || characters + length > SETTLED_ACTIVITY_CHARACTERS) remove.add(message);
    else { kept += 1; characters += length; }
  }
  const retainedRequestIds = new Set((current.messages || []).filter(m => !remove.has(m)).map(m => m.activityRequestId).filter(Boolean));
  const finished = Object.values(records).filter(record => !retainedRequestIds.has(record.requestId) && TERMINAL.has(record.phase) && record.activityComplete
    && observed.requestPresentations?.[record.requestId] === record);
  const removeRequests = new Set(finished.slice(0, Math.max(0, finished.length - FINISHED_REQUESTS)).map(r => r.requestId));
  if (!remove.size && !removeRequests.size) return current;
  return { ...current, messages: (current.messages || []).filter(message => !remove.has(message)),
    requestPresentations: Object.fromEntries(Object.entries(records).filter(([id]) => !removeRequests.has(id))),
    unreadReplayGap: current.unreadReplayGap || (remove.size ? 'activity_body_retention' : null) };
}
