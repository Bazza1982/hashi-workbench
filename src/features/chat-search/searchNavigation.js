import { encodeQuotedReply, parseQuotedReply } from '../../../shared/quoted_reply.js';

export function projectSearchContextMessages(data = {}) {
  const rows = Array.isArray(data.messages) ? data.messages : [];
  return rows.map((message) => ({
    role: message.role,
    content: message.quoted_reply ? encodeQuotedReply(message.quoted_reply, message.text) : message.text,
    contentFormat: message.content_format || 'markdown',
    timestamp: message.timestamp || '',
    messageRef: message.message_ref,
    searchOriginal: true,
  }));
}

export function searchContextMatchesCurrentSession(data, state) {
  if (!data || !state) return false;
  return data.session_id === state.sessionId
    && data.context_generation === state.contextGeneration;
}

export function quotedReplyFromSearchMessage({ message, location, author }) {
  if (!message || !location) return null;
  const parsed = parseQuotedReply(message.content || '');
  const body = parsed.body.trim();
  if (!body) return null;
  return {
    agentId: location.agentId,
    sessionId: location.sessionId,
    contextGeneration: location.contextGeneration,
    messageRef: message.messageRef,
    author,
    role: message.role,
    timestamp: message.timestamp || '',
    text: body,
  };
}
