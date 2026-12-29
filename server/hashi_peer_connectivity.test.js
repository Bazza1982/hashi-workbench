import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { readPeerConnectivity } from './hashi_peer_connectivity.js';

const token = 'fixture-shared-token';
const authority = { id: 'local', enabled: true, remote_url: 'http://127.0.0.1:9001' };
const selected = { id: 'studio', enabled: true, remote_url: 'https://studio.example.invalid' };
const ignored = { id: 'ignored', enabled: false, remote_url: 'http://127.0.0.1:9002' };
const registry = ({ list = () => [ignored, selected, authority], sharedToken = () => token } = {}) => ({
  list, sharedToken, active: () => selected,
});
const forward = { source: 'LOCAL', target: 'STUDIO', state: 'ok', reason_code: 'connected' };
const reverse = { source: 'STUDIO', target: 'LOCAL', state: 'failed', reason_code: 'firewall_explicitly_blocked',
  fault_instance: 'LOCAL', address: '192.168.0.1', next_step: 'backend detail' };
const peer = { instance_id: 'STUDIO', status: 'one_way', recovery: 'rechecking', forward, reverse };
const payload = peers => ({ schema_version: 1, available: true, peers });

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!value || typeof value !== 'object' || JSON.isRawJSON(value)) return JSON.stringify(value);
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

function signedResponse(body, requestNonce) {
  const digest = createHmac('sha256', token).update(requestNonce + '\n' + canonical(body)).digest('hex');
  return Response.json({ ...body, response_auth: {
    scheme: 'hashi-shared-response-v1', request_nonce: requestNonce, digest,
  } });
}

async function read(body, settings) {
  return readPeerConnectivity({ registry: registry(settings), fetchImpl: async (url, request) => {
    assert.equal(url, authority.remote_url + '/exchange/connectivity/status');
    assert.equal(request.method, 'GET');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers['X-Hashi-From-Instance'], 'LOCAL');
    assert.match(request.headers['X-Hashi-Digest'], /^[0-9a-f]{64}$/u);
    return signedResponse(body, request.headers['X-Hashi-Nonce']);
  } });
}

test('uses the signed local status read and projects only known, monitored peers', async () => {
  assert.deepEqual(await read(payload([peer, { ...peer, instance_id: 'IGNORED' }, { ...peer, instance_id: 'CLOSED' }])), {
    schema_version: 1, available: true,
    peers: [{ instance_id: 'studio', status: 'one_way', transport: null, recovery: 'rechecking',
      fault: { source: 'studio', target: 'local', state: 'failed', reason_code: 'firewall_explicitly_blocked',
        fault_instance: 'local' } }],
  });
});

test('reports a verified direct route or an explicitly healthy relay only', async () => {
  const bothWays = { ...peer, status: 'connected', recovery: 'verified', reverse: { ...reverse, state: 'ok' } };
  assert.equal((await read(payload([bothWays]))).peers[0].transport, 'direct');
  const directRoute = { schema_version: 1, route: 'local_direct', quality: 'nominal' };
  assert.equal((await read(payload([{ ...bothWays, route: directRoute }]))).peers[0].transport, 'direct');
  const route = { schema_version: 1, route: 'exchange_relay', relay_state: 'ok', quality: 'nominal',
    switch_back_pending: true, last_switch_at: JSON.rawJSON('1.0') };
  const relayed = (await read(payload([{ ...peer, route }]))).peers[0];
  assert.equal(relayed.transport, 'relay');
  assert.equal(relayed.switch_back_pending, true);
  const offlineRoute = { schema_version: 1, route: 'none', quality: 'nominal' };
  const offline = (await read(payload([{ ...bothWays, route: offlineRoute }]))).peers[0];
  assert.equal(offline.status, 'disconnected');
  assert.equal(offline.transport, null);
  assert.equal(offline.recovery, 'unverified');
  const degraded = (await read(payload([{ ...bothWays, route: { ...route, quality: 'degraded' } }]))).peers[0];
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.transport, null);
  assert.equal(degraded.recovery, 'unverified');
  assert.equal(degraded.switch_back_pending, undefined);
  const wrongVersion = (await read(payload([{ ...bothWays, route: { ...offlineRoute, schema_version: 2 } }]))).peers[0];
  assert.equal(wrongVersion.status, 'unverified');
  assert.equal(wrongVersion.transport, null);
  assert.equal((await read(payload([{ ...peer, route: { ...route, relay_state: 'unknown' }, reported_health: 'connected' }])))
    .peers[0].transport, null);
});

test('does not attribute a fault to an unrelated device or accept an unmatched direction', async () => {
  const undiagnosed = (await read(payload([{ ...peer, reverse: { ...reverse, fault_instance: 'unrelated' } }]))).peers[0];
  assert.equal(undiagnosed.fault.fault_instance, null);
  const unrelated = (await read(payload([{ ...peer, reverse: { ...reverse, source: 'elsewhere' } }]))).peers[0];
  assert.equal(unrelated.status, 'unverified');
  assert.equal(unrelated.fault, null);
  const stale = (await read(payload([{ ...peer, status: 'unverified', recovery: 'verified', forward: null, reverse: null }]))).peers[0];
  assert.equal(stale.recovery, 'unverified');
});

test('does not read a remote URL or expose unsupported, unavailable or unsigned status', async () => {
  let requests = 0;
  const unavailable = await readPeerConnectivity({ registry: registry({ list: () => [selected] }),
    fetchImpl: async () => { requests++; return Response.json(payload([peer])); } });
  assert.equal(requests, 0);
  assert.equal(unavailable.available, false);
  assert.equal((await readPeerConnectivity({ registry: registry(), fetchImpl: async () => Response.json(payload([peer])) })).available, false);
  assert.equal((await readPeerConnectivity({ registry: registry(), fetchImpl: async () => signedResponse(payload([peer]), 'old-nonce') })).available, false);
  assert.equal((await read({ ...payload([peer]), available: false })).available, false);
  assert.equal((await read({ ...payload([peer]), schema_version: 2 })).available, false);
});

test('drops the observation if its local connection changes in flight', async () => {
  let lists = 0;
  const result = await read(payload([peer]), { list: () => ++lists === 1 ? [selected, authority] : [selected] });
  assert.equal(result.available, false);
});

test('a selected relay-only instance never becomes the local signing identity', async () => {
  // The relay-only instance borrows the local loopback URL as its egress, but
  // the connectivity read must still be signed as the real local instance.
  const relayOnly = {
    id: 'studio', enabled: true, remote_url: authority.remote_url, transport: 'exchange',
  };
  const result = await readPeerConnectivity({
    registry: { list: () => [relayOnly, authority], sharedToken: () => token, active: () => relayOnly },
    fetchImpl: async (url, request) => {
      assert.equal(url, authority.remote_url + '/exchange/connectivity/status');
      assert.equal(request.headers['X-Hashi-From-Instance'], 'LOCAL');
      return signedResponse(payload([]), request.headers['X-Hashi-Nonce']);
    },
  });
  assert.equal(result.available, true);
});
