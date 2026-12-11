import test from 'node:test';
import assert from 'node:assert/strict';
import { copyableQuotedReplyText, encodeQuotedReply, normalizeQuotedReply, parseQuotedReply, quotedReplyPreview, visibleQuotedReplyText } from './quoted_reply.js';

test('long quoted replies are preserved without silent truncation', () => {
  const longText = '长'.repeat(6000);
  const encoded = encodeQuotedReply({ author: '西施', text: longText }, '继续');
  const parsed = parseQuotedReply(encoded);
  assert.equal(parsed.quote.text, longText);
  assert.equal(parsed.quote.truncated, undefined);
  assert.ok(copyableQuotedReplyText(encoded).includes(longText));
});

test('historical truncation metadata survives normalization and copy', () => {
  const historical = normalizeQuotedReply({
    author: '西施',
    text: 'A'.repeat(4000),
    truncated: true,
  });
  assert.equal(historical.truncated, true);

  const encoded = encodeQuotedReply(historical, '继续');
  const parsed = parseQuotedReply(encoded);
  assert.equal(parsed.quote.truncated, true);
  assert.match(copyableQuotedReplyText(encoded), /…/u);

  const complete = normalizeQuotedReply({ author: '西施', text: 'A'.repeat(4500) });
  assert.equal(complete.truncated, undefined);
});

test('the display layer bounds a long preview while data and copy keep the full text', () => {
  const longText = '长'.repeat(6000);
  const preview = quotedReplyPreview(longText);
  assert.equal(preview.text.length, 4000);
  assert.equal(preview.truncated, true);

  const shortPreview = quotedReplyPreview('短引用');
  assert.deepEqual(shortPreview, { text: '短引用', truncated: false });

  const encoded = encodeQuotedReply({ author: '西施', text: longText }, '继续');
  assert.ok(copyableQuotedReplyText(encoded).includes(longText));
  assert.equal(parseQuotedReply(encoded).quote.text, longText);
});

test('quoted reply envelope round-trips stable source identity and visible body', () => {
  const encoded = encodeQuotedReply({
    agentId: 'xishi', sessionId: 'ses-old', contextGeneration: 3,
    messageRef: 'message:abc', author: '西施', role: 'assistant',
    timestamp: '2026-09-16T12:45:00Z', text: '恢复完成。\n清理 .orig。',
  }, '这个当时为什么发生？');
  const parsed = parseQuotedReply(encoded);
  assert.equal(parsed.body, '这个当时为什么发生？');
  assert.equal(parsed.quote.agent_id, 'xishi');
  assert.equal(parsed.quote.session_id, 'ses-old');
  assert.equal(parsed.quote.context_generation, 3);
  assert.equal(parsed.quote.message_ref, 'message:abc');
  assert.equal(parsed.quote.text, '恢复完成。\n清理 .orig。');
  assert.equal(visibleQuotedReplyText(encoded), '这个当时为什么发生？');
  assert.match(copyableQuotedReplyText(encoded), /^西施 · 2026-09-16T12:45:00Z\n> 恢复完成。/u);
});

test('malformed or ordinary text is never stripped', () => {
  assert.deepEqual(parseQuotedReply('hello'), { quote: null, body: 'hello' });
  const malformed = '[[HASHI_QUOTE_V1]]\nnot-json\n[[/HASHI_QUOTE_V1]]\nhello';
  assert.equal(parseQuotedReply(malformed).body, malformed);
});
