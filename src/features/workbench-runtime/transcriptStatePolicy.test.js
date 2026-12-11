import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCommandMessages, normalizeMessages } from '../chat-panel/messagePolicy.js';
import { conversationSummary } from '../chat-mode/conversationPolicy.js';
import {
  applyTranscriptSnapshot, decodeTranscript, mergeTranscriptMessages,
  resolveTranscriptRefreshTarget, shouldDeferNonSelectedTranscript,
  shouldExposeTranscriptFailure, transcriptLoadError, transcriptOffset,
  transcriptPollInterval,
} from './transcriptStatePolicy.js';

test('a call final refresh targets only its retained pinned Session and can wake it once', () => {
  const current = { sessionId: 'session-b', contextGeneration: 4 };
  const pinned = { sessionId: 'session-a', contextGeneration: 3 };
  const target = resolveTranscriptRefreshTarget({
    agentId: 'agent-a',
    activeConnectionId: 'connection-a',
    currentState: current,
    conversationStates: [['agent-a', current], ['agent-a', pinned]],
    pinnedScope: {
      connection_id: 'connection-a',
      agent_id: 'agent-a',
      session_id: 'session-a',
      context_generation: 3,
    },
  });
  assert.equal(target.state, pinned);
  assert.equal(shouldDeferNonSelectedTranscript({
    sessionId: 'session-a',
    selectedSessionId: 'session-b',
    snapshotRequired: false,
  }), true);
  assert.equal(shouldDeferNonSelectedTranscript({
    sessionId: 'session-a',
    selectedSessionId: 'session-b',
    snapshotRequired: true,
  }), false);
});

test('a call final refresh rejects stale connection, Agent, Session, and generation scopes', () => {
  const retained = { sessionId: 'session-a', contextGeneration: 3 };
  const base = {
    agentId: 'agent-a',
    activeConnectionId: 'connection-a',
    currentState: retained,
    conversationStates: [['agent-a', retained]],
  };
  for (const pinnedScope of [
    { connection_id: 'connection-old', agent_id: 'agent-a', session_id: 'session-a', context_generation: 3 },
    { connection_id: 'connection-a', agent_id: 'agent-b', session_id: 'session-a', context_generation: 3 },
    { connection_id: 'connection-a', agent_id: 'agent-a', session_id: 'session-old', context_generation: 3 },
    { connection_id: 'connection-a', agent_id: 'agent-a', session_id: 'session-a', context_generation: 2 },
  ]) assert.equal(resolveTranscriptRefreshTarget({ ...base, pinnedScope }), null);
});

const msg = (id, content = id, extra = {}) => ({
  messageRef: id, role: 'assistant', content, timestamp: `2026-01-01T00:00:${String(id.replace(/\D/g, '') || 0).padStart(2, '0')}Z`, ...extra,
});

test('terminal then snapshot retains independent commentary and thinking', () => {
  const thinking = msg('thinking1', 'compare', { role: 'thinking', activityTransient: true, activityRequestId: 'r', activityChannel: 'thinking' });
  const commentary = msg('commentary2', 'checkpoint', { activityTransient: true, activityRequestId: 'r', activityChannel: 'commentary' });
  const final = msg('answer3', 'done', { requestId: 'r', kind: 'final' });
  const state = { messages: [thinking, commentary], activeRequestId: null };
  const next = applyTranscriptSnapshot(state, { status: 'ready', messages: [final] }, state.messages);
  assert.deepEqual(new Set(next.messages.map(m => m.messageRef)), new Set(['thinking1', 'commentary2', 'answer3']));
});

test('the display window does not evict 240 independently visible activity items', () => {
  const activity = Array.from({ length: 240 }, (_, i) => msg(`event${i}`, `progress ${i}`, { activityTransient: true, activityChannel: 'commentary', activityRequestId: 'r' }));
  assert.equal(mergeTranscriptMessages(activity, [msg('final999', 'done', { kind: 'final', requestId: 'r' })]).filter(m => m.activityTransient).length, 240);
});

test('only the same logical provisional answer is upgraded by a final', () => {
  const thinking = msg('t1', 'thinking', { activityTransient: true, activityChannel: 'thinking', requestId: 'r' });
  const draft = msg('draft2', 'answer', { kind: 'provisional', requestId: 'r', logicalAnswerId: 'answer-r' });
  const final = msg('final3', 'answer completed', { kind: 'final', requestId: 'r', logicalAnswerId: 'answer-r', replacesId: 'draft2' });
  const merged = mergeTranscriptMessages([thinking, draft], [final]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0], thinking);
  assert.equal(merged[1].messageRef, 'draft2');
  assert.equal(merged[1].content, 'answer completed');
});

test('failed snapshots preserve cached messages and active cancellation/request state', () => {
  const messages = [msg('m1')];
  const state = { messages, activeRequestId: 'request-1', isTyping: true, cancellingRequest: true, hasTranscriptSnapshot: true };
  const next = applyTranscriptSnapshot(state, { status: 'error', messages: [] }, messages);
  assert.equal(next.messages, messages);
  assert.equal(next.activeRequestId, state.activeRequestId);
  assert.equal(next.cancellingRequest, true);
  assert.equal(next.isTyping, true);
  assert.equal(next.hasTranscriptSnapshot, true);
  assert.equal(next.historyStatus, 'error');
});

test('transport failures with no cache remain distinguishable from successful empty history', () => {
  assert.equal(transcriptLoadError().hasTranscriptSnapshot, undefined);
  const empty = applyTranscriptSnapshot({}, { status: 'ready', messages: [] });
  assert.equal(empty.hasTranscriptSnapshot, true);
  assert.equal(empty.historyStatus, 'ready');
  assert.deepEqual(empty.messages, []);
});

test('successful empty/reset snapshots do not retain stale session history', () => {
  const old = [msg('m1')];
  const next = applyTranscriptSnapshot({ messages: old }, { status: 'ready', messages: [] }, old);
  assert.deepEqual(next.messages, []);
});

test('current projection completion never closes cross-Session history and context changes reset its cursor', () => {
  const current = {
    messages: [msg('m1')],
    sessionId: 'session-1',
    contextGeneration: 1,
    olderHistoryCursor: 'opaque-page-2',
    olderHistoryComplete: false,
  };
  const sameContext = applyTranscriptSnapshot(current, {
    status: 'ready',
    messages: [msg('m1')],
    sessionId: 'session-1',
    contextGeneration: 1,
    historyComplete: true,
  }, current.messages);
  assert.equal(sameContext.olderHistoryComplete, false);
  assert.equal(sameContext.olderHistoryCursor, 'opaque-page-2');

  const freshContext = applyTranscriptSnapshot({ ...current, olderHistoryComplete: true }, {
    status: 'ready',
    messages: [],
    sessionId: 'session-1',
    contextGeneration: 2,
    historyComplete: true,
  }, current.messages);
  assert.equal(freshContext.olderHistoryComplete, false);
  assert.equal(freshContext.olderHistoryCursor, null);
});

test('a new Session keeps previous canonical messages as read-only history', () => {
  const oldMessage = msg('old1', 'previous conversation', {
    canonical: true,
    sessionId: 'session-old',
    contextGeneration: 1,
    commandUI: { menu_id: 'old-menu', revision: 1 },
  });
  const transient = msg('old-activity', 'still working', {
    activityTransient: true,
    sessionId: 'session-old',
    contextGeneration: 1,
  });
  const newMessage = msg('new2', 'new conversation', {
    canonical: true,
    sessionId: 'session-new',
    contextGeneration: 1,
  });
  const next = applyTranscriptSnapshot({
    messages: [oldMessage, transient],
    sessionId: 'session-old',
    contextGeneration: 1,
    hasTranscriptSnapshot: true,
    activeRequestId: 'request-old',
    isTyping: true,
    olderHistoryCursor: 'v1.page.signature',
    olderHistoryComplete: true,
  }, {
    status: 'ready',
    messages: [newMessage],
    sessionId: 'session-new',
    contextGeneration: 1,
  }, [oldMessage, transient]);

  assert.deepEqual(next.messages.map(message => message.content), [
    'previous conversation', 'new conversation',
  ]);
  assert.equal(next.messages[0].isHistorical, true);
  assert.equal(next.messages[0].commandUI, undefined);
  assert.equal(next.messages[1].isHistorical, undefined);
  assert.equal(next.activeRequestId, undefined);
  assert.equal(next.isTyping, undefined);
  assert.equal(next.olderHistoryCursor, null);
  assert.equal(next.historyBootstrapPending, true);
});

test('historical messages stay present while the current Session refreshes', () => {
  const historical = msg('old1', 'older conversation', {
    canonical: true,
    isHistorical: true,
    sessionId: 'session-old',
    contextGeneration: 1,
  });
  const current = msg('new2', 'current conversation', {
    canonical: true,
    sessionId: 'session-new',
    contextGeneration: 1,
  });
  const next = applyTranscriptSnapshot({
    messages: [historical, current],
    sessionId: 'session-new',
    contextGeneration: 1,
    hasTranscriptSnapshot: true,
  }, {
    status: 'ready',
    messages: [{ ...current }],
    sessionId: 'session-new',
    contextGeneration: 1,
  }, [historical, current]);

  assert.deepEqual(next.messages.map(message => message.content), [
    'older conversation', 'current conversation',
  ]);
  assert.equal(next.messages[0].isHistorical, true);
});

test('snapshot arrival retains concurrently sent drafts and request activity', () => {
  const old = msg('m1');
  const pending = msg('local2', 'new question', { role: 'user', optimistic: true, optimisticId: 'opt2' });
  const progress = msg('activity3', 'working', { activityTransient: true, activityRequestId: 'r' });
  const state = { messages: [old, pending, progress], activeRequestId: 'r', isTyping: true };
  const next = applyTranscriptSnapshot(state, { status: 'ready', messages: [old] }, [old]);
  assert.deepEqual(next.messages, [old, pending, progress]);
  assert.equal(next.isTyping, true);
});

test('snapshot acknowledgement replaces optimistic echoes without duplicating a message', () => {
  const pending = msg('local1', 'question', { role: 'user', optimistic: true });
  const canonical = msg('server2', 'question', { role: 'user' });
  const next = applyTranscriptSnapshot({ messages: [pending] }, { status: 'ready', messages: [canonical] }, []);
  assert.deepEqual(next.messages, [canonical]);
  for (const scope of [{ sessionId: 'other' }, { sessionId: 'same', contextGeneration: 2 }]) {
    const scopedPending = { ...pending, sessionId: 'same', contextGeneration: 1 };
    const scopedCanonical = { ...canonical, contextGeneration: 1, ...scope };
    assert.deepEqual(mergeTranscriptMessages([scopedPending], [scopedCanonical]), [scopedPending, scopedCanonical],
      'explicit Session/context mismatch is never an optimistic acknowledgement');
  }
});

test('a late compatibility input remains before its own final until canonical time arrives', () => {
  const scope = { session_id: 'session-mimi', context_generation: 1,
    request_id: 'request-mimi', run_id: 'run-mimi' };
  const [compatibility] = normalizeMessages([{ ...scope, role: 'user', text: 'Do the work',
    source: 'telegram', source_sequence: 973014, message_ref: 'run:run-mimi:user',
    ts: '2026-10-28T14:16:32.316Z', kind: 'message' }]);
  const final = { role: 'assistant', content: 'Done', source: 'frontend-feed:final',
    canonical: true, messageRef: 'result-mimi', kind: 'final',
    requestId: scope.request_id, runId: scope.run_id, sessionId: scope.session_id,
    contextGeneration: 1, timestamp: '2026-10-28T14:16:32.015Z' };
  const pending = mergeTranscriptMessages([final], [compatibility]);
  assert.deepEqual(pending.map(message => message.role), ['user', 'assistant']);
  const [canonical] = normalizeMessages([{ ...scope, role: 'user', text: 'Do the work',
    source: 'telegram', canonical: true, source_sequence: 2051,
    message_ref: 'run:run-mimi:user', created_at: '2026-10-28T13:40:54.016Z', kind: 'message' }]);
  const corrected = mergeTranscriptMessages(pending, [canonical]);
  assert.deepEqual(corrected.map(message => message.role), ['user', 'assistant']);
  assert.equal(corrected[0].timestamp, '2026-10-28T13:40:54.016Z');
  assert.equal(corrected[0].canonical, true);
  assert.equal(conversationSummary(corrected).message.role, 'assistant');
});

test('a partial snapshot keeps a compatibility input before the final from the same Run', () => {
  const scope = { session_id: 'session-mimi', context_generation: 1,
    request_id: 'request-mimi', run_id: 'run-mimi' };
  const [final, input] = normalizeMessages([
    { ...scope, role: 'assistant', text: 'Done', canonical: true, source_sequence: 2075,
      message_ref: 'run:run-mimi:assistant', created_at: '2026-10-28T14:16:32.015Z', kind: 'final' },
    { ...scope, role: 'user', text: 'Do the work', source: 'telegram', source_sequence: 973014,
      message_ref: 'run:run-mimi:user', ts: '2026-10-28T14:16:32.316Z', kind: 'message' },
  ]);
  for (const concurrent of [false, true]) {
    const current = concurrent ? { messages: [input], sessionId: scope.session_id, contextGeneration: 1 } : {};
    const snapshot = { status: 'ready', messages: concurrent ? [final] : [final, input],
      sessionId: scope.session_id, contextGeneration: 1, offset: 100 };
    const next = applyTranscriptSnapshot(current, snapshot, []);
    assert.deepEqual(next.messages.map(message => message.role), ['user', 'assistant']);
    assert.equal(next.messages[0].canonical, false, 'unknown input time is not invented');
  }
});

test('an older snapshot retains canonical messages received while it was loading', () => {
  const scope = { session_id: 'session-mimi', context_generation: 1 };
  const [old, input, final] = normalizeMessages([
    { ...scope, role: 'assistant', text: 'Earlier', canonical: true, source_sequence: 1,
      message_ref: 'old', created_at: '2026-10-28T13:00:00Z' },
    { ...scope, role: 'user', text: 'New input', canonical: true, source_sequence: 2,
      request_id: 'new-req', run_id: 'new-run', message_ref: 'run:new-run:user',
      created_at: '2026-10-28T13:40:54Z', kind: 'message' },
    { ...scope, role: 'assistant', text: 'New answer', canonical: true, source_sequence: 3,
      request_id: 'new-req', run_id: 'new-run', message_ref: 'run:new-run:assistant',
      created_at: '2026-10-28T14:16:32Z', kind: 'final' },
  ]);
  const next = applyTranscriptSnapshot({ messages: [old, input, final], sessionId: scope.session_id,
    contextGeneration: 1, warmReconciliationPending: true }, { status: 'ready', messages: [old],
    sessionId: scope.session_id, contextGeneration: 1, offset: 100 }, [old]);
  assert.deepEqual(next.messages.map(message => message.content), ['Earlier', 'New input', 'New answer']);
});

test('a concurrent canonical input keeps its sequence before a snapshot final', () => {
  const scope = { session_id: 'session-mimi', context_generation: 1,
    request_id: 'request-mimi', run_id: 'run-mimi' };
  const [input, final] = normalizeMessages([
    { ...scope, role: 'user', text: 'Do the work', canonical: true, source_sequence: 2051,
      message_ref: 'run:run-mimi:user', created_at: '2026-10-28T13:40:54Z', kind: 'message' },
    { ...scope, role: 'assistant', text: 'Done', canonical: true, source_sequence: 2075,
      message_ref: 'run:run-mimi:assistant', created_at: '2026-10-28T14:16:32Z', kind: 'final' },
  ]);
  const next = applyTranscriptSnapshot({ messages: [input], sessionId: scope.session_id,
    contextGeneration: 1 }, { status: 'ready', messages: [final],
    sessionId: scope.session_id, contextGeneration: 1, offset: 100 }, []);
  assert.deepEqual(next.messages.map(message => message.role), ['user', 'assistant']);
});

test('a late canonical user poll is placed before an already visible Run final', () => {
  const scope = { sessionId: 'session-files', contextGeneration: 1, runId: 'run-files' };
  const final = msg('run:run-files:assistant', 'files read', {
    ...scope, source: 'frontend-feed:final', requestId: 'request-files', kind: 'final',
    timestamp: '2026-10-06T17:37:36Z',
  });
  const [user, recorded] = normalizeMessages([
    { role: 'user', content: 'Read my files', message_ref: 'run:run-files:user',
      session_id: scope.sessionId, context_generation: 1, run_id: scope.runId,
      canonical: true, source_sequence: 1, created_at: '2026-10-06T17:37:24Z',
      attachments: [{ filename: '夜间.txt', attachment_id: 'attachment-1' }] },
    { role: 'assistant', content: final.content, message_ref: final.messageRef,
      session_id: scope.sessionId, context_generation: 1, run_id: scope.runId,
      canonical: true, source_sequence: 2, created_at: '2026-10-06T17:37:36Z',
      request_id: final.requestId, kind: 'final' },
  ]);
  let messages = mergeTranscriptMessages([final], [user, recorded]);
  assert.deepEqual(messages.map(message => message.role), ['user', 'assistant']);
  assert.equal(messages[0].attachments[0].filename, '夜间.txt');
  messages = mergeTranscriptMessages(messages, [recorded, user]);
  assert.deepEqual(messages.map(message => message.role), ['user', 'assistant']);
  assert.equal(messages.length, 2);
});

test('a completion-time compatibility echo cannot replace the canonical Run question', () => {
  const scope = { session_id: 'session-files', context_generation: 1,
    run_id: 'run-files', request_id: 'request-files' };
  const [user, final] = normalizeMessages([
    { ...scope, role: 'user', content: 'Read my files', canonical: true,
      source: 'session-api', source_sequence: 1, message_ref: 'run:run-files:user',
      created_at: '2026-10-06T18:06:19.844740Z',
      attachments: [{ filename: '夜间.txt', attachment_id: 'attachment-1' }] },
    { ...scope, role: 'assistant', content: 'Files read', canonical: true,
      source: 'her-v3', source_sequence: 2, kind: 'final',
      message_ref: 'run:run-files:assistant', created_at: '2026-10-06T18:06:38.268782Z' },
  ]);
  const [echo] = normalizeMessages([{ ...scope, role: 'user', content: user.content,
    source: 'session-api', source_sequence: 0, message_ref: user.messageRef,
    ts: '2026-10-06T18:06:38.460232+00:00' }]);
  let messages = [user];
  for (let index = 0; index < 3; index += 1) {
    messages = mergeTranscriptMessages(messages, [echo, final]);
    assert.deepEqual(messages.map(message => message.role), ['user', 'assistant']);
    assert.equal(messages[0], user, 'the durable user retains original time and attachments');
    assert.equal(messages[0].attachments[0].filename, '夜间.txt');
  }
});

test('polling and repeated full refresh keep later answers after earlier local slash commands', () => {
  for (const canonicalIds of [false, true]) {
    const command = { role: 'user', content: '/think on', source: 'ui', optimistic: true,
      optimisticId: 'command', timestamp: '2026-09-12T11:19:00.000Z' };
    const replies = normalizeCommandMessages([{ text: 'Thinking enabled' }], '2026-09-12T11:19:00.200Z');
    const question = { role: 'user', content: 'How is the share?', source: 'ui', optimistic: true,
      optimisticId: 'question', timestamp: '2026-09-12T11:19:30.000Z' };
    const wireMessages = [
      { role: 'user', text: question.content, ts: '2026-09-12T11:20:23.123456+00:00',
        ...(canonicalIds ? { message_ref: 'question' } : {}) },
      { role: 'assistant', text: 'The share is available.', ts: '2026-09-12T11:20:23.123789+00:00',
        ...(canonicalIds ? { message_ref: 'answer' } : {}) },
    ];
    let state = { messages: mergeTranscriptMessages([command, ...replies, question],
      decodeTranscript({ messages: wireMessages })), hasTranscriptSnapshot: true };
    const expected = ['/think on', 'Thinking enabled', question.content, 'The share is available.'];
    assert.deepEqual(state.messages.map(message => message.content), expected);
    for (let refresh = 0; refresh < 2; refresh += 1) {
      // A fresh API read creates new objects; reference equality cannot anchor legacy records.
      state = applyTranscriptSnapshot(state, { status: 'ready',
        messages: decodeTranscript({ messages: wireMessages }), offset: 2 }, state.messages);
      assert.deepEqual(state.messages.map(message => message.content), expected,
        `canonical IDs: ${canonicalIds}, refresh: ${refresh}`);
      assert.equal(conversationSummary(state.messages).preview, 'The share is available.');
    }
  }
});

test('snapshot source anchors preserve interleaved commands and activity across unknown or rollback clocks', () => {
  const older = msg('older', 'older', { timestamp: '2026-09-12T12:00:00Z' });
  const question = msg('question', 'question', { role: 'user', timestamp: null });
  const answer = msg('answer', 'answer', { requestId: 'r', kind: 'final', timestamp: '2026-09-12T10:00:00Z' });
  const command = { role: 'user', content: '/think on', optimistic: true,
    optimisticId: 'command', timestamp: '2026-09-12T13:00:00Z' };
  const reply = { ...normalizeCommandMessages([{ text: 'Thinking enabled' }])[0], timestamp: null };
  const thinking = msg('thinking', 'thinking', { role: 'thinking', activityTransient: true, activityRequestId: 'r' });
  const menu = msg('menu', 'menu', { activityTransient: true, commandUI: { menu_id: 'menu', revision: 2 } });
  const commentary = msg('commentary', 'commentary', { activityTransient: true, activityRequestId: 'r' });
  const after = msg('after', 'after', { activityTransient: true, channel: 'command', timestamp: null });
  const current = [older, command, reply, question, thinking, menu, commentary, answer, after];
  const source = [msg('start', 'start'), { ...older }, { ...question }, { ...answer }, msg('new', 'new')];
  const next = applyTranscriptSnapshot({ messages: current }, { status: 'ready', messages: source }, current);
  assert.deepEqual(next.messages.map(message => message.content),
    ['start', 'older', '/think on', 'Thinking enabled', 'question', 'thinking', 'menu', 'commentary', 'answer', 'after', 'new']);
  assert.deepEqual(next.messages.filter(message => source.includes(message)), source);
  assert.equal(next.messages.find(message => message.commandUI), menu);
});

test('an unchanged cursor-qualified snapshot preserves state and transcript identity', () => {
  const menu = msg('menu', 'Choose', { activityTransient: true,
    commandUI: { menu_id: 'menu', revision: 1 } });
  const payload = { session_id: 'session-one', context_generation: 1,
    transcript_generation: 'generation-one', message_cursor: 7, history_complete: true };
  const snapshot = { status: 'ready', messages: [menu], offset: 20,
    sessionId: 'session-one', contextGeneration: 1, transcriptGeneration: 'generation-one', payload };
  const first = applyTranscriptSnapshot({}, snapshot, []);
  const replay = applyTranscriptSnapshot(first, { ...snapshot,
    messages: [{ ...menu, commandUI: { ...menu.commandUI } }], payload: { ...payload } }, first.messages);
  assert.equal(replay, first,'unchanged server cursors must not invalidate the rendered conversation');
  assert.equal(replay.messages, first.messages);

  const incomplete = applyTranscriptSnapshot(first, { ...snapshot,
    messages: [{ ...menu, commandUI: { ...menu.commandUI } }],
    payload: { ...payload, message_cursor: null } }, first.messages);
  assert.notEqual(incomplete, first,'an incomplete legacy cursor must retain full reconciliation');

  const changed = applyTranscriptSnapshot(first, { ...snapshot,
    messages: [{ ...menu, commandUI: { ...menu.commandUI, revision: 2 } }],
    payload: { ...payload, message_cursor: 8 } }, first.messages);
  assert.notEqual(changed, first,'a newer message cursor must still update command presentation');
  assert.equal(changed.messages[0].commandUI.revision,2);
});

test('a final-only snapshot keeps intervening command cards with their surrounding request activity', () => {
  const thinking = msg('thinking', 'thinking', { role: 'thinking', activityTransient: true, activityRequestId: 'r' });
  const command = msg('command', 'command', { activityTransient: true, channel: 'command', timestamp: null });
  const commentary = msg('commentary', 'commentary', { activityTransient: true, activityRequestId: 'r' });
  const messages = [thinking, command, commentary];
  const answer = msg('answer', 'answer', { kind: 'final', requestId: 'r' });
  const next = applyTranscriptSnapshot({ messages }, { status: 'ready', messages: [answer] }, messages);
  assert.deepEqual(next.messages, [thinking, command, commentary, answer]);

  const old = msg('old', 'previous answer');
  const question = msg('question', 'external question', { role: 'user', requestId: 'r' });
  const current = [old, ...messages];
  const discovered = applyTranscriptSnapshot({ messages: current },
    { status: 'ready', messages: [{ ...old }, question, answer] }, current);
  assert.deepEqual(discovered.messages.map(message => message.content),
    ['previous answer', 'external question', 'thinking', 'command', 'commentary', 'answer']);
});

test('snapshot weaving does not resurrect replayed revisions as duplicate local blocks', () => {
  const first = msg('thinking', 'first', { role: 'thinking', activityTransient: true, activityRequestId: 'r', revision: 1 });
  const updated = { ...first, content: 'updated', revision: 2 };
  const answer = msg('answer', 'answer', { requestId: 'r', kind: 'final' });
  const messages = [first, updated];
  const next = applyTranscriptSnapshot({ messages }, { status: 'ready', messages: [answer] }, messages);
  assert.deepEqual(next.messages, [updated, answer]);
});

test('project-log fallback can supplement a failed initial transcript without erasing cache', () => {
  const cached = msg('m1');
  const project = msg('m2', 'project log');
  const next = applyTranscriptSnapshot({ messages: [cached] }, { status: 'error', messages: [project] });
  assert.deepEqual(next.messages, [cached, project]);
  assert.equal(next.historyStatus, 'error');
});

test('incremental overlap is idempotent but real repeated messages remain distinct', () => {
  const first = msg('m1', 'yes');
  const second = msg('m2', 'yes');
  assert.deepEqual(mergeTranscriptMessages([first], [first, second]), [first, second]);
  assert.deepEqual(mergeTranscriptMessages([first, second], [second]), [first, second]);
  const updated = { ...second, content: 'edited' };
  assert.deepEqual(mergeTranscriptMessages([first, second], [updated]), [first, updated]);
});

test('invalid envelopes are errors and cursor zero remains a valid reset', () => {
  for (const value of [{}, null, { messages: {} }, { ok: false, messages: [] }]) assert.throws(() => decodeTranscript(value));
  assert.deepEqual(decodeTranscript({ messages: [] }), []);
  assert.equal(transcriptOffset(0, 100), 0);
  for (const value of [-1, NaN, null, undefined, '', 1.2]) assert.equal(transcriptOffset(value, 42), 42);
});

test('transcript polling stays responsive for the focused or working Agent and quiet otherwise', () => {
  assert.equal(transcriptPollInterval({ focused: true }), 1_000);
  assert.equal(transcriptPollInterval({ working: true }), 1_000);
  assert.equal(transcriptPollInterval(), 5_000);
  assert.equal(transcriptPollInterval({ focused: true, mode: 'normal' }), 1_500);
  assert.equal(transcriptPollInterval({ mode: 'normal' }), 15_000);
  assert.equal(transcriptPollInterval({ mode: 'power' }), 45_000);
});

test('a transient transcript failure does not immediately replace cached history with a warning', () => {
  assert.equal(shouldExposeTranscriptFailure(1), false);
  assert.equal(shouldExposeTranscriptFailure(2), false);
  assert.equal(shouldExposeTranscriptFailure(3), true);
});

test('history stays bounded while unknown timestamps do not inherit the current time', () => {
  const input = Array.from({ length: 240 }, (_, i) => ({ role: 'assistant', content: `${i}`, messageRef: `${i}`, timestamp: null }));
  const merged = mergeTranscriptMessages([], input);
  assert.equal(merged.length, 200);
  assert.equal(merged[0].content, '40');
  assert.equal(merged[199].timestamp, null);
});

test('an in-place menu update cannot evict independent activity under history pressure', async () => {
  const { mergeCommandMenuMessages } = await import('../command-menu/commandMenuPolicy.js');
  const progress = Array.from({ length: 220 }, (_, i) => ({ role: 'assistant', content: `checkpoint ${i}`,
    messageRef: `progress-${i}`, channel: 'commentary', activityTransient: true }));
  const menu = { role: 'assistant', content: 'Choose', messageRef: 'command-ui:menu', activityTransient: true,
    timestamp: '2026-09-12T01:00:00Z', timeKind: 'received', commandUI: { menu_id: 'menu', revision: 1 } };
  const update = { ...menu, content: 'Chosen', timestamp: '2026-09-12T02:00:00Z', timeKind: 'recorded', commandUI: { ...menu.commandUI, revision: 2 } };
  const result = mergeCommandMenuMessages([...progress, menu], [update]);
  assert.equal(result.length, 221);
  assert.equal(result[0], progress[0]);
  assert.equal(result.at(-1).content, 'Chosen');
  assert.equal(result.at(-1).timestamp, menu.timestamp);
  assert.equal(result.at(-1).timeKind, 'received');
});

test('explicit answer identity blocks late draft regression; equal text and time never create identity', () => {
  const draft = msg('draft', 'partial', { requestId: 'r', kind: 'provisional', logicalAnswerId: 'answer', revision: 1 });
  const final = msg('final', 'complete', { requestId: 'r', kind: 'final', logicalAnswerId: 'answer', revision: 2 });
  const completed = mergeTranscriptMessages(mergeTranscriptMessages([], [draft]), [final]);
  const lateDraft = mergeTranscriptMessages(completed, [draft]);
  assert.equal(lateDraft[0].kind, 'final');
  assert.equal(lateDraft[0].content, 'complete');
  const replayed = mergeTranscriptMessages(lateDraft, [final]);
  assert.equal(replayed.length, 1);
  assert.equal(replayed[0].content, 'complete');
  assert.equal(replayed[0].kind, 'final');
  const unknown = { role: 'assistant', content: 'same', timestamp: '2026-01-01T00:00:00Z' };
  assert.equal(mergeTranscriptMessages([unknown], [{ ...unknown }]).length, 2);
  const chronological = [msg('a', 'first', { timestamp: '2026-01-02T00:00:00Z' }), msg('b', 'second', { timestamp: null }), msg('c', 'third', { timestamp: '2026-01-01T00:00:00Z' })];
  assert.deepEqual(mergeTranscriptMessages([], chronological).map(m => m.content), ['first', 'second', 'third']);
});

test('WB-007: command receipt is replaced in-place by authoritative command message', () => {
  const receipt = { role: 'assistant', content: 'Recall ok\nFound 1 match.', channel: 'command', activityTransient: true, messageRef: 'receipt-1' };
  const authoritative = { role: 'assistant', content: 'Recall ok\r\nFound 1 match.', channel: 'command', messageRef: 'transcript-cmd-1' };
  const merged = mergeTranscriptMessages([receipt], [authoritative]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].messageRef, 'transcript-cmd-1');

  // Reverse direction: snapshot with authoritative command does not resurrect transient receipt
  const reverse = mergeTranscriptMessages([authoritative], [receipt]);
  assert.equal(reverse.length, 1);
  assert.equal(reverse[0].messageRef, 'transcript-cmd-1');
});

test('WB-007: multiline optimistic user message deduplicates against CRLF transcript message', () => {
  const optimistic = { role: 'user', content: 'Line 1\nLine 2\nLine 3', optimistic: true, messageRef: 'opt-1' };
  const authoritative = { role: 'user', content: 'Line 1\r\nLine 2\r\nLine 3', messageRef: 'auth-1' };
  const merged = mergeTranscriptMessages([optimistic], [authoritative]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].messageRef, 'auth-1');
});

test('WB-011: commentary matching final response promotes in-place without duplication', () => {
  const commentary = { role: 'assistant', channel: 'commentary', activityTransient: true, activityRequestId: 'req-42', content: 'Hello there!', messageRef: 'act-1' };
  const final = { role: 'assistant', kind: 'final', requestId: 'req-42', content: 'Hello there!', messageRef: 'final-42' };
  const merged = mergeTranscriptMessages([commentary], [final]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].kind, 'final');
  assert.equal(merged[0].canonicalMessageRef, 'final-42');
});

test('WB-011: commentary that was prefix of final response promotes in-place without duplication', () => {
  const commentary = { role: 'assistant', channel: 'commentary', activityTransient: true, activityRequestId: 'req-43', content: 'I am checking the system status.', messageRef: 'act-2' };
  const final = { role: 'assistant', kind: 'final', requestId: 'req-43', content: 'I am checking the system status. All services are healthy.', messageRef: 'final-43' };
  const merged = mergeTranscriptMessages([commentary], [final]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].kind, 'final');
  assert.equal(merged[0].content, 'I am checking the system status. All services are healthy.');
});

test('a canonical Run final replaces the FC feed final without duplicating the answer', () => {
  const feedFinal = {
    role: 'assistant', content: 'QA_MIN_OK', kind: 'final', channel: 'final',
    source: 'frontend-feed:final', messageRef: 'msg_ec3e8404e4ca406a8cfaf33c4573517c',
    requestId: 'req-nightly-qa-20261003-2026-10-03_132701-0001',
    sessionId: 'ses_9cd7d7885e104de5a89c2de1c8e32a80',
    runId: 'run_26e95e561a574c2191b3c041ffbd658c',
    contextGeneration: 4, canonical: true,
  };
  const transcriptFinal = {
    role: 'assistant', content: 'QA_MIN_OK', source: 'codex-cli',
    messageRef: 'run:run_26e95e561a574c2191b3c041ffbd658c:assistant',
    sessionId: 'ses_9cd7d7885e104de5a89c2de1c8e32a80',
    runId: 'run_26e95e561a574c2191b3c041ffbd658c',
    contextGeneration: 4, sourceSequence: 9, canonical: true,
  };

  const incremental = mergeTranscriptMessages([feedFinal], [transcriptFinal]);
  assert.equal(incremental.length, 1);
  assert.equal(incremental[0].messageRef, transcriptFinal.messageRef);
  assert.equal(incremental[0].requestId, feedFinal.requestId);

  const lateFeed = mergeTranscriptMessages([transcriptFinal], [feedFinal]);
  assert.equal(lateFeed.length, 1);
  assert.equal(lateFeed[0].messageRef, transcriptFinal.messageRef);

  const snapshot = applyTranscriptSnapshot(
    { messages: [feedFinal], sessionId: feedFinal.sessionId, contextGeneration: 4 },
    { status: 'ready', messages: [transcriptFinal], sessionId: feedFinal.sessionId,
      contextGeneration: 4, offset: 9 },
    [],
  );
  assert.equal(snapshot.messages.length, 1);
  assert.equal(snapshot.messages[0].messageRef, transcriptFinal.messageRef);

  // A later compatibility transcript projection lacks the canonical flag.
  // The next durable feed poll must still recognize the same exact Run final.
  const legacyFinal = { ...transcriptFinal, source: 'session-api', canonical: false,
    kind: 'final', requestId: feedFinal.requestId, sourceSequence: 3100 };
  const legacyThenFeed = mergeTranscriptMessages(
    mergeTranscriptMessages(incremental, [legacyFinal]), [feedFinal],
  );
  assert.equal(legacyThenFeed.length, 1);
  assert.equal(legacyThenFeed[0].messageRef, transcriptFinal.messageRef);
});

test('final answers from different Runs remain distinct even when their text matches', () => {
  const first = {
    role: 'assistant', content: 'same answer', source: 'frontend-feed:final',
    kind: 'final', channel: 'final', canonical: true, messageRef: 'msg-first',
    sessionId: 'session-one', runId: 'run-one', requestId: 'request-one',
  };
  const second = {
    role: 'assistant', content: 'same answer', source: 'codex-cli',
    canonical: true, messageRef: 'run:run-two:assistant',
    sessionId: 'session-one', runId: 'run-two', sourceSequence: 9,
  };

  assert.equal(mergeTranscriptMessages([first], [second]).length, 2);
});

test('a recorded presentation replaces its live commentary even when the record is status HTML', () => {
  const live = {
    role: 'assistant',
    channel: 'commentary',
    activityChannel: 'commentary',
    activityTransient: true,
    activityRequestId: 'req-commentary-mirror',
    content: '小夏看最后一块：前端是否只取 `committed`，**已经完成** 🌸',
    messageRef: 'request-activity:req-commentary-mirror:1',
    timestamp: '2026-09-21T23:01:34.100Z',
    sessionId: 'session-one',
  };
  const [mirror] = normalizeMessages([{
    role: 'assistant',
    channel: 'status',
    source: 'telegram.send',
    content_format: 'telegram-html',
    text: '💬 小夏看最后一块：前端是否只取 <code>committed</code>，<b>已经完成</b> 🌸',
    history_eligible: false,
    canonical: true,
    message_ref: 'message:telegram-mirror',
    created_at: '2026-09-21T23:01:34.564Z',
    session_id: 'session-one',
  }]);

  const merged = mergeTranscriptMessages([live], [mirror]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].channel, 'commentary');
  assert.equal(merged[0].activityTransient, true);
  assert.equal(merged[0].messageRef, live.messageRef);
  assert.equal(merged[0].canonicalMessageRef, 'message:telegram-mirror');
  assert.equal(merged[0].content.includes('💬'), false);

  const reverse = mergeTranscriptMessages([mirror], [live]);
  assert.equal(reverse.length, 1);
  assert.equal(reverse[0].channel, 'commentary');
  assert.equal(reverse[0].messageRef, mirror.messageRef);

  const refreshed = applyTranscriptSnapshot({ messages: merged, sessionId: 'session-one' },
    { status: 'ready', messages: [mirror], sessionId: 'session-one' }, merged);
  assert.equal(refreshed.messages.length, 1);
});

test('recorded thinking and control presentations do not replay their live activity', () => {
  for (const [channel, role, marker] of [
    ['thinking', 'thinking', '💭 '],
    ['control', 'assistant', ''],
  ]) {
    const live = { role, channel, activityChannel: channel, activityTransient: true,
      activityRequestId: 'request-one', source: `request-activity:${channel}`,
      content: 'Check the result', messageRef: `activity:${channel}`,
      timestamp: '2026-09-21T23:01:34.100Z', sessionId: 'session-one' };
    const [recorded] = normalizeMessages([{ role: 'assistant', channel: 'status',
      source: channel === 'thinking' ? 'telegram.long-message' : 'telegram.send',
      content_format: 'plain-text', text: `${marker}Check the result`,
      history_eligible: false, canonical: true, message_ref: `message:${channel}`,
      created_at: '2026-09-21T23:01:34.564Z', session_id: 'session-one' }]);
    assert.equal(mergeTranscriptMessages([live], [recorded]).length, 1, channel);
    assert.equal(mergeTranscriptMessages([recorded], [live]).length, 1, `${channel} reverse`);
  }
});

test('two identical live presentations pair one-to-one with two recorded messages', () => {
  const [first, second] = normalizeMessages([0, 1].map(index => ({
    role: 'assistant', channel: 'status', source: 'telegram.send',
    content_format: 'plain-text', text: '💬 Same checkpoint', history_eligible: false,
    canonical: true, message_ref: `message:${index}`,
    created_at: `2026-09-21T23:01:3${index}.500Z`, session_id: 'session-one',
  })));
  const live = [0, 1].map(index => ({
    role: 'assistant', channel: 'commentary', activityChannel: 'commentary',
    activityTransient: true, activityRequestId: 'request-one',
    source: 'request-activity:commentary', content: 'Same checkpoint',
    messageRef: `activity:${index}`,
    timestamp: `2026-09-21T23:01:3${index}.100Z`, sessionId: 'session-one',
  }));
  assert.deepEqual(mergeTranscriptMessages(live, [first, second]).map(m => m.messageRef),
    ['activity:0', 'activity:1']);
  assert.deepEqual(mergeTranscriptMessages([first, second], live).map(m => m.messageRef),
    ['message:0', 'message:1']);
});

test('separate repeated commentary remains separate outside the mirror time window', () => {
  const live = {
    role: 'assistant', channel: 'commentary', activityTransient: true,
    activityRequestId: 'req-old', content: 'Same checkpoint', messageRef: 'live-old',
    timestamp: '2026-09-21T22:00:00Z', sessionId: 'session-one',
  };
  const [later] = normalizeMessages([{
    role: 'assistant', channel: 'command', source: 'telegram.send',
    content_format: 'plain-text', text: '💬 Same checkpoint', history_eligible: false,
    canonical: true, message_ref: 'message:later', created_at: '2026-09-21T23:00:00Z',
    session_id: 'session-one',
  }]);
  assert.equal(mergeTranscriptMessages([live], [later]).length, 2);
});

test('a first history page newer than the snapshot is merged in chronological order', () => {
  const old = normalizeMessages(Array.from({ length: 60 }, (_, index) => ({
    role: 'assistant', text: `old-${index}`, message_ref: `log-${index}`,
    ts: `2026-10-04T00:${String(index).padStart(2, '0')}:00Z`, session_id: 'session-one',
  })));
  const scheduled = normalizeMessages(Array.from({ length: 8 }, (_, index) => ({
    role: 'assistant', text: `scheduled-${index}`, message_ref: `message-${index}`,
    created_at: `2026-10-05T00:0${index}:00Z`, session_id: 'session-one',
    canonical: true, source_sequence: index + 1,
  })));
  for (const merged of [mergeTranscriptMessages(scheduled, old, { historyPage: true }),
    mergeTranscriptMessages(old, scheduled, { historyPage: true })]) {
    assert.deepEqual(merged.map(message => message.content), [...old, ...scheduled].map(message => message.content));
    assert.equal(new Set(merged.map(message => message.messageRef)).size, 68);
  }
});
