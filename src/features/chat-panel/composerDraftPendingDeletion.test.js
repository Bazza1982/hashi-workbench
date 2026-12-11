import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatDraftStore } from '../../../server/chat_draft_store.js';
import { composerDraftKey, readComposerDraft, writeComposerDraft } from './composerDraftPolicy.js';
import { readDraftJournal } from './composerDraftDevice.js';

for (const method of ['pull', 'batch']) {
  test(method + ': a remote clear must not discard a journaled unsaved edit based on wall clock', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pending-draft-clear-'));
    const saved = { storage: globalThis.localStorage, fetch: globalThis.fetch };
    const values = new Map();
    globalThis.localStorage = {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: key => values.delete(key),
      key: index => [...values.keys()][index] ?? null,
      get length() { return values.size; },
    };
    const store = new ChatDraftStore({ stateDir: directory });
    globalThis.fetch = async (_url, options) => {
      const data = store.sync(JSON.parse(options.body));
      return { status: data.ok ? 200 : 409, ok: data.ok, json: async () => data };
    };
    const client = await import('./composerDraftSync.js?pending-clear=' + method);
    const key = composerDraftKey('pending-clear', 'agent');
    const scope = client.getComposerDraftScope('pending-clear', 'agent');
    t.after(() => {
      client.resetDraftSyncStateForTesting();
      if (saved.storage === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = saved.storage;
      globalThis.fetch = saved.fetch;
      fs.rmSync(directory, { recursive: true, force: true });
    });
    const edit = text => {
      client.recordComposerDraftLocalEdit(scope, key, text, []);
      writeComposerDraft(key, text);
    };
    const readServer = () => store.sync({ schema_version: 1, scopes: [{ scope_token: scope }] }).scopes[0];
    edit('previous synchronized draft');
    await client.syncDraftToServer(scope, key, readComposerDraft(key), { immediate: true });
    edit('unsent new work must survive');
    // An edit made before a different client clears the shared draft, including
    // a slow client clock, is still explicit local intent rather than old cache.
    writeComposerDraft(key, 'unsent new work must survive', undefined, { activityAt: Date.now() - 60_000 });
    const editId = readDraftJournal(key).edit_id;
    const clear = store.sync({ schema_version: 1, scopes: [{ scope_token: scope, mutation: {
      base_revision: readServer().revision, client_mutation_id: 'other-client-clear', text: '',
      device_id: 'device-remote-test', edit_order: 1, edit_id: 'edit-remote-test',
    } }] });
    assert.equal(clear.ok, true);
    assert.equal(readServer().deleted, true);
    if (method === 'pull') await client.pullDraftFromServer(scope, key, readComposerDraft(key));
    else await client.syncAgentsDrafts('pending-clear', ['agent']);
    assert.equal(readComposerDraft(key), 'unsent new work must survive', 'Remote deletion must preserve unsaved local work');
    assert.equal(readDraftJournal(key).snapshot.text, 'unsent new work must survive');
    assert.equal(readDraftJournal(key).edit_id, editId);
    assert.equal(readDraftJournal(key).pending, true);
    assert.equal(readServer().deleted, true, 'Do not resurrect a remote clear without an explicit choice');
  });
}
