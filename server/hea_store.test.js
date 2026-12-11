import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HeaStore, HEA_CANCEL_SEMANTICS } from './hea_store.js';

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hea-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, store: new HeaStore({ root, ...options }) };
}

function ruleSpec() {
  return {
    canvas_id: 'main', source_agent_id: 'agent-a',
    target_agent_id: 'agent-b', event_type: 'agent.run.completed',
    prompt: 'fixed prompt',
  };
}

function addRule(store, startCursor = 0) {
  return store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor });
}

function event(cursor = 10, eventId = 'evt-1') {
  return {
    cursor, type: 'agent.run.completed', agent_id: 'agent-a',
    event_id: eventId, run_id: 'run-1', session_id: 'session-1',
    occurred_at: '2026-11-20T00:00:00.000Z', automation_origin: false,
  };
}

function rawJournal(store) {
  return fs.readFileSync(store.journalPath, 'utf8');
}

function journalBytes(store) {
  return fs.readFileSync(store.journalPath);
}

test('clean Journal replays exactly the committed records', (t) => {
  const { store } = fixture(t);
  const rule = addRule(store);
  store.recordJob('job-1', { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'accepted', run_id: 'run-a' });
  store.markCursor('connection1', 'HASHI1', 10);
  const reopened = new HeaStore({ root: path.dirname(store.file) });
  assert.equal(reopened.job('job-1').state, 'accepted');
  assert.equal(reopened.cursor('connection1', 'HASHI1'), 10);
  assert.equal(reopened.seq, store.seq);
});

test('torn final JSON record is truncated once; valid prefix survives and appends work', (t) => {
  const { root, store } = fixture(t);
  const rule = addRule(store);
  store.recordJob('job-keep', { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'accepted', run_id: 'run-keep' });
  const committed = journalBytes(store);
  // A partial record without its trailing newline (torn write).
  fs.appendFileSync(store.journalPath, Buffer.from('{"seq":999,"kind":"cursor_set","connection_i'));
  const torn = journalBytes(store);
  assert.ok(torn.length > committed.length);

  const reopened = new HeaStore({ root });
  // Repair happened: the file is back to the committed prefix.
  assert.equal(journalBytes(reopened).length, committed.length);
  assert.deepEqual(journalBytes(reopened), committed);
  assert.equal(reopened.job('job-keep').state, 'accepted');
  assert.equal(reopened.cursor('connection1', 'HASHI1'), 0);

  // Append a new Job after repair; sequence numbering resumes.
  const before = reopened.seq;
  reopened.recordJob('job-after', { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'pending' });
  assert.equal(reopened.seq, before + 1);
  assert.equal(reopened.job('job-after').state, 'pending');

  // Restart again: everything intact, no second repair needed.
  const again = new HeaStore({ root });
  assert.equal(again.job('job-keep').state, 'accepted');
  assert.equal(again.job('job-after').state, 'pending');
  assert.equal(again.seq, reopened.seq);
});

test('torn final newline: a complete record without LF is accepted and separated', (t) => {
  const { root, store } = fixture(t);
  const rule = addRule(store);
  store.recordJob('job-1', { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'pending' });
  // Simulate a crash that lost the trailing newline of the LAST record.
  const bytes = journalBytes(store);
  assert.equal(bytes[bytes.length - 1], 0x0a);
  fs.writeFileSync(store.journalPath, bytes.subarray(0, bytes.length - 1));

  const reopened = new HeaStore({ root });
  assert.equal(reopened.job('job-1').state, 'pending');
  // The loader restored the record separator so the next append cannot glue.
  const after = journalBytes(reopened);
  assert.equal(after[after.length - 1], 0x0a);
  reopened.recordJob('job-2', { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'pending' });
  const third = new HeaStore({ root });
  assert.equal(third.job('job-1').state, 'pending');
  assert.equal(third.job('job-2').state, 'pending');
});

test('truncated UTF-8 sequence at the tail is repaired without losing committed records', (t) => {
  const { root, store } = fixture(t);
  const rule = addRule(store);
  store.recordJob('job-keep', { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'accepted', run_id: 'run-keep' });
  const committed = journalBytes(store);
  // A valid record start cut inside a multi-byte UTF-8 character (é = C3 A9).
  const torn = Buffer.from('\n{"seq":999,"kind":"cursor_set","connection_id":"hé');
  const cut = torn.subarray(0, torn.length - 1); // drop the last byte of é
  fs.appendFileSync(store.journalPath, cut);

  const reopened = new HeaStore({ root });
  assert.deepEqual(journalBytes(reopened), committed);
  assert.equal(reopened.job('job-keep').state, 'accepted');
  reopened.markCursor('connection1', 'HASHI1', 42);
  const again = new HeaStore({ root });
  assert.equal(again.cursor('connection1', 'HASHI1'), 42);
});

test('a corrupted middle record with valid records after it fails loudly and preserves the file', (t) => {
  const { store } = fixture(t);
  const rule = addRule(store);
  store.recordJob('job-1', { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'pending' });
  const original = journalBytes(store);
  // Insert a corrupt line BEFORE a valid new record.
  const valid = `${JSON.stringify({ seq: 999, kind: 'cursor_set', connection_id: 'connection1', instance_id: 'HASHI1', cursor: 55 })}\n`;
  fs.appendFileSync(store.journalPath, `{"seq":998,"kind":"corrupt...\n${valid}`);
  assert.throws(() => new HeaStore({ root: path.dirname(store.file) }), /hea_persisted_state_invalid/);
  // The file must be untouched: silent truncation would discard the valid record.
  assert.equal(journalBytes(store).length, original.length + Buffer.byteLength(`{"seq":998,"kind":"corrupt...\n`) + Buffer.byteLength(valid));
});

test('crash during snapshot: loader recovers from snapshot + journal suffix', (t) => {
  const { root, store } = fixture(t, { compactAfterBytes: 100_000_000 }); // no auto compact
  const rule = addRule(store);
  for (let index = 0; index < 5; index += 1) {
    store.recordJob(`job-${index}`, { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'accepted', run_id: `run-${index}` });
  }
  // Simulate: snapshot was written durably, then the process crashed before
  // rotating the journal. Both files exist.
  const data = { seq: 3, data: { schema: 1, rules: [store.rule(rule.rule_id)], cursors: { connection1: { instance_id: 'HASHI1', cursor: 3 } }, jobs: { 'job-0': store.job('job-0'), 'job-1': store.job('job-1'), 'job-2': store.job('job-2') }, jobOrder: ['job-0', 'job-1', 'job-2'] } };
  fs.writeFileSync(store.snapshotPath, JSON.stringify(data) + '\n');
  const reopened = new HeaStore({ root });
  // Snapshot has jobs 0-2; journal has 0-4 with seqs > 3 replayed.
  assert.equal(reopened.job('job-4').state, 'accepted');
  assert.equal(reopened.seq, 7);
  // A leftover temp file from the crashed snapshot write must not break loading.
  fs.writeFileSync(`${store.snapshotPath}.tmp-999-dead`, 'partial');
  assert.ok(new HeaStore({ root }));
});

test('crash during rotation: journal renamed away, snapshot authoritative', (t) => {
  const { root, store } = fixture(t);
  const rule = addRule(store);
  for (let index = 0; index < 3; index += 1) {
    store.recordJob(`job-${index}`, { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'accepted', run_id: `run-${index}` });
  }
  // Simulate: snapshot written and journal renamed to .old, then crash
  // before the rotated file was removed.
  const snapshot = { seq: store.seq, data: store.data };
  fs.writeFileSync(store.snapshotPath, JSON.stringify(snapshot) + '\n');
  fs.renameSync(store.journalPath, `${store.journalPath}.old-${store.seq}`);
  const reopened = new HeaStore({ root });
  assert.equal(reopened.job('job-2').state, 'accepted');
  assert.equal(reopened.seq, store.seq);
  reopened.recordJob('job-3', { rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1', state: 'pending' });
  assert.equal(reopened.job('job-3').state, 'pending');
});

test('pause/delete cancel ONLY pre-admission states and preserve admission evidence', (t) => {
  const { store } = fixture(t);
  const rule = addRule(store);
  const [pendingId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1', event: event(), cursor: 10, rules: [rule],
  });
  const body = { idempotency_key: 'hea:admitting-job', prompt: 'x' };
  store.recordJob('job-admitting', {
    rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1',
    state: 'admitting', target_session_id: 'session-b', idempotency_key: 'hea:admitting-job',
    request_body: body, next_attempt_at: null,
  }, { durable: true });
  store.recordJob('job-reconciling', {
    rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1',
    state: 'needs_reconciliation', target_session_id: 'session-b', idempotency_key: 'hea:recon-job',
    request_body: { idempotency_key: 'hea:recon-job', prompt: 'y' }, error_code: 'hea_admission_interrupted',
  }, { durable: true });
  store.recordJob('job-retry', {
    rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1',
    state: 'retry_pending', next_attempt_at: new Date().toISOString(),
  }, { durable: true });

  // Pause: pending and retry_pending are pre-admission -> cancelled, bodies
  // cleared; admitting/reconciling keep their evidence and are parked.
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  assert.equal(store.job(pendingId).state, 'cancelled');
  assert.equal(store.job(pendingId).error_code, 'hea_rule_paused_before_admission');
  assert.equal(store.job('job-retry').state, 'cancelled');
  const parked = store.job('job-admitting');
  assert.equal(parked.state, 'needs_reconciliation');
  assert.equal(parked.no_resubmit, true);
  assert.equal(parked.error_code, 'hea_rule_paused_admission_uncertain');
  assert.deepEqual(parked.request_body, body);
  assert.equal(parked.idempotency_key, 'hea:admitting-job');
  assert.equal(parked.target_session_id, 'session-b');
  const parked2 = store.job('job-reconciling');
  assert.equal(parked2.state, 'needs_reconciliation');
  assert.equal(parked2.no_resubmit, true);
  assert.ok(parked2.request_body);

  // Re-enable, then delete: same protection applies.
  store.setEnabled(rule.rule_id, true);
  store.remove(rule.rule_id);
  assert.equal(store.job('job-admitting').state, 'needs_reconciliation');
  assert.equal(store.job('job-admitting').no_resubmit, true);
  // Deleted rule's historical Jobs stay visible and attributable.
  const history = store.recentJobs('main');
  assert.ok(history.some((job) => job.job_id === pendingId));
  assert.ok(history.some((job) => job.job_id === 'job-admitting'));
});

test('resume with startCursor applies enabled+baseline atomically in one record', (t) => {
  const { store } = fixture(t);
  const rule = addRule(store, 0);
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  assert.equal(store.rule(rule.rule_id).enabled, false);
  // Resume with a fresh baseline: both fields land in ONE journal record.
  const before = rawJournal(store).trim().split('\n').length;
  const updated = store.setEnabled(rule.rule_id, true, { startCursor: 105 });
  assert.equal(updated.enabled, true);
  assert.equal(updated.start_cursor, 105);
  const after = rawJournal(store).trim().split('\n').length;
  assert.equal(after, before + 1); // exactly one op, atomic
  // Reopen: the atomic pair survived.
  const reopened = new HeaStore({ root: path.dirname(store.file) });
  assert.equal(reopened.rule(rule.rule_id).enabled, true);
  assert.equal(reopened.rule(rule.rule_id).start_cursor, 105);
  assert.throws(() => store.setEnabled(rule.rule_id, true, { startCursor: -1 }), /hea_cursor_invalid/);
});

test('cancel semantics catalogue matches the documented sets', () => {
  assert.deepEqual(HEA_CANCEL_SEMANTICS.PRE_ADMISSION, ['pending', 'preparing', 'ready', 'retry_pending']);
  assert.deepEqual(HEA_CANCEL_SEMANTICS.ADMISSION_UNCERTAIN, ['admitting', 'needs_reconciliation']);
  assert.equal(HEA_CANCEL_SEMANTICS.UNCERTAIN_CODES.paused, 'hea_rule_paused_admission_uncertain');
  assert.equal(HEA_CANCEL_SEMANTICS.UNCERTAIN_CODES.deleted, 'hea_rule_deleted_admission_uncertain');
});
