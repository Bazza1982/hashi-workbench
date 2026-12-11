import { stripChatPathEnvelope } from './chat_path_attachments.js';
import { createHash } from 'node:crypto';
import { telegramHtmlText } from '../src/features/chat-panel/telegramHtmlPolicy.js';
import { parseQuotedReply } from '../shared/quoted_reply.js';

export class ChatSearchError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
export const searchError = (code, status = 400) => new ChatSearchError(code, status);
export const SEARCH_RESPONSE_BYTES = 16 * 1024 * 1024;

/** The Session API can include non-visible/internal records: never forward its
 * response or content blocks to the browser or a debug-content logger. */
export async function readSearchJson(response, maximum = SEARCH_RESPONSE_BYTES) {
  const declared = Number(response.headers?.get('content-length') || 0);
  if (declared > maximum) {
    void response.body?.cancel?.().catch(() => {});
    throw searchError('search_source_too_large', 413);
  }
  if (!response.body?.getReader) throw searchError('search_source_invalid', 502);
  const reader = response.body.getReader();
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        void reader.cancel().catch(() => {});
        throw searchError('search_source_too_large', 413);
      }
      chunks.push(Buffer.from(value));
    }
    const payload = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('invalid');
    return payload;
  } catch (error) {
    if (error instanceof ChatSearchError || error?.name === 'AbortError' || error?.name === 'TimeoutError') throw error;
    throw searchError('search_source_invalid', 502);
  } finally { reader.releaseLock(); }
}

const identity = (value) => typeof value === 'string' && value.length > 0 && value.length <= 512
  && !/[\u0000-\u001f\u007f]/u.test(value) ? value : null;

export function normalizeSearchMessage(raw, { agentId, session, source = 'session' }) {
  if (!raw || typeof raw !== 'object' || !['user', 'assistant'].includes(raw.role)) return null;
  if (source === 'session' ? raw.visibility !== 'visible' : raw.visibility && raw.visibility !== 'visible') return null;
  if (raw.deleted === true || raw.op === 'delete' || raw.activityTransient === true
      || raw.presentation_enabled === false || raw.delivery_class === 'internal') return null;
  const context = raw.message_context && typeof raw.message_context === 'object' ? raw.message_context : {};
  const kind = String(raw.kind || context.kind || '');
  if (['typing', 'tool', 'tool_call', 'tool_result', 'reasoning_delta', 'thinking_delta'].includes(kind)) return null;
  const sessionId = identity(raw.session_id || session?.session_id);
  if (!sessionId || (raw.session_id && raw.session_id !== session?.session_id)) return null;
  const generation = raw.context_generation ?? session?.context_generation;
  if (!Number.isSafeInteger(generation) || generation < 0) return null;
  const messageId = identity(raw.message_id);
  const ref = messageId ? `message:${messageId}` : identity(raw.message_ref);
  if (!ref) return null; // Never invent message identity from text, time, or array index.
  const ordinal = raw.ordinal ?? raw.source_sequence;
  const format = raw.content_format || context.content_format || (raw.parse_mode === 'HTML' ? 'telegram-html' : 'plain-text');
  const rawText = typeof raw.text === 'string' ? stripChatPathEnvelope(raw.text) : '';
  if (!rawText) return null;
  const quoted = parseQuotedReply(rawText);
  const visibleText = quoted.body;
  if (!visibleText && !quoted.quote) return null;
  // Public display text only. Do not expose message_context, content JSON,
  // authorization evidence, local_ref, attachment bytes, paths, or hashes.
  const displayText = format === 'telegram-html' ? telegramHtmlText(visibleText) : visibleText;
  return {
    agent_id: agentId, session_id: sessionId, context_generation: generation,
    message_ref: ref, message_id: messageId,
    source_ref: identity(raw.message_ref),
    ordinal: Number.isSafeInteger(ordinal) && ordinal >= 0 ? ordinal : null,
    role: raw.role, text: displayText,
    ...(quoted.quote ? { quoted_reply: quoted.quote } : {}),
    content_format: format === 'markdown' ? 'markdown' : 'plain-text',
    timestamp: validTime(raw.created_at || raw.timestamp || raw.ts),
    source,
  };
}

function validTime(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d{2}:?\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

export function searchMessageIdentity(row) {
  return JSON.stringify([row.agent_id, row.session_id, row.context_generation, row.message_ref]);
}
export function searchResultId(row) {
  return createHash('sha256').update(searchMessageIdentity(row)).digest('hex').slice(0, 40);
}
export function visibleSession(raw, agentId) {
  if (!raw || !identity(raw.session_id) || raw.agent_id !== agentId || !['active', 'archived'].includes(raw.status)) return false;
  return Number.isSafeInteger(raw.context_generation) && raw.context_generation >= 0;
}
