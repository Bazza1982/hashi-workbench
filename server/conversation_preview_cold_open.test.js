import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationSummary } from '../src/features/chat-mode/conversationPolicy.js';
import { readColdPreviewPayload, COLD_MAX_PAGES, COLD_PAGE_SIZE } from './conversation_preview_cold_open.js';
import { parseTranscriptText } from './transcript_policy.js';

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

test('a budget-limited receipts scan does not claim to have reached the beginning', async () => {
  const messages = [dialogue('older than the budget'), ...Array.from({ length: 300 }, (_, i) => receipt(i))];
  const { readPage, calls } = pageReader(messages);
  const payload = await readColdPreviewPayload({ readPage });
  const summary = conversationSummary(payload.messages);
  assert.equal(summary.receiptOnly, true);
  assert.match(summary.receiptSender, /kqs/);
  assert.equal(summary.preview, '');
  assert.equal(payload.preview_history_complete, false);
  assert.equal(calls.length, COLD_MAX_PAGES);
  assert.deepEqual(calls, [0, 60, 120, 180, 240]);
});

test('an offline page with internal thinking keeps reading for genuine dialogue', async () => {
  const messages = [
    dialogue('actually visible'),
    { role: 'assistant', channel: 'thinking', content: 'private reasoning' },
    ...Array.from({ length: 59 }, (_, index) => receipt(index)),
  ];
  const { readPage, calls } = pageReader(messages);
  const payload = await readColdPreviewPayload({ readPage });
  assert.deepEqual(calls, [0, 60]);
  assert.equal(conversationSummary(payload.messages).preview, 'actually visible');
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

test('online preview follows the native history anchor and cursor without changing the live poll position', async () => {
  const canonical = (message, source_sequence, context_generation = 2) => ({
    ...message, session_id: 'live-session', context_generation, source_sequence, canonical: true,
  });
  const newest = {
    session_id: 'live-session', context_generation: 2, offset: 4096, message_cursor: 67,
    history_complete: false, messages: [canonical(receipt(66), 66), canonical(receipt(67), 67)],
  };
  const calls = [];
  const payload = await readColdPreviewPayload({
    readPage: async (skip) => {
      assert.equal(skip, 0, 'online recent cannot skip backward');
      return newest;
    },
    readHistory: async (request) => {
      calls.push(request);
      return request.cursor
        ? { history_complete: true, next_cursor: null, messages: [canonical(dialogue('current dialogue'), 1)] }
        : { history_complete: false, next_cursor: 'opaque.cursor', messages: [
          canonical(dialogue('must not borrow an earlier generation'), 64, 1),
          canonical(receipt(65), 65),
        ] };
    },
  });
  assert.deepEqual(calls, [
    { limit: COLD_PAGE_SIZE, beforeSessionId: 'live-session', beforeOrdinal: 66 },
    { limit: COLD_PAGE_SIZE, cursor: 'opaque.cursor' },
  ]);
  assert.equal(payload.offset, 4096);
  assert.equal(payload.message_cursor, 67);
  assert.equal(conversationSummary(payload.messages).preview, 'current dialogue');
});

test('an exhausted canonical archive does not prove an incomplete transcript is receipt-only', async () => {
  for (const complete of [true, false]) {
    const calls = [];
    const payload = await readColdPreviewPayload({
      readPage: async (_skip, limit) => {
        calls.push(limit);
        return {
          session_id: 'live', context_generation: 1, history_complete: limit === 200 && complete,
          messages: Array.from({ length: limit === 60 || !complete ? limit : 80 }, (_, index) => ({
            ...receipt(index), canonical: true, session_id: 'live', context_generation: 1, source_sequence: index + 1,
          })),
        };
      },
      readHistory: async () => ({ history_complete: true, next_cursor: null, messages: [] }),
    });
    assert.deepEqual(calls, [60, 200]);
    assert.equal(payload.preview_history_complete, complete);
  }
});

test('a legacy Bridge without history support can widen recent once', async () => {
  const calls = [];
  const messages = [dialogue('older bridge dialogue'), ...Array.from({ length: 80 }, (_, index) => receipt(index))];
  const payload = await readColdPreviewPayload({
    readPage: async (skip, limit) => {
      calls.push([skip, limit]);
      return { messages: messages.slice(-limit), history_complete: limit >= messages.length };
    },
    readHistory: async () => { throw new Error('no valid Session anchor to send'); },
  });
  assert.deepEqual(calls, [[0, COLD_PAGE_SIZE], [0, 200]]);
  assert.equal(conversationSummary(payload.messages).preview, 'older bridge dialogue');
});

// The offline transcript is the real shape: the receipt marker lives on
// presentation_channel, the sender on hchat_from_*, and nothing writes channel.
const transcriptRow = (record) => parseTranscriptText(`${JSON.stringify(record)}\n`)[0];
const offlineReceipt = (index) => transcriptRow({
  role: 'assistant',
  text: `stored ${index}`,
  presentation_channel: 'hchat-reply',
  hchat_from_agent: 'kqs',
  hchat_from_instance: 'MSI',
});
const offlineDialogue = (text) => transcriptRow({ role: 'user', text });

test('an offline transcript page of receipts still walks back to the last real exchange', async () => {
  const messages = [offlineDialogue('please look at the invoice'), ...Array.from({ length: 70 }, (_, i) => offlineReceipt(i))];
  const { readPage, calls } = pageReader(messages);
  const payload = await readColdPreviewPayload({ readPage });
  const summary = conversationSummary(payload.messages);
  assert.equal(summary.receiptOnly, false);
  assert.match(summary.preview, /invoice/);
  assert.deepEqual(calls, [0, 60]);
});

test('a receipt only offline transcript still names the peer that archived it', async () => {
  const messages = Array.from({ length: 3 }, (_, i) => offlineReceipt(i));
  const { readPage } = pageReader(messages);
  const payload = await readColdPreviewPayload({ readPage });
  const summary = conversationSummary(payload.messages);
  assert.equal(summary.receiptOnly, true);
  assert.equal(summary.preview, '');
  assert.match(summary.receiptSender, /kqs/);
  assert.equal(payload.preview_history_complete, true);
});
