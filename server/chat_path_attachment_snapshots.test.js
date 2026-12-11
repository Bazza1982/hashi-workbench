import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { ChatDraftStore, createChatDraftRouter } from './chat_draft_store.js';
import { ChatDraftAttachmentStore } from './chat_draft_attachment_store.js';
import { createDraftScopeToken } from '../shared/chat_draft_contract.js';
import {
  issueSelectionProof,
  loadOrCreateSelectionSecret,
  signSelectionNotice,
} from './chat_path_selection_authority.js';
import { validateChatPathAttachments } from './chat_path_attachments.js';

function createTempDir(prefix = 'chat-path-snapshot-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startRouter(attachmentStore) {
  const store = new ChatDraftStore({
    stateDir: attachmentStore.root,
    attachmentStore,
  });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/chat/drafts', createChatDraftRouter({ store, attachmentStore }));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/chat/drafts`;
  return { baseUrl, server, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Emulate the native picker: resolve the object, then sign the exact fields the
// server recomputes. Nothing here trusts a browser-supplied path by itself.
function signedSelection({ secret, scopeToken, filePath, referenceMode = 'snapshot' }) {
  const [validated] = validateChatPathAttachments([{
    attachment_id: crypto.randomUUID(),
    path: filePath,
    reference_mode: referenceMode,
    usage_scope: scopeToken,
    issued_at_ms: Date.now(),
    owner_id: '4242',
  }]);
  const proofRecord = {
    attachment_id: validated.attachment_id,
    owner_id: validated.owner_id,
    resolved_path: validated.accessible_path,
    target_identity: validated.target_identity,
    is_dir: validated.is_dir,
    reference_mode: validated.reference_mode,
    issued_at_ms: validated.issued_at_ms,
    usage_scope: validated.usage_scope,
  };
  return {
    attachment_id: proofRecord.attachment_id,
    path: validated.accessible_path,
    reference_mode: proofRecord.reference_mode,
    usage_scope: proofRecord.usage_scope,
    issued_at_ms: proofRecord.issued_at_ms,
    owner_id: proofRecord.owner_id,
    selection_proof: issueSelectionProof(secret, proofRecord),
  };
}

function selectionSecret(attachmentStore) {
  return loadOrCreateSelectionSecret({ stateDir: path.dirname(attachmentStore.root) }).secret;
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

test('a fixed copy is captured, stored immutably and readable as draft bytes', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  const { baseUrl, close } = await startRouter(attachmentStore);
  try {
    const secret = selectionSecret(attachmentStore);
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const filePath = path.join(source, 'notes.txt');
    fs.writeFileSync(filePath, 'first revision of the notes\n', 'utf8');
    const record = signedSelection({ secret, scopeToken, filePath });

    const captured = await postJson(`${baseUrl}/path-attachment-snapshots`, {
      scope_token: scopeToken,
      attachments: [record],
    });
    assert.equal(captured.status, 200, JSON.stringify(captured.body));
    assert.equal(captured.body.ok, true);
    assert.equal(captured.body.attachments.length, 1);
    const stored = captured.body.attachments[0];
    assert.equal(stored.reference_mode, 'snapshot');
    assert.equal(stored.name, 'notes.txt');
    assert.equal(stored.size, Buffer.byteLength('first revision of the notes\n'));

    // The original changing afterwards must not change the captured copy.
    fs.writeFileSync(filePath, 'the source has since been rewritten\n', 'utf8');
    const content = await fetch(`${baseUrl}/attachments/content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope_token: scopeToken, attachment_id: stored.attachment_id }),
    });
    assert.equal(content.status, 200, JSON.stringify(await content.clone().json().catch(() => ({}))));
    assert.equal(await content.text(), 'first revision of the notes\n');
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('a fabricated selection without a valid native proof is rejected before any bytes are read', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  const { baseUrl, close } = await startRouter(attachmentStore);
  try {
    const secret = selectionSecret(attachmentStore);
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const filePath = path.join(source, 'secret.txt');
    fs.writeFileSync(filePath, 'not for the browser to read\n', 'utf8');
    const honest = signedSelection({ secret, scopeToken, filePath });

    const rejectedProof = await postJson(`${baseUrl}/path-attachment-snapshots`, {
      scope_token: scopeToken,
      attachments: [{ ...honest, selection_proof: 'f'.repeat(64) }],
    });
    assert.equal(rejectedProof.status, 400);
    assert.equal(rejectedProof.body.error_code, 'attachment_reselect_required');

    const otherFile = path.join(source, 'other.txt');
    fs.writeFileSync(otherFile, 'a different file\n', 'utf8');
    const rejectedPath = await postJson(`${baseUrl}/path-attachment-snapshots`, {
      scope_token: scopeToken,
      attachments: [{ ...honest, path: otherFile }],
    });
    assert.equal(rejectedPath.status, 400);
    assert.equal(rejectedPath.body.error_code, 'attachment_reselect_required');

    const otherScope = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'other' });
    const rejectedScope = await postJson(`${baseUrl}/path-attachment-snapshots`, {
      scope_token: otherScope,
      attachments: [honest],
    });
    assert.equal(rejectedScope.status, 400);
    assert.equal(rejectedScope.body.error_code, 'attachment_reselect_required');

    assert.equal(fs.existsSync(attachmentStore.indexPath), false);
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('a released native selection can no longer be captured, and unsigned revocations are refused', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  const { baseUrl, close } = await startRouter(attachmentStore);
  try {
    const secret = selectionSecret(attachmentStore);
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const filePath = path.join(source, 'report.txt');
    fs.writeFileSync(filePath, 'quarterly numbers\n', 'utf8');
    const record = signedSelection({ secret, scopeToken, filePath });

    const unsigned = await postJson(`${baseUrl}/path-selection-revocations`, {
      attachment_ids: [record.attachment_id],
      signature: 'a'.repeat(64),
    });
    assert.equal(unsigned.status, 403);
    assert.equal(unsigned.body.error_code, 'revocation_signature_invalid');

    const ids = [record.attachment_id];
    const signed = await postJson(`${baseUrl}/path-selection-revocations`, {
      attachment_ids: ids,
      signature: signSelectionNotice(secret, 'revoke_selections', ids),
    });
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    assert.equal(signed.body.revoked, 1);

    const afterRelease = await postJson(`${baseUrl}/path-attachment-snapshots`, {
      scope_token: scopeToken,
      attachments: [record],
    });
    assert.equal(afterRelease.status, 400);
    assert.equal(afterRelease.body.error_code, 'attachment_reselect_required');
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('live references are not captured as fixed copies', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  const { baseUrl, close } = await startRouter(attachmentStore);
  try {
    const secret = selectionSecret(attachmentStore);
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const filePath = path.join(source, 'live.txt');
    fs.writeFileSync(filePath, 'live reference\n', 'utf8');
    const live = signedSelection({ secret, scopeToken, filePath, referenceMode: 'live' });
    const liveResult = await postJson(`${baseUrl}/path-attachment-snapshots`, {
      scope_token: scopeToken,
      attachments: [live],
    });
    assert.equal(liveResult.status, 400);
    assert.equal(liveResult.body.error_code, 'attachment_reference_mode_invalid');
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('capturing the same selection twice keeps one copy', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  const { baseUrl, close } = await startRouter(attachmentStore);
  try {
    const secret = selectionSecret(attachmentStore);
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const filePath = path.join(source, 'twice.txt');
    fs.writeFileSync(filePath, 'capture me once\n', 'utf8');
    const record = signedSelection({ secret, scopeToken, filePath });

    const [first, second] = await Promise.all([
      postJson(`${baseUrl}/path-attachment-snapshots`, { scope_token: scopeToken, attachments: [record] }),
      postJson(`${baseUrl}/path-attachment-snapshots`, { scope_token: scopeToken, attachments: [record] }),
    ]);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(first.body.attachments[0].attachment_id, second.body.attachments[0].attachment_id);

    const index = JSON.parse(fs.readFileSync(attachmentStore.indexPath, 'utf8'));
    assert.equal(Object.keys(index.attachments).length, 1);
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('a source replaced after selection is refused instead of copying other bytes', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  const { baseUrl, close } = await startRouter(attachmentStore);
  try {
    const secret = selectionSecret(attachmentStore);
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const filePath = path.join(source, 'swap.txt');
    fs.writeFileSync(filePath, 'original bytes\n', 'utf8');
    const record = signedSelection({ secret, scopeToken, filePath });

    // Replace the file (new object identity) without changing its size.
    fs.rmSync(filePath, { force: true });
    fs.writeFileSync(filePath, 'replaced bytes\n', 'utf8');

    const result = await postJson(`${baseUrl}/path-attachment-snapshots`, {
      scope_token: scopeToken,
      attachments: [record],
    });
    assert.equal(result.status, 400);
    assert.ok(['attachment_changed', 'attachment_reselect_required'].includes(result.body.error_code),
      result.body.error_code);
    const indexExists = fs.existsSync(attachmentStore.indexPath);
    if (indexExists) {
      const index = JSON.parse(fs.readFileSync(attachmentStore.indexPath, 'utf8'));
      assert.equal(Object.keys(index.attachments).length, 0);
    }
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function storeEntries(scopeToken, filePaths) {
  const validated = validateChatPathAttachments(filePaths.map((filePath) => ({
    attachment_id: crypto.randomUUID(),
    path: filePath,
    reference_mode: 'snapshot',
    usage_scope: scopeToken,
    issued_at_ms: Date.now(),
    owner_id: '4242',
  })));
  return validated.map((item) => ({
    source_path: item.accessible_path,
    name: item.name,
    media_type: item.media_type,
    size: item.size,
    selection_attachment_id: item.attachment_id,
    expected_identity: item.target_identity,
  }));
}

test('a confirmed revocation still applies after the service restarts', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  const filePath = path.join(source, 'restart.txt');
  fs.writeFileSync(filePath, 'released before the restart\n', 'utf8');
  const secret = selectionSecret(attachmentStore);
  const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
  const record = signedSelection({ secret, scopeToken, filePath });
  const first = await startRouter(attachmentStore);
  try {
    const ids = [record.attachment_id];
    const signed = await postJson(`${first.baseUrl}/path-selection-revocations`, {
      attachment_ids: ids,
      signature: signSelectionNotice(secret, 'revoke_selections', ids),
    });
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    assert.equal(signed.body.persisted, true);
  } finally {
    await first.close();
  }

  // A fresh process over the same state must not accept the released proof.
  const restarted = await startRouter(new ChatDraftAttachmentStore({ stateDir: root }));
  try {
    const afterRestart = await postJson(`${restarted.baseUrl}/path-attachment-snapshots`, {
      scope_token: scopeToken,
      attachments: [record],
    });
    assert.equal(afterRestart.status, 400, JSON.stringify(afterRestart.body));
    assert.equal(afterRestart.body.error_code, 'attachment_reselect_required');
  } finally {
    await restarted.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('a legitimate session draft scope longer than 160 characters is captured in full', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  const { baseUrl, close } = await startRouter(attachmentStore);
  try {
    const scopeToken = createDraftScopeToken({
      accountId: 'acct-1',
      connectionId: 'conn-1',
      endpointFingerprint: '0123456789abcdef',
      agentId: 'momo',
      sessionId: `session-${'a'.repeat(160)}`,
    });
    assert.ok(scopeToken.length > 160, `scope length ${scopeToken.length}`);
    const secret = selectionSecret(attachmentStore);
    const filePath = path.join(source, 'long-scope.txt');
    fs.writeFileSync(filePath, 'captured under a session scope\n', 'utf8');
    const record = signedSelection({ secret, scopeToken, filePath });
    const captured = await postJson(`${baseUrl}/path-attachment-snapshots`, {
      scope_token: scopeToken,
      attachments: [record],
    });
    assert.equal(captured.status, 200, JSON.stringify(captured.body));
    assert.equal(captured.body.attachments.length, 1);
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('a rejected entry in a batch does not strand the entries queued after it', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  try {
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const firstPath = path.join(source, 'alpha.txt');
    const secondPath = path.join(source, 'beta.txt');
    fs.writeFileSync(firstPath, 'alpha bytes\n', 'utf8');
    fs.writeFileSync(secondPath, 'beta bytes\n', 'utf8');
    const [firstEntry, secondEntry] = storeEntries(scopeToken, [firstPath, secondPath]);

    // Fill the byte budget so the second entry is rejected while the first
    // has already been accepted into the batch: headroom left for exactly one
    // of the two small entries.
    const perRecordMax = 64 * 1024 * 1024;
    const storeMax = 512 * 1024 * 1024;
    const seeded = { schema_version: 1, attachments: {} };
    for (let index = 0; index < 8; index += 1) {
      const attachmentId = `draft-att-${crypto.randomUUID()}`;
      seeded.attachments[attachmentId] = {
        attachment_id: attachmentId,
        scope_digest: 'a'.repeat(64),
        name: `seed-${index}.bin`,
        media_type: 'application/octet-stream',
        size: index === 7 ? perRecordMax - 16 : perRecordMax,
        sha256: 'b'.repeat(64),
        created_at: new Date().toISOString(),
        expires_at: Date.now() + 86_400_000,
      };
    }
    assert.ok(perRecordMax * 8 - 16 === storeMax - 16);
    fs.mkdirSync(attachmentStore.root, { recursive: true });
    fs.writeFileSync(attachmentStore.indexPath, JSON.stringify(seeded), 'utf8');

    await assert.rejects(
      attachmentStore.stagePathSnapshots(scopeToken, [firstEntry, secondEntry]),
      (error) => error.code === 'draft_attachment_store_full',
    );

    fs.writeFileSync(attachmentStore.indexPath, JSON.stringify({ schema_version: 1, attachments: {} }), 'utf8');
    const stored = await withTimeout(
      attachmentStore.stagePathSnapshots(scopeToken, [firstEntry]),
      5_000,
      'retry of the first entry',
    );
    assert.equal(stored.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('a copy failure mid-batch clears entries that were queued but never started', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  try {
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const paths = ['one.txt', 'two.txt', 'three.txt'].map((name) => path.join(source, name));
    for (const [index, filePath] of paths.entries()) {
      fs.writeFileSync(filePath, `file ${index} contents\n`, 'utf8');
    }
    const entries = storeEntries(scopeToken, paths);
    // The middle entry claims more bytes than the file holds, so its copy
    // fails after the first entry already succeeded.
    entries[1].size += 5;

    await assert.rejects(
      attachmentStore.stagePathSnapshots(scopeToken, entries),
      (error) => error.code === 'draft_attachment_bytes_changed',
    );

    const stored = await withTimeout(
      attachmentStore.stagePathSnapshots(scopeToken, [entries[2]]),
      5_000,
      'retry of the third entry',
    );
    assert.equal(stored.length, 1);
    const index = JSON.parse(fs.readFileSync(attachmentStore.indexPath, 'utf8'));
    assert.equal(Object.keys(index.attachments).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('unreadable revocation records refuse the capture instead of re-authorising it', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  const { baseUrl, close } = await startRouter(attachmentStore);
  try {
    const secret = selectionSecret(attachmentStore);
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const filePath = path.join(source, 'guarded.txt');
    fs.writeFileSync(filePath, 'guard the release record\n', 'utf8');
    const record = signedSelection({ secret, scopeToken, filePath });
    fs.writeFileSync(path.join(root, 'chat-path-selection-revocations.json'), '{not json', 'utf8');
    const refused = await postJson(`${baseUrl}/path-attachment-snapshots`, {
      scope_token: scopeToken,
      attachments: [record],
    });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.error_code, 'attachment_revocation_state_unreadable');
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('a waiting request never receives a copy that the batch then rolls back', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  try {
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const [firstPath, secondPath] = ['first.txt', 'second.txt'].map((name) => path.join(source, name));
    fs.writeFileSync(firstPath, 'first file contents\n', 'utf8');
    fs.writeFileSync(secondPath, 'second file contents\n', 'utf8');
    const [firstEntry, secondEntry] = storeEntries(scopeToken, [firstPath, secondPath]);

    const originalCopy = attachmentStore._copySnapshotBlob.bind(attachmentStore);
    let signalFirstCopied;
    const firstCopied = new Promise((resolve) => { signalFirstCopied = resolve; });
    attachmentStore._copySnapshotBlob = async (args) => {
      if (args.entry.selectionAttachmentId !== firstEntry.selection_attachment_id) {
        // The first file is copied but the batch has not published it yet; the
        // second file then fails, and a concurrent request arrived in between.
        await firstCopied;
        await new Promise((resolve) => setTimeout(resolve, 150));
        throw Object.assign(new Error('the second file changed while copying'), {
          code: 'draft_attachment_bytes_changed',
        });
      }
      const record = await originalCopy(args);
      signalFirstCopied();
      return record;
    };

    const batch = attachmentStore.stagePathSnapshots(scopeToken, [firstEntry, secondEntry]);
    batch.catch(() => {});
    await firstCopied;
    const waiting = attachmentStore.stagePathSnapshots(scopeToken, [firstEntry]);

    const [batchOutcome, waitingOutcome] = await Promise.allSettled([
      withTimeout(batch, 5_000, 'snapshot batch'),
      withTimeout(waiting, 5_000, 'concurrent capture'),
    ]);
    assert.equal(batchOutcome.status, 'rejected');
    assert.equal(batchOutcome.reason.code, 'draft_attachment_bytes_changed');
    // Nothing was handed to the wait — not a record that is deleted afterwards.
    assert.equal(waitingOutcome.status, 'rejected');
    assert.equal(waitingOutcome.reason.code, 'draft_attachment_bytes_changed');

    const index = attachmentStore.loadIndex();
    assert.deepEqual(Object.keys(index.attachments), []);
    const blobs = fs.existsSync(attachmentStore.blobRoot) ? fs.readdirSync(attachmentStore.blobRoot) : [];
    assert.deepEqual(blobs, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('concurrent captures of one selection share a single published copy', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  try {
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const filePath = path.join(source, 'shared.txt');
    fs.writeFileSync(filePath, 'shared copy contents\n', 'utf8');
    const [entry] = storeEntries(scopeToken, [filePath]);

    const originalCopy = attachmentStore._copySnapshotBlob.bind(attachmentStore);
    let copies = 0;
    attachmentStore._copySnapshotBlob = async (args) => {
      copies += 1;
      await new Promise((resolve) => setTimeout(resolve, 60));
      return originalCopy(args);
    };

    const [first, second] = await Promise.all([
      withTimeout(attachmentStore.stagePathSnapshots(scopeToken, [entry]), 5_000, 'first capture'),
      withTimeout(attachmentStore.stagePathSnapshots(scopeToken, [entry]), 5_000, 'second capture'),
    ]);
    assert.equal(copies, 1);
    assert.equal(first[0].attachment_id, second[0].attachment_id);
    const index = JSON.parse(fs.readFileSync(attachmentStore.indexPath, 'utf8'));
    assert.equal(Object.keys(index.attachments).length, 1);
    attachmentStore.read(scopeToken, first[0].attachment_id);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('an upload cannot spend the capacity a capture batch is already holding', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  try {
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const filePath = path.join(source, 'reserved.bin');
    fs.writeFileSync(filePath, Buffer.alloc(300 * 1024, 7));
    const [entry] = storeEntries(scopeToken, [filePath]);

    // Leave exactly 512 KiB of the shared budget free.
    const perRecordMax = 64 * 1024 * 1024;
    const storeMax = 512 * 1024 * 1024;
    const seeded = { schema_version: 1, attachments: {} };
    for (let index = 0; index < 8; index += 1) {
      const attachmentId = `draft-att-${crypto.randomUUID()}`;
      seeded.attachments[attachmentId] = {
        attachment_id: attachmentId,
        scope_digest: 'c'.repeat(64),
        name: `seed-${index}.bin`,
        media_type: 'application/octet-stream',
        size: index === 7 ? perRecordMax - 512 * 1024 : perRecordMax,
        sha256: 'd'.repeat(64),
        created_at: new Date().toISOString(),
        expires_at: Date.now() + 86_400_000,
      };
    }
    fs.mkdirSync(attachmentStore.root, { recursive: true });
    fs.writeFileSync(attachmentStore.indexPath, JSON.stringify(seeded), 'utf8');

    const originalCopy = attachmentStore._copySnapshotBlob.bind(attachmentStore);
    let releaseCopy;
    const gate = new Promise((resolve) => { releaseCopy = resolve; });
    attachmentStore._copySnapshotBlob = async (args) => {
      await gate;
      return originalCopy(args);
    };

    const capture = attachmentStore.stagePathSnapshots(scopeToken, [entry]);
    // Let the reservation be taken before the upload runs.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const upload = Buffer.alloc(300 * 1024, 1);
    assert.throws(
      () => attachmentStore.stageMany(scopeToken, [{ buffer: upload, size: upload.length, originalname: 'late.bin' }]),
      (error) => error.code === 'draft_attachment_store_full',
    );

    releaseCopy();
    const stored = await withTimeout(capture, 5_000, 'reserved capture');
    assert.equal(stored.length, 1);
    // The shared index is still within its budget and still readable.
    const index = attachmentStore.loadIndex();
    const totalBytes = Object.values(index.attachments).reduce((sum, record) => sum + record.size, 0);
    assert.ok(totalBytes <= storeMax);
    assert.equal(Object.keys(index.attachments).length, 9);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('a capture batch cannot overbook record slots an earlier batch reserved', async () => {
  const root = createTempDir();
  const source = createTempDir('chat-path-snapshot-src-');
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: root });
  try {
    const scopeToken = createDraftScopeToken({ connectionId: 'conn-1', agentId: 'momo' });
    const recordLimit = 32_768;
    const seeded = { schema_version: 1, attachments: {} };
    for (let index = 0; index < recordLimit - 2; index += 1) {
      const attachmentId = `draft-att-${crypto.randomUUID()}`;
      seeded.attachments[attachmentId] = {
        attachment_id: attachmentId,
        scope_digest: 'e'.repeat(64),
        name: `seed-${index}.bin`,
        media_type: 'application/octet-stream',
        size: 0,
        sha256: 'f'.repeat(64),
        created_at: new Date().toISOString(),
        expires_at: Date.now() + 86_400_000,
      };
    }
    fs.mkdirSync(attachmentStore.root, { recursive: true });
    fs.writeFileSync(attachmentStore.indexPath, JSON.stringify(seeded), 'utf8');

    const paths = ['a.txt', 'b.txt', 'c.txt'].map((name) => path.join(source, name));
    for (const filePath of paths) fs.writeFileSync(filePath, '', 'utf8');
    const entries = storeEntries(scopeToken, paths);

    const originalCopy = attachmentStore._copySnapshotBlob.bind(attachmentStore);
    let releaseCopy;
    const gate = new Promise((resolve) => { releaseCopy = resolve; });
    attachmentStore._copySnapshotBlob = async (args) => {
      await gate;
      return originalCopy(args);
    };

    // Two free slots, so a two-entry batch fits; a second batch then must not.
    const firstBatch = attachmentStore.stagePathSnapshots(scopeToken, [entries[0], entries[1]]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await assert.rejects(
      attachmentStore.stagePathSnapshots(scopeToken, [entries[2]]),
      (error) => error.code === 'draft_attachment_record_limit',
    );

    releaseCopy();
    const stored = await withTimeout(firstBatch, 10_000, 'first capture batch');
    assert.equal(stored.length, 2);
    const index = attachmentStore.loadIndex();
    assert.equal(Object.keys(index.attachments).length, recordLimit);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});
