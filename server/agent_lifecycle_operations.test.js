import assert from 'node:assert/strict';
import test from 'node:test';

import { ScopedAgentLifecycleLedger } from './agent_lifecycle_operations.js';

const targetA = Object.freeze({
  connection_id: 'a',
  remote_url: 'https://a.example',
  authorization_namespace: 'owner-a',
  authenticated_instance_id: 'instance-a',
});
const targetB = Object.freeze({
  connection_id: 'b',
  remote_url: 'https://b.example',
  authorization_namespace: 'owner-b',
  authenticated_instance_id: 'instance-b',
});

test('same-scope unknown lifecycle intent is stable beyond display TTL and never redispatches', () => {
  let now = 1;
  let sequence = 0;
  const ledger = new ScopedAgentLifecycleLedger({
    now: () => now,
    operationId: () => `operation-${++sequence}`,
  });
  const first = ledger.begin(targetA, 'kurage', true);
  assert.equal(first.dispatch, true);
  ledger.markUnknown(first.record);
  now += 10 * 60 * 1000;
  const repeated = ledger.begin(targetA, 'kurage', true);
  assert.equal(repeated.dispatch, false);
  assert.equal(repeated.record.operation_id, first.record.operation_id);
  assert.equal(repeated.record.phase, 'outcome_unknown');
  assert.throws(
    () => ledger.begin(targetA, 'kurage', false),
    (error) => error.code === 'agent_lifecycle_operation_conflict' && error.status === 409,
  );
});

test('same Agent id on different authenticated targets has independent operation records', () => {
  let sequence = 0;
  const ledger = new ScopedAgentLifecycleLedger({ operationId: () => `operation-${++sequence}` });
  const a = ledger.begin(targetA, 'kurage', true);
  ledger.markUnknown(a.record);
  const b = ledger.begin(targetB, 'kurage', false);
  assert.equal(b.dispatch, true);
  assert.notEqual(a.record.operation_id, b.record.operation_id);
  assert.equal(ledger.reconcile(b.record, targetB, {
    id: 'kurage', is_active: false, online: false, status: 'inactive',
  }), true);
  assert.equal(ledger.get(targetA, 'kurage').phase, 'outcome_unknown');
  assert.equal(ledger.get(targetB, 'kurage').phase, 'confirmed');
});

test('configured active without an online worker cannot settle a start operation', () => {
  const ledger = new ScopedAgentLifecycleLedger({ operationId: () => 'operation-start' });
  const { record } = ledger.begin(targetA, 'kurage', true);
  assert.equal(ledger.reconcile(record, targetA, {
    id: 'kurage', is_active: true, online: false, status: 'offline',
  }), false);
  assert.equal(ledger.get(targetA, 'kurage').phase, 'pending');
  assert.equal(ledger.reconcile(record, targetA, {
    id: 'kurage', is_active: true, online: true, status: 'online',
  }), true);
  assert.equal(ledger.get(targetA, 'kurage').phase, 'confirmed');
});

test('readback from another scope cannot settle the original operation', () => {
  const ledger = new ScopedAgentLifecycleLedger({ operationId: () => 'operation-a' });
  const { record } = ledger.begin(targetA, 'kurage', false);
  assert.throws(
    () => ledger.reconcile(record, targetB, {
      id: 'kurage', is_active: false, online: false, status: 'inactive',
    }),
    (error) => error.code === 'agent_lifecycle_scope_mismatch',
  );
  assert.equal(ledger.get(targetA, 'kurage').phase, 'pending');
});

test('settled lifecycle receipts are bounded while unresolved ones are kept', () => {
  let now = 1_000;
  let sequence = 0;
  const ledger = new ScopedAgentLifecycleLedger({
    now: () => now,
    operationId: () => `operation-${++sequence}`,
    terminalLimit: 4,
  });
  // An operation still waiting for its readback is the reconciliation contract.
  const unresolved = ledger.begin(targetA, 'kurage', true);
  ledger.markUnknown(unresolved.record);

  for (let index = 0; index < 20; index += 1) {
    const agentId = `confirmed-${index}`;
    const { record } = ledger.begin(targetA, agentId, true);
    now += 1;
    assert.equal(ledger.reconcile(record, targetA, {
      id: agentId, is_active: true, online: true, status: 'online',
    }), true);
  }
  for (let index = 0; index < 20; index += 1) {
    const { record } = ledger.begin(targetA, `failed-${index}`, false);
    now += 1;
    // A 404 Agent used to leave one permanent record per name forever.
    assert.equal(ledger.markFailed(record, 'agent_not_found'), true);
  }

  const settled = [...ledger.records.values()]
    .filter((record) => ['confirmed', 'failed'].includes(record.phase));
  assert.equal(settled.length, 4, 'settled receipts must stay bounded');
  assert.equal(ledger.get(targetA, 'kurage').phase, 'outcome_unknown',
    'an unresolved operation must survive the bound');
});

test('dropping a settled receipt leaves the reconciliation contract unchanged', () => {
  const ledger = new ScopedAgentLifecycleLedger({
    operationId: () => 'operation-fixed',
    terminalLimit: 0,
  });
  const { record } = ledger.begin(targetA, 'kurage', true);
  assert.equal(ledger.reconcile(record, targetA, {
    id: 'kurage', is_active: true, online: true, status: 'online',
  }), true);
  // The settled receipt is gone; a fresh intent still dispatches exactly as it
  // did when the receipt was still held.
  assert.equal(ledger.get(targetA, 'kurage'), null);
  const again = ledger.begin(targetA, 'kurage', false);
  assert.equal(again.dispatch, true);

  // An unresolved opposite intent still blocks, so pruning cannot lose a
  // conflict the operator has to settle.
  ledger.markUnknown(again.record);
  assert.throws(
    () => ledger.begin(targetA, 'kurage', true),
    (error) => error.code === 'agent_lifecycle_operation_conflict',
  );
  assert.equal(ledger.get(targetA, 'kurage').phase, 'outcome_unknown');
});
