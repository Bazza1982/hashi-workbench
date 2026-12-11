import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatDraftStore } from '../../../server/chat_draft_store.js';
import { composerDraftKey, readComposerDraft, writeComposerDraft } from './composerDraftPolicy.js';

const storage = () => {
  const values = new Map();
  return { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,String(v)), removeItem: k => values.delete(k) };
};
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-device-client-'));
  const previous = { storage: globalThis.localStorage, fetch: globalThis.fetch };
  const store = new ChatDraftStore({ stateDir: dir });
  globalThis.localStorage = storage();
  const send = async (_url, options) => {
    const result = store.sync(JSON.parse(options.body));
    return { status: result.ok ? 200 : 409, ok: result.ok, json: async () => result };
  };
  globalThis.fetch = send;
  const client = await import(`./composerDraftSync.js?device-test=${Math.random()}`);
  const scope = client.getComposerDraftScope('synthetic', 'test-agent');
  const key = composerDraftKey('synthetic', 'test-agent');
  const edit = (text, selectedClient = client) => {
    selectedClient.recordComposerDraftLocalEdit(scope, key, text, []);
    writeComposerDraft(key, text);
  };
  const readServer = () => store.sync({ schema_version: 1, scopes: [{ scope_token: scope }] }).scopes[0];
  t.after(() => {
    client.resetDraftSyncStateForTesting();
    if (previous.storage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous.storage;
    globalThis.fetch = previous.fetch;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { client, scope, key, edit, send, readServer, store };
}

function seedRemoteClear(f) {
  for (const text of ['Earlier remote draft', '']) {
    f.store.sync({ schema_version: 1, scopes: [{ scope_token: f.scope,
      mutation: { base_revision: f.readServer().revision, client_mutation_id: text ? 'seed-save' : 'seed-clear', text } }] });
  }
  assert.equal(f.readServer().deleted, true);
}

for (const method of ['pull', 'batch']) {
  test(method + ': fresh live input acknowledges an empty remote baseline without conflict', async t => {
    const f = await fixture(t);
    seedRemoteClear(f);
    f.edit('A genuinely new draft');
    if (method === 'pull') await f.client.pullDraftFromServer(f.scope, f.key, readComposerDraft(f.key));
    else await f.client.syncAgentsDrafts('synthetic', [{ id: 'test-agent' }]);
    assert.equal(f.readServer().text, 'A genuinely new draft');
    assert.equal(readComposerDraft(f.key), 'A genuinely new draft');
  });
}

test('restoring an unacknowledged draft is not fresh live input and cannot revive a remote clear', async t => {
  const f = await fixture(t);
  seedRemoteClear(f);
  f.edit('Unacknowledged offline draft');
  writeComposerDraft(f.key, 'Unacknowledged offline draft', undefined,
    { activityAt: Date.parse(f.readServer().updated_at) + 1 });
  f.client.resetDraftSyncStateForTesting();
  const result = await f.client.pullDraftFromServer(f.scope, f.key, readComposerDraft(f.key));
  assert.equal(result.conflict, true);
  assert.equal(f.readServer().deleted, true);
  assert.equal(readComposerDraft(f.key), 'Unacknowledged offline draft');
});

test('a concurrent remote edit after fresh-input hydration still fails compare-and-swap', async t => {
  const f = await fixture(t);
  seedRemoteClear(f);
  f.edit('New local draft');
  let intercepted = false;
  globalThis.fetch = async (url, options) => {
    const result = await f.send(url, options);
    if (!intercepted && !JSON.parse(options.body).scopes.some(s => s.mutation)) {
      intercepted = true;
      f.store.sync({ schema_version: 1, scopes: [{ scope_token: f.scope,
        mutation: { base_revision: f.readServer().revision, client_mutation_id: 'concurrent-remote',
          text: 'Remote new draft', revive_deleted: true } }] });
      assert.equal(f.readServer().text, 'Remote new draft');
    }
    return result;
  };
  const result = await f.client.pullDraftFromServer(f.scope, f.key, readComposerDraft(f.key));
  assert.equal(result.conflict, true);
  assert.equal(f.readServer().text, 'Remote new draft');
  assert.equal(readComposerDraft(f.key), 'New local draft');
});

test('client reconnect after a lost save acknowledgement keeps the newer same-device edit', async t => {
  const f = await fixture(t);
  f.edit('V1');
  globalThis.fetch = async (...args) => { await f.send(...args); throw new Error('synthetic lost acknowledgement'); };
  assert.equal((await f.client.syncDraftToServer(f.scope, f.key, 'V1', { immediate: true })).offline, true);
  f.edit('V2');
  globalThis.fetch = f.send;
  const saved = await f.client.syncDraftToServer(f.scope, f.key, 'V2', { immediate: true });
  assert.equal(saved.ok, true);
  assert.equal(saved.conflict, undefined);
  assert.equal(f.readServer().text, 'V2');
});

test('reload recovers the saved baseline and unsaved edit without a same-device conflict', async t => {
  const f = await fixture(t);
  f.edit('saved V1');
  await f.client.syncDraftToServer(f.scope, f.key, 'saved V1', { immediate: true });
  f.edit('local V2 before reload');
  f.client.resetDraftSyncStateForTesting();
  const result = await f.client.pullDraftFromServer(f.scope, f.key, 'local V2 before reload');
  assert.notEqual(result.conflict, true);
  assert.equal(readComposerDraft(f.key), 'local V2 before reload');
  assert.equal(f.readServer().text, 'local V2 before reload');
});

test('another tab can select a newer draft directly and delayed old-tab writes cannot reverse it', async t => {
  const f = await fixture(t);
  const second = await import(`./composerDraftSync.js?second-tab=${Math.random()}`);
  t.after(() => second.resetDraftSyncStateForTesting());
  f.edit('tab A');
  await f.client.syncDraftToServer(f.scope, f.key, 'tab A', { immediate: true });
  await second.pullDraftFromServer(f.scope, f.key, 'tab A');
  f.edit('tab B is newer', second);
  assert.equal((await second.syncDraftToServer(f.scope, f.key, 'tab B is newer', { immediate: true })).ok, true);
  const late = await f.client.syncDraftToServer(f.scope, f.key, 'tab A', { immediate: true });
  assert.equal(late.ok, true);
  assert.equal(late.conflict, undefined);
  assert.equal(f.readServer().text, 'tab B is newer');
  assert.equal(readComposerDraft(f.key), 'tab B is newer');
});

test('a late acknowledgement does not apply its old text to a newly edited draft', async t => {
  const f = await fixture(t);
  f.edit('V1');
  let release;
  const responseGate = new Promise(resolve => { release = resolve; });
  let committed;
  const committedGate = new Promise(resolve => { committed = resolve; });
  globalThis.fetch = async (...args) => {
    const result = await f.send(...args);
    committed();
    await responseGate;
    return result;
  };
  const pending = f.client.syncDraftToServer(f.scope, f.key, 'V1', { immediate: true });
  await committedGate;
  f.edit('V2 while response pending');
  release();
  await pending;
  assert.equal(readComposerDraft(f.key), 'V2 while response pending');
  globalThis.fetch = f.send;
  await f.client.syncDraftToServer(f.scope, f.key, 'V2 while response pending', { immediate: true });
  assert.equal(f.readServer().text, 'V2 while response pending');
});

test('an old tab request delayed before commit converges on the newer tab edit', async t => {
  const f = await fixture(t);
  const second = await import(`./composerDraftSync.js?network-tab=${Math.random()}`);
  t.after(() => second.resetDraftSyncStateForTesting());
  f.edit('base');
  await f.client.syncDraftToServer(f.scope, f.key, 'base', { immediate: true });
  await second.pullDraftFromServer(f.scope, f.key, 'base');
  let release, admitted;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { admitted = resolve; });
  globalThis.fetch = async (...args) => {
    if (JSON.parse(args[1].body).scopes[0].mutation?.text === 'old tab request') {
      admitted(); await gate;
    }
    return f.send(...args);
  };
  f.edit('old tab request');
  const old = f.client.syncDraftToServer(f.scope, f.key, 'old tab request', { immediate: true });
  await started;
  f.edit('newer second tab', second);
  await second.syncDraftToServer(f.scope, f.key, 'newer second tab', { immediate: true });
  release();
  assert.notEqual((await old).conflict, true);
  assert.equal(f.readServer().text, 'newer second tab');
  f.client.resetDraftSyncStateForTesting();
  await f.client.pullDraftFromServer(f.scope, f.key, readComposerDraft(f.key));
  assert.equal(f.readServer().text, 'newer second tab');
});

test('an old pull response cannot roll back a newer edit already acknowledged in another tab', async t => {
  const f = await fixture(t);
  const second = await import(`./composerDraftSync.js?pull-tab=${Math.random()}`);
  t.after(() => second.resetDraftSyncStateForTesting());
  f.edit('base');
  await f.client.syncDraftToServer(f.scope, f.key, 'base', { immediate: true });
  await second.pullDraftFromServer(f.scope, f.key, 'base');
  let release, received;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { received = resolve; });
  let first = true;
  globalThis.fetch = async (...args) => {
    const result = await f.send(...args);
    if (first && !JSON.parse(args[1].body).scopes[0].mutation) {
      first = false; received(); await gate;
    }
    return result;
  };
  const oldPull = f.client.pullDraftFromServer(f.scope, f.key, 'base');
  await started;
  f.edit('newer acknowledged tab', second);
  await second.syncDraftToServer(f.scope, f.key, 'newer acknowledged tab', { immediate: true });
  release(); await oldPull;
  assert.equal(readComposerDraft(f.key), 'newer acknowledged tab');
  f.client.resetDraftSyncStateForTesting();
  await f.client.pullDraftFromServer(f.scope, f.key, readComposerDraft(f.key));
  assert.equal(f.readServer().text, 'newer acknowledged tab');
});

test('an unmount persistence effect cannot manufacture a new edit from an older snapshot', async t => {
  const f = await fixture(t);
  f.edit('old snapshot');
  const second = await import(`./composerDraftSync.js?unmount-tab=${Math.random()}`);
  t.after(() => second.resetDraftSyncStateForTesting());
  f.edit('newest snapshot', second);
  assert.equal(f.client.persistComposerDraftSnapshot(f.scope, f.key, 'old snapshot', []), false);
  assert.equal(readComposerDraft(f.key), 'newest snapshot');
  await second.syncDraftToServer(f.scope, f.key, 'newest snapshot', { immediate: true });
  assert.equal(f.readServer().text, 'newest snapshot');
});

test('sending in one tab cannot clear a newer draft typed in another tab', async t => {
  const f = await fixture(t);
  f.edit('sent text');
  await f.client.syncDraftToServer(f.scope, f.key, 'sent text', { immediate: true });
  const sendContext = f.client.captureDraftSendContext(f.scope, f.key);
  const second = await import(`./composerDraftSync.js?send-tab=${Math.random()}`);
  t.after(() => second.resetDraftSyncStateForTesting());
  f.edit('new unsent text', second);
  await second.syncDraftToServer(f.scope, f.key, 'new unsent text', { immediate: true });
  await f.client.clearDraftAfterSend(f.scope, f.key, sendContext);
  assert.equal(readComposerDraft(f.key), 'new unsent text');
  assert.equal(f.readServer().text, 'new unsent text');
});
