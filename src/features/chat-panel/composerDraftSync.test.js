import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ChatDraftStore } from '../../../server/chat_draft_store.js';
import { ChatDraftAttachmentStore } from '../../../server/chat_draft_attachment_store.js';
import {
  CHAT_DRAFT_EVENT_NAME,
  draftScopeFingerprint,
  validateDraftMutation,
} from '../../../shared/chat_draft_contract.js';
import {
  composerDraftKey,
  readComposerDraft,
  readComposerDraftActivity,
  readComposerDraftAttachments,
  writeComposerDraft,
  clearComposerDraft,
} from './composerDraftPolicy.js';
import {
  draftAgentSetKey,
  getComposerDraftScope,
  syncDraftToServer,
  recordComposerDraftLocalEdit,
  pullDraftFromServer,
  resolveDraftConflict,
  captureDraftSendContext,
  clearDraftAfterSend,
  restoreDraftOnSendFailed,
  syncAgentsDrafts,
  subscribeScopeDraft,
  initGlobalDraftSync,
  resetDraftSyncStateForTesting,
} from './composerDraftSync.js';

function setupTestEnvironment() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-draft-sync-test-'));
  const changeEvents = [];
  const attachmentStore = new ChatDraftAttachmentStore({ stateDir: tmpDir });
  const store = new ChatDraftStore({
    stateDir: tmpDir,
    attachmentStore,
    onChange: (event) => changeEvents.push(event),
  });
  resetDraftSyncStateForTesting();

  // Mock localStorage in globalThis
  const storage = new Map();
  globalThis.localStorage = {
    getItem(k) { return storage.get(k) ?? null; },
    setItem(k, v) { storage.set(k, String(v)); },
    removeItem(k) { storage.delete(k); },
    clear() { storage.clear(); },
  };

  // Helper to query current server scope
  const getServerRecord = (scopeToken) => {
    const res = store.sync({
      schema_version: 1,
      scopes: [{ scope_token: scopeToken, known_revision: 0 }],
    });
    return res.scopes?.[0] || null;
  };

  // Helper to seed a server draft
  const setServerDraft = (scopeToken, text, baseRevision = 0) => {
    return store.sync({
      schema_version: 1,
      scopes: [
        {
          scope_token: scopeToken,
          known_revision: baseRevision,
          mutation: {
            base_revision: baseRevision,
            client_mutation_id: `seed-${Date.now()}-${Math.random()}`,
            text,
          },
        },
      ],
    });
  };

  // Mock global fetch
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (url === '/api/chat/drafts/sync') {
      const body = JSON.parse(options.body);
      const result = store.sync(body);
      const status = result.ok ? 200 : result.error_code === 'draft_conflict' ? 409 : 400;
      return {
        status,
        ok: status === 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => result,
      };
    }
    throw new Error(`Unexpected url: ${url}`);
  };

  return {
    tmpDir,
    store,
    attachmentStore,
    storage,
    changeEvents,
    getServerRecord,
    setServerDraft,
    cleanup() {
      globalThis.fetch = originalFetch;
      resetDraftSyncStateForTesting();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('a stalled draft response body releases the queue without replay and cannot roll back a later edit', async t => {
  const env = setupTestEnvironment();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const body = deferred(), reading = deferred();
  const scope = getComposerDraftScope('timeout-connection', 'timeout-agent');
  const key = composerDraftKey('timeout-connection', 'timeout-agent');
  const serverFetch = globalThis.fetch;
  let signal, calls = 0, outcome, pending;
  try {
    globalThis.fetch = async (url, options) => {
      calls += 1;
      signal = options.signal;
      const response = await serverFetch(url, options);
      return { ...response, json: () => { reading.resolve(); return body.promise.then(() => response.json()); } };
    };
    recordComposerDraftLocalEdit(scope, key, 'Before the stalled body', []);
    writeComposerDraft(key, 'Before the stalled body');
    pending = syncDraftToServer(scope, key, 'Before the stalled body', { immediate: true })
      .then(result => { outcome = result; });
    await reading.promise;
    t.mock.timers.tick(15_000);
    await new Promise(setImmediate);
    assert.equal(outcome?.offline, true, 'A body reader ignoring abort cannot own the queue forever');
    assert.equal(signal.aborted, true);
    assert.equal(calls, 1, 'Timeout does not replay an uncertain write');
    assert.equal(readComposerDraft(key), 'Before the stalled body');
    globalThis.fetch = serverFetch;
    recordComposerDraftLocalEdit(scope, key, 'A newer explicit edit', []);
    writeComposerDraft(key, 'A newer explicit edit');
    assert.equal((await syncDraftToServer(scope, key, 'A newer explicit edit', { immediate: true })).ok, true);
    const confirmed = captureDraftSendContext(scope, key).revision;
    body.resolve();
    await new Promise(setImmediate);
    assert.equal(readComposerDraft(key), 'A newer explicit edit');
    assert.equal(env.getServerRecord(scope).text, 'A newer explicit edit');
    assert.equal(captureDraftSendContext(scope, key).revision, confirmed);
  } finally { body.resolve(); await pending; env.cleanup(); }
});

test('getComposerDraftScope generates stable canonical tokens', () => {
  const token1 = getComposerDraftScope('conn-1', 'agent-alpha');
  assert.equal(token1, '["workbench-chat-draft-scope/v1","","conn-1","","agent-alpha"]');

  const token2 = getComposerDraftScope('conn-1', 'agent-alpha', 'http://127.0.0.1:8080');
  assert.match(token2, /^\["workbench-chat-draft-scope\/v1","","conn-1","[0-9a-f]{16}","agent-alpha"\]$/);

  const token3 = getComposerDraftScope('conn-1', 'agent-alpha', 'http://127.0.0.1:8080', 'user1');
  assert.match(token3, /^\["workbench-chat-draft-scope\/v1","user1","conn-1","[0-9a-f]{16}","agent-alpha"\]$/);
  assert.notEqual(
    getComposerDraftScope('conn-1', 'agent-alpha', 'http://hashi-one.example'),
    getComposerDraftScope('conn-1', 'agent-alpha', 'http://hashi-two.example'),
  );
});

test('syncDraftToServer saves draft immediately and updates local cache', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    const result = await syncDraftToServer(scopeToken, key, 'Hello world', { immediate: true });
    assert.equal(result.ok, true);
    assert.equal(result.revision, 1);
    assert.equal(readComposerDraft(key), 'Hello world');

    // Server record exists
    const record = env.getServerRecord(scopeToken);
    assert.ok(record);
    assert.equal(record.text, 'Hello world');
    assert.equal(record.revision, 1);
    assert.equal(readComposerDraftActivity(key), Date.parse(record.updated_at));
  } finally {
    env.cleanup();
  }
});

test('syncDraftToServer debounces rapid typing', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    // First rapid write
    void syncDraftToServer(scopeToken, key, 'first');
    // Second rapid write before 750ms
    const secondPromise = syncDraftToServer(scopeToken, key, 'second');

    const result = await secondPromise;
    assert.equal(result.ok, true);
    assert.equal(result.revision, 1);
    assert.equal(readComposerDraft(key), 'second');

    const record = env.getServerRecord(scopeToken);
    assert.equal(record.text, 'second');
    assert.equal(record.revision, 1);
  } finally {
    env.cleanup();
  }
});

test('send flush waits for an in-flight autosave before capturing and clearing its revision', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn-race', 'agent-race');
    const key = composerDraftKey('conn-race', 'agent-race');
    const serviceFetch = globalThis.fetch;
    let releaseFirst;
    let markStarted;
    const started = new Promise((resolve) => { markStarted = resolve; });
    const blocked = new Promise((resolve) => { releaseFirst = resolve; });
    let delayed = false;
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      if (!delayed && body.scopes?.[0]?.mutation?.text === 'Sent prompt') {
        delayed = true;
        markStarted();
        await blocked;
      }
      return serviceFetch(url, options);
    };

    const autosave = syncDraftToServer(scopeToken, key, 'Sent prompt', { immediate: true });
    await started;
    let flushSettled = false;
    const flush = syncDraftToServer(scopeToken, key, 'Sent prompt', { immediate: true })
      .then((result) => {
        flushSettled = true;
        return result;
      });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(flushSettled, false);

    releaseFirst();
    assert.equal((await autosave).ok, true);
    assert.equal((await flush).ok, true);
    const sendContext = captureDraftSendContext(scopeToken, key);
    assert.equal(sendContext.revision, 1);
    await clearDraftAfterSend(scopeToken, key, sendContext);

    const record = env.getServerRecord(scopeToken);
    assert.equal(record.revision, 2);
    assert.equal(record.deleted, true);
    assert.equal(record.text, '');
    assert.deepEqual(record.attachments, []);
    assert.equal(readComposerDraft(key), '');
  } finally {
    env.cleanup();
  }
});

test('pullDraftFromServer restores synchronized attachment metadata with the draft', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn-attachments', 'agent-attachments');
    const key = composerDraftKey('conn-attachments', 'agent-attachments');
    const [attachment] = env.attachmentStore.stageMany(scopeToken, [{
      originalname: 'research.txt',
      mimetype: 'text/plain',
      size: 15,
      buffer: Buffer.from('research source'),
    }]);
    env.store.sync({
      schema_version: 1,
      scopes: [{
        scope_token: scopeToken,
        known_revision: 0,
        mutation: {
          base_revision: 0,
          client_mutation_id: 'remote-attachment',
          text: 'Review this',
          attachment_ids: [attachment.attachment_id],
        },
      }],
    });

    const result = await pullDraftFromServer(scopeToken, key, '', { attachmentIds: [] });
    assert.equal(result.adopted, true);
    assert.equal(result.attachments.length, 1);
    assert.deepEqual(readComposerDraftAttachments(key).map((item) => ({
      type: item.type,
      attachment: item.attachment,
    })), [{ type: 'draft', attachment }]);
  } finally {
    env.cleanup();
  }
});

test('batch attachment refresh updates the visible editor before another pull can erase the restored file', async () => {
  const env=setupTestEnvironment();
  try {
    const connection='file-share-restore',agent='shared-agent',scope=getComposerDraftScope(connection,agent);
    const key=composerDraftKey(connection,agent);
    const [attachment]=env.attachmentStore.stageMany(scope,[{
      originalname:'shared.txt',mimetype:'text/plain',size:6,buffer:Buffer.from('shared'),
    }]);
    env.store.sync({schema_version:1,scopes:[{scope_token:scope,known_revision:0,mutation:{
      base_revision:0,client_mutation_id:'seed-shared-file',text:'',attachment_ids:[attachment.attachment_id],
    }}]});
    let visibleText='',visibleAttachments=[];
    const unsubscribe=subscribeScopeDraft(scope,update=>{
      if(typeof update.adoptedText==='string')visibleText=update.adoptedText;
      if(Array.isArray(update.adoptedAttachments))visibleAttachments=update.adoptedAttachments;
    },{key,getCurrentText:()=>visibleText,getCurrentAttachmentIds:()=>visibleAttachments.map(item=>item.attachment.attachment_id)});
    await syncAgentsDrafts(connection,[{id:agent}]);
    assert.equal(visibleAttachments.length,1);
    await pullDraftFromServer(scope,key,visibleText,{attachmentIds:visibleAttachments.map(item=>item.attachment.attachment_id)});
    assert.deepEqual(env.getServerRecord(scope).attachments.map(item=>item.attachment_id),[attachment.attachment_id]);
    unsubscribe();
  } finally {env.cleanup();}
});
test('batch refresh preserves live edits before local persistence and offers a conflict', async () => {
  const env=setupTestEnvironment();
  try {
    const connection='file-share-typing',agent='shared-agent',scope=getComposerDraftScope(connection,agent);
    const key=composerDraftKey(connection,agent);
    env.setServerDraft(scope,'Remote draft');
    let visibleText='Still typing',conflict=null;
    const unsubscribe=subscribeScopeDraft(scope,update=>{
      if(typeof update.adoptedText==='string')visibleText=update.adoptedText;
      conflict=update.conflict;
    },{key,getCurrentText:()=>visibleText,getCurrentAttachmentIds:()=>[]});
    await syncAgentsDrafts(connection,[{id:agent}]);
    assert.equal(visibleText,'Still typing');
    assert.equal(conflict.remoteText,'Remote draft');
    assert.equal(env.getServerRecord(scope).text,'Remote draft');
    unsubscribe();
  } finally {env.cleanup();}
});

test('pullDraftFromServer adopts remote draft in normal mode', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    // Put remote draft directly on server
    env.setServerDraft(scopeToken, 'Remote content');

    const pullResult = await pullDraftFromServer(scopeToken, key, '');
    assert.equal(pullResult.remoteExists, true);
    assert.equal(pullResult.adopted, true);
    assert.equal(pullResult.text, 'Remote content');
    assert.equal(readComposerDraft(key), 'Remote content');
    assert.equal(readComposerDraftActivity(key), Date.parse(env.getServerRecord(scopeToken).updated_at));
  } finally {
    env.cleanup();
  }
});

test('a late initial pull preserves text edited while the response was in flight', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn-late-pull', 'agent-late-pull');
    const key = composerDraftKey('conn-late-pull', 'agent-late-pull');
    env.setServerDraft(scopeToken, 'REMOTE-OLD');
    let editorText = '';
    const unsubscribe = subscribeScopeDraft(scopeToken, () => {}, {
      getCurrentText: () => editorText,
      getCurrentAttachmentIds: () => [],
    });
    const serviceFetch = globalThis.fetch;
    const started = deferred();
    const release = deferred();
    globalThis.fetch = async (...args) => {
      const response = await serviceFetch(...args);
      started.resolve();
      await release.promise;
      return response;
    };

    const pulling = pullDraftFromServer(scopeToken, key, editorText);
    await started.promise;
    editorText = 'LOCAL-NEW';
    writeComposerDraft(key, editorText);
    release.resolve();
    const result = await pulling;

    assert.equal(readComposerDraft(key), 'LOCAL-NEW');
    assert.equal(result.conflict, true);
    assert.equal(result.remoteText, 'REMOTE-OLD');
    unsubscribe();
  } finally {
    env.cleanup();
  }
});

test('a late save acknowledgement advances the baseline without reverting newer local text', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn-late-ack', 'agent-late-ack');
    const key = composerDraftKey('conn-late-ack', 'agent-late-ack');
    let editorText = 'V1';
    writeComposerDraft(key, editorText);
    const unsubscribe = subscribeScopeDraft(scopeToken, () => {}, {
      getCurrentText: () => editorText,
      getCurrentAttachmentIds: () => [],
    });
    const serviceFetch = globalThis.fetch;
    const started = deferred();
    const release = deferred();
    const mutations = [];
    let blockFirst = true;
    globalThis.fetch = async (...args) => {
      const body = JSON.parse(args[1].body);
      const mutation = body.scopes?.[0]?.mutation;
      if (mutation) mutations.push(structuredClone(mutation));
      const response = await serviceFetch(...args);
      if (blockFirst && mutation?.text === 'V1') {
        blockFirst = false;
        started.resolve();
        await release.promise;
      }
      return response;
    };

    const savingV1 = syncDraftToServer(scopeToken, key, 'V1', { immediate: true });
    await started.promise;
    editorText = 'V2';
    writeComposerDraft(key, editorText);
    release.resolve();
    assert.equal((await savingV1).ok, true);
    assert.equal(readComposerDraft(key), 'V2');

    assert.equal((await syncDraftToServer(scopeToken, key, 'V2', { immediate: true })).ok, true);
    assert.equal(mutations[1].base_revision, 1);
    assert.equal(env.getServerRecord(scopeToken).text, 'V2');
    assert.equal(env.getServerRecord(scopeToken).revision, 2);
    unsubscribe();
  } finally {
    env.cleanup();
  }
});

test('pullDraftFromServer does not auto-inject in Simple Mode', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    env.setServerDraft(scopeToken, 'Secret prompt');

    const pullResult = await pullDraftFromServer(scopeToken, key, '', { isSimpleMode: true });
    assert.equal(pullResult.remoteExists, true);
    assert.equal(pullResult.simpleAvailable, true);
    assert.equal(pullResult.remoteText, 'Secret prompt');
    // Draft was NOT written to local storage
    assert.equal(readComposerDraft(key), '');
  } finally {
    env.cleanup();
  }
});

test('pullDraftFromServer detects conflict when local and remote both have different unsynced text', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    env.setServerDraft(scopeToken, 'Remote text');

    const pullResult = await pullDraftFromServer(scopeToken, key, 'Local edits');
    assert.equal(pullResult.remoteExists, true);
    assert.equal(pullResult.conflict, true);
    assert.equal(pullResult.remoteText, 'Remote text');
  } finally {
    env.cleanup();
  }
});

test('resolveDraftConflict handles "this" and "other" choices', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    env.setServerDraft(scopeToken, 'Remote version');

    await pullDraftFromServer(scopeToken, key, 'Local version');

    // Choose 'this': overwrites remote with local
    const chosenThis = await resolveDraftConflict(scopeToken, key, 'this', 'Local version');
    assert.equal(chosenThis, 'Local version');
    assert.equal(env.getServerRecord(scopeToken).text, 'Local version');
    assert.equal(env.getServerRecord(scopeToken).revision, 2);

    // Setup another conflict: remote changes to 'Device B new text' while local changes to 'Local version 2'
    env.setServerDraft(scopeToken, 'Device B new text', 2);
    await pullDraftFromServer(scopeToken, key, 'Local version 2');

    // Choose 'other': adopts remote text
    const chosenOther = await resolveDraftConflict(scopeToken, key, 'other', 'Local version 2');
    assert.equal(chosenOther, 'Device B new text');
    assert.equal(readComposerDraft(key), 'Device B new text');
  } finally {
    env.cleanup();
  }
});

test('Send and clear race safety: does not wipe newer revision from other device', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    // Device A typed 'Prompt A' and synced revision 1
    await syncDraftToServer(scopeToken, key, 'Prompt A', { immediate: true });
    assert.equal(env.getServerRecord(scopeToken).revision, 1);

    // Device A starts send: captures context
    const sendContext = captureDraftSendContext(scopeToken, key);
    assert.equal(sendContext.revision, 1);
    clearComposerDraft(key);

    // While send was in flight, Device B typed 'Prompt B' advancing revision to 2
    env.setServerDraft(scopeToken, 'Prompt B from Device B', 1);

    // Device A send finishes: attempts to clear draft (with base_revision: 1)
    await clearDraftAfterSend(scopeToken, key, sendContext);

    // Device B's text is NOT deleted!
    const currentServerRecord = env.getServerRecord(scopeToken);
    assert.equal(currentServerRecord.revision, 2);
    assert.equal(currentServerRecord.text, 'Prompt B from Device B');
    // Device A local draft adopted the newer text rather than blank
    assert.equal(readComposerDraft(key), 'Prompt B from Device B');
  } finally {
    env.cleanup();
  }
});

test('failed send keeps local text durable while a newer remote draft remains a conflict', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    await syncDraftToServer(scopeToken, key, 'Prompt being sent', { immediate: true });
    const sendContext = captureDraftSendContext(scopeToken, key);
    env.setServerDraft(scopeToken, 'Newer remote draft', sendContext.revision);
    const pull = await pullDraftFromServer(scopeToken, key, 'Prompt being sent');
    assert.equal(pull.adopted, true);

    clearComposerDraft(key);
    restoreDraftOnSendFailed(scopeToken, key, sendContext, 'Prompt being sent');

    assert.equal(readComposerDraft(key), 'Prompt being sent');
    assert.equal(env.getServerRecord(scopeToken).text, 'Newer remote draft');
  } finally {
    env.cleanup();
  }
});

test('failed send does not invent a conflict when its background draft save already converged', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    await syncDraftToServer(scopeToken, key, 'Earlier draft', { immediate: true });
    const sendContext = captureDraftSendContext(scopeToken, key);

    // The send path saves draft durability in parallel with chat admission.
    // That write may finish before chat reports a transport failure.
    const saved = await syncDraftToServer(
      scopeToken,
      key,
      'Prompt being sent',
      { immediate: true },
    );
    assert.equal(saved.ok, true);
    assert.ok(saved.revision > sendContext.revision);

    clearComposerDraft(key);
    restoreDraftOnSendFailed(scopeToken, key, sendContext, 'Prompt being sent');

    const retrySync = await syncDraftToServer(
      scopeToken,
      key,
      'Prompt being sent',
      { immediate: true },
    );
    assert.equal(retrySync.ok, true);
    assert.equal(retrySync.conflict, undefined);
    assert.equal(readComposerDraft(key), 'Prompt being sent');
    assert.equal(env.getServerRecord(scopeToken).text, 'Prompt being sent');
  } finally {
    env.cleanup();
  }
});

test('draft mutations share one opaque editor ID per page session without exposing it', async () => {
  const env = setupTestEnvironment();
  try {
    const requests = [];
    const notifications = [];
    const serverFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      requests.push({
        url,
        mutation: body.scopes?.[0]?.mutation
          ? { ...body.scopes[0].mutation }
          : null,
      });
      return serverFetch(url, options);
    };

    const savedScope = getComposerDraftScope('conn-editor-id', 'saved');
    const savedKey = composerDraftKey('conn-editor-id', 'saved');
    const unsubscribe = subscribeScopeDraft(savedScope, (event) => notifications.push(event));
    await syncDraftToServer(savedScope, savedKey, 'Saved text', { immediate: true });
    await clearDraftAfterSend(
      savedScope,
      savedKey,
      captureDraftSendContext(savedScope, savedKey),
    );
    unsubscribe();

    const migrationScope = getComposerDraftScope('conn-editor-id', 'migration');
    const migrationKey = composerDraftKey('conn-editor-id', 'migration');
    writeComposerDraft(migrationKey, 'Legacy text');
    const migrated = await pullDraftFromServer(migrationScope, migrationKey, 'Legacy text');
    assert.equal(migrated.migrated, true);
    await new Promise((resolve) => setImmediate(resolve));

    const conflictScope = getComposerDraftScope('conn-editor-id', 'conflict');
    const conflictKey = composerDraftKey('conn-editor-id', 'conflict');
    env.setServerDraft(conflictScope, 'Saved elsewhere');
    const conflict = await pullDraftFromServer(conflictScope, conflictKey, 'Editor choice');
    assert.equal(conflict.conflict, true);
    await resolveDraftConflict(conflictScope, conflictKey, 'this', 'Editor choice');

    const firstSessionMutations = requests
      .map((request) => request.mutation)
      .filter(Boolean);
    assert.equal(firstSessionMutations.length, 4);
    for (const mutation of firstSessionMutations) {
      assert.doesNotThrow(() => validateDraftMutation(mutation));
      assert.match(mutation.editor_client_id, /^[a-zA-Z0-9_.-]{1,128}$/u);
      assert.ok(mutation.editor_client_id.length <= 128);
    }
    const firstEditorId = firstSessionMutations[0].editor_client_id;
    assert.deepEqual(
      new Set(firstSessionMutations.map((mutation) => mutation.editor_client_id)),
      new Set([firstEditorId]),
    );
    assert.equal(requests.every(({ url }) => url === '/api/chat/drafts/sync'), true);
    assert.equal(requests.some(({ url }) => url.includes(firstEditorId)), false);
    assert.equal(JSON.stringify(notifications).includes(firstEditorId), false);
    assert.equal(JSON.stringify(env.changeEvents).includes(firstEditorId), false);
    assert.equal(JSON.stringify([...env.storage.entries()]).includes(firstEditorId), false);

    resetDraftSyncStateForTesting();
    const nextScope = getComposerDraftScope('conn-editor-id', 'next-session');
    const nextKey = composerDraftKey('conn-editor-id', 'next-session');
    await syncDraftToServer(nextScope, nextKey, 'New page session', { immediate: true });
    const nextEditorId = requests.at(-1).mutation.editor_client_id;
    assert.match(nextEditorId, /^[a-zA-Z0-9_.-]{1,128}$/u);
    assert.notEqual(nextEditorId, firstEditorId);
  } finally {
    env.cleanup();
  }
});

test('new input survives a layout remount after the acknowledged send clear', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    const firstSave = await syncDraftToServer(scopeToken, key, 'First prompt', { immediate: true });
    assert.equal(firstSave.ok, true);

    const sendContext = captureDraftSendContext(scopeToken, key);
    await clearDraftAfterSend(scopeToken, key, sendContext);
    assert.deepEqual(env.getServerRecord(scopeToken), {
      scope_token: scopeToken,
      revision: 2,
      text: '',
      attachments: [],
      updated_at: env.getServerRecord(scopeToken).updated_at,
      device_id: env.getServerRecord(scopeToken).device_id,
      edit_order: env.getServerRecord(scopeToken).edit_order,
      edit_id: env.getServerRecord(scopeToken).edit_id,
      conflict: false,
      deleted: true,
    });

    // A layout switch flushes the latest editor text before its debounced save.
    // The replacement editor pulls the already acknowledged deletion marker.
    writeComposerDraft(key, 'Next prompt', undefined, {
      activityAt: Date.parse(env.getServerRecord(scopeToken).updated_at) + 1,
    });
    const restored = await pullDraftFromServer(scopeToken, key, 'Next prompt', {
      isSimpleMode: true,
    });
    assert.equal(restored.synchronizedLocal, true);
    assert.equal(restored.conflict, undefined);
    assert.equal(readComposerDraft(key), 'Next prompt');

    const nextSave = await syncDraftToServer(scopeToken, key, 'Next prompt', { immediate: true });

    assert.equal(nextSave.ok, true);
    assert.equal(nextSave.conflict, undefined);
    assert.equal(env.getServerRecord(scopeToken).text, 'Next prompt');
    assert.equal(env.getServerRecord(scopeToken).revision, 3);
  } finally {
    env.cleanup();
  }
});

test('a session switch never turns a Simple Mode draft into a conflict', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('simple-conn', 'simple-agent');
    const key = composerDraftKey('simple-conn', 'simple-agent');
    // Simple Mode never syncs the composer on its own: it offers the saved text
    // as a suggestion. A draft on the server and half-typed text in this editor
    // are therefore expected to differ, and that difference is not a conflict.
    env.setServerDraft(scopeToken, 'Saved prompt');
    writeComposerDraft(key, 'Half-typed prompt');
    recordComposerDraftLocalEdit(scopeToken, key, 'Half-typed prompt', []);
    const events = [];
    const unsubscribe = subscribeScopeDraft(scopeToken, (event) => events.push(event), {
      key,
      isSimpleMode: () => true,
    });
    try {
      // Switching sessions or refocusing the window refreshes every agent draft.
      await syncAgentsDrafts('simple-conn', [{ id: 'simple-agent' }]);
      assert.deepEqual(events.filter((event) => event.conflict), []);
      assert.equal(
        events.some((event) => event.simpleAvailable?.remoteText === 'Saved prompt'),
        true,
      );
      assert.equal(readComposerDraft(key), 'Half-typed prompt');
    } finally {
      unsubscribe();
    }
  } finally {
    env.cleanup();
  }
});

test('the acknowledged send clear never conflicts a Simple Mode draft', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('simple-send', 'simple-agent');
    const key = composerDraftKey('simple-send', 'simple-agent');
    await syncDraftToServer(scopeToken, key, 'Sent prompt', { immediate: true });
    const sendContext = captureDraftSendContext(scopeToken, key);
    await clearDraftAfterSend(scopeToken, key, sendContext);
    // Typing again after the send is a new draft, not a conflict with the clear.
    writeComposerDraft(key, 'Typed after send', undefined, {
      activityAt: Date.parse(env.getServerRecord(scopeToken).updated_at) + 1,
    });
    const events = [];
    const unsubscribe = subscribeScopeDraft(scopeToken, (event) => events.push(event), {
      key,
      isSimpleMode: () => true,
    });
    try {
      await syncAgentsDrafts('simple-send', [{ id: 'simple-agent' }]);
      assert.deepEqual(events.filter((event) => event.conflict), []);
      assert.equal(readComposerDraft(key), 'Typed after send');
    } finally {
      unsubscribe();
    }
  } finally {
    env.cleanup();
  }
});

// A clear that this editor answers by keeping its text must first adopt that
// clear as the baseline. Saving against the pre-clear revision would be
// rejected as a conflict with a draft the user already superseded.
function seedClearedServerDraft(env, scopeToken, key, localText) {
  env.setServerDraft(scopeToken, '', 1);
  assert.equal(env.getServerRecord(scopeToken).deleted, true);
  writeComposerDraft(key, localText);
  recordComposerDraftLocalEdit(scopeToken, key, localText, []);
}

test('a Simple Mode pull rebases a kept draft onto the clear it answers', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('simple-clear-pull', 'simple-agent');
    const key = composerDraftKey('simple-clear-pull', 'simple-agent');
    await syncDraftToServer(scopeToken, key, 'Revision one', { immediate: true });
    seedClearedServerDraft(env, scopeToken, key, 'Typed after the clear');
    const events = [];
    const unsubscribe = subscribeScopeDraft(scopeToken, (event) => events.push(event), {
      key,
      isSimpleMode: () => true,
    });
    try {
      const pulled = await pullDraftFromServer(scopeToken, key, 'Typed after the clear', {
        attachmentIds: [],
        isSimpleMode: true,
      });
      assert.equal(pulled.conflict, undefined);
      assert.deepEqual(events.filter((event) => event.conflict), []);
      const record = env.getServerRecord(scopeToken);
      assert.equal(record.text, 'Typed after the clear');
      assert.notEqual(record.deleted, true);
      assert.equal(record.revision, 3, 'the kept draft is saved against the clear it answers');
      assert.equal(readComposerDraft(key), 'Typed after the clear');
    } finally {
      unsubscribe();
    }
  } finally {
    env.cleanup();
  }
});

test('a Simple Mode batch refresh rebases a kept draft onto the clear it answers', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('simple-clear-batch', 'simple-agent');
    const key = composerDraftKey('simple-clear-batch', 'simple-agent');
    await syncDraftToServer(scopeToken, key, 'Revision one', { immediate: true });
    seedClearedServerDraft(env, scopeToken, key, 'Typed after the clear');
    const events = [];
    const unsubscribe = subscribeScopeDraft(scopeToken, (event) => events.push(event), {
      key,
      isSimpleMode: () => true,
    });
    try {
      await syncAgentsDrafts('simple-clear-batch', [{ id: 'simple-agent' }]);
      assert.deepEqual(events.filter((event) => event.conflict), []);
      const record = env.getServerRecord(scopeToken);
      assert.equal(record.text, 'Typed after the clear');
      assert.notEqual(record.deleted, true);
      assert.equal(record.revision, 3, 'the batch refresh uses the clear as its base');
      assert.equal(readComposerDraft(key), 'Typed after the clear');
    } finally {
      unsubscribe();
    }
  } finally {
    env.cleanup();
  }
});

test('a Simple Mode clear that another editor refills still conflicts', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('simple-clear-race', 'simple-agent');
    const key = composerDraftKey('simple-clear-race', 'simple-agent');
    await syncDraftToServer(scopeToken, key, 'Revision one', { immediate: true });
    seedClearedServerDraft(env, scopeToken, key, 'Mine after the clear');
    const serviceFetch = globalThis.fetch;
    let raced = false;
    globalThis.fetch = async (url, options) => {
      const mutation = JSON.parse(options.body)?.scopes?.[0]?.mutation;
      if (mutation?.revive_deleted === true && !raced) {
        raced = true;
        // Another editor revives the draft while this save is in flight.
        // A different device revives the draft while this save is in flight.
        env.store.sync({
          schema_version: 1,
          scopes: [{
            scope_token: scopeToken,
            known_revision: 2,
            mutation: {
              base_revision: 2,
              client_mutation_id: 'rival-device-write',
              text: 'Foreign revival',
              revive_deleted: true,
              device_id: 'rival-device',
              edit_order: 1,
              edit_id: 'rival-1',
            },
          }],
        });
      }
      return serviceFetch(url, options);
    };
    const events = [];
    const unsubscribe = subscribeScopeDraft(scopeToken, (event) => events.push(event), {
      key,
      isSimpleMode: () => true,
    });
    try {
      const pulled = await pullDraftFromServer(scopeToken, key, 'Mine after the clear', {
        attachmentIds: [],
        isSimpleMode: true,
      });
      assert.equal(raced, true, 'the kept draft was re-saved');
      assert.equal(pulled.conflict, true, 'a concurrent revival must still conflict');
      assert.equal(readComposerDraft(key), 'Mine after the clear');
      assert.equal(env.getServerRecord(scopeToken).text, 'Foreign revival');
    } finally {
      unsubscribe();
      globalThis.fetch = serviceFetch;
    }
  } finally {
    env.cleanup();
  }
});

test('a stale client cannot silently resurrect a draft deleted on another device', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');
    await syncDraftToServer(scopeToken, key, 'First prompt', { immediate: true });
    env.store.sync({
      schema_version: 1,
      scopes: [{
        scope_token: scopeToken,
        known_revision: 1,
        mutation: { base_revision: 1, client_mutation_id: 'remote-clear', text: '' },
      }],
    });

    const serverFetch = globalThis.fetch;
    let mutationAttempts = 0;
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      const mutation = body.scopes?.[0]?.mutation;
      if (mutation?.text === 'Next prompt') {
        mutationAttempts += 1;
      }
      return serverFetch(url, options);
    };

    const result = await syncDraftToServer(scopeToken, key, 'Next prompt', { immediate: true });

    assert.equal(result.ok, false);
    assert.equal(result.conflict, true);
    assert.equal(result.remoteDeleted, true);
    assert.equal(mutationAttempts, 1);
    assert.equal(env.getServerRecord(scopeToken).deleted, true);
    assert.equal(env.getServerRecord(scopeToken).text, '');
  } finally {
    env.cleanup();
  }
});

test('a synchronized remote deletion clears unchanged local text after reload', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');
    await syncDraftToServer(scopeToken, key, 'First prompt', { immediate: true });
    env.store.sync({
      schema_version: 1,
      scopes: [{
        scope_token: scopeToken,
        known_revision: 1,
        mutation: { base_revision: 1, client_mutation_id: 'remote-clear', text: '' },
      }],
    });

    writeComposerDraft(key, 'First prompt', undefined, {
      activityAt: Date.parse(env.getServerRecord(scopeToken).updated_at) - 1,
    });
    resetDraftSyncStateForTesting();

    const result = await pullDraftFromServer(scopeToken, key, 'First prompt');

    assert.equal(result.remoteDeleted, true);
    assert.equal(result.adopted, true);
    assert.equal(readComposerDraft(key), '');
    assert.equal(env.getServerRecord(scopeToken).deleted, true);
  } finally {
    env.cleanup();
  }
});

test('reconnect synchronizes a local clear instead of restoring the old remote draft', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');
    await syncDraftToServer(scopeToken, key, 'Draft cleared just before disconnect', { immediate: true });
    writeComposerDraft(key, '');

    const result = await pullDraftFromServer(scopeToken, key, '');

    assert.equal(result.synchronizedLocal, true);
    assert.equal(result.remoteDeleted, true);
    assert.equal(readComposerDraft(key), '');
    assert.equal(env.getServerRecord(scopeToken).deleted, true);
  } finally {
    env.cleanup();
  }
});

test('draft agent set identity ignores metadata churn, ordering and duplicate rows', () => {
  const first = draftAgentSetKey([
    { id: 'agent-b', online: true, displayName: 'Before' },
    { id: 'agent-a', online: false },
  ]);
  const refreshed = draftAgentSetKey([
    { id: 'agent-a', online: true },
    { id: 'agent-b', online: false, displayName: 'After' },
    { id: 'agent-a', online: true },
  ]);
  assert.equal(first, '["agent-a","agent-b"]');
  assert.equal(refreshed, first);
  assert.notEqual(draftAgentSetKey([{ id: 'agent-c' }]), first);
});

test('an offline edit newer than the deletion marker becomes an explicit conflict', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');
    await syncDraftToServer(scopeToken, key, 'First prompt', { immediate: true });
    env.store.sync({
      schema_version: 1,
      scopes: [{
        scope_token: scopeToken,
        known_revision: 1,
        mutation: { base_revision: 1, client_mutation_id: 'remote-clear', text: '' },
      }],
    });
    const deletedAt = Date.parse(env.getServerRecord(scopeToken).updated_at);
    writeComposerDraft(key, 'Offline edit after delete', undefined, { activityAt: deletedAt + 1 });
    resetDraftSyncStateForTesting();

    const result = await pullDraftFromServer(scopeToken, key, 'Offline edit after delete');

    assert.equal(result.conflict, true);
    assert.equal(result.remoteDeleted, true);
    assert.equal(readComposerDraft(key), 'Offline edit after delete');
    const unresolvedSave = await syncDraftToServer(
      scopeToken, key, 'Offline edit changed again', { immediate: true },
    );
    assert.equal(unresolvedSave.conflict, true);
    assert.equal(unresolvedSave.remoteDeleted, true);
    assert.equal(env.getServerRecord(scopeToken).deleted, true);
    await resolveDraftConflict(scopeToken, key, 'other', 'Offline edit after delete');
    assert.equal(readComposerDraft(key), '');
  } finally {
    env.cleanup();
  }
});

test('Phase 4 migration: legacy local draft is uploaded only when server is empty', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent1');
    const key = composerDraftKey('conn1', 'agent1');

    writeComposerDraft(key, 'Legacy local text');

    const result = await pullDraftFromServer(scopeToken, key, 'Legacy local text');
    assert.equal(result.migrated, true);

    // Server now has the migrated text
    const record = env.getServerRecord(scopeToken);
    assert.ok(record);
    assert.equal(record.text, 'Legacy local text');
    assert.equal(record.revision, 1);
  } finally {
    env.cleanup();
  }
});

test('syncAgentsDrafts batch queries multiple agents and updates local cache', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeA = getComposerDraftScope('conn1', 'agent-a');
    const keyA = composerDraftKey('conn1', 'agent-a');
    const scopeB = getComposerDraftScope('conn1', 'agent-b');
    const keyB = composerDraftKey('conn1', 'agent-b');

    env.setServerDraft(scopeA, 'Draft for agent A');

    await syncAgentsDrafts('conn1', [{ id: 'agent-a' }, { id: 'agent-b' }]);

    assert.equal(readComposerDraft(keyA), 'Draft for agent A');
    assert.equal(readComposerDraft(keyB), '');
  } finally {
    env.cleanup();
  }
});

test('global draft SSE is shared and closes after the last subscriber leaves', () => {
  resetDraftSyncStateForTesting();
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;
  let eventListener = null;
  const events = [];
  const subscribe = (_type, listener) => {
    subscribeCalls += 1;
    eventListener = listener;
    return () => { unsubscribeCalls += 1; };
  };
  const stopFirst = initGlobalDraftSync(event => events.push(['first', event.id]), { subscribe });
  const stopSecond = initGlobalDraftSync(event => events.push(['second', event.id]), { subscribe });
  assert.equal(subscribeCalls, 1);
  eventListener({ id: 'draft-1' });
  assert.deepEqual(events, [['first', 'draft-1'], ['second', 'draft-1']]);

  stopFirst();
  stopFirst();
  assert.equal(unsubscribeCalls, 0);
  eventListener({ id: 'draft-2' });
  assert.deepEqual(events.at(-1), ['second', 'draft-2']);
  stopSecond();
  assert.equal(unsubscribeCalls, 1);

  const stopThird = initGlobalDraftSync(null, { subscribe });
  assert.equal(subscribeCalls, 2, 'a later subscriber opens one new shared SSE connection');
  stopThird();
  assert.equal(unsubscribeCalls, 2);
  resetDraftSyncStateForTesting();
});

test('native draft MessageEvent data pulls only its matching registered scope', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn-sse', 'agent-sse');
    const key = composerDraftKey('conn-sse', 'agent-sse');
    env.setServerDraft(scopeToken, 'REMOTE-SSE');
    let eventListener;
    const observed = [];
    const unsubscribeScope = subscribeScopeDraft(scopeToken, () => {}, {
      key,
      getCurrentText: () => '',
      getCurrentAttachmentIds: () => [],
    });
    const stop = initGlobalDraftSync(
      (event) => observed.push(event),
      { subscribe: (_type, listener) => { eventListener = listener; return () => {}; } },
    );
    const event = new MessageEvent(CHAT_DRAFT_EVENT_NAME, {
      data: JSON.stringify({
        type: CHAT_DRAFT_EVENT_NAME,
        revision: 1,
        scope_fingerprints: [draftScopeFingerprint(scopeToken)],
      }),
    });
    eventListener(event);
    for (let attempt = 0; attempt < 20 && readComposerDraft(key) !== 'REMOTE-SSE'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(readComposerDraft(key), 'REMOTE-SSE');
    assert.equal(observed[0], event, 'global listeners retain the raw MessageEvent contract');
    stop();
    unsubscribeScope();
  } finally {
    env.cleanup();
  }
});

test('batch reconnect refresh preserves a local clear when the remote draft also changed', async () => {
  const env = setupTestEnvironment();
  try {
    const scopeToken = getComposerDraftScope('conn1', 'agent-a');
    const key = composerDraftKey('conn1', 'agent-a');
    await syncDraftToServer(scopeToken, key, 'Original draft', { immediate: true });
    writeComposerDraft(key, '');
    env.setServerDraft(scopeToken, 'Remote replacement', 1);
    let latest;
    const unsubscribe = subscribeScopeDraft(scopeToken, (next) => { latest = next; });
    try {
      await syncAgentsDrafts('conn1', [{ id: 'agent-a' }]);
    } finally {
      unsubscribe();
    }

    assert.equal(readComposerDraft(key), '', 'remote refresh overwrote the local clear');
    assert.equal(latest?.syncStatus, 'conflict');
    assert.equal(latest?.conflict?.remoteText, 'Remote replacement');
  } finally {
    env.cleanup();
  }
});

test('concurrent equivalent batch draft refreshes share one request', async () => {
  const env = setupTestEnvironment();
  try {
    const serviceFetch = globalThis.fetch;
    let calls = 0;
    let release;
    const blocked = new Promise((resolve) => { release = resolve; });
    globalThis.fetch = async (...args) => {
      calls += 1;
      await blocked;
      return serviceFetch(...args);
    };

    const first = syncAgentsDrafts('conn1', [{ id: 'agent-b' }, { id: 'agent-a' }]);
    const second = syncAgentsDrafts('conn1', [
      { id: 'agent-a', online: true },
      { id: 'agent-b', online: false },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
    release();
    await Promise.all([first, second]);
    assert.equal(calls, 1);
  } finally {
    env.cleanup();
  }
});

test('batch sync does not reuse a draft after a connection endpoint is repointed', async () => {
  const env = setupTestEnvironment();
  try {
    const firstEndpoint = 'http://hashi-one.example';
    const secondEndpoint = 'http://hashi-two.example';
    const firstScope = getComposerDraftScope('conn1', 'agent-a', firstEndpoint);
    const firstKey = composerDraftKey('conn1', 'agent-a', firstEndpoint);
    const secondKey = composerDraftKey('conn1', 'agent-a', secondEndpoint);
    env.setServerDraft(firstScope, 'Only for HASHI one');

    await syncAgentsDrafts('conn1', [{ id: 'agent-a' }], firstEndpoint);
    assert.equal(readComposerDraft(firstKey), 'Only for HASHI one');
    await syncAgentsDrafts('conn1', [{ id: 'agent-a' }], secondEndpoint);

    assert.equal(readComposerDraft(firstKey), 'Only for HASHI one');
    assert.equal(readComposerDraft(secondKey), '');
  } finally {
    env.cleanup();
  }
});


test('departing document aborts draft transport, fences queued saves and resumes on pageshow', async () => {
  const env = setupTestEnvironment();
  // A browser fixture needs an already coordinated persisted device identity.
  env.storage.set('workbench.draft-device.v1', 'device-lifecycle-test');
  const previousWindow = globalThis.window;
  globalThis.window = new EventTarget();
  const started = deferred();
  const originalFetch = globalThis.fetch;
  let signal;
  let calls = 0;
  try {
    const scope = getComposerDraftScope('lifecycle', 'agent');
    const key = composerDraftKey('lifecycle', 'agent');
    writeComposerDraft(key, 'Durable unsaved edit');
    globalThis.fetch = async (_url, options) => {
      calls += 1;
      signal = options.signal;
      started.resolve();
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    };
    const save = syncDraftToServer(scope, key, 'Durable unsaved edit', { immediate: true });
    await started.promise;
    window.dispatchEvent(new Event('pagehide'));
    assert.equal(signal.aborted, true);
    assert.equal((await save).offline, true);
    assert.equal((await syncDraftToServer(scope, key, 'Durable unsaved edit', { immediate: true })).offline, true);
    assert.equal(calls, 1, 'No fetch may start from a departing document');
    assert.equal(readComposerDraft(key), 'Durable unsaved edit');
    globalThis.fetch = originalFetch;
    window.dispatchEvent(new Event('pageshow'));
    assert.equal((await syncDraftToServer(scope, key, 'Durable unsaved edit', { immediate: true })).ok, true);
    assert.equal(env.getServerRecord(scope).text, 'Durable unsaved edit');
  } finally {
    globalThis.window = previousWindow;
    env.cleanup();
  }
});
