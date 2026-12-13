import assert from 'node:assert/strict';
import test from 'node:test';

import {
  presentationRequestId,
  activityFailurePlan,
  applyActivityPayload,
  expectsFinal,
  presentationNotice,
  reconcileTranscriptRequests,
  registerRequest,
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

test('a stale cancelled request is cleared once a newer message or newer Run lands', () => {
  // 1) Cancelled turn followed by a scheduled/out-of-band assistant message (no new requestId)
  const afterScheduledReply = {
    activeRequestId: null,
    latestRequestId: 'req-old-cancel',
    isTyping: false,
    messages: [
      { requestId: 'req-old-cancel', role: 'user', content: 'yesterday question' },
      { role: 'assistant', channel: 'notification', content: '05:07 daily briefing', createdAt: '2026-12-14T05:07:00+11:00' },
    ],
    requestPresentations: {
      'req-old-cancel': { requestId: 'req-old-cancel', phase: 'cancelled', completedAt: Date.parse('2026-12-13T21:00:00+11:00') },
    },
  };
  assert.equal(presentationNotice(afterScheduledReply, {}), '',
    'a newer assistant reply must supersede the stale cancelled banner');

  // 2) Historical discovery containing an older cancelled Run followed by a newer completed Run
  const oldCancelledRun = {
    request_id: 'req-old-cancel', run_id: 'run-old', state: 'cancelled',
    started_at: '2026-12-13T21:00:00+11:00', completed_at: '2026-12-13T21:00:05+11:00', ...SESSION,
  };
  const newerCompletedRun = {
    request_id: 'req-new-done', run_id: 'run-new', state: 'completed', expects_final: false,
    started_at: '2026-12-14T05:07:00+11:00', completed_at: '2026-12-14T05:07:10+11:00', ...SESSION,
  };
  const reconciled = reconcileTranscriptRequests(
    { messages: [{ requestId: 'req-old-cancel', role: 'user', content: 'old' }] },
    { ...SESSION, requests: [oldCancelledRun, newerCompletedRun] },
  );
  assert.equal(reconciled.latestRequestId, 'req-new-done');
  assert.equal(presentationNotice(reconciled, {}), '');

  // 3) Cancelled user prompt rolled out of visible window, but newer timestamped assistant message exists
  const windowShifted = {
    activeRequestId: null,
    latestRequestId: 'req-old-cancel',
    isTyping: false,
    messages: [
      { role: 'assistant', content: 'morning report', createdAt: '2026-12-14T05:07:00+11:00' },
    ],
    requestPresentations: {
      'req-old-cancel': { requestId: 'req-old-cancel', phase: 'cancelled', completedAt: Date.parse('2026-12-13T21:00:00+11:00') },
    },
  };
  assert.equal(presentationNotice(windowShifted, {}), '');

  // 4) Non-visible system receipt after a fresh cancel must NOT hide the cancel notice
  const cancelWithReceipt = {
    activeRequestId: null,
    latestRequestId: 'req-fresh-cancel',
    isTyping: false,
    messages: [
      { requestId: 'req-fresh-cancel', role: 'user', content: 'stop me' },
      { role: 'assistant', kind: 'system-receipt', content: 'Cancelled' },
    ],
    requestPresentations: {
      'req-fresh-cancel': { requestId: 'req-fresh-cancel', phase: 'cancelled' },
    },
  };
  assert.equal(presentationNotice(cancelWithReceipt, {}), 'chatRequestCancelled');
});
