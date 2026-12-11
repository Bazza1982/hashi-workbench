function text(value) {
  return String(value || '').trim();
}

function generation(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function conversationPreviewScope({
  connectionId,
  instanceId,
  agentId,
  sessionId = '',
  contextGeneration = null,
  navigationEpoch,
}) {
  const value = {
    connectionId: text(connectionId).toLowerCase(),
    instanceId: text(instanceId).toLowerCase(),
    agentId: text(agentId),
    sessionId: text(sessionId),
    contextGeneration: generation(contextGeneration),
    navigationEpoch: Number(navigationEpoch),
  };
  if (!value.connectionId || !value.instanceId || !value.agentId
      || !Number.isSafeInteger(value.navigationEpoch) || value.navigationEpoch < 0) {
    throw new TypeError('Conversation preview scope is incomplete.');
  }
  return Object.freeze(value);
}

export function conversationPreviewScopeKey(scope) {
  const value = conversationPreviewScope(scope);
  return JSON.stringify([
    value.connectionId,
    value.instanceId,
    value.agentId,
    value.sessionId,
    value.contextGeneration,
    value.navigationEpoch,
  ]);
}

export function sameConversationPreviewScope(left, right) {
  try { return conversationPreviewScopeKey(left) === conversationPreviewScopeKey(right); }
  catch { return false; }
}

export class ConversationPreviewScopeCache {
  constructor({ maximum = 1024 } = {}) {
    this.maximum = maximum;
    this.records = new Map();
  }

  write(scope, value) {
    const key = conversationPreviewScopeKey(scope);
    if (value === null || value === undefined) {
      this.records.delete(key);
      return null;
    }
    const record = { scope: conversationPreviewScope(scope), value: structuredClone(value) };
    this.records.delete(key);
    this.records.set(key, record);
    while (this.records.size > this.maximum) {
      this.records.delete(this.records.keys().next().value);
    }
    return structuredClone(record.value);
  }

  read(scope) {
    const record = this.records.get(conversationPreviewScopeKey(scope));
    return record ? structuredClone(record.value) : null;
  }

  removeSession({ connectionId, instanceId, agentId, sessionId }) {
    const match = {
      connectionId: text(connectionId).toLowerCase(),
      instanceId: text(instanceId).toLowerCase(),
      agentId: text(agentId),
      sessionId: text(sessionId),
    };
    let removed = 0;
    for (const [key, record] of this.records) {
      if (record.scope.connectionId === match.connectionId
          && record.scope.instanceId === match.instanceId
          && record.scope.agentId === match.agentId
          && record.scope.sessionId === match.sessionId) {
        this.records.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}
