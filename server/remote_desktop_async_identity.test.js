import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { RemoteDesktopInstallation } from './remote_desktop_installation.js';

const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const local = { physical_host_id: 'a'.repeat(64), interactive_session_id: '1' };
const empty = () => ({ physical_host_id: '', interactive_session_id: '', path_namespace: 'unknown' });
const stateRoot = label => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wb-${label}-`));
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  return root;
};

const targetA = generation => ({ instance_id: 'hashi3', capability_id: 'cap-local',
  device_id: 'device-1', user_session_id: 'user-A', worker_generation: generation,
  physical_host_id: local.physical_host_id, interactive_session_id: local.interactive_session_id });

function makeInstallation({ root, hostIdentity, hostIdentityAsync, targetGenerator = () => [targetA('gen-1')] } = {}) {
  const connections = [{ id: 'bound', enabled: true, remote_url: 'http://bound' }];
  const registry = { list: () => connections, get: id => connections.find(item => item.id === id), active: () => connections[0] };
  const counters = { targets: 0, probes: 0 };
  const gateway = {
    probe: async id => { counters.probes++; return { online: true, authenticated: true, instance: { instance_id: 'hashi3' } }; },
    request: async (_route, init) => {
      const body = JSON.parse(init.body);
      if (body.operation !== 'targets') return json({ ok: true });
      counters.targets++;
      return json({ ok: true, targets: targetGenerator() });
    },
  };
  const installation = new RemoteDesktopInstallation({ platform: 'win32',
    hostIdentity, hostIdentityAsync, env: { HASHI_WORKBENCH_STATE_DIR: root }, registry, gateway });
  return { installation, counters };
}

test('targets requests inside the verification window never trigger another OS identity query', async t => {
  const root = stateRoot('async-window');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let asyncCalls = 0;
  const { installation, counters } = makeInstallation({ root,
    hostIdentity: () => local,
    hostIdentityAsync: async () => { asyncCalls++; return local; } });
  await installation.prepare();
  const afterPrepare = asyncCalls;
  await installation.resolve('targets');
  assert.equal(asyncCalls, afterPrepare + 1, 'first targets call performs one bounded identity refresh');
  const targetsAfter = counters.targets;
  await installation.resolve('targets');
  assert.equal(asyncCalls, afterPrepare + 1, 'second call within the window must not re-query the OS identity');
  assert.equal(counters.targets, targetsAfter);
  await installation.resolve('frame');
  assert.equal(asyncCalls, afterPrepare + 1, 'frame operations never query OS identity');
});

test('a pending five-second identity query leaves the event loop responsive', async t => {
  const root = stateRoot('async-responsive');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { installation } = makeInstallation({ root,
    hostIdentity: () => local,
    hostIdentityAsync: async () => { calls++; if (calls > 1) await gate; return local; } });
  await installation.prepare();
  const pending = installation.resolve('targets');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(calls, 2, 'the refresh is now blocked on the pending identity query');
  const timerStart = performance.now();
  await new Promise(resolve => setTimeout(resolve, 10));
  const timerLatency = performance.now() - timerStart;
  const server = http.createServer((_req, res) => res.end('ok'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const httpStart = performance.now();
  const body = await fetch(`http://127.0.0.1:${server.address().port}/`).then(res => res.text());
  const httpLatency = performance.now() - httpStart;
  assert.equal(body, 'ok');
  release();
  const ready = await pending;
  assert.equal(ready.connection.id, 'bound');
  assert.ok(timerLatency < 250, `timer latency ${timerLatency.toFixed(1)}ms must stay under 250ms while the OS query is pending`);
  assert.ok(httpLatency < 250, `http latency ${httpLatency.toFixed(1)}ms must stay under 250ms while the OS query is pending`);
});

test('concurrent targets requests share one identity query and one upstream verification', async t => {
  const root = stateRoot('async-coalesced');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { installation, counters } = makeInstallation({ root,
    hostIdentity: () => local,
    hostIdentityAsync: async () => { calls++; if (calls > 1) await gate; return local; } });
  await installation.prepare();
  const targetsAfterPrepare = counters.targets;
  const first = installation.resolve('targets');
  const second = installation.resolve('targets');
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.target.user_session_id, 'user-A');
  assert.equal(b.target.user_session_id, 'user-A');
  assert.equal(calls, 2, 'exactly one identity query for the shared refresh');
  assert.equal(counters.targets, targetsAfterPrepare + 1, 'exactly one upstream verification for the shared refresh');
});

test('explicit revalidation requests a fresh identity query even inside the window', async t => {
  const root = stateRoot('async-revalidate');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  let captured = null;
  const { installation } = makeInstallation({ root,
    hostIdentity: () => local,
    hostIdentityAsync: async options => { calls++; captured = options; return local; } });
  await installation.prepare();
  const afterPrepare = calls;
  await installation.resolve('targets');
  await installation.resolve('targets', { revalidate: true });
  assert.equal(calls, afterPrepare + 2, 'explicit revalidation bypasses the stale cached verification');
  assert.equal(captured.refreshSession, true);
  assert.equal(captured.force, true);
});

test('a Windows session change is detected at the next permitted verification', async t => {
  const root = stateRoot('async-session-change');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let realSession = '1';
  let cachedSession = '1';
  const sessionTarget = () => ({ instance_id: 'hashi3', capability_id: 'cap-local',
    device_id: 'device-1', user_session_id: `user-${realSession}`, worker_generation: 'gen-1',
    physical_host_id: local.physical_host_id, interactive_session_id: realSession });
  const { installation } = makeInstallation({ root,
    hostIdentity: () => ({ physical_host_id: local.physical_host_id, interactive_session_id: cachedSession }),
    hostIdentityAsync: async () => ({ physical_host_id: local.physical_host_id, interactive_session_id: realSession }),
    targetGenerator: () => [sessionTarget()] });
  const initial = await installation.prepare();
  assert.equal(initial.target.user_session_id, 'user-1');
  // The OS session changes while the cheap cached read still reports the old
  // one: the next permitted verification must discover the change.
  realSession = '2';
  const refreshed = await installation.resolve('targets');
  assert.equal(refreshed.target.user_session_id, 'user-2');
  assert.equal(refreshed.target.interactive_session_id, '2');
  cachedSession = '2';
  const steady = await installation.resolve('targets');
  assert.equal(steady.target.user_session_id, 'user-2');
});

test('an OS identity failure with a matching cached identity keeps the binding', async t => {
  const root = stateRoot('async-fail-cached');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  const { installation, counters } = makeInstallation({ root,
    hostIdentity: () => local,
    hostIdentityAsync: async () => { calls++; return calls === 1 ? local : empty(); } });
  await installation.prepare();
  const targetsAfterPrepare = counters.targets;
  const ready = await installation.resolve('targets');
  assert.equal(ready.connection.id, 'bound');
  assert.equal(counters.targets, targetsAfterPrepare + 1, 'one bounded upstream verification after the failed OS query');
  await installation.resolve('targets');
  assert.equal(calls, 2, 'no spinning retries inside the verification window');
});

test('failed OS identity queries never spin inside the verification window', async t => {
  const root = stateRoot('async-no-spin');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  const { installation } = makeInstallation({ root,
    hostIdentity: () => local,
    hostIdentityAsync: async () => { calls++; if (calls > 1) return empty(); return local; } });
  await installation.prepare();
  await installation.resolve('targets');
  const after = calls;
  await installation.resolve('targets');
  await installation.resolve('targets');
  assert.equal(calls, after, 'no immediate repeated identity retries within the window');
});

test('discovery fails safely when no OS identity is available', async t => {
  const root = stateRoot('async-no-identity');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { installation } = makeInstallation({ root,
    hostIdentity: () => empty(),
    hostIdentityAsync: async () => empty() });
  await assert.rejects(installation.prepare(), { code: 'desktop_host_identity_unavailable' });
});

test('worker restart within the same session updates generation without switching sessions', async t => {
  const root = stateRoot('async-generation');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let generation = 'gen-1';
  let calls = 0;
  const { installation, counters } = makeInstallation({ root,
    hostIdentity: () => local,
    hostIdentityAsync: async () => { calls++; return local; },
    targetGenerator: () => [targetA(generation)] });
  assert.equal((await installation.prepare()).target.worker_generation, 'gen-1');
  const probesAfterPrepare = counters.probes;
  generation = 'gen-2';
  const refreshed = await installation.resolve('targets');
  assert.equal(refreshed.target.worker_generation, 'gen-2');
  assert.equal(refreshed.target.user_session_id, 'user-A');
  assert.equal(counters.probes, probesAfterPrepare, 'same-session refresh must not rediscover');
  assert.ok(calls >= 2);
});
