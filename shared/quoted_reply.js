const OPEN = '[[HASHI_QUOTE_V1]]';
const CLOSE = '[[/HASHI_QUOTE_V1]]';

function stripControl(value) {
  return String(value || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '');
}

function clean(value, maximum = 512) {
  return stripControl(value).slice(0, maximum);
}

export function normalizeQuotedReply(value = {}) {
  const text = stripControl(value.text).trim();
  if (!text) return null;
  const generation = Number(value.contextGeneration ?? value.context_generation);
  return {
    agent_id: clean(value.agentId ?? value.agent_id, 256),
    session_id: clean(value.sessionId ?? value.session_id, 256),
    context_generation: Number.isSafeInteger(generation) && generation >= 0 ? generation : null,
    message_ref: clean(value.messageRef ?? value.message_ref, 512),
    author: clean(value.author, 240),
    role: ['user', 'assistant'].includes(value.role) ? value.role : '',
    timestamp: clean(value.timestamp, 64),
    text,
    // Historical quotes were truncated before storage and carry this flag.
    // New quotes keep their full text, so only an explicit true is preserved.
    ...(value.truncated === true ? { truncated: true } : {}),
  };
}

export function encodeQuotedReply(value, replyText = '') {
  const quote = normalizeQuotedReply(value);
  const reply = String(replyText || '');
  if (!quote) return reply;
  return `${OPEN}\n${JSON.stringify(quote)}\n${CLOSE}\n${reply}`;
}

export function parseQuotedReply(value) {
  const text = String(value || '');
  if (!text.startsWith(`${OPEN}\n`)) return { quote: null, body: text };
  const firstBreak = text.indexOf('\n');
  const secondBreak = text.indexOf('\n', firstBreak + 1);
  if (secondBreak < 0 || text.slice(secondBreak + 1, secondBreak + 1 + CLOSE.length) !== CLOSE) {
    return { quote: null, body: text };
  }
  const afterClose = secondBreak + 1 + CLOSE.length;
  if (text[afterClose] !== '\n') return { quote: null, body: text };
  try {
    const parsed = JSON.parse(text.slice(firstBreak + 1, secondBreak));
    const quote = normalizeQuotedReply(parsed);
    if (!quote) return { quote: null, body: text };
    return { quote, body: text.slice(afterClose + 1) };
  } catch {
    return { quote: null, body: text };
  }
}

export function visibleQuotedReplyText(value) {
  return parseQuotedReply(value).body;
}

export const QUOTED_REPLY_PREVIEW_LIMIT = 4000;

export function quotedReplyPreview(text, limit = QUOTED_REPLY_PREVIEW_LIMIT) {
  const value = String(text || '');
  if (value.length <= limit) return { text: value, truncated: false };
  return { text: value.slice(0, limit), truncated: true };
}

export function copyableQuotedReplyText(value) {
  const { quote, body } = parseQuotedReply(value);
  if (!quote) return body;
  const attribution = [quote.author, quote.timestamp].filter(Boolean).join(' · ');
  const quotedBody = quote.truncated ? `${quote.text}…` : quote.text;
  return `${attribution ? `${attribution}\n` : ''}> ${quotedBody.replace(/\n/gu, '\n> ')}${body ? `\n\n${body}` : ''}`;
}
