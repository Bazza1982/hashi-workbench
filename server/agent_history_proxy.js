// HASHI cursors are opaque transport values.  Base64url payloads use only
// letters, digits, underscores and dashes; a versioned cursor may additionally
// use dots as separators without becoming a path or query-language token.
const OPAQUE_CURSOR = /^[A-Za-z0-9._-]{1,2048}$/;
const SAFE_ID = /^[^\u0000-\u001f\u007f]{1,512}$/u;

function invalid() {
  throw Object.assign(new Error('agent_history_request_invalid'), {
    code: 'agent_history_request_invalid',
    status: 400,
  });
}

function one(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') invalid();
  return String(value);
}

function integer(value, fallback, minimum, maximum) {
  const raw = one(value);
  if (raw === null) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) invalid();
  return parsed;
}

export function parseAgentHistoryRequest(query = {}) {
  const limit = integer(query.limit, 80, 1, 200);
  const offset = integer(query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const cursor = one(query.cursor);
  const beforeSessionId = one(query.before_session_id);
  const rawOrdinal = one(query.before_ordinal);
  const beforeOrdinal = rawOrdinal === null ? null : integer(rawOrdinal, null, 1, Number.MAX_SAFE_INTEGER);
  if (cursor !== null && !OPAQUE_CURSOR.test(cursor)) invalid();
  if (beforeSessionId !== null && !SAFE_ID.test(beforeSessionId)) invalid();
  if ((beforeSessionId === null) !== (beforeOrdinal === null)) invalid();
  if (cursor !== null && beforeSessionId !== null) invalid();
  return { limit, offset, cursor, beforeSessionId, beforeOrdinal };
}

export function agentHistoryPath(agentId, request) {
  const params = new URLSearchParams({ limit: String(request.limit) });
  if (request.cursor) params.set('cursor', request.cursor);
  else if (request.beforeSessionId) {
    params.set('before_session_id', request.beforeSessionId);
    params.set('before_ordinal', String(request.beforeOrdinal));
  }
  return `/api/v1/agents/${encodeURIComponent(agentId)}/history?${params}`;
}

export function validateAgentHistoryPayload(payload, limit) {
  if (!payload || payload.ok !== true || !Array.isArray(payload.messages)
      || payload.messages.length > limit || typeof payload.history_complete !== 'boolean'
      || !Object.prototype.hasOwnProperty.call(payload, 'next_cursor')) invalid();
  const cursor = payload.next_cursor;
  if (cursor !== null && (typeof cursor !== 'string' || !OPAQUE_CURSOR.test(cursor))) invalid();
  if ((payload.history_complete && cursor !== null) || (!payload.history_complete && cursor === null)) invalid();
  for (const message of payload.messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message)
        || typeof message.session_id !== 'string'
        || !Number.isSafeInteger(message.context_generation)
        || !Number.isSafeInteger(message.source_sequence)) invalid();
  }
  return payload;
}
