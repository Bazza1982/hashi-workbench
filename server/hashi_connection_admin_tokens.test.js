import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ConnectionAdminTokenStore,
  adminTokenTransportAllowed,
  connectionAdminTokenIssue,
  maskConnectionAdminToken,
} from './hashi_connection_admin_tokens.js';
import { HashiConnectionRegistry } from './hashi_connections.js';

const LOCAL = 'http://127.0.0.1:8773';
const OTHER = 'http://192.168.77.50:8773';
const SECURE = 'https://hashi.example:8773';

function tempStore(env = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-admin-token-'));
  return new ConnectionAdminTokenStore({
    stateDir,
    env,
    // ACL tightening is a Windows-only step; the behaviour under test is the
    // store's, not PowerShell's.
    platform: 'linux',
    tightenAcl: async () => true,
  });
}

test('a token saved for one connection is never offered to another', async () => {
  const store = tempStore();
  await store.save('hashi6', 'six-six-six-six-six-six', { remoteUrl: LOCAL });
  await store.save('hashi4', 'four-four-four-four-four', { remoteUrl: LOCAL });
  assert.equal(store.get('hashi6', LOCAL), 'six-six-six-six-six-six');
  assert.equal(store.get('hashi4', LOCAL), 'four-four-four-four-four');
  assert.equal(store.get('hashi9', LOCAL), '');
  await store.clear('hashi6');
  assert.equal(store.get('hashi6', LOCAL), '');
  assert.equal(store.get('hashi4', LOCAL), 'four-four-four-four-four');
});

test('the stored value never appears in the described state', async () => {
  const store = tempStore();
  await store.save('hashi6', 'super-secret-admin-value', { remoteUrl: LOCAL });
  const described = store.describe('hashi6', LOCAL);
  assert.equal(described.configured, true);
  assert.equal(described.source, 'workbench');
  assert.ok(!JSON.stringify(described).includes('super-secret-admin-value'));
  assert.equal(described.masked, maskConnectionAdminToken('super-secret-admin-value'));
  assert.equal(described.fingerprint.length, 12);
});

test('an invalid token is refused before anything is written', async () => {
  const store = tempStore();
  assert.equal(connectionAdminTokenIssue('short'), 'too_short');
  assert.equal(connectionAdminTokenIssue('has space inside here'), 'contains_whitespace_or_control');
  await assert.rejects(store.save('hashi6', 'short', { remoteUrl: LOCAL }), /not valid/);
  assert.equal(store.get('hashi6', LOCAL), '');
});

// A connection ID is stable while its address is not: it can be edited by hand
// or replaced by a discovery answer. The credential must follow the endpoint it
// was issued for, never the ID.
test('a re-pointed connection does not replay the old endpoint’s credential', async () => {
  const store = tempStore();
  await store.save('hashi6', 'six-six-six-six-six-six', { remoteUrl: LOCAL });
  assert.equal(store.get('hashi6', OTHER), '');
  const described = store.describe('hashi6', OTHER);
  assert.equal(described.configured, false);
  assert.equal(described.stale, true);
  assert.equal(described.source, 'stale_endpoint');
  // Saving again for the new endpoint is the re-confirmation the operator asked
  // for, and it starts working there.
  await store.save('hashi6', 'new-new-new-new-new-new', { remoteUrl: OTHER });
  assert.equal(store.get('hashi6', OTHER), 'new-new-new-new-new-new');
  assert.equal(store.get('hashi6', LOCAL), '');
});

test('the same endpoint written differently still matches its binding', async () => {
  const store = tempStore();
  await store.save('hashi6', 'six-six-six-six-six-six', { remoteUrl: 'http://127.0.0.1:8773/' });
  assert.equal(store.get('hashi6', 'http://127.0.0.1:8773'), 'six-six-six-six-six-six');
});

test('a credential cannot be saved without the endpoint it belongs to', async () => {
  const store = tempStore();
  await assert.rejects(store.save('hashi6', 'six-six-six-six-six-six', {}), /endpoint/);
});

test('a replayable credential only travels where the hop is confidential', () => {
  assert.equal(adminTokenTransportAllowed('https://hashi.example:8773'), true);
  assert.equal(adminTokenTransportAllowed('http://127.0.0.1:8773'), true);
  assert.equal(adminTokenTransportAllowed('http://localhost:8773'), true);
  assert.equal(adminTokenTransportAllowed('http://[::1]:8773'), true);
  assert.equal(adminTokenTransportAllowed('http://192.168.77.50:8773'), false);
  assert.equal(adminTokenTransportAllowed('not a url'), false);
});

test('an environment value wins and cannot be overwritten from the panel', async () => {
  const store = tempStore({ HASHI_WORKBENCH_CONNECTION_ADMIN_TOKENS_JSON: JSON.stringify({
    hashi6: { token: 'env-env-env-env-env', remote_url: LOCAL },
  }) });
  assert.equal(store.get('hashi6', LOCAL), 'env-env-env-env-env');
  assert.equal(store.describe('hashi6', LOCAL).env_locked, true);
  assert.equal(store.describe('hashi6', LOCAL).source, 'environment');
  await assert.rejects(store.save('hashi6', 'panel-panel-panel-panel', { remoteUrl: LOCAL }), /takes precedence/);
  await assert.rejects(store.clear('hashi6'), /takes precedence/);
});

// An environment variable is a credential source like any other: it either names
// the endpoint it belongs to or it does not travel. Otherwise re-pointing a
// connection would move an injected secret to a different machine.
test('an injected credential is offered only to the endpoint it names', () => {
  const store = tempStore({ HASHI_WORKBENCH_CONNECTION_ADMIN_TOKENS_JSON: JSON.stringify({
    hashi6: { token: 'env-env-env-env-env-env', remote_url: LOCAL },
  }) });
  assert.equal(store.get('hashi6', LOCAL), 'env-env-env-env-env-env');
  assert.equal(store.get('hashi6', OTHER), '');
  const described = store.describe('hashi6', OTHER);
  assert.equal(described.configured, false);
  assert.equal(described.stale, true);
  assert.equal(described.source, 'stale_endpoint');
  // Still locked: the environment owns this connection, not the panel.
  assert.equal(described.env_locked, true);
});

test('an injected credential with no endpoint is held but never sent', async () => {
  const store = tempStore({ HASHI_WORKBENCH_CONNECTION_ADMIN_TOKENS_JSON: '{"hashi6":"env-env-env-env-env"}' });
  assert.equal(store.get('hashi6', LOCAL), '');
  const described = store.describe('hashi6', LOCAL);
  assert.equal(described.configured, false);
  assert.equal(described.source, 'environment_unbound');
  assert.equal(described.unbound, true);
  assert.equal(described.env_locked, true);
  // The value is never echoed, not even in the unbound state.
  assert.ok(!JSON.stringify(described).includes('env-env-env-env-env'));
  await assert.rejects(store.save('hashi6', 'panel-panel-panel-panel', { remoteUrl: LOCAL }), /takes precedence/);
});

test('deleting a connection drops its credential', async () => {
  const store = tempStore();
  await store.save('hashi6', 'six-six-six-six-six-six', { remoteUrl: LOCAL });
  await store.forget('hashi6');
  assert.equal(store.get('hashi6', LOCAL), '');
});

test('a corrupted store is reported, not read as "no credential anywhere"', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-admin-token-'));
  const store = new ConnectionAdminTokenStore({
    stateDir, env: {}, platform: 'linux', tightenAcl: async () => true,
  });
  fs.mkdirSync(path.dirname(store.filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(store.filePath, '{"tokens": ["not", "a", "map"]}\n', { encoding: 'utf8', mode: 0o600 });
  assert.throws(() => store.get('hashi6', LOCAL), /could not be read|unexpected shape/u);
  assert.equal(store.describe('hashi6', LOCAL).source, 'invalid');
});

test('the registry exposes the credential per connection and never in public state', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-admin-token-'));
  const registry = new HashiConnectionRegistry({
    env: { HASHI_WORKBENCH_CONNECTIONS_JSON: JSON.stringify({
      active_connection: 'hashi6',
      connections: [
        { id: 'hashi6', display_name: 'HASHI6', remote_url: LOCAL },
        { id: 'hashi4', display_name: 'HASHI4', remote_url: 'http://127.0.0.1:8771' },
      ],
    }) },
    stateDir,
    sharedTokenStore: { read: () => ({ token: '' }), inheritedToken: () => '', describe: () => ({}) },
    adminTokenStore: new ConnectionAdminTokenStore({ stateDir, env: {}, platform: 'linux', tightenAcl: async () => true }),
  });
  await assert.rejects(registry.setAdminToken('hashi6', 'six-six-six-six-six-six'), {
    status: 400, code: 'connection_admin_token_endpoint_required',
  });
  await registry.setAdminToken('hashi6', 'six-six-six-six-six-six', LOCAL + '/');
  assert.equal(registry.adminToken('hashi6'), 'six-six-six-six-six-six');
  assert.equal(registry.adminToken('hashi4'), '');
  const state = registry.publicState();
  assert.equal(state.connections.find((c) => c.id === 'hashi6').admin_token_configured, true);
  assert.equal(state.connections.find((c) => c.id === 'hashi4').admin_token_configured, false);
  assert.ok(!JSON.stringify(state).includes('six-six-six-six-six-six'));
  // Editing the address is a new endpoint: the credential stops being offered
  // and the operator is told to confirm it again.
  registry.update('hashi6', { remote_url: 'http://127.0.0.1:9999' });
  assert.equal(registry.adminToken('hashi6'), '');
  const rePointed = registry.publicState().connections.find((c) => c.id === 'hashi6');
  assert.equal(rePointed.admin_token_configured, false);
  assert.equal(rePointed.admin_token_stale, true);
  await assert.rejects(registry.setAdminToken('hashi6', 'new-but-for-old-target', LOCAL), {
    status: 409, code: 'connection_admin_token_endpoint_changed',
  });
  assert.equal(registry.adminToken('hashi6'), '');
  assert.equal(registry.adminTokenStore.get('hashi6', LOCAL), 'six-six-six-six-six-six');
  // A deleted connection takes its credential with it, so a connection created
  // later with the same id cannot inherit the old secret.
  registry.remove('hashi6');
  await registry.forgetAdminToken('hashi6');
  assert.equal(registry.adminTokenStore.get('hashi6', LOCAL), '');
  assert.throws(() => registry.adminToken('hashi6'), /not found/u);
});

test('an address change during the credential save leaves the token store untouched', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-admin-token-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  let aclStarted, finishAcl;
  const started = new Promise((resolve) => { aclStarted = resolve; });
  const restricted = new Promise((resolve) => { finishAcl = resolve; });
  const store = new ConnectionAdminTokenStore({
    stateDir, env: {}, platform: 'win32',
    tightenAcl: async () => { aclStarted(); return restricted; },
  });
  const registry = new HashiConnectionRegistry({ stateDir, env: {}, adminTokenStore: store });
  registry.create({ id: 'hashi6', remote_url: LOCAL });

  const save = registry.setAdminToken('hashi6', 'confirmed-target-token', LOCAL);
  await started;
  try {
    registry.reconcileDiscovered([{ id: 'hashi6', remote_url: SECURE }]);
  } finally {
    finishAcl(true);
  }
  await assert.rejects(save, { status: 409, code: 'connection_admin_token_endpoint_changed' });
  assert.equal(fs.existsSync(store.filePath), false);
});

test('deleting one connection preserves another credential saved during the ACL check', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-admin-token-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  let aclStarted, finishAcl;
  const started = new Promise((resolve) => { aclStarted = resolve; });
  const restricted = new Promise((resolve) => { finishAcl = resolve; });
  let pauseNextCheck = false;
  const store = new ConnectionAdminTokenStore({
    stateDir, env: {}, platform: 'win32',
    tightenAcl: async () => {
      if (!pauseNextCheck) return true;
      pauseNextCheck = false;
      aclStarted();
      return restricted;
    },
  });
  const registry = new HashiConnectionRegistry({ stateDir, env: {}, adminTokenStore: store });
  registry.create({ id: 'removed', remote_url: LOCAL });
  registry.create({ id: 'retained', remote_url: SECURE });
  await registry.setAdminToken('removed', 'removed-connection-token', LOCAL);
  await registry.setAdminToken('retained', 'previous-retained-token', SECURE);

  registry.remove('removed');
  pauseNextCheck = true;
  const cleanup = registry.forgetAdminToken('removed');
  await started;
  try {
    const state = await registry.setAdminToken('retained', 'new-retained-token', SECURE);
    assert.equal(state.configured, true);
  } finally {
    finishAcl(true);
    await cleanup;
  }

  assert.equal(store.get('removed', LOCAL), '');
  assert.equal(registry.adminToken('retained'), 'new-retained-token');
});

test('public state says "unbound" for an injected credential with no endpoint', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-admin-token-'));
  const env = {
    HASHI_WORKBENCH_CONNECTIONS_JSON: JSON.stringify({
      active_connection: 'hashi6',
      connections: [{ id: 'hashi6', display_name: 'HASHI6', remote_url: LOCAL }],
    }),
    HASHI_WORKBENCH_CONNECTION_ADMIN_TOKENS_JSON: '{"hashi6":"env-env-env-env-env"}',
  };
  const registry = new HashiConnectionRegistry({
    env,
    stateDir,
    sharedTokenStore: { read: () => ({ token: '' }), inheritedToken: () => '', describe: () => ({}) },
  });
  assert.equal(registry.adminToken('hashi6'), '');
  const connection = registry.publicState().connections.find((entry) => entry.id === 'hashi6');
  assert.equal(connection.admin_token_configured, false);
  assert.equal(connection.admin_token_unbound, true);
  assert.ok(!JSON.stringify(registry.publicState()).includes('env-env-env-env-env'));
});

test('clearing a skipped row over HTTP keeps the credential of the connection that survives', async t => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const { fileURLToPath } = await import('node:url');
  const http = await import('node:http');
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-connection-cleanup-'));
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  // A healthy row, a duplicate of it the read has to skip, and a neighbour.
  fs.writeFileSync(path.join(stateDir, 'connections.json'), JSON.stringify({
    schema_version: 1, active_connection: 'alpha',
    connections: [
      { id: 'alpha', display_name: 'Alpha', remote_url: LOCAL },
      { id: 'alpha', display_name: 'Duplicate alpha', remote_url: 'http://127.0.0.1:8774' },
      { id: 'beta', display_name: 'Beta', remote_url: 'http://127.0.0.1:8775' },
    ],
  }));
  const reserve = http.createServer(); reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  let child, output = '';
  t.after(async () => {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const env = { ...process.env, PORT: String(port), BRIDGE_U_API: '', HASHI_REMOTE_URL: '',
    HASHI_WORKBENCH_STATE_DIR: stateDir, HASHI_WORKBENCH_DATA_DIR: path.join(root, 'data'),
    HASHI_WORKBENCH_OBSERVABILITY_DIR: path.join(root, 'logs') };
  for (const name of ['HASHI_WORKBENCH_CONNECTIONS_JSON', 'HASHI_WORKBENCH_CONNECTION_ADMIN_TOKENS_JSON',
    'HASHI_WORKBENCH_CONNECTIONS_FILE']) delete env[name];
  child = spawn(process.execPath, ['server/index.js'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const deadline = Date.now() + 20000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(output);
    try { if ((await fetch(origin + '/api/hashi/connections')).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(ready, true, output);
  const state = async () => (await fetch(origin + '/api/hashi/connections')).json();
  const opened = await state();
  assert.deepEqual(opened.connections.map(connection => connection.id), ['alpha', 'beta']);
  assert.equal(opened.unusable_connections.length, 1);

  const saved = await fetch(origin + '/api/hashi/connections/alpha/admin-token', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'synthetic-alpha-credential-0001', expected_remote_url: LOCAL }),
  });
  assert.equal(saved.status, 200, output);
  assert.equal((await state()).connections.find(connection => connection.id === 'alpha').admin_token_configured, true);

  // Clearing the skipped row leaves the connection itself in place: its
  // credential belongs to a connection that still exists.
  const clearedBad = await fetch(origin + '/api/hashi/connections/alpha', { method: 'DELETE' });
  assert.equal(clearedBad.status, 200, output);
  const afterBad = await state();
  assert.deepEqual(afterBad.connections.map(connection => connection.id), ['alpha', 'beta']);
  assert.equal(afterBad.active_connection, 'alpha');
  assert.equal(afterBad.connections.find(connection => connection.id === 'alpha').admin_token_configured, true);

  // Deleting the connection itself still drops the credential with it.
  const removed = await fetch(origin + '/api/hashi/connections/alpha', { method: 'DELETE' });
  assert.equal(removed.status, 200, output);
  assert.deepEqual((await state()).connections.map(connection => connection.id), ['beta']);
  const recreated = await fetch(origin + '/api/hashi/connections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'alpha', display_name: 'Alpha', remote_url: LOCAL }),
  });
  assert.equal(recreated.status, 201, output);
  assert.equal((await state()).connections.find(connection => connection.id === 'alpha').admin_token_configured, false);
});