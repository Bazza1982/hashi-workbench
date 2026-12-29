import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HashiAutoDiscovery } from './hashi_auto_discovery.js';
import {
  HashiConnectionRegistry, HashiGatewayClient, connectionSelectionError,
} from './hashi_connections.js';
import {
  backendConnectionSavedOffline, backendConnectionStatusText,
} from '../src/features/workbench-shell/hashiConnectionPresentation.js';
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
// The exact route object HASHI Remote publishes per peer
// (remote/exchange_connectivity.py status() -> peers[].route).
const hashiRoute = (route, relay_state = 'ok', quality = 'nominal') => ({
  schema_version: 1,
  route,
  relay_state,
  quality,
  switch_back_pending: false,
  samples_remaining: 0,
  reason: route === 'local_direct' ? 'lan_direct_ok'
    : route === 'exchange_relay' ? 'lan_unavailable_relay_fallback' : 'no_path_available',
});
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
    (error) => error.code === 'hashi_shared_token_missing' && error.status === 401,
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
      (error) => error.code === code && error.status === status,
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

test('local identity stays the real local instance after a relay-only instance is selected', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  const seenFrom = [];
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const from = init.headers?.['X-Hashi-From-Instance'];
    if (parsed.pathname === EXCHANGE_DIRECTORY_PATH) {
      seenFrom.push(`directory:${from}`);
      if (from !== 'HASHI-LOCAL') return new Response('forbidden', { status: 403 });
      return signedResponse(directoryBody([
        peer('studio', { status: 'unverified', forward: null, reverse: null, route: hashiRoute('exchange_relay') }),
        peer('hashi5', {
          forward: { source: 'LOCAL', target: 'HASHI5', state: 'ok', reason_code: 'connected', address: '192.168.0.50', port: 8765 },
          route: hashiRoute('local_direct'),
        }),
      ]), init.headers['X-Hashi-Nonce']);
    }
    if (parsed.pathname === EXCHANGE_RELAY_FORWARD_PATH) {
      seenFrom.push(`forward:${from}`);
      if (from !== 'HASHI-LOCAL') return new Response('forbidden', { status: 403 });
      return signedResponse({
        v: 1, status: 200, headers: { 'content-type': 'application/json' },
        body_b64: Buffer.from('{"ok":true}').toString('base64'),
      }, init.headers['X-Hashi-Nonce']);
    }
    return Promise.reject(refused());
  };
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
  const discovery = new HashiAutoDiscovery({
    registry,
    env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
    fetchImpl,
    exchangeDirectory: () => bridge.directory({ fresh: true }),
    advertisementSource: () => [],
  });
  await discovery.refresh({ trigger: 'test' });
  registry.select('studio');
  // Refreshing discovery and forwarding while a relay-only instance is active
  // must still sign as the real local instance, never as STUDIO.
  await discovery.refresh({ trigger: 'test' });
  registry.select('studio');
  // The borrowed local loopback URL is never probed as STUDIO's own endpoint:
  // its only status is the one derived from the verified Exchange directory,
  // and it carries no LAN probe evidence.
  const studioStatus = discovery.discoveryStatus('studio', LOCAL.remote_url);
  assert.equal(studioStatus?.reason_code, 'exchange_relay_available');
  assert.equal(studioStatus?.lan_readiness, null);
  const directory = await bridge.directory({ fresh: true });
  assert.equal(directory.available, true);
  assert.ok(directory.instances.some((item) => item.instance_id === 'studio'));
  const response = await gateway.request('/api/v1/status', {}, 'studio');
  assert.equal(response.headers.get('x-hashi-workbench-transport'), 'exchange_relay');
  assert.ok(seenFrom.includes('directory:HASHI-LOCAL'));
  assert.ok(seenFrom.includes('forward:HASHI-LOCAL'));
  assert.ok(seenFrom.every((entry) => entry.endsWith(':HASHI-LOCAL')));
});

test('a reverse evidence address is never used as the peer direct address', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  const { fetchImpl } = transport({
    directory: directoryBody([peer('peerside', {
      status: 'one_way',
      forward: { source: 'LOCAL', target: 'PEERSIDE', state: 'failed', reason_code: 'tcp_connection_refused' },
      reverse: { source: 'PEERSIDE', target: 'LOCAL', state: 'ok', reason_code: 'connected', address: '192.168.0.50', port: 8765 },
      route: hashiRoute('exchange_relay'),
    })]),
    forward: () => assert.fail('no relay expected during discovery'),
  });
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const discovery = new HashiAutoDiscovery({
    registry,
    env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
    fetchImpl,
    exchangeDirectory: () => bridge.directory({ fresh: true }),
    advertisementSource: () => [],
  });
  await discovery.refresh({ trigger: 'test' });
  const found = registry.list().find((connection) => connection.id === 'peerside');
  assert.ok(found);
  assert.equal(found.remote_url, LOCAL.remote_url);
  assert.equal(found.transport, 'exchange');
});

test('the HASHI route contract enables fallback and the transport path recovers to direct', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  let lanUp = false;
  const changes = [];
  const { fetchImpl } = transport({
    // HASHI reports the preferred route as local_direct while the relay channel
    // is still ready. A direct failure may therefore fall back to the relay.
    directory: directoryBody([peer('hashi5', {
      forward: { source: 'LOCAL', target: 'HASHI5', state: 'ok', reason_code: 'connected', address: '192.168.0.50', port: 8765 },
      route: hashiRoute('local_direct'),
    })]),
    lan: async () => {
      if (!lanUp) throw refused();
      return Response.json({ ok: true, transport: 'direct' });
    },
    forward: (init) => signedResponse({
      v: 1, status: 200, headers: { 'content-type': 'application/json' },
      body_b64: Buffer.from('{"ok":true,"via":"relay"}').toString('base64'),
    }, init.headers['X-Hashi-Nonce']),
  });
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const discovery = new HashiAutoDiscovery({
    registry,
    env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
    fetchImpl,
    exchangeDirectory: () => bridge.directory({ fresh: true }),
    advertisementSource: () => [],
  });
  await discovery.refresh({ trigger: 'test' });
  const discovered = registry.get('hashi5');
  assert.equal(discovered.remote_url, 'http://192.168.0.50:8765');
  assert.equal(discovered.transport, undefined);

  const gateway = new HashiGatewayClient({
    registry,
    fetchImpl,
    exchangeRelay: bridge,
    onTransportPathChange: (event) => changes.push(event),
  });
  const relayed = await gateway.request('/api/v1/status', {}, 'hashi5');
  assert.equal(relayed.headers.get('x-hashi-workbench-transport'), 'exchange_relay');
  assert.equal(
    registry.publicState().connections.find((connection) => connection.id === 'hashi5').transport_path,
    'exchange_relay',
  );

  lanUp = true;
  const direct = await gateway.request('/api/v1/status', {}, 'hashi5');
  assert.equal(direct.headers.get('x-hashi-workbench-transport'), null);
  assert.equal(
    registry.publicState().connections.find((connection) => connection.id === 'hashi5').transport_path,
    'direct',
  );
  assert.deepEqual(changes.map((event) => event.transportPath), ['exchange_relay', 'direct']);
});

test('a pre-cancelled POST and a cancelled directory lookup send no relay request', async (t) => {
  // 1) Pre-cancelled relay-only POST: nothing is sent at all.
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: LOCAL.remote_url, transport: 'exchange' });
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    throw new Error('no request may be sent');
  };
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => gateway.request(
      '/api/v1/sessions/s1/runs',
      { method: 'POST', body: '{}', signal: controller.signal },
      'studio',
    ),
    (error) => error?.name === 'AbortError',
  );
  assert.equal(calls.length, 0);

  // 2) Cancel while the directory lookup is in flight: no forward is sent.
  const { registry: secondRegistry } = fixture(t);
  secondRegistry.create(LOCAL);
  secondRegistry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
  let announceDirectory;
  const directoryStarted = new Promise((resolve) => { announceDirectory = resolve; });
  let forwardCalls = 0;
  const fetchPending = async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === EXCHANGE_RELAY_FORWARD_PATH) {
      forwardCalls += 1;
      return signedResponse({
        v: 1, status: 200, headers: {}, body_b64: '',
      }, init.headers['X-Hashi-Nonce']);
    }
    if (parsed.pathname === EXCHANGE_DIRECTORY_PATH) {
      announceDirectory();
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(
          init.signal.reason || Object.assign(new Error('aborted'), { name: 'AbortError' }),
        ), { once: true });
      });
    }
    throw refused();
  };
  const pendingBridge = new ExchangeRelayBridge({
    registry: secondRegistry, fetchImpl: fetchPending, directoryTtlMs: 0,
  });
  const pendingGateway = new HashiGatewayClient({
    registry: secondRegistry, fetchImpl: fetchPending, exchangeRelay: pendingBridge,
  });
  const cancel = new AbortController();
  const pending = pendingGateway.request('/api/v1/status', { signal: cancel.signal }, 'studio');
  await directoryStarted;
  cancel.abort();
  await assert.rejects(() => pending, (error) => error?.name === 'AbortError');
  assert.equal(forwardCalls, 0);
});

test('a connect timeout is still a timeout: POST is not replayed, GET may relay', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
  const connectTimeout = () => Object.assign(new Error('connect timeout'), {
    cause: Object.assign(new Error('underlying'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
  });
  const relayed = [];
  const { fetchImpl } = transport({
    directory: directoryBody([peer('studio', { route: hashiRoute('exchange_relay') })]),
    lan: async () => { throw connectTimeout(); },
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
    (error) => error.code === 'hashi_gateway_timeout' && error.status === 504,
  );
  assert.equal(relayed.length, 0);

  const read = await gateway.request('/api/v1/status', {}, 'studio');
  assert.equal(read.headers.get('x-hashi-workbench-transport'), 'exchange_relay');
  assert.equal(relayed.length, 1);
});

test('auth failures stay 401/403 and unsupported relays keep the original direct error', async (t) => {
  // Directory auth failures surface as 401/403, never as an unavailable 503.
  for (const [status, code] of [[401, 'hashi_exchange_relay_unauthorized'], [403, 'hashi_exchange_relay_forbidden']]) {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: LOCAL.remote_url, transport: 'exchange' });
    const fetchImpl = async (url) => {
      if (new URL(String(url)).pathname === EXCHANGE_DIRECTORY_PATH) return new Response('denied', { status });
      return assert.fail(`no request may be sent after directory ${status}`);
    };
    const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
    const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
    await assert.rejects(
      () => gateway.request('/api/v1/status', {}, 'studio'),
      (error) => error.code === code && error.status === status,
    );
  }

  // Missing shared token on the gateway path is 401, not 503.
  {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.sharedToken = () => '';
    const gateway = new HashiGatewayClient({
      registry, fetchImpl: async () => assert.fail('no fetch'), exchangeRelay: null,
    });
    await assert.rejects(
      () => gateway.request('/api/v1/status', {}, 'hashi-local'),
      (error) => error.code === 'hashi_shared_token_missing' && error.status === 401,
    );
  }

  // Fallback relay forward auth failures are not hidden behind the direct error.
  for (const [status, code] of [[401, 'hashi_exchange_relay_unauthorized'], [403, 'hashi_exchange_relay_forbidden']]) {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
    const { fetchImpl } = transport({
      directory: directoryBody([peer('studio', { route: hashiRoute('exchange_relay') })]),
      forward: () => new Response('denied', { status }),
    });
    const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
    const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
    await assert.rejects(
      () => gateway.request('/api/v1/status', {}, 'studio'),
      (error) => error.code === code && error.status === status,
    );
  }

  // Relay unsupported (404/405/501) in fallback keeps the original direct error.
  for (const status of [404, 405, 501]) {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
    const { fetchImpl } = transport({
      directory: directoryBody([peer('studio', { route: hashiRoute('exchange_relay') })]),
      forward: () => new Response('unsupported', { status }),
    });
    const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
    const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
    await assert.rejects(
      () => gateway.request('/api/v1/status', {}, 'studio'),
      (error) => error.code === 'hashi_gateway_unreachable' && error.status === 503,
    );
  }

  // A relay-only instance whose local Remote offers no relay egress says so.
  {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: LOCAL.remote_url, transport: 'exchange' });
    const { fetchImpl } = transport({
      directory: directoryBody([peer('studio', {
        status: 'unverified', forward: null, reverse: null, route: hashiRoute('exchange_relay'),
      })]),
      forward: () => new Response('unsupported', { status: 404 }),
    });
    const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
    const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
    await assert.rejects(
      () => gateway.request('/api/v1/status', {}, 'studio'),
      (error) => error.code === 'hashi_exchange_relay_unsupported' && error.status === 501,
    );
  }
});

test('signed null-body statuses (204/205/304) return without throwing', async (t) => {
  for (const status of [204, 205, 304]) {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: LOCAL.remote_url, transport: 'exchange' });
    const { fetchImpl } = transport({
      directory: directoryBody([peer('studio', {
        status: 'unverified', forward: null, reverse: null, route: hashiRoute('exchange_relay'),
      })]),
      forward: (init) => signedResponse({
        v: 1, status, headers: { 'content-type': 'text/plain' }, body_b64: '',
      }, init.headers['X-Hashi-Nonce']),
    });
    const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
    const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
    const response = await gateway.request('/api/v1/status', {}, 'studio');
    assert.equal(response.status, status);
    assert.equal(await response.text(), '');
  }
});

test('a forward observation that was not verified never becomes the peer direct address', async (t) => {
  // HASHI keeps the probed address on a failed observation for diagnostics.
  // Adopting it as a direct route would send traffic to an address that never
  // proved it is this instance.
  for (const reason_code of ['identity_mismatch', 'tcp_connection_refused', 'firewall_explicitly_blocked']) {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    const { fetchImpl } = transport({
      directory: directoryBody([peer('studio', {
        status: 'unverified',
        forward: {
          source: 'LOCAL', target: 'STUDIO', state: 'failed', reason_code,
          address: '192.168.0.50', port: 8765,
        },
        reverse: null,
        route: hashiRoute('exchange_relay'),
      })]),
      forward: () => assert.fail('no relay expected during discovery'),
    });
    const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
    const discovery = new HashiAutoDiscovery({
      registry,
      env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
      fetchImpl,
      exchangeDirectory: () => bridge.directory({ fresh: true }),
      advertisementSource: () => [],
    });
    await discovery.refresh({ trigger: 'test' });
    const found = registry.list().find((connection) => connection.id === 'studio');
    assert.ok(found, `studio must still be listed (${reason_code})`);
    assert.equal(found.remote_url, LOCAL.remote_url, `${reason_code} address must not be promoted`);
    assert.equal(found.transport, 'exchange');
  }

  // A verified forward observation that names another instance is not ours either.
  {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    const { fetchImpl } = transport({
      directory: directoryBody([peer('studio', {
        forward: {
          source: 'LOCAL', target: 'OTHER', state: 'ok', reason_code: 'connected',
          address: '192.168.0.50', port: 8765,
        },
        route: hashiRoute('exchange_relay'),
      })]),
      forward: () => assert.fail('no relay expected during discovery'),
    });
    const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
    const discovery = new HashiAutoDiscovery({
      registry,
      env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
      fetchImpl,
      exchangeDirectory: () => bridge.directory({ fresh: true }),
      advertisementSource: () => [],
    });
    await discovery.refresh({ trigger: 'test' });
    const found = registry.list().find((connection) => connection.id === 'studio');
    assert.equal(found.remote_url, LOCAL.remote_url);
    assert.equal(found.transport, 'exchange');
  }
});

test('a connection answering as another instance is refused at selection', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
  const fetchImpl = async () => Response.json({
    ok: true, instance: { instance_id: 'OTHER' },
  });
  const gateway = new HashiGatewayClient({ registry, fetchImpl });
  const probe = await gateway.probe('studio');
  // The endpoint is online and authenticated — but it is not the instance that
  // was selected, so the selection must not adopt it.
  assert.equal(probe.online, true);
  assert.equal(probe.authenticated, true);
  const refused = connectionSelectionError(probe, registry.get('studio'));
  assert.ok(refused, 'a foreign identity must be refused');
  assert.equal(refused.code, 'hashi_connection_identity_mismatch');
  assert.equal(refused.status, 409);

  // The same probe against the instance the connection names is selectable.
  const ownFetch = async () => Response.json({
    ok: true, instance: { instance_id: 'STUDIO' },
  });
  const ownProbe = await new HashiGatewayClient({ registry, fetchImpl: ownFetch }).probe('studio');
  assert.equal(connectionSelectionError(ownProbe, registry.get('studio')), null);
});

test('a LAN probe failure keeps a live relay path instead of reporting the instance offline', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  let lanUp = false;
  let relayHealthy = true;
  const routeFor = () => (relayHealthy ? hashiRoute('local_direct') : hashiRoute('none', 'unavailable', 'unusable'));
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === EXCHANGE_DIRECTORY_PATH) {
      return signedResponse(directoryBody([peer('hashi5', {
        forward: {
          source: 'LOCAL', target: 'HASHI5', state: 'ok', reason_code: 'connected',
          address: '192.168.0.50', port: 8765,
        },
        route: routeFor(),
      })]), init.headers['X-Hashi-Nonce']);
    }
    if (parsed.pathname === EXCHANGE_RELAY_FORWARD_PATH) {
      return signedResponse({
        v: 1, status: 200, headers: { 'content-type': 'application/json' },
        body_b64: Buffer.from('{"ok":true}').toString('base64'),
      }, init.headers['X-Hashi-Nonce']);
    }
    if (!lanUp) throw refused();
    return Response.json({
      ok: true, gateway: 'workbench_v1', workbench_online: true, hashi_status: 'active',
      trusted_view: true, transport: 'direct',
      instance: { instance_id: 'HASHI5', display_name: 'HASHI5' },
    });
  };
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const discovery = new HashiAutoDiscovery({
    registry,
    env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
    fetchImpl,
    exchangeDirectory: () => bridge.directory({ fresh: true }),
    advertisementSource: () => [],
  });
  const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
  await discovery.refresh({ trigger: 'test' });
  assert.equal(registry.get('hashi5').remote_url, 'http://192.168.0.50:8765');

  // The LAN is down: the request falls back over the relay and answers.
  const relayed = await gateway.request('/api/v1/status', {}, 'hashi5');
  assert.equal(relayed.headers.get('x-hashi-workbench-transport'), 'exchange_relay');
  assert.equal(registry.transportPathFor('hashi5'), 'exchange_relay');

  // The next periodic LAN probe fails, but the instance is still reachable
  // over the relay: the selector must show the path, not "saved · offline".
  await discovery.refresh({ trigger: 'test' });
  const held = discovery.discoveryStatus('hashi5', 'http://192.168.0.50:8765');
  assert.equal(held.gateway_status, 'ready');
  assert.equal(held.relay_active, true);
  assert.equal(held.reason_code, 'exchange_relay_active');
  assert.equal(registry.transportPathFor('hashi5'), 'exchange_relay');
  const heldConnection = registry.publicState().connections.find((c) => c.id === 'hashi5');
  assert.equal(backendConnectionSavedOffline({ ...heldConnection, discovery_status: held }), false);

  // When the relay really goes away the direct failure stands again.
  relayHealthy = false;
  await discovery.refresh({ trigger: 'test' });
  const gone = discovery.discoveryStatus('hashi5', 'http://192.168.0.50:8765');
  assert.notEqual(gone.gateway_status, 'ready');
  assert.equal(gone.relay_active, undefined);
  const goneConnection = registry.publicState().connections.find((c) => c.id === 'hashi5');
  assert.equal(
    backendConnectionSavedOffline({ ...goneConnection, discovery_status: gone, transport_path: '' }),
    true,
  );

  // The LAN comes back: an explicit recheck probes it, answers, and the relay
  // label drops by itself.
  relayHealthy = true;
  lanUp = true;
  await discovery.refresh({ trigger: 'manual', manualProbe: true, manualProbeConnectionId: 'hashi5' });
  const recovered = discovery.discoveryStatus('hashi5', 'http://192.168.0.50:8765');
  assert.equal(recovered.gateway_status, 'ready');
  assert.equal(recovered.relay_active, undefined);
  assert.equal(registry.transportPathFor('hashi5'), 'direct');
});

test('a credential refusal keeps its 401/403 through probe and selection', async (t) => {
  // 1) The local Remote rejects the directory read with 401.
  {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: LOCAL.remote_url, transport: 'exchange' });
    const fetchImpl = async (url) => {
      if (new URL(String(url)).pathname === EXCHANGE_DIRECTORY_PATH) return new Response('denied', { status: 401 });
      return assert.fail('no request may be sent after directory 401');
    };
    const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
    const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
    const probe = await gateway.probe('studio');
    assert.equal(probe.status, 401);
    assert.equal(probe.error_code, 'hashi_exchange_relay_unauthorized');
    assert.equal(probe.failure_layer, 'remote_authentication');
    const error = connectionSelectionError(probe, registry.get('studio'));
    assert.equal(error.code, 'hashi_exchange_relay_unauthorized');
    assert.equal(error.status, 401);
  }

  // 2) The relay forward refuses this instance with 403.
  {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: LOCAL.remote_url, transport: 'exchange' });
    const { fetchImpl } = transport({
      directory: directoryBody([peer('studio', { route: hashiRoute('exchange_relay') })]),
      forward: () => new Response('denied', { status: 403 }),
    });
    const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
    const gateway = new HashiGatewayClient({ registry, fetchImpl, exchangeRelay: bridge });
    const probe = await gateway.probe('studio');
    assert.equal(probe.status, 403);
    assert.equal(probe.error_code, 'hashi_exchange_relay_forbidden');
    const error = connectionSelectionError(probe, registry.get('studio'));
    assert.equal(error.code, 'hashi_exchange_relay_forbidden');
    assert.equal(error.status, 403);
  }

  // 3) No shared token at all: 401, never an "unavailable" 503.
  {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: LOCAL.remote_url, transport: 'exchange' });
    registry.sharedToken = () => '';
    const gateway = new HashiGatewayClient({
      registry, fetchImpl: async () => assert.fail('no fetch without a token'), exchangeRelay: null,
    });
    const probe = await gateway.probe('studio');
    assert.equal(probe.status, 401);
    assert.equal(probe.error_code, 'hashi_shared_token_missing');
    assert.equal(probe.failure_layer, 'credential');
    const error = connectionSelectionError(probe, registry.get('studio'));
    assert.equal(error.code, 'hashi_shared_token_missing');
    assert.equal(error.status, 401);
  }

  // An ordinary transport failure is still a 503 "not available".
  {
    const { registry } = fixture(t);
    registry.create(LOCAL);
    registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
    const gateway = new HashiGatewayClient({
      registry, fetchImpl: async () => { throw refused(); }, exchangeRelay: null,
    });
    const probe = await gateway.probe('studio');
    assert.equal(probe.error_code, 'hashi_connection_unreachable');
    assert.equal(probe.status, 0);
    const error = connectionSelectionError(probe, registry.get('studio'));
    assert.equal(error.code, 'hashi_connection_unavailable');
    assert.equal(error.status, 503);
  }
});

test('a relay-only instance goes offline when the verified directory withdraws its relay, and returns on recovery', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  let relayUp = true;
  const directProbes = [];
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === EXCHANGE_DIRECTORY_PATH) {
      return signedResponse(directoryBody([peer('studio', {
        // No LAN address at all: this instance can only be reached over the relay.
        forward: null, reverse: null,
        route: relayUp ? hashiRoute('exchange_relay') : hashiRoute('none', 'unavailable', 'unusable'),
      })]), init.headers['X-Hashi-Nonce']);
    }
    if (parsed.pathname === EXCHANGE_RELAY_FORWARD_PATH) {
      if (!relayUp) return new Response('relay gone', { status: 503 });
      return signedResponse({
        v: 1, status: 200, headers: { 'content-type': 'application/json' },
        body_b64: Buffer.from('{"ok":true}').toString('base64'),
      }, init.headers['X-Hashi-Nonce']);
    }
    directProbes.push({ url: String(url), from: init.headers?.['X-Hashi-From-Instance'] || '' });
    throw refused();
  };
  const bridge = new ExchangeRelayBridge({ registry, fetchImpl, directoryTtlMs: 0 });
  const discovery = new HashiAutoDiscovery({
    registry,
    env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
    fetchImpl,
    exchangeDirectory: () => bridge.directory({ fresh: true }),
    advertisementSource: () => [],
  });
  const gateway = new HashiGatewayClient({
    registry,
    fetchImpl,
    exchangeRelay: bridge,
    onGatewayResponse: ({ connection, status, hashiStatus, workbenchOnline, canStartHashi, reasonCode }) => {
      discovery.observeGatewayLiveness(connection.id, connection.remote_url, {
        hashiStatus, workbenchOnline, canStartHashi, reasonCode, httpStatus: status,
      });
    },
  });

  // 1. The directory reports the relay healthy: STUDIO is discovered, selected
  //    and answers over the relay.
  const first = await discovery.refresh({ trigger: 'test' });
  const studio = registry.get('studio');
  assert.ok(studio, 'a relay-only instance is discovered from the directory');
  assert.equal(studio.transport, 'exchange');
  assert.equal(studio.remote_url, LOCAL.remote_url);
  assert.equal(
    (first.discovered.statuses || []).some((status) => status.id === 'studio'), false,
    'a relay-only instance never receives a LAN probe status',
  );
  registry.select('studio');
  const answered = await gateway.request('/api/v1/status', {}, 'studio');
  assert.equal(answered.status, 200);
  assert.equal(answered.headers.get('x-hashi-workbench-transport'), 'exchange_relay');
  assert.equal(discovery.discoveryStatus('studio', studio.remote_url).gateway_status, 'ready');

  // 2. The verified directory withdraws the relay. Keeping the last success
  //    forever would tell the operator a dead path is live.
  relayUp = false;
  await discovery.refresh({ trigger: 'test' });
  const lost = discovery.discoveryStatus('studio', studio.remote_url);
  assert.notEqual(lost.gateway_status, 'ready');
  assert.equal(lost.instance_online, false);
  assert.equal(lost.reason_code, 'exchange_relay_unavailable');
  const lostConnection = registry.publicState().connections.find((c) => c.id === 'studio');
  assert.equal(
    backendConnectionSavedOffline({ ...lostConnection, discovery_status: lost, transport_path: '' }),
    true,
  );
  // The saved connection stays, the live request answers 503, and repeated
  // refresh passes keep the same offline answer.
  assert.ok(registry.get('studio'), 'the saved connection survives a relay outage');
  const refusedRequest = await gateway.request('/api/v1/status', {}, 'studio').then(() => null, (error) => error);
  assert.equal(refusedRequest.status, 503);
  assert.equal((await gateway.probe('studio')).online, false);
  for (let pass = 0; pass < 3; pass += 1) {
    const passResult = await discovery.refresh({ trigger: 'test' });
    assert.equal(
      (passResult.discovered.statuses || []).some((status) => status.id === 'studio'), false,
      'a relay-only instance is never LAN-probed, even while offline',
    );
    const still = discovery.discoveryStatus('studio', studio.remote_url);
    assert.equal(still.gateway_status, 'offline');
    assert.equal(still.instance_online, false);
  }

  // 3. The directory reports the relay healthy again: the instance returns.
  relayUp = true;
  const recovered = await discovery.refresh({ trigger: 'test' });
  assert.equal(
    (recovered.discovered.statuses || []).some((status) => status.id === 'studio'), false,
    'a relay-only instance is never LAN-probed to notice the recovery',
  );
  const back = discovery.discoveryStatus('studio', studio.remote_url);
  assert.equal(back.gateway_status, 'ready');
  assert.equal(back.instance_online, true);
  const live = await gateway.request('/api/v1/status', {}, 'studio');
  assert.equal(live.status, 200);
  assert.equal(registry.transportPathFor('studio'), 'exchange_relay');

  // The borrowed loopback URL is never LAN-probed on the peer's behalf: every
  // direct request in this run belongs to LOCAL, the one real loopback instance.
  assert.equal(
    directProbes.some((probe) => probe.url.includes('/exchange/')), false,
    'directory and relay traffic never appears as a LAN probe',
  );
});

test('a direct answer clears the held relay label', async (t) => {
  const { registry } = fixture(t);
  registry.create(LOCAL);
  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: STUDIO_DIRECT });
  const discovery = new HashiAutoDiscovery({
    registry,
    env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '1' },
    fetchImpl: async () => { throw refused(); },
    advertisementSource: () => [],
  });
  const route = 'http://192.168.0.50:8765';
  const lane = discovery.discoveryStatus('studio', route);
  assert.equal(lane, null);
  // The periodic LAN probe failed while the relay answered: the status holds
  // the relay path.
  discovery.statusByRoute.set(`studio|${route}`, {
    id: 'studio', remote_url: route, gateway_status: 'ready', relay_active: true,
    reason_code: 'exchange_relay_active', instance_online: true,
  });
  discovery.observedStatusByRoute.set(`studio|${route}`, {
    id: 'studio', remote_url: route, gateway_status: 'ready', relay_active: true,
    reason_code: 'exchange_relay_active', instance_online: true,
  });
  registry.noteTransportPath('studio', 'exchange_relay');
  // Then a business request answers over the direct route: the old relay flag
  // must not survive into the new status.
  registry.noteTransportPath('studio', 'direct');
  discovery.observeGatewayLiveness('studio', route, { workbenchOnline: true, httpStatus: 200 });
  const settled = discovery.discoveryStatus('studio', route);
  assert.equal(settled.gateway_status, 'ready');
  assert.equal(settled.relay_active, undefined);
  assert.notEqual(settled.reason_code, 'exchange_relay_active');
});
