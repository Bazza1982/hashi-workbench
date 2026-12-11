/** A view of HASHI-owned Session state; this never chooses or writes a Session. */
export function conversationPollKey(agentId, state = {}) {
  return JSON.stringify([agentId, state.sessionId || 'primary', state.contextGeneration ?? null]);
}

export function conversationScopeMatches(state = {}, target) {
  return Boolean(target?.sessionId && state.sessionId === target.sessionId
    && Number.isSafeInteger(target.contextGeneration)
    && state.contextGeneration === target.contextGeneration);
}

export function assertConversationScope(state, target) {
  if (target && !conversationScopeMatches(state, target)) {
    throw Object.assign(new Error('chat_session_changed'), { code: 'chat_session_changed' });
  }
}

export function projectConversationState(state = {}, target) {
  const matches = conversationScopeMatches(state, target);
  const belongs = value => target?.sessionId && value?.sessionId === target.sessionId
    && value.contextGeneration === target.contextGeneration;
  const requestPresentations = Object.fromEntries(Object.entries(state.requestPresentations || {})
    .filter(([, record]) => belongs(record)));
  const activeRequestId = matches && requestPresentations[state.activeRequestId] ? state.activeRequestId : null;
  return {
    ...(matches ? state : {}),
    sessionId: target?.sessionId || null,
    contextGeneration: target?.contextGeneration ?? null,
    messages: (state.messages || []).filter(message => belongs(message)
      // Model-context eligibility and action expiry do not govern visibility.
      // Only an explicit navigation-only acknowledgement is transient here.
      && !message.commandDeleted && message.channel !== 'navigation'),
    requestPresentations,
    activeRequestId,
    latestRequestId: requestPresentations[state.latestRequestId] ? state.latestRequestId : null,
    isTyping: Boolean(activeRequestId && state.isTyping),
    cancellingRequest: Boolean(activeRequestId && state.cancellingRequest),
    requestIdentityUnavailable: matches && state.requestIdentityUnavailable,
    hasTranscriptSnapshot: matches && state.hasTranscriptSnapshot,
    historyStatus: matches ? state.historyStatus : 'loading',
  };
}
