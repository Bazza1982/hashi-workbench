// Cached text is a first paint, never an authoritative runtime/command state.
// Exact session/generation matching prevents a previous chat appearing in a
// newly selected session while the network snapshot is still loading.
export function cachedConversationPresentation(stateMap, cachedStates, agents = [], sessions = {}) {
  let next = stateMap;
  for (const agent of agents) {
    const live = stateMap[agent.id] || {};
    const cached = cachedStates[agent.id];
    if (!cached?.messages?.length || live.hasTranscriptSnapshot || live.messages?.length) continue;
    const expected = live.sessionId || sessions[agent.id]?.id || sessions[agent.id]?.session_id
      || agent.frontend_session_id || agent.conversation_session_id;
    if (!expected || cached.sessionId !== expected) continue;
    if (live.contextGeneration != null && cached.contextGeneration !== live.contextGeneration) continue;
    if (next === stateMap) next = { ...stateMap };
    next[agent.id] = { ...live, sessionId: cached.sessionId, contextGeneration: cached.contextGeneration,
      messages: cached.messages, cachedPresentation: true };
  }
  return next;
}
