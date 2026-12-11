export function captureRequestOperation(environment, agentId, state, requestId) {
  const record = state?.requestPresentations?.[requestId];
  if (
    !environment?.namespace
    || environment.selecting === true
    || !agentId
    || !state?.sessionId
    || !Number.isSafeInteger(state.contextGeneration)
    || !record?.runId
    || record.sessionId !== state.sessionId
    || record.contextGeneration !== state.contextGeneration
    || state.activeRequestId !== requestId
  ) throw new Error('cancel_identity_unavailable');
  return Object.freeze({
    namespace: environment.namespace,
    agentId,
    sessionId: state.sessionId,
    contextGeneration: state.contextGeneration,
    requestId,
    runId: record.runId,
  });
}

export function requestOperationIsCurrent(operation, environment, state) {
  const record = state?.requestPresentations?.[operation.requestId];
  return environment?.selecting !== true
    && environment?.namespace === operation.namespace
    && state?.sessionId === operation.sessionId
    && state.contextGeneration === operation.contextGeneration
    && state.activeRequestId === operation.requestId
    && record?.runId === operation.runId
    && record?.sessionId === operation.sessionId
    && record.contextGeneration === operation.contextGeneration;
}

export function requestScopedUpdater(operation, readEnvironment, reduceAgent) {
  return (previous) => {
    const current = previous[operation.agentId];
    if (!requestOperationIsCurrent(operation, readEnvironment(), current)) return previous;
    const next = reduceAgent(current, operation);
    return next === current ? previous : { ...previous, [operation.agentId]: next };
  };
}

export function requestStateNoticeReducer(changes = {}, notices = []) {
  return (current) => {
    const existingRefs = new Set((current.messages || [])
      .map((message) => message.messageRef)
      .filter(Boolean));
    const uniqueNotices = notices.filter((message) => !existingRefs.has(message.messageRef));
    const changesState = Object.entries(changes).some(([key, value]) => current[key] !== value);
    if (!changesState && !uniqueNotices.length) return current;
    return {
      ...current,
      ...changes,
      messages: uniqueNotices.length
        ? [...(current.messages || []), ...uniqueNotices]
        : current.messages,
    };
  };
}
