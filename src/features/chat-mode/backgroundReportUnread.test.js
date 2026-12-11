import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatUnreadStore } from '../../../server/chat_unread_store.js';
import { normalizeMessages } from '../chat-panel/messagePolicy.js';
import {
  acknowledgeUnreadSnapshot, captureUnreadSnapshot, conversationUnreadScope,
  emptyUnreadLedger, observeUnreadMessages, unreadItem, unreadSummary,
} from './unreadPolicy.js';

const session = { sessionId: 'conversation-a', contextGeneration: 1 };
const scope = conversationUnreadScope({ ready: true }, 'agent-a', session);
// Wire shape from build_chat_projection(project_completed_result(...)).
// The publisher retries with activity-final:<final_message_id>, so the same
// execution's final copy retains this message identity, never a job/text key.
const report = (id = 'result-a', extra = {}) => ({
  role: 'assistant', text: 'Scheduled report completed.', source: 'agent_activity.result',
  message_id: id, message_ref: 'message:' + id, session_id: session.sessionId,
  context_generation: session.contextGeneration, source_sequence: 1,
  kind: 'final', channel: 'final', history_eligible: false, canonical: true, ...extra,
});
const observe = (previous, rows) => observeUnreadMessages(previous, normalizeMessages(rows), session);
const baseline = (rows = []) => observeUnreadMessages(emptyUnreadLedger(), normalizeMessages(rows), {
  ...session, snapshotReady: true, baselineMessages: normalizeMessages(rows), replayComplete: true,
});
const count = ledger => unreadSummary(ledger).count;

test('a formal background report counts despite its model-history exclusion and survives replay', () => {
  let ledger = observe(baseline(), [report()]);
  assert.equal(count(ledger), 1);
  ledger = observe(ledger, [report(), report('result-a', { source_sequence: 30 })]);
  assert.equal(count(ledger), 1, 'Retried delivery keeps one publisher-owned identity');
  ledger = observe(ledger, [report('result-b'), report('result-error', { text: 'Scheduled task failed.' })]);
  assert.equal(count(ledger), 3, 'Separate executions and a formal error report count even with equal report text');
  ledger = observe(ledger, [report('no-final', { text: '' })]);
  assert.equal(count(ledger), 3, 'A run without a visible final does not manufacture unread');
});

test('only formal activity results bypass history exclusion; explicit hidden/internal flags still win', () => {
  const excluded = [
    report('progress', { kind: 'progress', channel: 'commentary', history_eligible: true }),
    report('fragment', { kind: 'message', channel: 'final' }),
    report('provisional', { kind: 'provisional' }),
    report('transport', { source: 'telegram' }),
    report('hidden', { presentation_enabled: false }),
    report('internal', { delivery_class: 'internal' }),
    report('unadmitted', { admittedToWorkbench: false }),
    report('invisible', { hasVisibleContent: false }),
    report('foreign-session', { session_id: 'conversation-b' }),
    report('foreign-generation', { context_generation: 2 }),
  ];
  for (const row of excluded) {
    assert.equal(unreadItem(normalizeMessages([row])[0], session), null, row.message_id);
  }
  const ledger = observe(baseline(), [...excluded, report()]);
  assert.equal(count(ledger), 1);
});

test('history replay cannot acknowledge an unread report, and capture cannot read a later execution', () => {
  const first = observe(baseline(), [report()]);
  const captured = captureUnreadSnapshot(first, scope);
  const later = observe(first, [report(), report('later')]);
  assert.equal(count(later), 2);
  const readFirst = acknowledgeUnreadSnapshot(later, captured, scope);
  assert.equal(count(readFirst), 1);
  assert.equal(count(observe(readFirst, [report(), report('later')])), 1);
  const allRead = acknowledgeUnreadSnapshot(readFirst, captureUnreadSnapshot(readFirst, scope), scope);
  assert.equal(count(observe(allRead, [report(), report('later')])), 0);
  assert.equal(count(baseline([report()])), 0, 'Initial accepted history is still baseline, not a new arrival');
});

test('formal report read state persists through service restart and a stale browser merge without storing bodies', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-background-unread-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const request = ledger => ({ schema_version: 1, scopes: [{
    scope_token: scope, known_revision: 0, ...(ledger ? { ledger } : {}),
  }] });
  const store = new ChatUnreadStore({ stateDir: root });
  const received = observe(baseline(), [report()]);
  const saved = store.sync(request(received)).scopes[0].ledger;
  assert.equal(count(saved), 1);
  const reopened = new ChatUnreadStore({ stateDir: root });
  const restored = reopened.sync(request()).scopes[0].ledger;
  assert.equal(count(observe(restored, [report()])), 1, 'Preview/replay is not a read acknowledgement');
  const read = acknowledgeUnreadSnapshot(restored, captureUnreadSnapshot(restored, scope), scope);
  reopened.sync(request(read));
  const stale = reopened.sync(request(received)).scopes[0].ledger;
  assert.equal(count(stale), 0);
  const afterRestart = new ChatUnreadStore({ stateDir: root }).sync(request()).scopes[0].ledger;
  assert.equal(count(observe(afterRestart, [report()])), 0);
  const persisted = fs.readdirSync(reopened.scopeDir)
    .map(name => fs.readFileSync(path.join(reopened.scopeDir, name), 'utf8')).join('');
  assert.doesNotMatch(persisted, /Scheduled report completed/);
});
