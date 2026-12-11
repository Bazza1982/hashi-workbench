import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import {
  ChatDraftAttachmentStore,
  ChatDraftAttachmentStoreError,
} from './chat_draft_attachment_store.js';
import { ChatDraftStore, createChatDraftRouter } from './chat_draft_store.js';
import { createDraftScopeToken } from '../shared/chat_draft_contract.js';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chat-draft-attachment-test-'));
}

function draftFile(name, mediaType, contents) {
  const buffer = Buffer.from(contents);
  return { originalname: name, mimetype: mediaType, size: buffer.length, buffer };
}

test('ChatDraftAttachmentStore encrypts bytes at rest and isolates draft scopes', () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatDraftAttachmentStore({ stateDir: tempDir });
    const scope = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'agent-1' });
    const otherScope = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'agent-2' });
    const plaintext = 'private attachment bytes that must not appear in the blob';
    const [attachment] = store.stageMany(scope, [draftFile('notes.txt', 'text/plain', plaintext)]);

    assert.equal(attachment.name, 'notes.txt');
    assert.equal(attachment.media_type, 'text/plain');
    const encrypted = fs.readFileSync(store.blobPath(attachment.attachment_id));
    assert.equal(encrypted.includes(Buffer.from(plaintext)), false);
    const indexText = fs.readFileSync(store.indexPath, 'utf8');
    assert.equal(indexText.includes(scope), false);
    assert.equal(indexText.includes(plaintext), false);

    const read = store.read(scope, attachment.attachment_id);
    assert.equal(read.buffer.toString('utf8'), plaintext);
    assert.deepEqual(store.describe(scope, [attachment.attachment_id]), [attachment]);
    assert.throws(
      () => store.read(otherScope, attachment.attachment_id),
      (error) => error instanceof ChatDraftAttachmentStoreError
        && error.code === 'draft_attachment_unavailable',
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('zero-byte files survive multipart staging, draft reload and content reads', async () => {
  const tempDir = createTempDir();
  let server;
  try {
    const attachmentStore = new ChatDraftAttachmentStore({ stateDir: tempDir });
    const draftStore = new ChatDraftStore({ stateDir: tempDir, attachmentStore });
    const app = express();
    app.use(express.json());
    app.use('/api/chat/drafts', createChatDraftRouter({ store: draftStore, attachmentStore }));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/chat/drafts`;
    const scope = createDraftScopeToken({ connectionId: 'conn-zero', agentId: 'agent-zero' });
    const form = new FormData();
    form.append('scope_token', scope);
    form.append('files', new Blob([], { type: 'application/octet-stream' }), 'empty.dat');
    form.append('files', new Blob(['opaque bytes'], { type: 'application/octet-stream' }), 'unknown.format');
    const response = await fetch(`${baseUrl}/attachments`, { method: 'POST', body: form });
    const uploaded = await response.json();
    assert.equal(response.status, 200, JSON.stringify(uploaded));
    assert.deepEqual(uploaded.attachments.map(({name, size}) => ({name, size})), [
      { name: 'empty.dat', size: 0 }, { name: 'unknown.format', size: 12 },
    ]);
    const ids = uploaded.attachments.map(({attachment_id}) => attachment_id);
    const sync = await fetch(`${baseUrl}/sync`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schema_version: 1, scopes: [{
        scope_token: scope, known_revision: 0,
        mutation: { base_revision: 0, client_mutation_id: 'zero-file-edit', text: '', attachment_ids: ids },
      }] }),
    });
    assert.equal(sync.status, 200);
    const reloaded = new ChatDraftAttachmentStore({ stateDir: tempDir });
    assert.deepEqual(reloaded.describe(scope, ids), uploaded.attachments);
    assert.deepEqual(reloaded.resolveFiles(scope, ids).map(({buffer}) => buffer), [Buffer.alloc(0), Buffer.from('opaque bytes')]);
    const content = await fetch(`${baseUrl}/attachments/content`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope_token: scope, attachment_id: ids[0] }),
    });
    assert.equal(content.status, 200);
    assert.equal((await content.arrayBuffer()).byteLength, 0);
    assert.throws(() => reloaded.stageMany(scope, [{ originalname: 'missing.bin', size: 0 }]),
      (error) => error.code === 'draft_attachment_bytes_invalid');
    assert.throws(() => reloaded.stageMany(scope, [{ ...draftFile('changed.bin', 'application/octet-stream', ''), size: 1 }]),
      (error) => error.code === 'draft_attachment_bytes_invalid');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatDraftAttachmentStore rejects tampered ciphertext', () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatDraftAttachmentStore({ stateDir: tempDir });
    const scope = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'agent-1' });
    const [attachment] = store.stageMany(scope, [draftFile('image.bin', 'application/octet-stream', 'binary-data')]);
    const blobPath = store.blobPath(attachment.attachment_id);
    const encrypted = fs.readFileSync(blobPath);
    encrypted[encrypted.length - 1] ^= 0xff;
    fs.writeFileSync(blobPath, encrypted);

    assert.throws(
      () => store.read(scope, attachment.attachment_id),
      (error) => error instanceof ChatDraftAttachmentStoreError
        && error.code === 'draft_attachment_corrupt',
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('draft attachment HTTP flow stages, synchronizes and reads attachment-only drafts', async () => {
  const tempDir = createTempDir();
  let server;
  try {
    const attachmentStore = new ChatDraftAttachmentStore({ stateDir: tempDir });
    const draftStore = new ChatDraftStore({ stateDir: tempDir, attachmentStore });
    const app = express();
    app.use(express.json());
    app.use('/api/chat/drafts', createChatDraftRouter({
      store: draftStore,
      attachmentStore,
    }));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/chat/drafts`;
    const scope = createDraftScopeToken({ connectionId: 'conn-http', agentId: 'agent-http' });

    const form = new FormData();
    form.append('scope_token', scope);
    form.append('files', new Blob(['cross-client attachment'], { type: 'text/plain' }), 'context.txt');
    const uploadResponse = await fetch(`${baseUrl}/attachments`, { method: 'POST', body: form });
    assert.equal(uploadResponse.status, 200);
    assert.equal(uploadResponse.headers.get('cache-control'), 'no-store');
    const upload = await uploadResponse.json();
    assert.equal(upload.ok, true);
    assert.equal(upload.attachments.length, 1);
    const [attachment] = upload.attachments;

    const syncResponse = await fetch(`${baseUrl}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schema_version: 1,
        scopes: [{
          scope_token: scope,
          known_revision: 0,
          mutation: {
            base_revision: 0,
            client_mutation_id: 'attach-only-1',
            text: '',
            attachment_ids: [attachment.attachment_id],
          },
        }],
      }),
    });
    assert.equal(syncResponse.status, 200);
    const synchronized = await syncResponse.json();
    assert.equal(synchronized.scopes[0].text, '');
    assert.deepEqual(synchronized.scopes[0].attachments, [attachment]);

    const legacyTextEdit = draftStore.sync({
      schema_version: 1,
      scopes: [{
        scope_token: scope,
        known_revision: 1,
        mutation: {
          base_revision: 1,
          client_mutation_id: 'legacy-text-edit',
          text: 'Legacy client caption',
        },
      }],
    });
    assert.equal(legacyTextEdit.ok, true);
    assert.deepEqual(legacyTextEdit.scopes[0].attachments, [attachment]);

    const contentResponse = await fetch(`${baseUrl}/attachments/content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope_token: scope,
        attachment_id: attachment.attachment_id,
      }),
    });
    assert.equal(contentResponse.status, 200);
    assert.match(contentResponse.headers.get('cache-control'), /no-store/u);
    assert.equal(await contentResponse.text(), 'cross-client attachment');

    const conflict = draftStore.sync({
      schema_version: 1,
      scopes: [{
        scope_token: scope,
        known_revision: 0,
        mutation: {
          base_revision: 0,
          client_mutation_id: 'remove-stale',
          text: '',
          attachment_ids: [],
        },
      }],
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.scopes[0].text, 'Legacy client caption');
    assert.deepEqual(conflict.scopes[0].attachments, [attachment]);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
