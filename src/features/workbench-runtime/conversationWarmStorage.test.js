import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import {
  compatibleWarmStates,
  conversationWarmRecord,
  createConversationWarmStorage,
  CONVERSATION_WARM_MAX_MESSAGES,
} from './conversationWarmStorage.js';
import { applyTranscriptSnapshot, transcriptSnapshotFingerprint } from './transcriptStatePolicy.js';

function readyState(sessionId, count = 1) {
  return {
    sessionId,
    contextGeneration: 3,
    hasTranscriptSnapshot: true,
    historyStatus: 'ready',
    historyOffset: 123,
    messages: Array.from({ length: count }, (_, index) => ({
      role: 'assistant',
      content: `message-${index}`,
      messageRef: `message-${index}`,
      sessionId,
      contextGeneration: 3,
    })),
  };
}

test('warm restore reconciles authoritative order even when the snapshot cursor is unchanged', () => {
  const scope = { sessionId: 'session-mimi', contextGeneration: 1, runId: 'run-mimi', requestId: 'req-mimi' };
  const input = { ...scope, role: 'user', content: 'input', canonical: true, sourceSequence: 2051,
    messageRef: 'run:run-mimi:user', timestamp: '2026-10-28T13:40:54Z' };
  const final = { ...scope, role: 'assistant', content: 'done', canonical: true, sourceSequence: 2075,
    messageRef: 'run:run-mimi:assistant', kind: 'final', timestamp: '2026-10-28T14:16:31Z' };
  const snapshot = { status: 'ready', messages: [input, final], sessionId: scope.sessionId,
    contextGeneration: 1, offset: 500, payload: { message_cursor: 2075, history_complete: false } };
  const record = conversationWarmRecord('scope', 'agent', {
    ...readyState(scope.sessionId), contextGeneration: 1,
    messages: [final, input], historyOffset: 500,
    transcriptSnapshotFingerprint: transcriptSnapshotFingerprint(snapshot),
  });
  const restored = compatibleWarmStates([record], [{ id: 'agent', frontend_session_id: scope.sessionId }]).agent;
  assert.equal(restored.warmReconciliationPending, true);
  const reconciled = applyTranscriptSnapshot(restored, snapshot, restored.messages);
  assert.deepEqual(reconciled.messages.map(message => message.role), ['user', 'assistant']);
  assert.equal(reconciled.warmReconciliationPending, false);
});

test('warm conversation records retain only the latest 60 committed messages', () => {
  const record = conversationWarmRecord('scope-a', 'agent', readyState('session-a', 75), 100);
  assert.equal(record.state.messages.length, CONVERSATION_WARM_MAX_MESSAGES);
  assert.equal(record.state.messages[0].content, 'message-15');
  assert.equal(record.state.messages.at(-1).content, 'message-74');
  assert.equal(record.state.olderHistoryComplete, false);
});

test('warm conversation storage restores only the exact verified namespace and current Session', async () => {
  const indexedDB = new IDBFactory();
  const storage = createConversationWarmStorage({ indexedDB });
  const now = Date.now();
  await storage.putMany([
    conversationWarmRecord('scope-hashi4', 'agent', readyState('session-current'), now - 100),
    conversationWarmRecord('scope-lab', 'agent', readyState('session-lab'), now),
  ]);

  const hashi4Rows = await storage.loadNamespace('scope-hashi4');
  assert.equal(hashi4Rows.length, 1);
  assert.deepEqual(
    Object.keys(compatibleWarmStates(hashi4Rows, [{ id: 'agent', frontend_session_id: 'session-current' }])),
    ['agent'],
  );
  assert.deepEqual(
    compatibleWarmStates(hashi4Rows, [{ id: 'agent', frontend_session_id: 'session-replaced' }]),
    {},
    'a changed Session must not display the previous Session cache',
  );
  assert.equal((await storage.loadNamespace('scope-unknown')).length, 0);
});

test('warm cache counts nested content before enforcing its storage limit', async () => {
  const state = readyState('session');
  state.messages = [{ role: 'assistant', content: 'small', detail: { text: 'x'.repeat(21 * 1024 * 1024) } }];
  const record = conversationWarmRecord('scope', 'agent', state);
  assert.ok(record.byteEstimate > 40 * 1024 * 1024);
  const storage = createConversationWarmStorage({ indexedDB: new IDBFactory() });
  await storage.putMany([record]);
  assert.deepEqual(await storage.loadNamespace('scope'), []);
});

test('an oversized newer snapshot removes the stale row and is not reported saved', async () => {
  const storage = createConversationWarmStorage({ indexedDB: new IDBFactory() });
  const previous = conversationWarmRecord('scope', 'agent', readyState('old-session'));
  await storage.putMany([previous]);
  const nextState = readyState('new-session');
  nextState.messages[0].detail = { text: 'x'.repeat(21 * 1024 * 1024) };
  const oversized = conversationWarmRecord('scope', 'agent', nextState);
  const smallReplacement = conversationWarmRecord('scope', 'agent', readyState('replacement'));
  assert.deepEqual(await storage.putMany([smallReplacement, oversized]), []);
  assert.deepEqual(await storage.loadNamespace('scope'), []);
});

test('deep warm data is sanitized without losing valid content; cycles are rejected', () => {
  const nested = { text: 'deep content', objectUrl: 'blob:private', commandUI: { secret: 'private' } };
  let value = nested;
  for (let index = 0; index < 20; index += 1) value = { child: value };
  const state = readyState('session');
  state.messages = [{ role: 'assistant', content: 'visible', detail: value }];
  const record = conversationWarmRecord('scope', 'agent', state);
  let restored = record.state.messages[0].detail;
  for (let index = 0; index < 20; index += 1) restored = restored.child;
  assert.deepEqual(restored, { text: 'deep content' });
  assert.doesNotThrow(() => structuredClone(record));
  const cyclic = { text: 'cycle' };
  cyclic.self = cyclic;
  state.messages = [{ role: 'assistant', content: 'visible', detail: cyclic }];
  assert.equal(conversationWarmRecord('scope', 'agent', state), null);
});

test('preview-only and transient states never become durable warm conversations', () => {
  assert.equal(conversationWarmRecord('scope', 'agent', {
    sessionId: 'session',
    hasTranscriptSnapshot: false,
    messages: [{ content: 'preview' }],
  }), null);
  const record = conversationWarmRecord('scope', 'agent', {
    ...readyState('session'),
    messages: [
      { content: 'committed', messageRef: 'committed' },
      { content: 'typing', activityTransient: true },
      { content: 'optimistic', optimistic: true },
    ],
  });
  assert.deepEqual(record.state.messages.map((message) => message.content), ['committed']);
});
