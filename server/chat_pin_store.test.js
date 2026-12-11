import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';

import { ChatPinStore, createChatPinRouter } from './chat_pin_store.js';
import {
  CHAT_PIN_SCHEMA_VERSION,
  chatPinScopeFingerprint,
  createChatPinScopeToken,
} from '../shared/chat_pin_contract.js';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chat-pin-test-'));
}

function pin(messageRef = 'run:req-1:assistant', agentId = 'kasumi') {
  return {
    message_ref: messageRef,
    message_key: messageRef,
    source_agent_id: agentId,
    source_agent_name: agentId,
    source_session_id: 'session-1',
    role: 'assistant',
    timestamp: '2026-10-24T00:00:00.000Z',
    pinned_at: '2026-10-24T00:01:00.000Z',
    content: `Pinned ${messageRef}`,
  };
}

function request(scopeToken, mutation = undefined, knownRevision = 0) {
  return {
    schema_version: CHAT_PIN_SCHEMA_VERSION,
    scopes: [{
      scope_token: scopeToken,
      known_revision: knownRevision,
      ...(mutation ? { mutation } : {}),
    }],
  };
}

test('ChatPinStore persists one private pin and publishes only its scope fingerprint', () => {
  const tempDir = createTempDir();
  try {
    let changed = null;
    const store = new ChatPinStore({ stateDir: tempDir, onChange: (event) => { changed = event; } });
    const scope = createChatPinScopeToken({ connectionId: 'hashi3', agentId: 'kasumi' });
    const message = pin();
    const result = store.sync(request(scope, {
      base_revision: 0,
      client_mutation_id: 'mutation-1',
      pin: message,
    }));

    assert.equal(result.ok, true);
    assert.equal(result.revision, 1);
    assert.deepEqual(result.scopes[0].pin, message);
    assert.deepEqual(changed, {
      revision: 1,
      changed_scopes: [scope],
      scope_fingerprints: [chatPinScopeFingerprint(scope)],
    });
    assert.equal(JSON.stringify(changed).includes(message.content), false);

    const reloaded = new ChatPinStore({ stateDir: tempDir }).sync(request(scope));
    assert.equal(reloaded.scopes[0].revision, 1);
    assert.deepEqual(reloaded.scopes[0].pin, message);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatPinStore rejects a stale divergent mutation and handles a repeated mutation idempotently', () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatPinStore({ stateDir: tempDir });
    const scope = createChatPinScopeToken({ connectionId: 'hashi3', agentId: 'kasumi' });
    const first = request(scope, {
      base_revision: 0,
      client_mutation_id: 'mutation-1',
      pin: pin('message-1'),
    });
    assert.equal(store.sync(first).revision, 1);
    assert.equal(store.sync(first).revision, 1);

    const conflict = store.sync(request(scope, {
      base_revision: 0,
      client_mutation_id: 'mutation-2',
      pin: pin('message-2'),
    }));
    assert.equal(conflict.ok, false);
    assert.equal(conflict.error_code, 'chat_pin_conflict');
    assert.equal(conflict.scopes[0].conflict, true);
    assert.equal(conflict.scopes[0].pin.message_ref, 'message-1');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatPinStore keeps an unpin tombstone and migration cannot resurrect it', () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatPinStore({ stateDir: tempDir });
    const scope = createChatPinScopeToken({ connectionId: 'hashi3', agentId: 'kasumi' });
    store.sync(request(scope, {
      base_revision: 0,
      client_mutation_id: 'mutation-1',
      pin: pin('message-1'),
    }));
    const cleared = store.sync(request(scope, {
      base_revision: 1,
      client_mutation_id: 'mutation-2',
      pin: null,
    }, 1));
    assert.equal(cleared.scopes[0].revision, 2);
    assert.equal(cleared.scopes[0].deleted, true);
    assert.equal(cleared.scopes[0].pin, null);

    const migration = store.sync(request(scope, {
      base_revision: 2,
      client_mutation_id: 'migration-1',
      pin: pin('stale-local-message'),
      adopt_if_empty: true,
    }, 2));
    assert.equal(migration.ok, true);
    assert.equal(migration.revision, 2);
    assert.equal(migration.scopes[0].deleted, true);
    assert.equal(migration.scopes[0].pin, null);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ChatPinStore prevents a pin from crossing into another Agent scope', () => {
  const tempDir = createTempDir();
  try {
    const store = new ChatPinStore({ stateDir: tempDir });
    const scope = createChatPinScopeToken({ connectionId: 'hashi3', agentId: 'kasumi' });
    assert.throws(() => store.sync(request(scope, {
      base_revision: 0,
      client_mutation_id: 'mutation-1',
      pin: pin('message-1', 'lily'),
    })), /does not belong/u);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('createChatPinRouter returns authoritative state and private no-store headers', async () => {
  const tempDir = createTempDir();
  const store = new ChatPinStore({ stateDir: tempDir });
  const app = express();
  app.use(express.json());
  app.use('/api/chat/pins', createChatPinRouter({ store }));
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const scope = createChatPinScopeToken({ connectionId: 'hashi3', agentId: 'kasumi' });
    const response = await fetch(`http://127.0.0.1:${port}/api/chat/pins/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request(scope, {
        base_revision: 0,
        client_mutation_id: 'mutation-1',
        pin: pin(),
      })),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.scopes[0].pin.source_agent_id, 'kasumi');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
