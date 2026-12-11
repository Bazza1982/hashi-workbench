import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GroupSourceStore, createGroupSourceRouter } from './roster_group_source.js';
import { isLocalWorkbenchRequest } from './local_workbench_request.js';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-group-source-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new GroupSourceStore({ env: {}, stateDir: dir });
}

async function invoke(handler, { method = 'GET', body, headers = {} } = {}) {
  const values = Object.fromEntries(Object.entries({ Host: 'localhost', ...headers })
    .map(([key, value]) => [key.toLowerCase(), value]));
  const result = { status: 200, headers: {} };
  const res = {
    set(key, value) { result.headers[key] = value; return this; },
    status(value) { result.status = value; return this; },
    json(value) { result.body = value; return this; },
  };
  await handler({ method, body, path: '/', get: key => values[key.toLowerCase()] }, res, () => { result.status = 404; });
  return result;
}

test('a fresh store reports the historical source and writes nothing', t => {
  const store = setup(t);
  assert.deepEqual(store.read(), { schema_version: 1, source: 'workbench', revision: 0 });
  assert.equal(fs.existsSync(store.filePath), false);
});

test('the chosen source survives a reload and stale writers conflict', t => {
  const store = setup(t);
  const saved = store.write({ expected_revision: 0, source: 'hashi' });
  assert.equal(saved.revision, 1);
  assert.equal(new GroupSourceStore({ env: {}, filePath: store.filePath }).read().source, 'hashi');
  assert.throws(() => store.write({ expected_revision: 0, source: 'workbench' }), { code: 'group_source_revision_conflict' });
  assert.equal(store.read().source, 'hashi');
});

test('unknown sources and stray fields are refused without touching the file', t => {
  const store = setup(t);
  assert.throws(() => store.write({ expected_revision: 0, source: 'somewhere' }), { code: 'group_source_invalid' });
  assert.throws(() => store.write({ expected_revision: 0, source: 'hashi', owner: 'x' }), { code: 'group_source_invalid' });
  assert.throws(() => store.write({ source: 'hashi' }), { code: 'group_source_invalid' });
  assert.equal(fs.existsSync(store.filePath), false);
});

test('a corrupt setting is reported, never silently reset to the default', t => {
  const store = setup(t);
  fs.mkdirSync(path.dirname(store.filePath), { recursive: true });
  for (const text of ['{bad', '{"schema_version":1,"source":"nonsense","revision":0}']) {
    fs.writeFileSync(store.filePath, text);
    assert.throws(() => store.read(), { code: 'group_source_unavailable' });
    assert.equal(fs.readFileSync(store.filePath, 'utf8'), text);
  }
});

test('route reads and writes the setting and keeps stable codes', async t => {
  const store = setup(t);
  const operator = async () => true;
  const handler = createGroupSourceRouter({
    store, isAllowed: isLocalWorkbenchRequest, isOperator: operator,
  });

  const initial = await invoke(handler);
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.body, {
    ok: true,
    schema_version: 1,
    source: 'workbench',
    revision: 0,
    can_manage: true,
    // A caller who already manages is not offered a sign-in form.
    login_available: false,
  });

  const saved = await invoke(handler, { method: 'PUT', body: { expected_revision: 0, source: 'hashi' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.source, 'hashi');

  const conflict = await invoke(handler, { method: 'PUT', body: { expected_revision: 0, source: 'workbench' } });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error_code, 'group_source_revision_conflict');

  assert.equal((await invoke(handler, { method: 'DELETE' })).status, 405);
  assert.equal((await invoke(handler, { headers: { Origin: 'https://malicious.invalid' } })).status, 403);
});

test('changing the source needs an instance administrator', async t => {
  const store = setup(t);
  const handler = createGroupSourceRouter({
    store, isAllowed: isLocalWorkbenchRequest, isOperator: async () => false,
  });

  const read = await invoke(handler);
  assert.equal(read.status, 200);
  assert.equal(read.body.can_manage, false);

  const refused = await invoke(handler, { method: 'PUT', body: { expected_revision: 0, source: 'hashi' } });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error_code, 'group_source_admin_required');
  assert.equal(store.read().source, 'workbench');
  assert.equal(store.read().revision, 0);
});

test('a choice is saved as made, even while the instance is unreachable', async t => {
  const store = setup(t);
  // Nothing is asked of the instance, so an instance that is down cannot lock
  // the panel: the roster reports the truth on its next read instead.
  const handler = createGroupSourceRouter({
    store, isAllowed: isLocalWorkbenchRequest, isOperator: async () => true,
  });
  const saved = await invoke(handler, { method: 'PUT', body: { expected_revision: 0, source: 'hashi' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.source, 'hashi');
  assert.equal(store.read().source, 'hashi');
  assert.equal(store.read().revision, 1);
});


test('a caller who cannot manage is told whether a LAN sign-in exists', async (t) => {
  const store = setup(t);
  const offered = createGroupSourceRouter({
    store,
    isAllowed: isLocalWorkbenchRequest,
    isOperator: async () => false,
    loginAvailable: async () => true,
  });
  const withSignIn = await invoke(offered);
  assert.equal(withSignIn.status, 200);
  assert.equal(withSignIn.body.can_manage, false);
  assert.equal(withSignIn.body.login_available, true);

  const tunnelOnly = createGroupSourceRouter({
    store,
    isAllowed: isLocalWorkbenchRequest,
    isOperator: async () => false,
    loginAvailable: async () => false,
  });
  const withoutSignIn = await invoke(tunnelOnly);
  assert.equal(withoutSignIn.body.login_available, false);

  // A caller who already manages is not offered a sign-in form.
  const manager = createGroupSourceRouter({
    store,
    isAllowed: isLocalWorkbenchRequest,
    isOperator: async () => true,
    loginAvailable: async () => true,
  });
  const managed = await invoke(manager);
  assert.equal(managed.body.can_manage, true);
  assert.equal(managed.body.login_available, false);
});
