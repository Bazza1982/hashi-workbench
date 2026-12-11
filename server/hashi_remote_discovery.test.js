import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  collectHashiBroadcastCandidates,
  collectHashiPeerCandidates,
  collectHashiRemoteCandidates,
  discoverConfiguredHashiRemotes,
  discoverHashiRemotes,
} from './hashi_remote_discovery.js';

function temporaryDirectory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-remote-discovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('candidate collection keeps registry order and accepts every safe instance ID', (t) => {
  const root = temporaryDirectory(t);
  const registryPath = path.join(root, 'remote_live_endpoints.json');
  fs.writeFileSync(registryPath, JSON.stringify({
    endpoints: {
      'workbench-debug': {
        instance_id: 'WORKBENCH-DEBUG',
        host: '192.0.2.4',
        remote_port: 8770,
      },
      hashi2: {
        instance_id: 'HASHI2',
        display_name: 'Second',
        host: '192.0.2.2',
        remote_port: 8767,
      },
      hashi1: {
        instance_id: 'HASHI1',
        display_name: 'First',
        host: '192.0.2.1',
        remote_port: 8766,
      },
    },
  }));

  const candidates = collectHashiRemoteCandidates({
    endpointFiles: [registryPath],
    fallbackPorts: [],
  });

  assert.deepEqual(candidates.map(({ id, remote_url: remoteUrl }) => [id, remoteUrl]), [
    ['workbench-debug', 'http://127.0.0.1:8770'],
    ['workbench-debug', 'http://192.0.2.4:8770'],
    ['hashi2', 'http://127.0.0.1:8767'],
    ['hashi2', 'http://192.0.2.2:8767'],
    ['hashi1', 'http://127.0.0.1:8766'],
    ['hashi1', 'http://192.0.2.1:8766'],
  ]);
});

test('trusted peer candidates use Remote-resolved routes without inventing loopback URLs', () => {
  const candidates = collectHashiPeerCandidates([
    {
      instance_id: 'INTEL',
      display_name: 'Intel workstation',
      host: '192.0.2.60',
      port: 8766,
      resolved_route_host: '198.51.100.60',
      resolved_route_port: 18_920,
    },
    {
      instance_id: 'SAMANTHA-ENGINEERING',
      display_handle: 'Samantha Engineering',
      display_network_host: '192.0.2.65',
      port: 18_920,
    },
    { instance_id: '../invalid', host: '192.0.2.66', port: 8766 },
  ]);

  assert.deepEqual(candidates, [
    {
      id: 'intel',
      display_name: 'Intel workstation',
      remote_url: 'http://198.51.100.60:18920',
      expected_instance_id: 'intel',
    },
    {
      id: 'samantha-engineering',
      display_name: 'Samantha Engineering',
      remote_url: 'http://192.0.2.65:18920',
      expected_instance_id: 'samantha-engineering',
    },
  ]);
});

test('mDNS advertisements accept future instance IDs and never grant trust directly', () => {
  const candidates = collectHashiBroadcastCandidates([
    {
      instance_id: 'HASHI7',
      display_name: 'Future instance',
      port: 32_777,
      hosts: ['127.0.0.1', '192.0.2.77'],
    },
    {
      instance_id: '../invalid',
      display_name: 'Invalid',
      port: 32_778,
      hosts: ['192.0.2.78'],
    },
  ]);

  assert.deepEqual(candidates, [
    {
      id: 'hashi7',
      display_name: 'Future instance',
      remote_url: 'http://127.0.0.1:32777',
      expected_instance_id: 'hashi7',
    },
    {
      id: 'hashi7',
      display_name: 'Future instance',
      remote_url: 'http://192.0.2.77:32777',
      expected_instance_id: 'hashi7',
    },
  ]);
});

test('authenticated probes retain candidate order instead of response order', async () => {
  const candidates = [
    {
      id: 'hashi1',
      display_name: 'HASHI1',
      remote_url: 'http://127.0.0.1:8766',
      expected_instance_id: 'hashi1',
    },
    {
      id: 'hashi2',
      display_name: 'HASHI2',
      remote_url: 'http://127.0.0.1:8767',
      expected_instance_id: 'hashi2',
    },
  ];
  const fetchImpl = async (url, init) => {
    assert.equal(init.headers['X-Hashi-From-Instance'], 'WORKBENCH');
    const isFirst = url.includes('8766');
    await new Promise((resolve) => setTimeout(resolve, isFirst ? 15 : 1));
    return new Response(JSON.stringify({
      ok: true,
      gateway: 'workbench_v1',
      instance: {
        instance_id: isFirst ? 'HASHI1' : 'HASHI2',
        display_name: isFirst ? 'First' : 'Second',
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const result = await discoverHashiRemotes({
    candidates,
    sharedToken: 'test-shared-token',
    fetchImpl,
  });

  assert.equal(result.active_connection, 'hashi1');
  assert.deepEqual(result.connections.map(({ id }) => id), ['hashi1', 'hashi2']);
  assert.deepEqual(result.statuses.map(({ workbench_online: online }) => online), [null, null]);
  assert.equal(JSON.stringify(result).includes('test-shared-token'), false);
});

test('authenticated Remote preserves an explicit offline Workbench state', async () => {
  const result = await discoverHashiRemotes({
    candidates: [{
      id: 'intel',
      display_name: 'INTEL',
      remote_url: 'http://192.0.2.6:8766',
      expected_instance_id: 'intel',
    }],
    sharedToken: 'test-shared-token',
    fetchImpl: async () => new Response(JSON.stringify({
      ok: true,
      gateway: 'workbench_v1',
      instance: { instance_id: 'INTEL', display_name: 'INTEL' },
      workbench_online: false,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });

  assert.equal(result.connections[0].enabled, true, 'Remote remains discoverable for recovery');
  assert.equal(result.statuses[0].gateway_status, 'ready');
  assert.equal(result.statuses[0].gateway_authenticated, true);
  assert.equal(result.statuses[0].workbench_online, false);
  assert.equal(
    result.statuses[0].reason_code,
    'authenticated_gateway_ready_workbench_offline',
  );
});

test('running HASHI Remotes without a Workbench Gateway remain visible but disabled', async () => {
  const candidates = [
    {
      id: 'hashi1',
      display_name: 'HASHI1',
      remote_url: 'http://127.0.0.1:8766',
      expected_instance_id: 'hashi1',
    },
    {
      id: 'hashi2',
      display_name: 'HASHI2',
      remote_url: 'http://127.0.0.1:8767',
      expected_instance_id: 'hashi2',
    },
  ];
  const fetchImpl = async (url) => {
    const isFirst = url.includes('8766');
    if (url.endsWith('/workbench/v1/status')) {
      return isFirst
        ? new Response(JSON.stringify({
          ok: true,
          gateway: 'workbench_v1',
          instance: { instance_id: 'HASHI1', display_name: 'First' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        : new Response(JSON.stringify({ detail: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
    }
    return new Response(JSON.stringify({
      ok: true,
      trusted_view: true,
      instance: { instance_id: 'HASHI2', display_name: 'Second' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const result = await discoverHashiRemotes({
    candidates,
    sharedToken: 'test-shared-token',
    fetchImpl,
  });

  assert.equal(result.active_connection, 'hashi1');
  assert.deepEqual(result.connections, [
    {
      id: 'hashi1',
      display_name: 'First',
      remote_url: 'http://127.0.0.1:8766',
      enabled: true,
    },
    {
      id: 'hashi2',
      display_name: 'Second',
      remote_url: 'http://127.0.0.1:8767',
      enabled: false,
    },
  ]);
  const legacyStatus = result.statuses.find(({ id }) => id === 'hashi2');
  assert.equal(legacyStatus.instance_online, true);
  assert.equal(legacyStatus.remote_authenticated, true);
  assert.equal(legacyStatus.gateway_authenticated, false);
  assert.equal(legacyStatus.gateway_status, 'unavailable');
  assert.equal(legacyStatus.reason_code, 'workbench_gateway_not_found');
  assert.equal(legacyStatus.http_status, 404);
  assert.equal(legacyStatus.timeout_ms, 5_000);
});

test('a signed Remote that answers after the gateway deadline remains available and reports timeout', async () => {
  const candidates = [{
    id: 'intel',
    display_name: 'Intel',
    remote_url: 'http://192.0.2.6:8766',
    expected_instance_id: 'intel',
  }];
  const failedRoutes = new Map();
  let attempts = 0;
  const fetchImpl = async (url, init) => {
    attempts += 1;
    assert.equal(init.headers['X-Hashi-Auth-Scheme'], 'hashi-shared-hmac-v1');
    if (url.endsWith('/workbench/v1/status')) {
      const error = new Error('deadline exceeded');
      error.name = 'TimeoutError';
      throw error;
    }
    assert.equal(url.endsWith('/health'), true);
    return new Response(JSON.stringify({
      ok: true,
      trusted_view: true,
      instance: { instance_id: 'INTEL', display_name: 'Intel workstation' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const first = await discoverHashiRemotes({
    candidates,
    sharedToken: 'test-shared-token',
    fetchImpl,
    failedRoutes,
  });
  const second = await discoverHashiRemotes({
    candidates,
    sharedToken: 'test-shared-token',
    fetchImpl,
    failedRoutes,
  });

  assert.equal(first.connections[0].enabled, true);
  const timeoutStatus = first.statuses[0];
  assert.equal(timeoutStatus.id, 'intel');
  assert.equal(timeoutStatus.instance_online, true);
  assert.equal(timeoutStatus.remote_authenticated, true);
  assert.equal(timeoutStatus.gateway_authenticated, false);
  assert.equal(timeoutStatus.gateway_status, 'timeout');
  assert.equal(timeoutStatus.reason_code, 'workbench_gateway_timeout');
  assert.equal(timeoutStatus.timeout_ms, 5_000);
  assert.equal(timeoutStatus.error_type, 'TimeoutError');
  assert.equal(second.connections[0].enabled, true);
  assert.equal(attempts, 4, 'each periodic discovery pass should retry the timed-out gateway');
});

test('one transient failure re-benches a local route briefly instead of for two minutes', async () => {
  const candidates = [
    {
      id: 'local',
      display_name: 'Local',
      remote_url: 'http://127.0.0.1:18806',
      expected_instance_id: 'local',
    },
    {
      id: 'remote',
      display_name: 'Remote',
      remote_url: 'http://192.0.2.9:8766',
      expected_instance_id: 'remote',
    },
  ];
  const failedRoutes = new Map();
  const fetchImpl = async () => {
    throw new Error('connect ECONNREFUSED');
  };
  const before = Date.now();

  await discoverHashiRemotes({
    candidates,
    sharedToken: 'test-shared-token',
    fetchImpl,
    failedRoutes,
  });

  const localRetryAt = failedRoutes.get('local|http://127.0.0.1:18806');
  const remoteRetryAt = failedRoutes.get('remote|http://192.0.2.9:8766');
  assert.ok(localRetryAt, 'the local route is benched');
  assert.ok(remoteRetryAt, 'the non-local route is benched');
  assert.ok(localRetryAt - before <= 6_000, 'a local route comes back within seconds');
  assert.ok(remoteRetryAt - before >= 100_000, 'a non-local route keeps the longer backoff');
});

test('discovery defaults to one bounded five-second candidate deadline', async () => {
  const result = await discoverHashiRemotes({
    candidates: [{
      id: 'hashi4',
      display_name: 'HASHI4',
      remote_url: 'http://192.0.2.4:8771',
      expected_instance_id: 'hashi4',
    }],
    sharedToken: 'test-shared-token',
    fetchImpl: async () => new Response(JSON.stringify({
      ok: true,
      gateway: 'workbench_v1',
      instance: { instance_id: 'HASHI4' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });

  assert.equal(result.statuses[0].timeout_ms, 5_000);
  assert.equal(result.statuses[0].gateway_status, 'ready');
});

test('discovery deadline stays independent from the normal gateway request timeout', async () => {
  const result = await discoverConfiguredHashiRemotes({
    env: {
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
      HASHI_WORKBENCH_DISCOVERY_TIMEOUT_MS: '5000',
      HASHI_WORKBENCH_REMOTE_TIMEOUT_MS: '45000',
    },
    sharedToken: 'test-shared-token',
    directoryConnections: [{
      id: 'intel',
      display_name: 'Intel',
      remote_url: 'http://192.0.2.6:8766',
    }],
    includeConfiguredCandidates: false,
    fetchImpl: async () => new Response(JSON.stringify({
      ok: true,
      gateway: 'workbench_v1',
      instance: { instance_id: 'INTEL' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });

  assert.equal(result.statuses[0].timeout_ms, 5_000);
});

test('identity mismatch is rejected even when authentication succeeds', async () => {
  const result = await discoverHashiRemotes({
    candidates: [{
      id: 'hashi2',
      display_name: 'HASHI2',
      remote_url: 'http://127.0.0.1:8767',
      expected_instance_id: 'hashi2',
    }],
    sharedToken: 'test-shared-token',
    fetchImpl: async () => new Response(JSON.stringify({
      ok: true,
      gateway: 'workbench_v1',
      instance: { instance_id: 'HASHI1' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });

  assert.deepEqual(result.connections, []);
  assert.equal(result.active_connection, '');
});

test('discovery fails closed when no shared token is configured', async () => {
  await assert.rejects(
    discoverHashiRemotes({ candidates: [], sharedToken: '' }),
    /shared token is required/iu,
  );
});

test('configured discovery expands a verified Remote into its trusted peer directory', async (t) => {
  const root = temporaryDirectory(t);
  const registryPath = path.join(root, 'remote_live_endpoints.json');
  fs.writeFileSync(registryPath, JSON.stringify({
    endpoints: {
      'workbench-debug': {
        instance_id: 'WORKBENCH-DEBUG',
        display_name: 'Workbench Debug',
        host: '127.0.0.1',
        remote_port: 8770,
      },
      hashi4: {
        instance_id: 'HASHI4',
        display_name: 'Fourth',
        host: '127.0.0.1',
        remote_port: 8771,
      },
    },
  }));
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push(url);
    assert.equal(init.headers['X-Hashi-From-Instance'], 'WORKBENCH');
    assert.ok(init.headers['X-Hashi-Digest']);
    const parsed = new URL(url);
    if (parsed.pathname === '/peers') {
      assert.equal(parsed.origin, 'http://127.0.0.1:8770');
      return new Response(JSON.stringify({
        ok: true,
        peers: [
          {
            instance_id: 'INTEL',
            display_name: 'Intel',
            host: '192.0.2.6',
            port: 8766,
          },
          {
            instance_id: 'SAMANTHA-ENGINEERING',
            display_name: 'Samantha Engineering',
            host: '192.0.2.65',
            port: 18_920,
          },
        ],
        count: 2,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (parsed.pathname === '/workbench/v1/status') {
      const identities = new Map([
        ['http://127.0.0.1:8770', ['WORKBENCH-DEBUG', 'Workbench Debug']],
        ['http://127.0.0.1:8771', ['HASHI4', 'Fourth']],
        ['http://192.0.2.6:8766', ['INTEL', 'Intel']],
        ['http://192.0.2.65:18920', ['SAMANTHA-ENGINEERING', 'Samantha Engineering']],
      ]);
      const [instanceId, displayName] = identities.get(parsed.origin) || [];
      if (!instanceId) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify({
        ok: true,
        gateway: 'workbench_v1',
        instance: { instance_id: instanceId, display_name: displayName },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };

  const result = await discoverConfiguredHashiRemotes({
    env: {
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: registryPath,
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    sharedToken: 'test-shared-token',
    fetchImpl,
  });

  assert.equal(result.active_connection, 'hashi4');
  assert.deepEqual(result.connections, [
    {
      id: 'workbench-debug',
      display_name: 'Workbench Debug',
      remote_url: 'http://127.0.0.1:8770',
      enabled: true,
    },
    {
      id: 'hashi4',
      display_name: 'Fourth',
      remote_url: 'http://127.0.0.1:8771',
      enabled: true,
    },
    {
      id: 'intel',
      display_name: 'Intel',
      remote_url: 'http://192.0.2.6:8766',
      enabled: true,
    },
    {
      id: 'samantha-engineering',
      display_name: 'Samantha Engineering',
      remote_url: 'http://192.0.2.65:18920',
      enabled: true,
    },
  ]);
  assert.equal(requests.includes('http://127.0.0.1:8766/workbench/v1/status'), false);
  assert.equal(JSON.stringify(result).includes('test-shared-token'), false);
});

test('continuous discovery reauthenticates a saved Remote before using its refreshed peer directory', async () => {
  const requests = [];
  const result = await discoverConfiguredHashiRemotes({
    env: {
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    sharedToken: 'test-shared-token',
    directoryConnections: [{
      id: 'hashi4',
      display_name: 'Fourth',
      remote_url: 'http://192.0.2.4:8771',
      enabled: true,
    }],
    fetchImpl: async (url) => {
      requests.push(url);
      if (url === 'http://192.0.2.4:8771/peers') {
        return new Response(JSON.stringify({
          ok: true,
          peers: [{
            instance_id: 'INTEL',
            display_name: 'Intel',
            host: '192.0.2.6',
            port: 8766,
          }],
          count: 1,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === 'http://192.0.2.4:8771/workbench/v1/status') {
        return new Response(JSON.stringify({
          ok: true,
          gateway: 'workbench_v1',
          instance: { instance_id: 'HASHI4', display_name: 'Fourth' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        ok: true,
        gateway: 'workbench_v1',
        instance: { instance_id: 'INTEL', display_name: 'Intel' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  assert.deepEqual(requests, [
    'http://192.0.2.4:8771/workbench/v1/status',
    'http://192.0.2.4:8771/peers',
    'http://192.0.2.6:8766/workbench/v1/status',
  ]);
  assert.deepEqual(result.connections.map(({ id }) => id), ['hashi4', 'intel']);
});

test('a rejected peer-directory credential is isolated from other verified sources', async () => {
  const requests = [];
  const result = await discoverConfiguredHashiRemotes({
    env: {
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    sharedToken: 'test-shared-token',
    directoryConnections: [
      { id: 'hashi4', display_name: 'Fourth', remote_url: 'http://192.0.2.4:8771', enabled: true },
      { id: 'hashi5', display_name: 'Fifth', remote_url: 'http://192.0.2.5:8772', enabled: true },
    ],
    fetchImpl: async (url) => {
      requests.push(url);
      if (url === 'http://192.0.2.4:8771/peers') {
        return Response.json({ ok: false }, { status: 401 });
      }
      if (url === 'http://192.0.2.5:8772/peers') {
        return Response.json({
          ok: true,
          peers: [{ instance_id: 'INTEL', display_name: 'Intel', host: '192.0.2.6', port: 8766 }],
        });
      }
      const identity = new URL(url).hostname === '192.0.2.4' ? 'HASHI4'
        : new URL(url).hostname === '192.0.2.5' ? 'HASHI5' : 'INTEL';
      return Response.json({ ok: true, gateway: 'workbench_v1', instance: { instance_id: identity } });
    },
  });

  assert.deepEqual(result.connections.map(({ id }) => id), ['hashi4', 'hashi5', 'intel']);
  assert.equal(requests.filter((url) => url.endsWith('/peers')).length, 2);
});

test('a slow peer-directory source cannot consume the healthy source budget', async () => {
  const requests = [];
  const started = Date.now();
  const result = await discoverConfiguredHashiRemotes({
    env: {
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    sharedToken: 'test-shared-token',
    timeoutMs: 240,
    directoryConnections: [
      { id: 'hashi4', display_name: 'Fourth', remote_url: 'http://192.0.2.4:8771', enabled: true },
      { id: 'hashi5', display_name: 'Fifth', remote_url: 'http://192.0.2.5:8772', enabled: true },
    ],
    fetchImpl: async (url, init) => {
      requests.push(url);
      if (url === 'http://192.0.2.4:8771/peers') {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve(Response.json({ ok: false }, { status: 504 })), 1000);
          init.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(init.signal.reason);
          }, { once: true });
        });
      }
      if (url === 'http://192.0.2.5:8772/peers') {
        return Response.json({
          ok: true,
          peers: [{ instance_id: 'INTEL', display_name: 'Intel', host: '192.0.2.6', port: 8766 }],
        });
      }
      const identity = new URL(url).hostname === '192.0.2.4' ? 'HASHI4'
        : new URL(url).hostname === '192.0.2.5' ? 'HASHI5' : 'INTEL';
      return Response.json({ ok: true, gateway: 'workbench_v1', instance: { instance_id: identity } });
    },
  });

  assert.deepEqual(result.connections.map(({ id }) => id), ['hashi4', 'hashi5', 'intel']);
  assert.equal(requests.filter((url) => url.endsWith('/peers')).length, 2);
  assert.ok(Date.now() - started < 400);
});

test('an unverified saved Remote is never used as a peer directory', async () => {
  const requests = [];
  const result = await discoverConfiguredHashiRemotes({
    env: {
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    sharedToken: 'test-shared-token',
    directoryConnections: [{
      id: 'hashi4',
      display_name: 'Fourth',
      remote_url: 'http://192.0.2.4:8771',
      enabled: true,
    }],
    fetchImpl: async (url) => {
      requests.push(url);
      return new Response(JSON.stringify({
        ok: true,
        peers: [{ instance_id: 'INTEL', host: '192.0.2.6', port: 8766 }],
        count: 1,
        trusted_view: false,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  assert.deepEqual(requests, [
    'http://192.0.2.4:8771/workbench/v1/status',
    'http://192.0.2.4:8771/health',
  ]);
  assert.deepEqual(result.connections, []);
});

test('continuous discovery keeps a reauthenticated route and replaces only a failed saved address', async () => {
  const result = await discoverConfiguredHashiRemotes({
    env: {
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    sharedToken: 'test-shared-token',
    directoryConnections: [
      {
        id: 'hashi4',
        display_name: 'Fourth',
        remote_url: 'http://127.0.0.1:8771',
        enabled: true,
      },
      {
        id: 'hashi3',
        display_name: 'Third old',
        remote_url: 'http://127.0.0.1:8769',
        enabled: true,
      },
    ],
    fetchImpl: async (url) => {
      if (url === 'http://127.0.0.1:8771/workbench/v1/status') {
        return new Response(JSON.stringify({
          ok: true,
          gateway: 'workbench_v1',
          instance: { instance_id: 'HASHI4', display_name: 'Fourth' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === 'http://127.0.0.1:8771/peers') {
        return new Response(JSON.stringify({
          ok: true,
          peers: [
            { instance_id: 'HASHI4', display_name: 'Fourth LAN', host: '192.0.2.4', port: 8771 },
            { instance_id: 'HASHI3', display_name: 'Third refreshed', host: '192.0.2.3', port: 8769 },
          ],
          count: 2,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === 'http://192.0.2.4:8771/workbench/v1/status') {
        return new Response(JSON.stringify({
          ok: true,
          gateway: 'workbench_v1',
          instance: { instance_id: 'HASHI4', display_name: 'Fourth LAN' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === 'http://192.0.2.3:8769/workbench/v1/status') {
        return new Response(JSON.stringify({
          ok: true,
          gateway: 'workbench_v1',
          instance: { instance_id: 'HASHI3', display_name: 'Third refreshed' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error('saved route unavailable');
    },
  });

  assert.deepEqual(result.connections, [
    {
      id: 'hashi4',
      display_name: 'Fourth',
      remote_url: 'http://127.0.0.1:8771',
      enabled: true,
    },
    {
      id: 'hashi3',
      display_name: 'Third refreshed',
      remote_url: 'http://192.0.2.3:8769',
      enabled: true,
    },
  ]);
});

test('a health-only saved route gives way to an authenticated advertised gateway route', async () => {
  const result = await discoverConfiguredHashiRemotes({
    env: {
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    sharedToken: 'test-shared-token',
    directoryConnections: [{ id: 'hashi4', display_name: 'Fourth', remote_url: 'http://192.0.2.4:8771' }],
    advertisedRemotes: [{ instance_id: 'hashi4', port: 8771, hosts: ['192.0.2.44'] }],
    includeConfiguredCandidates: false,
    fetchImpl: async (url) => {
      if (url === 'http://192.0.2.4:8771/health') {
        return new Response(JSON.stringify({ ok: true, trusted_view: true,
          instance: { instance_id: 'HASHI4' } }), { status: 200 });
      }
      if (url === 'http://192.0.2.44:8771/workbench/v1/status') {
        return new Response(JSON.stringify({ ok: true, gateway: 'workbench_v1',
          instance: { instance_id: 'HASHI4' } }), { status: 200 });
      }
      if (url === 'http://192.0.2.44:8771/peers') {
        return new Response(JSON.stringify({ ok: true, peers: [] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
  });
  assert.equal(result.connections[0].remote_url, 'http://192.0.2.44:8771');
  assert.equal(result.connections[0].enabled, true);
});

test('authentication and identity failures are final for one candidate', async () => {
  for (const [status, body] of [
    [401, { ok: false }],
    [200, { ok: true, gateway: 'workbench_v1', instance: { instance_id: 'OTHER' } }],
  ]) {
    const requests = [];
    const result = await discoverHashiRemotes({
      candidates: [{
        id: 'hashi4', expected_instance_id: 'hashi4', display_name: 'Fourth',
        remote_url: 'http://192.0.2.4:8771',
      }],
      sharedToken: 'test-shared-token',
      timeoutMs: 100,
      fetchImpl: async (url) => {
        requests.push(url);
        return Response.json(body, { status });
      },
    });
    assert.deepEqual(requests, ['http://192.0.2.4:8771/workbench/v1/status']);
    assert.equal(result.connections.length, 0);
  }
});

test('status and health share one candidate deadline', async (t) => {
  const originalNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  t.after(() => { Date.now = originalNow; });
  const requests = [];
  const result = await discoverHashiRemotes({
    candidates: [{
      id: 'hashi7', expected_instance_id: 'hashi7', display_name: 'Seventh',
      remote_url: 'http://192.0.2.7:8774',
    }],
    sharedToken: 'test-shared-token',
    timeoutMs: 100,
    fetchImpl: async (url) => {
      requests.push(url);
      now += 100;
      const error = new Error('deadline exceeded');
      error.name = 'TimeoutError';
      throw error;
    },
  });
  assert.deepEqual(requests, ['http://192.0.2.7:8774/workbench/v1/status']);
  assert.equal(result.statuses[0].gateway_status, 'timeout');
  assert.equal(result.statuses[0].latency_ms, 100);
});

test('authentication failures use one request and a bounded permanent-failure cooldown', async () => {
  const candidate = {
    id: 'hashi4', expected_instance_id: 'hashi4', display_name: 'Fourth',
    remote_url: 'http://192.0.2.4:8771',
  };
  const failedRoutes = new Map();
  let requests = 0;
  const fetchImpl = async () => {
    requests += 1;
    return Response.json({ ok: false }, { status: 401 });
  };
  const started = Date.now();

  await discoverHashiRemotes({
    candidates: [candidate], sharedToken: 'test-shared-token', fetchImpl, failedRoutes,
  });
  assert.equal(requests, 1);
  assert.equal(failedRoutes.size, 1);
  assert.ok([...failedRoutes.values()][0] >= started + 299_000);

  await discoverHashiRemotes({
    candidates: [candidate], sharedToken: 'test-shared-token', fetchImpl, failedRoutes,
  });
  assert.equal(requests, 1, 'the unchanged rejected credential must not be retried during cooldown');

  failedRoutes.clear();
  await discoverHashiRemotes({
    candidates: [candidate], sharedToken: 'rotated-test-token', fetchImpl, failedRoutes,
  });
  assert.equal(requests, 2, 'credential rotation may probe immediately');
});

test('a permanently offline local route backs off 5s, 15s, 30s and 60s instead of probing every few seconds', async () => {
  const route = 'hashi1|http://127.0.0.1:18806';
  const candidates = [{
    id: 'hashi1',
    display_name: 'HASHI1',
    remote_url: 'http://127.0.0.1:18806',
    expected_instance_id: 'hashi1',
  }];
  const failedRoutes = new Map();
  const failedRouteStreaks = new Map();
  let probes = 0;
  const fetchImpl = async () => {
    probes += 1;
    throw new Error('connect ECONNREFUSED 127.0.0.1:18806');
  };

  const delays = [];
  const probesPerPass = [];
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const before = Date.now();
    const probesBefore = probes;
    await discoverHashiRemotes({
      candidates, sharedToken: 'test-shared-token', fetchImpl, failedRoutes, failedRouteStreaks,
    });
    delays.push(failedRoutes.get(route) - before);
    probesPerPass.push(probes - probesBefore);
    assert.equal(failedRouteStreaks.get(route), attempt, `attempt ${attempt} is counted`);
    // Expire the cooldown so the next pass probes again; the streak must survive.
    failedRoutes.delete(route);
  }

  const expected = [5_000, 15_000, 30_000, 60_000, 60_000];
  delays.forEach((delay, index) => {
    assert.ok(delay >= expected[index] - 250 && delay <= expected[index] + 3_000,
      `attempt ${index + 1} waits ~${expected[index]}ms, got ${delay}ms`);
  });
  assert.equal(probesPerPass.every((count) => count > 0), true, 'each pass really contacted the route');

  // Inside the cooldown an automatic pass does not touch the network.
  failedRoutes.set(route, Date.now() + 60_000);
  const beforeCooldown = probes;
  const skipped = await discoverHashiRemotes({
    candidates, sharedToken: 'test-shared-token', fetchImpl, failedRoutes, failedRouteStreaks,
  });
  assert.equal(probes, beforeCooldown, 'a cooled-down route is not probed again');
  assert.equal(skipped.statuses[0].reason_code, 'retry_cooldown_active');
  assert.equal(skipped.statuses[0].gateway_status, 'retrying');

  // A manual recheck bypasses the cooldown for its own route only.
  await discoverHashiRemotes({
    candidates,
    sharedToken: 'test-shared-token',
    fetchImpl,
    failedRoutes,
    failedRouteStreaks,
    manualProbeRoutes: new Set([route]),
  });
  assert.ok(probes > beforeCooldown, 'a manual recheck probes immediately');
});

test('a local route that answers again resets the backoff ladder', async () => {
  const route = 'hashi1|http://127.0.0.1:18806';
  const candidates = [{
    id: 'hashi1',
    display_name: 'HASHI1',
    remote_url: 'http://127.0.0.1:18806',
    expected_instance_id: 'hashi1',
  }];
  const failedRoutes = new Map();
  const failedRouteStreaks = new Map();
  let healthy = false;
  const fetchImpl = async (url) => {
    if (!healthy) throw new Error('connect ECONNREFUSED 127.0.0.1:18806');
    if (url.endsWith('/workbench/v1/status')) {
      return new Response(JSON.stringify({
        ok: true,
        gateway: 'workbench_v1',
        instance: { instance_id: 'HASHI1', display_name: 'HASHI1' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      ok: true,
      trusted_view: true,
      instance: { instance_id: 'HASHI1', display_name: 'HASHI1' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await discoverHashiRemotes({
      candidates, sharedToken: 'test-shared-token', fetchImpl, failedRoutes, failedRouteStreaks,
    });
    failedRoutes.delete(route);
  }
  assert.equal(failedRouteStreaks.get(route), 3);

  healthy = true;
  const recovered = await discoverHashiRemotes({
    candidates, sharedToken: 'test-shared-token', fetchImpl, failedRoutes, failedRouteStreaks,
  });
  assert.equal(recovered.connections[0]?.enabled, true);
  assert.equal(failedRoutes.has(route), false, 'a recovered route is not benched');
  assert.equal(failedRouteStreaks.has(route), false, 'the failure streak is forgotten');

  // The next failure starts again at the bottom of the ladder.
  healthy = false;
  const before = Date.now();
  await discoverHashiRemotes({
    candidates, sharedToken: 'test-shared-token', fetchImpl, failedRoutes, failedRouteStreaks,
  });
  assert.equal(failedRouteStreaks.get(route), 1);
  assert.ok(failedRoutes.get(route) - before <= 8_000, 'backoff restarted from ~5s');
});

test('an ignored connection is never probed, even when it is advertised again', async () => {
  const probed = [];
  const result = await discoverConfiguredHashiRemotes({
    env: {
      HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES: '',
      HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS: '',
    },
    sharedToken: 'test-shared-token',
    directoryConnections: [
      { id: 'hashi1', display_name: 'One', remote_url: 'http://192.0.2.1:8766' },
      { id: 'hashi3', display_name: 'Three', remote_url: 'http://192.0.2.3:8768', enabled: false },
    ],
    // The ignored instance keeps its saved entry but must never be contacted.
    suppressedInstanceIds: ['hashi3'],
    advertisedRemotes: [
      { instance_id: 'HASHI3', display_name: 'Three', hosts: ['192.0.2.3'], port: 8768 },
    ],
    includeConfiguredCandidates: false,
    includePeerCandidates: false,
    fetchImpl: async (url) => {
      probed.push(String(url));
      return new Response(JSON.stringify({
        ok: true,
        gateway: 'workbench_v1',
        instance: { instance_id: 'HASHI1' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  assert.equal(probed.some((url) => url.includes('192.0.2.3')), false, 'ignored route was contacted');
  assert.deepEqual(result.connections.map(({ id }) => id), ['hashi1']);
});

function tlsShapedError(code, message) {
  const error = new TypeError('fetch failed');
  error.cause = Object.assign(new Error(message), { code });
  return error;
}

test('an mDNS transport hint selects https and leaves the plaintext default intact', () => {
  const secure = collectHashiBroadcastCandidates([
    {
      instance_id: 'LAB', display_name: 'LAB', hosts: ['hashi-lab.local'], port: 8788, tls: true,
    },
  ]);
  assert.deepEqual(secure.map(({ remote_url: url, expected_tls: tls }) => ({ url, tls })), [
    { url: 'https://hashi-lab.local:8788', tls: true },
  ]);

  const plain = collectHashiBroadcastCandidates([
    {
      instance_id: 'LAB', display_name: 'LAB', hosts: ['hashi-lab.local'], port: 8788, tls: false,
    },
  ]);
  assert.equal(plain[0].remote_url, 'http://hashi-lab.local:8788');
  assert.equal(plain[0].expected_tls, false);

  // No hint: the candidate keeps the historic shape and plaintext probe.
  const silent = collectHashiBroadcastCandidates([
    { instance_id: 'LAB', display_name: 'LAB', hosts: ['hashi-lab.local'], port: 8788 },
  ]);
  assert.equal(silent[0].remote_url, 'http://hashi-lab.local:8788');
  assert.equal(Object.hasOwn(silent[0], 'expected_tls'), false);
});

test('a trusted peer transport hint selects https without touching other peers', () => {
  const candidates = collectHashiPeerCandidates([
    { instance_id: 'LAB', display_name: 'LAB', host: '192.0.2.80', port: 8788, use_tls: true },
    { instance_id: 'INTEL', display_name: 'Intel', host: '192.0.2.81', port: 8788 },
  ]);
  assert.deepEqual(candidates.map(({ remote_url: url }) => url), [
    'https://192.0.2.80:8788',
    'http://192.0.2.81:8788',
  ]);
});

test('a transport mismatch reports remote_tls_mismatch instead of a generic failure', async () => {
  const result = await discoverHashiRemotes({
    candidates: [{
      id: 'lab',
      display_name: 'LAB',
      remote_url: 'https://192.0.2.80:8788',
      expected_instance_id: 'lab',
      expected_tls: true,
    }],
    sharedToken: 'test-shared-token',
    fetchImpl: async () => { throw tlsShapedError('EPROTO', 'wrong version number'); },
  });
  assert.deepEqual(result.statuses.map(({ reason_code: code }) => code), ['remote_tls_mismatch']);
  assert.deepEqual(result.connections, []);
});

test('an untrusted Remote certificate reports remote_tls_untrusted', async () => {
  const result = await discoverHashiRemotes({
    candidates: [{
      id: 'lab',
      display_name: 'LAB',
      remote_url: 'https://192.0.2.80:8788',
      expected_instance_id: 'lab',
      expected_tls: true,
    }],
    sharedToken: 'test-shared-token',
    fetchImpl: async () => { throw tlsShapedError('DEPTH_ZERO_SELF_SIGNED_CERT', 'self signed certificate'); },
  });
  assert.deepEqual(result.statuses.map(({ reason_code: code }) => code), ['remote_tls_untrusted']);
});

test('an ordinary connection failure keeps its generic reason code', async () => {
  const result = await discoverHashiRemotes({
    candidates: [{
      id: 'lab',
      display_name: 'LAB',
      remote_url: 'http://192.0.2.80:8788',
      expected_instance_id: 'lab',
    }],
    sharedToken: 'test-shared-token',
    fetchImpl: async () => { throw tlsShapedError('ECONNREFUSED', 'connect ECONNREFUSED'); },
  });
  assert.deepEqual(result.statuses.map(({ reason_code: code }) => code), ['remote_connection_failed']);
});
