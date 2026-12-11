import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRebootOperationObserver,
  rebootObservationBasisMs,
  rebootObservationOwns,
  rebootOperationNeedsObservation,
  rebootReceiptCreatedMs,
  rebootReconnectPollInterval,
  remoteCatchUpClockMs,
  remoteCatchUpObservationExpired,
  staleColdRestart,
} from './rebootOperationObserver.js';
import {
  rebootDiscoveryCandidate,
  rebootDiscoveryDisposition,
  rebootRemoteCatchUpProblem,
  reconcileRebootOperation,
} from './rebootOperationPolicy.js';
const active = { action:'reboot', operation_id:'op-1', mode:'max', status:'running', terminal:false, latest_sequence:1 };
const done = { ...active, status:'completed', terminal:true, latest_sequence:3, connection_restored:true };

test('only an old unfinished cold restart stops being followed', () => {
  const old = { action: 'restart', mode: 'cold', operation_id: 'rst_20261115T135747Z_93c38ad2a401',
    status: 'running', terminal: false };
  const now = Date.parse('2026-11-26T10:42:00Z');
  assert.equal(staleColdRestart(old, now), true);
  assert.equal(staleColdRestart({ ...old, status: 'completed', terminal: true }, now), false);
  assert.equal(staleColdRestart({ ...old, operation_id: 'rst_20261126T104100Z_93c38ad2a401' }, now), false);
  assert.equal(staleColdRestart(active, now), false);
});

test('an observed unconfirmed cold receipt notifies cleanup once at the 24-hour boundary', async t => {
  const deadline = Date.parse('2026-11-28T12:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: deadline - 1 });
  const unconfirmed = {
    operation_id: 'rst_20261127T120000Z_0123456789ab',
    action: 'restart', kind: 'cold', mode: 'cold', status: 'failed', terminal: true,
    reason: 'restart_unconfirmed', phase: 'terminal_verification', latest_sequence: 6,
  };
  let reads = 0;
  const observations = [];
  const observer = createRebootOperationObserver({
    operation: unconfirmed, read: async () => { reads++; return { operation: unconfirmed }; },
    isCurrent: () => true, onObservation: row => observations.push(row), onUnavailable: assert.fail,
  });
  assert.equal(rebootOperationNeedsObservation(unconfirmed), true);
  await observer.poll();
  assert.deepEqual(observations, [unconfirmed]);

  t.mock.timers.setTime(deadline);
  assert.equal(staleColdRestart(unconfirmed), true);
  assert.equal(rebootOperationNeedsObservation(unconfirmed), false);
  await observer.poll();
  await observer.poll();
  assert.equal(reads, 1);
  assert.deepEqual(observations, [unconfirmed, unconfirmed]);
  observer.dispose();
});

test('an expired backend result stops observation even if the client clock is behind', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-28T11:59:00Z') });
  const pending = {
    ...active, operation_id: 'rst_20261127T120000Z_0123456789ab',
    action: 'restart', kind: 'cold', mode: 'cold',
  };
  const expired = {
    ...pending, status: 'failed', terminal: true, reason: 'restart_observation_expired', latest_sequence: 2,
  };
  const observations = [];
  const observer = createRebootOperationObserver({ operation: pending, isCurrent: () => true,
    read: async () => ({ operation: expired }), onObservation: row => observations.push(row), onUnavailable: assert.fail });
  await observer.poll();
  await observer.poll();
  assert.deepEqual(observations, [expired]);
  assert.equal(staleColdRestart(expired), true);
  assert.equal(rebootOperationNeedsObservation(expired), false);
  observer.dispose();
});

test('cold restart observation is immediate for two minutes then backs off without stopping', () => {
  const startedAt = 1_000_000;
  assert.equal(rebootReconnectPollInterval(startedAt, startedAt + 119_999), 1_000);
  assert.equal(rebootReconnectPollInterval(startedAt, startedAt + 120_000), 15_000);
  assert.equal(rebootReconnectPollInterval(startedAt, startedAt + 15 * 60_000), 15_000);
});

test('a stalled receipt read times out and the same operation remains observable', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release, firstSignal, calls = 0, settled = false;
  const rows = [], unavailable = [], sequences = [];
  const observer = createRebootOperationObserver({ operation: active,
    read: (after, options) => {
      sequences.push(after);
      if (++calls === 1) { firstSignal = options?.signal; return new Promise(resolve => { release = resolve; }); }
      return Promise.resolve({ operation: done });
    }, isCurrent: () => true, onObservation: row => rows.push(row), onUnavailable: error => unavailable.push(error) });
  const first = observer.poll().then(() => { settled = true; });
  try {
    await observer.poll();
    assert.equal(calls, 1, 'Overlapping triggers do not duplicate a live read');
    t.mock.timers.tick(10_000);
    await new Promise(setImmediate);
    assert.equal(settled, true, 'A permanently pending HTTP read cannot own the observer forever');
    assert.equal(firstSignal.aborted, true);
    assert.equal(unavailable[0].name, 'TimeoutError');
    await observer.poll();
    assert.deepEqual(sequences, [1, 1], 'Retry reads the same receipt and cursor');
    assert.equal(rows[0].operation_id, active.operation_id);
    release({ operation: { ...active, status: 'failed', terminal: true, latest_sequence: 99 } });
    await new Promise(setImmediate);
    assert.equal(rows.length, 1, 'A late reply from the timed-out read cannot change the result');
    assert.equal(rows[0].status, 'completed');
  } finally { release?.({ operation: done }); await first; observer.dispose(); }
});

test('a durable receipt continues beyond the former UI deadline and completes without resubmission', async () => {
  const rows = [];
  let next = active;
  const observer = createRebootOperationObserver({operation:active,
    read:async()=>({operation:next}), isCurrent:()=>true, onObservation:r=>rows.push(r), onUnavailable:assert.fail});
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 30*60_000;
    await observer.poll();
    assert.equal(rows.at(-1).status,'running');
    next=done;
    await observer.poll();
    assert.equal(rows.at(-1).status,'completed');
    assert.equal(rebootOperationNeedsObservation(rows.at(-1)),false);
  } finally { Date.now = realNow; observer.dispose(); }
});

test('receipt disposal cancels a stalled read, and a successful read clears its deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal;
  const unavailable = [];
  const observer = createRebootOperationObserver({ operation: active,
    read: (_after, options) => { signal = options.signal; return new Promise(() => {}); },
    isCurrent: () => true, onObservation: assert.fail, onUnavailable: error => unavailable.push(error) });
  const pending = observer.poll();
  observer.dispose();
  await pending;
  assert.equal(signal.aborted, true);
  assert.deepEqual(unavailable, []);
  let completedSignal;
  const completed = createRebootOperationObserver({ operation: active,
    read: async (_after, options) => { completedSignal = options.signal; return { operation: done }; },
    isCurrent: () => true, onObservation: () => {}, onUnavailable: assert.fail });
  await completed.poll();
  t.mock.timers.tick(10_000);
  assert.equal(completedSignal.aborted, false, 'A completed read has no remaining abort timer');
  completed.dispose();
});

test('overlapping refresh triggers perform only one read; disconnect preserves the operation', async () => {
  let release, calls=0, missing=0;
  const rows=[];
  const observer=createRebootOperationObserver({operation:active,
    read:()=>{calls++;return new Promise((resolve,reject)=>{release={resolve,reject};});},
    isCurrent:()=>true,onObservation:r=>rows.push(r),onUnavailable:()=>missing++});
  const first=observer.poll();
  await observer.poll();
  assert.equal(calls,1);
  release.reject(Error('planned disconnect'));
  await first;
  assert.equal(missing,1);
  assert.equal(rows.length,0);
  const retry=observer.poll();
  release.resolve({operation:done});
  await retry;
  assert.equal(rows[0].operation_id,'op-1');
});

test('a successful receipt with a pending Remote catch-up keeps being observed', async () => {
  const settled = {...done, connection_restored:true};
  assert.equal(rebootOperationNeedsObservation(settled),false);
  // The reboot is terminal, yet the Remote has not answered: reading again is
  // the only way its later failure can reach the operator.
  const pending = {...settled, remote:{status:'pending'}};
  assert.equal(rebootOperationNeedsObservation(pending),true);
  // A Remote that answered "I could not confirm it" is still not recovered: the
  // operator may fix it outside this page, and only a trusted caught-up read may
  // clear the warning.
  const answered = {...settled, remote:{status:'unconfirmed',reason:'remote_health_unconfirmed'}};
  assert.equal(rebootOperationNeedsObservation(answered),true);
  // Once the promise itself expired there is nothing left to learn.
  const expired = {...settled, remote:{status:'unconfirmed',reason:'remote_restart_pending_expired'}};
  assert.equal(rebootOperationNeedsObservation(expired),false);
  // A recovered Remote clears it, and an old operation stops being followed.
  assert.equal(rebootOperationNeedsObservation({...settled, remote:{status:'restarted',verified:true}}),false);
  assert.equal(rebootOperationNeedsObservation({
    ...settled, created_at:'2020-01-01T00:00:00Z',
    remote:{status:'failed',reason:'remote_restart_failed'},
  }),false);
});

test('a receipt stamped in Unix seconds still reaches its 24-hour bound', () => {
  const settled = { ...done, connection_restored: true };
  const now = Date.parse('2026-12-01T12:00:00Z');
  // The instance writes created_at as Unix seconds; Date.parse on "…" would be
  // NaN, which silently switched the bound off and left the observer polling a
  // dead failure for ever — the very observer that then hid the next restart.
  const createdSeconds = Math.round((now - 25 * 60 * 60 * 1000) / 1000);
  assert.equal(rebootReceiptCreatedMs({ created_at: createdSeconds }), createdSeconds * 1000);
  assert.equal(rebootReceiptCreatedMs({ created_at: String(createdSeconds) }), createdSeconds * 1000);
  assert.equal(
    rebootReceiptCreatedMs({ created_at: '2026-12-01T11:00:00Z' }),
    Date.parse('2026-12-01T11:00:00Z'),
  );
  const failed = { ...settled, created_at: createdSeconds, remote: { status: 'failed', reason: 'remote_restart_failed' } };
  assert.equal(remoteCatchUpObservationExpired(failed, now), true);
  // Fresh enough: still followed, because the answer can still change.
  assert.equal(remoteCatchUpObservationExpired({ ...failed, created_at: Math.round((now - 60_000) / 1000) }, now), false);
  // A recovered Remote is never "expired": it simply has nothing left to read.
  assert.equal(remoteCatchUpObservationExpired({
    ...failed, remote: { status: 'restarted', verified: true },
  }, now), false);
});

test('a long hand-back keeps the catch-up observable until it really answers', () => {
  // The backend holds the promise alive while captured work is handed back, so
  // the client keeps reading; it only stops once the answer is terminal, and
  // that terminal answer is also the point where no restart can follow.
  const settled = {...done, connection_restored:true};
  const pending = {...settled, remote:{status:'pending'}};
  assert.equal(rebootOperationNeedsObservation(pending),true);
  assert.equal(rebootOperationNeedsObservation({...pending}),true);
  assert.equal(rebootOperationNeedsObservation({...settled, remote:{status:'restarted',verified:true}}),false);
  assert.equal(rebootOperationNeedsObservation({...settled, remote:{status:'unconfirmed',reason:'remote_restart_pending_expired'}}),false);
});

test('connection changes and disposal reject late replies, while a real failure stays a failure', async () => {
  let current=true, resolve;
  const rows=[];
  const observer=createRebootOperationObserver({operation:active,
    read:()=>new Promise(r=>resolve=r),isCurrent:()=>current,onObservation:r=>rows.push(r),onUnavailable:assert.fail});
  const pending=observer.poll();
  current=false;resolve({operation:done});await pending;
  assert.equal(rows.length,0);observer.dispose();
  assert.equal(rebootOperationNeedsObservation({...active,status:'failed',terminal:true}),false);
  assert.equal(rebootOperationNeedsObservation({...done,connection_restored:false}),true);
});


test('an operator retry re-reads a receipt that already looks settled', async () => {
  // The failure the operator is looking at: reboot finished, the Remote never
  // followed, and the queued promise ran out. Nothing asks for this receipt
  // again, so a click that the instance accepts would change nothing on screen.
  const expired = { ...done, remote: { status: 'unconfirmed', reason: 'remote_restart_pending_expired' } };
  assert.equal(rebootOperationNeedsObservation(expired), false);
  const reQueued = { ...expired, remote: { status: 'pending', queued_at: Math.floor(Date.now() / 1000) } };
  const recovered = { ...expired, remote: { status: 'restarted', verified: true, reason: null } };
  const reads = [];
  let next = reQueued;
  const rows = [];
  const idle = createRebootOperationObserver({ operation: expired,
    read: async () => { reads.push('idle'); return { operation: next }; },
    isCurrent: () => true, onObservation: r => rows.push(r), onUnavailable: assert.fail });
  await idle.poll();
  assert.deepEqual(reads, [], 'A settled receipt is not re-read without a retry');
  idle.dispose();

  const retried = createRebootOperationObserver({ operation: expired, forceInitialRead: true,
    read: async () => ({ operation: next }),
    isCurrent: () => true, onObservation: r => rows.push(r), onUnavailable: assert.fail });
  await retried.poll();
  assert.equal(rows.at(-1).remote.status, 'pending', 'The accepted retry is visible as a queued catch-up');
  next = recovered;
  await retried.poll();
  assert.equal(rows.at(-1).remote.status, 'restarted');
  assert.equal(rebootOperationNeedsObservation(rows.at(-1)), false, 'Recovery ends the observation');
  retried.dispose();
});
// A receipt older than the reboot's own 24 hours, still warning about a Remote
// that never followed. This is the shape an operator retries.
const OLD_FAILED = {
  action: 'restart', kind: 'cold', mode: 'cold',
  operation_id: 'rst_20261201T050000Z_0123456789ab',
  status: 'completed', terminal: true, connection_restored: true,
  created_at: Date.parse('2026-12-01T05:00:00Z') / 1000,
  remote: { status: 'failed', reason: 'remote_restart_failed', verified: false },
};

test('a fresh catch-up round is the observation boundary, not the reboot age', async t => {
  const now = Date.parse('2026-12-02T06:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  assert.equal(rebootOperationNeedsObservation(OLD_FAILED), false,
    'an aged failure with no fresh round is not observed for ever');
  assert.equal(remoteCatchUpObservationExpired(OLD_FAILED), true);

  // The operator retried and the instance queued a new round on the same
  // operation; its own clock is a minute old.
  const queuedAt = now - 60_000;
  const pending = { ...OLD_FAILED, remote: {
    status: 'pending', target_commit: 'a'.repeat(40), verified: false,
    catch_up_at: queuedAt / 1000, requested_by: 'user:7',
  } };
  assert.equal(remoteCatchUpClockMs(pending), queuedAt);
  assert.equal(rebootObservationBasisMs(pending), queuedAt);
  assert.equal(remoteCatchUpObservationExpired(pending), false);
  assert.equal(rebootOperationNeedsObservation(pending), true);

  const recovered = { ...pending, remote: {
    status: 'restarted', target_commit: 'a'.repeat(40), running_commit: 'a'.repeat(40),
    verified: true, catch_up_at: (now - 1_000) / 1000, requested_by: 'user:7',
  } };
  const observations = [];
  const observer = createRebootOperationObserver({
    operation: pending,
    read: async () => ({ operation: recovered }),
    isCurrent: () => true,
    onObservation: row => observations.push(row),
    onUnavailable: assert.fail,
  });
  await observer.poll();
  assert.equal(observations.length, 1, 'the queued round is read, not abandoned');
  assert.equal(observations[0].remote.status, 'restarted');
  // Only a trusted result clears the warning the operator is looking at.
  assert.equal(rebootRemoteCatchUpProblem(observations[0]), '');
  observer.dispose();
});
// A short disconnect can spend every attempt the reader has while the answer to
// a retried catch-up is still being written. Ownership must end there, or the
// instance's real result (same operation, same frozen sequence, newer clock)
// reaches discovery and is then thrown away - leaving the warning on screen.
test('a round the reader never got to see is finished by discovery, not abandoned', async t => {
  const now = Date.parse('2026-12-02T06:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const readFailed = { ...OLD_FAILED, latest_sequence: 2, remote: {
    status: 'failed', reason: 'remote_restart_failed', verified: false, requested_by: 'user:7',
    catch_up_at: Date.parse('2026-12-01T05:10:00Z') / 1000 } };
  assert.equal(rebootOperationNeedsObservation(readFailed), false,
    'an aged failure with no live round is not observed for ever');

  let reads = 0;
  const observer = createRebootOperationObserver({
    operation: readFailed, forceInitialRead: true,
    read: async () => { reads++; throw Error('system_restart_progress_unavailable'); },
    isCurrent: () => true, onObservation: () => {}, onUnavailable: () => {},
  });
  for (let attempt = 0; attempt < 8; attempt++) await observer.poll();
  assert.equal(reads, 5, 'the reader attempts are bounded');
  observer.dispose();

  // Its attempts are spent and the operation is past what observation can still
  // learn, so discovery is allowed to deliver the answer.
  assert.equal(rebootObservationOwns(readFailed, readFailed.operation_id), false);

  const recovered = { ...readFailed, remote: {
    status: 'restarted', target_commit: 'b'.repeat(40), running_commit: 'b'.repeat(40),
    verified: true, requested_by: 'user:7', catch_up_at: (now - 1_000) / 1000 } };
  const candidate = rebootDiscoveryCandidate([recovered], { currentOperation: readFailed });
  assert.equal(candidate?.operation_id, readFailed.operation_id);
  assert.equal(rebootDiscoveryDisposition(candidate, { currentOperation: readFailed }), 'reconcile');

  const merged = reconcileRebootOperation(readFailed, candidate);
  assert.equal(merged.remote.status, 'restarted');
  assert.equal(rebootRemoteCatchUpProblem(merged), '', 'the warning is cleared by the real result');

  // While the reader still has somewhere to go it keeps ownership, so the same
  // receipt is not presented twice.
  assert.equal(rebootObservationOwns({ ...readFailed, remote: {
    status: 'pending', catch_up_at: (now - 1_000) / 1000 } }, readFailed.operation_id), true);
});