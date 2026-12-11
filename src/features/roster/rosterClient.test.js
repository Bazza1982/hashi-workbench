import test from 'node:test';
import assert from 'node:assert/strict';
import { RosterLayoutClient } from './rosterClient.js';
import { emptyRosterLayout } from '../../../shared/roster_layout_contract.js';
const a = { connectionId: 'a', endpointFingerprint: 'a' }; const b = { connectionId: 'b', endpointFingerprint: 'b' };
const response = (payload, status = 200) => ({ ok: status < 400, status, json: async () => payload });
function deferred() { let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
test('late A response cannot replace B, even when the transport ignores abort', async () => {
  const pending = []; const client = new RosterLayoutClient({ fetchImpl: () => { const item = deferred(); pending.push(item); return item.promise; } });
  client.setContext(a); const old = client.load(); client.setContext(b); const latest = client.load();
  pending[1].resolve(response(emptyRosterLayout('b'))); await latest;
  pending[0].resolve(response(emptyRosterLayout('a'))); await old;
  assert.equal(client.state.layout.scope_id, 'b'); client.dispose();
});
test('out-of-order reads cannot downgrade a newer saved revision', async () => {
  const pending = []; const client = new RosterLayoutClient({ fetchImpl: () => { const item = deferred(); pending.push(item); return item.promise; } });
  client.setContext(a); const old = client.load(); const latest = client.load();
  pending[1].resolve(response({ ...emptyRosterLayout('s'), revision: 8 })); await latest;
  pending[0].resolve(response({ ...emptyRosterLayout('s'), revision: 7 })); await old;
  assert.equal(client.state.layout.revision, 8); client.dispose();
});
test('read failure retains last-good layout and explicitly marks stale', async () => {
  let fail = false; const client = new RosterLayoutClient({ fetchImpl: async () => { if (fail) throw new Error(); return response(emptyRosterLayout('s')); } });
  client.setContext(a); await client.load(); fail = true; await client.load();
  assert.equal(client.state.status, 'stale'); assert.equal(client.state.layout.scope_id, 's'); client.dispose();
});
test('revision conflict preserves caller draft and never automatically retries PUT', async () => {
  let puts = 0; const client = new RosterLayoutClient({ fetchImpl: async (_url, options) => {
    if (options.method === 'PUT') { puts++; return response({ error_code: 'roster_revision_conflict' }, 409); }
    return response(emptyRosterLayout('s'));
  } });
  client.setContext(a); await client.load(); const draft = { ...client.state.layout, groups: [{ id: 'g', name: 'Mine', member_ids: [] }] };
  const before = JSON.stringify(draft); const result = await client.save(draft, 0);
  assert.equal(result.code, 'roster_revision_conflict'); assert.equal(puts, 1); assert.equal(JSON.stringify(draft), before); client.dispose();
});
test('lost PUT response is reconciled by GET without a second write', async () => {
  let committed = emptyRosterLayout('s'); let puts = 0;
  const client = new RosterLayoutClient({ fetchImpl: async (_url, options) => {
    if (options.method === 'PUT') { puts++; const body = JSON.parse(options.body); committed = { schema_version: 1, scope_id: body.scope_id,
      revision: 1, groups: body.groups, ungrouped_member_ids: body.ungrouped_member_ids }; throw new Error('response lost'); }
    return response(committed);
  } });
  client.setContext(a); await client.load();
  const result = await client.save({ ...client.state.layout, groups: [{ id: 'g', name: 'New', member_ids: [] }] }, 0);
  assert.equal(result.ok, true); assert.equal(result.reconciled, true); assert.equal(puts, 1); client.dispose();
});
test('unknown first-load state is not an empty writable layout', async () => {
  const client = new RosterLayoutClient({ fetchImpl: async () => { throw new Error('offline'); } });
  client.setContext(a); await client.load(); assert.equal(client.state.layout, null); assert.equal(client.state.status, 'error');
  assert.equal((await client.save(emptyRosterLayout('s'), 0)).ok, false); client.dispose();
});
test('a delayed pre-save GET failure cannot mark a successful commit stale', async () => {
  const waiting = deferred(); let reads = 0;
  const client = new RosterLayoutClient({ fetchImpl: async (_url, options) => {
    if (options.method === 'GET') return ++reads === 1 ? response(emptyRosterLayout('s')) : waiting.promise;
    const body = JSON.parse(options.body);
    return response({ schema_version: 1, scope_id: 's', revision: 1, groups: body.groups, ungrouped_member_ids: [] });
  } });
  client.setContext(a); await client.load(); const pending = client.load();
  assert.equal((await client.save({ ...client.state.layout, groups: [{ id: 'g', name: 'Saved', member_ids: [] }] }, 0)).ok, true);
  waiting.reject(new Error('late read failed')); await pending;
  assert.equal(client.state.status, 'ready'); assert.equal(client.state.layout.revision, 1); client.dispose();
});

// The two sources keep independent revision sequences: a HASHI revision 2 is
// not "older" than a Workbench revision 7, and treating it that way is what
// left the old groups on screen after the operator changed the source.
const withHeaders = (payload, source, status = 200) => ({
  ok: status < 400, status,
  headers: { get: name => (name.toLowerCase() === 'x-workbench-group-source' ? source : null) },
  json: async () => payload,
});

test('a lower revision from the other source is accepted, not ignored as stale', async () => {
  const answers = [
    withHeaders({ ...emptyRosterLayout('a'), revision: 7, groups: [{ id: 'local', name: 'Local', member_ids: [] }] }, 'workbench'),
    withHeaders({ ...emptyRosterLayout('a'), revision: 2, groups: [{ id: 'shared', name: 'Shared', member_ids: [] }] }, 'hashi'),
  ];
  const client = new RosterLayoutClient({ fetchImpl: async () => answers.shift() });
  client.setContext(a); await client.load();
  assert.equal(client.state.layout.groups[0].id, 'local');
  assert.equal(client.state.source, 'workbench');
  await client.load();
  assert.equal(client.state.layout.groups[0].id, 'shared', 'the instance groups replace the local ones');
  assert.equal(client.state.layout.revision, 2);
  assert.equal(client.state.source, 'hashi');
  client.dispose();
});

test('a draft opened under the other source is never written after the switch', async () => {
  // The draft remembers the authority it was opened against. After a switch the
  // live source differs, so the save is refused locally: no PUT, no overwrite.
  const seen = [];
  const client = new RosterLayoutClient({ fetchImpl: async (url, init) => {
    seen.push(init.method);
    return withHeaders(emptyRosterLayout('a', { groups: [], revision: 3 }), 'hashi');
  } });
  client.setContext(a); await client.load();
  const result = await client.save({ ...client.state.layout, groups: [] }, 3, 'workbench');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'roster_source_changed');
  assert.deepEqual(seen, ['GET'], 'nothing was written to either side');
  client.dispose();
});

test('the save carries the source the draft was built from', async () => {
  const seen = [];
  const client = new RosterLayoutClient({ fetchImpl: async (url, init) => {
    // The client also asks this machine for an operator ticket before a write;
    // that is not a roster request, so the record stays about the roster API.
    if (String(url).includes('/api/roster/v1/layout')) seen.push({ method: init.method, source: init.headers['X-Workbench-Group-Source'] });
    return withHeaders(emptyRosterLayout('a', { groups: [], revision: 1 }), 'hashi');
  } });
  client.setContext(a); await client.load();
  await client.save({ ...client.state.layout, groups: [], revision: 1 }, 1);
  assert.deepEqual(seen.map(entry => entry.method), ['GET', 'PUT']);
  assert.deepEqual(seen.map(entry => entry.source), [undefined, 'hashi'], 'the read names no source; the write names the one the draft came from');
  client.dispose();
});

test('a draft from the other source is refused and the view asks for a reload', async () => {
  const client = new RosterLayoutClient({ fetchImpl: async (url, init) => {
    if (init.method === 'PUT') return response({ error_code: 'roster_source_changed' }, 409);
    return withHeaders(emptyRosterLayout('a', { groups: [], revision: 1 }), 'workbench');
  } });
  client.setContext(a); await client.load();
  const saved = await client.save({ ...client.state.layout, revision: 1 }, 1);
  assert.equal(saved.ok, false);
  assert.equal(saved.code, 'roster_source_changed');
  assert.equal(client.state.status, 'stale');
  client.dispose();
});


test('an answer served from the offline cache is shown but cannot be edited', async () => {
  const headers = { get: key => (key === 'X-Workbench-Group-Stale' ? '1' : null) };
  const client = new RosterLayoutClient({
    fetchImpl: async () => ({ ok: true, status: 200, headers, json: async () => emptyRosterLayout('s') }),
  });
  client.setContext(a);
  await client.load();
  assert.equal(client.state.status, 'stale');
  assert.equal(client.state.layout.scope_id, 's');
  const refused = await client.save(emptyRosterLayout('s'), 0, 'hashi');
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'roster_not_ready');
  client.dispose();
});