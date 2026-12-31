import assert from 'node:assert/strict';
import test from 'node:test';

import {
  presentationRequestId,
  activityFailurePlan,
  activitySchedulerNeeded,
  applyActivityPayload,
  expectsFinal,
  presentationNotice,
  reconcileTranscriptRequests,
  registerRequest,
  requestInFlight,
  requestsToPoll,
} from './requestPresentationPolicy.js';

// Verbatim rows from HASHI's own `build_chat_projection`: one Run that handed
// the question to the Shadow inbox (silent terminal, no published final) and one
// that published a final Message. Neither row carries `expects_final`.
const SESSION = { session_id: 'ses_5fd6dd56', context_generation: 1 };
const SILENT_RUN = {
  request_id: 'req-shadow', run_id: 'run_0ece7bf7db954525a9a0fe9532aa15fb',
  session_id: 'ses_5fd6dd56', agent_id: 'agent7', context_generation: 1,
  state: 'completed', created_at: '2026-12-04T14:30:59.608849Z',
  completed_at: '2026-12-04T14:30:59.640108Z', final_message_id: null,
};
const FINAL_RUN = {
  ...SILENT_RUN, request_id: 'req-normal', run_id: 'run_bc9afbde7fee4d54b21dfa00d52038e1',
  created_at: '2026-12-04T14:30:59.564263Z', completed_at: '2026-12-04T14:30:59.590571Z',
  final_message_id: 'msg_8249dbdbdc3a4cf29aa121a3eb7821e2',
};
// One Run at a time: presentationNotice reads the newest request only.
const transcript = (...requests) => ({ ...SESSION, requests, messages: [] });
const question = requestId => ({ role: 'user', requestId, kind: 'message', content: 'hello' });
const relayedAnswer = { role: 'assistant', channel: 'notification', kind: null, content: 'the answer' };
const hashiReceipt = {
  role: 'assistant', channel: 'notification', kind: 'system-receipt',
  content: '✅ LAB has restarted and is back online.',
};
const finalAnswer = { role: 'assistant', requestId: 'req-normal', kind: 'final', content: 'the answer' };

test('expectsFinal reads the final HASHI says it published', () => {
  assert.equal(expectsFinal(FINAL_RUN), true);
  assert.equal(expectsFinal(SILENT_RUN), false);
  assert.equal(expectsFinal({ expects_final: true }), true);
  assert.equal(expectsFinal({ expects_final: false }), false);
  // No evidence either way: the caller keeps whatever phase it already had.
  assert.equal(expectsFinal({ request_id: 'req' }), null);
});

test('a Run that ends silently never waits for a final it cannot publish', () => {
  const state = reconcileTranscriptRequests({ messages: [question('req-shadow')] }, transcript(SILENT_RUN));
  assert.equal(state.requestPresentations['req-shadow'].phase, 'complete');
  assert.equal(presentationNotice(state, {}, Date.now() + 60_000), '');
});

test('a Run that published a final still waits, and stops when it arrives', () => {
  let state = reconcileTranscriptRequests({ messages: [question('req-normal')] }, transcript(FINAL_RUN));
  assert.equal(state.requestPresentations['req-normal'].phase, 'awaiting_final');
  assert.equal(presentationNotice(state, {}, Date.now() + 60_000), 'chatFinalSyncWarning');
  state = reconcileTranscriptRequests({
    ...state, messages: [question('req-normal'), finalAnswer],
  }, transcript(FINAL_RUN));
  assert.equal(state.requestPresentations['req-normal'].phase, 'complete');
  assert.equal(presentationNotice(state, {}, Date.now() + 60_000), '');
});

test('an out-of-band answer already on screen ends the wait, a HASHI receipt does not', () => {
  const base = reconcileTranscriptRequests({ messages: [question('req-normal')] }, transcript(FINAL_RUN));
  assert.equal(base.requestPresentations['req-normal'].phase, 'awaiting_final');

  const receiptOnly = reconcileTranscriptRequests({
    ...base, messages: [question('req-normal'), hashiReceipt],
  }, transcript(FINAL_RUN));
  assert.equal(receiptOnly.requestPresentations['req-normal'].phase, 'awaiting_final');
  assert.equal(presentationNotice(receiptOnly, {}, Date.now() + 60_000), 'chatFinalSyncWarning');

  const answered = reconcileTranscriptRequests({
    ...base, messages: [question('req-normal'), hashiReceipt, relayedAnswer],
  }, transcript(FINAL_RUN));
  assert.equal(answered.requestPresentations['req-normal'].phase, 'complete');
  assert.equal(presentationNotice(answered, {}, Date.now() + 60_000), '');

  // A later question owns whatever follows it: that answer is not this one's.
  const laterQuestion = { role: 'user', requestId: 'req-next', kind: 'message', content: 'again' };
  const superseded = reconcileTranscriptRequests({
    ...base, messages: [question('req-normal'), laterQuestion, relayedAnswer],
  }, transcript(FINAL_RUN));
  assert.equal(superseded.requestPresentations['req-normal'].phase, 'awaiting_final');
});

test('a terminal activity poll without expects_final keeps the settled phase', () => {
  const base = reconcileTranscriptRequests({ messages: [question('req-normal')] }, transcript(FINAL_RUN));
  const payload = {
    ok: true, request_id: 'req-normal', ...SESSION, state: 'completed',
    terminal: true, latest_sequence: 0, events: [], replay_complete: true,
  };
  const stillWaiting = applyActivityPayload(base, 'req-normal', payload);
  assert.equal(stillWaiting.requestPresentations['req-normal'].phase, 'awaiting_final');

  const answeredState = { ...base, messages: [question('req-normal'), relayedAnswer] };
  const answered = applyActivityPayload(answeredState, 'req-normal', payload);
  assert.equal(answered.requestPresentations['req-normal'].phase, 'complete');
});

// Request activity renders public progress with `role: 'assistant'` (`kind:
// 'stream'`). Reporting work is not answering the question.
test('public progress does not end the wait for the final a Run promised', () => {
  const base = reconcileTranscriptRequests({ messages: [question('req-normal')] }, transcript(FINAL_RUN));
  const payload = {
    ok: true, request_id: 'req-normal', ...SESSION, state: 'completed',
    terminal: true, latest_sequence: 1, replay_complete: true,
    events: [{ sequence: 1, presentation_channel: 'commentary', presentation_enabled: true,
      summary: 'searching the logs' }],
  };
  const running = applyActivityPayload(base, 'req-normal', payload);
  assert.equal(running.messages.at(-1).role, 'assistant');
  assert.equal(running.requestPresentations['req-normal'].phase, 'awaiting_final');
  assert.equal(presentationNotice(running, {}, Date.now() + 60_000), 'chatFinalSyncWarning');

  const answered = applyActivityPayload({ ...running, messages: [...running.messages, finalAnswer] },
    'req-normal', payload);
  assert.equal(answered.requestPresentations['req-normal'].phase, 'complete');
  assert.equal(presentationNotice(answered, {}, Date.now() + 60_000), '');
});

// A late final belongs to the request that published it.
test('another request final does not answer this question', () => {
  const otherFinal = { role: 'assistant', requestId: 'req-other', kind: 'final', content: 'other answer' };
  const state = reconcileTranscriptRequests({
    messages: [question('req-normal'), otherFinal],
  }, transcript(FINAL_RUN));
  assert.equal(state.requestPresentations['req-normal'].phase, 'awaiting_final');
  assert.equal(presentationNotice(state, {}, Date.now() + 60_000), 'chatFinalSyncWarning');
});

// Compatible Shadow rows carry neither `expects_final` nor `final_message_id`.
const COMPAT_RUN = {
  request_id: 'req-shadow', run_id: 'run_0ece7bf7db954525a9a0fe9532aa15fb',
  session_id: 'ses_5fd6dd56', agent_id: 'agent7', context_generation: 1,
  state: 'completed', created_at: '2026-12-04T14:30:59.608849Z',
  completed_at: '2026-12-04T14:30:59.640108Z',
};

test('a shadow Run without a published final is settled at the merge, whoever the backend is', () => {
  const state = reconcileTranscriptRequests({ messages: [question('req-shadow')] }, transcript(COMPAT_RUN));
  assert.equal(state.requestPresentations['req-shadow'].phase, 'complete');
  const later = Date.now() + 60_000;
  assert.equal(presentationNotice(state, { active_backend: 'shadow' }, later), '');
  assert.equal(presentationNotice(state, { engine: 'shadow' }, later), '');
  // Switching the backend must not resurrect a request that was already settled.
  assert.equal(presentationNotice(state, { active_backend: 'hermes' }, later), '');
});

// The snapshot and the activity poll describe one Run, so the promise HASHI made
// has to land on the request state from either entry, in either order.
const activityTerminal = (requestId, expectsFinal) => ({
  ok: true, request_id: requestId, ...SESSION, state: 'completed', terminal: true,
  latest_sequence: 0, events: [], replay_complete: true,
  ...(expectsFinal === undefined ? {} : { expects_final: expectsFinal }),
});

test('a promise stated by activity survives a later snapshot that omits the hint', () => {
  const accepted = registerRequest({ messages: [question('req-shadow')] },
    { request_id: 'req-shadow', ...SESSION }, { accepted: true });
  const polled = applyActivityPayload(accepted, 'req-shadow', activityTerminal('req-shadow', true));
  assert.equal(polled.requestPresentations['req-shadow'].finalExpected, true);
  assert.equal(polled.requestPresentations['req-shadow'].phase, 'awaiting_final');

  const snapshot = reconcileTranscriptRequests(polled, transcript(COMPAT_RUN));
  assert.equal(snapshot.requestPresentations['req-shadow'].finalExpected, true);
  assert.equal(snapshot.requestPresentations['req-shadow'].phase, 'awaiting_final');
  assert.equal(presentationNotice(snapshot, { active_backend: 'hermes' }, Date.now() + 60_000),
    'chatFinalSyncWarning');
});

test('a promise in the snapshot survives a later activity terminal that omits the hint', () => {
  const waiting = reconcileTranscriptRequests({ messages: [question('req-normal')] }, transcript(FINAL_RUN));
  const polled = applyActivityPayload(waiting, 'req-normal', activityTerminal('req-normal'));
  assert.equal(polled.requestPresentations['req-normal'].finalExpected, true);
  assert.equal(polled.requestPresentations['req-normal'].phase, 'awaiting_final');
  assert.equal(presentationNotice(polled, {}, Date.now() + 60_000), 'chatFinalSyncWarning');
});

test('a promise stated by activity lifts a settlement made only for want of evidence', () => {
  const settled = reconcileTranscriptRequests({ messages: [question('req-shadow')] }, transcript(COMPAT_RUN));
  assert.equal(settled.requestPresentations['req-shadow'].phase, 'complete');
  const promised = applyActivityPayload(settled, 'req-shadow', activityTerminal('req-shadow', true));
  assert.equal(promised.requestPresentations['req-shadow'].phase, 'awaiting_final');
  assert.equal(presentationNotice(promised, {}, Date.now() + 60_000), 'chatFinalSyncWarning');
});

// The other order HASHI actually produces: the activity terminal lands first
// without the hint, then the controller asks for the session snapshot
// (useWorkbenchController polls, then reconciles) and that snapshot reports the
// final the Run published.
test('a promise in the snapshot lifts a settlement made only for want of evidence', () => {
  const accepted = registerRequest({ messages: [question('req-normal')] },
    { request_id: 'req-normal', ...SESSION }, { accepted: true });
  const settled = applyActivityPayload(accepted, 'req-normal', activityTerminal('req-normal'));
  assert.equal(settled.requestPresentations['req-normal'].phase, 'complete');

  const promised = reconcileTranscriptRequests(settled, transcript(FINAL_RUN));
  assert.equal(promised.requestPresentations['req-normal'].finalExpected, true);
  assert.equal(promised.requestPresentations['req-normal'].phase, 'awaiting_final');
  assert.equal(presentationNotice(promised, {}, Date.now() + 60_000), 'chatFinalSyncWarning');
});

// ...but a Run already answered on screen is not reopened by that snapshot.
test('a rendered final or a relayed reply keeps the Run settled in either order', () => {
  for (const answer of [finalAnswer, relayedAnswer]) {
    const accepted = registerRequest({ messages: [question('req-normal'), answer] },
      { request_id: 'req-normal', ...SESSION }, { accepted: true });
    const settled = applyActivityPayload(accepted, 'req-normal', activityTerminal('req-normal'));
    assert.equal(settled.requestPresentations['req-normal'].phase, 'complete');

    const snapshot = reconcileTranscriptRequests(settled, transcript(FINAL_RUN));
    assert.equal(snapshot.requestPresentations['req-normal'].phase, 'complete');
    assert.equal(presentationNotice(snapshot, {}, Date.now() + 60_000), '');
  }
});

test('a shadow Run that did publish a final keeps waiting until it renders', () => {
  const state = reconcileTranscriptRequests({ messages: [question('req-normal')] }, transcript(FINAL_RUN));
  assert.equal(presentationNotice(state, { active_backend: 'shadow' }, Date.now() + 60_000),
    'chatFinalSyncWarning');
  const answered = reconcileTranscriptRequests({ ...state, messages: [question('req-normal'), finalAnswer] },
    transcript(FINAL_RUN));
  assert.equal(presentationNotice(answered, { active_backend: 'shadow' }, Date.now() + 60_000), '');
});

test('a 404 activity read is set aside instead of retried forever', () => {
  const plan = activityFailurePlan(404, 0);
  assert.equal(plan.warn, true);
  assert.equal(plan.unavailable, true);
  assert.ok(plan.retryAfterMs >= 60 * 60 * 1000, 'a dead request id is not asked again');
  // A transient failure keeps the ordinary backoff and is never called
  // unavailable: only statuses that cannot improve stop the poll.
  assert.deepEqual(activityFailurePlan(500, 0),
    { misses: 1, retryAfterMs: 750, warn: false, unavailable: false });
  assert.equal(activityFailurePlan(501, 1).warn, false);
  assert.deepEqual(activityFailurePlan(501, 2),
    { misses: 3, retryAfterMs: 3000, warn: false, unavailable: true });
});

test('a cancelled transcript-pending voice Run reports no stopped generation', () => {
  const voiceRow = { role: 'user', requestId: 'req-voice', kind: 'message', content: '',
    attachments: [{ semantic_role: 'voice_message', mime_type: 'audio/webm' }] };
  const cancelled = {
    activeRequestId: 'req-voice', latestRequestId: 'req-voice', isTyping: false,
    messages: [voiceRow],
    requestPresentations: { 'req-voice': { requestId: 'req-voice', phase: 'cancelled' } },
  };
  assert.equal(presentationNotice(cancelled, {}), '',
    'the person kept a draft instead of sending, so nothing was stopped');
  const sent = { ...cancelled,
    messages: [{ ...voiceRow, content: 'Blue River 7', attachments: [] }] };
  assert.equal(presentationNotice(sent, {}), 'chatRequestCancelled',
    'a real turn that got cancelled still says so');
});

test('the presented Run is the active one, else the newest accepted, and the notice follows it', () => {
  assert.equal(presentationRequestId({ activeRequestId: 'req-live', latestRequestId: 'req-new' }), 'req-live');
  // The newest accepted Run keeps presenting the conversation after its status syncs
  // and clears activeRequestId: the notice for that Run still has to be reachable.
  assert.equal(presentationRequestId({ activeRequestId: null, latestRequestId: 'req-new' }), 'req-new');
  assert.equal(presentationRequestId({}), null);
  const cancelledTyped = {
    activeRequestId: null, latestRequestId: 'req-typed', isTyping: false,
    messages: [{ requestId: 'req-typed', role: 'user', content: 'typed follow-up' }],
    requestPresentations: { 'req-typed': { requestId: 'req-typed', phase: 'cancelled' } },
  };
  assert.equal(presentationNotice(cancelledTyped, {}), 'chatRequestCancelled',
    'the cancelled typed turn still reports that generation stopped');
});

test('a stale cancelled request superseded by a newer completed request does not show chatRequestCancelled', () => {
  const oldCancelled = {
    ...SILENT_RUN,
    request_id: 'req-old-cancelled',
    run_id: 'run-old-cancelled',
    state: 'cancelled',
    created_at: '2026-12-10T10:00:00Z',
    completed_at: '2026-12-10T10:00:15Z',
  };
  const newerCompleted = {
    ...SILENT_RUN,
    request_id: 'req-new-completed',
    run_id: 'run-new-completed',
    state: 'completed',
    created_at: '2026-12-11T09:00:00Z',
    completed_at: '2026-12-11T09:00:30Z',
  };
  // Reconciling a snapshot with an older cancelled Run before a newer completed Run
  // leaves latestRequestId pointing at the older Run, which must not stick the banner.
  const reconciled = reconcileTranscriptRequests(
    { messages: [question('req-old-cancelled'), question('req-new-completed')] },
    transcript(oldCancelled, newerCompleted),
  );
  assert.equal(presentationNotice(reconciled, {}), '');

  // Even when messages are empty, timestamp ordering across requestPresentations suppresses the stale banner.
  const withoutMessages = reconcileTranscriptRequests(
    { messages: [] },
    transcript(oldCancelled, newerCompleted),
  );
  assert.equal(presentationNotice(withoutMessages, {}), '');
});

test('a stale cancelled request superseded by a newer assistant message (e.g. scheduled report) does not show chatRequestCancelled', () => {
  const oldCancelled = {
    ...SILENT_RUN,
    request_id: 'req-old-cancelled',
    run_id: 'run-old-cancelled',
    state: 'cancelled',
    created_at: '2026-12-10T10:00:00Z',
    completed_at: '2026-12-10T10:00:15Z',
  };
  const scheduledReport = {
    role: 'assistant',
    channel: 'notification',
    kind: null,
    content: 'Daily report: all systems nominal.',
    createdAt: '2026-12-11T08:00:00Z',
  };
  // Case A: cancelled request's user message is in transcript followed by the scheduled report.
  const withPrompt = reconcileTranscriptRequests(
    { messages: [question('req-old-cancelled'), scheduledReport] },
    transcript(oldCancelled),
  );
  assert.equal(presentationNotice(withPrompt, {}), '');

  // Case B: cancelled request's user message is absent (e.g. truncated), ordered by timestamp.
  const byTimestampOnly = reconcileTranscriptRequests(
    { messages: [scheduledReport] },
    transcript(oldCancelled),
  );
  assert.equal(presentationNotice(byTimestampOnly, {}), '');
});

test('a fresh cancelled request with no newer request or message still returns chatRequestCancelled', () => {
  const olderCompleted = {
    ...SILENT_RUN,
    request_id: 'req-older-done',
    run_id: 'run-older-done',
    state: 'completed',
    created_at: '2026-12-10T09:00:00Z',
    completed_at: '2026-12-10T09:00:20Z',
  };
  const freshCancelled = {
    ...SILENT_RUN,
    request_id: 'req-fresh-cancelled',
    run_id: 'run-fresh-cancelled',
    state: 'cancelled',
    created_at: '2026-12-10T10:00:00Z',
    completed_at: '2026-12-10T10:00:10Z',
  };
  const state = {
    activeRequestId: null,
    latestRequestId: 'req-fresh-cancelled',
    isTyping: false,
    messages: [
      { ...question('req-older-done'), createdAt: '2026-12-10T09:00:00Z' },
      { role: 'assistant', requestId: 'req-older-done', kind: 'final', content: 'done', createdAt: '2026-12-10T09:00:20Z' },
      { ...question('req-fresh-cancelled'), createdAt: '2026-12-10T10:00:00Z' },
      { role: 'assistant', requestId: 'req-fresh-cancelled', kind: 'stream', content: 'partial progress' },
      hashiReceipt,
    ],
    requestPresentations: {
      'req-older-done': {
        requestId: 'req-older-done', phase: 'complete',
        startedAt: Date.parse(olderCompleted.created_at), completedAt: Date.parse(olderCompleted.completed_at),
      },
      'req-fresh-cancelled': {
        requestId: 'req-fresh-cancelled', phase: 'cancelled',
        startedAt: Date.parse(freshCancelled.created_at), completedAt: Date.parse(freshCancelled.completed_at),
      },
    },
  };
  assert.equal(presentationNotice(state, {}), 'chatRequestCancelled');
});

// The activity scheduler spends a wake-up every few seconds looking for
// progress on Runs the server has already finished. With SSE connected there
// is nothing to watch until a Run is live again; without SSE, polling is the
// only path and must stay armed.
test('with SSE connected an idle conversation keeps the activity scheduler off until a Run is live again', () => {
  const now = Date.now();
  const finished = {
    ...SILENT_RUN, request_id: 'req-idle-tail', final_message_id: 'msg_final_tail',
    created_at: new Date(now - 60_000).toISOString(), completed_at: new Date(now - 30_000).toISOString(),
  };
  const final = { role: 'assistant', kind: 'final', requestId: 'req-idle-tail', content: 'answer' };
  const idle = reconcileTranscriptRequests(
    { sessionId: SESSION.session_id, contextGeneration: 1, messages: [final], requestPresentations: {} },
    { ...SESSION, messages: [final], requests: [finished] },
  );
  const rows = [{ state: idle, includeHistorical: true }];
  assert.equal(requestInFlight(idle), false, 'a finished Run is not in flight');
  // It still owes an activity drain — that is the record that kept waking an
  // idle phone every few seconds.
  assert.equal(requestsToPoll(idle, { includeHistorical: true }).length, 1);
  assert.equal(activitySchedulerNeeded(rows, { sseConnected: true }), false,
    'no Run is in flight and SSE is connected');
  assert.equal(activitySchedulerNeeded(rows, { sseConnected: false }), true,
    'without SSE, polling is the only path');
  assert.equal(activitySchedulerNeeded(rows, { sseConnected: true, generating: true }), true,
    'an agent that is generating arms it');

  const running = {
    ...finished, request_id: 'req-live', run_id: 'run_live', state: 'running',
    final_message_id: null, completed_at: null,
  };
  const live = reconcileTranscriptRequests(idle, { ...SESSION, messages: [final], requests: [running] });
  assert.equal(requestInFlight(live), true);
  assert.equal(activitySchedulerNeeded([{ state: live, includeHistorical: true }], { sseConnected: true }), true,
    'a live Run arms the scheduler again');
  assert.equal(activitySchedulerNeeded(
    [{ state: { sessionId: SESSION.session_id, messages: [], requestPresentations: {} }, includeHistorical: true }],
    { sseConnected: false },
  ), false, 'nothing to poll never arms it');
});
