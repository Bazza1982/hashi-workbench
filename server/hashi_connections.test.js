import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import http from 'node:http';

import { buildHashiAuthHeaders } from './hashi_gateway_auth.js';
import {
  HASHI_GATEWAY_BUDGET_HEADER,
  HashiConnectionError,
  HashiConnectionRegistry,
  HashiGatewayClient,
} from './hashi_connections.js';

function fixture(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-connections-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(root, 'connections.json');
  return {
    root,
    configPath,
    registry: new HashiConnectionRegistry({ env, configPath, stateDir: root }),
  };
}

test('unreadable optional HASHI credentials do not block local state or use a fallback identity', t => {
  const env={}; const {root,registry}=fixture(t,env);
  const broken=path.join(root,'broken.json'),fallback=path.join(root,'fallback.json');
  fs.writeFileSync(broken,'not json');
  fs.writeFileSync(fallback,JSON.stringify({hashi_remote_shared_token:'must-not-be-used'}));
  env.HASHI_WORKBENCH_SECRETS_FILE=broken; env.HASHI_SECRETS_FILE=fallback;
  assert.equal(registry.sharedToken(),'');
  assert.equal(registry.publicState().shared_token_configured,false);
  assert.equal(fs.readFileSync(broken,'utf8'),'not json');
});

test('a widened call declares its deadline to the Remote, a default call does not', async (t) => {
  const { registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'synthetic-budget-token' });
  registry.create({ id: 'slow', display_name: 'SLOW', remote_url: 'http://127.0.0.1:8768' });
  const declarations = [];
  const client = new HashiGatewayClient({
    registry,
    timeoutMs: 30_000,
    fetchImpl: async (target, options) => {
      declarations.push(options.headers[HASHI_GATEWAY_BUDGET_HEADER] ?? null);
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  await client.request('/api/admin/command', { method: 'POST', body: '{}' }, 'slow');
  await client.request('/api/admin/command', { method: 'POST', body: '{}', timeoutMs: 120_000 }, 'slow');
  await client.request('/api/admin/command', { method: 'POST', body: '{}', timeoutMs: 999_999 }, 'slow');
  await client.request('/api/admin/command', { method: 'POST', body: '{}', timeoutMs: 10 }, 'slow');

  assert.deepEqual(declarations, [null, '120000', '120000', '1000']);
});

test('one request can widen the gateway deadline without moving the connection default', async (t) => {
  const { registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'synthetic-deadline-token' });
  registry.create({ id: 'slow', display_name: 'SLOW', remote_url: 'http://127.0.0.1:8769' });
  const client = new HashiGatewayClient({
    registry,
    timeoutMs: 30_000,
    fetchImpl: (target, options) => new Promise((resolve, reject) => {
      const abort = () => {
        const error = new Error('aborted');
        error.name = 'TimeoutError';
        reject(error);
      };
      if (options.signal.aborted) { abort(); return; }
      options.signal.addEventListener('abort', abort, { once: true });
    }),
  });

  // The override is bounded exactly like the configured budget.
  assert.equal(client._deadlineMs({}), 30_000);
  assert.equal(client._deadlineMs({ timeoutMs: 120_000 }), 120_000);
  assert.equal(client._deadlineMs({ timeoutMs: 999_999 }), 120_000, 'the ceiling still applies');
  assert.equal(client._deadlineMs({ timeoutMs: 10 }), 1_000, 'the floor still applies');
  assert.equal(client._deadlineMs({ timeoutMs: 'nonsense' }), 30_000);

  // ...and it is the deadline the request actually runs against.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  let plainCode = 'pending';
  let wideCode = 'pending';
  const plain = client.request('/api/admin/command', { method: 'POST', body: '{}' }, 'slow')
    .catch((error) => { plainCode = error.code; });
  const wide = client.request('/api/admin/command', { method: 'POST', body: '{}', timeoutMs: 120_000 }, 'slow')
    .catch((error) => { wideCode = error.code; });
  await settle();
  await settle();
  assert.deepEqual([plainCode, wideCode], ['pending', 'pending'], 'the deadline is not fired early');
  t.mock.timers.tick(29_000);
  await settle();
  assert.deepEqual([plainCode, wideCode], ['pending', 'pending'], 'both requests are still inside their budget');
  t.mock.timers.tick(1_001);
  await settle();
  assert.deepEqual([plainCode, wideCode], ['hashi_gateway_timeout', 'pending'],
    'the default call expires while the widened one waits');
  t.mock.timers.tick(90_000);
  await settle();
  assert.deepEqual([plainCode, wideCode], ['hashi_gateway_timeout', 'hashi_gateway_timeout']);
  await Promise.all([plain, wide]);
});

test('gateway probe distinguishes an offline Workbench from an older unknown status', async (t) => {
  const { registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'synthetic-probe-token' });
  registry.create({ id: 'intel', display_name: 'INTEL', remote_url: 'http://127.0.0.1:8769' });
  let includeStatus = true;
  const client = new HashiGatewayClient({
    registry,
    fetchImpl: async () => new Response(JSON.stringify({
      ok: true,
      instance: { instance_id: 'INTEL' },
      ...(includeStatus ? { workbench_online: false } : {}),
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });

  assert.equal((await client.probe('intel')).workbench_online, false);
  includeStatus = false;
  assert.equal((await client.probe('intel')).workbench_online, null);
});

test('avatar identity uses authenticated instance facts, rejects failed probes and survives changed addresses', async t => {
  const { registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'synthetic-avatar-token' });
  registry.create({ id: 'alias', display_name: 'Alias', remote_url: 'http://127.0.0.1:8769' });
  let failed = true, reads = 0;
  const client = new HashiGatewayClient({ registry, fetchImpl: async (target, options) => {
    reads++; assert.equal(options.headers['X-Hashi-Auth-Scheme'] || options.headers['x-hashi-auth-scheme'], 'hashi-shared-hmac-v1');
    assert.match(target, /\/workbench\/v1\/status$/);
    return new Response(JSON.stringify(failed ? { ok: false } : { ok: true, instance: { instance_id: 'HASHI3' } }),
      { status: failed ? 401 : 200 });
  } });
  await assert.rejects(client.verifiedInstanceId('alias'), { code: 'hashi_instance_identity_unavailable' });
  failed = false;
  assert.deepEqual(await Promise.all([client.verifiedInstanceId('alias'), client.verifiedInstanceId('alias')]), ['hashi3', 'hashi3']);
  assert.equal(reads, 2, 'An authentication failure is not cached; concurrent verified reads coalesce');
  registry.update('alias', { remote_url: 'http://localhost:8769' });
  assert.equal(await client.verifiedInstanceId('alias'), 'hashi3'); assert.equal(reads, 3);
});

test('last verified identity stays observable during refresh failures and only changes after verification', async t => {
  const { registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'synthetic-stable-identity-token' });
  registry.create({ id: 'route', display_name: 'Route', remote_url: 'http://127.0.0.1:8770' });
  let instanceId = 'HASHI4';
  let fail = false;
  let hold = null;
  const client = new HashiGatewayClient({
    registry,
    fetchImpl: async () => {
      if (hold) await hold.promise;
      if (fail) return new Response(JSON.stringify({ ok: false }), { status: 503 });
      return new Response(JSON.stringify({ ok: true, instance: { instance_id: instanceId } }), { status: 200 });
    },
  });

  assert.equal(await client.verifiedInstanceId('route'), 'hashi4');
  assert.equal(client.observedInstanceId('route'), 'hashi4');

  const record = [...client.identityReads.values()][0];
  record.expires = 0;
  let release;
  hold = { promise: new Promise(resolve => { release = resolve; }) };
  const refreshing = client.verifiedInstanceId('route');
  assert.equal(
    client.observedInstanceId('route'),
    'hashi4',
    'runtime observers retain the authenticated identity while revalidation is pending',
  );
  release();
  await refreshing;

  hold = null;
  fail = true;
  [...client.identityReads.values()][0].expires = 0;
  await assert.rejects(client.verifiedInstanceId('route'), { code: 'hashi_instance_identity_unavailable' });
  assert.equal(client.observedInstanceId('route'), 'hashi4', 'a transient probe failure cannot erase identity');

  fail = false;
  instanceId = 'HASHI5';
  await client.verifiedInstanceId('route', { force: true });
  assert.equal(client.observedInstanceId('route'), 'hashi5', 'a verified instance change replaces identity');
});

test('signed gateway requests never follow redirects to an unverified destination', async (t) => {
  let leakedRequests = 0;
  const target = http.createServer((_req, res) => { leakedRequests += 1; res.end('{}'); });
  const redirect = http.createServer((_req, res) => {
    res.writeHead(307, { Location: `http://127.0.0.1:${target.address().port}/unverified` });
    res.end();
  });
  for (const server of [target, redirect]) {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  }
  const { registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'synthetic-audit-test-token' });
  registry.create({ id: 'hashi1', display_name: 'Synthetic', remote_url: `http://127.0.0.1:${redirect.address().port}` });
  const client = new HashiGatewayClient({ registry });
  await assert.rejects(client.request('/api/health'));
  assert.equal(leakedRequests, 0);
});

test('connection registry is offline by default and stores no shared token', (t) => {
  const { configPath, registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'do-not-persist' });

  assert.deepEqual(registry.publicState(), {
    schema_version: 1,
    mode: 'offline',
    active_connection: null,
    shared_token_configured: true,
    connections: [],
  });

  registry.create({ id: 'hashi1', display_name: 'HASHI 1', remote_url: 'http://127.0.0.1:8766/' });
  const stored = fs.readFileSync(configPath, 'utf8');
  assert.match(stored, /"remote_url": "http:\/\/127\.0\.0\.1:8766"/u);
  assert.doesNotMatch(stored, /do-not-persist/u);
  if (process.platform !== 'win32') assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);
});

test('connections can be independently selected, disabled, replaced, and removed', (t) => {
  const { registry } = fixture(t);
  registry.create({ id: 'hashi1', display_name: 'One', remote_url: 'http://127.0.0.1:8766' });
  registry.create({ id: 'hashi2', display_name: 'Two', remote_url: 'http://192.168.1.20:8767' });

  assert.equal(registry.active().id, 'hashi1');
  assert.equal(registry.select('hashi2').id, 'hashi2');
  assert.equal(registry.active().id, 'hashi2');

  registry.update('hashi2', { enabled: false, remote_url: 'https://hashi2.local:9443' });
  assert.equal(registry.active().id, 'hashi1');
  assert.deepEqual(registry.get('hashi2'), {
    id: 'hashi2',
    display_name: 'Two',
    remote_url: 'https://hashi2.local:9443',
    enabled: false,
    last_seen_at: null,
    first_seen_at: registry.get('hashi2').first_seen_at,
  });
  assert.throws(() => registry.select('hashi2'), HashiConnectionError);
  assert.equal(registry.remove('hashi1').id, 'hashi1');
  assert.equal(registry.active(), null);
  assert.equal(registry.publicState().mode, 'offline');
});

test('selected backend survives a registry restart and overrides new discovery defaults', (t) => {
  const connections = [
    { id: 'hashi1', display_name: 'One', remote_url: 'http://127.0.0.1:8766' },
    { id: 'hashi2', display_name: 'Two', remote_url: 'http://127.0.0.1:8767' },
  ];
  const { root, configPath, registry } = fixture(t, {
    HASHI_WORKBENCH_CONNECTIONS_JSON: JSON.stringify({ active_connection: 'hashi1', connections }),
  });
  registry.select('hashi2');
  const restarted = new HashiConnectionRegistry({
    configPath,
    stateDir: root,
    env: {
      HASHI_WORKBENCH_CONNECTIONS_JSON: JSON.stringify({ active_connection: 'hashi1', connections }),
    },
  });
  assert.equal(restarted.active().id, 'hashi2');
  assert.deepEqual(restarted.list(), registry.list());
});

test('authenticated discovery prunes an absent selection and lets a recovered instance be selected', (t) => {
  const { registry, configPath, root } = fixture(t);
  registry.create({ id: 'hashi1', display_name: 'One', remote_url: 'http://127.0.0.1:8766' });
  registry.create({ id: 'hashi2', display_name: 'Two', remote_url: 'http://127.0.0.1:8767' });
  registry.select('hashi1');

  const changes = registry.reconcileDiscovered([
    { id: 'hashi1', display_name: 'One refreshed', remote_url: 'http://192.0.2.1:8766' },
    { id: 'hashi4', display_name: 'Four', remote_url: 'http://192.0.2.4:8771' },
  ], { pruneMissing: true });

  assert.deepEqual(changes.added, [{
    id: 'hashi4',
    display_name: 'Four',
    remote_url: 'http://192.0.2.4:8771',
    enabled: true,
    last_seen_at: null,
    first_seen_at: changes.added[0].first_seen_at,
  }]);
  assert.deepEqual(changes.updated, [{
    id: 'hashi1',
    display_name: 'One refreshed',
    remote_url: 'http://192.0.2.1:8766',
    enabled: true,
    last_seen_at: null,
    first_seen_at: changes.updated[0].first_seen_at,
  }]);
  assert.deepEqual(changes.removed.map(({ id }) => id), ['hashi2']);
  assert.equal(registry.active().id, 'hashi1');
  assert.equal(registry.get('hashi1').remote_url, 'http://192.0.2.1:8766');
  assert.equal(registry.get('hashi4').remote_url, 'http://192.0.2.4:8771');
  assert.throws(() => registry.get('hashi2'), /not found/iu);

  assert.deepEqual(registry.reconcileDiscovered(registry.list(), { pruneMissing: true }), {
    added: [],
    updated: [],
    removed: [],
  });
  const outage = registry.reconcileDiscovered([registry.get('hashi4')], { pruneMissing: true });
  assert.deepEqual(outage.removed.map(({ id }) => id), ['hashi1']);
  assert.throws(() => registry.get('hashi1'), /not found/iu);
  assert.equal(registry.active().id, 'hashi4');
  const reloaded = new HashiConnectionRegistry({ env: registry.env, configPath, stateDir: root });
  assert.equal(reloaded.active().id, 'hashi4');

  const recoveredRoute = { id: 'hashi1', display_name: 'One recovered', remote_url: 'http://192.0.2.1:8766' };
  const recovered = reloaded.reconcileDiscovered([reloaded.get('hashi4'), recoveredRoute], { pruneMissing: true });
  assert.deepEqual(recovered.added.map(({ id }) => id), ['hashi1']);
  assert.equal(reloaded.active().id, 'hashi4', 'discovery does not select a recovered instance');
  reloaded.select('hashi1');
  const afterSelection = new HashiConnectionRegistry({ env: registry.env, configPath, stateDir: root });
  assert.equal(afterSelection.active().id, 'hashi1');
  assert.equal(afterSelection.active().remote_url, recoveredRoute.remote_url);
});

test('shared token can be read from a HASHI secrets file and rotates without config changes', (t) => {
  const { root, registry } = fixture(t, {
    HASHI_WORKBENCH_SECRETS_FILE: '',
  });
  registry.env.HASHI_WORKBENCH_SECRETS_FILE = path.join(root, 'secrets.json');
  fs.writeFileSync(
    registry.env.HASHI_WORKBENCH_SECRETS_FILE,
    JSON.stringify({ hashi_remote_shared_token: 'first' }),
  );
  assert.equal(registry.sharedToken(), 'first');
  fs.writeFileSync(
    registry.env.HASHI_WORKBENCH_SECRETS_FILE,
    JSON.stringify({ hashi_remote_shared_token: 'second' }),
  );
  assert.equal(registry.sharedToken(), 'second');
});

test('gateway client sends the exact request body with HASHI HMAC headers', async (t) => {
  const { registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'shared-secret' });
  registry.create({ id: 'hashi1', display_name: 'One', remote_url: 'http://127.0.0.1:8766' });
  let captured;
  const client = new HashiGatewayClient({
    registry,
    fromInstance: 'workbench',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response('{"ok":true}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  const body = JSON.stringify({ agent: 'lily', text: 'hello' });

  const response = await client.request('/api/chat?z=2&a=hello+world', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });

  assert.equal(response.status, 200);
  assert.equal(captured.url, 'http://127.0.0.1:8766/workbench/v1/proxy/api/chat?z=2&a=hello+world');
  assert.equal(Buffer.from(captured.init.body).toString('utf8'), body);
  const headers = captured.init.headers;
  assert.equal(headers['X-Hashi-Auth-Scheme'], 'hashi-shared-hmac-v1');
  assert.equal(headers['X-Hashi-From-Instance'], 'WORKBENCH');
  const expected = buildHashiAuthHeaders({
    sharedToken: 'shared-secret',
    method: 'POST',
    target: '/workbench/v1/proxy/api/chat?z=2&a=hello+world',
    fromInstance: 'WORKBENCH',
    body,
    timestamp: Number(headers['X-Hashi-Timestamp']),
    nonce: headers['X-Hashi-Nonce'],
  });
  assert.equal(headers['X-Hashi-Digest'], expected['X-Hashi-Digest']);
});

test('gateway client preserves multipart bytes and generated boundary', async (t) => {
  const { registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'shared-secret' });
  registry.create({ id: 'hashi1', display_name: 'One', remote_url: 'http://127.0.0.1:8766' });
  let captured;
  const client = new HashiGatewayClient({
    registry,
    fetchImpl: async (_url, init) => {
      captured = init;
      return new Response('{}', { status: 200 });
    },
  });
  const form = new FormData();
  form.append('agent', 'lily');
  form.append('files', new Blob(['hello'], { type: 'text/plain' }), 'hello.txt');

  await client.request('/api/chat', { method: 'POST', body: form });

  assert.match(captured.headers['content-type'], /^multipart\/form-data; boundary=/u);
  const payload = Buffer.from(captured.body).toString('utf8');
  assert.match(payload, /name="agent"/u);
  assert.match(payload, /name="files"; filename="hello\.txt"/u);
  assert.match(payload, /hello/u);
});


test('probe distinguishes reachable credential rejection from transport failure without echoing secrets', async t => {
  const { registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'fixture-secret' });
  registry.create({ id: 'private-test', remote_url: 'http://127.0.0.1:8774' });
  let unavailable = false;
  const client = new HashiGatewayClient({ registry, fetchImpl: async () => {
    if (unavailable) throw new Error('connect refused');
    return new Response(JSON.stringify({ detail: 'untrusted fixture-secret', error_code: 'auth_failed' }), { status: 401 });
  } });
  const denied = await client.probe('private-test');
  assert.equal(denied.reachable, true); assert.equal(denied.authenticated, false);
  assert.equal(denied.failure_layer, 'remote_authentication');
  assert.match(denied.error, /private-test.*reachable.*authentication failed/);
  assert.doesNotMatch(denied.error, /fixture-secret|expired/);
  unavailable = true; const offline = await client.probe('private-test');
  assert.equal(offline.reachable, false); assert.equal(offline.failure_layer, 'transport');
});

test('discovery never re-enables a connection the user ignored', (t) => {
  const { registry } = fixture(t);
  registry.create({ id: 'hashi1', display_name: 'One', remote_url: 'http://127.0.0.1:8766' });
  registry.create({ id: 'hashi2', display_name: 'Two', remote_url: 'http://127.0.0.1:8767' });
  registry.update('hashi2', { enabled: false });

  // The ignored instance answers again on the next sweep.
  const changes = registry.reconcileDiscovered([
    { id: 'hashi1', display_name: 'One', remote_url: 'http://127.0.0.1:8766' },
    { id: 'hashi2', display_name: 'Two renamed', remote_url: 'http://127.0.0.1:8768' },
  ], { pruneMissing: false });

  assert.equal(registry.get('hashi2').enabled, false, 'an ignored instance stays ignored');
  // Observed facts still land; only the user's monitoring choice is preserved.
  assert.equal(registry.get('hashi2').display_name, 'Two renamed');
  assert.equal(registry.get('hashi2').remote_url, 'http://127.0.0.1:8768');
  assert.deepEqual(changes.updated.map(({ id, enabled }) => ({ id, enabled })), [
    { id: 'hashi2', enabled: false },
  ]);
  assert.equal(registry.active().id, 'hashi1');
});

test('one malformed saved connection cannot hide the healthy ones, and is still deletable', t => {
  const { configPath, root } = fixture(t);
  fs.writeFileSync(configPath, JSON.stringify({
    schema_version: 1,
    active_connection: 'one',
    connections: [
      { id: 'one', display_name: 'One', remote_url: 'http://127.0.0.1:8766' },
      { id: 'broken', display_name: 'Broken', remote_url: 'not a url' },
      { id: 'two', display_name: 'Two', remote_url: 'https://192.168.1.20:8767' },
      { id: 'two', display_name: 'Duplicate two', remote_url: 'https://192.168.1.21:8767' },
    ],
  }));
  const logged = [];
  const registry = new HashiConnectionRegistry({
    env: {}, configPath, stateDir: root, log: (event, payload) => logged.push([event, payload]),
  });

  // The two healthy connections survive the two bad ones, in file order.
  assert.deepEqual(registry.list().map(connection => connection.id), ['one', 'two']);
  assert.equal(registry.active().id, 'one');
  assert.deepEqual(
    registry.publicState().unusable_connections.map(item => [item.id, item.error_code]),
    [['broken', 'hashi_connection_url_invalid'], ['two', 'hashi_connection_duplicate']],
  );
  // Reported once, in one line, instead of failing the read or spamming per call.
  assert.deepEqual(logged.map(([event]) => event), ['hashi_connections_skipped_invalid']);
  assert.equal(logged[0][1].count, 2);
  registry.list(); registry.list();
  assert.equal(logged.length, 1);

  // A skipped entry still owns its id in the file: creating over it is refused
  // until it is deleted, so two records never silently share one id.
  assert.throws(() => registry.create({ id: 'broken', display_name: 'B', remote_url: 'http://127.0.0.1:9001' }), { code: 'hashi_connection_duplicate' });

  // The bad entry can now be deleted, and deleting it keeps every other record,
  // including the duplicate that the read had to skip.
  assert.equal(registry.remove('broken').id, 'broken');
  const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.deepEqual(saved.connections.map(connection => connection.id), ['one', 'two', 'two']);
  assert.equal(saved.active_connection, 'one');
  assert.deepEqual(registry.list().map(connection => connection.id), ['one', 'two']);

  assert.equal(registry.create({ id: 'three', display_name: 'Three', remote_url: 'http://127.0.0.1:9002' }).id, 'three');
  assert.deepEqual(registry.list().map(connection => connection.id), ['one', 'two', 'three']);
});

test('a broken record is deleted on its own and never takes the healthy row that shares its id', t => {
  const { configPath, root } = fixture(t);
  const write = connections => fs.writeFileSync(configPath, JSON.stringify({ schema_version: 1, active_connection: 'alpha', connections }));
  const healthy = { id: 'alpha', display_name: 'Alpha', remote_url: 'http://127.0.0.1:8771' };
  const duplicate = { id: 'alpha', display_name: 'Alpha again', remote_url: 'http://127.0.0.1:8772' };
  const broken = { id: 'alpha', display_name: 'Alpha broken', remote_url: 'not a url' };
  const beta = { id: 'beta', display_name: 'Beta', remote_url: 'http://127.0.0.1:8773' };
  const ids = () => JSON.parse(fs.readFileSync(configPath, 'utf8')).connections.map(connection => connection.id);

  // Healthy row first, duplicate second: only the duplicate is deleted.
  write([healthy, duplicate, beta]);
  const registry = new HashiConnectionRegistry({ env: {}, configPath, stateDir: root });
  assert.deepEqual(registry.list().map(connection => connection.id), ['alpha', 'beta']);
  assert.equal(registry.publicState().unusable_connections[0].error_code, 'hashi_connection_duplicate');
  assert.equal(registry.remove('alpha').unusable, true);
  const afterDuplicate = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.deepEqual(afterDuplicate.connections.map(connection => [connection.id, connection.remote_url]), [
    ['alpha', healthy.remote_url], ['beta', beta.remote_url],
  ]);
  // The active connection state belongs to the healthy row and survives the cleanup.
  assert.equal(afterDuplicate.active_connection, 'alpha');
  assert.deepEqual(registry.list().map(connection => connection.id), ['alpha', 'beta']);
  // The healthy connection itself is still deletable, as a second call.
  assert.equal(registry.remove('alpha').id, 'alpha');
  assert.deepEqual(ids(), ['beta']);
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).active_connection, 'beta');

  // Malformed row first, healthy row second: still the malformed one that goes.
  write([broken, healthy, beta]);
  const second = new HashiConnectionRegistry({ env: {}, configPath, stateDir: root });
  assert.deepEqual(second.list().map(connection => connection.id), ['alpha', 'beta']);
  assert.equal(second.publicState().unusable_connections[0].error_code, 'hashi_connection_url_invalid');
  second.remove('alpha');
  const afterBroken = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.deepEqual(afterBroken.connections.map(connection => [connection.id, connection.display_name]), [
    ['alpha', 'Alpha'], ['beta', 'Beta'],
  ]);
  assert.equal(afterBroken.active_connection, 'alpha');
});
