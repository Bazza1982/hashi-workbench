import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RosterLayoutStore, rosterConnectionContext, createRosterSyncRouter } from './roster_layout_store.js';
import { GroupSourceStore } from './roster_group_source.js';
import { hashiToLayout, layoutToHashi } from './roster_group_bridge.js';
import { makeRosterMemberId, rosterWriteBody, validateRosterLayout } from '../shared/roster_layout_contract.js';

const connection = { id: 'test', remote_url: 'http://127.0.0.1:9999', enabled: true };
const context = rosterConnectionContext(connection);
const scope = context.scopeId;
const member = name => makeRosterMemberId('hashi', scope, name);

function setup(t, source = 'hashi') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-group-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new RosterLayoutStore({ env: {}, stateDir: dir });
  const sourceStore = new GroupSourceStore({ env: {}, stateDir: dir });
  if (source !== 'workbench') sourceStore.write({ expected_revision: 0, source });
  return { store, sourceStore, dir };
}

function layout(groups, ungrouped = [], revision = 1) {
  return validateRosterLayout({
    schema_version: 1, scope_id: scope, revision,
    groups: groups.map(([id, name, members]) => ({ id, name, member_ids: members.map(member) })),
    ungrouped_member_ids: ungrouped.map(member),
  });
}

function hashiDoc(groups, ungrouped = [], revision = 1) {
  return {
    ok: true, schema_version: 1, revision,
    groups: groups.map(([id, name, members]) => ({ id, name, members })),
    ungrouped_members: ungrouped,
  };
}

function fakeBridge(calls, responder) {
  return async (apiPath, options = {}) => {
    calls.push({ apiPath, options });
    return responder(apiPath, options, calls.length);
  };
}

const json = async value => ({ ok: true, status: 200, json: async () => value });
const failure = (status, body = {}) => async () => ({ ok: false, status, json: async () => body });

async function invoke(handler, { method = 'GET', body, headers = {} } = {}) {
  const values = Object.fromEntries(Object.entries({
    Host: 'localhost',
    'X-Workbench-Connection-Id': context.connectionId,
    'X-Workbench-Connection-Scope': context.endpointFingerprint,
    ...headers,
  }).map(([key, value]) => [key.toLowerCase(), value]));
  const result = { status: 200, headers: {} };
  const res = {
    set(key, value) { result.headers[key] = value; return this; },
    status(value) { result.status = value; return this; },
    json(value) { result.body = value; return this; },
  };
  await handler({ method, body, path: '/', get: key => values[key.toLowerCase()] }, res, () => { result.status = 404; });
  return result;
}

function syncRouter({ store, sourceStore, bridge, isOperator = async () => true }) {
  return createRosterSyncRouter({
    store,
    sourceStore,
    getConnection: () => connection,
    isAllowed: () => true,
    bridgeRequest: bridge,
    isOperator,
  });
}

// ── translation ────────────────────────────────────────────────────────────

test('member ids translate to Agent names and back without losing order', () => {
  const local = layout([['g1', 'Research', ['yun', 'may']]], ['kqs'], 7);
  assert.deepEqual(layoutToHashi(local, scope).groups, [
    { id: 'g1', name: 'Research', members: ['yun', 'may'] },
  ]);
  assert.deepEqual(layoutToHashi(local, scope).ungrouped_members, ['kqs']);
  const back = hashiToLayout(hashiDoc([['g1', 'Research', ['may', 'yun']]], ['kqs'], 3), scope, 3);
  assert.deepEqual(back.groups[0].member_ids, [member('may'), member('yun')]);
  assert.equal(back.revision, 3);
});

// ── one-click copy ─────────────────────────────────────────────────────────

test('one request copies this Workbench\'s groups onto the instance', async t => {
  const { store, sourceStore } = setup(t);
  store.put(scope, rosterWriteBody(layout([['g1', 'Research', ['yun', 'may']]], ['kqs'], 1), 0));
  const calls = [];
  const bridge = fakeBridge(calls, () => json(hashiDoc([], [], 4)));
  const result = await invoke(syncRouter({ store, sourceStore, bridge }), {
    method: 'POST', body: { direction: 'workbench_to_hashi' },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.direction, 'workbench_to_hashi');
  assert.equal(result.body.groups, 1);
  assert.equal(result.body.members, 3);
  // Exactly one read and one write: no preview round, nothing to confirm.
  const writes = calls.filter(call => call.options.method === 'PUT');
  assert.equal(writes.length, 1);
  assert.equal(calls.filter(call => call.options.method === 'GET').length, 1);
  const body = JSON.parse(writes[0].options.body);
  assert.equal(body.expected_revision, 4);
  assert.deepEqual(body.groups, [{ id: 'g1', name: 'Research', members: ['yun', 'may'] }]);
  assert.deepEqual(body.ungrouped_members, ['kqs']);
});

test('one request copies the instance\'s groups back onto this Workbench', async t => {
  const { store, sourceStore } = setup(t, 'hashi');
  const bridge = fakeBridge([], () => json(hashiDoc([['g9', 'Ops', ['may']]], ['yun'], 6)));
  const result = await invoke(syncRouter({ store, sourceStore, bridge }), {
    method: 'POST', body: { direction: 'hashi_to_workbench' },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.groups, 1);
  const written = store.get(scope, {});
  assert.equal(written.groups[0].name, 'Ops');
  assert.deepEqual(written.groups[0].member_ids, [member('may')]);
  assert.deepEqual(written.ungrouped_member_ids, [member('yun')]);
});

test('members the instance cannot name are reported, not silently dropped', async t => {
  const { store, sourceStore } = setup(t);
  // Members whose identity subject is a lifecycle id can only be named through the
  // instance's own Agent list. With no list available they cannot be carried.
  store.put(scope, rosterWriteBody(layout(
    [['g1', 'Research', ['@lifecycle/a', '@lifecycle/b']]], ['@lifecycle/c'], 1,
  ), 0));
  const bridge = fakeBridge([], () => json(hashiDoc([], [], 1)));
  // `getAgents` is the only source of names; when it cannot name a live member the
  // copy still runs, but the answer says how many were left behind.
  const router = createRosterSyncRouter({
    store,
    sourceStore,
    getConnection: () => connection,
    isAllowed: () => true,
    bridgeRequest: bridge,
    isOperator: async () => true,
    getAgents: async () => [],
  });
  const result = await invoke(router, { method: 'POST', body: { direction: 'workbench_to_hashi' } });
  assert.equal(result.status, 200);
  assert.equal(result.body.skipped.length, 3);
});

test('only an administrator may copy groups between the two', async t => {
  const { store, sourceStore } = setup(t);
  const calls = [];
  const router = syncRouter({
    store, sourceStore, bridge: fakeBridge(calls, () => json(hashiDoc([], [], 1))), isOperator: async () => false,
  });
  const result = await invoke(router, { method: 'POST', body: { direction: 'workbench_to_hashi' } });
  assert.equal(result.status, 403);
  assert.equal(result.body.error_code, 'roster_admin_required');
  assert.equal(calls.length, 0);
});

test('a stale connection or an unknown direction writes nothing', async t => {
  const { store, sourceStore } = setup(t);
  const calls = [];
  const router = syncRouter({ store, sourceStore, bridge: fakeBridge(calls, () => json(hashiDoc([], [], 1))) });
  const stale = await invoke(router, {
    method: 'POST',
    body: { direction: 'workbench_to_hashi' },
    headers: { 'X-Workbench-Connection-Scope': 'not-this-one' },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error_code, 'roster_connection_changed');
  const unknown = await invoke(router, { method: 'POST', body: { direction: 'sideways' } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error_code, 'roster_sync_direction_invalid');
  assert.equal(calls.length, 0);
});

test('an unreachable instance is reported as unavailable, never as "no groups"', async t => {
  const { store, sourceStore } = setup(t);
  const router = syncRouter({ store, sourceStore, bridge: failure(404) });
  const result = await invoke(router, { method: 'POST', body: { direction: 'workbench_to_hashi' } });
  assert.equal(result.status, 503);
  assert.equal(result.body.error_code, 'roster_source_unsupported');
});
