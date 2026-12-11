import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatUnreadStore } from '../../../server/chat_unread_store.js';
import { unreadSummary } from '../../../shared/chat_unread_contract.js';
import {
  UNREAD_SYNC_WARNING_FAILURES,
  unreadSyncHealth,
  useConversationUnread,
} from './useConversationUnread.js';
import {
  acknowledgeUnreadSnapshot,
  captureUnreadSnapshot,
  conversationUnreadScope,
  unreadItem,
} from './unreadPolicy.js';

const agents = [{ id: 'agent-a' }];
const context = { ready: true, origin: 'https://workbench.example', connectionId: 'connection-a' };
const message = (id, revision = 1, channel = 'answer') => ({
  messageRef: id, content: `${id} version ${revision}`, role: 'assistant', revision, channel, sessionId: 'session-a',
});
const state = (messages, baselineMessages = [], extra = {}) => ({ 'agent-a': {
  messages, unreadBaselineMessages: baselineMessages, sessionId: 'session-a', contextGeneration: 0,
  historyStatus: 'ready', hasTranscriptSnapshot: true, unreadReplayComplete: true, ...extra,
} });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

function environment(_unusedBrowserStore = null, fetchImpl = null, agentList = agents) {
  const dom = new JSDOM('<div id="root"></div>', { url: context.origin });
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-unread-page-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const serviceFetch = async (_url, options = {}) => new Response(
    JSON.stringify(service.handleSync(JSON.parse(options.body))),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
  const changes = {
    window: dom.window,
    document: dom.window.document,
    fetch: fetchImpl || serviceFetch,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root; let current;
  function Probe({ selectedContext, stateMap, conversationRows, mode }) {
    current = useConversationUnread(selectedContext, agentList, stateMap, mode || 'normal', conversationRows);
    return React.createElement('output', { 'data-badge': current.unreadByAgent['agent-a'].badge },
      String(current.unreadByAgent['agent-a'].count));
  }
  return {
    get value() { return current; },
    window: dom.window,
    service,
    async render(stateMap, selectedContext = context, conversationRows = [], mode = 'normal') {
      if (!root) root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => root.render(React.createElement(React.StrictMode, null,
        React.createElement(Probe, { selectedContext, stateMap,conversationRows, mode }))));
      await settle();
    },
    async unmount() {
      if (root) await act(async () => { root.unmount(); await new Promise((resolve) => setTimeout(resolve, 20)); });
      root = null;
    },
    async close() {
      if (root) await act(async () => { root.unmount(); await new Promise((resolve) => setTimeout(resolve, 20)); });
      for (const key of Object.keys(changes)) {
        if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
        else delete globalThis[key];
      }
      dom.window.close();
      fs.rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

async function waitFor(check, message = 'condition was not reached', attempts = 100) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (check()) return;
    await settle();
  }
  assert.fail(message);
}

test('background Session replies create unread without acknowledging an unseen conversation', async () => {
  const page=environment();
  const visible=state([]);
  const background={...visible['agent-a'],sessionId:'session-b'};
  try {
    await page.render(visible,context,[['agent-a',background]]);
    const final={...background,messages:[{...message('background-final'),sessionId:'session-b'}]};
    await page.render(visible,context,[['agent-a',final]]);
    await waitFor(()=>page.value.unreadByAgent['agent-a'].count===1);
    await act(async()=>page.value.acknowledgeRendered(page.value.captureRendered('agent-a')));
    assert.equal(page.value.unreadByAgent['agent-a'].count,1,'reading A cannot read B');
    await page.render({'agent-a':final},context,[['agent-a',visible['agent-a']]]);
    await act(async()=>page.value.acknowledgeRendered(page.value.captureRendered('agent-a')));
    await waitFor(()=>page.value.unreadByAgent['agent-a'].count===0);
  } finally { await page.close(); }
});

test('unread synchronization warns only after repeated failures and clears on recovery', () => {
  let health;
  for (let attempt = 1; attempt < UNREAD_SYNC_WARNING_FAILURES; attempt += 1) {
    health = unreadSyncHealth(health, false);
    assert.equal(health.warning, false);
  }
  health = unreadSyncHealth(health, false);
  assert.equal(health.warning, true);
  assert.equal(health.consecutiveFailures, UNREAD_SYNC_WARNING_FAILURES);
  assert.deepEqual(unreadSyncHealth(health, true), { consecutiveFailures: 0, warning: false });
});


test('failed durable unread writes retain page changes and recover across a real store reload', {timeout:30000}, async t => {
  const rootDir=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-unread-write-failure-'));
  t.after(()=>fs.rmSync(rootDir,{recursive:true,force:true}));
  const store=new ChatUnreadStore({stateDir:rootDir});
  const write=store.writeState; let offline=false, failures=0;
  store.writeState=(...args)=>{if(offline)throw new Error('fixture disk failure');return write(...args);};
  const fetchImpl=async(_url,options)=>{
    try{return Response.json(store.sync(JSON.parse(options.body)));}
    catch{failures++;return Response.json({error_code:'chat_unread_sync_failed'},{status:500});}
  };
  const page=environment(null,fetchImpl);
  const scope=conversationUnreadScope(context,'agent-a',state([])['agent-a']);
  const readDisk=()=>new ChatUnreadStore({stateDir:rootDir}).sync({
    schema_version:1,scopes:[{scope_token:scope,known_revision:0}],
  }).scopes.find(row=>row.scope_token===scope).ledger;
  try {
    await page.render(state([]));
    await waitFor(()=>fs.existsSync(store.scopeDir) && fs.readdirSync(store.scopeDir).length > 0);
    offline=true;
    for(let attempt=1;attempt<=3;attempt++){
      if(attempt>1) await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5200));});
      await page.render(state([message('failed-write',attempt)]));
      await waitFor(()=>failures>=attempt);
      assert.equal(page.value.unreadByAgent['agent-a'].storageError,attempt>=3);
    }
    assert.equal(page.value.unreadByAgent['agent-a'].count,1,'new unread remains available on this page');
    assert.equal(unreadSummary(readDisk()).count,0,'failed writes never pretend to persist');
    offline=false;
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5200));});
    await page.render(state([message('failed-write',3)]));
    await waitFor(()=>!page.value.unreadByAgent['agent-a'].storageError);
    assert.equal(unreadSummary(readDisk()).count,1,'recovery is durable in a separate store instance');
    await page.unmount();
    await page.render(state([message('failed-write',3)]));
    await waitFor(()=>page.value.unreadByAgent['agent-a'].count===1);
    await act(async()=>page.value.acknowledgeRendered(page.value.captureRendered('agent-a')));
    await waitFor(()=>unreadSummary(readDisk()).count===0);
    assert.equal(page.value.unreadByAgent['agent-a'].storageError,false);
  } finally {await page.close();}
});

test('React hook keeps unread while hidden and acknowledges only versions at the captured conversation high-water', async () => {
  const page = environment();
  try {
    const history = message('old');
    await page.render(state([history], [history]));
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);
    const incoming = [message('thinking', 1, 'thinking'), message('c1', 1, 'commentary'), message('c2', 1, 'commentary'), message('final')];
    await page.render(state([history, ...incoming], [history]));
    assert.equal(page.value.unreadByAgent['agent-a'].count, 4);
    const rendered = page.value.captureRendered('agent-a', incoming);
    const updated = [message('thinking', 2, 'thinking'), ...incoming.slice(1)];
    await page.render(state([history, ...updated], [history]));
    await act(async () => page.value.acknowledgeRendered(rendered));
    await settle();
    assert.equal(page.value.unreadByAgent['agent-a'].count, 1);
    const latest = page.value.captureRendered('agent-a', updated);
    await act(async () => page.value.acknowledgeRendered(latest));
    await settle();
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);
  } finally { await page.close(); }
});

test('opening a restored conversation clears unread even when replay no longer contains its body', async () => {
  const page = environment();
  try {
    await page.render(state([]));
    await page.render(state([message('thinking', 8, 'thinking'), message('commentary', 1, 'commentary')]));
    await waitFor(() => (
      Object.keys(Object.values(page.service.load().scopes)[0]?.ledger?.entries || {}).length === 2
    ));
    const persistedBeforeReload = Object.values(page.service.load().scopes)[0].ledger;
    assert.equal(
      Object.keys(persistedBeforeReload.entries).length,
      2,
    );
    assert.equal(unreadSummary(persistedBeforeReload).count, 2);
    await page.unmount();
    await page.render(state([], [], { unreadReplayComplete: false }));
    await waitFor(() => page.value.unreadByAgent['agent-a'].loading === false);
    assert.equal(page.value.unreadByAgent['agent-a'].count, 2);
    assert.equal(page.value.unreadByAgent['agent-a'].badge, '2');
    await act(async () => page.value.acknowledgeRendered(page.value.captureRendered('agent-a', [])));
    await settle();
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);
    assert.equal(page.value.unreadByAgent['agent-a'].badge, '');
    await page.unmount();
    await page.render(state([], [], { unreadReplayComplete: false }));
    await waitFor(() => page.value.unreadByAgent['agent-a'].loading === false);
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);
    assert.equal(page.value.unreadByAgent['agent-a'].badge, '');
    assert.equal(page.value.unreadByAgent['agent-a'].incomplete, true);
  } finally { await page.close(); }
});

test('reopening after offline arrivals restores the read watermark before classifying the snapshot', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-unread-overnight-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = new ChatUnreadStore({ stateDir: root });
  const fetchImpl = async (_url, options = {}) => new Response(
    JSON.stringify(service.handleSync(JSON.parse(options.body))),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
  const oldReply = message('before-close');
  const firstPage = environment(null, fetchImpl);
  try {
    await firstPage.render(state([oldReply], [oldReply]));
    await waitFor(() => firstPage.value.unreadByAgent['agent-a'].loading === false);
    assert.equal(firstPage.value.unreadByAgent['agent-a'].count, 0);
    await waitFor(() => {
      const ledger = Object.values(service.load().scopes)[0]?.ledger;
      return ledger?.initialized === true && Object.hasOwn(ledger.entries, 'before-close');
    }, 'the original read baseline did not reach durable storage');
  } finally { await firstPage.close(); }

  const overnightReply = message('while-closed');
  const reopened = environment(null, fetchImpl);
  try {
    await reopened.render(state([oldReply, overnightReply], [oldReply, overnightReply]));
    await waitFor(() => reopened.value.unreadByAgent['agent-a'].count === 1,
      'the persisted watermark was not applied to the overnight snapshot');
    assert.equal(reopened.value.unreadByAgent['agent-a'].count, 1,
      'the reply received while no page was open must remain unread');
    assert.equal(reopened.value.unreadByAgent['agent-a'].badge, '1');
  } finally { await reopened.close(); }
});

test('local, public and mobile pages converge through the Workbench service', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-unread-hook-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = new ChatUnreadStore({ stateDir: root });
  const fetchImpl = async (url, options = {}) => {
    if (String(url) !== '/api/chat/unread-state/sync') {
      return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify(service.handleSync(JSON.parse(options.body))), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };
  const local = environment(null, fetchImpl);
  try {
    await local.render(state([]), { ...context, origin: 'http://127.0.0.1:5176' });
    await waitFor(() => Object.keys(service.load().scopes).length === 1, 'local baseline did not reach service');
    await local.render(state([message('reply')]), { ...context, origin: 'http://127.0.0.1:5176' });
    await waitFor(() => local.value.unreadByAgent['agent-a'].count === 1);
    await waitFor(() => {
      const record = Object.values(service.load().scopes)[0];
      return record && unreadSummary(record.ledger).count === 1;
    });
  } finally { await local.close(); }

  const mobile = environment(null, fetchImpl);
  try {
    const reply = message('reply');
    await mobile.render(state([reply], [reply]), { ...context, origin: 'https://workbench.barryli.phd' });
    await waitFor(() => mobile.value.unreadByAgent['agent-a'].count === 1,
      'fresh mobile cache treated a server-known unread reply as local history');
    await act(async () => mobile.value.acknowledgeRendered(mobile.value.captureRendered('agent-a')));
    await waitFor(() => mobile.value.unreadByAgent['agent-a'].count === 0);
    await waitFor(() => unreadSummary(Object.values(service.load().scopes)[0].ledger).count === 0,
      'mobile read watermark did not reach service');
  } finally { await mobile.close(); }

  const reopenedLocal = environment(null, fetchImpl);
  try {
    const reply = message('reply');
    await reopenedLocal.render(state([reply], [reply]), { ...context, origin: 'http://127.0.0.1:5176' });
    await waitFor(() => reopenedLocal.value.unreadByAgent['agent-a'].count === 0,
      'desktop cache did not adopt the mobile read watermark');
  } finally { await reopenedLocal.close(); }
});

test('Workbench service remains the sole persistence owner', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-unread-no-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = new ChatUnreadStore({ stateDir: root });
  const fetchImpl = async (_url, options = {}) => new Response(
    JSON.stringify(service.handleSync(JSON.parse(options.body))),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].loading === false);
    assert.equal(page.value.unreadByAgent['agent-a'].cacheError, false);
    assert.equal(page.value.unreadByAgent['agent-a'].storageError, false);
    await page.render(state([message('reply')]));
    await waitFor(() => {
      const record = Object.values(service.load().scopes)[0];
      return record && unreadSummary(record.ledger).count === 1;
    });
    await act(async () => page.value.acknowledgeRendered(page.value.captureRendered('agent-a')));
    await waitFor(() => unreadSummary(Object.values(service.load().scopes)[0].ledger).count === 0);
    assert.equal(page.value.unreadByAgent['agent-a'].storageError, false);
  } finally { await page.close(); }
});

test('conversation switch fences old render snapshots and keeps Session unread separate', async () => {
  const page = environment();
  try {
    await page.render(state([]));
    await page.render(state([message('a')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    const oldSnapshot = page.value.captureRendered('agent-a', [message('a')]);
    const second = state([], [], { sessionId: 'session-b' });
    await page.render(second);
    await page.render(state(
      [{ ...message('b'), sessionId: 'session-b' }],
      [],
      { sessionId: 'session-b' },
    ));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    await act(async () => page.value.acknowledgeRendered(oldSnapshot));
    await settle();
    assert.equal(page.value.unreadByAgent['agent-a'].count, 1);
    await page.render(state([message('a')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
  } finally { await page.close(); }
});

test('route changes for one instance preserve its scope and read watermark', async () => {
  const page = environment();
  const lan = { ...context, endpoint: 'http://192.168.77.211:8771' };
  const loopback = { ...context, endpoint: 'http://127.0.0.1:8771' };
  try {
    await page.render(state([]), lan);
    await page.render(state([message('reply')]), lan);
    assert.equal(page.value.unreadByAgent['agent-a'].count, 1);
    const scopeBefore = page.value.scopeByAgent['agent-a'];
    await act(async () => page.value.acknowledgeRendered(page.value.captureRendered('agent-a')));
    await settle();
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);

    await page.render(state([message('reply')]), loopback);
    assert.equal(page.value.scopeByAgent['agent-a'], scopeBefore);
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);

    await page.render(state([message('reply', 2)]), loopback);
    assert.equal(page.value.unreadByAgent['agent-a'].count, 1);
  } finally { await page.close(); }
});

test('unread numbers stay hidden until the Workbench service has loaded the scope', async () => {
  let release;
  const fetchImpl = async () => new Promise((resolve) => {
    release = () => resolve(new Response(JSON.stringify({
      schema_version: 1,
      committed: true,
      revision: 0,
      scopes: [],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  });
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('thinking', 1, 'thinking')]));
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);
    assert.equal(page.value.unreadByAgent['agent-a'].badge, '');
    assert.equal(page.value.unreadByAgent['agent-a'].loading, true);
    assert.equal(page.value.unreadByAgent['agent-a'].cacheError, false);
    assert.equal(page.value.unreadByAgent['agent-a'].syncError, false);
    release();
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    assert.equal(page.value.unreadByAgent['agent-a'].badge, '1');
    assert.equal(page.value.unreadByAgent['agent-a'].loading, false);
  } finally { await page.close(); }
});

test('a returning scope hides stale unread until its service refresh completes', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-unread-return-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = new ChatUnreadStore({ stateDir: root });
  let hold = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const respond = () => new Response(
      JSON.stringify(service.handleSync(JSON.parse(options.body))),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
    if (!hold) return respond();
    return new Promise((resolve) => { release = () => resolve(respond()); });
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].loading === false);
    await page.render(state([message('reply')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    const scopeToken = page.value.scopeByAgent['agent-a'];
    await waitFor(() => unreadSummary(service.load().scopes[scopeToken]?.ledger).count === 1);
    const persisted = service.load().scopes[scopeToken];
    const readLedger = acknowledgeUnreadSnapshot(
      persisted.ledger,
      captureUnreadSnapshot(persisted.ledger, scopeToken),
      scopeToken,
    );
    service.sync({
      schema_version: 1,
      scopes: [{
        scope_token: scopeToken,
        known_revision: persisted.revision,
        ledger: readLedger,
      }],
    });

    await page.render({});
    hold = true;
    await page.render(state([message('reply')]));
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);
    assert.equal(page.value.unreadByAgent['agent-a'].badge, '');
    assert.equal(page.value.unreadByAgent['agent-a'].loading, true);
    await waitFor(() => typeof release === 'function');

    hold = false;
    release();
    await waitFor(() => page.value.unreadByAgent['agent-a'].loading === false);
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);
  } finally {
    if (hold && release) { hold = false; release(); }
    await page.close();
  }
});

test('group mark-all-read reports read only after the service commits it', { timeout: 30000 }, async () => {
  const page = environment();
  const scope = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  const storedCount = () => {
    const response = page.service.sync({ schema_version: 1, scopes: [{ scope_token: scope, known_revision: 0 }] });
    const ledger = response.scopes.find(row => row.scope_token === scope)?.ledger;
    return unreadSummary(ledger).count;
  };
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    let outcome;
    await act(async () => { outcome = await page.value.markAgentsRead(['agent-a']); });
    assert.equal(outcome.ok, true, 'the service committed the watermark');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 0);
    assert.equal(storedCount(), 0, 'a separate store read shows the group cleared');
  } finally { await page.close(); }
});

test('a failed group mark-all-read leaves every unread count untouched', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-group-mark-'));
  const store = new ChatUnreadStore({ stateDir: rootDir });
  const scope = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  let offline = false;
  const fetchImpl = async (_url, options) => {
    if (offline) return Response.json({ error_code: 'chat_unread_sync_failed' }, { status: 500 });
    return Response.json(store.sync(JSON.parse(options.body)));
  };
  const page = environment(null, fetchImpl);
  const storedCount = () => unreadSummary(new ChatUnreadStore({ stateDir: rootDir }).sync({
    schema_version: 1, scopes: [{ scope_token: scope, known_revision: 0 }],
  }).scopes.find(row => row.scope_token === scope)?.ledger).count;
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    await waitFor(() => storedCount() === 2, 'the service never stored the two unread items');
    offline = true;
    let outcome;
    await act(async () => { outcome = await page.value.markAgentsRead(['agent-a']); });
    assert.equal(outcome.ok, false, 'an uncommitted mark-all-read is never reported as success');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 2, 'the page keeps the unread it could not clear');
    assert.equal(storedCount(), 2, 'the stored ledger keeps the same unread count');
  } finally {
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('a group acknowledgement covers the background Sessions its header total counts', { timeout: 30000 }, async () => {
  const page = environment();
  const visible = state([]);
  const background = { ...visible['agent-a'], sessionId: 'session-b' };
  try {
    await page.render(visible, context, [['agent-a', background]]);
    const reported = { ...background, messages: [{ ...message('bg-one'), sessionId: 'session-b' }] };
    await page.render(visible, context, [['agent-a', reported]]);
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    let outcome;
    await act(async () => { outcome = await page.value.markAgentsRead(['agent-a']); });
    assert.equal(outcome.ok, true);
    assert.equal(outcome.marked, 1, 'the background Session was acknowledged, not skipped');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 0);
    const backgroundScope = conversationUnreadScope(context, 'agent-a', reported);
    const stored = page.service.sync({
      schema_version: 1, scopes: [{ scope_token: backgroundScope, known_revision: 0 }],
    });
    assert.equal(unreadSummary(stored.scopes.find(row => row.scope_token === backgroundScope)?.ledger).count, 0,
      'the service cleared the background Session as well');
  } finally {
    await page.close();
  }
});

test('a response that never carried the newer watermark cannot report the click as saved', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-late-settle-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  let holdNext = false;
  let release = null;
  // Hold the exchange that carries a raised read watermark, i.e. the group
  // acknowledgement itself, not a polling read.
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    const body = service.handleSync(payload);
    if (holdNext && writesReadWatermark(payload)) {
      holdNext = false;
      await new Promise((resolve) => { release = resolve; });
    }
    return Response.json(body);
  };
  const page = environment(null, fetchImpl);
  const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    holdNext = true;
    let first;
    await act(async () => { first = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the first acknowledgement never reached the service');
    // A third reply arrives while the first response is still on the wire. The
    // click already cleared the two it covered, so this new reply is the only
    // unread the page has left to show.
    await page.render(state([message('one'), message('two'), message('three')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1,
      'the reply that arrived after the click is the only unread left');
    let second;
    await act(async () => { second = page.value.markAgentsRead(['agent-a']); });
    release();
    release = null;
    const both = await Promise.race([
      Promise.all([first, second]),
      new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    assert.ok(both, 'both clicks are answered once their own writes are confirmed');
    const [firstOutcome, secondOutcome] = both;
    assert.equal(firstOutcome.ok, true, 'the first click was carried by its own exchange');
    assert.equal(secondOutcome.ok, true, 'the second click is saved once its own watermark was written');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 0,
      'the page still shows the reply the older response never acknowledged');
    const stored = new ChatUnreadStore({ stateDir: rootDir }).sync({
      schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
    });
    assert.equal(unreadSummary(stored.scopes.find(row => row.scope_token === scopeToken)?.ledger).count, 0,
      'the later watermark really reached the service');
  } finally {
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('a partly durable group commit reports what the service actually saved', { timeout: 30000 }, async () => {
  const visible = state([]);
  const background = { ...visible['agent-a'], sessionId: 'session-b' };
  const reported = { ...background, messages: [{ ...message('bg-one'), sessionId: 'session-b' }] };
  let failCommits = false;
  let durableScope = null;
  const real = new ChatUnreadStore({ stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-partial-')) });
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (!failCommits) return Response.json(real.handleSync(payload));
    const written = payload.scopes.filter(scope => scope.ledger);
    durableScope = written[0].scope_token;
    return Response.json({
      ok: false,
      error_code: 'chat_unread_commit_partial',
      durable_scopes: [{ scope_token: durableScope, revision: 4, ledger: written[0].ledger }],
    }, { status: 503 });
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]), context, [['agent-a', reported]]);
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 3);
    failCommits = true;
    let outcome;
    await act(async () => { outcome = await page.value.markAgentsRead(['agent-a']); });
    assert.equal(outcome.ok, false, 'a partly durable group is never reported as fully read');
    assert.equal(outcome.code, 'unread_partial_commit');
    assert.deepEqual(outcome.committed, [durableScope], 'the durable member is named');
    assert.equal(outcome.failed.length, 1, 'the member that did not persist is named');
    assert.equal(outcome.marked, 1, 'only the persisted member is counted as marked');
  } finally {
    await page.close();
  }
});

test('a receipt mixing a kept record with an unknown one is never reported as unchanged', { timeout: 30000 }, async () => {
  const visible = state([]);
  const background = { ...visible['agent-a'], sessionId: 'session-b' };
  const reported = { ...background, messages: [{ ...message('bg-one'), sessionId: 'session-b' }] };
  const real = new ChatUnreadStore({ stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-mixed-')) });
  let failCommits = false;
  let staleLedger = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (!failCommits) return Response.json(real.handleSync(payload));
    const written = payload.scopes.filter((scope) => scope.ledger);
    // The record the service says it kept still carries the watermark it had
    // before this click, and the other member's fate is unknown.
    return Response.json({
      ok: false,
      error_code: 'chat_unread_commit_partial',
      durable_scopes: [{ scope_token: written[0].scope_token, revision: 2, ledger: staleLedger }],
      unverified_scopes: [written[1].scope_token],
    }, { status: 503 });
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]), context, [['agent-a', reported]]);
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 3);
    // What the service already holds before the click: a record at an older
    // watermark proves this write did not land there.
    const before = real.sync({
      schema_version: 1,
      scopes: [{ scope_token: conversationUnreadScope(context, 'agent-a', state([])['agent-a']), known_revision: 0 }],
    });
    staleLedger = before.scopes[0]?.ledger || null;
    failCommits = true;
    let outcome;
    await act(async () => { outcome = await page.value.markAgentsRead(['agent-a']); });
    assert.equal(outcome.ok, false, 'a mixed receipt is never a success');
    assert.equal(outcome.undetermined, true, 'the unknown member makes the answer unknown');
    assert.equal(outcome.code, 'unread_commit_unverified');
    assert.deepEqual(outcome.committed, [],
      'a record that stayed at its old watermark is not this write landing');
    assert.equal(outcome.marked, 0, 'nothing is counted as marked');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 3,
      'the page keeps the unread it cannot prove was saved');
  } finally {
    await page.close();
  }
});

test('a click whose outcome cannot be verified is reported as undetermined, not as kept', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-undetermined-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  let drop = false;
  const fetchImpl = async (_url, options = {}) => {
    if (drop) throw new TypeError('the connection dropped before an answer came back');
    return Response.json(service.handleSync(JSON.parse(options.body)));
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    drop = true;
    let outcome;
    await act(async () => { outcome = await page.value.markAgentsRead(['agent-a']); });
    assert.equal(outcome.ok, false, 'an unconfirmed commit is never reported as saved');
    assert.equal(outcome.undetermined, true, 'the page is told the outcome is unknown');
    assert.equal(outcome.code, 'unread_commit_unverified');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 2,
      'nothing was proven saved, so nothing is shown as read');
    drop = false;
    let retried;
    await act(async () => { retried = await page.value.markAgentsRead(['agent-a']); });
    assert.equal(retried.ok, true, 'the same acknowledgement succeeds once the service answers');
    for (let attempt = 0; attempt < 100 && page.value.unreadByAgent['agent-a'].count !== 0; attempt += 1) {
      await settle();
    }
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);
    const stored = new ChatUnreadStore({ stateDir: rootDir }).sync({
      schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
    });
    assert.equal(unreadSummary(stored.scopes.find(row => row.scope_token === scopeToken)?.ledger).count, 0,
      'the acknowledgement really reached the service');
  } finally {
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('an earlier failure never cancels a newer click', { timeout: 40000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-old-failure-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  let holdNext = false;
  let release = null;
  const readsRaised = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (holdNext && !readsRaised(payload)) {
      holdNext = false;
      await new Promise((resolve) => { release = resolve; });
      return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 500 });
    }
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl);
  const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    holdNext = true;
    await page.render(state([message('one'), message('two'), message('three')]));
    await waitFor(() => release !== null, 'the ordinary exchange never reached the service');
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    let settled = null;
    outcome.then((value) => { settled = value; });
    release();
    release = null;
    for (let attempt = 0; attempt < 300 && settled === null; attempt += 1) await settle();
    assert.equal(settled?.ok, true, 'the click is not answered by the failure of an older exchange');
    for (let attempt = 0; attempt < 100 && page.value.unreadByAgent['agent-a'].count !== 0; attempt += 1) await settle();
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0);
    const stored = new ChatUnreadStore({ stateDir: rootDir }).sync({
      schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
    });
    assert.equal(unreadSummary(stored.scopes.find(row => row.scope_token === scopeToken)?.ledger).count, 0,
      'the click really reached the service afterwards');
  } finally {
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


const agentState = (sessionId, messages) => ({
  messages,
  unreadBaselineMessages: [],
  sessionId,
  contextGeneration: 0,
  historyStatus: 'ready',
  hasTranscriptSnapshot: true,
  unreadReplayComplete: true,
});
const sessionRows = (agentId, count, prefix) => Array.from({ length: count }, (unused, index) => {
  const sessionId = `${prefix}-${index}`;
  return [agentId, agentState(sessionId, [{ ...message(`m-${prefix}-${index}`), sessionId }])];
});
const scopeOf = (agentId, sessionId) => conversationUnreadScope(context, agentId, agentState(sessionId, []));
// null means the service holds no ledger for the scope at all, which is how a
// scope that was never cleared looks before anything was written for it.
const serverUnread = (stateDir, scopeToken) => {
  const response = new ChatUnreadStore({ stateDir }).sync({
    schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
  });
  const row = response.scopes.find((item) => item.scope_token === scopeToken);
  return row?.ledger ? unreadSummary(row.ledger).count : null;
};

test('a group larger than one request still commits as one unit', { timeout: 60000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-large-group-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const requests = [];
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    requests.push({ phase: payload.logical_commit?.phase || 'sync', scopes: payload.scopes?.length || 0 });
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([]), context, sessionRows('agent-a', 129, 'session'));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 129, 'every Session is hydrated');
    let outcome;
    await act(async () => { outcome = await page.value.markAgentsRead(['agent-a']); });
    assert.equal(outcome.ok, true, 'the whole group was cleared in one action');
    assert.equal(outcome.marked, 129);
    assert.equal(requests.filter((item) => item.phase === 'publish').length, 1,
      'one click publishes one commit');
    assert.equal(requests.filter((item) => item.phase === 'stage').length, 2,
      '129 scopes travel as 128 + 1');
    for (const item of requests) {
      assert.ok(item.scopes <= 128, `a request carried ${item.scopes} scopes, above the transmission size`);
    }
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 0);
    for (const index of [0, 64, 128]) {
      assert.equal(serverUnread(rootDir, scopeOf('agent-a', `session-${index}`)), 0,
        `session-${index} is really read on the service`);
    }
  } finally {
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('a staged group that cannot be published leaves nothing behind', { timeout: 60000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-large-fail-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const requests = [];
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    requests.push(payload.logical_commit?.phase || 'sync');
    if (payload.logical_commit?.phase === 'publish') {
      return Response.json({ ok: false, error_code: 'chat_unread_commit_conflict' }, { status: 409 });
    }
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([]), context, sessionRows('agent-a', 129, 'session'));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 129, 'every Session is hydrated');
    let outcome;
    await act(async () => { outcome = await page.value.markAgentsRead(['agent-a']); });
    assert.equal(outcome.ok, false, 'a group that never published is never reported as read');
    assert.equal(outcome.marked, 0);
    assert.ok(requests.includes('abort'), 'the staged commit is released');
    for (let attempt = 0; attempt < 60 && page.value.unreadByAgent['agent-a'].count !== 129; attempt += 1) await settle();
    assert.equal(page.value.unreadByAgent['agent-a'].count, 129, 'every unread is still there');
    for (const index of [0, 64, 128]) {
      assert.notEqual(serverUnread(rootDir, scopeOf('agent-a', `session-${index}`)), 0,
        `session-${index} was not written by a commit that failed`);
    }
  } finally {
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('two groups clicked in quick succession commit separately and a later failure touches only its own group', { timeout: 60000 }, async () => {
  const agentList = [{ id: 'agent-a' }, { id: 'agent-b' }];
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-two-groups-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const commits = [];
  let holdNext = false;
  let release = null;
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (!payload.logical_commit && writesReadWatermark(payload)) {
      commits.push(payload.scopes.length);
      if (holdNext) {
        holdNext = false;
        await new Promise((resolve) => { release = resolve; });
      } else if (payload.scopes.every((scope) => scope.scope_token.includes('b-session-'))) {
        return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 503 });
      }
    }
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl, agentList);
  try {
    await page.render(state([]), context, [
      ...sessionRows('agent-a', 65, 'a-session'),
      ...sessionRows('agent-b', 65, 'b-session'),
    ]);
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 65
      && page.value.unreadByAgent['agent-b'].count === 65, 'both groups are hydrated');
    holdNext = true;
    let first;
    await act(async () => { first = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the first group commit never reached the service');
    let second;
    await act(async () => { second = page.value.markAgentsRead(['agent-b']); });
    release();
    release = null;
    const outcomes = await Promise.race([
      Promise.all([first, second]),
      new Promise((resolve) => setTimeout(() => resolve(null), 15000)),
    ]);
    assert.ok(outcomes, 'both clicks are answered');
    const [firstOutcome, secondOutcome] = outcomes;
    assert.equal(firstOutcome.ok, true, 'the first group committed');
    assert.equal(firstOutcome.marked, 65);
    assert.equal(secondOutcome.ok, false, 'the group whose commit failed is never reported as read');
    assert.equal(secondOutcome.marked, 0);
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 0, 'the committed group is read');
    // The refused group was shown read at the click; the refusal puts it back.
    await waitFor(() => page.value.unreadByAgent['agent-b'].count === 65,
      'the failed group keeps every unread');
    assert.deepEqual(commits, [65, 65], 'each click is its own commit, never one flattened write list');
    for (const index of [0, 64]) {
      assert.equal(serverUnread(rootDir, scopeOf('agent-a', `a-session-${index}`)), 0,
        `a-session-${index} is read`);
      assert.notEqual(serverUnread(rootDir, scopeOf('agent-b', `b-session-${index}`)), 0,
        `b-session-${index} is untouched`);
    }
  } finally {
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// A group acknowledgement is the page's own action, so the page shows it done
// at once: the receipt only decides whether that stays true.
test('a group acknowledgement clears the counters before the service answers', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-instant-clear-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    const body = service.handleSync(payload);
    if (hold && writesReadWatermark(payload)) {
      hold = false;
      await new Promise((resolve) => { release = resolve; });
    }
    return Response.json(body);
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0,
      'the group is shown read on the click, not on the receipt');
    assert.equal(page.value.unreadByAgent['agent-a'].badge, '', 'the red dot goes at once');
    release();
    release = null;
    assert.equal((await outcome).ok, true, 'the service confirmed the watermark');
    const stored = new ChatUnreadStore({ stateDir: rootDir }).sync({
      schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
    });
    assert.equal(unreadSummary(stored.scopes.find((row) => row.scope_token === scopeToken)?.ledger).count, 0,
      'the click really reached the service');
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('a group acknowledgement is not queued behind a read-only poll', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-read-in-flight-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const requests = [];
  let holdRead = false;
  let releaseRead = null;
  // Only a click raises a read watermark, so this is the exchange that must not
  // wait for the read-only one: an ordinary poll may carry a ledger too.
  const raisesWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    const writes = payload.scopes.some((scope) => scope.ledger);
    requests.push({ writes, raised: raisesWatermark(payload) });
    if (holdRead && isHydrationRead(payload)) {
      holdRead = false;
      await new Promise((resolve) => { releaseRead = resolve; });
    }
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl);
  const visible = state([]);
  const background = { ...visible['agent-a'], sessionId: 'session-b' };
  // The hydration read asks about exactly the scope it has never seen; a poll
  // or a merge lists every scope, so this identifies the read-only exchange.
  const backgroundScope = conversationUnreadScope(context, 'agent-a', background);
  const isHydrationRead = (payload) => payload.scopes.length === 1
    && payload.scopes[0].scope_token === backgroundScope
    && payload.scopes[0].ledger === undefined;
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    holdRead = true;
    // A second Session shows up: its scope is not hydrated yet, so the page has
    // to read it back first. That read used to hold the click up for its whole
    // round trip.
    await page.render(state([message('one'), message('two')]), context, [
      ['agent-a', { ...background, messages: [{ ...message('bg-one'), sessionId: 'session-b' }] }],
    ]);
    await waitFor(() => releaseRead !== null, 'the read-only exchange never reached the service');
    assert.deepEqual(requests.filter((item) => item.raised), [],
      'nothing has been acknowledged yet');
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => requests.some((item) => item.raised), 'the click never reached the service');
    assert.notEqual(releaseRead, null,
      'the click is on the wire while the read-only exchange is still open');
    releaseRead();
    releaseRead = null;
    assert.equal((await outcome).ok, true, 'the acknowledgement still commits');
  } finally {
    if (releaseRead) releaseRead();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('a refused group acknowledgement puts the unread back', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-refused-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let refuse = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (hold && writesReadWatermark(payload)) {
      hold = false;
      await new Promise((resolve) => { release = resolve; });
    }
    if (refuse) return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 503 });
    return Response.json(service.handleSync(payload));
  };
  const storedUnread = () => unreadSummary(new ChatUnreadStore({ stateDir: rootDir }).sync({
    schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
  }).scopes.find((row) => row.scope_token === scopeToken)?.ledger).count;
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    const storedBefore = storedUnread();
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click clears the group at once');
    refuse = true;
    release();
    release = null;
    assert.equal((await outcome).ok, false, 'a refused commit is never reported as saved');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2,
      'the unread comes back when the service refuses the watermark');
    assert.equal(storedUnread(), storedBefore,
      'the refused watermark never reached the service');
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('unread that arrives while a group acknowledgement travels still counts', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-arrives-during-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    const body = service.handleSync(payload);
    if (hold && writesReadWatermark(payload)) {
      hold = false;
      await new Promise((resolve) => { release = resolve; });
    }
    return Response.json(body);
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click cleared what it covered');
    await page.render(state([message('one'), message('two'), message('three')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1,
      'the reply that arrived after the click is still unread');
    release();
    release = null;
    assert.equal((await outcome).ok, true, 'the service confirmed the watermark');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1,
      'confirming the click does not swallow the newer reply');
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// The service handle that owns a click can go away before the click is answered
// (a refresh-mode switch closes it). The click is then refused, and the read it
// raised must leave with it: otherwise the next ordinary sync uploads a commit
// the user was told had failed.
test('a click that lost its service handle is never uploaded by a later sync', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-handle-gone-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let release = null;
  let abandon = false;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (hold && writesReadWatermark(payload)) {
      hold = false;
      await new Promise((resolve) => { release = resolve; });
      // The handle that carried this write is gone, so it never lands.
      if (abandon) throw new Error('unread_sync_unavailable');
    }
    return Response.json(service.handleSync(payload));
  };
  const storedUnread = () => unreadSummary(new ChatUnreadStore({ stateDir: rootDir }).sync({
    schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
  }).scopes.find((row) => row.scope_token === scopeToken)?.ledger).count;
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click clears the group at once');
    // The refresh mode changes while the write is still on the wire: that closes
    // the service handle the click was committed through.
    await page.render(state([message('one'), message('two')]), context, [], 'high');
    abandon = true;
    release();
    release = null;
    assert.equal((await outcome).ok, false, 'a click that lost its handle is reported as failed');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2,
      'the unread comes back with the handle that carried the click');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
    assert.equal(storedUnread(), 2,
      'the refused watermark is never uploaded by an ordinary sync');
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// An ordinary poll of a group the page already loaded uploads nothing, so it is a
// read: the click must not queue behind it.
test('an ordinary poll of a loaded group does not hold the click up', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-loaded-poll-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const requests = [];
  const isPull = (payload) => payload.scopes.length > 0
    && payload.scopes.every((scope) => scope.ledger === undefined);
  const raisesWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let holdPull = false;
  let releasePull = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    requests.push({ pull: isPull(payload), raised: raisesWatermark(payload) });
    if (holdPull && isPull(payload)) {
      holdPull = false;
      await new Promise((resolve) => { releasePull = resolve; });
    }
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    assert.equal(requests.filter((item) => item.pull).length >= 1, true,
      'the page read its ledger back before showing a count');
    // The ledger is loaded now: coming back to the page starts a poll of a group
    // it already knows. Such a poll uploads nothing, and it must not hold the
    // click up while it is open.
    holdPull = true;
    const visibility = (value) => Object.defineProperty(page.window.document, 'visibilityState', {
      configurable: true, get: () => value,
    });
    const cycle = async () => {
      await act(async () => {
        visibility('hidden');
        page.window.document.dispatchEvent(new page.window.Event('visibilitychange'));
      });
      await act(async () => {
        visibility('visible');
        page.window.document.dispatchEvent(new page.window.Event('visibilitychange'));
      });
    };
    for (let round = 0; round < 8 && releasePull === null; round += 1) {
      await cycle();
      for (let attempt = 0; attempt < 40 && releasePull === null; attempt += 1) await settle();
    }
    assert.notEqual(releasePull, null, 'the ordinary poll never reached the service');
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => requests.some((item) => item.raised), 'the click never reached the service');
    assert.notEqual(releasePull, null,
      'the click is on the wire while the ordinary poll is still open');
    releasePull();
    releasePull = null;
    assert.equal((await outcome).ok, true, 'the acknowledgement still commits');
  } finally {
    if (releasePull) releasePull();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// The write can reach the service and be persisted while its receipt is still on
// the wire. If the handle that carried it is then replaced, that receipt will
// never come back — the click's outcome is unknown, not failed, and the read the
// next handle performs is what the page has to trust.
test('a click the service already holds is answered as unknown, not as failed', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-late-receipt-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (!hold || !writesReadWatermark(payload)) return Response.json(service.handleSync(payload));
    hold = false;
    // The service persists the watermark, then the receipt is delayed.
    const body = service.handleSync(payload);
    await new Promise((resolve) => { release = resolve; });
    return Response.json(body);
  };
  const storedUnread = () => unreadSummary(new ChatUnreadStore({ stateDir: rootDir }).sync({
    schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
  }).scopes.find((row) => row.scope_token === scopeToken)?.ledger).count;
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click clears the group at once');
    assert.equal(storedUnread(), 0, 'the service already holds the watermark the click carried');
    // The refresh mode changes while the receipt is still missing, so the handle
    // that carried the write goes away unanswered.
    await page.render(state([message('one'), message('two')]), context, [], 'high');
    const settled = await outcome;
    assert.equal(settled.ok, false, 'a click with no receipt is never reported as saved');
    assert.equal(settled.undetermined, true,
      'a click on the wire when its handle went away is unknown, not a definite failure');
    assert.equal(settled.code, 'unread_commit_unverified');
    release();
    release = null;
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 0,
      'the page shows what the service holds, not a failure that never happened');
    assert.equal(storedUnread(), 0, 'the persisted watermark is untouched');
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// A refused click gives back only the read that click covered. A reply that
// arrived while the commit was travelling is still unread, even once the list
// stops showing it.
test('a refused click keeps the unread that arrived while it was in flight', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-refused-newer-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let refuse = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (hold && writesReadWatermark(payload)) {
      hold = false;
      await new Promise((resolve) => { release = resolve; });
    }
    if (refuse) return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 503 });
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one'), message('two')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click clears what it covered');
    await page.render(state([message('one'), message('two'), message('three')]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1,
      'the reply that arrived after the click is unread');
    // That reply leaves the current list for a moment: an incomplete snapshot.
    await page.render(state([], [], { hasTranscriptSnapshot: false, historyStatus: 'loading' }));
    await settle();
    assert.equal(page.value.unreadByAgent['agent-a'].count, 1,
      'the ledger keeps the reply the current list no longer shows');
    refuse = true;
    release();
    release = null;
    assert.equal((await outcome).ok, false, 'a refused commit is never reported as saved');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 3,
      'the refusal gives back the read it covered and keeps the reply that arrived after it');
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// A compatible source can hand over a stable id with no revision number at all.
// That item is counted by its content fingerprint alone, so the watermark never
// moves: a refused click has to give that fingerprint back by itself.
test('a refused click gives back a read that only a fingerprint could carry', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-refused-fingerprint-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  const writesReadMark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => Object.values(entry.fingerprints || {})
      .some((marker) => marker.read === true)));
  let hold = false;
  let refuse = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (hold && writesReadMark(payload)) {
      hold = false;
      await new Promise((resolve) => { release = resolve; });
    }
    if (refuse) return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 503 });
    return Response.json(service.handleSync(payload));
  };
  const storedUnread = () => unreadSummary(new ChatUnreadStore({ stateDir: rootDir }).sync({
    schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
  }).scopes.find((row) => row.scope_token === scopeToken)?.ledger).count;
  const unrevisioned = {
    messageRef: 'one', content: 'one without a revision', role: 'assistant', channel: 'answer', sessionId: 'session-a',
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([unrevisioned]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    const storedBefore = storedUnread();
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click clears the item it covered');
    refuse = true;
    release();
    release = null;
    assert.equal((await outcome).ok, false, 'a refused commit is never reported as saved');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1,
      'the refused read comes back even though no revision number ever moved');
    assert.equal(storedUnread(), storedBefore, 'the refused mark never reached the service');
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// A refusal that arrives after the person read the conversation again belongs to
// the older click only: the read made afterwards is theirs and stays.
test('a refused group click never cancels a read made after it', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-refused-later-read-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let offline = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (hold && writesReadWatermark(payload)) {
      hold = false;
      await new Promise((resolve) => { release = resolve; });
      return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 503 });
    }
    if (offline) throw new Error('fixture network is gone');
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one', 1)]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click clears the group at once');
    await page.render(state([message('one', 2)]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1,
      'the newer revision is unread on its own');
    await act(async () => page.value.acknowledgeRendered(page.value.captureRendered('agent-a')));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 0,
      'reading the newer revision clears it');
    offline = true;
    release();
    release = null;
    assert.equal((await outcome).ok, false, 'a refused commit is never reported as saved');
    for (let pass = 0; pass < 12; pass += 1) {
      await settle();
      assert.equal(page.value.unreadByAgent['agent-a'].count, 0,
        'the older refusal must not take back the read the person made afterwards');
    }
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// A source may repeat identical text under a newer revision. Following that
// revision is display state: nobody opened the conversation, so a refused click
// must not let the newer revision carry its read to the service.
test('a refused click is not carried by identical text at a newer revision', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-identical-revision-'));
  const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
  const storedUnread = () => unreadSummary(new ChatUnreadStore({ stateDir: rootDir }).sync({
    schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
  }).scopes.find((row) => row.scope_token === scopeToken)?.ledger).count;
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let refuse = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (hold && writesReadWatermark(payload)) {
      hold = false;
      await new Promise((resolve) => { release = resolve; });
    }
    if (refuse) return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 503 });
    return Response.json(service.handleSync(payload));
  };
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const page = environment(null, fetchImpl);
  const sameText = {
    messageRef: 'one', content: 'one version 1', role: 'assistant', channel: 'answer', sessionId: 'session-a',
  };
  try {
    await page.render(state([{ ...sameText, revision: 1 }]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    const storedBefore = storedUnread();
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click clears the item it covered');
    await page.render(state([{ ...sameText, revision: 2 }]));
    await settle();
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0,
      'the newer revision follows what the page already shows as read');
    refuse = true;
    release();
    release = null;
    assert.equal((await outcome).ok, false, 'a refused commit is never reported as saved');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1,
      'the refused read comes back even when a newer revision repeated the same text');
    for (let pass = 0; pass < 8; pass += 1) await settle();
    assert.equal(storedUnread(), storedBefore,
      'the newer revision never carries the refused read to the service');
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// The person opens the conversation while the group click is still travelling.
// That render is their own confirmation, so a later refusal of the click must
// not bring the red dot back.
test('reading the same revision keeps it read when the group click is refused', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-same-revision-read-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let refuse = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    if (hold && writesReadWatermark(payload)) {
      hold = false;
      await new Promise((resolve) => { release = resolve; });
    }
    if (refuse) return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 503 });
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one', 1)]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click clears the group at once');
    // The conversation renders what the click already shows as read.
    await act(async () => page.value.acknowledgeRendered(page.value.captureRendered('agent-a')));
    refuse = true;
    release();
    release = null;
    assert.equal((await outcome).ok, false, 'a refused commit is never reported as saved');
    for (let pass = 0; pass < 12; pass += 1) {
      await settle();
      assert.equal(page.value.unreadByAgent['agent-a'].count, 0,
        'a click refusal must not take back a read the person made in the conversation');
    }
  } finally {
    if (release) release();
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// A conversation confirmation covers only the versions its snapshot saw. A
// message that arrived after that capture and was then cleared by a group click
// is the click's read: refusing the click must bring it back.
test('a conversation confirmation never vouches for a message the render did not cover', { timeout: 30000 }, async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-snapshot-coverage-'));
  const service = new ChatUnreadStore({ stateDir: rootDir });
  const carried = [];
  const writesReadWatermark = (payload) => payload.scopes.some((scope) => scope.ledger
    && Object.values(scope.ledger.entries || {}).some((entry) => entry.readRevision > 0));
  let hold = false;
  let release = null;
  const fetchImpl = async (_url, options = {}) => {
    const payload = JSON.parse(options.body);
    const sent = {
      click: false,
      marksTwoRead: payload.scopes.some((scope) => (scope.ledger?.entries?.two?.readRevision || 0) > 0),
    };
    carried.push(sent);
    if (hold && writesReadWatermark(payload)) {
      hold = false;
      sent.click = true;
      const fail = await new Promise((resolve) => { release = resolve; });
      if (fail) return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 503 });
    }
    return Response.json(service.handleSync(payload));
  };
  const page = environment(null, fetchImpl);
  try {
    await page.render(state([message('one', 1)]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1);
    // The conversation showed this one message, and only it.
    const rendered = page.value.captureRendered('agent-a');
    await page.render(state([message('one', 1), message('two', 1)]));
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 2);
    hold = true;
    let outcome;
    await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
    await waitFor(() => release !== null, 'the acknowledgement never reached the service');
    assert.equal(page.value.unreadByAgent['agent-a'].count, 0, 'the click clears the group at once');
    // The delayed confirmation of the older render arrives while the click travels.
    await act(async () => page.value.acknowledgeRendered(rendered));
    release(true);
    release = null;
    assert.equal((await outcome).ok, false, 'a refused commit is never reported as saved');
    await waitFor(() => page.value.unreadByAgent['agent-a'].count === 1,
      'only the message the render covered stays read');
    for (let pass = 0; pass < 12; pass += 1) {
      await settle();
      assert.equal(page.value.unreadByAgent['agent-a'].count, 1,
        'a confirmation never marks a message that arrived after it');
    }
    assert.deepEqual(carried.filter((entry) => !entry.click && entry.marksTwoRead), [],
      'the message the render never covered is never carried to the service as read');
  } finally {
    if (release) release(false);
    await page.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

for (const editedAfterCapture of [false, true]) {
  const timing = editedAfterCapture ? 'after' : 'before';
  test(`a revisionless conversation read survives confirmation ${timing} a group refusal`, { timeout: 30000 }, async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-fingerprint-read-'));
    const service = new ChatUnreadStore({ stateDir: rootDir });
    const scopeToken = conversationUnreadScope(context, 'agent-a', state([])['agent-a']);
    const first = { ...message('one'), revision: undefined };
    const edited = { ...first, content: 'edited without a source revision' };
    const firstHash = unreadItem(first).fingerprint;
    const editedHash = unreadItem(edited).fingerprint;
    const stored = () => new ChatUnreadStore({ stateDir: rootDir }).sync({
      schema_version: 1, scopes: [{ scope_token: scopeToken, known_revision: 0 }],
    }).scopes.find((row) => row.scope_token === scopeToken)?.ledger?.entries.one;
    let hold = false;
    let release = null;
    const page = environment(null, async (_url, options = {}) => {
      const payload = JSON.parse(options.body);
      if (hold && payload.scopes.some((row) => row.ledger?.entries.one?.fingerprints[firstHash]?.read)) {
        hold = false;
        await new Promise((resolve) => { release = resolve; });
        return Response.json({ ok: false, error_code: 'chat_unread_sync_failed' }, { status: 503 });
      }
      return Response.json(service.handleSync(payload));
    });
    const count = () => page.value.unreadByAgent['agent-a'].count;
    try {
      await page.render(state([first]));
      await waitFor(() => count() === 1 && stored()?.fingerprints[firstHash]?.read === false);
      hold = true;
      let outcome;
      await act(async () => { outcome = page.value.markAgentsRead(['agent-a']); });
      await waitFor(() => release !== null, 'the group write did not reach the service');
      assert.equal(count(), 0, 'the pending group write clears its badge immediately');
      const rendered = page.value.captureRendered('agent-a');
      if (editedAfterCapture) {
        await page.render(state([edited]));
        assert.equal(count(), 1, 'the newly arrived fingerprint is unread');
      } else {
        await act(async () => page.value.acknowledgeRendered(rendered));
      }

      await act(async () => {
        release();
        release = null;
        assert.equal((await outcome).ok, false, 'the service refused the group write');
      });
      if (editedAfterCapture) {
        await act(async () => page.value.acknowledgeRendered(rendered));
      }
      await settle();
      assert.equal(count(), editedAfterCapture ? 1 : 0);
      await waitFor(() => stored()?.fingerprints[firstHash]?.read === true,
        'the independently confirmed fingerprint must be saved on retry', 240);
      assert.equal(stored().readRevision, 0);
      if (editedAfterCapture) {
        assert.equal(stored().fingerprints[editedHash].read, false,
          'a snapshot never confirms a new fingerprint for the same ID');
      }
    } finally {
      if (release) release();
      await page.close();
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
}
