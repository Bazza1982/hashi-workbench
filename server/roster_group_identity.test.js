import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RosterLayoutStore, rosterConnectionContext, createRosterLayoutRouter, createRosterSyncRouter,
} from './roster_layout_store.js';
import { GroupSourceStore } from './roster_group_source.js';
import {
  agentIdentityMaps, hashiToLayout, layoutToHashi,
} from './roster_group_bridge.js';
import { makeRosterMemberId, rosterWriteBody, validateRosterLayout } from '../shared/roster_layout_contract.js';
import { materializeRosterDraft, projectAgentMembers, projectRosterSections, renameRosterGroup } from '../src/features/roster/rosterPolicy.js';

const connection = { id: 'test', remote_url: 'http://127.0.0.1:9999', enabled: true };
const context = rosterConnectionContext(connection);
const scope = context.scopeId;

const LIFE_YUN = 'a'.repeat(32);
const LIFE_MAY = 'b'.repeat(32);
const LIFE_GONE = 'c'.repeat(32);

// Exactly the shape the instance reports, and the shape the client projects.
const agents = [
  { id: 'yun', name: 'yun', agent_lifecycle_id: LIFE_YUN },
  { id: 'may', name: 'may', agent_lifecycle_id: LIFE_MAY },
];
const projected = projectAgentMembers(agents, scope);
const memberOf = name => projected.find(item => item.label === name).id;

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-group-identity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new RosterLayoutStore({ env: {}, stateDir: dir });
  const sourceStore = new GroupSourceStore({ env: {}, stateDir: dir });
  sourceStore.write({ expected_revision: 0, source: 'hashi' });
  return { store, sourceStore, dir };
}

const layoutWith = (groups, ungrouped = [], revision = 1) => validateRosterLayout({
  schema_version: 1, scope_id: scope, revision,
  groups: groups.map(([id, name, ids]) => ({ id, name, member_ids: ids })),
  ungrouped_member_ids: ungrouped,
});

const hashiDoc = (groups, ungrouped = [], revision = 1) => ({
  ok: true, schema_version: 1, revision,
  groups: groups.map(([id, name, members]) => ({ id, name, members })),
  ungrouped_members: ungrouped,
});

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

test('an Agent member id is sent to the instance as the Agent name, not its lifecycle', () => {
  const local = layoutWith([['g1', 'Research', [memberOf('yun'), memberOf('may')]]], []);
  const document = layoutToHashi(local, scope, { identities: agentIdentityMaps(agents, scope) });
  assert.deepEqual(document.groups, [{ id: 'g1', name: 'Research', members: ['yun', 'may'] }]);
  assert.deepEqual(document.ungrouped_members, []);
  // It carries the identities too, so the instance can tell two Agents that
  // shared a name apart — but never as a name.
  assert.deepEqual(document.member_identities, {
    yun: '@lifecycle/' + LIFE_YUN,
    may: '@lifecycle/' + LIFE_MAY,
  });
  assert.ok(!JSON.stringify(document.groups).includes('@lifecycle/'));
});

test('instance names come back as the member ids the editor and roster actually use', () => {
  const back = hashiToLayout(
    identityDoc(['yun', 'may'], { yun: '@lifecycle/' + LIFE_YUN, may: '@lifecycle/' + LIFE_MAY }), scope, 4,
  );
  assert.equal(back.revision, 4);
  assert.deepEqual(back.groups[0].member_ids, [memberOf('yun'), memberOf('may')]);
  const sections = projectRosterSections(back, projected).sections;
  assert.deepEqual(sections[0].members.map(item => item.label), ['yun', 'may']);
  assert.equal(sections[0].missingCount, 0);
});

test('a round trip through the instance keeps the group membership', () => {
  const identities = agentIdentityMaps(agents, scope);
  const local = layoutWith([['g1', 'Research', [memberOf('yun'), memberOf('may')]]], []);
  const doc = layoutToHashi(local, scope, { identities });
  const back = hashiToLayout({ ...doc, groups: doc.groups, revision: 2 }, scope, 2, { identities });
  assert.deepEqual(back.groups[0].member_ids, local.groups[0].member_ids);
});

test('legacy names resolve the same way on every Workbench', () => {
  const identities = agentIdentityMaps(agents, scope);
  const doc = hashiDoc([['g1', 'Research', ['yun']]]);
  const retired = [makeRosterMemberId('hashi', scope, 'yun')];
  const observedDeparture = hashiToLayout(doc, scope, 2, { identities, retired });
  const freshWorkbench = hashiToLayout(doc, scope, 2, { identities });
  assert.deepEqual(observedDeparture, freshWorkbench);
  assert.deepEqual(freshWorkbench.groups[0].member_ids, retired);
  assert.equal(projectRosterSections(freshWorkbench, projected).sections[0].missingCount, 1);
});

test('a member whose Agent no longer exists is dropped from the write and reported', () => {
  const identities = agentIdentityMaps(agents, scope);
  const stale = makeRosterMemberId('hashi', scope, '@lifecycle/' + LIFE_GONE);
  const local = layoutWith([['g1', 'Research', [memberOf('yun'), stale]]], []);
  const omitted = [];
  const document = layoutToHashi(local, scope, { identities, onOmit: list => omitted.push(...list) });
  assert.deepEqual(document.groups[0].members, ['yun']);
  assert.deepEqual(omitted, [stale]);
  // A lifecycle id must never be sent as if it were an Agent name. It may only
  // appear in the identity map, where the instance expects exactly that.
  assert.ok(!JSON.stringify(document.groups).includes('@lifecycle/'));
  assert.ok(!JSON.stringify(document.ungrouped_members).includes('@lifecycle/'));
  assert.ok(!Object.keys(document.member_identities).some(name => name.includes('@lifecycle/')));
});

test('a name the instance knows but this one does not reads as a missing member', () => {
  const back = hashiToLayout(
    hashiDoc([['g1', 'Research', ['ghost']]]), scope, 1, { identities: agentIdentityMaps(agents, scope) },
  );
  assert.deepEqual(back.groups[0].member_ids, [makeRosterMemberId('hashi', scope, 'ghost')]);
  assert.equal(projectRosterSections(back, projected).sections[0].missingCount, 1);
});

test('the layout route pushes names and pulls lifecycle identities through the real Agent list', async t => {
  const { store, sourceStore } = setup(t);
  const calls = [];
  const bridgeRequest = async (apiPath, options = {}) => {
    calls.push({ apiPath, options });
    if (options.method === 'PUT') {
      const sent = JSON.parse(options.body);
      return { ok: true, status: 200, json: async () => ({ ...sent, revision: 2, ok: true }) };
    }
    return { ok: true, status: 200, json: async () => ({
      ...hashiDoc([['g1', 'Research', ['yun', 'may']]], [], 1),
      member_identities: { yun: '@lifecycle/' + LIFE_YUN, may: '@lifecycle/' + LIFE_MAY },
    }) };
  };
  const route = createRosterLayoutRouter({
    store, sourceStore, getConnection: () => connection, isAllowed: () => true,
    bridgeRequest, adminToken: () => '', isOperator: async () => true,
    getAgents: async () => agents,
  });

  const read = await invoke(route, { method: 'GET' });
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.groups[0].member_ids, [memberOf('yun'), memberOf('may')]);

  const write = await invoke(route, {
    method: 'PUT',
    headers: { 'X-Workbench-Group-Source': 'hashi' },
    body: rosterWriteBody(layoutWith([['g1', 'Research', [memberOf('yun'), memberOf('may')]]], []), 1),
  });
  assert.equal(write.status, 200);
  const sent = JSON.parse(calls.at(-1).options.body);
  assert.deepEqual(sent.groups[0].members, ['yun', 'may']);
  assert.deepEqual(sent.ungrouped_members, []);
  // Names on the wire stay names; the identities ride in their own field.
  assert.deepEqual(sent.member_identities, {
    yun: '@lifecycle/' + LIFE_YUN,
    may: '@lifecycle/' + LIFE_MAY,
  });
});

test('renaming through the editor preserves the recorded historical Agent', async t => {
  const { store, sourceStore } = setup(t);
  let remote = {
    ...hashiDoc([['g1', 'Research', ['yun']]], [], 3),
    member_identities: { yun: '@lifecycle/' + LIFE_GONE },
  };
  const route = createRosterLayoutRouter({
    store, sourceStore, getConnection: () => connection,
    isOperator: async () => true, getAgents: async () => agents,
    bridgeRequest: async (_path, options) => {
      if (options.method === 'PUT') {
        const { expected_revision, ...sent } = JSON.parse(options.body);
        assert.equal(expected_revision, remote.revision);
        const names = sent.groups.flatMap(group => group.members).concat(sent.ungrouped_members);
        if (new Set(names).size !== names.length) {
          return { ok: false, status: 400, json: async () => ({ error_code: 'roster_duplicate_member' }) };
        }
        remote = { ...sent, revision: expected_revision + 1 };
      }
      return { ok: true, status: 200, json: async () => remote };
    },
  });
  const loaded = (await invoke(route)).body;
  const draft = renameRosterGroup(materializeRosterDraft(loaded, projected), 'g1', 'Research renamed');
  assert.ok(draft.ungrouped_member_ids.includes(memberOf('yun')));
  const write = await invoke(route, {
    method: 'PUT',
    headers: { 'X-Workbench-Group-Source': 'hashi' },
    body: rosterWriteBody(draft),
  });
  assert.equal(write.status, 200);
  assert.deepEqual(remote.groups, [{ id: 'g1', name: 'Research renamed', members: ['yun'] }]);
  assert.equal(remote.member_identities.yun, '@lifecycle/' + LIFE_GONE);
  assert.deepEqual(write.body.groups[0].member_ids, loaded.groups[0].member_ids);
  assert.equal(projectRosterSections(write.body, projected).sections[0].missingCount, 1);
});


test('without an Agent list the bridge keeps the legacy name mapping', () => {
  const local = layoutWith([['g1', 'Research', [makeRosterMemberId('hashi', scope, 'yun')]]], []);
  assert.deepEqual(layoutToHashi(local, scope).groups, [
    { id: 'g1', name: 'Research', members: ['yun'] },
  ]);
  // No Agent list means no identity to send; the field stays empty and the
  // instance keeps whatever it had recorded.
  assert.deepEqual(layoutToHashi(local, scope).member_identities, {});
  assert.deepEqual(
    hashiToLayout(hashiDoc([['g1', 'Research', ['yun']]]), scope, 1).groups[0].member_ids,
    [makeRosterMemberId('hashi', scope, 'yun')],
  );
});


// ── the instance's stored identity is what every Workbench reads ────────────

const LIFE_OLD_YUN = 'f'.repeat(32);
const identityDoc = (members, identities) => ({
  ...hashiDoc([['g1', 'Research', members]], [], 3),
  member_identities: identities,
});

test('a group recorded for a departed Agent is missing on every Workbench, not just the one that saw it leave', () => {
  const identities = agentIdentityMaps(agents, scope);
  // The instance remembers which Agent the membership belonged to.
  const doc = identityDoc(['yun'], { yun: '@lifecycle/' + LIFE_OLD_YUN });
  const fromWorkbenchThatSawItLeave = hashiToLayout(doc, scope, 3, {
    identities, retired: [makeRosterMemberId('hashi', scope, 'yun')],
  });
  const fromAFreshWorkbench = hashiToLayout(doc, scope, 3, { identities });
  // Same answer on both, and the current `yun` — a different Agent under the
  // same name — is not silently placed into the old Agent's group.
  assert.deepEqual(
    fromWorkbenchThatSawItLeave.groups[0].member_ids,
    fromAFreshWorkbench.groups[0].member_ids,
  );
  assert.deepEqual(fromAFreshWorkbench.groups[0].member_ids, [
    makeRosterMemberId('hashi', scope, '@lifecycle/' + LIFE_OLD_YUN),
  ]);
  const sections = projectRosterSections(fromAFreshWorkbench, projected).sections;
  assert.equal(sections[0].members.length, 0);
  assert.equal(sections[0].missingCount, 1);
});

test('putting the new Agent into that group is what makes it show everywhere', () => {
  const identities = agentIdentityMaps(agents, scope);
  const local = layoutWith([['g1', 'Research', [memberOf('yun')]]], []);
  const document = layoutToHashi(local, scope, { identities });
  // The write now says which Agent this is, so the instance's old association
  // is replaced rather than left to a name that a stranger could inherit.
  assert.deepEqual(document.member_identities, { yun: '@lifecycle/' + LIFE_YUN });
  const back = hashiToLayout({ ...document, revision: 4 }, scope, 4, { identities });
  assert.deepEqual(back.groups[0].member_ids, [memberOf('yun')]);
  assert.equal(projectRosterSections(back, projected).sections[0].missingCount, 0);
});

test('an unusable stored identity falls back to the name instead of dropping the member', () => {
  const identities = agentIdentityMaps(agents, scope);
  // A document written by something else, or damaged: not a string at all.
  const back = hashiToLayout(
    identityDoc(['yun'], { yun: 42 }), scope, 3, { identities },
  );
  assert.deepEqual(back.groups[0].member_ids, [makeRosterMemberId('hashi', scope, 'yun')]);
  assert.equal(projectRosterSections(back, projected).sections[0].missingCount, 1);
});

// â”€â”€ the two write paths a stale page could take â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('a draft opened against the other source cannot be written onto this one', async t => {
  const { store, sourceStore } = setup(t);
  const writes = [];
  const route = createRosterLayoutRouter({
    store, sourceStore, getConnection: () => connection, isAllowed: () => true,
    adminToken: () => '', isOperator: async () => true, getAgents: async () => agents,
    bridgeRequest: async (_apiPath, options = {}) => {
      writes.push(options.method);
      if (options.method === 'PUT') {
        const sent = JSON.parse(options.body);
        return { ok: true, status: 200, json: async () => ({ ...sent, revision: 2, ok: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ ...hashiDoc([['g1', 'Research', ['yun']]], [], 1) }) };
    },
  });
  const local = layoutWith([['g1', 'Research', [memberOf('yun')]]], [], 1);
  // The editor captured "workbench" when it opened; the source is hashi now.
  const refused = await invoke(route, {
    method: 'PUT',
    body: rosterWriteBody(local, 1),
    headers: { 'X-Workbench-Group-Source': 'workbench' },
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error_code, 'roster_source_changed');
  assert.deepEqual(writes, [], 'a stale draft must not reach the instance at all');

  // The same request from a draft that knows the current source still saves.
  const accepted = await invoke(route, {
    method: 'PUT',
    body: rosterWriteBody(local, 1),
    headers: { 'X-Workbench-Group-Source': 'hashi' },
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(writes, ['GET', 'PUT']);
});

test('an old page asking for a sync preview is refused instead of copying', async t => {
  const { store, sourceStore } = setup(t);
  const calls = [];
  const route = createRosterSyncRouter({
    store, sourceStore, getConnection: () => connection, isAllowed: () => true,
    isOperator: async () => true, adminToken: () => '',
    bridgeRequest: async (apiPath, options = {}) => {
      calls.push({ apiPath, method: options.method });
      if (options.method === 'PUT') {
        const sent = JSON.parse(options.body);
        return { ok: true, status: 200, json: async () => ({ ...sent, revision: 2, ok: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ ...hashiDoc([['g1', 'Research', ['yun']]], [], 1) }) };
    },
  });
  const refused = await invoke(route, {
    method: 'POST', body: { direction: 'workbench_to_hashi', dry_run: true },
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error_code, 'roster_sync_preview_removed');
  assert.deepEqual(calls, [], 'a preview request must read and write nothing');

  // The one-click button (no dry_run) is untouched and still copies.
  const accepted = await invoke(route, { method: 'POST', body: { direction: 'workbench_to_hashi' } });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.deepEqual(calls.map(call => call.method), ['GET', 'PUT']);
});

test('the old apply step is refused too, not just the preview', async t => {
  const { store, sourceStore } = setup(t);
  const calls = [];
  const route = createRosterSyncRouter({
    store, sourceStore, getConnection: () => connection, isAllowed: () => true,
    isOperator: async () => true, adminToken: () => '',
    bridgeRequest: async (apiPath, options = {}) => {
      calls.push({ apiPath, method: options.method });
      if (options.method === 'PUT') {
        const sent = JSON.parse(options.body);
        return { ok: true, status: 200, json: async () => ({ ...sent, revision: 2, ok: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ ...hashiDoc([['g1', 'Research', ['yun']]], [], 1) }) };
    },
  });
  // What the removed page sent when its "Apply" button was pressed: the plan it
  // approved, not a direction alone. The plan is from before the target gained
  // a group, so copying it would overwrite that group.
  const refused = await invoke(route, {
    method: 'POST',
    body: { direction: 'workbench_to_hashi', dry_run: false, expected: { groups: 1, revision: 1 } },
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error_code, 'roster_sync_preview_removed');
  assert.deepEqual(calls, [], 'an old apply must read and write nothing');

  // A body that only names the direction is the current one-click contract.
  const accepted = await invoke(route, { method: 'POST', body: { direction: 'workbench_to_hashi' } });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.deepEqual(calls.map(call => call.method), ['GET', 'PUT']);
});

test('a write that does not say which source it is for is refused', async t => {
  const { store, sourceStore } = setup(t);
  const writes = [];
  const route = createRosterLayoutRouter({
    store, sourceStore, getConnection: () => connection, isAllowed: () => true,
    adminToken: () => '', isOperator: async () => true, getAgents: async () => agents,
    bridgeRequest: async (_apiPath, options = {}) => {
      writes.push(options.method);
      if (options.method === 'PUT') {
        const sent = JSON.parse(options.body);
        return { ok: true, status: 200, json: async () => ({ ...sent, revision: 2, ok: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ ...hashiDoc([['g1', 'Research', ['yun']]], [], 1) }) };
    },
  });
  const local = layoutWith([['g1', 'Research', [memberOf('yun')]]], [], 1);
  // An older roster client sends no source marker at all. Both sides number
  // their revisions independently, so it could be a draft of either one,
  // including one saved before the source moved.
  const refused = await invoke(route, { method: 'PUT', body: rosterWriteBody(local, 1) });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error_code, 'roster_source_changed');
  assert.deepEqual(writes, [], 'a write of unknown origin must not reach the instance');

  // Saying which side it is for is all the current editor has to do.
  const accepted = await invoke(route, {
    method: 'PUT',
    body: rosterWriteBody(local, 1),
    headers: { 'X-Workbench-Group-Source': 'hashi' },
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(writes, ['GET', 'PUT']);
});
