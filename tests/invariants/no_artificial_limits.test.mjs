import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';

import { normalizeQuotedReply, copyableQuotedReplyText } from '../../shared/quoted_reply.js';
import {
  CHAT_UNREAD_SCHEMA_VERSION,
  MAX_CHAT_UNREAD_ITEMS,
  createUnreadScopeToken,
  emptyUnreadLedger,
  mergeUnreadLedgers,
  unreadSummary,
} from '../../shared/chat_unread_contract.js';
import { createUnreadRemoteStorage } from '../../src/features/chat-mode/unreadRemoteStorage.js';
import { createPinnedMessageRemoteStorage, pinnedMessageScope } from '../../src/features/chat-mode/pinnedMessageSync.js';
import { usePinnedMessages } from '../../src/features/chat-mode/usePinnedMessages.js';
import { useConversationUnread } from '../../src/features/chat-mode/useConversationUnread.js';
import { conversationUnreadScope } from '../../src/features/chat-mode/unreadPolicy.js';
import { readPinnedChatMessages, writePinnedChatMessage } from '../../src/features/chat-mode/pinnedMessagePolicy.js';
import { ChatUnreadStore } from '../../server/chat_unread_store.js';
import { ChatPinStore } from '../../server/chat_pin_store.js';
import { FileLibraryStore } from '../../server/fileshare_library_store.js';
import { validateChatPathAttachments, composeChatPathTurn } from '../../server/chat_path_attachments.js';
import { composerDraftKey, readComposerDraft, writeComposerDraft } from '../../src/features/chat-panel/composerDraftPolicy.js';
import { syncAgentsDrafts } from '../../src/features/chat-panel/composerDraftSync.js';
import { remoteDiagnosticsView } from '../../src/features/workbench-shell/hashiConnectionPresentation.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';

const require = createRequire(import.meta.url);
const { createChatAttachmentRegistry } = require('../../electron/chat_attachments.cjs');

function createMemoryStorage() {
  const map = new Map();
  return {
    _map: map,
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
  };
}

test('F62: long quoted replies (>4,500 chars) round-trip without silent truncation', () => {
  const longText = 'A'.repeat(4500);
  const longQuote = normalizeQuotedReply({ text: longText, author: 'assistant' });
  assert.equal(longQuote.text.length, 4500);
  assert.equal(longQuote.truncated, undefined);
  assert.ok(
    copyableQuotedReplyText(`[[HASHI_QUOTE_V1]]\n${JSON.stringify(longQuote)}\n[[/HASHI_QUOTE_V1]]\nreply`).includes(longText),
  );
});

test('A1: large file path-reference chain supports 80 MiB and 280 MiB files with no artificial byte ceiling', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-inv-att-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const makeSparse = (name, bytes) => {
    const filePath = path.join(dir, name);
    const fd = fs.openSync(filePath, 'w');
    fs.ftruncateSync(fd, bytes);
    fs.closeSync(fd);
    return filePath;
  };
  const file80 = makeSparse('video-80m.bin', 80 * 1024 * 1024);
  const file280 = makeSparse('dataset-280m.bin', 280 * 1024 * 1024);

  const registry = createChatAttachmentRegistry();
  assert.equal(registry.limits.max_attachment_bytes, undefined);
  assert.equal(registry.limits.max_total_bytes, undefined);

  const registered = registry.register([file80, file280], 1);
  const resolved = registry.resolve(registered.map((item) => item.attachment_id), 1);
  assert.equal(resolved[0].size, 80 * 1024 * 1024);
  assert.equal(resolved[1].size, 280 * 1024 * 1024);

  const validated = validateChatPathAttachments(resolved);
  assert.equal(validated.length, 2);
  assert.equal(validated[1].copied_or_uploaded_by_workbench, false);

  const outbound = composeChatPathTurn('Inspect these large files', validated);
  assert.ok(outbound.includes('dataset-280m.bin'));
});

test('F61: readPinnedChatMessages isolates a single corrupt entry instead of wiping healthy pins', () => {
  const storage = createMemoryStorage();
  const validPin = {
    messageKey: 'k1',
    messageRef: 'ref1',
    sourceAgentId: 'zelda',
    sourceAgentName: 'Zelda',
    sourceSessionId: 's1',
    role: 'assistant',
    timestamp: '2026-11-24T00:00:00Z',
    pinnedAt: '2026-11-24T00:00:01Z',
    content: 'Keep this pin',
  };
  writePinnedChatMessage('zelda', validPin, storage);
  const actualKey = [...storage._map.keys()][0];
  const raw = JSON.parse(storage.getItem(actualKey));
  raw.pins.corrupt_agent = { bad: true };
  storage.setItem(actualKey, JSON.stringify(raw));

  const loaded = readPinnedChatMessages(storage);
  assert.equal(loaded.zelda?.content, 'Keep this pin');
  assert.equal(loaded.corrupt_agent, undefined);
});

test('A3: unread ledger preserves read markers at MAX_CHAT_UNREAD_ITEMS and reports marker_capacity truthfully', () => {
  const entries = {};
  for (let i = 0; i < MAX_CHAT_UNREAD_ITEMS; i += 1) {
    entries[`read-${i}`] = {
      channel: 'answer',
      receivedRevision: 1,
      readRevision: 1,
      baselineRevision: 0,
      fingerprint: '0123456789abcdef',
      fingerprints: { '0123456789abcdef': { read: true, baseline: false } },
    };
  }
  const fullReadLedger = { version: 1, initialized: true, baselineId: 'b1', entries, gaps: {} };
  const incoming = {
    version: 1,
    initialized: true,
    baselineId: 'b1',
    entries: {
      'new-item': {
        channel: 'answer',
        receivedRevision: 2,
        readRevision: 0,
        baselineRevision: 0,
        fingerprint: 'fedcba9876543210',
        fingerprints: { 'fedcba9876543210': { read: false, baseline: false } },
      },
    },
    gaps: {},
  };
  const merged = mergeUnreadLedgers(fullReadLedger, incoming);
  assert.equal(Object.keys(merged.entries).length, MAX_CHAT_UNREAD_ITEMS);
  assert.ok(merged.entries['read-0'], 'existing read marker must never be evicted');
  assert.equal(merged.gaps.marker_capacity, true);
  assert.equal(unreadSummary(merged).incomplete, true);
});

test('A4: ChatUnreadStore isolates a corrupt scope file on disk without losing healthy neighbor scopes', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-inv-unread-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatUnreadStore({ stateDir: root, now: () => '2026-11-26T00:00:00.000Z' });
  const scopeA = createUnreadScopeToken({ sessionId: 'healthy-a' });
  const scopeB = createUnreadScopeToken({ sessionId: 'corrupt-b' });
  const scopeC = createUnreadScopeToken({ sessionId: 'healthy-c' });

  store.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scopeA, known_revision: 0, ledger: emptyUnreadLedger() },
      { scope_token: scopeC, known_revision: 0, ledger: emptyUnreadLedger() },
    ],
  });
  const corruptFile = path.join(store.scopeDir, `${createHash('sha256').update(scopeB).digest('hex')}.json`);
  fs.writeFileSync(corruptFile, '{corrupt-json');

  const restarted = new ChatUnreadStore({ stateDir: root, now: () => '2026-11-26T00:00:01.000Z' });
  const mixedRes = restarted.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scopeA, known_revision: 0, ledger: { ...emptyUnreadLedger(), initialized: true, baselineId: 'bA' } },
      { scope_token: scopeB, known_revision: 0 },
      { scope_token: scopeC, known_revision: 0 },
    ],
  });
  const byScope = Object.fromEntries(mixedRes.scopes.map((s) => [s.scope_token, s]));
  assert.equal(byScope[scopeA].ledger.baselineId, 'bA');
  assert.equal(byScope[scopeB].error_code, 'chat_unread_state_corrupt');
  assert.equal(byScope[scopeC].ledger.version, 1);
  assert.equal(fs.readFileSync(corruptFile, 'utf8'), '{corrupt-json');
});

test('A5: batched sync for unread, pins, and drafts preserves committed batch 1 when batch 2 fails', async (t) => {
  // 1. Unread remote batching
  let unreadCalls = 0;
  const unreadStorage = createUnreadRemoteStorage({
    fetch: async (_url, init) => {
      unreadCalls += 1;
      const body = JSON.parse(init.body);
      if (unreadCalls === 2) return { ok: false, status: 503, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          schema_version: CHAT_UNREAD_SCHEMA_VERSION,
          committed: true,
          revision: 1,
          scopes: body.scopes.map((s) => ({ scope_token: s.scope_token, revision: 1, ledger: s.ledger || emptyUnreadLedger() })),
        }),
      };
    },
  });
  const unreadCandidates = {};
  for (let i = 0; i < 140; i += 1) unreadCandidates[createUnreadScopeToken({ sessionId: `s-${i}` })] = emptyUnreadLedger();
  await assert.rejects(
    () => unreadStorage.sync(unreadCandidates, { pullOnly: true }),
    (err) => err?.partialResult && Object.keys(err.partialResult.ledgers).length === 128 && err.partialResult.failedScopes.length === 12,
  );

  // 2. Pinned messages remote batching
  let pinCalls = 0;
  const pinRemote = createPinnedMessageRemoteStorage({
    fetch: async (_url, init) => {
      pinCalls += 1;
      const body = JSON.parse(init.body);
      if (pinCalls === 2) return { ok: false, status: 503, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          schema_version: 1,
          ok: true,
          revision: 1,
          scopes: body.scopes.map((s) => ({ scope_token: s.scope_token, revision: 1, updated_at: null, deleted: false, conflict: false, pin: null })),
        }),
      };
    },
  });
  const pinTokens = Array.from({ length: 135 }, (_, i) => pinnedMessageScope('conn-1', `agent-${i}`, 'http://127.0.0.1:1'));
  await assert.rejects(
    () => pinRemote.pull(pinTokens),
    (err) => err?.partialResult && Object.keys(err.partialResult.records).length === 128 && err.partialResult.failedScopes.length === 7,
  );

  // 3. Drafts batching
  const prevLocalStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  globalThis.localStorage = createMemoryStorage();
  let draftCalls = 0;
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).includes('/api/chat/drafts/sync')) return { ok: false, status: 404, json: async () => ({}) };
    draftCalls += 1;
    const body = JSON.parse(init.body);
    if (draftCalls === 2) return { ok: false, status: 503, json: async () => ({ ok: false }) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        scopes: body.scopes.map((s, idx) => ({ scope_token: s.scope_token, revision: 5, deleted: false, text: `draft-${idx}`, attachments: [], updated_at: '2026-11-26T00:00:00.000Z' })),
      }),
    };
  };
  t.after(() => {
    globalThis.localStorage = prevLocalStorage;
    globalThis.fetch = prevFetch;
  });
  const agents = Array.from({ length: 135 }, (_, i) => ({ id: `batch-agent-${String(i).padStart(3, '0')}` }));
  await syncAgentsDrafts('conn-a5', agents, 'http://127.0.0.1:18099');
  assert.equal(readComposerDraft(composerDraftKey('conn-a5', 'batch-agent-000', 'http://127.0.0.1:18099')), 'draft-0');
  assert.equal(readComposerDraft(composerDraftKey('conn-a5', 'batch-agent-134', 'http://127.0.0.1:18099')), '');
});

test('P1: real ChatPinStore isolates instances offline/online and useConversationUnread isolates & recovers corrupt scope B across 19 scopes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-inv-p1-'));
  const pinStore = new ChatPinStore({ stateDir: path.join(dir, 'pins'), now: () => '2026-11-26T00:00:00.000Z' });
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    sessionStorage: globalThis.sessionStorage,
    fetch: globalThis.fetch,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener,
    dispatchEvent: globalThis.dispatchEvent,
  };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.sessionStorage = createMemoryStorage();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.addEventListener = dom.window.addEventListener.bind(dom.window);
  globalThis.removeEventListener = dom.window.removeEventListener.bind(dom.window);
  globalThis.dispatchEvent = dom.window.dispatchEvent.bind(dom.window);

  // Seed 19 unread scopes and corrupt agent-01 on disk
  const connCtx = { ready: true, connectionId: 'conn-p1', connectionScope: 'http://127.0.0.1:19100' };
  const agentList = Array.from({ length: 19 }, (_, i) => ({ id: `agent-${String(i).padStart(2, '0')}` }));
  const scopeFor = (id) => conversationUnreadScope(connCtx, id, { sessionId: `ses-${id}` });
  const unreadDir = path.join(dir, 'unread');
  const seedUnread = new ChatUnreadStore({ stateDir: unreadDir, now: () => '2026-11-26T00:00:00.000Z' });
  seedUnread.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: agentList.map((a) => ({
      scope_token: scopeFor(a.id),
      known_revision: 0,
      ledger: { ...emptyUnreadLedger(), initialized: true, baselineId: 'b-init' },
    })),
  });
  const corruptFile = path.join(seedUnread.scopeDir, `${createHash('sha256').update(scopeFor('agent-01')).digest('hex')}.json`);
  fs.writeFileSync(corruptFile, '{corrupt-scope-b');
  let unreadStore = new ChatUnreadStore({ stateDir: unreadDir, now: () => '2026-11-26T00:00:01.000Z' });

  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    if (String(url).includes('/api/chat/pins/sync')) {
      const result = pinStore.sync(body);
      return { ok: result.ok, status: result.ok ? 200 : 409, json: async () => result };
    }
    if (String(url).includes('/api/chat/unread-state/sync')) {
      return { ok: true, status: 200, json: async () => unreadStore.sync(body) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  let root = createRoot(dom.window.document.getElementById('root'));
  t.after(() => {
    try { root?.unmount(); } catch {}
    try { dom.window.close(); } catch {}
    Object.assign(globalThis, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const flush = (ms = 80) => new Promise((r) => setTimeout(r, ms));
  let pinApi = null;
  let unreadApi = null;
  const initialMap = Object.fromEntries(agentList.map((a) => [a.id, { sessionId: `ses-${a.id}`, messages: [] }]));

  function Harness({ connectionId, connectionScope }) {
    pinApi = usePinnedMessages({ agents: [{ id: 'shared-agent', name: 'Shared' }], connectionId, connectionScope, readOnly: true });
    unreadApi = useConversationUnread(connCtx, agentList, initialMap, 'normal');
    return null;
  }

  await act(async () => {
    root.render(React.createElement(Harness, { connectionId: 'inst-a', connectionScope: 'http://127.0.0.1:19001' }));
    await flush(120);
  });
  await act(async () => {
    pinApi.pinMessageToTop({ id: 'shared-agent', name: 'Shared' }, { role: 'assistant', text: 'Pin A', timestamp: 1000 }, 'm1');
    await flush(60);
  });
  assert.equal(pinApi.pinnedByAgent['shared-agent']?.content, 'Pin A');
  assert.equal(unreadApi.unreadByAgent['agent-00']?.syncError, false);
  assert.equal(unreadApi.unreadByAgent['agent-01']?.syncError, true);
  assert.equal(unreadApi.unreadByAgent['agent-18']?.syncError, false);

  // Switch pin instance -> inst-b must NOT leak inst-a's pin
  await act(async () => {
    root.render(React.createElement(Harness, { connectionId: 'inst-b', connectionScope: 'http://127.0.0.1:19002' }));
    await flush(60);
  });
  assert.equal(pinApi.pinnedByAgent['shared-agent'], undefined);

  // Repair corrupt unread scope on disk and recover via focus event
  fs.rmSync(corruptFile, { force: true });
  unreadStore = new ChatUnreadStore({ stateDir: unreadDir, now: () => '2026-11-26T00:00:02.000Z' });
  await act(async () => {
    globalThis.dispatchEvent(new dom.window.Event('focus'));
    await flush(120);
  });
  assert.equal(unreadApi.unreadByAgent['agent-01']?.syncError, false);
});

test('offline local FileLibraryStore independence and Core-offline vs Remote-online distinction', (t) => {
  // 1. Local FileLibraryStore operates with zero HASHI connection
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-inv-fs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const library = new FileLibraryStore({ dataDir: dir });
  assert.ok(Array.isArray(library.list({})));

  // 2. Diagnostics distinguishes Remote online + authenticated while HASHI Core is offline (amber)
  //    from both Remote and Core offline (red), and both online/ready (green)
  const coreOfflineRemoteOnline = remoteDiagnosticsView({
    id: 'conn-core-down',
    discovery_status: {
      instance_online: true,
      remote_authenticated: true,
      gateway_status: 'offline',
      workbench_online: false,
    },
  }, null, WORKBENCH_UI_TEXT.en);
  const bothOffline = remoteDiagnosticsView({
    id: 'conn-both-down',
    discovery_status: {
      instance_online: false,
      remote_authenticated: false,
      gateway_status: 'offline',
      workbench_online: false,
    },
  }, null, WORKBENCH_UI_TEXT.en);
  const bothReady = remoteDiagnosticsView({
    id: 'conn-ready',
    discovery_status: {
      instance_online: true,
      remote_authenticated: true,
      gateway_status: 'ready',
      workbench_online: true,
    },
  }, null, WORKBENCH_UI_TEXT.en);
  assert.equal(coreOfflineRemoteOnline.severity, 'amber');
  assert.equal(bothOffline.severity, 'red');
  assert.equal(bothReady.severity, 'green');
});
