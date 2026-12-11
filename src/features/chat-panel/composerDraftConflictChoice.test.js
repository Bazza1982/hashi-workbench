import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatDraftStore } from '../../../server/chat_draft_store.js';
import { composerDraftKey, readComposerDraft, writeComposerDraft } from './composerDraftPolicy.js';
import { readDraftJournal } from './composerDraftDevice.js';

for (const [remoteText, chosenText] of [['other device edit', 'my original text'], ['', 'my original text'], ['already converged', 'already converged']]) {
  test('Keep this confirms the chosen snapshot: ' + (remoteText || 'clear'), async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-conflict-choice-'));
    const previous = { storage: globalThis.localStorage, fetch: globalThis.fetch };
    const values = new Map();
    globalThis.localStorage = {
      getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)),
      removeItem: key => values.delete(key), key: index => [...values.keys()][index] ?? null,
      get length() { return values.size; },
    };
    const store = new ChatDraftStore({ stateDir: directory });
    let mutations = 0;
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      mutations += body.scopes.filter(item => item.mutation).length;
      const data = store.sync(body);
      return { status: data.ok ? 200 : 409, ok: data.ok, json: async () => data };
    };
    const client = await import('./composerDraftSync.js?conflict-choice=' + Boolean(remoteText));
    const scope = client.getComposerDraftScope('conflict-choice', 'agent');
    const key = composerDraftKey('conflict-choice', 'agent');
    let status;
    const unsubscribe = client.subscribeScopeDraft(scope, next => { status = next.syncStatus; }, { key });
    t.after(() => {
      unsubscribe();
      client.resetDraftSyncStateForTesting();
      if (previous.storage === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = previous.storage;
      globalThis.fetch = previous.fetch;
      fs.rmSync(directory, { recursive: true, force: true });
    });
    const edit = text => {
      client.recordComposerDraftLocalEdit(scope, key, text, []);
      writeComposerDraft(key, text);
    };
    const readServer = () => store.sync({ schema_version: 1, scopes: [{ scope_token: scope }] }).scopes[0];
    edit('my original text');
    await client.syncDraftToServer(scope, key, readComposerDraft(key), { immediate: true });
    edit('my changed text');
    const remote = store.sync({ schema_version: 1, scopes: [{ scope_token: scope, mutation: {
      base_revision: readServer().revision, client_mutation_id: 'other-device', text: remoteText,
      device_id: 'device-remote-test', edit_order: 1, edit_id: 'edit-remote-test',
    } }] });
    assert.equal(remote.ok, true);
    // Make the pending edit newer even for the old timestamp-based clear policy.
    writeComposerDraft(key, 'my changed text', undefined, { activityAt: Date.parse(readServer().updated_at) + 1 });
    const conflict = await client.pullDraftFromServer(scope, key, readComposerDraft(key));
    assert.equal(conflict.conflict, true);
    // Reverting some edits is still explicit intent when choosing "Keep this".
    edit(chosenText);
    await client.resolveDraftConflict(scope, key, 'this', readComposerDraft(key), []);
    assert.equal(readServer().text, chosenText, 'Keep this must actually synchronize the selected draft');
    assert.equal(status, 'saved', 'A converged choice must leave conflict/syncing state');
    assert.equal(readDraftJournal(key).pending, false);
    const savedMutations = mutations;
    for (let repeat = 0; repeat < 3; repeat++) {
      await client.pullDraftFromServer(scope, key, readComposerDraft(key));
      assert.equal(readComposerDraft(key), chosenText, 'Refresh must not restore rejected remote text');
      assert.equal(status, 'saved');
    }
    assert.equal(mutations, savedMutations, 'Repeated refresh cannot retry a resolved conflict');
  });
}
