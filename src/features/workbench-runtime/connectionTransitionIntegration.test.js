import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { encodeQuotedReply, parseQuotedReply } from '../../../shared/quoted_reply.js';
import { projectConversationState } from './conversationScopePolicy.js';
import { instanceActiveAgentStorageKey } from './instanceActiveAgentPolicy.js';
import { stableViewNamespace } from './connectionIdentityPolicy.js';
import { getChatRuntimeText } from '../chat-panel/chatRuntimeText.js';
import { createOfflineReadStorage } from '../offline-read/offlineReadStorage.js';
import { OFFLINE_READ_PREF_KEY } from '../offline-read/offlineReadPolicy.js';
import {
  conversationWarmRecord,
  createConversationWarmStorage,
} from './conversationWarmStorage.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { resetWorkbenchEventHubForTests } from './workbenchEvents.js';

const { Harness } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: `import React from 'react';
    import { useWorkbenchController } from './useWorkbenchController.js';
    import { useOfflineRead } from '../offline-read/useOfflineRead.js';
    function OfflineProbe({ controller }) {
      useOfflineRead(controller);
      return null;
    }
    export function Harness({ observe, presentActive = false, initialPresentedId = '', offlineRead = false }) {
      const controller = useWorkbenchController();
      observe(controller);
      React.useEffect(() => {
        if (initialPresentedId) controller.setPresentedAgentIds([initialPresentedId]);
      }, [initialPresentedId, controller.setPresentedAgentIds]);
      React.useEffect(() => {
        if (presentActive) controller.setPresentedAgentIds(
          controller.telegramActiveId ? [controller.telegramActiveId] : [],
        );
      }, [presentActive, controller.telegramActiveId, controller.setPresentedAgentIds]);
      return offlineRead ? React.createElement(OfflineProbe, { controller }) : null;
    }`,
});

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});
const chatRuntimeText = getChatRuntimeText('en');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

function queuedResultScope(form, connectionId = 'a', endpoint = 'https://a.invalid') {
  const generation = String(form?.get?.('session_context_generation') || '');
  return {
    connection_id: connectionId,
    connection_scope: fingerprintText(endpoint),
    agent_id: String(form?.get?.('agentId') || ''),
    session_id: String(form?.get?.('session_id') || ''),
    context_generation: /^\d+$/u.test(generation) ? Number(generation) : null,
    source_message_id: String(form?.get?.('source_message_id') || ''),
  };
}

function dispatchQueuedResult(detail) {
  globalThis.dispatchEvent(new globalThis.CustomEvent('hashi:queued-chat-result', { detail }));
}

async function environment({ selectConnection, agentsByConnection, systemByConnection, systemHandler, sessionsHandler, commandHandler, transcriptHandler, chatHandler,
  rebootOperationsHandler, rebootOperationHandler, previewHandler, catalogueHandler, commandsHandler, activityHandler, refreshMode, initialStorage = {}, initialSessionStorage = {},
  indexedDBFactory = new IDBFactory(), configDelayMs = 0, presentActive = false,
  initialPresentedId = '', offlineRead = false, connectionRegistryHandler, lifecycleHandler, cancelHandler,
  ingressConfirmationHandler, frontendFeedHandler } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.test/',
    pretendToBeVisual: true,
  });
  let controller;
  let activeConnection = 'a';
  let connectionEpoch = 1;
  const selectCalls = [];
  const rebootPollCalls = [];
  const previewCalls = [];
  const ingressConfirmationCalls = [];
  let configCalls = 0;
  let configCompleted = 0;
  let connectionRegistryCalls = 0;
  let projectLogRequests = 0;
  const connections = [
    { id: 'a', display_name: 'HASHI A', remote_url: 'https://a.invalid', enabled: true },
    { id: 'b', display_name: 'HASHI B', remote_url: 'https://b.invalid', enabled: true },
  ];
  const defaultAgents = [{ id: 'agent', name: 'agent', display_name: 'Agent', online: true, is_active: true, type: 'flex' }];
  const currentAgents = () => agentsByConnection?.[activeConnection] || defaultAgents;
  const fetchImpl = async (input, options) => {
    const url = new URL(input, dom.window.location.href);
    if (url.pathname.startsWith('/api/frontend/sessions/') && url.pathname.endsWith('/feed') && frontendFeedHandler) {
      return json(await frontendFeedHandler(url, activeConnection));
    }
    if (url.pathname === '/api/chat/ingress-confirmations') {
      const sessionId = url.searchParams.get('session_id') || '';
      ingressConfirmationCalls.push(sessionId);
      const result = ingressConfirmationHandler
        ? await ingressConfirmationHandler(sessionId, activeConnection, options)
        : { ok: true, session_id: sessionId, confirmations: [] };
      return result instanceof Response ? result : json(result);
    }
    if (/^\/api\/agents\/[^/]+\/requests\/[^/]+\/cancel$/u.test(url.pathname) && cancelHandler) {
      return cancelHandler(url, options, activeConnection);
    }
    if (/^\/api\/agents\/[^/]+\/requests\/[^/]+\/activity$/u.test(url.pathname) && activityHandler) {
      return activityHandler(url, options, activeConnection);
    }
    if (/^\/api\/agents\/[^/]+\/active$/u.test(url.pathname) && lifecycleHandler) {
      return lifecycleHandler(url, options, activeConnection);
    }
    if (url.pathname === '/api/chat' && chatHandler) {
      return chatHandler(options.body, options, activeConnection);
    }
    if (url.pathname === '/api/agents/agent/command' && commandHandler) {
      return json(await commandHandler(JSON.parse(options.body), activeConnection));
    }
    if (/^\/api\/hashi\/connections\/[^/]+\/select$/u.test(url.pathname)) {
      const id = url.pathname.split('/')[4];
      selectCalls.push(id);
      const result = selectConnection
        ? await selectConnection(id, { activeConnection, connections })
        : { online: true };
      if (result.commit !== false) {
        activeConnection = id;
        connectionEpoch += 1;
      }
      return json({
        ok: true,
        mode: 'connected',
        active_connection: activeConnection,
        connections,
        probe: { id, online: result.online === true, authenticated: result.online === true, status: result.online ? 200 : 0 },
      });
    }
    if (url.pathname === '/api/hashi/connections') {
      connectionRegistryCalls += 1;
      return json(connectionRegistryHandler
        ? await connectionRegistryHandler({ activeConnection, connections })
        : { ok: true });
    }
    if (url.pathname === '/api/config') {
      configCalls += 1;
      if (configDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, configDelayMs));
      configCompleted += 1;
      return json({
        bridgeMode: 'remote-gateway',
        bridgeUApi: connections.find(item => item.id === activeConnection)?.remote_url || '',
        agents: currentAgents(),
        hashi: { mode: 'connected', active_connection: activeConnection, connections,
          authorization_namespace: `auth-${activeConnection}`,
          authenticated_instance_id: `instance-${activeConnection}`,
          connection_epoch: connectionEpoch },
      });
    }
    if (url.pathname === '/api/runtime-summary') return json({
      agents: currentAgents(),
      hashi: { mode: 'connected', active_connection: activeConnection, connections },
    });
    if (url.pathname === '/api/system') {
      if (systemHandler) {
        const extra = await systemHandler(activeConnection);
        return json({ bridge: { online: true, status: 'online' }, ...(extra || {}) });
      }
      return json({
        bridge: { online: true, status: 'online' },
        ...(systemByConnection?.[activeConnection] || {}),
      });
    }
    if (url.pathname === '/api/sessions') {
      if (sessionsHandler) return json(await sessionsHandler(activeConnection));
      return json({
        sessions: Object.fromEntries(currentAgents().map((agent) => [
          agent.id,
          { session_id: `session-${activeConnection}-${agent.id}` },
        ])),
      });
    }
    if (url.pathname === '/api/backends/catalogue') {
      const connectionId = activeConnection;
      const epoch = connectionEpoch;
      const payload = catalogueHandler
        ? await catalogueHandler(connectionId, epoch)
        : { ok: true, backends: {} };
      return json({
        ...payload,
        workbench_scope: payload?.workbench_scope || {
          bridge_mode: 'remote-gateway',
          connection_id: connectionId,
          remote_url: connections.find(item => item.id === connectionId)?.remote_url || '',
          authorization_namespace: `auth-${connectionId}`,
          authenticated_instance_id: `instance-${connectionId}`,
          schema_generation: 1,
          connection_epoch: epoch,
        },
      });
    }
    if (url.pathname === '/api/conversation-previews') {
      const mode = url.searchParams.get('mode');
      previewCalls.push(mode);
      return json(previewHandler ? await previewHandler(mode, activeConnection) : {
        ok: true, previews: {}, refresh: { refreshing: false, pending: 0 },
      });
    }
    if (url.pathname === '/api/conversation-previews/cancel') return json({ ok: true });
    if (url.pathname === '/api/project-log/list') {
      projectLogRequests += 1;
      return json({ projects: [{ name: 'not-a-conversation' }] });
    }
    if (url.pathname === '/api/project-log') {
      projectLogRequests += 1;
      return json({ entries: [{
        agent: 'agent',
        direction: 'inbound',
        text: 'PROJECT LOG MUST NOT APPEAR IN CHAT',
        project: 'not-a-conversation',
      }] });
    }
    if (url.pathname.endsWith('/commands')) {
      return json(commandsHandler ? await commandsHandler(activeConnection) : { commands: [] });
    }
    if (url.pathname.startsWith('/api/transcript/') && transcriptHandler) {
      const result = await transcriptHandler(url, activeConnection);
      return result instanceof Response ? result : json(result);
    }
    if (url.pathname.startsWith('/api/transcript/')) return json({
      ok: true,
      messages: [],
      offset: 0,
      session_id: `session-${activeConnection}`,
      context_generation: 1,
      requests: [],
      activity_replay_complete: true,
    });
    if (url.pathname === '/api/chat/unread-state/sync') return json({ schema_version: 1, committed: true, revision: 1, scopes: [] });
    if (url.pathname.startsWith('/api/runtime/reboot/operations/')) {
      if (rebootOperationHandler) return json(await rebootOperationHandler(url, activeConnection));
      const operations=rebootOperationsHandler
        ? await rebootOperationsHandler(url.searchParams.get('connection_id')) : [];
      const operation=operations.find(item=>item.operation_id===url.pathname.split('/').at(-1));
      return operation ? json({ok:true,operation}) : json({ok:false,error:'not found'},404);
    }
    if (url.pathname === '/api/runtime/reboot/operations') {
      const connectionId = url.searchParams.get('connection_id');
      rebootPollCalls.push(connectionId);
      return json({ ok: true, operations: rebootOperationsHandler
        ? await rebootOperationsHandler(connectionId) : [] });
    }
    return json({ ok: true });
  };
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    location: dom.window.location,
    localStorage: dom.window.localStorage,
    indexedDB: indexedDBFactory,
    fetch: fetchImpl,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    addEventListener: dom.window.addEventListener.bind(dom.window),
    removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window),
    CustomEvent: dom.window.CustomEvent,
  };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  for (const [key, value] of Object.entries(initialSessionStorage)) dom.window.sessionStorage.setItem(key, value);
  for (const [key, value] of Object.entries(initialStorage)) {
    dom.window.localStorage.setItem(key, value);
  }
  if (refreshMode) dom.window.localStorage.setItem('workbench-refresh-mode', refreshMode);
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => {
    root.render(React.createElement(Harness, {
      observe: (value) => { controller = value; },
      presentActive,
      initialPresentedId,
      offlineRead,
    }));
    await tick();
    await tick();
  });
  for (let index = 0; index < 40 && !controller?.hashi?.active_connection; index += 1) {
    await act(async () => tick());
  }
  return {
    get controller() { return controller; },
    get projectLogRequests() { return projectLogRequests; },
    get configCalls() { return configCalls; },
    get configCompleted() { return configCompleted; },
    get connectionRegistryCalls() { return connectionRegistryCalls; },
    document: dom.window.document,
    previewCalls,
    ingressConfirmationCalls,
    rebootPollCalls,
    selectCalls,
    storage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage,
    setServerActiveConnection(id) {
      activeConnection = id;
      connectionEpoch += 1;
    },
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}


for (const mode of ['normal', 'high']) test(`an idle hidden ${mode} conversation discovers an external final promptly`, { timeout: 12000 }, async () => {
  const originalNow = Date.now; let timeShift = 0;
  Date.now = () => originalNow() + timeShift;
  let available = false, emptyPolls = 0, totalPolls = 0;
  const identity = {session_id:'session-a-agent',context_generation:1};
  let page;
  try {
    page = await environment({ refreshMode:mode, presentActive:true, initialPresentedId:'agent',
      initialStorage:{'workbench-layout':'telegram'},
      transcriptHandler:async url => {
        if (url.pathname.endsWith('/poll')) { totalPolls++; if (!available) emptyPolls++; }
        return {ok:true,...identity,offset:available?1:0,message_cursor:available?1:0,
          messages:available?[{role:'assistant',text:'Externally arrived while idle',message_ref:'external-idle-final',
            ...identity,revision:1}]:[],requests:[],history_complete:true,activity_replay_complete:true};
      },
    });
    for(let i=0;i<40&&!page.controller.stateMap.agent?.hasTranscriptSnapshot;i++) await act(async()=>tick());
    assert.equal(page.controller.stateMap.agent.hasTranscriptSnapshot,true);
    Object.defineProperty(page.document,'visibilityState',{configurable:true,value:'hidden'});
    await act(async()=>page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange')));
    // Pass the original idle deadline, then leave a genuine empty read to set its next one.
    timeShift = 1_000_000;
    for(let i=0;i<140&&!emptyPolls;i++) await act(async()=>new Promise(resolve=>setTimeout(resolve,20)));
    assert.ok(emptyPolls>0,'The receiving conversation must actually have reached idle polling');
    available = true; const arrivedAt = originalNow(); const before = totalPolls;
    const received=()=>page.controller.stateMap.agent.messages.filter(message=>message.content==='Externally arrived while idle');
    // Measure the promised five seconds, rather than 175 loop ticks (~3.5s on Linux).
    while(originalNow()-arrivedAt<5000&&!received().length) {
      await act(async()=>new Promise(resolve=>setTimeout(resolve,20)));
    }
    assert.equal(received().length,1,'An unknown external arrival cannot wait for the old quiet-page backoff');
    assert.ok(originalNow()-arrivedAt<=5000,'Delivery must meet the five-second reception acceptance bound');
    assert.equal(page.document.visibilityState,'hidden');
    assert.ok(totalPolls-before<=4,'Idle discovery must remain single-cadence work');
    assert.equal(page.controller.unreadByAgent.agent.count,1,'Hidden reception does not mark the answer read');
  } finally {
    try { await page?.close(); } finally { Date.now=originalNow; }
  }
});

test('a hidden controller receives a durable final through its frontend feed before foreground return', { timeout: 10000 }, async () => {
  const identity = { session_id: 'session-a-agent', context_generation: 1,
    request_id: 'background-feed-request', run_id: 'background-feed-run' };
  let available = false;
  const reads = [];
  const event = { type: 'hashi.frontend-event', version: 2, event_id: 'background-feed-final',
    message_id: 'background-feed-message', ...identity, sequence: 7,
    durability: 'durable', epoch: null, ephemeral_sequence: null, audience: 'user',
    visibility: 'public', interface_kind: 'message', semantic_kind: 'final',
    presentation_channel: 'final', content_blocks: [{ type: 'text', text: 'Background durable answer', format: 'markdown' }],
    created_at: '2026-11-02T00:00:00Z' };
  const page = await environment({
    refreshMode: 'high', presentActive: true, initialPresentedId: 'agent',
    transcriptHandler: async () => ({ ok: true, ...identity, offset: 1, message_cursor: 1,
      messages: [], requests: [], history_complete: true, activity_replay_complete: true }),
    chatHandler: async () => json({ ok: true, ...identity }),
    frontendFeedHandler: async url => {
      reads.push(Number(url.searchParams.get('after_durable_sequence')));
      return { ok: true, connector_id: 'backend_api', endpoint_id: 'ep_aaaaaaaaaaaaaaaaaaaaaaaa',
        session_id: identity.session_id, durable_events: available ? [event] : [],
        durable_watermark: available ? 7 : 0, has_more: false,
        ephemeral_events: [], ephemeral_epoch: 1, ephemeral_watermark: 0, ephemeral_available: true };
    },
  });
  try {
    for (let i = 0; i < 40 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; i++) {
      await act(async () => tick());
    }
    Object.defineProperty(page.document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => {
      page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
      await page.controller.sendMessage(page.controller.agents[0], 'Synthetic feed test', [], []);
      await tick();
    });
    available = true;
    const received = () => page.controller.stateMap.agent.messages
      .filter(message => message.content === 'Background durable answer');
    for (let i = 0; i < 200 && received().length === 0; i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
    }
    assert.equal(page.document.visibilityState, 'hidden');
    assert.equal(received().length, 1, 'The actual answer feed must deliver the final while hidden: '
      + JSON.stringify({ reads, records: page.controller.stateMap.agent.requestPresentations,
        messages: page.controller.stateMap.agent.messages.map(message => ({ content: message.content, kind: message.kind })) }));
    assert.equal(page.controller.stateMap.agent.requestPresentations[identity.request_id].phase, 'complete');
    assert.ok(reads.length >= 1);
    Object.defineProperty(page.document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
      await tick(); await tick();
    });
    assert.equal(received().length, 1, 'Foreground reconciliation cannot duplicate the final');
  } finally {
    await page.close();
  }
});

test('a foreground wake refreshes the conversation on screen and leaves the background ones due later', { timeout: 12000 }, async () => {
  const ids = ['agent', 'second', 'third'];
  const reads = [];
  const page = await environment({
    refreshMode: 'normal', presentActive: true, initialPresentedId: 'agent',
    initialStorage: { 'workbench-layout': 'telegram' },
    agentsByConnection: { a: ids.map(id => ({
      id, name: id, display_name: id, online: true, is_active: true, type: 'flex',
    })) },
    transcriptHandler: async url => {
      const id = decodeURIComponent(url.pathname.split('/')[3]);
      reads.push(id);
      return { ok: true, session_id: `session-a-${id}`, context_generation: 1,
        offset: 0, message_cursor: 0, messages: [], requests: [],
        history_complete: true, activity_replay_complete: true };
    },
  });
  const change = state => {
    Object.defineProperty(page.document, 'visibilityState', { configurable: true, value: state });
    page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
  };
  try {
    for (const id of [...ids, 'agent']) {
      await act(async () => { page.controller.setTelegramActiveId(id); await tick(); });
      for (let i = 0; i < 100 && !page.controller.stateMap[id]?.hasTranscriptSnapshot; i++) {
        await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
      }
      assert.ok(page.controller.stateMap[id]?.hasTranscriptSnapshot, `loaded conversation: ${id}`);
    }
    await act(async () => { change('hidden'); await tick(); await tick(); });
    const before = reads.length;
    await act(async () => { change('visible'); await tick(); await tick(); });
    for (let i = 0; i < 40 && reads.length === before; i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    }
    const woken = [...new Set(reads.slice(before))];
    assert.deepEqual(woken, ['agent'],
      `the wake redraws the on-screen conversation and leaves the background ones to their own schedule: ${JSON.stringify({ before, reads })}`);
  } finally {
    await page.close();
  }
});

test('an SSE reopen and an upstream resume refresh only the conversation on screen', { timeout: 15000 }, async () => {
  const ids = ['agent', 'second', 'third'];
  const reads = [];
  const sources = [];
  const previousEventSource = globalThis.EventSource;
  class FakeEventSource extends EventTarget {
    constructor(url) { super(); this.url = url; this.readyState = 0; this.closed = false; sources.push(this); }
    close() { this.closed = true; this.readyState = 2; }
  }
  globalThis.EventSource = FakeEventSource;
  let page;
  const waitUntil = async (predicate, label) => {
    for (let i = 0; i < 300 && !predicate(); i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    }
    assert.ok(predicate(), label);
  };
  try {
    page = await environment({
      refreshMode: 'normal', presentActive: true, initialPresentedId: 'agent',
      initialStorage: { 'workbench-layout': 'telegram' },
      agentsByConnection: { a: ids.map(id => ({
        id, name: id, display_name: id, online: true, is_active: true, type: 'flex',
      })) },
      transcriptHandler: async url => {
        const id = decodeURIComponent(url.pathname.split('/')[3]);
        reads.push(id);
        return { ok: true, session_id: `session-a-${id}`, context_generation: 1,
          offset: 0, message_cursor: 0, messages: [], requests: [],
          history_complete: true, activity_replay_complete: true };
      },
    });
    for (const id of [...ids, 'agent']) {
      await act(async () => { page.controller.setTelegramActiveId(id); await tick(); });
      for (let i = 0; i < 100 && !page.controller.stateMap[id]?.hasTranscriptSnapshot; i++) {
        await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
      }
      assert.ok(page.controller.stateMap[id]?.hasTranscriptSnapshot, `loaded conversation: ${id}`);
    }
    await waitUntil(() => sources.length === 1, 'the events hub opened a stream');
    sources[0].readyState = 1;
    sources[0].dispatchEvent(new Event('open'));
    await act(async () => { await tick(); });

    const beforeResume = reads.length;
    sources[0].dispatchEvent(new MessageEvent('hashi.sse_state', {
      data: JSON.stringify({ type: 'hashi.sse_state', state: 'connected', resumed: true }),
    }));
    for (let i = 0; i < 60 && reads.length === beforeResume; i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    }
    const resumed = [...new Set(reads.slice(beforeResume))];
    assert.ok(resumed.includes('agent'),
      `an upstream resume redraws the on-screen conversation: ${JSON.stringify(resumed)}`);
    assert.deepEqual(resumed.filter(id => id !== 'agent'), [],
      `an upstream resume leaves the background conversations to their own schedule: ${JSON.stringify(resumed)}`);

    const beforeReopen = reads.length;
    sources[0].readyState = 2;
    sources[0].dispatchEvent(new Event('error'));
    await waitUntil(() => sources.length === 2, 'the events hub reopened its stream');
    sources[1].readyState = 1;
    sources[1].dispatchEvent(new Event('open'));
    for (let i = 0; i < 80; i++) await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    const reopened = [...new Set(reads.slice(beforeReopen))];
    assert.deepEqual(reopened.filter(id => id !== 'agent'), [],
      `a reconnected stream redraws only the on-screen conversation: ${JSON.stringify(reopened)}`);
  } finally {
    await page?.close();
    resetWorkbenchEventHubForTests();
    if (previousEventSource === undefined) delete globalThis.EventSource;
    else globalThis.EventSource = previousEventSource;
  }
});

test('a long sleep refreshes the conversation on screen and staggers the overdue ones', { timeout: 20000 }, async () => {
  const ids = ['agent', 'second', 'third'];
  const reads = [];
  const originalNow = Date.now;
  let timeShift = 0;
  Date.now = () => originalNow() + timeShift;
  let page;
  try {
    page = await environment({
      refreshMode: 'normal', presentActive: true, initialPresentedId: 'agent',
      initialStorage: { 'workbench-layout': 'telegram' },
      agentsByConnection: { a: ids.map(id => ({
        id, name: id, display_name: id, online: true, is_active: true, type: 'flex',
      })) },
      transcriptHandler: async url => {
        const id = decodeURIComponent(url.pathname.split('/')[3]);
        reads.push(id);
        return { ok: true, session_id: `session-a-${id}`, context_generation: 1,
          offset: 0, message_cursor: 0, messages: [], requests: [],
          history_complete: true, activity_replay_complete: true };
      },
    });
    for (const id of [...ids, 'agent']) {
      await act(async () => { page.controller.setTelegramActiveId(id); await tick(); });
      for (let i = 0; i < 100 && !page.controller.stateMap[id]?.hasTranscriptSnapshot; i++) {
        await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
      }
      assert.ok(page.controller.stateMap[id]?.hasTranscriptSnapshot, `loaded conversation: ${id}`);
    }
    const change = state => {
      Object.defineProperty(page.document, 'visibilityState', { configurable: true, value: state });
      page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
    };
    await act(async () => { change('hidden'); await tick(); await tick(); });
    // The phone slept through several background intervals: every recorded due
    // time is in the past when the screen comes back.
    timeShift = 300_000;
    const before = reads.length;
    await act(async () => { change('visible'); await tick(); await tick(); });
    for (let i = 0; i < 80 && reads.length === before; i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    }
    const woken = [...new Set(reads.slice(before))];
    assert.ok(woken.includes('agent'),
      `a long sleep redraws the conversation on screen: ${JSON.stringify({ before, reads })}`);
    assert.deepEqual(woken.filter(id => id !== 'agent'), [],
      `overdue background conversations wait for their own slot: ${JSON.stringify({ before, reads })}`);
  } finally {
    Date.now = originalNow;
    await page?.close();
  }
});
test('a non-JSON 404 activity read is read once, never polled forever', { timeout: 12000 }, async () => {
  const identity = { session_id: 'session-a-agent', context_generation: 1 };
  const requestId = 'req-missing-404';
  const originalNow = Date.now;
  let timeShift = 0;
  let activityReads = 0;
  Date.now = () => originalNow() + timeShift;
  let page;
  try {
    page = await environment({
      refreshMode: 'normal', presentActive: true, initialPresentedId: 'agent',
      initialStorage: { 'workbench-layout': 'telegram' },
      transcriptHandler: async () => ({ ok: true, ...identity, offset: 0, message_cursor: 0,
        messages: [],
        requests: [{ request_id: requestId, run_id: 'run-missing-404', state: 'running',
          ...identity, sequence: 0, started_at: '2026-12-04T00:00:00Z' }],
        history_complete: true, activity_replay_complete: true }),
      activityHandler: async () => {
        activityReads += 1;
        // The proxy preserves the upstream status and the content type.
        return new Response('<html><body>404 Not Found</body></html>', {
          status: 404, headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    });
    for (let i = 0; i < 200 && activityReads === 0; i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
    }
    assert.equal(activityReads, 1, 'the missing activity is read once');
    const record = page.controller.stateMap.agent.requestPresentations[requestId];
    assert.equal(record.activityUnavailable, true, 'a 404 is permanent, not a retryable failure');
    assert.equal(record.projectionUnavailable, true);
    timeShift = 10_000;
    Object.defineProperty(page.document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => {
      page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
      await tick();
    });
    Object.defineProperty(page.document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
      await tick(); await tick();
    });
    for (let i = 0; i < 60; i++) await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    assert.equal(activityReads, 1, 'a request id the server does not know is never asked for again');
  } finally {
    Date.now = originalNow;
    await page?.close();
  }
});

test('a queued result received before queue registration is reconciled once', async () => {
  let scope;
  const queueId = 'queue-before-registration';
  const page = await environment({
    transcriptHandler: async (url) => ({
      ok: true,
      messages: [],
      offset: 0,
      session_id: url.searchParams.get('session_id') || 'session-a',
      context_generation: 1,
      requests: [],
      activity_replay_complete: true,
    }),
    chatHandler: async (form) => {
      scope = queuedResultScope(form);
      dispatchQueuedResult({
        queue_id: queueId,
        scope,
        status: 202,
        ok: true,
        delivery: { ok: true, request_id: 'request-before-registration' },
      });
      dispatchQueuedResult({
        queue_id: queueId,
        scope,
        status: 409,
        ok: false,
        delivery: { ok: false, accepted: false, error_code: 'message_freshness_unsupported' },
      });
      return json({ ok: true, queued: true, queue_id: queueId, request_ids: [] }, 202);
    },
  });
  try {
    for (let index = 0; index < 80 && !page.controller.stateMap.agent?.sessionId; index += 1) {
      await act(async () => tick());
    }
    await act(async () => {
      await page.controller.sendMessage(page.controller.agents[0], 'early queued result', [], []);
      await tick();
    });
    let optimistic = page.controller.stateMap.agent.messages.find(
      message => message.optimistic && message.content === 'early queued result',
    );
    assert.equal(optimistic.deliveryState, 'accepted');
    assert.equal(optimistic.requestId, 'request-before-registration');

    await act(async () => {
      dispatchQueuedResult({
        queue_id: queueId,
        scope,
        status: 409,
        ok: false,
        delivery: { ok: false, accepted: false, error_code: 'message_freshness_unsupported' },
      });
      await tick();
    });
    optimistic = page.controller.stateMap.agent.messages.find(
      message => message.optimistic && message.content === 'early queued result',
    );
    assert.equal(optimistic.deliveryState, 'accepted', 'a duplicate result must not be applied twice');
  } finally {
    await page.close();
  }
});

test('a queued result received after registration is applied once', async () => {
  let scope;
  const queueId = 'queue-after-registration';
  const page = await environment({
    transcriptHandler: async (url) => ({
      ok: true,
      messages: [],
      offset: 0,
      session_id: url.searchParams.get('session_id') || 'session-a',
      context_generation: 1,
      requests: [],
      activity_replay_complete: true,
    }),
    chatHandler: async (form) => {
      scope = queuedResultScope(form);
      return json({ ok: true, queued: true, queue_id: queueId, request_ids: [] }, 202);
    },
  });
  try {
    for (let index = 0; index < 80 && !page.controller.stateMap.agent?.sessionId; index += 1) {
      await act(async () => tick());
    }
    await act(async () => {
      await page.controller.sendMessage(page.controller.agents[0], 'late queued result', [], []);
      await tick();
    });
    let optimistic = page.controller.stateMap.agent.messages.find(
      message => message.optimistic && message.content === 'late queued result',
    );
    assert.equal(optimistic.deliveryState, 'queued');

    await act(async () => {
      dispatchQueuedResult({
        queue_id: queueId,
        scope: { ...scope, session_id: 'another-session' },
        status: 409,
        ok: false,
        delivery: { ok: false, accepted: false, error_code: 'message_freshness_unsupported' },
      });
      await tick();
    });
    optimistic = page.controller.stateMap.agent.messages.find(
      message => message.optimistic && message.content === 'late queued result',
    );
    assert.equal(optimistic.deliveryState, 'queued',
      'the same queue id from another Session scope must not settle this message');

    await act(async () => {
      dispatchQueuedResult({
        queue_id: queueId,
        scope,
        status: 202,
        ok: true,
        delivery: { ok: true, request_id: 'request-after-registration' },
      });
      await tick();
      dispatchQueuedResult({
        queue_id: queueId,
        scope,
        status: 409,
        ok: false,
        delivery: { ok: false, accepted: false, error_code: 'message_freshness_unsupported' },
      });
      await tick();
    });

    optimistic = page.controller.stateMap.agent.messages.find(
      message => message.optimistic && message.content === 'late queued result',
    );
    assert.equal(optimistic.deliveryState, 'accepted');
    assert.equal(optimistic.requestId, 'request-after-registration');
  } finally {
    await page.close();
  }
});

test('a queued uncertain result settles its original inactive Session', async () => {
  let scope;
  const queueId = 'queue-inactive-session';
  const page = await environment({
    transcriptHandler: async (url) => ({
      ok: true,
      messages: [],
      offset: 0,
      session_id: url.searchParams.get('session_id') || 'session-a',
      context_generation: 1,
      requests: [],
      activity_replay_complete: true,
    }),
    chatHandler: async (form) => {
      scope = queuedResultScope(form);
      return json({ ok: true, queued: true, queue_id: queueId, request_ids: [] }, 202);
    },
    agentsByConnection: { a: [{ id: 'agent', name: 'agent', display_name: 'Agent', online: true,
      is_active: true, type: 'flex', agent_lifecycle_id: 'c'.repeat(32) }] },
  });
  try {
    for (let index = 0; index < 80 && !page.controller.stateMap.agent?.sessionId; index += 1) {
      await act(async () => tick());
    }
    await act(async () => {
      await page.controller.sendMessage(page.controller.agents[0], 'queued in session A', [], []);
      await page.controller.selectConversationSession('agent', 'session-b');
    });
    assert.equal(page.controller.stateMap.agent.sessionId, 'session-b');
    assert.deepEqual(page.controller.selectedSessions.agent,
      { sessionId: 'session-b', lifecycle: 'c'.repeat(32), confirmed: true },
      'the offline cache receives the confirmed pick with the creation it belongs to');

    await act(async () => {
      dispatchQueuedResult({
        queue_id: queueId,
        scope,
        status: 0,
        ok: false,
        delivery: {
          ok: false,
          accepted: null,
          outcome_known: false,
          error_code: 'queued_chat_connection_changed',
        },
      });
      await tick();
    });
    assert.equal(page.controller.stateMap.agent.sessionId, 'session-b',
      'an old result must not write into the active Session');

    await act(async () => page.controller.selectConversationSession('agent', 'session-a'));
    const optimistic = page.controller.stateMap.agent.messages.find(
      message => message.optimistic && message.content === 'queued in session A',
    );
    assert.equal(optimistic.deliveryState, 'failed',
      'the original Session must show an uncertain outcome instead of an endless queued state');
  } finally {
    await page.close();
  }
});

test('switching to a conversation immediately discovers a confirmation created in another browser', { timeout: 30000 }, async () => {
  const agents = [
    { id: 'agent-a', name: 'agent-a', display_name: 'Agent A', online: true, is_active: true, type: 'flex' },
    { id: 'agent-b', name: 'agent-b', display_name: 'Agent B', online: true, is_active: true, type: 'flex' },
  ];
  let externalCreated = false;
  let agentBSessionId = '';
  const page = await environment({
    agentsByConnection: { a: agents },
    refreshMode: 'normal',
    transcriptHandler: async (url, connectionId) => {
      const agentId = url.pathname.split('/')[3];
      return {
        ok: true,
        messages: [],
        offset: 0,
        session_id: `session-${connectionId}-${agentId}`,
        context_generation: 1,
        requests: [],
        activity_replay_complete: true,
      };
    },
    ingressConfirmationHandler: async (sessionId) => ({
      ok: true,
      session_id: sessionId,
      confirmations: externalCreated && sessionId === agentBSessionId ? [{
        confirmation_id: 'external-confirmation',
        session_id: sessionId,
        state: 'awaiting_confirmation',
        reason: 'stale',
        message_kind: 'frontend_message',
        display_metadata: { text: 'Created in another browser' },
      }] : [],
    }),
  });
  try {
    await act(async () => {
      page.controller.setPresentedAgentIds(['agent-b']);
      await tick();
    });
    for (let index = 0; index < 80 && !page.controller.stateMap['agent-b']?.sessionId; index += 1) {
      await act(async () => tick());
    }
    agentBSessionId = page.controller.stateMap['agent-b']?.sessionId || '';
    for (let index = 0; index < 80
        && !page.ingressConfirmationCalls.includes(agentBSessionId); index += 1) {
      await act(async () => tick());
    }
    assert.ok(agentBSessionId && page.ingressConfirmationCalls.includes(agentBSessionId),
      'the background pass establishes the old empty projection');
    externalCreated = true;
    const callsBeforeSwitch = page.ingressConfirmationCalls
      .filter(sessionId => sessionId === agentBSessionId).length;

    await act(async () => {
      page.controller.setTelegramActiveId('agent-b');
      await tick();
    });
    for (let index = 0; index < 40
        && !(page.controller.stateMap['agent-b']?.ingressConfirmations || [])
          .some(item => item.id === 'external-confirmation'); index += 1) {
      await act(async () => tick());
    }

    assert.ok(page.ingressConfirmationCalls
      .filter(sessionId => sessionId === agentBSessionId).length > callsBeforeSwitch,
    'foreground activation must bypass the 60/180-second background interval');
    assert.ok((page.controller.stateMap['agent-b']?.ingressConfirmations || [])
      .some(item => item.id === 'external-confirmation'));
  } finally {
    await page.close();
  }
});

test('ingress-confirmations 409 halts stale polling, triggers one connection resync, and resumes on the new scope', async () => {
  const requests = [];
  const page = await environment({
    refreshMode: 'high',
    presentActive: true,
    initialPresentedId: 'agent',
    transcriptHandler: async (_url, activeConnection) => ({
      messages: [],
      offset: 0,
      session_id: `session-${activeConnection}-agent`,
      context_generation: 1,
      requests: [],
      activity_replay_complete: true,
    }),
    ingressConfirmationHandler: async (sessionId, activeConnection, options) => {
      const requestedConnection = new Headers(options?.headers).get('x-workbench-connection-id') || '';
      const status = requestedConnection && requestedConnection !== activeConnection ? 409 : 200;
      requests.push({ sessionId, requestedConnection, activeConnection, status });
      if (status === 409) {
        return json({ ok: false, error_code: 'hashi_connection_changed' }, 409);
      }
      return json({ ok: true, session_id: sessionId, confirmations: [] }, 200);
    },
  });
  try {
    for (let index = 0; index < 80
        && !requests.some(item => item.requestedConnection === 'a' && item.status === 200); index += 1) {
      await act(async () => tick());
    }
    assert.ok(requests.some(item => item.requestedConnection === 'a' && item.status === 200),
      'initial ingress-confirmations poll succeeds on connection a');

    const configCallsBeforeSwitch = page.configCalls;
    page.setServerActiveConnection('b');
    await act(async () => {
      globalThis.dispatchEvent(new globalThis.window.Event('online'));
      await tick();
    });

    for (let index = 0; index < 120
        && !requests.some(item => item.requestedConnection === 'b' && item.status === 200); index += 1) {
      await act(async () => tick());
    }

    const conflictRequests = requests.filter(item => item.status === 409);
    assert.equal(conflictRequests.length, 1,
      'stale connection polling must stop after a single 409 instead of looping');
    assert.ok(page.configCalls > configCallsBeforeSwitch,
      '409 must trigger connection/scope resync via /api/config');
    assert.equal(page.controller.hashi.active_connection, 'b',
      'controller must adopt the resynced active connection');
    assert.ok(requests.some(item => item.requestedConnection === 'b' && item.sessionId === 'session-b-agent' && item.status === 200),
      'ingress-confirmations polling must resume cleanly on the new valid connection');
  } finally {
    await page.close();
  }
});

test('persistent ingress-confirmations 409 stays halted and deduplicates scope resync without looping', async () => {
  const requests = [];
  const page = await environment({
    refreshMode: 'high',
    presentActive: true,
    initialPresentedId: 'agent',
    transcriptHandler: async (_url, activeConnection) => ({
      messages: [],
      offset: 0,
      session_id: `session-${activeConnection}-agent`,
      context_generation: 1,
      requests: [],
      activity_replay_complete: true,
    }),
    ingressConfirmationHandler: async (sessionId, activeConnection, options) => {
      const requestedConnection = new Headers(options?.headers).get('x-workbench-connection-id') || '';
      requests.push({ sessionId, requestedConnection, activeConnection, status: 409 });
      return json({ ok: false, error_code: 'hashi_connection_changed' }, 409);
    },
  });
  try {
    for (let index = 0; index < 80 && requests.length === 0; index += 1) {
      await act(async () => tick());
    }
    assert.equal(requests.length, 1, 'initial poll observes the 409 mismatch');
    for (let index = 0; index < 40 && page.configCalls < 2; index += 1) {
      await act(async () => tick());
    }
    const configCallsAfterResync = page.configCalls;
    assert.equal(configCallsAfterResync, 2,
      'a 409 mismatch triggers exactly one deduplicated /api/config resync');

    await act(async () => {
      globalThis.dispatchEvent(new globalThis.window.Event('online'));
      globalThis.dispatchEvent(new globalThis.window.Event('online'));
      await new Promise((resolve) => setTimeout(resolve, 250));
    });

    assert.equal(requests.length, 1,
      'halted poller must never hammer 409 on reconnect or subsequent ticks');
    assert.equal(page.configCalls, configCallsAfterResync,
      'unresolved 409 must not trigger a /api/config resync storm');
  } finally {
    await page.close();
  }
});

test('late lifecycle responses stay bound to their captured connection and operation', async () => {
  const pending = { a: deferred(), b: deferred() };
  const requests = [];
  const page = await environment({
    lifecycleHandler: async (_url, options, activeConnection) => {
      requests.push({
        activeConnection,
        headers: Object.fromEntries(new Headers(options.headers).entries()),
        body: JSON.parse(options.body),
      });
      return pending[activeConnection].promise;
    },
  });
  try {
    let operationA;
    await act(async () => {
      operationA = page.controller.toggleAgentActive('agent', false);
      await tick();
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].activeConnection, 'a');
    assert.equal(requests[0].headers['x-workbench-connection-id'], 'a');
    assert.equal(requests[0].body.invocation_scope.authenticated_instance_id, 'instance-a');

    await act(async () => { assert.equal(await page.controller.selectHashiConnection('b'), true); });
    let operationB;
    await act(async () => {
      operationB = page.controller.toggleAgentActive('agent', false);
      await tick();
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[1].activeConnection, 'b');
    assert.equal(requests[1].headers['x-workbench-connection-id'], 'b');
    assert.equal(requests[1].body.invocation_scope.authorization_namespace, 'auth-b');
    const bOperationId = page.controller.agentLifecycle.get('agent')?.operationId;

    await act(async () => {
      pending.a.resolve(json({ ok: false, error_code: 'late-a' }, 502));
      await operationA;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('agent')?.pending, true);
    assert.equal(page.controller.agentLifecycle.get('agent')?.operationId, bOperationId,
      'late A failure must not clear or replace B pending UI');

    await act(async () => {
      pending.b.resolve(json({
        ok: true,
        agent: { id: 'agent', is_active: false, online: false, status: 'inactive' },
      }));
      await operationB;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('agent')?.pending, undefined);
    assert.equal(page.controller.agentLifecycle.get('agent')?.error, undefined);
  } finally {
    pending.a.resolve(json({ ok: false }, 500));
    pending.b.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('lifecycle operations on different Agents of the same connection are not serialized (F10/F21)', async () => {
  const pending = { alice: deferred(), bob: deferred() };
  const requests = [];
  const page = await environment({
    lifecycleHandler: async (_url, options, activeConnection) => {
      const agentId = String(_url).split('/agents/')[1]?.split('/')[0];
      requests.push({ agentId, activeConnection });
      return pending[agentId].promise;
    },
  });
  try {
    let aliceOp;
    await act(async () => {
      aliceOp = page.controller.toggleAgentActive('alice', false);
      await tick();
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].agentId, 'alice');

    let bobOp;
    await act(async () => {
      bobOp = page.controller.toggleAgentActive('bob', false);
      await tick();
    });
    assert.equal(requests.length, 2, 'a different Agent must not be rejected while another is pending');
    assert.equal(requests[1].agentId, 'bob');
    assert.equal(page.controller.agentLifecycle.get('bob')?.pending, true);
    assert.equal(page.controller.agentLifecycle.get('alice')?.pending, true,
      'Alice must remain pending while Bob is also pending');

    await act(async () => {
      pending.bob.resolve(json({ ok: true, agent: { id: 'bob', is_active: false, online: false, status: 'inactive' } }));
      await bobOp;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('bob'), undefined,
      'Bob finishing clears only his own lifecycle entry');
    assert.equal(page.controller.agentLifecycle.get('alice')?.pending, true,
      'Alice stays pending after Bob completes first');

    await act(async () => {
      pending.alice.resolve(json({ ok: true, agent: { id: 'alice', is_active: false, online: false, status: 'inactive' } }));
      await aliceOp;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('alice'), undefined,
      'late Alice completion must not resurrect pending UI after Bob finished');
  } finally {
    pending.alice.resolve(json({ ok: false }, 500));
    pending.bob.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('Alice completing first leaves Bob pending and preserves his final state (P1-01/C,H)', async () => {
  const pending = { alice: deferred(), bob: deferred() };
  const page = await environment({
    lifecycleHandler: async (_url) => {
      const agentId = String(_url).split('/agents/')[1]?.split('/')[0];
      return pending[agentId].promise;
    },
  });
  try {
    let aliceOp;
    let bobOp;
    await act(async () => {
      aliceOp = page.controller.toggleAgentActive('alice', false);
      await tick();
    });
    await act(async () => {
      bobOp = page.controller.toggleAgentActive('bob', false);
      await tick();
    });

    await act(async () => {
      pending.alice.resolve(json({ ok: true, agent: { id: 'alice', is_active: false, online: false, status: 'inactive' } }));
      await aliceOp;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('alice'), undefined);
    assert.equal(page.controller.agentLifecycle.get('bob')?.pending, true,
      'Bob stays pending after Alice completes first');

    await act(async () => {
      pending.bob.resolve(json({ ok: true, agent: { id: 'bob', is_active: false, online: false, status: 'inactive' } }));
      await bobOp;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('bob'), undefined);
    assert.equal(page.controller.agentLifecycle.size, 0);
  } finally {
    pending.alice.resolve(json({ ok: false }, 500));
    pending.bob.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('Alice failing while Bob succeeds keeps Alice error and clears Bob (P1-01/D)', async () => {
  const pending = { alice: deferred(), bob: deferred() };
  const page = await environment({
    lifecycleHandler: async (_url) => {
      const agentId = String(_url).split('/agents/')[1]?.split('/')[0];
      return pending[agentId].promise;
    },
  });
  try {
    let aliceOp;
    let bobOp;
    await act(async () => {
      aliceOp = page.controller.toggleAgentActive('alice', false);
      await tick();
    });
    await act(async () => {
      bobOp = page.controller.toggleAgentActive('bob', false);
      await tick();
    });

    await act(async () => {
      pending.alice.resolve(json({ ok: false, error_code: 'forbidden' }, 403));
      await aliceOp;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('alice')?.pending, false);
    assert.equal(page.controller.agentLifecycle.get('alice')?.error, true,
      'Alice error must remain after her failure');
    assert.equal(page.controller.agentLifecycle.get('bob')?.pending, true);

    await act(async () => {
      pending.bob.resolve(json({ ok: true, agent: { id: 'bob', is_active: false, online: false, status: 'inactive' } }));
      await bobOp;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('bob'), undefined);
    assert.equal(page.controller.agentLifecycle.get('alice')?.error, true,
      'Bob succeeding must not clear Alice error');
  } finally {
    pending.alice.resolve(json({ ok: false }, 500));
    pending.bob.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('Alice entering reconciliation is not cancelled by Bob (P1-01/F)', async () => {
  let aliceCalls = 0;
  const pending = { bob: deferred(), alice2: deferred() };
  const page = await environment({
    lifecycleHandler: async (_url) => {
      const agentId = String(_url).split('/agents/')[1]?.split('/')[0];
      if (agentId === 'alice') {
        aliceCalls += 1;
        if (aliceCalls === 1) return json({ ok: true, lifecycle: { status: 'starting' } }, 202);
        return pending.alice2.promise;
      }
      return pending.bob.promise;
    },
  });
  try {
    await act(async () => {
      await page.controller.toggleAgentActive('alice', false);
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('alice')?.pending, true);

    let bobOp;
    await act(async () => {
      bobOp = page.controller.toggleAgentActive('bob', false);
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('alice')?.pending, true,
      'Bob starting must not cancel Alice reconciliation');
    assert.equal(page.controller.agentLifecycle.get('bob')?.pending, true);

    // Alice's reconcile poll now resolves to a terminal failure. This must
    // settle Alice's own entry (error) without touching Bob's pending entry.
    await act(async () => {
      pending.alice2.resolve(json({ ok: true, agent: { id: 'alice', is_active: true, online: true, status: 'failed' } }));
      for (let i = 0; i < 60 && !page.controller.agentLifecycle.get('alice')?.error; i += 1) {
        await tick();
      }
    });
    assert.equal(page.controller.agentLifecycle.get('alice')?.pending, false);
    assert.equal(page.controller.agentLifecycle.get('alice')?.error, true,
      'Alice reconciliation settles to her own error');
    assert.equal(page.controller.agentLifecycle.get('bob')?.pending, true,
      'Bob remains pending through Alice reconciliation');

    await act(async () => {
      pending.bob.resolve(json({ ok: true, agent: { id: 'bob', is_active: false, online: false, status: 'inactive' } }));
      await bobOp;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('bob'), undefined);
  } finally {
    pending.alice2.resolve(json({ ok: false }, 500));
    pending.bob.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('a duplicate Alice operation is reported busy while Alice is still pending (P1-01/E)', async () => {
  const pending = { alice: deferred() };
  const page = await environment({
    lifecycleHandler: async (_url) => {
      const agentId = String(_url).split('/agents/')[1]?.split('/')[0];
      return pending[agentId].promise;
    },
  });
  try {
    let aliceOp;
    await act(async () => {
      aliceOp = page.controller.toggleAgentActive('alice', false);
      await tick();
    });
    let duplicate;
    await act(async () => {
      duplicate = await page.controller.toggleAgentActive('alice', true);
      await tick();
    });
    assert.equal(duplicate?.status, 'busy',
      're-invoking the same Agent while pending must be identified as busy, not started');

    await act(async () => {
      pending.alice.resolve(json({ ok: true, agent: { id: 'alice', is_active: false, online: false, status: 'inactive' } }));
      await aliceOp;
      await tick();
    });
    assert.equal(page.controller.agentLifecycle.get('alice'), undefined);
  } finally {
    pending.alice.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('late conversation previews stay in their frozen epoch across A to B to A navigation', async () => {
  const firstA = deferred();
  let aReads = 0;
  const agent = (connectionId) => ({
    id: 'agent',
    name: 'agent',
    display_name: 'Agent',
    online: true,
    is_active: true,
    type: 'flex',
    session_id: `session-${connectionId}`,
    context_generation: 1,
  });
  const preview = (connectionId, label) => ({
    ok: true,
    previews: {
      agent: {
        indexed: true,
        preview: label,
        role: 'assistant',
        session_id: `session-${connectionId}`,
        context_generation: 1,
      },
    },
    refresh: { refreshing: false, pending: 0 },
  });
  const page = await environment({
    agentsByConnection: { a: [agent('a')], b: [agent('b')] },
    refreshMode: 'power',
    previewHandler: async (_mode, connectionId) => {
      if (connectionId === 'a' && aReads++ === 0) return firstA.promise;
      return preview(connectionId, connectionId === 'a' ? 'A new' : 'B current');
    },
  });
  try {
    await act(async () => { assert.equal(await page.controller.selectHashiConnection('b'), true); });
    for (let index = 0; index < 30
        && page.controller.stateMap.agent?.previewSummary?.preview !== 'B current'; index += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.stateMap.agent?.previewSummary?.preview, 'B current', JSON.stringify({
      state: page.controller.stateMap.agent,
      agent: page.controller.agents.find((value) => value.id === 'agent'),
      hashi: page.controller.hashi,
      aReads,
    }));

    await act(async () => { assert.equal(await page.controller.selectHashiConnection('a'), true); });
    for (let index = 0; index < 30
        && page.controller.stateMap.agent?.previewSummary?.preview !== 'A new'; index += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.stateMap.agent?.previewSummary?.preview, 'A new');

    await act(async () => {
      firstA.resolve(preview('a', 'A stale'));
      await tick();
      await tick();
    });
    assert.equal(page.controller.stateMap.agent?.previewSummary?.preview, 'A new',
      'the first A epoch must not overwrite the current A view after returning through B');
  } finally {
    firstA.resolve(preview('a', 'A stale'));
    await page.close();
  }
});

test('late backend catalogues never replace the selected connection dropdown', async () => {
  const firstA = deferred();
  let aReads = 0;
  const catalogue = (connectionId, model) => ({
    ok: true,
    backends: {
      codex: {
        engine: 'codex',
        models: [model],
        default_model: model,
        efforts: ['high'],
      },
    },
    creation: {},
    source: connectionId,
  });
  const page = await environment({
    catalogueHandler: async (connectionId) => {
      if (connectionId === 'a' && aReads++ === 0) return firstA.promise;
      return catalogue(connectionId, connectionId === 'a' ? 'A-new' : 'B-current');
    },
  });
  try {
    await act(async () => { assert.equal(await page.controller.selectHashiConnection('b'), true); });
    for (let index = 0; index < 30
        && page.controller.backendCatalogue.codex?.models?.[0] !== 'B-current'; index += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.backendCatalogue.codex?.models?.[0], 'B-current');

    await act(async () => { assert.equal(await page.controller.selectHashiConnection('a'), true); });
    for (let index = 0; index < 30
        && page.controller.backendCatalogue.codex?.models?.[0] !== 'A-new'; index += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.backendCatalogue.codex?.models?.[0], 'A-new');

    await act(async () => {
      firstA.resolve(catalogue('a', 'A-old'));
      await tick();
      await tick();
    });
    assert.equal(page.controller.backendCatalogue.codex?.models?.[0], 'A-new',
      'the first A epoch must not replace the current A catalogue after returning through B');
  } finally {
    firstA.resolve(catalogue('a', 'A-old'));
    await page.close();
  }
});

test('startup exposes the local backend registry before a stalled active backend finishes loading', async () => {
  const page = await environment({
    configDelayMs: 200,
    connectionRegistryHandler: ({ activeConnection, connections }) => ({
      ok: true,
      mode: 'connected',
      active_connection: activeConnection,
      connections,
    }),
  });
  try {
    assert.equal(page.connectionRegistryCalls, 1);
    assert.equal(page.configCompleted, 0);
    assert.equal(page.controller.hashi.active_connection, 'a');
    assert.deepEqual(page.controller.hashi.connections.map((connection) => connection.id), ['a', 'b']);
    for (let index = 0; index < 80 && page.configCompleted === 0; index += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    assert.equal(page.configCompleted, 1);
  } finally {
    await page.close();
  }
});

test('warm startup paints cached conversation while a fresh authoritative snapshot reconciles it', async () => {
  const indexedDBFactory = new IDBFactory();
  const namespace = stableViewNamespace('a', 'https://a.invalid', {
    authorization: 'auth-a',
    instance: 'instance-a',
  });
  const storage = createConversationWarmStorage({ indexedDB: indexedDBFactory });
  await storage.putMany([conversationWarmRecord(namespace, 'agent', {
    sessionId: 'ses-cached',
    contextGeneration: 7,
    hasTranscriptSnapshot: true,
    historyStatus: 'ready',
    historyOffset: 321,
    messages: [{
      role: 'assistant',
      content: 'durable warm view',
      messageRef: 'warm-message',
      sessionId: 'ses-cached',
      contextGeneration: 7,
    }],
  })]);
  let snapshotRequests = 0;
  let releaseSnapshot;
  const gate = new Promise(resolve => { releaseSnapshot = resolve; });
  const page = await environment({
    indexedDBFactory,
    configDelayMs: 10,
    presentActive: true,
    initialPresentedId: 'agent',
    transcriptHandler: async (url) => {
      if (!url.pathname.endsWith('/poll')) {
        snapshotRequests += 1;
        await gate;
      }
      return {
        ok: true,
        messages: [{ role: 'user', text: 'canonical question', canonical: true, source_sequence: 10,
          message_ref: 'question', created_at: '2026-10-28T13:40:54Z', session_id: 'ses-cached',
          context_generation: 7, request_id: 'req', run_id: 'run', kind: 'message' },
        { role: 'assistant', text: 'canonical answer', canonical: true, source_sequence: 11,
          message_ref: 'answer', created_at: '2026-10-28T14:16:31Z', session_id: 'ses-cached',
          context_generation: 7, request_id: 'req', run_id: 'run', kind: 'final' }],
        offset: 321, message_cursor: 11,
        session_id: 'ses-cached',
        context_generation: 7,
        requests: [],
        activity_replay_complete: true,
      };
    },
  });
  try {
    for (let index = 0; index < 60 && (!page.controller.stateMap.agent?.hasTranscriptSnapshot || !snapshotRequests); index += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 2)));
    }
    assert.match(
      page.controller.stateMap.agent.messages.map((message) => message.content).join(' '),
      /durable warm view/,
      'the cached view is available while the network snapshot is pending',
    );
    assert.ok(snapshotRequests > 0, 'the restored cache requests fresh canonical history');
    assert.equal(page.configCalls, 1,
      'the status poll cannot supersede the initial warm-cache restore');
    releaseSnapshot();
    for (let index = 0; index < 60 && page.controller.stateMap.agent?.warmReconciliationPending; index += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 2)));
    }
    assert.deepEqual(page.controller.stateMap.agent.messages.map(message => message.content),
      ['canonical question', 'canonical answer']);
  } finally {
    releaseSnapshot();
    await page.close();
  }
});

test('startup and connection switches restore the active Agent separately for each instance', async () => {
  const transcriptCalls = [];
  const byConnection = {
    a: [
      { id: 'first-a', name: 'first-a', online: true, is_active: true },
      { id: 'recent-a', name: 'recent-a', online: true, is_active: true },
      { id: 'rika', name: 'rika', online: true, is_active: true },
    ],
    b: [
      { id: 'first-b', name: 'first-b', online: true, is_active: true },
      { id: 'remembered-b', name: 'remembered-b', online: true, is_active: true },
      { id: 'rika', name: 'rika', online: true, is_active: true },
    ],
  };
  const page = await environment({
    agentsByConnection: byConnection,
    initialStorage: {
      'workbench-telegram-active': 'rika',
      [instanceActiveAgentStorageKey('b')]: 'remembered-b',
    },
    previewHandler: async (_mode, connectionId) => ({
      ok: true,
      previews: connectionId === 'a'
        ? { 'recent-a': { indexed: true, preview: 'Latest A reply', time: 300 } }
        : { rika: { indexed: true, preview: 'Latest B reply', time: 900 } },
      refresh: { refreshing: false, pending: 0 },
    }),
    transcriptHandler: async (url, connectionId) => {
      const agentId = decodeURIComponent(url.pathname.split('/').at(-1));
      transcriptCalls.push(`${connectionId}:${agentId}:${url.searchParams.get('limit')}`);
      return {
        ok: true,
        messages: [{ role: 'assistant', text: `warm-${connectionId}-${agentId}`,
          message_ref: `warm-${connectionId}-${agentId}` }],
        offset: 1,
        session_id: `session-${connectionId}-${agentId}`,
        context_generation: 1,
        requests: [],
        activity_replay_complete: true,
      };
    },
  });
  try {
    for (let i = 0; i < 30 && page.controller.telegramActiveId !== 'recent-a'; i += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.telegramActiveId, 'recent-a',
      'a first entry uses its most recent conversation instead of the legacy global Agent');
    assert.equal(page.storage.getItem(instanceActiveAgentStorageKey('a')), 'recent-a');

    await act(async () => { assert.equal(await page.controller.selectHashiConnection('b'), true); });
    assert.equal(page.controller.telegramActiveId, 'remembered-b',
      'a saved per-instance Agent wins over a newer conversation');

    await act(async () => {
      page.controller.setTelegramActiveId('first-b');
      await tick();
    });
    assert.equal(page.storage.getItem(instanceActiveAgentStorageKey('b')), 'first-b');

    await act(async () => { assert.equal(await page.controller.selectHashiConnection('a'), true); });
    assert.equal(page.controller.telegramActiveId, 'recent-a');
    assert.equal(
      transcriptCalls.filter((call) => call === 'a:recent-a:60').length,
      1,
      'returning to HASHI A restores its warm 60-message view without refetching it',
    );
    assert.match(
      page.controller.stateMap['recent-a'].messages.map((message) => message.content).join(' '),
      /warm-a-recent-a/,
    );
    await act(async () => { assert.equal(await page.controller.selectHashiConnection('b'), true); });
    assert.equal(page.controller.telegramActiveId, 'first-b');
  } finally {
    await page.close();
  }
});

async function resumeVisiblePolling(page) {
  Object.defineProperty(page.document, 'visibilityState', { configurable: true, value: 'hidden' });
  await act(async () => {
    page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
    await tick();
  });
  Object.defineProperty(page.document, 'visibilityState', { configurable: true, value: 'visible' });
  await act(async () => {
    page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
    await tick();
    await tick();
  });
}

test('connection restart discovery ignores its old completion and never resurrects a dismissed operation', async () => {
  const old = { action:'reboot', operation_id:'a'.repeat(32), source_agent:'agent',
    status:'completed', terminal:true, connection_restored:true };
  const running = { action:'reboot', operation_id:'b'.repeat(32), source_agent:'agent',
    status:'running', terminal:false, latest_sequence:1 };
  let operations = { a:[], b:[old] };
  const page = await environment({ rebootOperationsHandler: async connectionId => operations[connectionId] || [] });
  try {
    await act(async () => { assert.equal(await page.controller.selectHashiConnection('b'), true); });
    for (let index = 0; index < 20 && !page.rebootPollCalls.includes('b'); index += 1) {
      await act(async () => tick());
    }
    assert.ok(page.rebootPollCalls.includes('b'));
    assert.equal(page.controller.restartProgress, null, 'an existing terminal receipt is connection baseline');

    operations = { ...operations, b:[running] };
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress?.operation_id, running.operation_id);

    operations = { ...operations, b:[{ ...running, status:'completed', terminal:true,
      connection_restored:true, latest_sequence:2 }] };
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress?.status, 'completed');
    await act(async () => page.controller.dismissRestartProgress(running.operation_id));
    assert.equal(page.controller.restartProgress, null);
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress, null, 'polling cannot restore the dismissed receipt');

    const later = { ...old, operation_id:'c'.repeat(32) };
    operations = { ...operations, b:[later] };
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress?.operation_id, later.operation_id,
      'a completion first observed after connection activation remains visible');
  } finally {
    await page.close();
  }
});

test('a late dismissal is remembered after a newer restart becomes the active target', async () => {
  const first = { action:'reboot', operation_id:'d'.repeat(32), source_agent:'agent',
    status:'running', terminal:false, latest_sequence:1 };
  const second = { ...first, operation_id:'e'.repeat(32) };
  let operations = { a:[] };
  const page = await environment({ rebootOperationsHandler: async connectionId => operations[connectionId] || [] });
  try {
    await resumeVisiblePolling(page);
    operations = { a:[first] };
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress?.operation_id, first.operation_id);

    // Complete the first operation through its dedicated receipt observer.
    // The discovery poller yields while that observer owns a live operation.
    operations = { a:[{...first,status:'completed',terminal:true,connection_restored:true,latest_sequence:2}] };
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress?.status,'completed');
    operations = { a:[second] };
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress?.operation_id, second.operation_id);

    await act(async () => page.controller.dismissRestartProgress(first.operation_id));
    assert.equal(page.controller.restartProgress?.operation_id, second.operation_id);

    operations = { a:[{ ...first, status:'completed', terminal:true,
      connection_restored:true, latest_sequence:2 }] };
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress?.operation_id, second.operation_id,
      'the late timer cannot let an older completion replace the active restart');
  } finally {
    await page.close();
  }
});

test('a confirmed deleted Agent is removed from selection and conversation state while other Agents survive', async () => {
  const byConnection = { a: ['agent', 'keeper'].map(id => ({ id, name: id, online: true, is_active: true })) };
  const page = await environment({ agentsByConnection: byConnection });
  try {
    for (let i = 0; i < 40 && !page.controller.stateMap.keeper?.hasTranscriptSnapshot; i++) await act(async () => tick());
    await act(async () => page.controller.setSelected(['agent', 'keeper']));
    assert.ok(page.controller.stateMap.agent?.hasTranscriptSnapshot);
    byConnection.a = byConnection.a.filter(agent => agent.id !== 'agent');
    await act(async () => page.controller.handleAgentDeleted('agent'));
    assert.deepEqual(page.controller.agents.map(agent => agent.id), ['keeper']);
    assert.deepEqual(page.controller.selected, ['keeper']);
    assert.equal(Object.hasOwn(page.controller.stateMap, 'agent'), false);
    assert.equal(Object.hasOwn(page.controller.sessions, 'agent'), false);
    assert.ok(page.controller.stateMap.keeper.hasTranscriptSnapshot);
  } finally { await page.close(); }
});

test('an inactive Agent marks only its conversation inactive without crashing Workbench', async () => {
  const page = await environment({ agentsByConnection: { a: [
    { id: 'agent', name: 'agent', online: true, is_active: true },
    { id: 'sleeping', name: 'sleeping', online: false, is_active: false },
  ] } });
  try {
    for (let i = 0; i < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; i += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.stateMap.agent?.historyStatus, 'ready');
    assert.equal(page.controller.stateMap.sleeping?.historyStatus, 'inactive');
    assert.deepEqual(page.controller.agents.map((agent) => agent.id), ['agent', 'sleeping']);
  } finally {
    await page.close();
  }
});

test('unpresented conversations stay deferred and load only when opened', async () => {
  const laterTranscript = deferred();
  const transcriptCalls = [];
  const transcriptLimits = [];
  const agents = [
    { id: 'agent', name: 'agent', online: true, is_active: true },
    { id: 'later', name: 'later', online: true, is_active: true },
  ];
  const page = await environment({
    agentsByConnection: { a: agents },
    initialStorage: { [instanceActiveAgentStorageKey('a')]: 'agent' },
    previewHandler: async () => ({
      ok: true,
      previews: { later: { indexed: true, preview: 'indexed conversation preview', role: 'assistant',
        time: Date.parse('2026-10-14T04:00:00Z'), session_id: 'session-a-later', context_generation: 1 } },
      refresh: { refreshing: false, pending: 0 },
    }),
    transcriptHandler: async (url) => {
      const agentId = decodeURIComponent(url.pathname.split('/').at(-1));
      transcriptCalls.push(agentId);
      transcriptLimits.push([agentId, url.searchParams.get('limit')]);
      if (agentId === 'later') await laterTranscript.promise;
      return {
        ok: true,
        messages: [],
        offset: 0,
        session_id: `session-a-${agentId}`,
        context_generation: 1,
        requests: [],
        activity_replay_complete: true,
      };
    },
  });
  try {
    for (let i = 0; i < 30 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; i += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.stateMap.agent?.historyStatus, 'ready');
    assert.equal(page.controller.stateMap.later?.historyStatus, 'deferred');
    assert.equal(transcriptCalls.includes('later'), false, 'deferred history must not be prefetched');
    for (let i = 0; i < 20 && !page.controller.stateMap.later?.previewSummary; i += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.stateMap.later?.previewSummary?.preview, 'indexed conversation preview');
    assert.equal(transcriptCalls.includes('later'), false, 'an indexed preview must not mark history as loaded');

    await act(async () => {
      page.controller.setPresentedAgentIds(['later']);
      await tick();
    });
    for (let i = 0; i < 30 && !transcriptCalls.includes('later'); i += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    assert.equal(transcriptCalls.includes('later'), true);
    assert.deepEqual(transcriptLimits.find(([agentId]) => agentId === 'later'), ['later', '60']);
    assert.equal(page.controller.stateMap.later?.historyStatus, 'loading');

    laterTranscript.resolve();
    for (let i = 0; i < 30 && !page.controller.stateMap.later?.hasTranscriptSnapshot; i += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.stateMap.later?.historyStatus, 'ready');
  } finally {
    laterTranscript.resolve();
    await page.close();
  }
});

test('opening a cached conversation refreshes by foreground delta while scheduled polling is busy', async () => {
  const blockedPollStarted = deferred();
  const releaseBlockedPoll = deferred();
  const foregroundRefreshStarted = deferred();
  let blockNextTranscriptRead = false;
  let transcriptReadBlocked = false;
  let foregroundRefreshObserved = false;
  const response = (content, offset) => ({
    ok: true,
    messages: content ? [{
      role: 'assistant',
      content,
      canonical: true,
      message_ref: `message-${offset}`,
      session_id: 'session-a-agent',
      context_generation: 1,
    }] : [],
    offset,
    message_cursor: offset,
    session_id: 'session-a-agent',
    context_generation: 1,
    requests: [],
    activity_replay_complete: true,
  });
  const page = await environment({
    refreshMode: 'power',
    presentActive: true,
    initialPresentedId: 'agent',
    transcriptHandler: async (url) => {
      if (!blockNextTranscriptRead) return response('initial transcript', 1);
      if (!transcriptReadBlocked) {
        transcriptReadBlocked = true;
        blockedPollStarted.resolve();
        await releaseBlockedPoll.promise;
        return response('', 2);
      }
      if (url.pathname.endsWith('/poll')) {
        if (!foregroundRefreshObserved) {
          foregroundRefreshObserved = true;
          assert.equal(url.searchParams.get('offset'), '1');
          assert.equal(url.searchParams.get('message_cursor'), '1');
          foregroundRefreshStarted.resolve(Date.now());
          return response('fresh foreground transcript', 2);
        }
        return response('', 2);
      }
      assert.fail('a cached conversation must not be reloaded with a full snapshot');
    },
  });
  try {
    for (let i = 0; i < 40 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; i += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.stateMap.agent?.hasTranscriptSnapshot, true);

    blockNextTranscriptRead = true;
    let openedAt;
    let refreshedAt;
    await act(async () => {
      Object.defineProperty(page.document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
      await tick();
      Object.defineProperty(page.document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
      await tick();
      await tick();
      await Promise.race([
        blockedPollStarted.promise,
        new Promise((_, reject) => setTimeout(
          () => reject(new Error('scheduled transcript poll did not start')),
          250,
        )),
      ]);

      openedAt = Date.now();
      page.controller.setTelegramActiveId('agent');
      assert.equal(page.controller.stateMap.agent.messages[0].content, 'initial transcript',
        'cached text stays available while foreground synchronization is pending');
      refreshedAt = await Promise.race([
        foregroundRefreshStarted.promise,
        new Promise((_, reject) => setTimeout(
          () => reject(new Error('foreground transcript refresh was delayed behind polling')),
          250,
        )),
      ]);
      releaseBlockedPoll.resolve();
      await new Promise((resolve) => setTimeout(resolve, 50));
      await tick();
    });
    assert.ok(refreshedAt - openedAt < 250,
      'opening a conversation must bypass an unrelated in-flight poll');

    for (let i = 0; i < 40
      && !page.controller.stateMap.agent.messages.some(
        (message) => message.content === 'fresh foreground transcript',
      ); i += 1) {
      await act(async () => tick());
    }
    assert.ok(page.controller.stateMap.agent.messages.some(
      (message) => message.content === 'fresh foreground transcript',
    ));
  } finally {
    await act(async () => {
      releaseBlockedPoll.resolve();
      await tick();
      await tick();
    });
    await page.close();
  }
});

test('opening a cached conversation replaces an incomplete foreground backlog with one snapshot', async () => {
  let recoveryPending = false;
  let recovered = false;
  const reads = [];
  const response = (content, offset, extra = {}) => ({
    ok: true,
    messages: content ? [{
      role: 'assistant',
      content,
      canonical: true,
      message_ref: `message-${offset}`,
      source_sequence: offset,
      session_id: 'session-a-agent',
      context_generation: 1,
    }] : [],
    offset,
    message_cursor: offset,
    session_id: 'session-a-agent',
    context_generation: 1,
    requests: [],
    activity_replay_complete: true,
    history_complete: true,
    ...extra,
  });
  const page = await environment({
    refreshMode: 'power',
    presentActive: true,
    initialPresentedId: 'agent',
    transcriptHandler: async (url) => {
      if (!recoveryPending) return response('cached before suspension', 1);
      if (recovered) return response('', 1000);
      const delta = url.pathname.endsWith('/poll');
      reads.push(delta ? 'delta' : 'snapshot');
      if (delta) {
        return response('', 51, {
          history_complete: false,
          messages: Array.from({ length: 50 }, (_, index) => ({
            role: 'assistant',
            content: `stale backlog ${index + 1}`,
            canonical: true,
            message_ref: `stale-${index + 1}`,
            source_sequence: index + 2,
            session_id: 'session-a-agent',
            context_generation: 1,
          })),
        });
      }
      recovered = true;
      return response('current final after resume', 1000, { history_complete: false });
    },
  });
  try {
    for (let i = 0; i < 40 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; i += 1) {
      await act(async () => tick());
    }
    recoveryPending = true;
    await act(async () => {
      page.controller.setTelegramActiveId('agent');
      await tick();
      await tick();
    });
    for (let i = 0; i < 40 && !page.controller.stateMap.agent.messages.some(
      message => message.content === 'current final after resume',
    ); i += 1) {
      await act(async () => tick());
    }
    assert.deepEqual(reads.slice(0, 2), ['delta', 'snapshot']);
    assert.ok(page.controller.stateMap.agent.messages.some(
      message => message.content === 'current final after resume',
    ));
    assert.equal(page.controller.stateMap.agent.messages.some(
      message => message.content?.startsWith('stale backlog'),
    ), false, 'an incomplete catch-up page must not be painted before the current snapshot');
  } finally {
    await page.close();
  }
});

test('a cached foreground delta with a reset cursor falls back to the new authoritative snapshot', async () => {
  let reset = false;
  const reads = [];
  const response = (content, generation, offset) => ({ ok: true, session_id: 'session-a-agent',
    context_generation: generation, offset, message_cursor: offset, requests: [], activity_replay_complete: true,
    messages: content ? [{ role: 'assistant', content, message_ref: `message-${generation}`,
      session_id: 'session-a-agent', context_generation: generation }] : [] });
  const page = await environment({ refreshMode: 'power', presentActive: true, initialPresentedId: 'agent',
    transcriptHandler: async url => {
      if (!reset) return response('initial generation', 1, 10);
      reads.push(url.pathname.endsWith('/poll') ? 'delta' : 'snapshot');
      return url.pathname.endsWith('/poll')
        ? { ...response('', 2, 0), cursor_reset: true } : response('new generation', 2, 1);
    },
  });
  try {
    for (let i = 0; i < 40 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; i++) await act(async () => tick());
    reset = true;
    await act(async () => { page.controller.setTelegramActiveId('agent'); await tick(); await tick(); });
    for (let i = 0; i < 40 && page.controller.stateMap.agent.contextGeneration !== 2; i++) await act(async () => tick());
    assert.deepEqual(reads.slice(0, 2), ['delta', 'snapshot']);
    assert.equal(page.controller.stateMap.agent.contextGeneration, 2);
    assert.ok(page.controller.stateMap.agent.messages.some(message => message.content === 'new generation'));
    assert.equal(page.controller.stateMap.agent.messages.some(message => message.content === 'initial generation'), false);
  } finally { await page.close(); }
});

test('power mode keeps reading the Workbench preview cache across visibility cycles (W14, T18)', async () => {
  const page = await environment({
    refreshMode: 'power',
    agentsByConnection: { a: [
      { id: 'agent', name: 'agent', online: true, is_active: true },
      { id: 'later', name: 'later', online: true, is_active: true },
    ] },
  });
  try {
    for (let i = 0; i < 20 && page.previewCalls.length === 0; i += 1) await act(async () => tick());
    assert.deepEqual(page.previewCalls, ['power']);
    await resumeVisiblePolling(page);
    assert.equal(page.previewCalls.length >= 2, true);
    assert.ok(page.previewCalls.every((mode) => mode === 'power'));
  } finally {
    await page.close();
  }
});

test('conversation history reads only the canonical HASHI transcript', async () => {
  const page = await environment();
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    assert.equal(page.controller.stateMap.agent?.hasTranscriptSnapshot, true);
    assert.equal(page.projectLogRequests, 0);
    assert.equal(
      page.controller.stateMap.agent.messages.some(
        (message) => message.content === 'PROJECT LOG MUST NOT APPEAR IN CHAT',
      ),
      false,
    );
  } finally {
    await page.close();
  }
});

test('Simple browses a Session without rebinding primary and rejects stale sends', async () => {
  let primary = 'first';
  const sent = [];
  const page = await environment({
    commandHandler: async body => { assert.fail(`Browsing must not execute ${body.command}`); },
    transcriptHandler: async url => {
      const selected=url.searchParams.get('session_id') || primary;
      return {ok:true,session_id:selected,context_generation:1,offset:1,message_cursor:1,
        messages:[{role:'assistant',content:`Reply in ${selected}`,session_id:selected,context_generation:1,canonical:true,message_ref:`message-${selected}`}],requests:[]};
    },
    chatHandler: async form => { sent.push(form);return json({ok:true,accepted:true,session_id:form.get('session_id'),context_generation:1,run_id:'run-one',request_id:'request-one'}); },
  });
  try {
    for(let i=0;i<20&&!page.controller.stateMap.agent?.hasTranscriptSnapshot;i++) await act(async()=>tick());
    await act(async()=>page.controller.selectConversationSession('agent','second'));
    assert.equal(page.controller.stateMap.agent.sessionId,'second');
    assert.equal(primary,'first');
    assert.ok(!page.controller.stateMap.agent.messages.some(m=>m.content==='Reply in first'),'another Session cannot enter this view');
    const target={sessionId:'second',contextGeneration:1};
    assert.deepEqual(projectConversationState(page.controller.stateMap.agent,target).messages.map(m=>m.content),['Reply in second']);
    const agent=page.controller.agents[0];
    await assert.rejects(page.controller.sendMessage(agent,'Stale input',[],[],{sessionTarget:{sessionId:'first',contextGeneration:1}}),/chat_session_changed/);
    assert.equal(sent.length,0);
    await act(async()=>page.controller.sendMessage(agent,'My second topic',[],[],{sessionTarget:target}));
    assert.equal(sent.length,1);assert.equal(sent[0].get('session_id'),'second');
    const optimistic=page.controller.stateMap.agent.messages.find(m=>m.optimistic);
    assert.equal(optimistic.sessionId,'second');assert.equal(optimistic.contextGeneration,1);
    await act(async()=>page.controller.selectConversationSession('agent','first'));
    assert.ok(page.controller.stateMap.agent.messages.some(m=>m.content==='Reply in first'));
    assert.equal(primary,'first');
  } finally { await page.close(); }
});

for (const reportsPrimary of [true, false]) test(
  `a rejected alternate Session preserves the original snapshot ${reportsPrimary ? 'with' : 'without'} primary metadata`,
  async () => {
  const oldLifecycle = 'a'.repeat(32);
  const newLifecycle = 'b'.repeat(32);
  const alternate = 'old-alternate';
  const agents = [{ id: 'agent', name: 'agent', online: true, is_active: true, type: 'flex',
    agent_lifecycle_id: oldLifecycle, frontend_session_id: 'old-primary' }];
  const indexedDB = new IDBFactory();
  const storage = createOfflineReadStorage({ indexedDB });
  const requested = deferred(), rejected = deferred();
  let rejectAlternate = false;
  const page = await environment({
    offlineRead: true,
    initialStorage: { [OFFLINE_READ_PREF_KEY]: '1' },
    indexedDBFactory: indexedDB,
    agentsByConnection: { a: agents },
    sessionsHandler: async () => ({ sessions: agents[0].frontend_session_id
      ? { agent: { session_id: agents[0].frontend_session_id } } : {} }),
    transcriptHandler: async url => {
      const sessionId = url.searchParams.get('session_id') || agents[0].frontend_session_id;
      if (rejectAlternate && sessionId === alternate) {
        requested.resolve();
        await rejected.promise;
        return json({ ok: false, error: 'not found' }, 404);
      }
      return { ok: true, session_id: sessionId, context_generation: 1, offset: 1,
        messages: [{ role: 'assistant', content: `Reply in ${sessionId}`, canonical: true,
          session_id: sessionId, context_generation: 1, message_ref: `message-${sessionId}` }] };
    },
  });
  const row = async () => (await storage.list()).find(snapshot => snapshot.session.id === alternate);
  const letWritesFinish = () => act(async () => new Promise(resolve => setTimeout(resolve, 850)));
  let selection;
  try {
    await act(async () => page.controller.selectConversationSession('agent', alternate));
    await letWritesFinish();
    const original = await row();
    assert.equal(original?.agent.agent_lifecycle_id, oldLifecycle, 'server-confirmed alternate was saved');
    await act(async () => page.controller.selectConversationSession('agent', 'old-primary'));

    agents[0] = { ...agents[0], agent_lifecycle_id: newLifecycle,
      frontend_session_id: reportsPrimary ? 'new-primary' : undefined };
    await act(async () => page.controller.refreshAgents());
    assert.equal(page.controller.agents[0].agent_lifecycle_id, newLifecycle);
    rejectAlternate = true;
    await act(async () => {
      selection = page.controller.selectConversationSession('agent', alternate).catch(error => error);
      await requested.promise;
    });
    assert.equal(page.controller.stateMap.agent.messages[0]?.content, `Reply in ${alternate}`,
      'the preview actually reused the previous creation’s cached messages');
    await letWritesFinish();
    const whilePending = await row();
    await act(async () => { rejected.resolve(); await selection; });
    assert.match((await selection)?.message, /HTTP_404/);
    await letWritesFinish();
    assert.deepEqual(whilePending, original, 'pending selection cannot change the stored snapshot');
    assert.deepEqual(await row(), original, 'HTTP rejection leaves the previous snapshot intact');
  } finally {
    rejected.resolve();
    if (selection) await selection;
    await page.close();
  }
});

test('a successful Session reply loses its selection when the Agent is recreated in flight', async () => {
  const agents = [{ id: 'agent', name: 'agent', online: true, is_active: true, type: 'flex',
    agent_lifecycle_id: 'a'.repeat(32), frontend_session_id: 'primary' }];
  const requested = deferred(), accepted = deferred();
  let held = false;
  const page = await environment({
    agentsByConnection: { a: agents },
    transcriptHandler: async url => {
      const selected = url.searchParams.get('session_id') || 'primary';
      if (selected === 'alternate' && !held) {
        held = true;
        requested.resolve();
        await accepted.promise;
      }
      return { ok: true, session_id: selected, context_generation: 1,
        messages: [], offset: 0, requests: [] };
    },
  });
  let selection;
  try {
    await act(async () => {
      selection = page.controller.selectConversationSession('agent', 'alternate').catch(error => error);
      await requested.promise;
    });
    agents[0] = { ...agents[0], agent_lifecycle_id: 'b'.repeat(32) };
    await act(async () => page.controller.refreshAgents());
    assert.equal(page.controller.agents[0].agent_lifecycle_id, 'b'.repeat(32));
    await act(async () => { accepted.resolve(); await selection; });
    assert.match((await selection)?.message, /chat_session_changed/);
    assert.deepEqual(page.controller.selectedSessions.agent, { sessionId: 'alternate', confirmed: false });
  } finally {
    accepted.resolve();
    if (selection) await selection;
    await page.close();
  }
});

test('a delayed admission stays in A while B sends and controls its own Session',async()=>{
  const pending=deferred();const forms=[];const commands=[];
  const page=await environment({
    transcriptHandler:async url=>{
      const selected=url.searchParams.get('session_id') || 'session-a';
      return {ok:true,session_id:selected,context_generation:1,offset:0,message_cursor:0,messages:[],requests:[]};
    },
    chatHandler:async form=>{
      forms.push(form);
      if(form.get('session_id')==='session-a') await pending.promise;
      return json({ok:true,accepted:true,session_id:form.get('session_id'),context_generation:1,run_id:`run-${forms.length}`,request_id:`request-${forms.length}`});
    },
    commandHandler:async body=>{commands.push(body);return {ok:true,command_ui_version:2,messages:[]};},
  });
  try {
    for(let i=0;i<20&&!page.controller.stateMap.agent?.hasTranscriptSnapshot;i++) await act(async()=>tick());
    const agent=page.controller.agents[0];let first;
    await act(async()=>{ first=page.controller.sendMessage(agent,'A work',[],[]);await tick(); });
    await act(async()=>page.controller.selectConversationSession('agent','session-b'));
    await act(async()=>page.controller.sendMessage(agent,'B work',[],[]));
    await act(async()=>page.controller.runAgentCommand('agent','/stop',{refreshAfter:false}));
    assert.deepEqual(forms.map(f=>f.get('session_id')),['session-a','session-b']);
    assert.equal(commands[0].command_ui.session_id,'session-b');
    assert.equal(commands[0].command_ui.context_generation,1);
    await act(async()=>{pending.resolve();await first;});
    assert.equal(page.controller.stateMap.agent.sessionId,'session-b');
    assert.ok(!page.controller.stateMap.agent.messages.some(m=>m.content==='A work'));
    await act(async()=>page.controller.selectConversationSession('agent','session-a'));
    assert.ok(page.controller.stateMap.agent.messages.some(m=>m.content==='A work'));
  }finally {pending.resolve();await page.close();}
});

test('a late cancel acknowledgement cannot clear the request in a newly selected Session', async () => {
  const pendingCancel = deferred();
  const cancelStarted = deferred();
  const cancelRequests = [];
  const page = await environment({
    transcriptHandler: async (url) => {
      const selected = url.searchParams.get('session_id') || 'session-a';
      return {
        ok: true,
        session_id: selected,
        context_generation: 1,
        offset: 0,
        message_cursor: 0,
        messages: [],
        requests: [],
      };
    },
    chatHandler: async (form) => {
      const sessionId = form.get('session_id');
      const suffix = sessionId === 'session-a' ? 'a' : 'b';
      return json({
        ok: true,
        accepted: true,
        session_id: sessionId,
        context_generation: 1,
        run_id: `run-${suffix}`,
        request_id: `request-${suffix}`,
      });
    },
    cancelHandler: async (_url, options, activeConnection) => {
      cancelRequests.push({ activeConnection, body: JSON.parse(options.body) });
      cancelStarted.resolve();
      return pendingCancel.promise;
    },
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agent, 'A work', [], []));
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-a');
    let cancelling;
    await act(async () => {
      cancelling = page.controller.cancelMessage(agent, 'request-a', {
        sessionTarget: { sessionId: 'session-a', contextGeneration: 1 },
      });
      await cancelStarted.promise;
    });
    await act(async () => page.controller.selectConversationSession('agent', 'session-b'));
    await act(async () => page.controller.sendMessage(agent, 'B work', [], []));
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    await act(async () => {
      pendingCancel.resolve(json({
        ok: true,
        request_id: 'request-a',
        terminal: true,
        state: 'stopped',
      }));
      await cancelling;
      await tick();
    });
    assert.deepEqual(cancelRequests, [{
      activeConnection: 'a',
      body: { session_id: 'session-a', run_id: 'run-a' },
    }]);
    assert.equal(page.controller.stateMap.agent.sessionId, 'session-b');
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    assert.equal(page.controller.stateMap.agent.isTyping, true);
    assert.equal(page.controller.stateMap.agent.messages.some((message) => (
      message.content === chatRuntimeText.chatRequestCancelled
    )), false);
  } finally {
    pendingCancel.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('a current request receives one scoped cancellation notice and clears only itself', async () => {
  const cancelRequests = [];
  const page = await environment({
    transcriptHandler: async () => ({
      ok: true,
      session_id: 'session-a',
      context_generation: 1,
      offset: 0,
      message_cursor: 0,
      messages: [],
      requests: [],
    }),
    chatHandler: async (form) => json({
      ok: true,
      accepted: true,
      session_id: form.get('session_id'),
      context_generation: 1,
      run_id: 'run-a',
      request_id: 'request-a',
    }),
    cancelHandler: async (_url, options, activeConnection) => {
      cancelRequests.push({ activeConnection, body: JSON.parse(options.body) });
      return json({
        ok: true,
        request_id: 'request-a',
        terminal: true,
        state: 'stopped',
      });
    },
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agent, 'A work', [], []));
    let outcome;
    await act(async () => {
      outcome = await page.controller.cancelMessage(agent, 'request-a', {
        sessionTarget: { sessionId: 'session-a', contextGeneration: 1 },
      });
    });
    assert.deepEqual(outcome, { requestId: 'request-a', terminal: true });
    assert.deepEqual(cancelRequests, [{
      activeConnection: 'a',
      body: { session_id: 'session-a', run_id: 'run-a' },
    }]);
    assert.equal(page.controller.stateMap.agent.activeRequestId, null);
    assert.equal(page.controller.stateMap.agent.isTyping, false);
    assert.equal(page.controller.stateMap.agent.cancellingRequest, false);
    const notices = page.controller.stateMap.agent.messages.filter((message) => (
      message.content === chatRuntimeText.chatRequestCancelled
    ));
    assert.equal(notices.length, 1);
    assert.deepEqual({
      messageRef: notices[0].messageRef,
      sessionId: notices[0].sessionId,
      contextGeneration: notices[0].contextGeneration,
      requestId: notices[0].requestId,
      runId: notices[0].runId,
    }, {
      messageRef: 'request-cancel:request-a:run-a:cancelled',
      sessionId: 'session-a',
      contextGeneration: 1,
      requestId: 'request-a',
      runId: 'run-a',
    });
  } finally {
    await page.close();
  }
});

test('cancel fills a missing run identity only from the matching canonical transcript', async () => {
  let exposeCanonicalRun = false;
  let canonicalStopped = false;
  const cancelRequests = [];
  const page = await environment({
    transcriptHandler: async () => ({
      ok: true,
      session_id: 'session-a',
      context_generation: 1,
      offset: 0,
      message_cursor: 0,
      messages: [],
      requests: exposeCanonicalRun ? [{
        request_id: 'request-a',
        run_id: 'run-a',
        session_id: 'session-a',
        context_generation: 1,
        state: canonicalStopped ? 'stopped' : 'running',
      }] : [],
    }),
    chatHandler: async (form) => json({
      ok: true,
      accepted: true,
      session_id: form.get('session_id'),
      context_generation: 1,
      request_id: 'request-a',
    }),
    cancelHandler: async (_url, options) => {
      cancelRequests.push(JSON.parse(options.body));
      canonicalStopped = true;
      return json({
        ok: true,
        request_id: 'request-a',
        terminal: true,
        state: 'stopped',
      });
    },
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agent, 'A work', [], []));
    assert.equal(page.controller.stateMap.agent.requestPresentations['request-a'].runId, undefined);
    exposeCanonicalRun = true;
    let outcome;
    await act(async () => {
      outcome = await page.controller.cancelMessage(agent, 'request-a', {
        sessionTarget: { sessionId: 'session-a', contextGeneration: 1 },
      });
    });
    assert.deepEqual(outcome, { requestId: 'request-a', terminal: true });
    assert.deepEqual(cancelRequests, [{ session_id: 'session-a', run_id: 'run-a' }]);
    assert.equal(page.controller.stateMap.agent.activeRequestId, null);
  } finally {
    await page.close();
  }
});

test('a late cancel acknowledgement cannot cross a connection switch', async () => {
  const pendingCancel = deferred();
  const cancelStarted = deferred();
  const cancelRequests = [];
  const page = await environment({
    transcriptHandler: async (_url, connectionId) => ({
      ok: true,
      session_id: `session-${connectionId}`,
      context_generation: 1,
      offset: 0,
      message_cursor: 0,
      messages: [],
      requests: [],
    }),
    chatHandler: async (form) => {
      const sessionId = form.get('session_id');
      const suffix = sessionId === 'session-a' ? 'a' : 'b';
      return json({
        ok: true,
        accepted: true,
        session_id: sessionId,
        context_generation: 1,
        run_id: `run-${suffix}`,
        request_id: `request-${suffix}`,
      });
    },
    cancelHandler: async (_url, options, activeConnection) => {
      cancelRequests.push({ activeConnection, body: JSON.parse(options.body) });
      cancelStarted.resolve();
      return pendingCancel.promise;
    },
  });
  try {
    for (let index = 0; index < 20 && page.controller.stateMap.agent?.sessionId !== 'session-a'; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agent, 'A work', [], []));
    let cancelling;
    await act(async () => {
      cancelling = page.controller.cancelMessage(agent, 'request-a', {
        sessionTarget: { sessionId: 'session-a', contextGeneration: 1 },
      });
      await cancelStarted.promise;
    });
    await act(async () => { assert.equal(await page.controller.selectHashiConnection('b'), true); });
    for (let index = 0; index < 20 && page.controller.stateMap.agent?.sessionId !== 'session-b'; index += 1) {
      await act(async () => tick());
    }
    const agentB = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agentB, 'B work', [], []));
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    let outcome;
    await act(async () => {
      pendingCancel.resolve(json({
        ok: true,
        request_id: 'request-a',
        terminal: true,
        state: 'stopped',
      }));
      outcome = await cancelling;
      await tick();
    });
    assert.equal(outcome.staleView, true);
    assert.deepEqual(cancelRequests, [{
      activeConnection: 'a',
      body: { session_id: 'session-a', run_id: 'run-a' },
    }]);
    assert.equal(page.controller.hashi.active_connection, 'b');
    assert.equal(page.controller.stateMap.agent.sessionId, 'session-b');
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    assert.equal(page.controller.stateMap.agent.isTyping, true);
    assert.equal(page.controller.stateMap.agent.messages.some((message) => (
      message.content === chatRuntimeText.chatRequestCancelled
    )), false);
  } finally {
    pendingCancel.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('a late cancel acknowledgement cannot clear a newer request in the same Session', async () => {
  const pendingCancel = deferred();
  const cancelStarted = deferred();
  let admission = 0;
  const page = await environment({
    transcriptHandler: async () => ({
      ok: true,
      session_id: 'session-a',
      context_generation: 1,
      offset: 0,
      message_cursor: 0,
      messages: [],
      requests: [],
    }),
    chatHandler: async (form) => {
      admission += 1;
      const suffix = admission === 1 ? 'a' : 'b';
      return json({
        ok: true,
        accepted: true,
        session_id: form.get('session_id'),
        context_generation: 1,
        run_id: `run-${suffix}`,
        request_id: `request-${suffix}`,
      });
    },
    cancelHandler: async () => {
      cancelStarted.resolve();
      return pendingCancel.promise;
    },
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agent, 'A work', [], []));
    let cancelling;
    await act(async () => {
      cancelling = page.controller.cancelMessage(agent, 'request-a', {
        sessionTarget: { sessionId: 'session-a', contextGeneration: 1 },
      });
      await cancelStarted.promise;
    });
    await act(async () => page.controller.sendMessage(agent, 'B work', [], []));
    assert.equal(page.controller.stateMap.agent.sessionId, 'session-a');
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    let outcome;
    await act(async () => {
      pendingCancel.resolve(json({
        ok: true,
        request_id: 'request-a',
        terminal: true,
        state: 'stopped',
      }));
      outcome = await cancelling;
      await tick();
    });
    assert.equal(outcome.staleView, true);
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    assert.equal(page.controller.stateMap.agent.isTyping, true);
    assert.equal(page.controller.stateMap.agent.messages.some((message) => (
      message.content === chatRuntimeText.chatRequestCancelled
    )), false);
  } finally {
    pendingCancel.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('a late cancel acknowledgement cannot cross a context-generation change', async () => {
  const pendingCancel = deferred();
  const cancelStarted = deferred();
  let contextGeneration = 1;
  let admission = 0;
  const page = await environment({
    transcriptHandler: async () => ({
      ok: true,
      session_id: 'session-a',
      context_generation: contextGeneration,
      offset: 0,
      message_cursor: 0,
      messages: [],
      requests: [],
    }),
    chatHandler: async (form) => {
      admission += 1;
      const suffix = admission === 1 ? 'a' : 'b';
      return json({
        ok: true,
        accepted: true,
        session_id: form.get('session_id'),
        context_generation: contextGeneration,
        run_id: `run-${suffix}`,
        request_id: `request-${suffix}`,
      });
    },
    cancelHandler: async () => {
      cancelStarted.resolve();
      return pendingCancel.promise;
    },
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agent, 'generation one work', [], []));
    let cancelling;
    await act(async () => {
      cancelling = page.controller.cancelMessage(agent, 'request-a', {
        sessionTarget: { sessionId: 'session-a', contextGeneration: 1 },
      });
      await cancelStarted.promise;
    });
    contextGeneration = 2;
    await act(async () => page.controller.selectConversationSession('agent', 'session-a'));
    assert.equal(page.controller.stateMap.agent.contextGeneration, 2);
    await act(async () => page.controller.sendMessage(agent, 'generation two work', [], []));
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    let outcome;
    await act(async () => {
      pendingCancel.resolve(json({
        ok: true,
        request_id: 'request-a',
        terminal: true,
        state: 'stopped',
      }));
      outcome = await cancelling;
      await tick();
    });
    assert.equal(outcome.staleView, true);
    assert.equal(page.controller.stateMap.agent.contextGeneration, 2);
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    assert.equal(page.controller.stateMap.agent.isTyping, true);
    assert.equal(page.controller.stateMap.agent.messages.some((message) => (
      message.content === chatRuntimeText.chatRequestCancelled
    )), false);
  } finally {
    pendingCancel.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('a stale finalizing cancel stops polling before it can target the new Session', async () => {
  const page = await environment({
    transcriptHandler: async (url) => {
      const selected = url.searchParams.get('session_id') || 'session-a';
      return {
        ok: true,
        session_id: selected,
        context_generation: 1,
        offset: 0,
        message_cursor: 0,
        messages: [],
        requests: [],
      };
    },
    chatHandler: async (form) => {
      const sessionId = form.get('session_id');
      const suffix = sessionId === 'session-a' ? 'a' : 'b';
      return json({
        ok: true,
        accepted: true,
        session_id: sessionId,
        context_generation: 1,
        run_id: `run-${suffix}`,
        request_id: `request-${suffix}`,
      });
    },
    cancelHandler: async () => json({
      ok: false,
      error_code: 'final_result_committed',
      status: 'finalizing',
    }, 409),
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agent, 'A work', [], []));
    let cancelling;
    const cancelStartedAt = Date.now();
    await act(async () => {
      cancelling = page.controller.cancelMessage(agent, 'request-a', {
        sessionTarget: { sessionId: 'session-a', contextGeneration: 1 },
      });
      for (let index = 0; index < 20 && !page.controller.stateMap.agent.messages.some((message) => (
        message.content === chatRuntimeText.chatRequestFinalizing
      )); index += 1) await tick();
    });
    assert.equal(page.controller.stateMap.agent.messages.some((message) => (
      message.content === chatRuntimeText.chatRequestFinalizing
    )), true);
    await act(async () => page.controller.selectConversationSession('agent', 'session-b'));
    await act(async () => page.controller.sendMessage(agent, 'B work', [], []));
    let outcome;
    await act(async () => { outcome = await cancelling; });
    assert.equal(outcome.staleView, true);
    assert.ok(Date.now() - cancelStartedAt < 1_500, 'stale cancel polling must stop at the first scope check');
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    assert.equal(page.controller.stateMap.agent.isTyping, true);
    const forbidden = new Set([
      chatRuntimeText.chatRequestFinalizing,
      chatRuntimeText.chatRequestCancelPending,
      chatRuntimeText.chatRequestCancelFailed,
      chatRuntimeText.chatRequestCancelled,
    ]);
    assert.equal(page.controller.stateMap.agent.messages.some((message) => forbidden.has(message.content)), false);
  } finally {
    await page.close();
  }
});

test('a late cancel transport failure cannot write failure state into the new Session', async () => {
  const pendingCancel = deferred();
  const cancelStarted = deferred();
  const page = await environment({
    transcriptHandler: async (url) => {
      const selected = url.searchParams.get('session_id') || 'session-a';
      return {
        ok: true,
        session_id: selected,
        context_generation: 1,
        offset: 0,
        message_cursor: 0,
        messages: [],
        requests: [],
      };
    },
    chatHandler: async (form) => {
      const sessionId = form.get('session_id');
      const suffix = sessionId === 'session-a' ? 'a' : 'b';
      return json({
        ok: true,
        accepted: true,
        session_id: sessionId,
        context_generation: 1,
        run_id: `run-${suffix}`,
        request_id: `request-${suffix}`,
      });
    },
    cancelHandler: async () => {
      cancelStarted.resolve();
      return pendingCancel.promise;
    },
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agent, 'A work', [], []));
    let cancelling;
    await act(async () => {
      cancelling = page.controller.cancelMessage(agent, 'request-a', {
        sessionTarget: { sessionId: 'session-a', contextGeneration: 1 },
      });
      await cancelStarted.promise;
    });
    await act(async () => page.controller.selectConversationSession('agent', 'session-b'));
    await act(async () => page.controller.sendMessage(agent, 'B work', [], []));
    let outcome;
    await act(async () => {
      pendingCancel.reject(new Error('cancel transport failed'));
      outcome = await cancelling;
    });
    assert.equal(outcome.staleView, true);
    assert.equal(page.controller.stateMap.agent.activeRequestId, 'request-b');
    assert.equal(page.controller.stateMap.agent.isTyping, true);
    assert.equal(page.controller.stateMap.agent.messages.some((message) => (
      message.content === chatRuntimeText.chatRequestCancelFailed
    )), false);
  } finally {
    pendingCancel.resolve(json({ ok: false }, 500));
    await page.close();
  }
});

test('actual controller sends a quoted delay through one command invocation and never through model chat', async () => {
  const commands = [];
  let chatPosts = 0;
  const page = await environment({
    commandHandler: async body => { commands.push(body); return { ok: true, messages: [] }; },
    chatHandler: async () => { chatPosts += 1; return json({ ok: true }); },
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const quote = { text: '/stop is old quoted text', role: 'user', session_id: 'quoted-session',
      context_generation: 1, message_ref: 'quoted-message' };
    const text = encodeQuotedReply(quote, '/delay 5 inspect this\nthen report');
    await act(async () => page.controller.sendMessage(page.controller.agents[0], text, [], []));
    assert.equal(commands.length, 1);
    assert.equal(commands[0].command, '/delay 5 inspect this\nthen report');
    assert.deepEqual(commands[0].command_ui.reply_reference, parseQuotedReply(text).quote);
    assert.equal(chatPosts, 0);
    assert.equal(commands[0].command_ui.connection_id, 'a');
  } finally { await page.close(); }
});

test('the real controller keeps a long /steer on the command path and sends an attached /steer with its files', async () => {
  const commands = [];
  const forms = [];
  const page = await environment({
    commandHandler: async body => { commands.push(body); return { ok: true, messages: [] }; },
    chatHandler: async form => {
      forms.push(form);
      return json({ ok: true, accepted: true, session_id: form.get('session_id'),
        context_generation: 1, run_id: 'run-one', request_id: 'request-one' });
    },
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    const longSteer = `/steer ${'direction '.repeat(3000)}\nsecond paragraph`;
    assert.ok(longSteer.length > 16_384);
    await act(async () => page.controller.sendMessage(agent, longSteer, [], []));
    assert.equal(commands.length, 1, 'a long /steer still travels as the command it is');
    assert.equal(commands[0].command, longSteer);
    assert.equal(forms.length, 0);

    const shot = new File([Buffer.from('steer-screenshot-bytes')], 'steer-shot.png', { type: 'image/png' });
    for (const text of ['/steer', '/steer focus on this screenshot']) {
      await act(async () => page.controller.sendMessage(agent, text, [shot], []));
      const form = forms.at(-1);
      assert.equal(commands.length, 1, `${text}: an attached /steer is chat, not a command`);
      assert.equal(form.get('text'), text);
      assert.equal(form.get('caption'), text);
      const files = form.getAll('files');
      assert.equal(files.length, 1, `${text}: the attachment is not dropped`);
      assert.equal(files[0].name, 'steer-shot.png');
      assert.equal(await files[0].text(), 'steer-screenshot-bytes');
    }
  } finally { await page.close(); }
});

test('a terminal reboot rejection is a delivered command outcome, not a send failure', async () => {
  const operation = {
    operation_id: 'd'.repeat(32),
    action: 'reboot',
    mode: 'max',
    status: 'failed',
    terminal: true,
    reason: 'target_busy',
    blocking_targets: [{ agent_id: 'sakura', display_name: '小桜（Paper4）' }],
  };
  const page = await environment({
    commandHandler: async body => {
      assert.equal(body.command, '/reboot max');
      return { ok: true, result: { operation } };
    },
  });
  try {
    for (let index = 0; index < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
      await act(async () => tick());
    }
    const agent = page.controller.agents[0];
    await act(async () => page.controller.sendMessage(agent, '/reboot max', [], []));
    const optimistic = page.controller.stateMap.agent.messages.find(message => (
      message.optimistic && message.content === '/reboot max'
    ));
    assert.equal(optimistic?.deliveryState, 'accepted');
    assert.equal(page.controller.restartProgress?.reason, 'target_busy');
    assert.deepEqual(page.controller.restartProgress?.blocking_targets, operation.blocking_targets);
  } finally {
    await page.close();
  }
});

test('the real controller verifies HERV3 command persistence instead of accepting an HTTP acknowledgement', async () => {
  const agent = { id: 'agent', name: 'agent', online: true, is_active: true, type: 'flex',
    active_backend: 'codex-cli', model: 'cli-model', provider: null, presentation_status: { effort: 'max' } };
  let denyModel = false;
  const commands = [];
  const page = await environment({ agentsByConnection: { a: [agent] },
    commandHandler: async (body, connection) => {
      assert.equal(connection, 'a');
      assert.equal(body.command_ui.connection_id, 'a');
      commands.push(body.command);
      if (body.command === '/backend her-v3') {
        Object.assign(agent, { active_backend: 'her-v3', provider: 'provider-a', model: 'a-default',
          presentation_status: { effort: 'high' } });
      } else if (body.command === '/provider provider-b') {
        Object.assign(agent, { provider: 'provider-b', model: 'b-default', presentation_status: { effort: 'none' } });
      } else if (body.command === '/model shared-model' && !denyModel) agent.model = 'shared-model';
      return { ok: true };
    },
  });
  try {
    let result;
    const target = { engine: 'her-v3', provider: 'provider-b', model: 'shared-model' };
    await act(async () => {
      result = await page.controller.runAgentCommand('agent', '/model shared-model', { runtimeSelection: target });
    });
    assert.deepEqual(commands, ['/backend her-v3', '/provider provider-b', '/model shared-model']);
    assert.deepEqual(result.runtimeConfiguration, { ...target, effort: 'off' });
    assert.equal(page.controller.agents[0].provider, 'provider-b');
    assert.equal(page.controller.agents[0].model, 'shared-model');

    commands.length = 0;
    Object.assign(agent, { provider: 'provider-a', model: 'shared-model' });
    denyModel = true;
    await act(async () => {
      await assert.rejects(page.controller.runAgentCommand('agent', '/model shared-model', { runtimeSelection: target }), error => {
        assert.equal(error.code, 'runtime_configuration_not_applied');
        assert.equal(error.runtimeConfiguration.model, 'b-default');
        return true;
      });
    });
    assert.deepEqual(commands, ['/provider provider-b', '/model shared-model']);
    assert.equal(page.controller.agents[0].model, 'b-default', 'metadata reconciles the persisted partial change');
  } finally { await page.close(); }
});

test('backend switch keeps the old workspace authoritative until the target selection returns', async () => {
  const pending = deferred();
  const page = await environment({ selectConnection: async (id) => {
    if (id === 'b') return pending.promise;
    return { online: true };
  } });
  try {
    let operation;
    await act(async () => {
      operation = page.controller.selectHashiConnection('b');
      await tick();
    });
    assert.equal(page.controller.hashi.active_connection, 'a');
    assert.equal(page.controller.connectionTransition.phase, 'connecting');
    assert.equal(page.controller.hashiSelecting, true);
    assert.equal(await page.controller.selectHashiConnection('b'), false, 'a second switch is fenced');
    assert.deepEqual(page.selectCalls, ['b']);

    await act(async () => {
      pending.resolve({ online: true });
      assert.equal(await operation, true);
    });
    assert.equal(page.controller.hashi.active_connection, 'b');
    assert.equal(page.controller.connectionTransition, null);
    assert.equal(page.controller.hashiSelecting, false);
  } finally {
    await page.close();
  }
});

test('a usable target conversation is not gated by preview, catalogue, or command background work', async () => {
  const previews = deferred();
  const catalogue = deferred();
  const commands = deferred();
  const page = await environment({
    previewHandler: async (_mode, connectionId) => connectionId === 'b'
      ? previews.promise
      : { ok: true, previews: {}, refresh: { refreshing: false, pending: 0 } },
    catalogueHandler: async (connectionId) => connectionId === 'b'
      ? catalogue.promise
      : { backends: {} },
    commandsHandler: async (connectionId) => connectionId === 'b'
      ? commands.promise
      : { commands: [] },
    transcriptHandler: async (_url, connectionId) => ({
      ok: true,
      messages: [{ role: 'assistant', text: `ready-${connectionId}`, message_ref: `ready-${connectionId}` }],
      offset: 1,
      session_id: `session-${connectionId}`,
      context_generation: 1,
      requests: [],
      activity_replay_complete: true,
    }),
  });
  try {
    let switched;
    await act(async () => {
      switched = await Promise.race([
        page.controller.selectHashiConnection('b'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('foreground_switch_timed_out')), 250)),
      ]);
    });
    assert.equal(switched, true);
    assert.equal(page.controller.connectionTransition, null);
    assert.match(page.controller.stateMap.agent.messages.map((message) => message.content).join(' '), /ready-b/);
  } finally {
    previews.resolve({ ok: true, previews: {}, refresh: { refreshing: false, pending: 0 } });
    catalogue.resolve({ backends: {} });
    commands.resolve({ commands: [] });
    await page.close();
  }
});

test('an unavailable target rolls routing and presentation back before offering retry or return', async () => {
  const page = await environment({ selectConnection: async (id) => ({ online: id === 'a' }) });
  try {
    let switched;
    await act(async () => { switched = await page.controller.selectHashiConnection('b'); });
    assert.equal(switched, false);
    assert.deepEqual(page.selectCalls, ['b', 'a']);
    assert.equal(page.controller.hashi.active_connection, 'a');
    assert.equal(page.controller.connectionTransition.status, 'failed');
    assert.equal(page.controller.connectionTransition.rollbackReady, true);

    await act(async () => page.controller.dismissConnectionTransition());
    assert.equal(page.controller.connectionTransition, null);
  } finally {
    await page.close();
  }
});

test('a target whose system is offline still completes selection and reports the honest offline state', async () => {
  const agent = (id) => ({ id, name: id, display_name: id.toUpperCase(), online: true, is_active: true, type: 'flex' });
  const page = await environment({
    agentsByConnection: { a: [agent('agent-a')], b: [agent('agent-b')] },
    systemByConnection: { b: { bridge: { online: false, status: 'offline' } } },
  });
  try {
    assert.equal(page.controller.telegramActiveId, 'agent-a');
    let switched;
    await act(async () => { switched = await page.controller.selectHashiConnection('b'); });
    // Secondary workspace status (system offline) must not roll back a
    // confirmed connection selection (F28).
    assert.equal(switched, true);
    assert.equal(page.controller.hashi.active_connection, 'b');
    assert.deepEqual(page.controller.agents.map(({ id }) => id), ['agent-b']);
    assert.equal(page.controller.system.bridge.online, false, 'must report the target offline state, not the old instance');
    assert.equal(page.controller.connectionTransition, null);
  } finally {
    await page.close();
  }
});


test('page refresh discovers an ongoing reboot after the registry beats the verified config snapshot', { timeout: 8000 }, async () => {
  let operation = {action:'reboot', mode:'max', operation_id:'f'.repeat(32), source_agent:'agent',
    status:'running', terminal:false, latest_sequence:3};
  let receiptReads=0;
  const page=await environment({
    configDelayMs:80,
    connectionRegistryHandler:async ({activeConnection,connections})=>({
      ok:true,active_connection:activeConnection,connections,
      authorization_namespace:'auth-a',authenticated_instance_id:'instance-a',
    }),
    rebootOperationsHandler:async()=>[operation],
    rebootOperationHandler:async()=>{
      receiptReads++;
      return {ok:true,operation};
    },
  });
  try {
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,350));});
    for(let i=0;i<25&&!page.controller.restartProgress;i++) await act(async()=>tick());
    assert.equal(page.controller.restartProgress?.operation_id,operation.operation_id,
      'verified config must restart discovery immediately instead of waiting 120 seconds');
    assert.ok(receiptReads>0,'the discovered receipt must acquire its serial observer');
    operation={...operation,status:'succeeded',terminal:true,connection_restored:true,latest_sequence:4};
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress?.status,'succeeded');
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,150));});
    assert.equal(page.configCompleted,page.configCalls,'the completion refresh has settled before unmount');
  } finally { await page.close(); }
});


test('a finished reboot keeps reading until a late Remote failure is visible', { timeout: 8000 }, async () => {
  let operation = { action: 'reboot', mode: 'max', operation_id: 'd'.repeat(32), source_agent: 'agent',
    status: 'running', terminal: false, latest_sequence: 2 };
  let reads = 0;
  const page = await environment({
    initialStorage: { 'workbench-layout': 'telegram' },
    rebootOperationsHandler: async () => [operation],
    rebootOperationHandler: async () => { reads++; return { ok: true, operation }; },
  });
  try {
    for (let i = 0; i < 30 && !page.controller.restartProgress; i++) await act(async () => tick());
    assert.equal(page.controller.restartProgress?.operation_id, operation.operation_id);

    // The reboot answers while its Remote catch-up is still settling.
    operation = { ...operation, status: 'succeeded', terminal: true, connection_restored: true,
      latest_sequence: 3, remote: { status: 'pending' } };
    await resumeVisiblePolling(page);
    assert.equal(page.controller.restartProgress?.status, 'succeeded');
    assert.equal(page.controller.restartProgress?.remote?.status, 'pending');

    const readsAfterPending = reads;
    // The catch-up answers with a failure only after the reboot already did.
    operation = { ...operation, latest_sequence: 4,
      remote: { status: 'failed', reason: 'remote_commit_mismatch' },
      warnings: ['remote_restart_failed:remote_commit_mismatch'] };
    await resumeVisiblePolling(page);
    assert.ok(reads > readsAfterPending, 'a pending catch-up must keep the receipt being read');
    assert.equal(page.controller.restartProgress?.remote?.status, 'failed');
    assert.deepEqual(page.controller.restartProgress?.warnings,
      ['remote_restart_failed:remote_commit_mismatch']);
  } finally { await page.close(); }
});


test('cold restart reference survives refresh even when initial operation discovery is empty', {timeout:8000}, async()=>{
  const recentStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const operation={action:'restart',kind:'cold',mode:'cold',
    operation_id:`rst_${recentStamp}_abcdef123456`,source_agent:'agent',
    status:'running',terminal:false,latest_sequence:2};
  let current=operation,reads=0;
  const first=await environment({rebootOperationsHandler:async()=>[operation],
    rebootOperationHandler:async()=>({ok:true,operation:current})});
  let stored;
  try{
    for(let i=0;i<30&&!first.controller.restartProgress;i++)await act(async()=>tick());
    assert.equal(first.controller.restartProgress?.operation_id,operation.operation_id);
    await act(async()=>tick());
    stored=first.sessionStorage.getItem('hashi.pendingLifecycle.v1');
    assert.ok(stored,'pending observation reference is saved');
  }finally{await first.close();}
  const refreshed=await environment({configDelayMs:60,
    initialSessionStorage:{'hashi.pendingLifecycle.v1':stored},
    rebootOperationsHandler:async()=>[],
    rebootOperationHandler:async()=>{reads++;return {ok:true,operation:current};}});
  try{
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,180));});
    assert.equal(refreshed.controller.restartProgress?.operation_id,operation.operation_id);
    assert.ok(reads>0,'exact saved receipt is observed independently of discovery');
    current={...operation,status:'succeeded',terminal:true,latest_sequence:5,connection_restored:true};
    await resumeVisiblePolling(refreshed);
    assert.equal(refreshed.controller.restartProgress?.status,'succeeded');
    assert.deepEqual(JSON.parse(refreshed.sessionStorage.getItem('hashi.pendingLifecycle.v1')),[]);
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,150));});
  }finally{await refreshed.close();}
});

test('an active cold restart expiry retires the reference and resumes discovery', { timeout: 8_000 }, async () => {
  const deadline = Date.parse('2026-11-28T12:00:00Z');
  const receipt = {
    action: 'restart', kind: 'cold', mode: 'cold', source_agent: 'agent',
    operation_id: 'rst_20261127T120000Z_abcdef123456', latest_sequence: 6,
    status: 'failed', terminal: true, reason: 'restart_unconfirmed',
  };
  const originalNow = Date.now;
  let now = deadline - 1;
  let reads = 0;
  let page;
  Date.now = () => now;
  try {
    page = await environment({
      rebootOperationsHandler: async () => [receipt],
      rebootOperationHandler: async () => { reads++; return { ok: true, operation: receipt }; },
    });
    for (let i = 0; i < 30 && (!reads || !page.controller.pendingRestartReference); i++) await act(async () => tick());
    assert.ok(reads > 0);
    assert.equal(page.controller.pendingRestartReference, true);
    assert.equal(JSON.parse(page.sessionStorage.getItem('hashi.pendingLifecycle.v1'))[0].operationId, receipt.operation_id);

    const readsBeforeExpiry = reads;
    now = deadline;
    await resumeVisiblePolling(page);
    assert.equal(page.controller.pendingRestartReference, false);
    assert.deepEqual(JSON.parse(page.sessionStorage.getItem('hashi.pendingLifecycle.v1')), []);
    assert.deepEqual(page.controller.restartProgress, { ...receipt, observation: 'unknown' });

    const discoveryBeforeResume = page.rebootPollCalls.length;
    await resumeVisiblePolling(page);
    assert.ok(page.rebootPollCalls.length > discoveryBeforeResume);
    assert.equal(reads, readsBeforeExpiry);
    assert.equal(page.controller.pendingRestartReference, false);
  } finally {
    Date.now = originalNow;
    await page?.close();
  }
});

test('foreground resume cancels an expired multi-Agent sweep before the selected conversation catch-up', { timeout: 6000 }, async () => {
  const ids = ['agent', 'second', 'third', 'fourth'];
  const reads = [], blocked = [];
  let phase = 'initial', started = false;
  const originalNow = Date.now;
  let elapsed = 0;
  const payload = (id, text, offset = 1) => ({
    ok: true, session_id: `session-${id}`, context_generation: 1,
    offset, message_cursor: offset, requests: [], activity_replay_complete: true,
    messages: [{ role: 'assistant', content: text, canonical: true,
      message_ref: `${id}-${offset}`, session_id: `session-${id}`, context_generation: 1 }],
  });
  const page = await environment({
    refreshMode: 'normal', presentActive: true, initialPresentedId: 'agent',
    agentsByConnection: { a: ids.map(id => ({
      id, name: id, display_name: id, online: true, is_active: true, type: 'flex',
    })) },
    transcriptHandler: async url => {
      const id = url.pathname.split('/')[3];
      if (phase === 'initial') return payload(id, 'initial');
      reads.push({ id, phase });
      if (phase === 'blocked' || id !== 'agent') {
        started = true;
        const pending = deferred(); blocked.push({ id, pending });
        return pending.promise; // A transport that ignores abort.
      }
      return payload(id, 'fresh after foreground recovery', 2);
    },
  });
  const change = state => {
    Object.defineProperty(page.document, 'visibilityState', { configurable: true, value: state });
    page.document.dispatchEvent(new page.document.defaultView.Event('visibilitychange'));
  };
  try {
    for (const id of [...ids, 'agent']) {
      await act(async () => { page.controller.setTelegramActiveId(id); await tick(); });
      for (let i = 0; i < 100 && !page.controller.stateMap[id]?.hasTranscriptSnapshot; i++) {
        await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
      }
      assert.ok(page.controller.stateMap[id]?.hasTranscriptSnapshot, `loaded retained view: ${id}`);
    }
    assert.ok(ids.every(id => page.controller.stateMap[id]?.hasTranscriptSnapshot), 'all four retained views must be real loaded state');
    phase = 'blocked';
    await act(async () => { change('hidden'); change('visible'); await tick(); });
    for (let i = 0; i < 50 && !started; i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    }
    assert.equal(started, true);
    Date.now = () => originalNow() + elapsed;
    await act(async () => {
      change('hidden'); elapsed = 120000; phase = 'recovered'; change('visible');
      await tick(); await tick();
    });
    for (let i = 0; i < 50 && !page.controller.stateMap.agent.messages.some(message =>
      message.content === 'fresh after foreground recovery'); i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    }
    assert.ok(page.controller.stateMap.agent.messages.some(message =>
      message.content === 'fresh after foreground recovery'),
    'an expired old sweep must not start another background Agent before the focused catch-up');
    assert.equal(reads.find(read => read.phase === 'recovered')?.id, 'agent');
    await act(async () => {
      for (const { id, pending } of blocked) pending.resolve(payload(id, 'late cancelled content', 3));
      await tick(); await tick();
    });
    assert.equal(page.controller.stateMap.agent.messages.some(message =>
      message.content === 'late cancelled content'), false);
  } finally {
    Date.now = originalNow;
    for (const { id, pending } of blocked) pending.resolve(payload(id, 'cleanup'));
    await page.close();
  }

});


test('a never-settling optional warm cache cannot gate verified online startup', async () => {
  const page = await environment({ indexedDBFactory: { open() { return {}; } },
    presentActive: true, initialPresentedId: 'agent' });
  try {
    assert.equal(page.controller.system.bridge.online, true);
    assert.equal(page.controller.hashi.active_connection, 'a');
    assert.ok(page.controller.agents.some(agent => agent.id === 'agent'));
  } finally { await page.close(); }
});


// The IDB open callback is released explicitly, after a Session selection has
// been published but before any transcript for that selection can complete.
for (const scenario of ['different Session', 'same Session new selection epoch', 'new context generation']) {
  test(`delayed IDB warm restore respects ${scenario}`, async () => {
    const database = new IDBFactory();
    const namespace = stableViewNamespace('a', 'https://a.invalid', {
      authorization: 'auth-a', instance: 'instance-a',
    });
    await createConversationWarmStorage({ indexedDB: database }).putMany([
      conversationWarmRecord(namespace, 'agent', {
        sessionId: 'session-a', contextGeneration: 7, hasTranscriptSnapshot: true,
        historyOffset: 42, messages: [{ role: 'assistant', content: 'obsolete IDB history',
          sessionId: 'session-a', contextGeneration: 7, messageRef: 'cached-a' }],
      }),
    ]);
    const cachedRows = await createConversationWarmStorage({ indexedDB: database }).loadNamespace(namespace);
    assert.equal(cachedRows[0]?.state.messages[0]?.content, 'obsolete IDB history');
    const opened = deferred(), read = deferred(), network = deferred();
    let releaseWarm = () => {};
    let delayed = false;
    const indexedDBFactory = { open(name, ...args) {
      const request = database.open(name, ...args);
      if (name !== 'workbench-conversation-warm-v1' || delayed) return request;
      delayed = true;
      const proxy = {};
      Object.defineProperties(proxy, {
        error: { get: () => request.error },
        result: { get: () => new Proxy(request.result, { get(target, key) {
          if (key === 'transaction') return (...args) => {
            const transaction = target.transaction(...args);
            transaction.addEventListener('complete', () => read.resolve());
            return transaction;
          };
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        } }) },
      });
      request.onerror = event => proxy.onerror?.(event);
      request.onupgradeneeded = event => proxy.onupgradeneeded?.(event);
      request.onsuccess = () => {
        let released = false;
        releaseWarm = () => { if (!released) { released = true; proxy.onsuccess?.(); } };
        opened.resolve();
      };
      return proxy;
    } };
    const payload = sessionId => ({ ok: true, session_id: sessionId,
      context_generation: scenario === 'new context generation' ? 8 : 7,
      offset: 1, message_cursor: 1, requests: [], activity_replay_complete: true,
      messages: [{ role: 'assistant', text: `fresh ${sessionId}`, canonical: true,
        message_ref: `fresh-${sessionId}`, source_sequence: 1, session_id: sessionId,
        context_generation: scenario === 'new context generation' ? 8 : 7 }],
    });
    const page = await environment({
      indexedDBFactory, presentActive: true, initialPresentedId: 'agent',
      agentsByConnection: { a: [{ id: 'agent', name: 'agent', online: true,
        is_active: true, type: 'flex', frontend_session_id: 'session-a',
        frontend_context_generation: scenario === 'new context generation' ? 8 : 7 }] },
      transcriptHandler: async url => {
        await network.promise;
        return payload(url.searchParams.get('session_id') || 'session-a');
      },
    });
    let selecting;
    const selected = scenario === 'different Session' ? 'session-b' : 'session-a';
    try {
      await act(async () => opened.promise);
      if (scenario !== 'new context generation') {
        await act(async () => {
          selecting = page.controller.selectConversationSession('agent', selected).catch(error => error);
          await tick();
        });
        assert.equal(page.controller.stateMap.agent.sessionId, selected);
        assert.equal(page.controller.stateMap.agent.hasTranscriptSnapshot, undefined);
      }
      await act(async () => { releaseWarm(); await read.promise; await tick(); });
      const state = page.controller.stateMap.agent;
      assert.equal(state.messages.some(message => message.content === 'obsolete IDB history'), false,
        'a delayed optional cache cannot adopt an obsolete Session or generation');
      if (scenario !== 'new context generation') {
        assert.equal(state.sessionId, selected);
        assert.equal(state.historyStatus, 'loading');
      }
      await act(async () => { network.resolve(); if (selecting) await selecting; await tick(); });
      for (let index = 0; index < 40 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; index += 1) {
        await act(async () => tick());
      }
      assert.equal(page.controller.stateMap.agent.sessionId, selected);
      assert.equal(page.controller.stateMap.agent.contextGeneration, scenario === 'new context generation' ? 8 : 7);
      assert.ok(page.controller.stateMap.agent.messages.some(message => message.content === `fresh ${selected}`));
    } finally {
      releaseWarm(); network.resolve();
      if (selecting) await selecting;
      await page.close();
    }
  });
}

test('connection selection completes before delayed system, sessions and transcript hydration', async () => {
  const systemGate = deferred();
  const sessionsGate = deferred();
  const transcriptGate = deferred();
  let systemSettled = false;
  let sessionsSettled = false;
  let transcriptSettled = false;
  systemGate.promise.then(() => { systemSettled = true; });
  sessionsGate.promise.then(() => { sessionsSettled = true; });
  transcriptGate.promise.then(() => { transcriptSettled = true; });

  const agent = (connectionId) => ({
    id: 'agent',
    name: 'agent',
    display_name: 'Agent',
    online: true,
    is_active: true,
    type: 'flex',
    session_id: `session-${connectionId}`,
    context_generation: 1,
  });
  const transcript = (connectionId) => ({
    ok: true,
    messages: [],
    offset: 0,
    session_id: `session-${connectionId}-agent`,
    context_generation: 1,
    requests: [],
    activity_replay_complete: true,
  });
  const page = await environment({
    agentsByConnection: { a: [agent('a')], b: [agent('b')] },
    systemHandler: async (connectionId) => {
      if (connectionId === 'b') return systemGate.promise;
      return {};
    },
    sessionsHandler: async (connectionId) => {
      if (connectionId === 'b') return sessionsGate.promise;
      return { sessions: { agent: { session_id: 'session-a-agent' } } };
    },
    transcriptHandler: async (_url, connectionId) => {
      if (connectionId === 'b') return transcriptGate.promise;
      return transcript(connectionId);
    },
  });
  try {
    for (let index = 0; index < 40 && page.controller.system === null; index += 1) {
      await act(async () => { await tick(); });
    }
    assert.notEqual(page.controller.system, null, 'previous instance system must hydrate before switching');
    assert.equal(page.controller.sessions.agent?.session_id, 'session-a-agent', 'previous instance sessions must hydrate before switching');

    await act(async () => {
      assert.equal(await page.controller.selectHashiConnection('b'), true);
    });

    assert.equal(page.controller.hashi.active_connection, 'b');
    assert.equal(systemSettled, false, 'selection must not wait for /api/system');
    assert.equal(sessionsSettled, false, 'selection must not wait for /api/sessions');
    assert.equal(transcriptSettled, false, 'selection must not wait for the foreground transcript');

    assert.equal(page.controller.system, null, 'previous instance system must be cleared on switch');
    assert.deepEqual(page.controller.sessions, {}, 'previous instance sessions must be cleared on switch');

    systemGate.resolve({});
    sessionsGate.resolve({ sessions: { agent: { session_id: 'session-b-agent' } } });
    transcriptGate.resolve(transcript('b'));
    await act(async () => { await tick(); await tick(); await tick(); });

    assert.equal(page.controller.hashi.active_connection, 'b');
  } finally {
    systemGate.resolve({});
    sessionsGate.resolve({ sessions: {} });
    transcriptGate.resolve(transcript('b'));
    await page.close();
  }
});

test('the Session manager stays actionable through switch, refresh and archive', async () => {
  const menuId = 'menuabcdefghijklmnop';
  const commands = [];
  const card = (revision, text, buttons) => ({
    message_ref: `command-ui:${menuId}`, channel: 'command-ui', op: 'upsert', text,
    command_ui: {
      version: 1, menu_id: menuId, revision, expires_at: Date.now() + 60_000,
      rows: [buttons.map(([label, id]) => ({ text: label, button_id: `act_${id}abcdefghijklmno` }))],
    },
  });
  const receipts = [
    { messages: [card(1, 'Current: Session A', [['✓ Session A', 'a'], ['Session B', 'b']])] },
    { messages: [
      { message_ref: 'unrelated-notice', text: 'Other command result' },
      card(2, 'Current: Session B', [['✓ Session B', 'b'], ['Refresh', 'refresh']]),
    ], active_session: { session_id: 'session-b', context_generation: 3 } },
    { messages: [card(3, 'Current: Session B', [['✓ Session B', 'b'], ['Archive', 'archive']])] },
    { messages: [card(4, 'Archive Session B?', [['Archive it', 'confirm']])] },
    { messages: [card(5, 'Session B archived. Current: Session A', [['✓ Session A', 'a']])],
      active_session: { session_id: 'session-a', context_generation: 1 } },
  ];
  const page = await environment({
    transcriptHandler: async (url) => {
      const selected = url.searchParams.get('session_id') || 'session-a';
      return { ok: true, session_id: selected, context_generation: selected === 'session-b' ? 3 : 1,
        offset: 0, message_cursor: 0, messages: [], requests: [], activity_replay_complete: true };
    },
    commandHandler: async (body) => {
      commands.push(body.command_ui);
      return { ok: true, command_ui_version: 2, ...receipts[commands.length - 1] };
    },
  });
  const view = () => page.controller.stateMap.agent;
  function displayedCard() {
    const visible = view().messages.filter((message) => message.commandUI?.menu_id === menuId);
    assert.equal(visible.length, 1, 'exactly one copy of the original card must be on screen');
    return visible[0];
  }
  async function click(label) {
    const menu = displayedCard().commandUI;
    const button = menu.rows.flat().find((item) => item.text === label);
    assert.ok(button, `expected an actionable ${label} button`);
    await act(async () => {
      await page.controller.runCommandInteraction('agent', {
        op: 'act', menu_id: menu.menu_id, revision: menu.revision, button_id: button.button_id,
      });
    });
  }
  try {
    for (let i = 0; i < 20 && !view()?.hasTranscriptSnapshot; i++) {
      await act(async () => tick());
    }
    await act(async () => {
      await page.controller.runCommandInteraction('agent', { op: 'open', command: '/sessions' });
    });
    assert.equal(view().sessionId, 'session-a');
    assert.match(displayedCard().content, /Current: Session A/);
    await click('Session B');
    assert.equal(view().sessionId, 'session-b');
    assert.equal(view().contextGeneration, 3);
    assert.match(displayedCard().content, /Current: Session B/);
    assert.equal(displayedCard().commandUI.rows[0][0].text, '✓ Session B');
    assert.ok(!view().messages.some(({ messageRef }) => messageRef === 'unrelated-notice'));

    await click('Refresh');
    await click('Archive');
    assert.match(displayedCard().content, /Archive Session B\?/);
    await click('Archive it');
    assert.equal(view().sessionId, 'session-a');
    assert.match(displayedCard().content, /Session B archived/);
    assert.deepEqual(commands.map(({ session_id, context_generation }) => [session_id, context_generation]), [
      ['session-a', 1], ['session-a', 1], ['session-b', 3], ['session-b', 3], ['session-b', 3],
    ]);
    assert.deepEqual(commands.slice(1).map(({ menu_id, revision }) => [menu_id, revision]), [
      [menuId, 1], [menuId, 2], [menuId, 3], [menuId, 4],
    ]);
  } finally { await page.close(); }
});

test('a malformed or unchanged Session binding never moves the page', async () => {
  const commands = [];
  const page = await environment({
    transcriptHandler: async (url) => {
      const selected = url.searchParams.get('session_id') || 'session-a';
      return { ok: true, session_id: selected, context_generation: 1, offset: 0,
        message_cursor: 0, messages: [], requests: [], activity_replay_complete: true };
    },
    commandHandler: async (body) => {
      commands.push(body);
      return { ok: true, command_ui_version: 2, messages: [],
        active_session: { session_id: 'session-a', context_generation: 1 } };
    },
  });
  try {
    for (let i = 0; i < 20 && !page.controller.stateMap.agent?.hasTranscriptSnapshot; i++) {
      await act(async () => tick());
    }
    await act(async () => {
      await page.controller.runCommandInteraction('agent', { op: 'act', menu_id: 'menuabcdefghijklmnop', revision: 1, button_id: 'act_tokentokentoken' });
    });
    assert.equal(page.controller.stateMap.agent.sessionId, 'session-a');

    // A response with no usable record is ignored rather than trusted.
    await act(async () => {
      await page.controller.runCommandInteraction('agent', { op: 'open', command: '/sessions' });
    });
    assert.equal(page.controller.stateMap.agent.sessionId, 'session-a');
    assert.equal(commands.at(-1).command_ui.session_id, 'session-a');
  } finally { await page.close(); }
});

// With SSE connected the stream already carries progress; the activity
// scheduler exists to watch a Run that is still running. An idle phone was
// being woken every few seconds to read a Run the server had already finished.
test('with SSE connected an idle conversation runs no activity scheduler until a Run is live again', { timeout: 25000 }, async () => {
  const identity = { session_id: 'session-a-agent', context_generation: 1 };
  const finishedId = 'req-activity-gate';
  const nextId = 'req-activity-gate-2';
  const sources = [];
  const previousEventSource = globalThis.EventSource;
  class FakeEventSource extends EventTarget {
    constructor(url) { super(); this.url = url; this.readyState = 0; this.closed = false; sources.push(this); }
    close() { this.closed = true; this.readyState = 2; }
  }
  globalThis.EventSource = FakeEventSource;
  let live = true;
  let secondRun = false;
  let activityReads = 0;
  let page;
  const waitUntil = async (predicate, label) => {
    for (let i = 0; i < 400 && !predicate(); i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    }
    assert.ok(predicate(), label);
  };
  const sessionChange = () => new MessageEvent('hashi.session_change', {
    data: JSON.stringify({ type: 'hashi.session_change', agent_id: 'agent' }),
  });
  try {
    page = await environment({
      refreshMode: 'normal', presentActive: true, initialPresentedId: 'agent',
      initialStorage: { 'workbench-layout': 'telegram' },
      transcriptHandler: async () => {
        const started = new Date(Date.now() - 60_000).toISOString();
        const completed = new Date(Date.now() - 30_000).toISOString();
        const row = (requestId, runId, state) => ({
          request_id: requestId, run_id: runId, state, ...identity, sequence: 0,
          started_at: started, ...(state === 'running' ? {} : { completed_at: completed }),
        });
        return {
          ok: true, ...identity, offset: 0, message_cursor: live || !secondRun ? 0 : 1,
          messages: live ? [] : [{
            role: 'assistant', kind: 'final', request_id: finishedId,
            content: 'the Run finished', ...identity, revision: 1,
          }],
          requests: [
            row(finishedId, 'run-activity-gate', live ? 'running' : 'completed'),
            ...(secondRun ? [row(nextId, 'run-activity-gate-2', 'running')] : []),
          ],
          history_complete: true, activity_replay_complete: true,
        };
      },
      activityHandler: async () => {
        activityReads += 1;
        return json({
          ok: true, request_id: finishedId, ...identity, state: live ? 'running' : 'completed',
          events: [], latest_sequence: 0, replay_complete: false,
        });
      },
    });
    await waitUntil(() => activityReads > 0, 'a live Run is watched by the activity scheduler');
    await waitUntil(() => sources.length === 1, 'the events hub opened a stream');
    sources[0].readyState = 1;
    sources[0].dispatchEvent(new Event('open'));
    sources[0].dispatchEvent(new MessageEvent('hashi.sse_state', {
      data: JSON.stringify({ type: 'hashi.sse_state', state: 'connected' }),
    }));
    await act(async () => { await tick(); });
    assert.equal(page.controller.stateMap.agent.isTyping, true, 'the Run is reported as running');

    live = false;
    sources[0].dispatchEvent(sessionChange());
    await waitUntil(() => page.controller.stateMap.agent?.isTyping === false
      && page.controller.stateMap.agent?.messages?.some(message => message.content === 'the Run finished'),
    'the finished Run lands in the conversation');
    const settledReads = activityReads;
    // The finished Run still owes its terminal activity cursor, but with SSE
    // connected nothing polls it on a timer: the page sleeps until a
    // notification arrives, and one notification reads the cursor once.
    await act(async () => new Promise(resolve => setTimeout(resolve, 5500)));
    assert.equal(activityReads, settledReads,
      'an idle conversation with SSE connected runs no periodic activity timer');
    sources[0].dispatchEvent(sessionChange());
    await act(async () => new Promise(resolve => setTimeout(resolve, 400)));
    assert.ok(activityReads - settledReads <= 1,
      'one SSE notification catches the open cursor up at most once');
    const catchUpReads = activityReads;
    await act(async () => new Promise(resolve => setTimeout(resolve, 600)));
    assert.equal(activityReads, catchUpReads,
      'the notification catch-up does not leave a polling loop behind');

    secondRun = true;
    sources[0].dispatchEvent(sessionChange());
    await waitUntil(() => activityReads > catchUpReads, 'a new live Run arms the activity scheduler again');
  } finally {
    try { await page?.close(); } finally {
      resetWorkbenchEventHubForTests();
      if (previousEventSource === undefined) delete globalThis.EventSource;
      else globalThis.EventSource = previousEventSource;
    }
  }
});

// P1 (R2): a final can land before the last public commentary it precedes
// becomes readable. Keeping the event-driven catch-up apart from the periodic
// scheduler means that terminal cursor is still reachable without an idle
// timer: one SSE notification completes it, the commentary lands before the
// final, and the page sleeps again.
test('a late public commentary is caught up once by the SSE notification without arming an idle timer', { timeout: 30000 }, async () => {
  const identity = { session_id: 'session-a-agent', context_generation: 1 };
  const requestId = 'req-late-commentary';
  const sources = [];
  const previousEventSource = globalThis.EventSource;
  class FakeEventSource extends EventTarget {
    constructor(url) { super(); this.url = url; this.readyState = 0; this.closed = false; sources.push(this); }
    close() { this.closed = true; this.readyState = 2; }
  }
  globalThis.EventSource = FakeEventSource;
  let live = true;
  let commentaryReadable = false;
  let activityReads = 0;
  let page;
  const waitUntil = async (predicate, label) => {
    for (let i = 0; i < 400 && !predicate(); i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    }
    assert.ok(predicate(), label);
  };
  const sessionChange = () => new MessageEvent('hashi.session_change', {
    data: JSON.stringify({ type: 'hashi.session_change', agent_id: 'agent' }),
  });
  try {
    page = await environment({
      refreshMode: 'normal', presentActive: true, initialPresentedId: 'agent',
      initialStorage: { 'workbench-layout': 'telegram' },
      transcriptHandler: async () => {
        const started = new Date(Date.now() - 60_000).toISOString();
        const completed = new Date(Date.now() - 30_000).toISOString();
        return {
          ok: true, ...identity, offset: 0, message_cursor: live ? 0 : 1,
          messages: live ? [] : [{
            role: 'assistant', kind: 'final', request_id: requestId,
            content: 'the Run finished', ...identity, revision: 1,
          }],
          requests: [{
            request_id: requestId, run_id: 'run-late-commentary', state: live ? 'running' : 'completed',
            ...identity, sequence: 0, started_at: started, ...(live ? {} : { completed_at: completed }),
          }],
          history_complete: true, activity_replay_complete: true,
        };
      },
      activityHandler: async () => {
        activityReads += 1;
        // The Run is finished but its last public commentary is not readable
        // yet, so the cursor is not terminal until that commentary publishes.
        return json({
          ok: true, request_id: requestId, ...identity, state: live ? 'running' : 'completed',
          terminal: commentaryReadable, latest_sequence: commentaryReadable ? 1 : 0,
          events: commentaryReadable ? [{ sequence: 1, presentation_channel: 'commentary',
            presentation_enabled: true, summary: 'late public commentary' }] : [],
          replay_complete: commentaryReadable,
        });
      },
    });
    await waitUntil(() => activityReads > 0, 'a live Run is watched by the activity scheduler');
    await waitUntil(() => sources.length === 1, 'the events hub opened a stream');
    sources[0].readyState = 1;
    sources[0].dispatchEvent(new Event('open'));
    sources[0].dispatchEvent(new MessageEvent('hashi.sse_state', {
      data: JSON.stringify({ type: 'hashi.sse_state', state: 'connected' }),
    }));
    await act(async () => { await tick(); });

    // The final lands first; the commentary it precedes is not readable yet.
    live = false;
    sources[0].dispatchEvent(sessionChange());
    await waitUntil(() => page.controller.stateMap.agent?.isTyping === false
      && page.controller.stateMap.agent?.messages?.some(message => message.content === 'the Run finished'),
    'the finished Run lands in the conversation');
    await act(async () => new Promise(resolve => setTimeout(resolve, 400)));
    assert.equal(page.controller.stateMap.agent.requestPresentations[requestId].activityComplete, false,
      'a terminal cursor that still owes its commentary stays open');
    commentaryReadable = true;
    const readsBeforeCatchUp = activityReads;

    sources[0].dispatchEvent(sessionChange());
    await waitUntil(() => page.controller.stateMap.agent?.messages?.some(
      message => message.content === 'late public commentary'),
    'the late public commentary is caught up by the SSE notification');
    await act(async () => new Promise(resolve => setTimeout(resolve, 400)));

    const messages = page.controller.stateMap.agent.messages;
    assert.equal(messages.filter(message => message.content === 'late public commentary').length, 1,
      'the late commentary is added once');
    assert.ok(messages.findIndex(message => message.content === 'late public commentary')
      < messages.findIndex(message => message.content === 'the Run finished'),
    'the commentary sits before the final it precedes');
    const record = page.controller.stateMap.agent.requestPresentations[requestId];
    assert.equal(record.sequence, 1, 'the commentary sequence is recorded');
    assert.equal(record.activityComplete, true, 'the terminal cursor is complete');
    assert.equal(activityReads, readsBeforeCatchUp + 1, 'one notification reads the cursor exactly once');

    // Idle again: nothing wakes the page on a timer, and a complete cursor is
    // never read again even when another notification arrives.
    await act(async () => new Promise(resolve => setTimeout(resolve, 5500)));
    assert.equal(activityReads, readsBeforeCatchUp + 1, 'an idle conversation schedules no activity timer');
    sources[0].dispatchEvent(sessionChange());
    await act(async () => new Promise(resolve => setTimeout(resolve, 400)));
    assert.equal(activityReads, readsBeforeCatchUp + 1, 'a complete cursor is never read again');
  } finally {
    try { await page?.close(); } finally {
      resetWorkbenchEventHubForTests();
      if (previousEventSource === undefined) delete globalThis.EventSource;
      else globalThis.EventSource = previousEventSource;
    }
  }
});

// P1 (R2, second half): a notification that arrives while the first catch-up
// read is still in flight must not be dropped. That read snapshotted before
// the commentary published, so the wake is coalesced and consumed once the
// batch settles: exactly one more read, no overlap, and no idle timer after.
test('a notification arriving while a catch-up read is in flight is consumed once the read settles', { timeout: 45000 }, async () => {
  const identity = { session_id: 'session-a-agent', context_generation: 1 };
  const requestId = 'req-late-commentary';
  const sources = [];
  const previousEventSource = globalThis.EventSource;
  class FakeEventSource extends EventTarget {
    constructor(url) { super(); this.url = url; this.readyState = 0; this.closed = false; sources.push(this); }
    close() { this.closed = true; this.readyState = 2; }
  }
  globalThis.EventSource = FakeEventSource;
  let live = true;
  let commentaryReadable = false;
  let activityReads = 0;
  let activeReads = 0;
  let maxConcurrentReads = 0;
  let delayNextReadMs = 0;
  let onSlowReadStart = null;
  let page;
  const waitUntil = async (predicate, label, tries = 400) => {
    for (let i = 0; i < tries && !predicate(); i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    }
    assert.ok(predicate(), label);
  };
  const sessionChange = () => new MessageEvent('hashi.session_change', {
    data: JSON.stringify({ type: 'hashi.session_change', agent_id: 'agent' }),
  });
  try {
    page = await environment({
      refreshMode: 'normal', presentActive: true, initialPresentedId: 'agent',
      initialStorage: { 'workbench-layout': 'telegram' },
      transcriptHandler: async () => {
        const started = new Date(Date.now() - 60_000).toISOString();
        const completed = new Date(Date.now() - 30_000).toISOString();
        return {
          ok: true, ...identity, offset: 0, message_cursor: live ? 0 : 1,
          messages: live ? [] : [{
            role: 'assistant', kind: 'final', request_id: requestId,
            message_ref: 'late-commentary-run-final', content: 'the Run finished',
            ...identity, revision: 1,
          }],
          requests: [{
            request_id: requestId, run_id: 'run-late-commentary', state: live ? 'running' : 'completed',
            ...identity, sequence: 0, started_at: started, ...(live ? {} : { completed_at: completed }),
          }],
          history_complete: true, activity_replay_complete: true,
        };
      },
      activityHandler: async () => {
        activityReads += 1;
        activeReads += 1;
        maxConcurrentReads = Math.max(maxConcurrentReads, activeReads);
        // The snapshot is fixed when the request starts: a read already in
        // flight answers with what was readable then, even if the commentary
        // publishes while it is away.
        const readableAtRequest = commentaryReadable;
        const delayMs = delayNextReadMs;
        delayNextReadMs = 0;
        try {
          if (delayMs > 0) {
            const started = onSlowReadStart;
            onSlowReadStart = null;
            started?.();
            await new Promise(resolve => setTimeout(resolve, delayMs));
          }
          return json({
            ok: true, request_id: requestId, ...identity, state: live ? 'running' : 'completed',
            terminal: readableAtRequest, latest_sequence: readableAtRequest ? 1 : 0,
            events: readableAtRequest ? [{ sequence: 1, presentation_channel: 'commentary',
              presentation_enabled: true, summary: 'late public commentary' }] : [],
            replay_complete: readableAtRequest,
          });
        } finally {
          activeReads -= 1;
        }
      },
    });
    await waitUntil(() => activityReads > 0, 'a live Run is watched by the activity scheduler');
    await waitUntil(() => sources.length === 1, 'the events hub opened a stream');
    sources[0].readyState = 1;
    sources[0].dispatchEvent(new Event('open'));
    sources[0].dispatchEvent(new MessageEvent('hashi.sse_state', {
      data: JSON.stringify({ type: 'hashi.sse_state', state: 'connected' }),
    }));
    await act(async () => { await tick(); });

    live = false;
    sources[0].dispatchEvent(sessionChange());
    await waitUntil(() => page.controller.stateMap.agent?.isTyping === false
      && page.controller.stateMap.agent?.messages?.some(message => message.content === 'the Run finished'),
    'the finished Run lands in the conversation');
    await act(async () => new Promise(resolve => setTimeout(resolve, 400)));
    assert.equal(page.controller.stateMap.agent.requestPresentations[requestId].activityComplete, false,
      'a terminal cursor that still owes its commentary stays open');

    const readsBeforeSlow = activityReads;
    const slowRead = new Promise(resolve => { onSlowReadStart = resolve; });
    delayNextReadMs = 800;
    sources[0].dispatchEvent(sessionChange());
    await slowRead;

    // The commentary publishes while that read is away, so the snapshot the
    // read answers with predates it. A second notification arrives past the
    // 60 ms coalesce window, still while the read is in flight.
    await act(async () => new Promise(resolve => setTimeout(resolve, 120)));
    assert.equal(activityReads, readsBeforeSlow + 1, 'the first notification started one read');
    commentaryReadable = true;
    sources[0].dispatchEvent(sessionChange());

    await waitUntil(() => page.controller.stateMap.agent?.messages?.some(
      message => message.content === 'late public commentary'),
    'the notification that arrived during the read is caught up once it settles', 3600);
    await act(async () => new Promise(resolve => setTimeout(resolve, 400)));

    const messages = page.controller.stateMap.agent.messages;
    assert.equal(messages.filter(message => message.content === 'late public commentary').length, 1,
      'the late commentary is added once');
    assert.ok(messages.findIndex(message => message.content === 'late public commentary')
      < messages.findIndex(message => message.content === 'the Run finished'),
    'the commentary sits before the final it precedes');
    const record = page.controller.stateMap.agent.requestPresentations[requestId];
    assert.equal(record.sequence, 1, 'the commentary sequence is recorded');
    assert.equal(record.activityComplete, true, 'the terminal cursor is complete');
    assert.equal(maxConcurrentReads, 1, 'the wake waits for the read in flight instead of overlapping it');
    assert.equal(activityReads, readsBeforeSlow + 2, 'the coalesced wake costs one more read');

    await act(async () => new Promise(resolve => setTimeout(resolve, 5500)));
    assert.equal(activityReads, readsBeforeSlow + 2, 'an idle conversation schedules no activity timer');
    sources[0].dispatchEvent(sessionChange());
    await act(async () => new Promise(resolve => setTimeout(resolve, 400)));
    assert.equal(activityReads, readsBeforeSlow + 2, 'a complete cursor is never read again');
  } finally {
    try { await page?.close(); } finally {
      resetWorkbenchEventHubForTests();
      if (previousEventSource === undefined) delete globalThis.EventSource;
      else globalThis.EventSource = previousEventSource;
    }
  }
});