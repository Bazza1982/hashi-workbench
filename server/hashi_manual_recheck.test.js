import assert from 'node:assert/strict';
import test from 'node:test';

import { HashiAutoDiscovery } from './hashi_auto_discovery.js';

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((accepted, denied) => {
    resolve = accepted;
    reject = denied;
  });
  return { promise, resolve, reject };
};

function buildDiscovery({ activeId = 'hashi6', fetchImpl, connections } = {}) {
  const knownConnections = connections || [
    {
      id: 'hashi6',
      display_name: 'Sixth',
      remote_url: 'http://127.0.0.1:8773',
      enabled: true,
    },
    {
      id: 'hashi7',
      display_name: 'Seventh',
      remote_url: 'http://192.0.2.7:8774',
      enabled: true,
    },
  ];
  const registry = {
    list: () => knownConnections.map((connection) => ({ ...connection })),
    active: () => ({ ...knownConnections.find((connection) => connection.id === activeId) }),
    sharedToken: () => 'test-shared-token',
    reconcileDiscovered: () => ({ added: [], updated: [], removed: [] }),
  };
  const discovery = new HashiAutoDiscovery({
    registry,
    env: {
      HASHI_WORKBENCH_AUTO_DISCOVERY: '1',
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    fetchImpl,
  });
  return { discovery, knownConnections };
}

function gatewayResponse(instanceId) {
  return new Response(JSON.stringify({
    ok: true,
    gateway: 'workbench_v1',
    instance: { instance_id: instanceId, display_name: instanceId },
    workbench_online: true,
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function failingFetch() {
  throw new TypeError('fetch failed');
}

function urlTail(url, suffix) {
  return url.endsWith(suffix);
}

test('a manual recheck bypasses the failed-route cooldown and probes for real', async () => {
  const requests = [];
  let healthy = false;
  const { discovery } = buildDiscovery({
    fetchImpl: (url) => {
      requests.push(url);
      if (urlTail(url, '/workbench/v1/status')) {
        if (!healthy) return failingFetch();
        return gatewayResponse('hashi6');
      }
      if (urlTail(url, '/peers')) return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
      return failingFetch();
    },
  });

  // First automatic pass: hashi6 fails and enters the failed-route cooldown.
  await discovery.refresh({ trigger: 'interval' });
  const statusCallsAfterFailure = requests.filter((url) => urlTail(url, ':8773/workbench/v1/status')).length;
  assert.equal(statusCallsAfterFailure, 1);

  // Second automatic pass: cooldown respected, no network request at all.
  await discovery.refresh({ trigger: 'interval' });
  assert.equal(
    requests.filter((url) => urlTail(url, ':8773/workbench/v1/status')).length,
    statusCallsAfterFailure,
    'the automatic pass must keep the failed-route cooldown',
  );

  // Firewall "repaired": the route can answer again. A manual recheck must
  // perform a genuine probe immediately instead of replaying cooldown state.
  healthy = true;
  const result = await discovery.manualRecheck();
  assert.equal(result.probed, true, 'the manual recheck must report a real probe');
  assert.equal(
    requests.filter((url) => urlTail(url, ':8773/workbench/v1/status')).length,
    statusCallsAfterFailure + 1,
  );

  const status = discovery.discoveryStatus('hashi6', 'http://127.0.0.1:8773');
  assert.equal(status.gateway_status, 'ready');
  assert.notEqual(status.reason_code, 'retry_cooldown_active');

  // The successful probe clears the failed-route state: the next automatic
  // pass probes again instead of skipping.
  await discovery.refresh({ trigger: 'interval' });
  assert.equal(
    requests.filter((url) => urlTail(url, ':8773/workbench/v1/status')).length,
    statusCallsAfterFailure + 2,
    'a newly successful manual probe must clear the failed-route cooldown',
  );
});

test('a failed manual recheck reports the actual failure, not cooldown state', async () => {
  const requests = [];
  const { discovery } = buildDiscovery({
    fetchImpl: (url) => {
      requests.push(url);
      if (urlTail(url, '/workbench/v1/status')) return failingFetch();
      if (urlTail(url, '/peers')) return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
      return failingFetch();
    },
  });

  await discovery.refresh({ trigger: 'interval' });
  const result = await discovery.manualRecheck();
  assert.equal(result.probed, true, 'a manual recheck must attempt a genuine probe');
  const status = discovery.discoveryStatus('hashi6', 'http://127.0.0.1:8773');
  assert.notEqual(status.reason_code, 'retry_cooldown_active');
  assert.ok(
    ['workbench_gateway_connection_failed', 'remote_connection_failed'].includes(status.reason_code),
    `the actual failure must be surfaced, got ${status.reason_code}`,
  );
  // The failed manual probe re-arms the cooldown; the next automatic pass
  // keeps the existing backoff.
  const before = requests.filter((url) => urlTail(url, ':8773/workbench/v1/status')).length;
  await discovery.refresh({ trigger: 'interval' });
  assert.equal(
    requests.filter((url) => urlTail(url, ':8773/workbench/v1/status')).length,
    before,
    'automatic discovery must keep respecting the cooldown after a failed manual probe',
  );
});

test('a manual recheck probes only the selected route, other failed routes keep their cooldown', async () => {
  const requests = [];
  const { discovery } = buildDiscovery({
    fetchImpl: (url) => {
      requests.push(url);
      if (urlTail(url, '/workbench/v1/status')) return failingFetch();
      if (urlTail(url, '/peers')) return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
      return failingFetch();
    },
  });

  await discovery.refresh({ trigger: 'interval' });
  const hashi7Calls = () => requests.filter((url) => urlTail(url, ':8774/workbench/v1/status')).length;
  assert.equal(hashi7Calls(), 1);

  await discovery.manualRecheck();
  // The selected (active) connection is hashi6; hashi7 must not be probed.
  assert.equal(hashi7Calls(), 1, 'manual recheck must not probe unrelated stale routes');
});

test('a manual recheck probes the panel-selected connection, not the active backend', async () => {
  const requests = [];
  let hashi7Healthy = false;
  const { discovery } = buildDiscovery({
    activeId: 'hashi6',
    fetchImpl: (url) => {
      requests.push(url);
      if (urlTail(url, '/workbench/v1/status')) {
        if (urlTail(url, ':8774/workbench/v1/status')) {
          return hashi7Healthy ? gatewayResponse('hashi7') : failingFetch();
        }
        return failingFetch();
      }
      if (urlTail(url, '/peers')) return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
      return failingFetch();
    },
  });

  await discovery.refresh({ trigger: 'interval' });
  const statusCalls = (suffix) => requests.filter((url) => urlTail(url, suffix)).length;
  assert.equal(statusCalls(':8774/workbench/v1/status'), 1);
  assert.equal(statusCalls(':8773/workbench/v1/status'), 1);

  // The panel is showing hashi7 while the conversation backend is hashi6.
  hashi7Healthy = true;
  const refresh = await discovery.manualRecheck({ connectionId: 'hashi7' });
  assert.equal(refresh.probed, true, 'the panel-selected route must be probed');
  assert.equal(statusCalls(':8774/workbench/v1/status'), 2, 'the selected route bypasses its own cooldown');
  assert.equal(statusCalls(':8773/workbench/v1/status'), 1, 'the active backend must not be probed in its place');
});

test('rapid manual clicks coalesce while a manual run is already in flight', async () => {
  const gate = deferred();
  let statusCalls = 0;
  const { discovery } = buildDiscovery({
    fetchImpl: (url) => {
      if (urlTail(url, '/workbench/v1/status')) {
        if (urlTail(url, ':8773/workbench/v1/status')) { statusCalls += 1; return gate.promise; }
        return gatewayResponse('hashi7');
      }
      return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
    },
  });

  const first = discovery.manualRecheck();
  const second = discovery.manualRecheck();
  gate.resolve(gatewayResponse('hashi6'));
  const [firstResult] = await Promise.all([first, second]);
  assert.equal(firstResult.probed, true);
  assert.equal(statusCalls, 1, 'coalesced clicks must share exactly one probe');
});

test('concurrent rechecks of two instances each probe their own target', async () => {
  const gate = deferred();
  const requests = [];
  let hashi7Healthy = false;
  let holdHashi6 = false;
  const { discovery } = buildDiscovery({
    fetchImpl: (url) => {
      requests.push(url);
      if (urlTail(url, '/workbench/v1/status')) {
        if (urlTail(url, ':8774/workbench/v1/status')) {
          return hashi7Healthy ? gatewayResponse('hashi7') : failingFetch();
        }
        if (urlTail(url, ':8773/workbench/v1/status')) {
          if (holdHashi6) { holdHashi6 = false; return gate.promise; }
          return gatewayResponse('hashi6');
        }
        return failingFetch();
      }
      return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
    },
  });

  // hashi7 fails its automatic probe, then the next pass skips it under the
  // retry cooldown.
  await discovery.refresh({ trigger: 'interval' });
  await discovery.refresh({ trigger: 'interval' });
  const hashi7StatusCalls = () => requests.filter((url) => urlTail(url, ':8774/workbench/v1/status')).length;
  assert.equal(hashi7StatusCalls(), 1, 'the failed route is probed once before its cooldown');
  assert.equal(
    discovery.discoveryStatus('hashi7', 'http://192.0.2.7:8774').reason_code,
    'retry_cooldown_active',
  );

  // The panel rechecks hashi6; while that run is still in flight it rechecks
  // hashi7, whose route is still inside the cooldown. The second recheck must
  // never receive the first run's result: that run did not touch hashi7.
  hashi7Healthy = true;
  holdHashi6 = true;
  const first = discovery.manualRecheck({ connectionId: 'hashi6' });
  const second = discovery.manualRecheck({ connectionId: 'hashi7' });
  assert.notEqual(second, first, 'a recheck of another instance must not reuse the in-flight result');

  gate.resolve(gatewayResponse('hashi6'));
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(firstResult.probed, true);
  assert.equal(secondResult.probed, true, 'the second instance must report its own probe');
  assert.equal(hashi7StatusCalls(), 2, 'the second instance must receive a genuine probe of its own route');
  const hashi7Status = discovery.discoveryStatus('hashi7', 'http://192.0.2.7:8774');
  assert.equal(hashi7Status.gateway_status, 'ready');
  assert.notEqual(hashi7Status.reason_code, 'retry_cooldown_active');
});

test('a manual recheck during an automatic pass chains one fresh probe after it', async () => {
  const gate = deferred();
  let statusCalls = 0;
  const { discovery } = buildDiscovery({
    fetchImpl: (url) => {
      if (urlTail(url, '/workbench/v1/status')) {
        statusCalls += 1;
        if (statusCalls === 1) return gate.promise;
        return urlTail(url, ':8773/workbench/v1/status') ? gatewayResponse('hashi6') : gatewayResponse('hashi7');
      }
      return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
    },
  });

  const automatic = discovery.refresh({ trigger: 'interval' });
  const manual = discovery.manualRecheck();
  assert.notEqual(manual, automatic, 'a manual request during an automatic pass must chain, not join');
  gate.resolve(gatewayResponse('hashi6'));
  const [autoResult, manualResult] = await Promise.all([automatic, manual]);
  assert.equal(autoResult.probed, false, 'the automatic pass does not report a manual probe');
  assert.equal(manualResult.probed, true, 'the chained manual pass must perform a real probe');
  assert.equal(statusCalls, 4, 'one automatic pass (hashi6+hashi7) and one chained manual pass (hashi6+hashi7)');
});

test('a disabled discovery reports no probe instead of pretending success', async () => {
  const knownConnections = [{
    id: 'hashi6',
    display_name: 'Sixth',
    remote_url: 'http://127.0.0.1:8773',
    enabled: true,
  }];
  const discovery = new HashiAutoDiscovery({
    registry: {
      list: () => knownConnections.map((connection) => ({ ...connection })),
      active: () => ({ ...knownConnections[0] }),
      sharedToken: () => 'test-shared-token',
      reconcileDiscovered: () => ({ added: [], updated: [], removed: [] }),
    },
    env: { HASHI_WORKBENCH_AUTO_DISCOVERY: '' },
  });
  const result = await discovery.manualRecheck();
  assert.equal(result.probed, false);
});
