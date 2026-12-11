import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';

import {
  ChatDraftStore,
  createChatDraftRouter,
  ChatDraftStoreError,
} from './chat_draft_store.js';
import {
  createDraftScopeToken,
  CHAT_DRAFT_SCHEMA_VERSION,
  DEFAULT_DRAFT_EXPIRY_DAYS,
  MAX_CHAT_DRAFT_SCOPES,
  draftScopeFingerprint,
} from '../shared/chat_draft_contract.js';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chat-draft-test-'));
}

test('ChatDraftStore initializes empty state and writes atomically', () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatDraftStore({ stateDir: tempDir });
    const state = store.load();
    assert.equal(state.schema_version, CHAT_DRAFT_SCHEMA_VERSION);
    assert.equal(state.revision, 0);
    assert.deepEqual(state.scopes, {});
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatDraftStore saves draft and advances revision', () => {
  const tempDir = createTempDir();
  try {
    let notified = null;
    const store = new ChatDraftStore({
      stateDir: tempDir,
      onChange: (evt) => {
        notified = evt;
      },
    });

    const token = createDraftScopeToken({
      connectionId: 'conn-1',
      agentId: 'momo',
    });

    const res = store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [
        {
          scope_token: token,
          known_revision: 0,
          mutation: {
            base_revision: 0,
            client_mutation_id: 'mut-1',
            editor_client_id: 'editor-client-opaque-1',
            text: 'Hello from device 1',
          },
        },
      ],
    });

    assert.equal(res.ok, true);
    assert.equal(res.revision, 1);
    assert.equal(res.scopes.length, 1);
    assert.equal(res.scopes[0].revision, 1);
    assert.equal(res.scopes[0].text, 'Hello from device 1');
    assert.equal(res.scopes[0].conflict, false);
    assert.equal(res.scopes[0].editor_client_id, undefined);

    assert.ok(notified);
    assert.equal(notified.revision, 1);
    assert.deepEqual(notified.changed_scopes, [token]);
    // Event contains scope fingerprint, not draft text!
    assert.ok(notified.scope_fingerprints);
    assert.equal(notified.text, undefined);
    assert.equal(notified.editor_client_id, undefined);
    assert.equal(JSON.stringify(notified).includes('editor-client-opaque-1'), false);

    // Verify persisted state on disk
    const reloaded = store.load();
    assert.equal(reloaded.revision, 1);
    assert.equal(reloaded.scopes[token].text, 'Hello from device 1');
    assert.equal(reloaded.scopes[token].editor_client_id, 'editor-client-opaque-1');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatDraftStore detects conflict when base_revision is stale and text differs', () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatDraftStore({ stateDir: tempDir });
    const token = createDraftScopeToken({ connectionId: 'c1', agentId: 'a1' });

    // Initial write
    store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [
        {
          scope_token: token,
          known_revision: 0,
          mutation: { base_revision: 0, client_mutation_id: 'm1', text: 'First write' },
        },
      ],
    });

    // Device A advances revision to 2
    store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [
        {
          scope_token: token,
          known_revision: 1,
          mutation: { base_revision: 1, client_mutation_id: 'm2', text: 'Second write by Device A' },
        },
      ],
    });

    // Device B tries to write with stale base_revision 1
    const conflictRes = store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [
        {
          scope_token: token,
          known_revision: 1,
          mutation: { base_revision: 1, client_mutation_id: 'm3', text: 'Concurrent write by Device B' },
        },
      ],
    });

    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.error_code, 'draft_conflict');
    assert.equal(conflictRes.scopes.length, 1);
    assert.equal(conflictRes.scopes[0].conflict, true);
    assert.equal(conflictRes.scopes[0].revision, 2);
    assert.equal(conflictRes.scopes[0].text, 'Second write by Device A');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatDraftStore silently converges when concurrent text is identical', () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatDraftStore({ stateDir: tempDir });
    const token = createDraftScopeToken({ connectionId: 'c1', agentId: 'a1' });

    store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [
        {
          scope_token: token,
          known_revision: 0,
          mutation: { base_revision: 0, client_mutation_id: 'm1', text: 'Identical draft' },
        },
      ],
    });

    // Another client writes the exact same text from base 0
    const res = store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [
        {
          scope_token: token,
          known_revision: 0,
          mutation: { base_revision: 0, client_mutation_id: 'm2', text: 'Identical draft' },
        },
      ],
    });

    assert.equal(res.ok, true);
    assert.equal(res.scopes[0].conflict, false);
    assert.equal(res.scopes[0].text, 'Identical draft');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatDraftStore idempotently handles repeated mutation IDs', () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatDraftStore({ stateDir: tempDir });
    const token = createDraftScopeToken({ connectionId: 'c1', agentId: 'a1' });

    const req = {
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [
        {
          scope_token: token,
          known_revision: 0,
          mutation: { base_revision: 0, client_mutation_id: 'mut-fixed', text: 'Text once' },
        },
      ],
    };

    const res1 = store.sync(req);
    assert.equal(res1.ok, true);
    assert.equal(res1.revision, 1);

    // Repeated identical submission
    const res2 = store.sync(req);
    assert.equal(res2.ok, true);
    assert.equal(res2.revision, 1); // No new revision!
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatDraftStore keeps a versioned deletion marker on explicit clear', () => {
  const tempDir = createTempDir();
  try {
    const changes = [];
    const store = new ChatDraftStore({
      stateDir: tempDir,
      onChange: (event) => changes.push(event),
    });
    const token = createDraftScopeToken({ connectionId: 'c1', agentId: 'a1' });

    store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [
        {
          scope_token: token,
          known_revision: 0,
          mutation: { base_revision: 0, client_mutation_id: 'm1', text: 'To be cleared' },
        },
      ],
    });

    const clearRes = store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [
        {
          scope_token: token,
          known_revision: 1,
          mutation: { base_revision: 1, client_mutation_id: 'm2', text: '' },
        },
      ],
    });

    assert.equal(clearRes.ok, true);
    assert.equal(clearRes.revision, 2);
    assert.equal(clearRes.scopes[0].scope_token, token);
    assert.equal(clearRes.scopes[0].revision, 2);
    assert.equal(clearRes.scopes[0].text, '');
    assert.deepEqual(clearRes.scopes[0].attachments, []);
    assert.equal(clearRes.scopes[0].deleted, true);
    assert.equal(clearRes.scopes[0].conflict, false);
    assert.ok(Date.parse(clearRes.scopes[0].updated_at));
    assert.equal(changes.length, 2);
    assert.equal(changes[1].revision, 2);
    assert.deepEqual(changes[1].changed_scopes, [token]);
    assert.deepEqual(changes[1].scope_fingerprints, [draftScopeFingerprint(token)]);
    assert.equal(changes[1].text, undefined);
    assert.equal(JSON.stringify(changes[1]).includes('To be cleared'), false);

    const state = store.load();
    assert.equal(state.revision, 2);
    assert.equal(state.scopes[token].revision, 2);
    assert.equal(state.scopes[token].deleted, true);
    assert.equal(state.scopes[token].text, '');

    const missingRes = store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [{ scope_token: token, known_revision: 2 }],
    });
    assert.equal(missingRes.scopes[0].revision, 2);
    assert.equal(missingRes.scopes[0].deleted, true);

    const staleWrite = store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [{
        scope_token: token,
        known_revision: 1,
        mutation: {
          base_revision: 1,
          client_mutation_id: 'stale-device-write',
          text: 'Old draft returning from another device',
        },
      }],
    });
    assert.equal(staleWrite.ok, false);
    assert.equal(staleWrite.error_code, 'draft_conflict');
    assert.equal(staleWrite.scopes[0].revision, 2);
    assert.equal(staleWrite.scopes[0].deleted, true);

    const legacyAutomaticRetry = store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [{
        scope_token: token,
        known_revision: 2,
        mutation: {
          base_revision: 2,
          client_mutation_id: 'legacy-automatic-retry',
          text: 'Old draft returning from another device',
        },
      }],
    });
    assert.equal(legacyAutomaticRetry.ok, false);
    assert.equal(legacyAutomaticRetry.scopes[0].deleted, true);
    assert.equal(store.load().scopes[token].deleted, true);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatDraftStore physically prunes expired records and returns canonical empty scope', () => {
  const tempDir = createTempDir();
  try {
    let nowMs = Date.parse('2026-01-01T00:00:00.000Z');
    const store = new ChatDraftStore({
      stateDir: tempDir,
      now: () => new Date(nowMs).toISOString(),
    });
    const token = createDraftScopeToken({ connectionId: 'c1', agentId: 'expired' });

    store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [{
        scope_token: token,
        known_revision: 0,
        mutation: { base_revision: 0, client_mutation_id: 'm-expired', text: 'Old draft' },
      }],
    });

    nowMs += DEFAULT_DRAFT_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
    const expired = store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [{ scope_token: token, known_revision: 1 }],
    });

    assert.deepEqual(expired.scopes[0], {
      scope_token: token,
      revision: 0,
      text: '',
      attachments: [],
      updated_at: null,
      conflict: false,
    });
    const persisted = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
    assert.equal(persisted.revision, 1);
    assert.equal(persisted.scopes[token], undefined);
    assert.equal(Object.keys(persisted.scopes).length, 0);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatDraftStore validates the complete state before persisting expiry pruning', () => {
  const tempDir = createTempDir();
  try {
    const nowIso = '2026-02-01T00:00:00.000Z';
    const expiredToken = createDraftScopeToken({ connectionId: 'c1', agentId: 'expired' });
    const invalidToken = createDraftScopeToken({ connectionId: 'c1', agentId: 'invalid' });
    const store = new ChatDraftStore({ stateDir: tempDir, now: () => nowIso });
    const persisted = `${JSON.stringify({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      revision: 1,
      scopes: {
        [expiredToken]: {
          revision: 1,
          updated_at: '2025-01-01T00:00:00.000Z',
          text: 'Expired draft',
          expires_at: Date.parse('2025-02-01T00:00:00.000Z'),
        },
        [invalidToken]: {
          revision: 2,
          updated_at: nowIso,
          text: 'Invalid revision draft',
          expires_at: Date.parse('2026-03-01T00:00:00.000Z'),
        },
      },
    }, null, 2)}\n`;
    fs.writeFileSync(store.filePath, persisted, 'utf8');

    assert.throws(
      () => store.load(),
      (error) => error instanceof ChatDraftStoreError && error.code === 'chat_draft_state_corrupt',
    );
    assert.equal(fs.readFileSync(store.filePath, 'utf8'), persisted);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatDraftStore releases expired capacity before accepting a new scope', () => {
  const tempDir = createTempDir();
  try {
    const nowMs = Date.parse('2026-03-01T00:00:00.000Z');
    const nowIso = new Date(nowMs).toISOString();
    const store = new ChatDraftStore({ stateDir: tempDir, now: () => nowIso });
    const scopes = {};
    let expiredToken = null;
    for (let index = 0; index < MAX_CHAT_DRAFT_SCOPES; index += 1) {
      const token = createDraftScopeToken({ connectionId: `capacity-${index}`, agentId: 'agent' });
      if (index === 0) expiredToken = token;
      scopes[token] = {
        revision: index + 1,
        updated_at: nowIso,
        text: `Draft ${index}`,
        expires_at: index === 0 ? nowMs - 1 : nowMs + 60_000,
      };
    }
    fs.writeFileSync(store.filePath, `${JSON.stringify({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      revision: MAX_CHAT_DRAFT_SCOPES,
      scopes,
    })}\n`, 'utf8');

    const newToken = createDraftScopeToken({ connectionId: 'capacity-new', agentId: 'agent' });
    const result = store.sync({
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      scopes: [{
        scope_token: newToken,
        known_revision: 0,
        mutation: { base_revision: 0, client_mutation_id: 'capacity-new', text: 'New draft' },
      }],
    });

    assert.equal(result.ok, true);
    const persisted = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
    assert.equal(persisted.scopes[expiredToken], undefined);
    assert.equal(persisted.scopes[newToken].text, 'New draft');
    assert.equal(Object.keys(persisted.scopes).length, MAX_CHAT_DRAFT_SCOPES);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('createChatDraftRouter handles HTTP requests, conflicts (409) and headers', async () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatDraftStore({ stateDir: tempDir });
    const diagnostics = [];
    const debugLog = {
      record(event, details) { diagnostics.push({ event, details }); },
    };
    const app = express();
    app.use(express.json());
    app.use('/api/chat/drafts', createChatDraftRouter({ store, debugLog }));

    const server = app.listen(0);
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}/api/chat/drafts/sync`;

    const token = createDraftScopeToken({ connectionId: 'c1', agentId: 'a1' });

    // Step 1: Write draft
    const res1 = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schema_version: CHAT_DRAFT_SCHEMA_VERSION,
        scopes: [
          {
            scope_token: token,
            known_revision: 0,
            mutation: { base_revision: 0, client_mutation_id: 'm1', text: 'Router draft' },
          },
        ],
      }),
    });

    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get('cache-control'), 'no-store');
    const data1 = await res1.json();
    assert.equal(data1.ok, true);
    assert.equal(data1.scopes[0].text, 'Router draft');

    // Step 2: Trigger 409 conflict
    const res2 = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schema_version: CHAT_DRAFT_SCHEMA_VERSION,
        scopes: [
          {
            scope_token: token,
            known_revision: 0,
            mutation: { base_revision: 0, client_mutation_id: 'm2', text: 'Conflicting router draft' },
          },
        ],
      }),
    });

    assert.equal(res2.status, 409);
    assert.equal(res2.headers.get('cache-control'), 'no-store');
    const data2 = await res2.json();
    assert.equal(data2.ok, false);
    assert.equal(data2.error_code, 'draft_conflict');
    assert.equal(data2.error, 'Draft conflict: the saved draft changed elsewhere.');
    assert.equal(data2.scopes[0].conflict, true);
    assert.equal(data2.scopes[0].text, 'Router draft');
    assert.deepEqual(diagnostics.map((entry) => entry.details.outcome), ['ok', 'conflict']);
    assert.equal(diagnostics[0].event, 'draft.sync.completed');
    assert.equal(diagnostics[0].details.scope_count, 1);
    assert.equal(diagnostics[0].details.mutation_count, 1);
    assert.equal(diagnostics[0].details.text_characters, 'Router draft'.length);
    assert.ok(diagnostics[0].details.duration_ms >= 0);
    assert.equal(JSON.stringify(diagnostics).includes('Router draft'), false);
    assert.equal(JSON.stringify(diagnostics).includes('Conflicting router draft'), false);

    server.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
