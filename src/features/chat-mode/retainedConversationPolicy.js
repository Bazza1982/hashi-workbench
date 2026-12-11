export const MAX_RETAINED_CONVERSATIONS = 6;

// Retain only visited conversations. Hidden panels never become presented or
// acknowledge unread messages; their DOM and reading window simply survive.
export function retainedConversationIds(previous, activeId, availableIds, limit = MAX_RETAINED_CONVERSATIONS) {
  const available = new Set(availableIds);
  const ids = previous.filter(id => available.has(id) && id !== activeId);
  if (activeId && available.has(activeId)) ids.push(activeId);
  return ids.slice(-Math.max(1, limit));
}
