import assert from 'node:assert/strict';
import test from 'node:test';

import { fingerprintText } from '../shared/chat_draft_contract.js';
import { captureSimpleGatewayTarget, createFrozenSimpleRequest } from './simple_gateway.js';

function fixture() {
  const state = {
    active: 'a',
    token: 'token-a',
    epoch: 7,
    instances: { a: 'instance-a', b: 'instance-b' },
    connections: {
      a: { id: 'a', remote_url: 'https://same.example', enabled: true },
      b: { id: 'b', remote_url: 'https://b.example', enabled: true },
    },
  };
  const calls = [];
  const registry = {
    active: () => state.connections[state.active] || null,
    get: (id) => {
      if (!state.connections[id]) throw new Error('missing');
      return state.connections[id];
    },
    sharedToken: () => state.token,
  };
  const gateway = {
    async verifiedInstanceId(id) { return state.instances[id]; },
    async request(path, options, connectionId) {
      calls.push({ path, options, connectionId });
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
  const headers = {
    'x-workbench-connection-id': 'a',
    'x-workbench-connection-url': 'https://same.example',
    'x-workbench-authorization-namespace': fingerprintText('token-a'),
    'x-workbench-instance-id': 'instance-a',
    'x-workbench-connection-epoch': '7',
  };
  const req = { get: (name) => headers[String(name).toLowerCase()] || '' };
  const dependencies = {
    registry,
    gateway,
    getConnectionEpoch: () => state.epoch,
  };
  return { state, calls, registry, gateway, headers, req, dependencies };
}

test('simple gateway captures the complete verified Desktop target', async () => {
  const value = fixture();
  const target = await captureSimpleGatewayTarget(value.req, value.dependencies);
  assert.deepEqual(target, {
    connection_id: 'a',
    remote_url: 'https://same.example',
    authorization_namespace: fingerprintText('token-a'),
    authenticated_instance_id: 'instance-a',
    connection_epoch: 7,
  });
});

test('frozen simple request keeps target A when the active UI changes to B', async () => {
  const value = fixture();
  const target = await captureSimpleGatewayTarget(value.req, value.dependencies);
  const request = createFrozenSimpleRequest(target, value.dependencies);
  value.state.active = 'b';
  value.state.epoch = 8;
  await request('/api/v1/sessions?agent_id=a');
  assert.equal(value.calls.length, 1);
  assert.equal(value.calls[0].connectionId, 'a');
});

test('same-URL instance replacement rejects stale Desktop scope before proxying', async () => {
  const value = fixture();
  value.gateway.verifiedInstanceId = async () => {
    value.state.instances.a = 'instance-restarted';
    value.state.epoch = 8;
    return 'instance-restarted';
  };
  await assert.rejects(
    captureSimpleGatewayTarget(value.req, value.dependencies),
    (error) => error.code === 'hashi_connection_changed' && error.status === 409,
  );
  assert.equal(value.calls.length, 0);
});

test('frozen simple request fails closed if its endpoint, token or instance changes', async () => {
  for (const mutate of [
    value => { value.state.connections.a = { ...value.state.connections.a, remote_url: 'https://replacement.example' }; },
    value => { value.state.token = 'replacement-token'; },
    value => { value.state.instances.a = 'instance-restarted'; },
  ]) {
    const value = fixture();
    const target = await captureSimpleGatewayTarget(value.req, value.dependencies);
    const request = createFrozenSimpleRequest(target, value.dependencies);
    mutate(value);
    await assert.rejects(request('/api/health'), error => error.code === 'hashi_connection_changed');
    assert.equal(value.calls.length, 0);
  }
});

test('incomplete or stale Desktop headers never fall back to the active connection', async () => {
  for (const field of [
    'x-workbench-authorization-namespace',
    'x-workbench-instance-id',
    'x-workbench-connection-epoch',
  ]) {
    const value = fixture();
    delete value.headers[field];
    await assert.rejects(
      captureSimpleGatewayTarget(value.req, value.dependencies),
      error => error.code === 'hashi_connection_changed',
    );
    assert.equal(value.calls.length, 0);
  }
  const stale = fixture();
  stale.headers['x-workbench-connection-epoch'] = '6';
  await assert.rejects(
    captureSimpleGatewayTarget(stale.req, stale.dependencies),
    error => error.code === 'hashi_connection_changed',
  );
});
