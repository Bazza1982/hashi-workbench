import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HashiAutoDiscovery } from './hashi_auto_discovery.js';
import { HashiConnectionRegistry, HashiGatewayClient } from './hashi_connections.js';
import { mdnsServiceAdvertisement } from './hashi_mdns_discovery.js';

function tempRegistry(connections = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-wb-liveness-'));
  const registry = new HashiConnectionRegistry({
    stateDir: dir,
    env: { HASHI_REMOTE_SHARED_TOKEN: 'shared-token-liveness-test-123456' },
  });
  if (connections.length) {
    registry.save({ active_connection: connections[0].id, connections });
  }
  return { dir, registry };
}

test('mdnsServiceAdvertisement extracts hashi_state and can_start_hashi from Remote TXT records', () => {
  const activeAd = mdnsServiceAdvertisement({
    port: 18806,
    addresses: ['192.168.1.20'],
    txt: {
      instance_id: 'HASHI4',
      display_name: 'HASHI4',
      hashi_state: 'inactive',
      can_start_hashi: '1',
    },
  }, { hostIdentity: 'other-host' });

  assert.equal(activeAd.instance_id, 'hashi4');
  assert.equal(activeAd.hashi_state, 'inactive');
  assert.equal(activeAd.can_start_hashi, true);
});

test('HashiAutoDiscovery surfaces explicit hashi_status=inactive immediately without 60s streak masking', async () => {
  const { dir, registry } = tempRegistry([{
    id: 'hashi4',
    display_name: 'HASHI4',
    remote_url: 'http://127.0.0.1:18806',
    enabled: true,
  }]);
  try {
    const probeResults = [];
    const discovery = new HashiAutoDiscovery({
      registry,
      env: { HASHI_WORKBENCH_AUTO_DISCOVERY: 'true' },
      fetchImpl: async () => new Response(JSON.stringify({
        ok: true,
        gateway: 'workbench_v1',
        remote_status: 'ready',
        hashi_status: 'inactive',
        hashi_running: false,
        can_start_hashi: true,
        workbench_online: false,
        instance: {
          instance_id: 'HASHI4',
          display_name: 'HASHI4',
          hashi_status: 'inactive',
          can_start_hashi: true,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      onProbeResult: (evt) => probeResults.push(evt),
    });

    await discovery.refresh({ trigger: 'mdns' });
    const status = discovery.discoveryStatus('hashi4', 'http://127.0.0.1:18806');
    assert.equal(status.gateway_status, 'ready');
    assert.equal(status.workbench_online, false);
    assert.equal(status.hashi_status, 'inactive');
    assert.equal(status.can_start_hashi, true);
    assert.equal(status.reason_code, 'hashi_inactive');
    assert.equal(probeResults[0]?.state_changed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HashiGatewayClient feeds 503 hashi_inactive into observeGatewayLiveness and supports startHashi', async () => {
  const { dir, registry } = tempRegistry([{
    id: 'hashi4',
    display_name: 'HASHI4',
    remote_url: 'http://127.0.0.1:18806',
    enabled: true,
  }]);
  try {
    const observed = [];
    const discovery = new HashiAutoDiscovery({
      registry,
      env: { HASHI_WORKBENCH_AUTO_DISCOVERY: 'true' },
      onProbeResult: (evt) => observed.push(evt),
    });
    const requests = [];
    const gateway = new HashiGatewayClient({
      registry,
      fetchImpl: async (url, init) => {
        requests.push({ url, method: init.method });
        if (url.endsWith('/control/hashi/start')) {
          return new Response(JSON.stringify({
            ok: true,
            started: true,
            status: { hashi_running: true },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          ok: false,
          error_code: 'local_workbench_unavailable',
          remote_status: 'ready',
          remote_alive: true,
          hashi_status: 'inactive',
          can_start: true,
          reason_code: 'hashi_inactive',
        }), { status: 503, headers: { 'Content-Type': 'application/json' } });
      },
      onGatewayResponse: ({ connection, status, hashiStatus, workbenchOnline, canStartHashi, reasonCode }) => {
        discovery.observeGatewayLiveness(connection.id, connection.remote_url, {
          hashiStatus,
          workbenchOnline,
          canStartHashi,
          reasonCode,
          httpStatus: status,
        });
      },
    });

    const resp = await gateway.request('/api/agents');
    assert.equal(resp.status, 503);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const status = discovery.discoveryStatus('hashi4', 'http://127.0.0.1:18806');
    assert.equal(status.workbench_online, false);
    assert.equal(status.hashi_status, 'inactive');
    assert.equal(status.can_start_hashi, true);
    assert.equal(observed.length, 1);

    const startResult = await gateway.startHashi('hashi4', { reason: 'unit_test_recovery' });
    assert.equal(startResult.ok, true);
    assert.equal(startResult.body.started, true);
    assert.ok(requests.some((r) => r.method === 'POST' && r.url.endsWith('/control/hashi/start')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a dead route in backoff is not re-announced as a new state change on every pass', async () => {
  const { dir, registry } = tempRegistry([{
    id: 'hashi1',
    display_name: 'HASHI1',
    remote_url: 'http://127.0.0.1:18806',
    enabled: true,
  }]);
  try {
    const events = [];
    let probes = 0;
    const discovery = new HashiAutoDiscovery({
      registry,
      env: { HASHI_WORKBENCH_AUTO_DISCOVERY: 'true' },
      fetchImpl: async () => {
        probes += 1;
        throw new Error('connect ECONNREFUSED 127.0.0.1:18806');
      },
      onProbeResult: (event) => events.push(event),
    });
    const announced = () => events.filter((event) => event.state_changed
      && event.current?.remote_url === 'http://127.0.0.1:18806').length;

    await discovery.refresh({ trigger: 'timer' });
    const firstProbes = probes;
    assert.ok(firstProbes > 0, 'the first pass really contacts the dead route');
    assert.equal(announced(), 1, 'the outage is announced once');

    // Second pass lands inside the backoff cooldown: no probe, and the cooldown
    // placeholder must not be mistaken for a fresh offline -> retrying change.
    await discovery.refresh({ trigger: 'timer' });
    assert.equal(probes, firstProbes, 'a cooled-down route is not probed again');
    assert.equal(announced(), 1, 'the cooldown pass announces nothing');

    // The cooldown expires and the route is still dead. That is the same outage.
    discovery.failedRoutes.clear();
    await discovery.refresh({ trigger: 'timer' });
    assert.ok(probes > firstProbes, 'the expired cooldown probes again');
    assert.equal(announced(), 1, 'the same outage is not announced a second time');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
const ROUTE = 'http://127.0.0.1:18806';
const rtail = (url, suffix) => String(url).endsWith(suffix);

function healthyGatewayBody(instanceId) {
  return new Response(JSON.stringify({
    ok: true,
    gateway: 'workbench_v1',
    instance: { instance_id: instanceId, display_name: instanceId },
    workbench_online: true,
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** One local route that either answers, or refuses like a dead instance. */
function routeHarness(registry, state) {
  const events = [];
  const discovery = new HashiAutoDiscovery({
    registry,
    env: {
      HASHI_WORKBENCH_AUTO_DISCOVERY: 'true',
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    fetchImpl: (url) => {
      if (rtail(url, '/peers')) return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
      if (rtail(url, '/workbench/v1/status')) {
        if (!state.healthy) throw new Error('connect ECONNREFUSED 127.0.0.1:18806');
        return healthyGatewayBody('hashi1');
      }
      throw new Error('connect ECONNREFUSED 127.0.0.1:18806');
    },
    onProbeResult: (event) => events.push(event),
  });
  return { discovery, changes: () => events.filter((event) => event.state_changed) };
}

test('a gateway recovery is announced exactly once even when a live observation lands mid-cooldown', async () => {
  const { dir, registry } = tempRegistry([{
    id: 'hashi1', display_name: 'HASHI1', remote_url: ROUTE, enabled: true,
  }]);
  try {
    const state = { healthy: false };
    const { discovery, changes } = routeHarness(registry, state);

    await discovery.refresh({ trigger: 'timer' });   // real probe: offline, announced
    await discovery.refresh({ trigger: 'timer' });   // cooldown: no probe, nothing announced
    assert.equal(changes().length, 1);

    // The gateway really answers again before the cooldown expires. A live
    // gateway response is a real observation, so the recovery must be announced
    // against the state that was really seen - never against the "retrying"
    // placeholder the cooldown pass wrote for display.
    state.healthy = true;
    discovery.observeGatewayLiveness('hashi1', ROUTE, { workbenchOnline: true, httpStatus: 200 });
    assert.equal(changes().length, 2, 'the recovery is announced');
    assert.equal(changes()[1].previous?.gateway_status, 'offline');
    assert.notEqual(changes()[1].previous?.reason_code, 'retry_cooldown_active');

    // The next interval probe sees the same healthy route. Both paths now share
    // one baseline, so it must not announce the same recovery a second time.
    await discovery.refresh({ trigger: 'timer' });
    assert.equal(changes().length, 2, 'the interval probe does not repeat the recovery');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a live recovery ends the route backoff so the next interval pass really probes', async () => {
  const { dir, registry } = tempRegistry([{
    id: 'hashi1', display_name: 'HASHI1', remote_url: ROUTE, enabled: true,
  }]);
  try {
    const state = { healthy: false };
    const events = [];
    let gatewayProbes = 0;
    const discovery = new HashiAutoDiscovery({
      registry,
      env: {
        HASHI_WORKBENCH_AUTO_DISCOVERY: 'true',
        HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
        HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
        HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
      },
      fetchImpl: (url) => {
        if (rtail(url, '/peers')) return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
        if (rtail(url, '/workbench/v1/status')) {
          gatewayProbes += 1;
          if (!state.healthy) throw new Error('connect ECONNREFUSED 127.0.0.1:18806');
          return healthyGatewayBody('hashi1');
        }
        throw new Error('connect ECONNREFUSED 127.0.0.1:18806');
      },
      onProbeResult: (event) => events.push(event),
    });
    const key = `hashi1|${ROUTE}`;
    const changes = () => events.filter((event) => event.state_changed);

    // Four genuine probe failures: the ladder escalates and the route ends up
    // inside a 60s cooldown, still remembering four failures.
    for (let pass = 0; pass < 4; pass += 1) {
      await discovery.refresh({ trigger: 'timer' });
      // Let the next pass probe for real instead of waiting out the cooldown.
      if (pass < 3) for (const route of discovery.failedRoutes.keys()) discovery.failedRoutes.set(route, 0);
    }
    assert.equal(discovery.failedRouteStreaks.get(key), 4);
    assert.ok(discovery.failedRoutes.get(key) > Date.now(), 'the dead route is cooling down');

    // The gateway answers again on the live path, mid-cooldown.
    state.healthy = true;
    discovery.observeGatewayLiveness('hashi1', ROUTE, { workbenchOnline: true, httpStatus: 200 });
    assert.equal(discovery.failedRoutes.has(key), false, 'a live answer ends the cooldown');
    assert.equal(discovery.failedRouteStreaks.get(key), undefined, 'a live answer ends the failure streak');

    // The very next interval pass must contact the route for real. Otherwise it
    // repaints the cooldown placeholder ("retrying") over the ready status and
    // the eventual recovery is measured against an already-ready baseline, so it
    // is never announced.
    const before = gatewayProbes;
    await discovery.refresh({ trigger: 'timer' });
    assert.ok(gatewayProbes > before, 'the interval pass really probes the recovered route');
    assert.equal(discovery.discoveryStatus('hashi1', ROUTE)?.gateway_status, 'ready');
    assert.equal(discovery.discoveryStatus('hashi1', ROUTE)?.reason_code, 'authenticated_gateway_ready');
    assert.equal(
      changes().filter((event) => event.current?.gateway_status === 'ready').length,
      1,
      'the recovery is still announced exactly once',
    );

    // Going down again starts from the bottom of the ladder, not from 60s.
    state.healthy = false;
    await discovery.refresh({ trigger: 'timer' });
    const retryAt = discovery.failedRoutes.get(key);
    assert.ok(retryAt, 'the dead route is back in backoff');
    assert.ok(retryAt - Date.now() <= 5_000, `the ladder restarts at 5s (got ${retryAt - Date.now()}ms)`);
    assert.equal(discovery.failedRouteStreaks.get(key), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a recovery seen only by the interval probe is announced once', async () => {
  const { dir, registry } = tempRegistry([{
    id: 'hashi1', display_name: 'HASHI1', remote_url: ROUTE, enabled: true,
  }]);
  try {
    const state = { healthy: false };
    const { discovery, changes } = routeHarness(registry, state);

    await discovery.refresh({ trigger: 'timer' });
    await discovery.refresh({ trigger: 'timer' });   // cooldown pass
    state.healthy = true;
    discovery.failedRoutes.clear();                  // cooldown expires
    await discovery.refresh({ trigger: 'timer' });

    assert.equal(changes().length, 2, 'offline then online, nothing missing');
    assert.equal(changes()[0].current?.gateway_status, 'offline');
    assert.equal(changes()[1].previous?.gateway_status, 'offline');
    assert.equal(changes()[1].current?.gateway_status, 'ready');
    assert.equal(changes()[1].current?.workbench_online, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repeated live observations of the same state are announced once', async () => {
  const { dir, registry } = tempRegistry([{
    id: 'hashi1', display_name: 'HASHI1', remote_url: ROUTE, enabled: true,
  }]);
  try {
    const state = { healthy: false };
    const { discovery, changes } = routeHarness(registry, state);

    await discovery.refresh({ trigger: 'timer' });   // offline announced
    await discovery.refresh({ trigger: 'timer' });   // cooldown placeholder written

    // A live fast-fail says something new and real (the gateway answers, HASHI
    // is inactive), so it is announced once.
    discovery.observeGatewayLiveness('hashi1', ROUTE, {
      hashiStatus: 'inactive', workbenchOnline: false, httpStatus: 503,
    });
    assert.equal(changes().length, 2);
    assert.equal(changes()[1].previous?.gateway_status, 'offline');
    assert.notEqual(changes()[1].previous?.reason_code, 'retry_cooldown_active');

    // The same 503 arrives again, as it does on every request while HASHI is down.
    discovery.observeGatewayLiveness('hashi1', ROUTE, {
      hashiStatus: 'inactive', workbenchOnline: false, httpStatus: 503,
    });
    assert.equal(changes().length, 2, 'the same state is not re-announced');
    assert.equal(discovery.discoveryStatus('hashi1', ROUTE).workbench_online, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
