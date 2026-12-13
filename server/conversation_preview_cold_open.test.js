import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationSummary } from '../src/features/chat-mode/conversationPolicy.js';
import { readColdPreviewPayload, COLD_MAX_PAGES, COLD_PAGE_SIZE } from './conversation_preview_cold_open.js';

const receipt = (index) => ({
  role: 'assistant',
  content: `**stored ${index}**`,
  channel: 'hchat-reply',
  hchatReplyFrom: { agent: 'kqs', instance: 'MSI' },
});
const dialogue = (text) => ({ role: 'user', content: text, channel: 'final', requestId: 'r-1' });

// Mirrors readTranscriptRecent(filePath, limit, before): skip `before` from the end.
const pageReader = (messages, size = COLD_PAGE_SIZE) => {
  const calls = [];
  const readPage = async (before) => {
    calls.push(before);
    const end = before > 0 ? Math.max(0, messages.length - before) : messages.length;
    return {
      messages: messages.slice(Math.max(0, end - size), end),
      offset: 4096,
      transcript_generation: 'g1',
    };
  };
  return { readPage, calls };
};

test('a cold page of nothing but receipts walks back to the last real exchange', async () => {
  const messages = [dialogue('please look at the invoice'), ...Array.from({ length: 70 }, (_, i) => receipt(i))];
  const { readPage, calls } = pageReader(messages);
  const payload = await readColdPreviewPayload({ readPage });
  const summary = conversationSummary(payload.messages);
  assert.equal(summary.receiptOnly, false);
  assert.match(summary.preview, /invoice/);
  assert.deepEqual(calls, [0, 60]);
  assert.equal(payload.offset, 4096);
});

test('a conversation that is receipts all the way down stays a receipt and stays bounded', async () => {
  const messages = Array.from({ length: 400 }, (_, i) => receipt(i));
  const { readPage, calls } = pageReader(messages);
  const payload = await readColdPreviewPayload({ readPage });
  const summary = conversationSummary(payload.messages);
  assert.equal(summary.receiptOnly, true);
  assert.match(summary.receiptSender, /kqs/);
  assert.equal(summary.preview, '');
  assert.equal(calls.length, COLD_MAX_PAGES);
  assert.deepEqual(calls, [0, 60, 120, 180, 240]);
});

test('a newest page that already holds dialogue is read once', async () => {
  const messages = [...Array.from({ length: 40 }, (_, i) => receipt(i)), dialogue('hello there')];
  const { readPage, calls } = pageReader(messages);
  const payload = await readColdPreviewPayload({ readPage });
  assert.deepEqual(calls, [0]);
  assert.equal(conversationSummary(payload.messages).receiptOnly, false);
});

test('an empty conversation never pages back', async () => {
  const { readPage, calls } = pageReader([]);
  const payload = await readColdPreviewPayload({ readPage });
  assert.equal(payload.messages.length, 0);
  assert.deepEqual(calls, [0]);
});
