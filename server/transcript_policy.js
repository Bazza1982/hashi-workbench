import crypto from 'node:crypto';
import { stripChatPathEnvelope } from './chat_path_attachments.js';

export function parseTranscriptMessage(line, lineOffset = 0) {
  if (!line?.trim()) return null;
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  if (!record?.text || !['user', 'assistant', 'thinking'].includes(record.role)) return null;
  // The envelope carried the path directions the user sent with this turn. The
  // visible text is what follows it, but the row has to keep the fact that those
  // directions were part of the send: the sender only treats a "/" line as a
  // command when it carried nothing, and the relay wait reads the same rule.
  const content = stripChatPathEnvelope(record.text);
  return {
    ...record,
    role: record.role,
    content,
    ...(content === String(record.text) ? {} : { path_directions: true }),
    source: record.source || '',
    timestamp: record.timestamp || null,
    message_ref: `transcript:${lineOffset}:${crypto.createHash('sha256').update(line, 'utf8').digest('hex').slice(0, 20)}`,
  };
}

export function parseTranscriptText(text, baseOffset = 0) {
  const messages = [];
  let cursor = baseOffset;
  for (const match of String(text || '').matchAll(/[^\r\n]*(?:\r\n|\n|$)/g)) {
    const segment = match[0];
    const line = segment.replace(/\r?\n$/, '');
    if (line) {
      const record = parseTranscriptMessage(line, cursor);
      if (record) messages.push(record);
    }
    cursor += Buffer.byteLength(segment, 'utf8');
  }
  return messages;
}
