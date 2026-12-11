// The reboot receipt and the Remote catch-up are separate facts: a finished
// reboot whose Remote is still settling must not present the connection as
// restored, or the reader stops observing before the catch-up result exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { observeRebootConnection } from './reboot_connection_observation.js';

const COMPLETED = {
  operation_id: 'a'.repeat(32),
  action: 'reboot',
  mode: 'max',
  status: 'completed',
  terminal: true,
  shared_generation_id: 'gen-1',
  targets: ['zelda'],
};

const HEALTH = {
  ok: true,
  ready: true,
  shared_functions: { generation_id: 'gen-1' },
  function_workers: [{ agent: 'zelda', alive: true, phase: 'ACTIVE', accepting: true }],
};

const HEALTHY = async () => ({ ok: true, json: async () => HEALTH });

test('a finished reboot whose Remote catch-up is pending is not restored yet', async () => {
  const payload = { ...COMPLETED, remote: { status: 'pending', target_commit: 'b'.repeat(40) } };

  const observed = await observeRebootConnection(payload, HEALTHY);

  assert.equal(observed.status, 'completed');
  assert.equal(observed.connection_restored, false);
  assert.equal(observed.remote.status, 'pending');
});

test('the same reboot settles once the Remote reports its own result', async () => {
  const payload = { ...COMPLETED, remote: { status: 'restarted', verified: true } };

  const observed = await observeRebootConnection(payload, HEALTHY);

  assert.equal(observed.connection_restored, true);
});

test('a failed Remote catch-up is carried through instead of hidden', async () => {
  const payload = {
    ...COMPLETED,
    remote: { status: 'failed', reason: 'remote_commit_mismatch', verified: false },
  };

  const observed = await observeRebootConnection(payload, HEALTHY);

  assert.equal(observed.connection_restored, true);
  assert.equal(observed.remote.reason, 'remote_commit_mismatch');
});
