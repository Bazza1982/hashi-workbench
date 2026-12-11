import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RemoteDesktopInstallation } from './remote_desktop_installation.js';

const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const local = { physical_host_id: 'a'.repeat(64), interactive_session_id: '1' };
const stateRoot = label => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wb-${label}-`));
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  return root;
};

test('an explicitly disabled installation survives corruption and loss of its settings file', t => {
  const root = stateRoot('desktop-optout');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const make = () => new RemoteDesktopInstallation({ platform: 'win32', hostIdentity: () => local,
    env: { HASHI_WORKBENCH_STATE_DIR: root, HASHI_WORKBENCH_DESKTOP: '1' },
    registry: { list: () => [] }, gateway: {} });
  make().setEnabled(false, { expectedRevision: 0 });
  fs.writeFileSync(path.join(root, 'desktop-installation.json'), '{corrupted json');
  const corrupted = make();
  assert.equal(corrupted.status().enabled, false);
  assert.equal(corrupted.status().user_selected, true);
  assert.equal(corrupted.status().revision, 1);
  assert.equal(corrupted.status().error_code, 'desktop_disabled');
  fs.rmSync(path.join(root, 'desktop-installation.json'), { force: true });
  const lost = make();
  assert.equal(lost.status().enabled, false);
  assert.equal(lost.status().user_selected, true);
  assert.equal(lost.status().error_code, 'desktop_disabled');
  assert.equal(JSON.parse(fs.readFileSync(lost.intentPathname, 'utf8')).enabled, false);
});

test('a previously enabled installation survives corruption and remains usable after restart', async t => {
  const root = stateRoot('desktop-optin');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connections = [{ id: 'hashi3', enabled: true, remote_url: 'http://local' }];
  const registry = { list: () => connections, get: id => connections.find(item => item.id === id), active: () => connections[0] };
  const gateway = {
    probe: async () => ({ online: true, authenticated: true, instance: { instance_id: 'hashi3' } }),
    request: async () => json({ ok: true, targets: [{ instance_id: 'hashi3', capability_id: 'cap-local', ...local }] }),
  };
  const make = () => new RemoteDesktopInstallation({ platform: 'win32', hostIdentity: () => local,
    env: { HASHI_WORKBENCH_STATE_DIR: root }, registry, gateway });
  const first = make();
  first.setEnabled(true, { expectedRevision: 0 });
  fs.writeFileSync(path.join(root, 'desktop-installation.json'), '{corrupted json');
  const restarted = make();
  const status = restarted.status();
  assert.equal(status.enabled, true);
  assert.equal(status.user_selected, true);
  assert.equal(status.error_code, '');
  assert.equal((await restarted.prepare()).connection.id, 'hashi3');
});

test('a fresh installation persists the recoverable intent marker alongside settings', t => {
  const root = stateRoot('desktop-intent');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installation = new RemoteDesktopInstallation({ platform: 'win32', hostIdentity: () => local,
    env: { HASHI_WORKBENCH_STATE_DIR: root }, registry: { list: () => [] }, gateway: {} });
  const intent = JSON.parse(fs.readFileSync(installation.intentPathname, 'utf8'));
  assert.deepEqual(intent, { schema_version: 2, enabled: true, user_selected: false, revision: 0 });
});

test('targets refresh rebinds after a Windows session change without rescanning unrelated connections', async t => {
  const root = stateRoot('desktop-session');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connections = [{ id: 'bound', enabled: true, remote_url: 'http://bound' },
    { id: 'unrelated', enabled: true, remote_url: 'http://unrelated' }];
  let session = 'A';
  const probed = [];
  const registry = { list: () => connections, get: id => connections.find(item => item.id === id), active: () => connections[0] };
  const targetFor = id => ({ instance_id: 'hashi3', capability_id: `cap-${id}`,
    device_id: 'device-1', user_session_id: `user-${id}`, worker_generation: `gen-${id}`,
    physical_host_id: local.physical_host_id, interactive_session_id: id });
  const gateway = {
    probe: async id => { probed.push(id); return { online: true, authenticated: true, instance: { instance_id: 'hashi3' } }; },
    request: async () => json({ ok: true, targets: [targetFor(session)] }),
  };
  const make = () => new RemoteDesktopInstallation({ platform: 'win32',
    hostIdentity: () => ({ physical_host_id: local.physical_host_id, interactive_session_id: session }),
    env: { HASHI_WORKBENCH_STATE_DIR: root }, registry, gateway });
  const first = make();
  const initial = await first.prepare();
  assert.equal(initial.target.user_session_id, 'user-A');
  // First discovery scans registrations; the refresh must reuse only the
  // pinned route without rescanning unrelated connections.
  probed.length = 0;
  session = 'B';
  const refreshed = await first.resolve('targets');
  assert.equal(refreshed.target.user_session_id, 'user-B');
  assert.equal(refreshed.target.interactive_session_id, 'B');
  assert.deepEqual(probed, ['bound']);
  assert.equal(JSON.parse(fs.readFileSync(first.pathname, 'utf8')).binding.interactive_session_id, 'B');
});

test('targets refresh updates a restarted worker generation within the same session', async t => {
  const root = stateRoot('desktop-generation');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connections = [{ id: 'bound', enabled: true, remote_url: 'http://bound' }];
  const registry = { list: () => connections, get: id => connections.find(item => item.id === id), active: () => connections[0] };
  let generation = 'gen-1';
  const gateway = {
    probe: async () => ({ online: true, authenticated: true, instance: { instance_id: 'hashi3' } }),
    request: async () => json({ ok: true, targets: [{ instance_id: 'hashi3', capability_id: 'cap-local',
      device_id: 'device-1', user_session_id: 'user-A', worker_generation: generation,
      physical_host_id: local.physical_host_id, interactive_session_id: local.interactive_session_id }] }),
  };
  const make = () => new RemoteDesktopInstallation({ platform: 'win32', hostIdentity: () => local,
    env: { HASHI_WORKBENCH_STATE_DIR: root }, registry, gateway });
  const first = make();
  assert.equal((await first.prepare()).target.worker_generation, 'gen-1');
  generation = 'gen-2';
  const refreshed = await first.resolve('targets');
  assert.equal(refreshed.target.worker_generation, 'gen-2');
  assert.equal(refreshed.target.user_session_id, 'user-A');
  assert.equal(JSON.parse(fs.readFileSync(first.pathname, 'utf8')).binding.instance_id, 'hashi3');
});

test('targets refresh never substitutes another Windows user session on the same device', async t => {
  const root = stateRoot('desktop-nosubstitute');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connections = [{ id: 'bound', enabled: true, remote_url: 'http://bound' }];
  const registry = { list: () => connections, get: id => connections.find(item => item.id === id), active: () => connections[0] };
  let upstream = 'A';
  const gateway = {
    probe: async () => ({ online: true, authenticated: true, instance: { instance_id: 'hashi3' } }),
    request: async () => json({ ok: true, targets: [{ instance_id: 'hashi3', capability_id: `cap-${upstream}`,
      device_id: 'device-1', user_session_id: `user-${upstream}`, worker_generation: `gen-${upstream}`,
      physical_host_id: local.physical_host_id, interactive_session_id: local.interactive_session_id }] }),
  };
  const make = () => new RemoteDesktopInstallation({ platform: 'win32', hostIdentity: () => local,
    env: { HASHI_WORKBENCH_STATE_DIR: root }, registry, gateway });
  const first = make();
  assert.equal((await first.prepare()).target.user_session_id, 'user-A');
  upstream = 'B';
  await assert.rejects(first.resolve('targets'), { code: 'desktop_target_changed' });
  assert.equal(first.status().ready, false);
  // The cached path never served the other session. An explicit rediscovery
  // re-binds the CURRENT local interactive session of the same device
  // (upstream now reports user-B) without mixing sessions.
  const rebound = await first.resolve('targets');
  assert.equal(rebound.target.user_session_id, 'user-B');
});

test('a vanished target is rediscovered and rebound to the current session', async t => {
  const root = stateRoot('desktop-vanished');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connections = [{ id: 'bound', enabled: true, remote_url: 'http://bound' },
    { id: 'unrelated', enabled: true, remote_url: 'http://unrelated' }];
  const registry = { list: () => connections, get: id => connections.find(item => item.id === id), active: () => connections[0] };
  const targetFor = generation => ({ instance_id: 'hashi3', capability_id: 'cap-local',
    device_id: 'device-1', user_session_id: 'user-A', worker_generation: generation,
    physical_host_id: local.physical_host_id, interactive_session_id: local.interactive_session_id });
  let boundTargets = [targetFor('gen-1')];
  const gateway = {
    probe: async () => ({ online: true, authenticated: true, instance: { instance_id: 'hashi3' } }),
    request: async (_route, _init, id) => json({ ok: true, targets: id === 'bound' ? boundTargets : [] }),
  };
  const make = () => new RemoteDesktopInstallation({ platform: 'win32', hostIdentity: () => local,
    env: { HASHI_WORKBENCH_STATE_DIR: root }, registry, gateway });
  const first = make();
  assert.equal((await first.prepare()).target.worker_generation, 'gen-1');
  boundTargets = [];
  await assert.rejects(first.resolve('targets'), { code: 'desktop_local_target_unavailable' });
  boundTargets = [targetFor('gen-2')];
  const refreshed = await first.resolve('targets');
  assert.equal(refreshed.target.worker_generation, 'gen-2');
  assert.equal(refreshed.target.user_session_id, 'user-A');
});

test('steady-state frames and throttled targets calls do not rescan connections', async t => {
  const root = stateRoot('desktop-steady');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connections = [{ id: 'bound', enabled: true, remote_url: 'http://bound' },
    { id: 'unrelated', enabled: true, remote_url: 'http://unrelated' }];
  const registry = { list: () => connections, get: id => connections.find(item => item.id === id), active: () => connections[0] };
  let targetsCalls = 0;
  const probed = [];
  const gateway = {
    probe: async id => { probed.push(id); return { online: true, authenticated: true, instance: { instance_id: id } }; },
    request: async (_route, init, id) => {
      const body = JSON.parse(init.body);
      if (body.operation !== 'targets') return json({ ok: true });
      targetsCalls++;
      return json({ ok: true, targets: [{ instance_id: id, capability_id: `cap-${id}`,
        device_id: 'device-1', user_session_id: 'user-A', worker_generation: 'gen-1',
        physical_host_id: local.physical_host_id, interactive_session_id: local.interactive_session_id }] });
    },
  };
  const make = () => new RemoteDesktopInstallation({ platform: 'win32', hostIdentity: () => local,
    env: { HASHI_WORKBENCH_STATE_DIR: root }, registry, gateway });
  const first = make();
  await first.prepare();
  const afterPrepare = targetsCalls;
  const probesAfterPrepare = probed.length;
  for (let i = 0; i < 5; i++) await first.resolve('frame');
  assert.equal(targetsCalls, afterPrepare);
  assert.equal(probed.length, probesAfterPrepare);
  await first.resolve('targets');
  assert.equal(targetsCalls, afterPrepare + 1);
  assert.equal(probed.length, probesAfterPrepare);
  await first.resolve('targets');
  assert.equal(targetsCalls, afterPrepare + 1);
  assert.equal(probed.length, probesAfterPrepare);
});

test('explicit revalidation refreshes the cached binding without waiting for the throttle', async t => {
  const root = stateRoot('desktop-revalidate');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connections = [{ id: 'bound', enabled: true, remote_url: 'http://bound' }];
  const registry = { list: () => connections, get: id => connections.find(item => item.id === id), active: () => connections[0] };
  let generation = 'gen-1';
  let targetsCalls = 0;
  const gateway = {
    probe: async () => ({ online: true, authenticated: true, instance: { instance_id: 'hashi3' } }),
    request: async (_route, init) => {
      const body = JSON.parse(init.body);
      if (body.operation !== 'targets') return json({ ok: true });
      targetsCalls++;
      return json({ ok: true, targets: [{ instance_id: 'hashi3', capability_id: 'cap-local',
        device_id: 'device-1', user_session_id: 'user-A', worker_generation: generation,
        physical_host_id: local.physical_host_id, interactive_session_id: local.interactive_session_id }] });
    },
  };
  const make = () => new RemoteDesktopInstallation({ platform: 'win32', hostIdentity: () => local,
    env: { HASHI_WORKBENCH_STATE_DIR: root }, registry, gateway });
  const first = make();
  await first.prepare();
  const afterPrepare = targetsCalls;
  await first.resolve('targets', { revalidate: true });
  assert.equal(targetsCalls, afterPrepare + 1);
  generation = 'gen-2';
  await first.resolve('targets', { revalidate: true });
  const ready = await first.resolve('targets');
  assert.equal(ready.target.worker_generation, 'gen-2');
});
