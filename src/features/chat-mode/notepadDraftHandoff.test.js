import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ChatDraftStore } from '../../../server/chat_draft_store.js';
import { ChatDraftAttachmentStore } from '../../../server/chat_draft_attachment_store.js';
import { appendNotepadToDraft } from './notepadDraftHandoff.js';
import { composerDraftKey, readComposerDraft, readComposerDraftAttachments } from '../chat-panel/composerDraftPolicy.js';
import { draftAttachmentIds, getComposerDraftScope, pullDraftFromServer, recordComposerDraftLocalEdit,
  resetDraftSyncStateForTesting, syncDraftToServer } from '../chat-panel/composerDraftSync.js';
import { notepadImagePath } from '../../../shared/agent_notepad_contract.js';

// Hand-off retries must be idempotent across a reopened dialog, and a draft the server
// never stored must never count as applied: the note is deleted right afterwards.
function setup({ session: carriedSession, connectionId: forcedConnectionId } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-notepad-handoff-test-'));
  const store = new ChatDraftStore({
    stateDir: tmpDir,
    attachmentStore: new ChatDraftAttachmentStore({ stateDir: tmpDir }),
    onChange: () => {},
  });
  resetDraftSyncStateForTesting();

  // The draft journal scans storage by index, so the mock needs the full Storage shape.
  const memoryStorage = () => {
    const map = new Map();
    return {
      map,
      get length() { return map.size; },
      key: index => [...map.keys()][index] ?? null,
      getItem: key => map.get(key) ?? null,
      setItem: (key, value) => { map.set(key, String(value)); },
      removeItem: key => { map.delete(key); },
      clear: () => map.clear(),
    };
  };
  const local = memoryStorage();
  globalThis.localStorage = local;
  const session = memoryStorage();
  for (const [key, value] of carriedSession ?? []) session.setItem(key, value);
  globalThis.sessionStorage = session;

  const env = { syncCalls: 0, failing: 0, uploads: 0, tmpDir, store, local: local.map, session: session.map };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    // Note images are served by the notepad, and staged files by the draft attachment store.
    if (url.startsWith('/api/chat/notepad/')) {
      return { status: 200, ok: true, blob: async () => new Blob([Buffer.from('png-bytes')], { type: 'image/png' }) };
    }
    if (url === '/api/chat/drafts/attachments') {
      env.uploads += 1;
      const files = [];
      let scopeToken = '';
      for (const [name, value] of options.body.entries()) {
        if (typeof value === 'string') { if (name === 'scope_token') scopeToken = value; continue; }
        files.push({ name: value.name, type: value.type, size: value.size, buffer: Buffer.from(await value.arrayBuffer()) });
      }
      const staged = env.store.attachmentStore.stageMany(scopeToken, files);
      return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ok: true, attachments: staged }) };
    }
    if (url !== '/api/chat/drafts/sync') throw new Error(`Unexpected url: ${url}`);
    env.syncCalls += 1;
    const payload = JSON.parse(options.body);
    // Only a write can be refused; the read the hand-off does first must still succeed.
    if (env.failing > 0 && payload.scopes?.[0]?.mutation) {
      env.failing -= 1;
      return { status: 503, ok: false, headers: new Headers(), json: async () => ({ ok: false }) };
    }
    const result = store.sync(payload);
    const status = result.ok ? 200 : result.error_code === 'draft_conflict' ? 409 : 400;
    return { status, ok: status === 200, headers: new Headers(), json: async () => result };
  };
  env.serverScope = scopeToken => store.sync({
    schema_version: 1,
    scopes: [{ scope_token: scopeToken, known_revision: 0 }],
  }).scopes?.[0] ?? null;
  env.serverText = scopeToken => env.serverScope(scopeToken)?.text ?? '';
  // Another device clears the draft without this browser hearing about it.
  env.clearElsewhere = scopeToken => {
    const current = env.serverScope(scopeToken);
    const revision = current?.revision ?? 0;
    return store.sync({
      schema_version: 1,
      scopes: [{ scope_token: scopeToken, known_revision: revision, mutation: {
        base_revision: revision,
        client_mutation_id: 'clear-elsewhere-' + Math.random().toString(16).slice(2),
        text: '',
        attachment_ids: [],
      } }],
    });
  };
  env.cleanup = async () => {
    // Let queued draft work finish against this test's own storage and store; otherwise it
    // resumes inside the next test and writes into that test's draft cache.
    for (let index = 0; index < 4; index += 1) await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 20));
    resetDraftSyncStateForTesting();
    // Anything still in flight now has no storage to write into, so it cannot leak into the
    // next test's draft cache.
    for (const key of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(globalThis, key, { value: undefined, configurable: true, writable: true });
    }
    await new Promise(resolve => setTimeout(resolve, 10));
    globalThis.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  env.connectionId = forcedConnectionId ?? 'connection-' + Math.random().toString(16).slice(2, 10);
  env.scope = getComposerDraftScope(env.connectionId, 'alpha', '');
  env.handoff = overrides => handoff({ connectionId: env.connectionId, ...overrides });
  return env;
}

const handoff = overrides => ({
  noteScope: 'notepad-scope',
  noteId: 'note-a',
  connectionId: 'connection-a',
  connectionScope: '',
  agentId: 'alpha',
  isCurrent: () => true,
  deleteAfter: true,
  ...overrides,
});

test('reopening the notepad never appends the same handed-off note twice', async t => {
  const env = setup();
  t.after(() => env.cleanup());

  assert.equal(await appendNotepadToDraft('Alpha note', env.handoff()), true);
  assert.equal(env.serverText(env.scope), 'Alpha note');
  const writesAfterFirst = env.syncCalls;
  assert.ok(writesAfterFirst > 0, 'the first hand-off reaches the draft server');

  // Same note, same content, brand new dialog instance. The retry re-reads the draft server
  // but must not append the note a second time.
  assert.equal(await appendNotepadToDraft('Alpha note', env.handoff()), true);
  assert.ok(env.syncCalls > writesAfterFirst, 'the retry asks the draft server instead of a local marker');
  assert.equal(env.serverText(env.scope), 'Alpha note', 'the draft still holds the text exactly once');
});

test('a draft the server rejected is not applied, and the retry does not duplicate the text', async t => {
  const env = setup();
  t.after(() => env.cleanup());

  env.failing = 1;
  assert.equal(await appendNotepadToDraft('Beta note', env.handoff({ noteId: 'note-b' })), false,
    'an unconfirmed draft write must not unlock the delete');
  assert.equal(env.local.size > 0, true, 'the text still sits in the local composer cache');

  // The deletion never happened, so the note is handed off again: the cache is pushed
  // instead of appending the same text a second time.
  assert.equal(await appendNotepadToDraft('Beta note', env.handoff({ noteId: 'note-b' })), true);
  assert.equal(env.serverText(env.scope), 'Beta note');
});

test('a hand-off whose draft was cleared since is written again instead of deleting the note', async () => {
  const first = setup();
  let carried;
  try {
    assert.equal(await appendNotepadToDraft('Delta note', first.handoff({ noteId: 'note-d' })), true);
    assert.equal(first.serverText(first.scope), 'Delta note');
    carried = new Map(first.session);
    assert.ok(carried.size > 0, 'the hand-off marker outlives the dialog');
  } finally {
    first.cleanup();
  }

  // The user sent the draft (server copy gone, composer cache empty) and then retried the
  // hand-off: the stale marker must not be read as "already delivered".
  const second = setup({ session: carried, connectionId: first.connectionId });
  try {
    assert.equal(second.serverText(second.scope), '');
    assert.equal(await appendNotepadToDraft('Delta note', second.handoff({ noteId: 'note-d' })), true);
    assert.equal(second.serverText(second.scope), 'Delta note', 'the cleared draft receives the note again');
  } finally {
    second.cleanup();
  }
});

test('a draft another device cleared is never treated as delivered on the retry', async t => {
  const env = setup();
  t.after(() => env.cleanup());

  assert.equal(await appendNotepadToDraft('Delta note', env.handoff({ noteId: 'note-d' })), true);
  assert.equal(env.serverText(env.scope), 'Delta note');
  assert.ok(env.local.size > 0, 'this browser caches the delivered text');
  assert.equal([...env.session.keys()].filter(key => key.includes('handoff')).length, 1,
    'the hand-off is recorded for the retry');

  // Another device clears the draft. Its event has not arrived, so both the stored hand-off
  // marker and this browser's draft cache still claim the note was delivered.
  env.clearElsewhere(env.scope);
  assert.equal(env.serverText(env.scope), '', 'the draft server no longer holds the note');

  const callsBefore = env.syncCalls;
  const result = await appendNotepadToDraft('Delta note', env.handoff({ noteId: 'note-d' }));
  assert.ok(env.syncCalls > callsBefore, 'the retry consults the draft server, not the local cache');
  if (result) {
    assert.equal(env.serverText(env.scope), 'Delta note',
      'a retry that unlocks the delete must first bring the note back to the draft server');
  }
});

test('a text hand-off keeps the attachments the draft already had', async t => {
  const env = setup();
  t.after(() => env.cleanup());
  const [existing] = env.store.attachmentStore.stageMany(env.scope, [
    { name: 'existing.txt', type: 'text/plain', size: 4, buffer: Buffer.from('kept') },
  ]);
  env.store.sync({ schema_version: 1, scopes: [{ scope_token: env.scope, known_revision: 0, mutation: {
    base_revision: 0,
    client_mutation_id: 'seed-existing-attachment',
    text: 'Alpha note',
    attachment_ids: [existing.attachment_id],
  } }] });
  // This browser has already synced that draft, so its cache ends with the note text.
  const key = composerDraftKey(env.connectionId, 'alpha', '');
  await pullDraftFromServer(env.scope, key, '', { attachmentIds: [] });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(readComposerDraft(key), 'Alpha note');
  assert.deepEqual(draftAttachmentIds(readComposerDraftAttachments(key)), [existing.attachment_id]);

  assert.equal(await appendNotepadToDraft('Alpha note', env.handoff()), true);
  const server = env.serverScope(env.scope);
  assert.deepEqual(server.attachments.map(item => item.attachment_id), [existing.attachment_id],
    'the attachment the note never added survives the hand-off');
});

test('an image note whose draft write failed is retried as one hand-off, not two', async t => {
  const env = setup();
  t.after(() => env.cleanup());
  const content = 'Photo note\n\n![](' + notepadImagePath('notepad-scope', 'a'.repeat(64) + '.png') + ')';
  const note = env.handoff({ noteId: 'note-photo' });

  env.failing = 1;
  assert.equal(await appendNotepadToDraft(content, note), false, 'a refused draft write keeps the note');
  assert.equal(env.serverText(env.scope), '');
  env.failing = 0;

  assert.equal(await appendNotepadToDraft(content, note), true);
  const server = env.serverScope(env.scope);
  assert.equal(server.text.trimEnd(), 'Photo note', 'the draft holds one copy of the note text');
  assert.equal(server.attachments.length, 1, 'the note image is added once');
});

test('a plain append is never recorded as a delete hand-off', async t => {
  const env = setup();
  t.after(() => env.cleanup());
  const plain = env.handoff({ noteId: 'note-c', deleteAfter: false });

  assert.equal(await appendNotepadToDraft('Gamma note', plain), true);
  const writesAfterFirst = env.syncCalls;
  // "Add to draft" twice is an explicit user action and must still add twice.
  assert.equal(await appendNotepadToDraft('Gamma note', plain), true);
  assert.ok(env.syncCalls > writesAfterFirst, 'the second plain append writes again');
  assert.equal(env.session.size, 0, 'no hand-off marker is stored for a plain append');
});

test('a draft that merely ends with the same words is not this hand-off', async t => {
  const env = setup();
  t.after(() => env.cleanup());
  // The draft already ends with these exact words for an unrelated reason, and this note has
  // never been handed over. Returning success here would delete the note without the draft
  // having received anything from this hand-off.
  const seeded = 'Please review before sending.\n\nAlpha note';
  env.store.sync({ schema_version: 1, scopes: [{ scope_token: env.scope, known_revision: 0, mutation: {
    base_revision: 0,
    client_mutation_id: 'seed-trailing-copy',
    text: seeded,
    attachment_ids: [],
  } }] });
  assert.equal(env.serverText(env.scope), seeded);

  assert.equal(await appendNotepadToDraft('Alpha note', env.handoff()), true);
  assert.equal(env.serverText(env.scope), seeded + '\n\nAlpha note',
    'the first hand-off appends the note instead of trusting a trailing copy');
});

test('a retry still recognises its own note after the draft text above it was edited', async t => {
  const env = setup();
  t.after(() => env.cleanup());
  const key = composerDraftKey(env.connectionId, 'alpha', '');
  const note = env.handoff({ noteId: 'note-edited-above' });

  assert.equal(await appendNotepadToDraft('Alpha note', note), true);
  assert.equal(env.serverText(env.scope), 'Alpha note');

  // The deletion failed, so the note is still in the notepad. Meanwhile the user rewrote the
  // draft text that sits above the note; the note paragraph itself is untouched.
  recordComposerDraftLocalEdit(env.scope, key, 'Edited intro\n\nAlpha note', []);
  const saved = await syncDraftToServer(env.scope, key, 'Edited intro\n\nAlpha note',
    { immediate: true, attachmentIds: [] });
  assert.equal(saved.ok, true, 'the edited draft reaches the server');
  assert.equal(env.serverText(env.scope), 'Edited intro\n\nAlpha note');

  assert.equal(await appendNotepadToDraft('Alpha note', note), true);
  assert.equal(env.serverText(env.scope), 'Edited intro\n\nAlpha note',
    'the retry appends nothing: the note paragraph from this hand-off is still there');

  // Editing above the note again and retrying a third time still keeps one copy.
  recordComposerDraftLocalEdit(env.scope, key, 'Edited intro v2\n\nAlpha note', []);
  await syncDraftToServer(env.scope, key, 'Edited intro v2\n\nAlpha note', { immediate: true, attachmentIds: [] });
  assert.equal(await appendNotepadToDraft('Alpha note', note), true);
  assert.equal(env.serverText(env.scope), 'Edited intro v2\n\nAlpha note', 'still a single copy');
});

test('removing one image of a note keeps the surviving image from being uploaded twice', async t => {
  const env = setup();
  t.after(() => env.cleanup());
  const key = composerDraftKey(env.connectionId, 'alpha', '');
  const first = 'a'.repeat(64) + '.png';
  const second = 'b'.repeat(64) + '.png';
  const content = 'Photo note\n\n![](' + notepadImagePath('notepad-scope', first) + ')'
    + '\n\n![](' + notepadImagePath('notepad-scope', second) + ')';
  const note = env.handoff({ noteId: 'note-two-images' });

  assert.equal(await appendNotepadToDraft(content, note), true);
  const delivered = env.serverScope(env.scope);
  assert.equal(delivered.attachments.length, 2, 'both note images reached the draft');
  const keptId = delivered.attachments[0].attachment_id;
  const kept = delivered.attachments.filter(item => item.attachment_id === keptId);

  // The deletion failed, so the note is still there. In the draft the user removed the second
  // image and kept the first one.
  recordComposerDraftLocalEdit(env.scope, key, 'Photo note', [keptId], kept);
  const saved = await syncDraftToServer(env.scope, key, 'Photo note',
    { immediate: true, attachmentIds: [keptId] });
  assert.equal(saved.ok, true, 'the shortened attachment list reaches the server');
  assert.deepEqual(env.serverScope(env.scope).attachments.map(item => item.attachment_id), [keptId]);

  const uploadsBefore = env.uploads;
  assert.equal(await appendNotepadToDraft(content, note), true);
  const after = env.serverScope(env.scope);
  assert.deepEqual(after.attachments.map(item => item.attachment_id).slice(0, 1), [keptId],
    'the image the draft still holds is not replaced by a second copy');
  assert.equal(after.attachments.length, 2, 'only the missing image comes back');
  assert.equal(env.uploads - uploadsBefore, 1, 'the retry uploads exactly the missing image');
  assert.equal(after.text.trimEnd(), 'Photo note', 'the text is not appended a second time');

  // The deletion failed again, so the note is handed over once more: the draft now holds both
  // images, so another retry adds nothing at all.
  const uploadsAfter = env.uploads;
  assert.equal(await appendNotepadToDraft(content, note), true);
  const settled = env.serverScope(env.scope);
  assert.equal(settled.attachments.length, 2, 'the restored image is not uploaded again');
  assert.equal(env.uploads, uploadsAfter, 'a settled hand-off uploads nothing');
  assert.equal(settled.text.trimEnd(), 'Photo note', 'the text stays single across retries');
});

test('repeated hand-offs of an image note upload the image once', async t => {
  const env = setup();
  t.after(() => env.cleanup());
  const content = 'Photo note\n\n![](' + notepadImagePath('notepad-scope', 'b'.repeat(64) + '.png') + ')';
  const note = env.handoff({ noteId: 'note-photo' });

  assert.equal(await appendNotepadToDraft(content, note), true);
  assert.equal(env.serverScope(env.scope).attachments.length, 1);
  assert.equal(await appendNotepadToDraft(content, note), true);
  assert.equal(env.serverScope(env.scope).attachments.length, 1,
    'the retry keeps the attachment record instead of overwriting it');
  assert.equal(await appendNotepadToDraft(content, note), true);
  assert.equal(env.serverScope(env.scope).attachments.length, 1,
    'a third hand-off never adds a second copy of the image');
  assert.equal(env.uploads, 1, 'the image crosses the upload endpoint exactly once');
  assert.equal(env.serverText(env.scope).trimEnd(), 'Photo note', 'the text stays single');
});
