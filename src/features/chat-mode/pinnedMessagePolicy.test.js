import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LEGACY_PINNED_CHAT_MESSAGE_STORAGE_KEY,
  PINNED_CHAT_MESSAGE_STORAGE_KEY,
  createPinnedChatMessage,
  isPinnedChatMessage,
  normalizePinnedChatMessage,
  pinnedChatMessageFromRemote,
  pinnedChatMessageToRemote,
  readPinnedChatMessage,
  readPinnedChatMessages,
  stablePinnedMessageRef,
  writePinnedChatMessage,
} from './pinnedMessagePolicy.js';

function memoryStorage() {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function pinnedMessage(id, content = '<b>Important</b>\n<code>answer</code>', agentId = 'akane') {
  return createPinnedChatMessage({
    agent: { id: agentId, displayName: agentId === 'akane' ? 'Akane' : 'Miki' },
    message: {
      role: 'assistant',
      content,
      contentFormat: 'telegram-html',
      timestamp: '2026-08-09T06:15:00.000Z',
    },
    messageKey: id,
    now: new Date('2026-08-09T06:16:00.000Z'),
  });
}

test('pinned message snapshot keeps copyable text without Telegram presentation tags', () => {
  const message = pinnedMessage('message-1');

  assert.equal(message.content, 'Important\nanswer');
  assert.equal(message.sourceAgentId, 'akane');
  assert.equal(message.sourceAgentName, 'Akane');
  assert.match(message.messageRef, /^legacy:[a-f0-9]{16}$/u);
  assert.equal(message.pinnedAt, '2026-08-09T06:16:00.000Z');
  assert.equal(isPinnedChatMessage(message, 'akane', 'message-1'), true);
  assert.equal(isPinnedChatMessage(message, 'akane', 'message-2'), false);
});

test('canonical refs and deterministic legacy refs survive cross-device serialization', () => {
  const canonical = createPinnedChatMessage({
    agent: { id: 'akane', displayName: 'Akane' },
    message: {
      messageRef: 'run:req-1:assistant',
      sessionId: 'session-1',
      role: 'assistant',
      content: 'Canonical answer',
    },
    messageKey: 'run:req-1:assistant',
    now: new Date('2026-08-09T06:16:00.000Z'),
  });
  assert.equal(canonical.messageRef, 'run:req-1:assistant');
  assert.equal(canonical.sourceSessionId, 'session-1');
  assert.deepEqual(pinnedChatMessageFromRemote(pinnedChatMessageToRemote(canonical)), canonical);

  const legacyMessage = { role: 'assistant', content: 'Same old answer', timestamp: '2026-08-09T06:15:00.000Z' };
  assert.equal(stablePinnedMessageRef(legacyMessage), stablePinnedMessageRef({ ...legacyMessage }));
});

test('v2 session storage keeps one independent pinned message per Agent', () => {
  const storage = memoryStorage();
  const akane = pinnedMessage('message-a');
  const miki = pinnedMessage('message-b', '<b>Miki pin</b>', 'miki');

  assert.equal(writePinnedChatMessage('akane', akane, storage), true);
  assert.equal(writePinnedChatMessage('miki', miki, storage), true);
  assert.equal(readPinnedChatMessage('akane', storage).messageKey, 'message-a');
  assert.equal(readPinnedChatMessage('miki', storage).messageKey, 'message-b');
  assert.deepEqual(Object.keys(readPinnedChatMessages(storage)).sort(), ['akane', 'miki']);
  assert.equal(storage.values.has(PINNED_CHAT_MESSAGE_STORAGE_KEY), true);

  assert.equal(writePinnedChatMessage('akane', null, storage), true);
  assert.equal(readPinnedChatMessage('akane', storage), null);
  assert.equal(readPinnedChatMessage('miki', storage).content, 'Miki pin');
});

test('v1 global pin is discarded and never migrated into the per-Agent v2 map', () => {
  const storage = memoryStorage();
  storage.setItem(LEGACY_PINNED_CHAT_MESSAGE_STORAGE_KEY, JSON.stringify({
    schemaVersion: 1,
    ...pinnedMessage('legacy'),
  }));

  assert.deepEqual(readPinnedChatMessages(storage), {});
  assert.equal(storage.values.has(LEGACY_PINNED_CHAT_MESSAGE_STORAGE_KEY), false);
  assert.equal(storage.values.has(PINNED_CHAT_MESSAGE_STORAGE_KEY), false);
});

test('malformed or unavailable session storage fails closed without exposing content', () => {
  const storage = memoryStorage();
  storage.setItem(PINNED_CHAT_MESSAGE_STORAGE_KEY, '{not-json');
  assert.deepEqual(readPinnedChatMessages(storage), {});
  assert.equal(storage.values.has(PINNED_CHAT_MESSAGE_STORAGE_KEY), false);
  assert.equal(normalizePinnedChatMessage({ content: 'missing identity' }), null);

  storage.setItem(PINNED_CHAT_MESSAGE_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, pins: {} }));
  assert.deepEqual(readPinnedChatMessages(storage), {});
  assert.equal(storage.values.has(PINNED_CHAT_MESSAGE_STORAGE_KEY), false);

  const blockedStorage = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
    removeItem() { throw new Error('blocked'); },
  };
  assert.deepEqual(readPinnedChatMessages(blockedStorage), {});
  assert.equal(writePinnedChatMessage('akane', pinnedMessage('message-3'), blockedStorage), false);
});
