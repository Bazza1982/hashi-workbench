const OPAQUE_CURSOR = /^[A-Za-z0-9._-]{1,2048}$/;

export function agentHistoryAnchor(messages = [], sessionId = null) {
  if (!sessionId) return null;
  const ordinals = messages
    .filter(message => message?.canonical === true && message.sessionId === sessionId)
    .map(message => message.sourceSequence)
    .filter(ordinal => Number.isSafeInteger(ordinal) && ordinal > 0);
  if (!ordinals.length) return null;
  return { sessionId, ordinal: Math.min(...ordinals) };
}

export function agentHistoryRequestUrl(agentId, {
  cursor = null,
  sessionId = null,
  messages = [],
  limit = 80,
  offset = 0,
} = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new Error('agent_history_limit_invalid');
  }
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    if (typeof cursor !== 'string' || !OPAQUE_CURSOR.test(cursor)) {
      throw new Error('agent_history_cursor_invalid');
    }
    params.set('cursor', cursor);
  } else {
    const anchor = agentHistoryAnchor(messages, sessionId);
    if (anchor) {
      params.set('before_session_id', anchor.sessionId);
      params.set('before_ordinal', String(anchor.ordinal));
      if (Number.isSafeInteger(offset) && offset > 0) params.set('offset', String(offset));
    }
  }
  return `/api/transcript/${encodeURIComponent(agentId)}/history?${params}`;
}

export function historyPageProgress(payload = {}, decodedMessages = [], previousCursor = null) {
  const hasCursorContract = Object.prototype.hasOwnProperty.call(payload, 'next_cursor');
  if (hasCursorContract) {
    const nextCursor = payload.next_cursor;
    if (nextCursor !== null && (typeof nextCursor !== 'string' || !OPAQUE_CURSOR.test(nextCursor))) {
      throw new Error('agent_history_cursor_invalid');
    }
    if (payload.history_complete !== true && nextCursor === null) {
      throw new Error('agent_history_page_invalid');
    }
    if (nextCursor !== null && nextCursor === previousCursor) {
      throw new Error('agent_history_cursor_stalled');
    }
    return {
      complete: payload.history_complete === true || nextCursor === null,
      nextCursor,
    };
  }

  const ordinals = decodedMessages
    .map(message => message.sourceSequence)
    .filter(ordinal => Number.isSafeInteger(ordinal) && ordinal > 0);
  const earliest = ordinals.length ? Math.min(...ordinals) : null;
  return {
    complete: payload.history_complete === true
      || decodedMessages.length === 0
      || (earliest !== null && earliest <= 1),
    nextCursor: null,
  };
}
