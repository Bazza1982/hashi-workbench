import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { RosterLayoutStore, rosterConnectionContext, createRosterLayoutRouter } from './roster_layout_store.js';
import { makeRosterMemberId, rosterWriteBody } from '../shared/roster_layout_contract.js';
const connection = { id: 'test', remote_url: 'http://127.0.0.1:9999', enabled: true };
const context = rosterConnectionContext(connection);
function setup(t, options = {}) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-roster-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return new RosterLayoutStore({ env: {}, stateDir: dir, ...options }); }
function bodyFor(store, scope, name = 'Synthetic group') { const current = store.get(scope);
  return rosterWriteBody({ ...current, groups: [{ id: 'g', name, member_ids: [makeRosterMemberId('hashi', scope, 'a')] }] }); }
function body(store, name = 'Synthetic group') { return bodyFor(store, context.scopeId, name); }
test('GET on a new store has no disk writes; no-op PUT does not create state', t => {
  const store = setup(t); const empty = store.get(context.scopeId); assert.equal(empty.revision, 0);
  assert.equal(store.put(context.scopeId, rosterWriteBody(empty)).revision, 0); assert.equal(fs.existsSync(store.filePath), false);
});
test('save survives process/store reload; CAS rejects stale writers and no-op preserves revision', t => {
  const store = setup(t); const desired = body(store); const first = store.put(context.scopeId, desired);
  assert.equal(first.revision, 1); assert.throws(() => store.put(context.scopeId, desired), { code: 'roster_revision_conflict' });
  const reload = new RosterLayoutStore({ filePath: store.filePath }); assert.deepEqual(reload.get(context.scopeId), first);
  assert.equal(reload.put(context.scopeId, rosterWriteBody(first)).revision, 1);
});
test('connection id owns the durable layout while endpoint changes remain request-fenced', t => {
  const store = setup(t);
  const moved = rosterConnectionContext({ ...connection, remote_url: 'https://example.invalid' });
  const other = rosterConnectionContext({ ...connection, id: 'other' });
  assert.equal(context.scopeId, moved.scopeId);
  assert.notEqual(context.endpointFingerprint, moved.endpointFingerprint);
  assert.notEqual(context.legacyScopeId, moved.legacyScopeId);
  assert.notEqual(context.scopeId, other.scopeId); store.put(context.scopeId, body(store));
  assert.equal(store.get(other.scopeId).revision, 0);
  assert.throws(() => store.put(other.scopeId, { ...body(store), scope_id: other.scopeId }), { code: 'roster_member_scope_mismatch' });
});
test('first read migrates the endpoint-bound v1 layout without losing groups or member order', t => {
  const store = setup(t);
  store.put(context.legacyScopeId, bodyFor(store, context.legacyScopeId, 'Recovered group'));
  const migrated = store.get(context.scopeId, { legacyScope: context.legacyScopeId });
  assert.equal(migrated.scope_id, context.scopeId);
  assert.equal(migrated.revision, 1);
  assert.equal(migrated.groups[0].name, 'Recovered group');
  assert.deepEqual(migrated.groups[0].member_ids, [makeRosterMemberId('hashi', context.scopeId, 'a')]);
  assert.deepEqual(new RosterLayoutStore({ filePath: store.filePath }).get(context.scopeId), migrated);
});
test('bad JSON and unsupported versions are preserved, never recovered to an empty file', t => {
  const store = setup(t);
  for (const text of ['{bad', '{"schema_version":2,"layouts":{}}']) {
    fs.writeFileSync(store.filePath, text); assert.throws(() => store.get(context.scopeId)); assert.equal(fs.readFileSync(store.filePath, 'utf8'), text);
  }
});
test('write/rename failures preserve previous committed state and clean temporary files', t => {
  const store = setup(t); store.put(context.scopeId, body(store)); const before = fs.readFileSync(store.filePath, 'utf8');
  const broken = new RosterLayoutStore({ filePath: store.filePath, io: { ...fs, renameSync() { throw new Error('injected'); } } });
  assert.throws(() => broken.put(context.scopeId, body(store, 'replacement')), { code: 'roster_storage_unavailable' });
  assert.equal(fs.readFileSync(store.filePath, 'utf8'), before); assert.equal(fs.readdirSync(path.dirname(store.filePath)).length, 1);
});
test('pre-commit context fence rejects a source change without publishing', t => {
  const store = setup(t); let checks = 0;
  assert.throws(() => store.put(context.scopeId, body(store), () => { if (++checks === 2) throw new Error('changed'); }));
  assert.equal(fs.existsSync(store.filePath), false);
});
test('confirmed departures persistently remove both grouped and ungrouped references without losing offline peers', t => {
  const store=setup(t), scope=context.scopeId;
  const moved=makeRosterMemberId('hashi',scope,'@lifecycle/'+'a'.repeat(32));
  const legacy=makeRosterMemberId('hashi',scope,'departed');
  const offline=makeRosterMemberId('hashi',scope,'@lifecycle/'+'b'.repeat(32));
  const recreated=makeRosterMemberId('hashi',scope,'@lifecycle/'+'c'.repeat(32));
  const first=store.put(scope,{schema_version:1,scope_id:scope,expected_revision:0,
    groups:[{id:'engineering',name:'Engineering',member_ids:[moved,offline,recreated]}],
    ungrouped_member_ids:[legacy]});
  const result=store.retireMembers(scope,[moved,legacy]);
  assert.deepEqual(result.groups,[{id:'engineering',name:'Engineering',member_ids:[offline,recreated]}]);
  assert.deepEqual(result.ungrouped_member_ids,[]);
  assert.equal(result.revision,first.revision+1);
  assert.throws(()=>store.put(scope,rosterWriteBody(first)),{code:'roster_revision_conflict'});
  const reopened=new RosterLayoutStore({filePath:store.filePath});
  assert.deepEqual(reopened.get(scope),result);
  assert.deepEqual(reopened.retireMembers(scope,[moved,legacy]),result);
  assert.throws(()=>reopened.put(scope,{...rosterWriteBody(result),
    groups:[{...result.groups[0],member_ids:[...result.groups[0].member_ids,moved]}]}),
    {code:'roster_revision_conflict'},'a refreshed editor cannot reintroduce a departed identity');
  const elsewhere=rosterConnectionContext({...connection,id:'target'}).scopeId;
  const targetMember=makeRosterMemberId('hashi',elsewhere,'@lifecycle/'+'a'.repeat(32));
  const target=reopened.put(elsewhere,{schema_version:1,scope_id:elsewhere,expected_revision:0,
    groups:[{id:'g',name:'Target',member_ids:[targetMember]}],ungrouped_member_ids:[]});
  assert.deepEqual(reopened.get(elsewhere),target,'source cleanup cannot change destination grouping');
});
test('departure publication is fenced and storage failure does not manufacture cleanup', t=>{
  const store=setup(t), scope=context.scopeId;
  const first=store.put(scope,body(store));
  assert.throws(()=>store.retireMembers(scope,first.groups[0].member_ids,{assertCurrent(){throw new Error('source changed');}}), /source changed/);
  assert.deepEqual(store.get(scope),first);
});
function invoke(handler, { method = 'GET', body, headers = {} } = {}) {
  const values = Object.fromEntries(Object.entries({ Host: 'localhost', 'X-Workbench-Connection-Id': context.connectionId,
    'X-Workbench-Connection-Scope': context.endpointFingerprint, ...headers }).map(([key, value]) => [key.toLowerCase(), value]));
  const result = { status: 200, headers: {} };
  const res = { set(key, value) { result.headers[key] = value; return this; }, status(value) { result.status = value; return this; }, json(value) { result.body = value; return this; } };
  handler({ method, body, path: '/', get: key => values[key.toLowerCase()] }, res, () => { result.status = 404; }); return result;
}
/** The same request, awaited: the HASHI path is asynchronous, the sync helper above is not. */
async function invokeAwaited(handler, options = {}) {
  const values = Object.fromEntries(Object.entries({ Host: 'localhost', 'X-Workbench-Connection-Id': context.connectionId,
    'X-Workbench-Connection-Scope': context.endpointFingerprint, ...(options.headers || {}) }).map(([key, value]) => [key.toLowerCase(), value]));
  const result = { status: 200, headers: {} };
  const res = { set(key, value) { result.headers[key] = value; return this; }, status(value) { result.status = value; return this; }, json(value) { result.body = value; return this; } };
  await handler({ method: options.method || 'GET', body: options.body, path: '/', get: key => values[key.toLowerCase()] }, res, () => { result.status = 404; });
  return result;
}
test('route enforces local origin, expected source, version, method and body limit', t => {
  const store = setup(t); const handler = createRosterLayoutRouter({ store, getConnection: () => connection });
  assert.equal(invoke(handler).status, 200);
  assert.equal(invoke(handler, { headers: { Origin: 'https://malicious.invalid' } }).status, 403);
  assert.equal(invoke(handler, { headers: { 'X-Workbench-Connection-Id': 'other' } }).status, 409);
  assert.equal(invoke(handler, { method: 'DELETE' }).status, 405);
  assert.equal(invoke(handler, { method: 'PUT', body: { ...body(store), schema_version: 99 } }).status, 409);
  assert.equal(invoke(handler, { method: 'PUT', body: { extra: 'x'.repeat(1048576) } }).status, 413);
  assert.equal(invoke(createRosterLayoutRouter({ store, getConnection: () => null })).status, 503);
});
test('two independent loopback HTTP clients conflict safely and see the same committed result', async t => {
  const store = setup(t); const handler = createRosterLayoutRouter({ store, getConnection: () => connection });
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    req.body = raw ? JSON.parse(raw) : undefined; req.path = '/'; req.get = key => req.headers[key.toLowerCase()];
    res.set = (key, value) => { res.setHeader(key, value); return res; };
    res.status = value => { res.statusCode = value; return res; };
    res.json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return res; };
    handler(req, res, () => res.end());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/roster/v1/layout`;
  const headers = { 'Content-Type': 'application/json', 'X-Workbench-Connection-Id': context.connectionId, 'X-Workbench-Connection-Scope': context.endpointFingerprint };
  const a = await (await fetch(url, { headers })).json(); const b = await (await fetch(url, { headers })).json();
  assert.equal(a.revision, b.revision);
  const mutation = body(store);
  const results = await Promise.all([fetch(url, { method: 'PUT', headers, body: JSON.stringify(mutation) }), fetch(url, { method: 'PUT', headers, body: JSON.stringify(mutation) })]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  assert.equal((await (await fetch(url, { headers })).json()).revision, 1);
});

test('one unreadable saved scope does not take the other scopes down', t => {
  const store = setup(t);
  const healthy = store.put(context.scopeId, body(store, 'Healthy group'));
  const brokenScope = `roster-${'f'.repeat(64)}`;
  const raw = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  raw.layouts[brokenScope] = { schema_version: 1, scope_id: brokenScope, revision: 0, groups: 'nonsense', ungrouped_member_ids: [] };
  raw.retired_members = { ...raw.retired_members, [brokenScope]: ['not-a-member-id'] };
  fs.writeFileSync(store.filePath, JSON.stringify(raw));

  const reopened = new RosterLayoutStore({ filePath: store.filePath });
  assert.deepEqual(reopened.get(context.scopeId), healthy);
  assert.deepEqual(reopened.skippedScopes, [brokenScope, brokenScope]);
  // The healthy scope is still writable, so the file is not stuck read-only.
  assert.equal(reopened.put(context.scopeId, body(reopened, 'Renamed group')).groups[0].name, 'Renamed group');
});

test('an unreachable instance serves the cached groups and marks the answer stale', async t => {
  const store = setup(t);
  const cached = store.put(context.scopeId, body(store, 'Cached group'));
  assert.equal(store.cacheHashiLayout(context.scopeId, cached), true);
  // A new process reads the cache from disk, not from memory.
  const reopened = new RosterLayoutStore({ filePath: store.filePath });
  assert.deepEqual(reopened.readHashiCache(context.scopeId).layout, cached);

  const sourceStore = { read: () => ({ schema_version: 1, source: 'hashi', revision: 1 }) };
  const offline = createRosterLayoutRouter({
    store: reopened, sourceStore, getConnection: () => connection,
    bridgeRequest: async () => { throw new Error('offline'); }, isOperator: async () => true,
  });
  const answer = await invokeAwaited(offline);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers['X-Workbench-Group-Stale'], '1');
  assert.equal(answer.body.groups[0].name, 'Cached group');

  // No connection at all is the same outage, not a different failure.
  const unplugged = createRosterLayoutRouter({
    store: reopened, sourceStore, getConnection: () => connection, isOperator: async () => true,
  });
  const fromCache = await invokeAwaited(unplugged);
  assert.equal(fromCache.status, 200);
  assert.equal(fromCache.headers['X-Workbench-Group-Stale'], '1');

  // A refusal is an answer about authority, not an outage: never hidden by the cache.
  const denied = createRosterLayoutRouter({
    store: reopened, sourceStore, getConnection: () => connection, isOperator: async () => true,
    bridgeRequest: async () => ({ ok: false, status: 403, json: async () => ({}) }),
  });
  const refused = await invokeAwaited(denied);
  assert.equal(refused.status, 502);
  assert.equal(refused.headers['X-Workbench-Group-Stale'], undefined);
  assert.equal(refused.body.error_code, 'roster_source_denied');

  // A write still needs the live instance: the cache is read-only.
  const write = await invokeAwaited(offline, { method: 'PUT', body: body(reopened, 'Edited group'), headers: { 'X-Workbench-Group-Source': 'hashi' } });
  assert.equal(write.status, 503);
  assert.equal(write.headers['X-Workbench-Group-Stale'], undefined);
});

test('a live answer refreshes the cache and is not marked stale', async t => {
  const store = setup(t);
  const sourceStore = { read: () => ({ schema_version: 1, source: 'hashi', revision: 1 }) };
  const document = { revision: 7, groups: [{ id: 'g', name: 'Live group', member_ids: [] }], ungrouped_members: [] };
  const router = createRosterLayoutRouter({
    store, sourceStore, getConnection: () => connection, isOperator: async () => true,
    bridgeRequest: async () => ({ ok: true, status: 200, json: async () => document }),
  });
  const answer = await invokeAwaited(router);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers['X-Workbench-Group-Stale'], undefined);
  assert.equal(answer.body.groups[0].name, 'Live group');
  const cached = new RosterLayoutStore({ filePath: store.filePath }).readHashiCache(context.scopeId);
  assert.equal(cached.layout.groups[0].name, 'Live group');
});

test('saving one scope keeps the scopes this read could not parse on disk', t => {
  const store = setup(t);
  const other = `roster-${'e'.repeat(64)}`;
  store.put(context.scopeId, bodyFor(store, context.scopeId, 'Healthy A'));
  store.put(other, bodyFor(store, other, 'Healthy B'));
  const raw = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  // One bad field in B only: B's groups stay on disk, just unreadable here.
  raw.layouts[other].revision = 'corrupt';
  fs.writeFileSync(store.filePath, JSON.stringify(raw));

  const reopened = new RosterLayoutStore({ filePath: store.filePath });
  assert.equal(reopened.get(context.scopeId).groups[0].name, 'Healthy A');
  assert.deepEqual(reopened.skippedScopes, [other]);

  // Renaming A must not delete the scope it merely failed to parse.
  assert.equal(reopened.put(context.scopeId, bodyFor(reopened, context.scopeId, 'Renamed A')).groups[0].name, 'Renamed A');
  const saved = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  assert.equal(saved.layouts[context.scopeId].groups[0].name, 'Renamed A');
  assert.deepEqual(saved.layouts[other], raw.layouts[other]);
  // A second write through the same store keeps it as well.
  const again = new RosterLayoutStore({ filePath: store.filePath });
  again.put(context.scopeId, bodyFor(again, context.scopeId, 'Renamed twice'));
  assert.deepEqual(JSON.parse(fs.readFileSync(store.filePath, 'utf8')).layouts[other], raw.layouts[other]);
});

test('a skipped record still owns its scope slot when capacity is judged', t => {
  const store = setup(t);
  const scopes = Array.from({ length: 256 }, (_, index) => `roster-${String(index).padStart(64, '0')}`);
  const layouts = {};
  for (const scope of scopes) {
    layouts[scope] = { schema_version: 1, scope_id: scope, revision: 1, groups: [], ungrouped_member_ids: [] };
  }
  // The file is at the limit already; one of its records cannot be validated.
  const broken = scopes[200];
  layouts[broken].revision = 'corrupt';
  fs.writeFileSync(store.filePath, JSON.stringify({
    schema_version: 1, layouts, retired_members: {}, completed_departures: {},
  }));

  const reopened = new RosterLayoutStore({ filePath: store.filePath });
  assert.equal(Object.keys(reopened.load().layouts).length, 255);
  assert.deepEqual(reopened.skippedScopes, [broken]);

  // A new scope would be the 257th record on disk. Counting only the entries
  // this read could validate used to allow it and write a file the next read
  // rejects as corrupt.
  const fresh = `roster-${'f'.repeat(64)}`;
  assert.throws(() => reopened.put(fresh, bodyFor(reopened, fresh, 'New group')), { code: 'roster_limit' });
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(store.filePath, 'utf8')).layouts).length, 256);

  // A scope that already owns a slot is still writable at the limit, and the
  // unreadable record survives both writes.
  assert.equal(reopened.put(scopes[0], bodyFor(reopened, scopes[0], 'Renamed group')).revision, 2);
  const saved = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  assert.equal(Object.keys(saved.layouts).length, 256);
  assert.deepEqual(saved.layouts[broken], layouts[broken]);
  const reread = new RosterLayoutStore({ filePath: store.filePath });
  assert.equal(Object.keys(reread.load().layouts).length, 255);
  assert.deepEqual(reread.skippedScopes, [broken]);
  assert.equal(reread.get(scopes[0]).groups[0].name, 'Renamed group');
});