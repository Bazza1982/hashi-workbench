import test from 'node:test';
import assert from 'node:assert/strict';

import {
  rebootCommandReplyText,
  rebootDiscoveryCandidate,
  rebootDiscoveryDisposition,
  rebootOperationFromCommandResult,
  rebootOperationIsNewer,
  rebootOperationMerges,
  rebootOperationProgressLabel,
  rebootRemoteCatchUpDisabled,
  rebootRemoteCatchUpProblem,
  reconcileRebootOperation,
  rebootOperationSucceeded,
  rebootOperationTerminal,
} from './rebootOperationPolicy.js';

test('a settled Remote catch-up only reads as a problem on a terminal reboot', () => {
  const base = { action: 'reboot', operation_id: 'x', mode: 'max' };
  assert.equal(rebootRemoteCatchUpProblem({ ...base, status: 'running', terminal: false,
    remote: { status: 'failed' } }), '', 'a running reboot must not claim its Remote failed');
  assert.equal(rebootRemoteCatchUpProblem({ ...base, status: 'succeeded', terminal: true,
    remote: { status: 'pending' } }), '', 'a queued catch-up is not a failure yet');
  assert.equal(rebootRemoteCatchUpProblem({ ...base, status: 'succeeded', terminal: true,
    remote: { status: 'restarted' } }), '');
  assert.equal(rebootRemoteCatchUpProblem({ ...base, status: 'succeeded', terminal: true }),
    '', 'a reboot with no Remote sub-result stays silent');
  assert.equal(rebootRemoteCatchUpProblem({ ...base, status: 'succeeded', terminal: true,
    remote: { status: 'FAILED' } }), 'failed');
  assert.equal(rebootRemoteCatchUpProblem({ ...base, status: 'succeeded', terminal: true,
    remote: { status: 'unconfirmed' } }), 'unconfirmed');
});

test('a catch-up the instance could not verify never reads as recovered', () => {
  const base = { action: 'reboot', operation_id: 'x', mode: 'max', status: 'succeeded', terminal: true };
  // The instance reports ``skipped`` when it could not even look at the Remote:
  // no runtime claim, an operator-disabled Remote, settings it could not read.
  // None of those prove the gateway is on the adopted commit, so the warning has
  // to stay up instead of being cleared by a delivery that changed nothing.
  assert.equal(rebootRemoteCatchUpProblem({
    ...base, remote: { status: 'skipped', reason: 'remote_not_running', verified: false },
  }), 'unconfirmed');
  assert.equal(rebootRemoteCatchUpProblem({
    ...base, remote: { status: 'skipped', reason: 'target_commit_unknown' },
  }), 'unconfirmed');
  // A restart the instance says it could not verify is not a recovery either.
  assert.equal(rebootRemoteCatchUpProblem({
    ...base, remote: { status: 'restarted', verified: false, running_commit: 'b'.repeat(40) },
  }), 'unconfirmed');
  // Only proof clears it.
  assert.equal(rebootRemoteCatchUpProblem({
    ...base, remote: { status: 'skipped', reason: 'remote_current', verified: false },
  }), '');
  assert.equal(rebootRemoteCatchUpProblem({
    ...base, remote: { status: 'restarted', verified: true },
  }), '');
  // Prose in the answer is data, not a verdict: an instance that answers in words
  // while the receipt still carries a failure cannot clear the warning.
  assert.equal(rebootRemoteCatchUpProblem({
    ...base, message: 'it worked', remote: { status: 'failed', reason: 'remote_restart_failed' },
  }), 'failed');
});

test('restart discovery baselines old completions without hiding current or later work', () => {
  const completed = { action: 'reboot', operation_id: 'old', status: 'completed', terminal: true };
  const running = { action: 'reboot', operation_id: 'running', status: 'running', terminal: false };
  const known = new Set(['known']);

  assert.equal(rebootDiscoveryDisposition(completed, { initialObservation: true }), 'remember');
  assert.equal(rebootDiscoveryDisposition(running, { initialObservation: true }), 'present');
  assert.equal(rebootDiscoveryDisposition(completed, {
    initialObservation: true, targetOperationId: 'old',
  }), 'reconcile');
  assert.equal(rebootDiscoveryDisposition({ ...completed, operation_id: 'known' }, {
    knownOperationIds: known,
  }), 'ignore');
  assert.equal(rebootDiscoveryDisposition(completed), 'present');
});

test('a newer restart on the same connection can replace the warning an old one left', () => {
  const failed = { action: 'reboot', operation_id: 'old', status: 'completed', terminal: true,
    remote: { status: 'failed', reason: 'remote_restart_failed' } };
  const newer = { action: 'reboot', operation_id: 'new', status: 'running', terminal: false };
  // The receipt reader is following the failed operation. Discovery must not stop
  // there: the warning it keeps on screen is exactly what would hide the reboot
  // someone started from another entry point.
  assert.deepEqual(
    rebootDiscoveryCandidate([failed, newer], { observedOperationId: 'old' }),
    newer,
  );
  // With nothing else around there is nothing to present, and the observed
  // operation is never presented twice.
  assert.equal(rebootDiscoveryCandidate([failed], { observedOperationId: 'old' }), null);
  // Without an observer the list is taken as it comes.
  assert.deepEqual(rebootDiscoveryCandidate([failed, newer]), failed);
  assert.equal(rebootDiscoveryCandidate([], {}), null);
  assert.equal(rebootDiscoveryCandidate(null), null);
});

test('the answer to the catch-up command is read as plain text, newest message last', () => {
  // The instance replays its reply as messages; the bar shows its sentence, so
  // the markup must not leak into the UI as literal tags.
  assert.equal(
    rebootCommandReplyText({ messages: [{ text: 'older' }, { text: '🟠 <b>没有重启 Remote</b>：操作 <code>abc</code> 尚未结算。' }] }),
    '🟠 没有重启 Remote：操作 abc 尚未结算。',
  );
  assert.equal(rebootCommandReplyText({ result: { messages: [{ text: 'queued' }] } }), 'queued');
  assert.equal(rebootCommandReplyText({ message: 'plain' }), 'plain');
  // Nothing to say is not a reason to invent a sentence.
  assert.equal(rebootCommandReplyText({}), '');
  assert.equal(rebootCommandReplyText(null), '');
});

test('accepted command result exposes one stable reboot operation identity', () => {
  assert.deepEqual(
    rebootOperationFromCommandResult({ result: { operation: { action: 'reboot', operation_id: 'reboot-1', status: 'accepted' } } }),
    { action: 'reboot', operation_id: 'reboot-1', status: 'accepted' },
  );
  assert.deepEqual(
    rebootOperationFromCommandResult({ mode: 'min', operation_id: 'reboot-2', status: 'running' }),
    { mode: 'min', operation_id: 'reboot-2', status: 'running' },
  );
  assert.equal(rebootOperationFromCommandResult({ message: 'starting' }), null);
  assert.equal(rebootOperationFromCommandResult({ id: 'ordinary-card', status: 'running' }), null);
  assert.equal(rebootOperationFromCommandResult({ operation: {
    action: 'delete', operation_id: 'deletion-1', status: 'running',
  } }), null);
  const typed = { action: 'reboot', operation_id: 'reboot-3', mode: 'max',
    presentation_ack: { required: true, status: 'pending', expected_sequence: 1 } };
  assert.deepEqual(rebootOperationFromCommandResult({ operation_id: 'reboot-3', operation: typed }), typed);
});

test('reboot operation progress is selected by monotonic sequence', () => {
  const operation = {
    status: 'running',
    progress: [
      { sequence: 4, phase: 'activate' },
      { sequence: 2, phase: 'quiesce' },
    ],
  };
  assert.equal(rebootOperationProgressLabel(operation), 'activate');
  assert.equal(rebootOperationTerminal(operation), false);
});

test('only authoritative successful terminal states are success', () => {
  assert.equal(rebootOperationSucceeded({ terminal: true, status: 'completed' }), true);
  assert.equal(rebootOperationSucceeded({ terminal: true, status: 'failed' }), false);
  assert.equal(rebootOperationTerminal({ terminal: true, status: 'failed' }), true);
});

test('operation reconciliation never lets invalid, foreign, or older observations replace current truth', () => {
  const current = {
    action: 'reboot', operation_id: 'reboot-1', status: 'running', terminal: false, latest_sequence: 4,
    progress: [{ sequence: 4, phase: 'start_presented' }],
  };
  assert.deepEqual(reconcileRebootOperation(current, null), current);
  assert.deepEqual(reconcileRebootOperation(current, {
    action: 'reboot', operation_id: 'reboot-other', status: 'completed', terminal: true, latest_sequence: 9,
  }), current);
  assert.deepEqual(reconcileRebootOperation(current, {
    action: 'reboot', operation_id: 'reboot-1', status: 'running', terminal: false, latest_sequence: 3,
  }), current);
  const completed = { ...current, status: 'completed', terminal: true };
  assert.deepEqual(reconcileRebootOperation(completed, current), completed);
  const newer = { ...current, latest_sequence: 5, progress: [{ sequence: 5, phase: 'switching' }] };
  assert.deepEqual(reconcileRebootOperation(current, { operation: newer }), newer);
});


test('a Remote the operator turned off is not reported as a catch-up failure', () => {
  const base = { action: 'reboot', operation_id: 'op-off', status: 'completed', terminal: true,
    connection_restored: true };
  for (const reason of ['remote_disabled_by_operator', 'remote_disabled_by_configuration']) {
    const operation = { ...base, remote: { status: 'skipped', reason } };
    assert.equal(rebootRemoteCatchUpProblem(operation), '',
      'Deliberately disabled must not raise a fault the operator cannot fix');
    assert.equal(rebootRemoteCatchUpDisabled(operation), true);
  }
  // Anything else that failed to prove recovery keeps its warning.
  assert.equal(rebootRemoteCatchUpProblem({ ...base, remote: { status: 'skipped', reason: 'remote_not_running' } }),
    'unconfirmed');
  assert.equal(rebootRemoteCatchUpProblem({ ...base, remote: { status: 'failed', reason: 'remote_restart_failed' } }),
    'failed');
});

test('discovery cannot fall back to an older operation and clear the current warning', () => {
  const current = { action: 'reboot', operation_id: 'op-new', status: 'failed', terminal: true,
    created_at: '2026-12-02T05:00:00Z', remote: { status: 'failed', reason: 'remote_restart_failed' } };
  const older = { action: 'reboot', operation_id: 'op-old', status: 'completed', terminal: true,
    created_at: '2026-12-02T04:00:00Z', connection_restored: true };
  const newest = { action: 'reboot', operation_id: 'op-later', status: 'running', terminal: false,
    created_at: '2026-12-02T06:00:00Z' };
  // HASHI answers newest-first.
  assert.equal(rebootDiscoveryCandidate([current, older], { currentOperation: current }), null);
  assert.equal(rebootDiscoveryCandidate([newest, current, older], { currentOperation: current }).operation_id, 'op-later');
  assert.equal(rebootDiscoveryDisposition(older, { currentOperation: current }), 'ignore');
  assert.equal(rebootDiscoveryDisposition(newest, { currentOperation: current }), 'present');
  assert.equal(rebootOperationIsNewer(current, current), false);
  // Same instant is not "newer".
  assert.equal(rebootOperationIsNewer({ ...older, created_at: current.created_at }, current), false);
  // A receipt with no comparable clock is not treated as older either: nothing
  // proves it is, and legacy receipts must keep working.
  assert.equal(rebootOperationIsNewer({ operation_id: 'op-x' }, current), true);
});
test('the operation on screen can merge its own later result, but nothing older may take over', () => {
  // A retried catch-up answers on an operation whose main flow already finished:
  // HASHI keeps sending the same latest_sequence for failed, pending and
  // restarted. Only the catch-up clock moves, so that is what has to be read as
  // "a later answer" - requiring the sequence to climb would make the real
  // recovery unreachable.
  const current = { action: 'reboot', operation_id: 'op-old', status: 'completed', terminal: true,
    latest_sequence: 2, created_at: '2026-12-01T05:00:00Z',
    remote: { status: 'pending', catch_up_at: 1796100000, requested_by: 'user:7' } };
  const resolved = { ...current,
    remote: { status: 'restarted', verified: true, catch_up_at: 1796100600, requested_by: 'user:7' } };
  const lateOld = { ...current,
    remote: { status: 'failed', reason: 'remote_restart_failed', verified: false,
      catch_up_at: 1796099400, requested_by: 'user:7' } };
  const older = { action: 'reboot', operation_id: 'op-ancient', status: 'completed', terminal: true,
    created_at: '2026-12-01T04:00:00Z', connection_restored: true };
  const newer = { action: 'reboot', operation_id: 'op-later', status: 'running', terminal: false,
    created_at: '2026-12-02T06:00:00Z' };

  // The same operation is not "a candidate that must out-rank itself": its own
  // final result has to be able to arrive after the dedicated reader stopped.
  assert.equal(rebootDiscoveryCandidate([resolved], { currentOperation: current }).operation_id, 'op-old');
  assert.equal(rebootDiscoveryDisposition(resolved, { currentOperation: current, knownOperationIds: new Set(['op-old']) }),
    'reconcile');
  // Nothing older may still take the screen, and a genuinely newer reboot may.
  assert.equal(rebootDiscoveryCandidate([older], { currentOperation: current }), null);
  assert.equal(rebootDiscoveryCandidate([newer, resolved, older], { currentOperation: current }).operation_id, 'op-later');
  // The operation under an active reader is skipped, not its whole poll.
  assert.equal(rebootDiscoveryCandidate([resolved], { observedOperationId: 'op-old', currentOperation: current }), null);

  // An older answer for the same operation arriving late is not a later result:
  // it may not pull a resolved warning back into failure.
  assert.equal(rebootOperationMerges(lateOld, resolved), false);
  assert.equal(rebootDiscoveryCandidate([lateOld], { currentOperation: resolved }), null);
  assert.equal(reconcileRebootOperation(resolved, lateOld).remote.status, 'restarted');

  // The instance's own answer keeps the frozen sequence, so the merge is decided
  // by the clock alone - and merging it is what lets the bar clear.
  assert.equal(resolved.latest_sequence, current.latest_sequence);
  assert.equal(rebootOperationMerges(resolved, current), true);
  assert.equal(reconcileRebootOperation(current, resolved).remote.status, 'restarted');
  assert.equal(rebootRemoteCatchUpProblem(reconcileRebootOperation(current, resolved)), '');
  // A new round starting on the same operation is still news even though the
  // settled verdict would otherwise be kept.
  const restarted = { ...resolved };
  const secondRound = { ...current, remote: { status: 'pending', catch_up_at: 1796101200, requested_by: 'user:7' } };
  assert.equal(reconcileRebootOperation(restarted, secondRound).remote.status, 'pending');
});
