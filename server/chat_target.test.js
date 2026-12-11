import assert from 'node:assert/strict';
import test from 'node:test';

import { captureChatTarget } from './chat_target.js';

function chatTarget({ verified = async () => 'hashi5', probe, request, stages = [] } = {}) {
  const connection = { id: 'hashi5', enabled: true, remote_url: 'http://127.0.0.1:8771' };
  const registry = { active: () => connection, get: () => connection, sharedToken: () => 'shared-token' };
  const gateway = {
    verifiedInstanceId: verified,
    probe: probe || (async () => ({ online: true, authenticated: true, instance: { instance_id: 'hashi5' } })),
    request: request || (async () => new Response('{"ok":true}', { status: 200 })),
  };
  return {
    target: captureChatTarget({ registry, gateway, onStage: stage => stages.push(stage) }),
    stages,
  };
}

const RUNS_PATH = '/api/v1/sessions/abcd1234-0000-4000-8000-000000000000/runs';

test('the run receipt separates the identity read, the status probe and the forward', async () => {
  const { target, stages } = chatTarget();
  await target.request(RUNS_PATH, { method: 'POST', body: '{}' });

  assert.deepEqual(stages.map(stage => stage.stage), ['instance_identity', 'status_probe', 'forward']);
  for (const stage of stages) {
    assert.equal(stage.apiPath, RUNS_PATH);
    assert.equal(stage.method, 'POST');
    assert.ok(Number.isInteger(stage.ms) && stage.ms >= 0, 'each hop reports its own milliseconds');
  }
});

test('a read is not charged for an admission probe it never runs', async () => {
  let probes = 0;
  const { target, stages } = chatTarget({ probe: async () => { probes += 1; return {
    online: true, authenticated: true, instance: { instance_id: 'hashi5' },
  }; } });
  await target.request('/api/v1/capabilities');

  assert.equal(probes, 0);
  assert.deepEqual(stages.map(stage => stage.stage), ['instance_identity', 'forward']);
  assert.equal(stages[1].method, 'GET');
});

test('a rejected admission still reports the hop that rejected it', async () => {
  const { target, stages } = chatTarget({ probe: async () => ({
    online: true, authenticated: true, instance: { instance_id: 'somewhere-else' },
  }) });

  await assert.rejects(target.request(RUNS_PATH, { method: 'POST', body: '{}' }),
    error => error.code === 'hashi_instance_identity_changed');
  assert.deepEqual(stages.map(stage => stage.stage), ['instance_identity', 'status_probe']);
});

test('a broken timing hook never alters delivery', async () => {
  const connection = { id: 'hashi5', enabled: true, remote_url: 'http://127.0.0.1:8771' };
  const registry = { active: () => connection, get: () => connection, sharedToken: () => 'shared-token' };
  const gateway = {
    verifiedInstanceId: async () => 'hashi5',
    probe: async () => ({ online: true, authenticated: true, instance: { instance_id: 'hashi5' } }),
    request: async () => new Response('{"ok":true}', { status: 200 }),
  };
  const target = captureChatTarget({ registry, gateway, onStage: () => { throw new Error('diagnostics down'); } });

  const response = await target.request(RUNS_PATH, { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});
