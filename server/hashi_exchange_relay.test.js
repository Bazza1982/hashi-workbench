import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HashiAutoDiscovery } from './hashi_auto_discovery.js';
import { HashiConnectionRegistry, HashiGatewayClient } from './hashi_connections.js';
import {
  EXCHANGE_DIRECTORY_PATH, EXCHANGE_RELAY_FORWARD_PATH, ExchangeRelayBridge,
} from './hashi_exchange_relay.js';

const token = 'fixture-exchange-shared-token';
const LOCAL = { id: 'hashi-local', display_name: 'LOCAL', remote_url: 'http://127.0.0.1:8765' };
const STUDIO_DIRECT = 'http://192.168.0.50:8765';

function fixture(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-exchange-relay-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const registry = new HashiConnectionRegistry({
    env: { HASHI_REMOTE_SHARED_TOKEN: token, ...env },
    configPath: path.join(root, 'connections.json'),
    stateDir: root,
  });
  return { root, registry };
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (!value || typeof value !== 'object' || JSON.isRawJSON(value)) return JSON.stringify(value);
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

function signedResponse(body, nonce) {
  const digest = createHmac('sha256', token).update(`${nonce}\n${canonical(body)}`).digest('hex');
  return Response.json({ ...body, response_auth: { scheme: 'hashi-shared-response-v1', request_nonce: nonce, digest } });
}

const peer = (id, overrides = {}) => ({
  instance_id: id,
  status: 'connected',
  recovery: 'verified',
  forward: { source: 'LOCAL', target: id, state: 'ok', reason_code: 'connected' },
  reverse: { source: id, target: 'LOCAL', state: 'ok', reason_code: 'connected' },
  ...overrides,
});

const directoryBody = peers => ({ schema_version: 1, available: true, peers });
const relayRoute = { schema_version: 1, route: 'exchange_relay', relay_state: 'ok', quality: 'nominal' };
const refused = () => Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });

/** One fetch that answers the loopback directory, the relay forward, and (optionally) a LAN address. */
function transport({ directory, lan = () => Promise.reject(refused()), forward }) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body });
    const parsed = new URL(String(url));
    if (parsed.pathname === EXCHANGE_DIRECTORY_PATH) {
      assert.equal(init.method, 'GET');
      return signedResponse(directory, init.headers['X-Hashi-Nonce']);
    }
    if (parsed.pathname === EXCHANGE_RELAY_FORWARD_PATH) {
      assert.equal(init.method, 'POST');
      return forward(init);
    }
    return lan(url, init);
  };
  return { calls, fetchImpl };
}

test('online Exchange instances join the registry with no connections.json and no mDNS', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  const body = directoryBody([
    // A peer with no direct LAN address: it can only be reached over the relay.
    peer('studio', { status: 'unverified', forward: null, reverse: null, route: relayRoute }),
    // A peer that published a LAN endpoint: the direct address stays first.
    peer('hashi5', {
      forward: { source: 'LOCAL', target: 'HASHI5', state: 'ok', reason_code: 'connected', address: '192.168.0.50', port: 8765 },
      route: { schema_version: 1, route: 'local_direct', quality: 'nominal' },
    }),
  ]);
  const { fetchImpl } = transport({ directory: body, forward: () => assert.fail('no relay expected') });
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const discovery = new HashiAutoDiscovery({
    registry,
    env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
    fetchImpl,
    exchangeDirectory: () => bridge.directory({ fresh: true }),
    advertisementSource: () => [],
  });
  await discovery.refresh({ trigger: 'test' });
  const byId = new Map(registry.list().map((connection) => [connection.id, connection]));

  // Both Exchange instances are visible; neither came from a LAN probe.
  const studio = byId.get('studio');
  assert.ok(studio, 'Exchange-only instance must appear in the registry');
  assert.equal(studio.remote_url, LOCAL.remote_url);
  assert.equal(studio.transport, 'exchange');
  assert.equal(studio.enabled, true);
  assert.equal(studio.display_name, 'STUDIO');
  const direct = byId.get('hashi5');
  assert.ok(direct, 'Exchange instance with a published LAN address must appear');
  assert.equal(direct.remote_url, STUDIO_DIRECT);
  assert.equal(direct.transport, undefined);
});

test('a user-disabled instance is not re-added by the Exchange directory, and verified LAN probes win', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT, enabled: false });
  registry.create({ id: 'hashi5', display_name: 'HASHI5', remote_url: 'http://192.168.0.77:8765' });
  const body = directoryBody([
    peer('studio', { forward: { source: 'LOCAL', target: 'STUDIO', state: 'ok', reason_code: 'connected', address: '192.168.0.50', port: 8765 } }),
    peer('hashi5', { forward: { source: 'LOCAL', target: 'HASHI5', state: 'ok', reason_code: 'connected', address: '192.168.0.99', port: 8765 } }),
  ]);
  // The LAN probe for hashi5 succeeds and must keep ownership of that route.
  const lan = async (url) => {
    if (String(url).startsWith('http://192.168.0.77:8765')) {
      return Response.json({ ok: true, gateway: 'workbench_v1', instance: { instance_id: 'hashi5' } });
    }
    return Promise.reject(refused());
  };
  const { fetchImpl } = transport({ directory: body, lan, forward: () => assert.fail('no relay expected') });
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const discovery = new HashiAutoDiscovery({
    registry,
    env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
    fetchImpl,
    exchangeDirectory: () => bridge.directory({ fresh: true }),
    advertisementSource: () => [],
  });
  await discovery.refresh({ trigger: 'test' });
  const byId = new Map(registry.list().map((connection) => [connection.id, connection]));

  assert.equal(byId.get('studio').enabled, false, 'an ignored instance stays ignored');
  assert.equal(byId.get('studio').remote_url, STUDIO_DIRECT);
  assert.equal(byId.get('hashi5').remote_url, 'http://192.168.0.77:8765', 'the LAN-verified route is not overwritten');
});

test('a LAN failure falls back to the Exchange relay and returns to direct once LAN answers', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
  let lanUp = false;
  const relayed = [];
  const { calls, fetchImpl } = transport({
    directory: directoryBody([peer('studio', { route: relayRoute })]),
    lan: async () => {
      if (!lanUp) throw refused();
      return Response.json({ ok: true, transport: 'direct' });
    },
    forward: (init) => {
      const envelope = JSON.parse(String(init.body));
      relayed.push(envelope);
      return signedResponse({
        v: 1, status: 200, headers: { 'content-type': 'application/json' },
        body_b64: Buffer.from(JSON.stringify({ ok: true, via: 'relay' })).toString('base64'),
      }, init.headers['X-Hashi-Nonce']);
    },
  });
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });

  const fallback = await gateway.request('/api/v1/status', {}, 'studio');
  assert.equal(fallback.headers.get('x-hashi-workbench-transport'), 'exchange_relay');
  assert.deepEqual(await fallback.json(), { ok: true, via: 'relay' });
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].target_instance, 'studio');
  assert.equal(relayed[0].path, '/workbench/v1/proxy/api/v1/status');
  assert.equal(relayed[0].method, 'GET');

  // LAN comes back: the very next call goes direct again, with no relay call.
  lanUp = true;
  const direct = await gateway.request('/api/v1/status', {}, 'studio');
  assert.equal(direct.headers.get('x-hashi-workbench-transport'), null);
  assert.deepEqual(await direct.json(), { ok: true, transport: 'direct' });
  assert.equal(relayed.length, 1);
  assert.equal(calls.filter((call) => call.url.includes(EXCHANGE_RELAY_FORWARD_PATH)).length, 1);
});

test('a POST that timed out is never replayed over the relay; a refused connect is', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
  let mode = 'timeout';
  const relayed = [];
  const { fetchImpl } = transport({
    directory: directoryBody([peer('studio', { route: relayRoute })]),
    lan: async () => {
      if (mode === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      throw refused();
    },
    forward: (init) => {
      relayed.push(JSON.parse(String(init.body)));
      return signedResponse({
        v: 1, status: 200, headers: {}, body_b64: Buffer.from('{"ok":true}').toString('base64'),
      }, init.headers['X-Hashi-Nonce']);
    },
  });
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });

  await assert.rejects(
    () => gateway.request('/api/v1/sessions/s1/runs', { method: 'POST', body: '{}' }, 'studio'),
    (error) => error.code === 'hashi_gateway_timeout',
  );
  assert.equal(relayed.length, 0, 'a timed-out POST may already be running on the peer');

  // A GET is safe to repeat after a timeout.
  const read = await gateway.request('/api/v1/status', {}, 'studio');
  assert.equal(read.headers.get('x-hashi-workbench-transport'), 'exchange_relay');

  // A refused connect delivered nothing, so even a POST may go over the relay.
  mode = 'refused';
  const written = await gateway.request('/api/v1/sessions/s1/runs', { method: 'POST', body: '{}' }, 'studio');
  assert.equal(written.headers.get('x-hashi-workbench-transport'), 'exchange_relay');
});

test('relay auth failures are refused with named codes and never reach the peer', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });

  // No shared token at all: nothing is sent anywhere.
  let sends = 0;
  const silent = new ExchangeRelayBridge({
    registry, fetchImpl: async () => { sends++; throw refused(); }, directoryTtlMs: 0,
  });
  const noToken = registry.sharedToken;
  registry.sharedToken = () => '';
  await assert.rejects(
    () => silent.forward({ targetInstanceId: 'studio', path: '/workbench/v1/status' }),
    (error) => error.code === 'hashi_exchange_relay_unavailable' && error.status === 503,
  );
  registry.sharedToken = noToken;
  assert.equal(sends, 0);

  for (const [status, code] of [[401, 'hashi_exchange_relay_unauthorized'], [403, 'hashi_exchange_relay_forbidden']]) {
    const bridge = new ExchangeRelayBridge({
      registry,
      fetchImpl: async (url, init) => {
        if (String(url).includes(EXCHANGE_DIRECTORY_PATH)) return signedResponse(directoryBody([peer('studio', { route: relayRoute })]), init.headers['X-Hashi-Nonce']);
        return new Response(JSON.stringify({ detail: 'denied' }), { status });
      },
      directoryTtlMs: 0,
    });
    await assert.rejects(
      () => bridge.forward({ targetInstanceId: 'studio', path: '/workbench/v1/status' }),
      (error) => error.code === code && error.status === 403,
    );
  }
});

test('a peer that is not relay-capable keeps the original direct error', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
  const { calls, fetchImpl } = transport({
    directory: directoryBody([peer('studio', { route: { schema_version: 1, route: 'none', quality: 'nominal' } })]),
    forward: () => assert.fail('must not attempt a relay the directory does not offer'),
  });
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
  await assert.rejects(
    () => gateway.request('/api/v1/status', {}, 'studio'),
    (error) => error.code === 'hashi_gateway_unreachable' && error.status === 503,
  );
  assert.equal(calls.filter((call) => call.url.includes(EXCHANGE_RELAY_FORWARD_PATH)).length, 0);
});

test('an Exchange-only connection never touches the local /workbench/v1/proxy route', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: LOCAL.remote_url, transport: 'exchange' });
  const { calls, fetchImpl } = transport({
    directory: directoryBody([peer('studio', { status: 'unverified', forward: null, reverse: null, route: relayRoute })]),
    lan: async (url) => assert.fail(`direct request leaked to ${url}`),
    forward: (init) => signedResponse({
      v: 1, status: 200, headers: {}, body_b64: Buffer.from('{"ok":true}').toString('base64'),
    }, init.headers['X-Hashi-Nonce']),
  });
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
  const response = await gateway.request('/api/v1/status', {}, 'studio');
  assert.equal(response.headers.get('x-hashi-workbench-transport'), 'exchange_relay');
  assert.ok(calls.every((call) => !call.url.includes('/workbench/v1/proxy')));
});

test('the transport marker survives a registry reload', (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: LOCAL.remote_url, transport: 'exchange' });
  registry.create({ id: 'hashi5', display_name: 'HASHI5', remote_url: STUDIO_DIRECT });
  const reloaded = new HashiConnectionRegistry({
    env: { HASHI_REMOTE_SHARED_TOKEN: token },
    configPath: registry.configPath,
    stateDir: registry.stateDir,
  });
  const byId = new Map(reloaded.list().map((connection) => [connection.id, connection]));
  assert.equal(byId.get('studio').transport, 'exchange');
  assert.equal(byId.get('hashi5').transport, undefined);
});
