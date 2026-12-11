import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {
  CHAT_WINDOW_SIZE, LATEST_TOLERANCE, OLDER_HISTORY_BATCH_SIZE, MAX_HISTORY_MESSAGES,
  captureListAnchor, distanceFromLatest, restoreListAnchor,
  captureConversationAnchor, restoreConversationAnchor,
  latestConversationWindow, reconcileReadingMessages,
  prependConversationWindow, conversationFollowAction, expandReadingWindowForOlderHistory,
} from './conversationScrollPolicy.js';

function listFixture(ids, scrollTop = 0) {
  const list = { scrollTop, clientHeight: 240, getBoundingClientRect: () => ({ top: 50 }) };
  list.rows = ids;
  list.querySelectorAll = () => list.rows.map((id, i) => ({
    dataset: { agentId: id },
    getBoundingClientRect: () => ({ top: 50 + i * 80 - list.scrollTop, bottom: 50 + (i + 1) * 80 - list.scrollTop }),
  }));
  return list;
}

test('a frozen window corrects a late input and final without inserting new messages', () => {
  const scope = { sessionId: 'session-mimi', contextGeneration: 1, runId: 'run-mimi', requestId: 'req-mimi' };
  const oldInput = { ...scope, role: 'user', content: 'input', canonical: false,
    messageRef: 'run:run-mimi:user', timestamp: '2026-10-28T14:16:32.316Z' };
  const oldFinal = { ...scope, role: 'assistant', content: 'done', canonical: true,
    kind: 'final', source: 'frontend-feed:final', messageRef: 'msg-final',
    timestamp: '2026-10-28T14:16:32.015Z' };
  const progress = { ...scope, role: 'assistant', content: 'working',
    activityTransient: true, messageRef: 'progress' };
  const input = { ...oldInput, canonical: true, sourceSequence: 2051, timestamp: '2026-10-28T13:40:54Z' };
  const final = { ...oldFinal, source: 'codex-cli', messageRef: 'run:run-mimi:assistant',
    identityAliases: ['msg-final'], sourceSequence: 2075, timestamp: '2026-10-28T14:16:31Z' };
  const newMessage = { role: 'assistant', content: 'new', messageRef: 'new' };
  const reading = [progress, oldFinal, oldInput];
  const corrected = reconcileReadingMessages(reading, [input, progress, final, newMessage]);
  assert.deepEqual(corrected, [input, progress, final]);
  assert.equal(corrected.includes(newMessage), false);
  assert.equal(reconcileReadingMessages(corrected, [input, progress, final, newMessage]), corrected);
});

test('a different session or run never replaces a frozen row with the same reference', () => {
  const original = { role: 'user', messageRef: 'same', content: 'old', sessionId: 'one', runId: 'r1' };
  const wrongSession = { ...original, canonical: true, content: 'new', sessionId: 'two' };
  const wrongRun = { ...original, canonical: true, content: 'new', runId: 'r2' };
  const reading = [original];
  assert.equal(reconcileReadingMessages(reading, [wrongSession, wrongRun]), reading);
});

test('near-bottom uses a tolerance and clamps fractional/overscroll distances', () => {
  assert.equal(distanceFromLatest({ scrollHeight: 1000, clientHeight: 500, scrollTop: 501 }), 0);
  assert.ok(distanceFromLatest({ scrollHeight: 1000, clientHeight: 500, scrollTop: 499.5 }) < LATEST_TOLERANCE);
  assert.ok(distanceFromLatest({ scrollHeight: 1000, clientHeight: 500, scrollTop: 100 }) > LATEST_TOLERANCE);
  assert.equal(CHAT_WINDOW_SIZE, 80);
});

test('leaving the latest edge keeps the existing bounded window intact', () => {
  const messages = Array.from({ length: 200 }, (_, index) => ({ id: index + 1 }));
  const window = latestConversationWindow(messages);
  assert.equal(window.length, CHAT_WINDOW_SIZE);
  assert.equal(window[0].id, 121);
  assert.equal(window.at(-1).id, 200);
});

test('each explicit older-history load reveals at most one earlier page', () => {
  const messages = Array.from({ length: 200 }, (_, index) => ({ id: index + 1, messageRef: `m-${index + 1}` }));
  const latest = latestConversationWindow(messages);
  const firstOlderPage = prependConversationWindow(messages, latest);
  const secondOlderPage = prependConversationWindow(messages, firstOlderPage);
  assert.equal(firstOlderPage.length, 160);
  assert.equal(firstOlderPage[0].id, 41);
  assert.equal(secondOlderPage.length, 200);
  assert.equal(secondOlderPage[0].id, 1);
});

test('reordering a list preserves the visible agent and its offset', () => {
  const list = listFixture(['a', 'b', 'c', 'd', 'e'], 170);
  const anchor = captureListAnchor(list);
  assert.equal(anchor.id, 'c');
  assert.equal(anchor.offset, -10);
  list.rows = ['e', 'a', 'b', 'c', 'd'];
  restoreListAnchor(list, anchor);
  assert.equal(list.scrollTop, 250);
  assert.deepEqual(captureListAnchor(list), { ...anchor, scrollTop: 250 });
});

test('at the list top new conversations are visible without artificial scrolling', () => {
  const list = listFixture(['a', 'b']);
  const anchor = captureListAnchor(list);
  list.rows = ['new', 'a', 'b'];
  restoreListAnchor(list, anchor);
  assert.equal(list.scrollTop, 0);
});

test('hidden lists cannot overwrite their retained anchor', () => {
  const list = listFixture(['a', 'b'], 80);
  const anchor = captureListAnchor(list);
  list.clientHeight = 0;
  assert.equal(captureListAnchor(list), null);
  restoreListAnchor(list, anchor);
  assert.equal(list.scrollTop, 80);
});

test('removed anchor rows fall back safely without interpolating agent IDs into selectors', () => {
  const list = listFixture(['a', 'b'], 80);
  const anchor = captureListAnchor(list);
  list.rows = ['a'];
  restoreListAnchor(list, anchor);
  assert.equal(list.scrollTop, 80);
});

test('captureConversationAnchor and restoreConversationAnchor anchor view when historical messages are prepended', () => {
  const element = {
    clientHeight: 400,
    scrollHeight: 1000,
    scrollTop: 50,
    getBoundingClientRect: () => ({ top: 100 }),
    rows: [
      { key: 'msg-10', top: 110, bottom: 150 },
      { key: 'msg-11', top: 160, bottom: 200 },
    ],
    querySelectorAll: (sel) => {
      if (sel === '[data-message-key]') {
        return element.rows.map(r => ({
          dataset: { messageKey: r.key },
          getBoundingClientRect: () => ({ top: r.top, bottom: r.bottom }),
        }));
      }
      return [];
    },
  };

  const anchor = captureConversationAnchor(element);
  assert.ok(anchor);
  assert.equal(anchor.key, 'msg-10');
  assert.equal(anchor.offset, 10);

  // Prepend earlier messages, shifting msg-10 down
  element.rows = [
    { key: 'msg-8', top: 10, bottom: 50 },
    { key: 'msg-9', top: 60, bottom: 100 },
    { key: 'msg-10', top: 210, bottom: 250 },
    { key: 'msg-11', top: 260, bottom: 300 },
  ];
  element.scrollHeight = 1500;

  restoreConversationAnchor(element, anchor);
  assert.equal(element.scrollTop, 150); // 50 + (210 - 100) - 10 = 150
});

test('restoreConversationAnchor falls back to scroll height differential when anchored element is missing', () => {
  const element = {
    clientHeight: 400,
    scrollHeight: 1500,
    scrollTop: 50,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => [],
  };
  const anchor = { key: 'nonexistent', scrollHeight: 1000, scrollTop: 50 };
  restoreConversationAnchor(element, anchor);
  assert.equal(element.scrollTop, 550); // 50 + (1500 - 1000)
});

test('passive content growth keeps following instead of freezing the reading window', () => {
  assert.equal(conversationFollowAction({ distance: 240, following: true, userInitiated: false }), 'stick');
  assert.equal(conversationFollowAction({ distance: 240, following: true, userInitiated: true }), 'pause');
});

test('a real user gesture pauses, and any return to the bottom resumes follow', () => {
  assert.equal(conversationFollowAction({ distance: 400, following: true, userInitiated: true }), 'pause');
  assert.equal(conversationFollowAction({ distance: 10, following: true, userInitiated: true }), 'pause');
  assert.equal(conversationFollowAction({ distance: 10, following: false, userInitiated: false }), 'hold');
  assert.equal(conversationFollowAction({ distance: 1, following: false, userInitiated: false }), 'resume');
  assert.equal(conversationFollowAction({ distance: 400, following: false, userInitiated: true }), 'hold');
});

function historyFixture(count) {
  return Array.from({ length: count }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `message-${i}`,
    messageRef: `msg-${i}`,
    canonical: true,
    sessionId: 'ses-history',
    contextGeneration: 1,
    timestamp: `2026-11-01T10:${String(i % 60).padStart(2, '0')}:00.000Z`,
  }));
}

test('a following reader freezes a window so "load older" reveals the fetched page', () => {
  const messages = historyFixture(160);
  const liveWindow = latestConversationWindow(messages);
  const next = expandReadingWindowForOlderHistory({
    readingWindow: null,
    liveWindow,
    messages,
    contentVersion: 'v2',
    latestKey: 'msg-159',
    latestTime: '2026-11-25T00:00:00.000Z',
  });
  assert.ok(next, 'a request must never be a silent no-op while following');
  assert.equal(next.messages.length, CHAT_WINDOW_SIZE + OLDER_HISTORY_BATCH_SIZE);
  assert.equal(next.messages[0], messages[0]);
  assert.equal(next.messages[next.messages.length - 1], messages[messages.length - 1]);
  assert.equal(next.contentVersion, 'v2');
  assert.equal(next.latestKey, 'msg-159');
});

test('a frozen window keeps its rows and prepends a single older page', () => {
  const messages = historyFixture(240);
  const readingWindow = {
    messages: messages.slice(160), contentVersion: 'v9', latestKey: 'msg-239', latestTime: 't',
  };
  const next = expandReadingWindowForOlderHistory({
    readingWindow, liveWindow: latestConversationWindow(messages), messages,
  });
  assert.equal(next.messages.length, 160);
  assert.equal(next.messages[0], messages[80]);
  assert.equal(next.messages[next.messages.length - 1], messages[messages.length - 1]);
  assert.equal(next.contentVersion, 'v9', 'the frozen window keeps its own version');
});

test('a request that cannot reveal anything leaves the window untouched', () => {
  const messages = historyFixture(80);
  const atStart = { messages: messages.slice(0), contentVersion: 'v', latestKey: 'msg-79', latestTime: 't' };
  assert.equal(expandReadingWindowForOlderHistory({
    readingWindow: atStart, liveWindow: latestConversationWindow(messages), messages,
  }), atStart);
  assert.equal(expandReadingWindowForOlderHistory({
    readingWindow: null, liveWindow: messages.slice(0), messages,
  }), null, 'a following reader with nothing older keeps following');
});
