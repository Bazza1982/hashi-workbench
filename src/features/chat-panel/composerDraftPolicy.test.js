import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DRAFT_STORAGE_PREFIX,
  DRAFT_ACTIVITY_STORAGE_PREFIX,
  MAX_DRAFT_LENGTH,
  composerDraftActivityKey,
  composerDraftKey,
  draftEndpointFingerprint,
  readComposerDraft,
  readComposerDraftActivity,
  writeComposerDraft,
  clearComposerDraft,
} from './composerDraftPolicy.js';

function mockStorage() {
  const store = new Map();
  return {
    getItem(key) { return store.get(key) ?? null; },
    setItem(key, value) { store.set(key, value); },
    removeItem(key) { store.delete(key); },
    get size() { return store.size; },
  };
}

test('the same Agent has separate draft text in each Simple Session', () => {
  const storage = mockStorage();
  const oldKey = composerDraftKey('c','a','http://host','old');
  const newKey = composerDraftKey('c','a','http://host','new');
  const traditionalKey = composerDraftKey('c','a','http://host');
  writeComposerDraft(oldKey,'Old topic draft',storage);
  writeComposerDraft(traditionalKey,'Traditional draft',storage);
  assert.equal(readComposerDraft(newKey,storage),'');
  assert.equal(readComposerDraft(oldKey,storage),'Old topic draft');
  assert.equal(readComposerDraft(traditionalKey,storage),'Traditional draft');
});

test('draft key encodes connection and agent IDs', () => {
  const key = composerDraftKey('conn-1', 'agent-a');
  assert.ok(key.startsWith(DRAFT_STORAGE_PREFIX));
  assert.ok(key.includes('conn-1'));
  assert.ok(key.includes('agent-a'));
});

test('repointing one connection name to another HASHI gets a separate draft key', () => {
  const first = composerDraftKey('hashi', 'mimi', 'http://hashi-one.example');
  const second = composerDraftKey('hashi', 'mimi', 'http://hashi-two.example');
  assert.notEqual(first, second);
  assert.equal(
    composerDraftKey('hashi', 'mimi', ' http://hashi-one.example '),
    first,
  );
  assert.match(draftEndpointFingerprint('http://hashi-one.example'), /^[0-9a-f]{16}$/);
});

test('an offline snapshot fingerprint resolves to the same draft key as its live endpoint', () => {
  const endpoint = 'http://hashi-one.example';
  const fingerprint = draftEndpointFingerprint(endpoint);
  assert.equal(
    composerDraftKey('hashi', 'mimi', fingerprint),
    composerDraftKey('hashi', 'mimi', endpoint),
  );
});

test('draft key rejects invalid inputs', () => {
  assert.equal(composerDraftKey('', 'a'), null);
  assert.equal(composerDraftKey('c', ''), null);
  assert.equal(composerDraftKey('  ', 'a'), null);
  assert.equal(composerDraftKey('c', '  '), null);
  assert.equal(composerDraftKey(null, 'a'), null);
  assert.equal(composerDraftKey('c', null), null);
  assert.equal(composerDraftKey('x'.repeat(600), 'a'), null);
});

test('round-trip read/write/clear', () => {
  const storage = mockStorage();
  const key = composerDraftKey('conn', 'agent');
  assert.equal(readComposerDraft(key, storage), '');
  assert.ok(writeComposerDraft(key, 'hello world', storage, { activityAt: '2026-09-19T03:00:00Z' }));
  assert.equal(readComposerDraft(key, storage), 'hello world');
  assert.equal(readComposerDraftActivity(key, storage), Date.parse('2026-09-19T03:00:00Z'));
  assert.ok(composerDraftActivityKey(key).startsWith(DRAFT_ACTIVITY_STORAGE_PREFIX));
  assert.ok(clearComposerDraft(key, storage));
  assert.equal(readComposerDraft(key, storage), '');
  assert.equal(readComposerDraftActivity(key, storage), null);
});

test('writing empty text removes the key', () => {
  const storage = mockStorage();
  const key = composerDraftKey('conn', 'agent');
  writeComposerDraft(key, 'draft', storage);
  assert.equal(storage.size, 2);
  writeComposerDraft(key, '', storage);
  assert.equal(storage.size, 0);
});

test('draft activity rejects invalid timestamps without losing valid draft text', () => {
  const storage = mockStorage();
  const key = composerDraftKey('conn', 'agent');
  assert.ok(writeComposerDraft(key, 'draft', storage, { activityAt: 'not-a-time' }));
  assert.equal(readComposerDraft(key, storage), 'draft');
  assert.equal(readComposerDraftActivity(key, storage), null);
});

test('long drafts up to MAX_DRAFT_LENGTH persist while genuinely oversized drafts are rejected', () => {
  const storage = mockStorage();
  const key = composerDraftKey('conn', 'agent');
  const longText = 'x'.repeat(25_000);
  assert.equal(writeComposerDraft(key, longText, storage), true);
  assert.equal(readComposerDraft(key, storage), longText);
  assert.equal(writeComposerDraft(key, 'x'.repeat(MAX_DRAFT_LENGTH + 1), storage), false);
  assert.equal(readComposerDraft(key, storage), longText);
});

test('storage failure is graceful', () => {
  const broken = { getItem() { throw new Error('boom'); }, setItem() { throw new Error('boom'); }, removeItem() { throw new Error('boom'); } };
  const key = composerDraftKey('conn', 'agent');
  assert.equal(readComposerDraft(key, broken), '');
  assert.equal(writeComposerDraft(key, 'hi', broken), false);
  assert.equal(clearComposerDraft(key, broken), false);
});

test('null key returns safe defaults', () => {
  assert.equal(readComposerDraft(null), '');
  assert.equal(writeComposerDraft(null, 'hi'), false);
  assert.equal(clearComposerDraft(null), false);
});

test('draft attachments in-memory round-trip', async () => {
  const {
    readComposerDraftAttachments,
    writeComposerDraftAttachments,
    clearComposerDraftAttachments,
  } = await import('./composerDraftPolicy.js');
  const key = composerDraftKey('conn', 'agent-att');
  assert.deepEqual(readComposerDraftAttachments(key), []);

  const sample = [{ id: '1', type: 'upload', previewUrl: 'blob:http://localhost/test' }];
  assert.ok(writeComposerDraftAttachments(key, sample));
  assert.deepEqual(readComposerDraftAttachments(key), sample);

  // Clearing draft clears attachments as well
  assert.ok(clearComposerDraft(key, mockStorage()));
  assert.deepEqual(readComposerDraftAttachments(key), []);
});

test('persistComposerDraftSnapshot returns false when storage write fails (W18)', async () => {
  const { persistComposerDraftSnapshot, resetComposerDraftSyncForTests } = await import('./composerDraftSync.js');
  const key = composerDraftKey('conn', 'agent-fail');
  const origStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem() { return null; }, setItem() { throw new Error('QuotaExceededError'); }, removeItem() {} },
  });
  try {
    assert.equal(persistComposerDraftSnapshot('scope-fail', key, 'unsaved text', []), false);
  } finally {
    resetComposerDraftSyncForTests?.();
    if (origStorage) Object.defineProperty(globalThis, 'localStorage', origStorage);
    else delete globalThis.localStorage;
  }
});
