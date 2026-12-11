import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { useOfflineRead } from './useOfflineRead.js';
import { createOfflineReadStorage } from './offlineReadStorage.js';
import { createConversationMediaStorage } from '../chat-panel/conversationMediaStorage.js';
import {
  makeOfflineSnapshot,
  OFFLINE_READ_PREF_KEY,
  offlineReadConnectionMarker,
  offlineReadScope,
  offlineReadViewFromRows,
} from './offlineReadPolicy.js';
import { projectAgentMembers, projectRosterSections } from '../roster/rosterPolicy.js';

async function waitFor(assertion, timeout = 2500) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      let result;
      await act(async () => { result = await assertion(); });
      return result;
    }
    catch (error) { lastError = error; }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  throw lastError || new Error('condition_not_met');
}

test('offline hook preserves cached messages across remount and disable cancels queued writes', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const indexedDB = new IDBFactory();
  const changes = { window: dom.window, document: dom.window.document, indexedDB,
    localStorage: dom.window.localStorage, navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root;
  let current;
  function Probe({ props }) { current = useOfflineRead(props); return null; }
  async function render(props) {
    if (!root) root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(Probe, { props }))));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  }
  const props = { agents: [{ id: 'agent-a' }],
    hashi: { active_connection: 'instance-a', connections: [{ id: 'instance-a', remote_url: 'https://instance.test' }] },
    system: { bridge: { online: true } },
    stateMap: { 'agent-a': { sessionId: 'session-a', messages: [{ role: 'assistant', content: 'Readable old message', messageRef: 'msg-1' }] } } };
  const storage = createOfflineReadStorage({ indexedDB });
  try {
    localStorage.setItem(OFFLINE_READ_PREF_KEY, '1');
    await render(props);
    const mediaNamespace = current.mediaNamespace;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    assert.equal((await storage.list()).length, 1);
    assert.equal(current.cachedStateMap['agent-a'].messages[0].content, 'Readable old message');
    await act(async () => root.unmount());
    root = null;
    await render({ system: { bridge: { online: false } } });
    assert.equal(current.readOnly, true);
    assert.equal(current.stateMap['agent-a'].messages[0].content, 'Readable old message');
    assert.equal(current.mediaNamespace, mediaNamespace, 'offline restore uses the exact online media identity');
    await render({ ...props, stateMap: { 'agent-a': { ...props.stateMap['agent-a'], messages: [{ role: 'assistant', content: 'New queued message' }] } } });
    const originalOpen = indexedDB.open.bind(indexedDB);
    let releaseRead;
    indexedDB.open = (...args) => {
      const request = originalOpen(...args);
      request.addEventListener('success', () => {
        const db = request.result;
        const originalTransaction = db.transaction.bind(db);
        db.transaction = (...txArgs) => {
          const tx = originalTransaction(...txArgs);
          const objectStore = tx.objectStore.bind(tx);
          tx.objectStore = (name) => {
            const store = objectStore(name);
            const getAll = store.getAll.bind(store);
            store.getAll = () => {
              const read = getAll();
              read.addEventListener('success', (event) => {
                event.stopImmediatePropagation();
                releaseRead = () => read.onsuccess();
              });
              return read;
            };
            return store;
          };
          return tx;
        };
      });
      return request;
    };
    const pendingReload = current.reload();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
    assert.equal(typeof releaseRead, 'function');
    indexedDB.open = originalOpen;
    const mediaStorage = createConversationMediaStorage({ indexedDB });
    await mediaStorage.put('offline-image-fixture', new Blob(['image'], { type: 'image/png' }));
    await act(async () => current.setEnabled(false));
    await act(async () => { releaseRead(); await pendingReload; });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    assert.equal(current.enabled, false);
    assert.deepEqual(await storage.list(), []);
    assert.deepEqual(current.restored, []);
    assert.equal(await mediaStorage.get('offline-image-fixture'), null, 'disabling offline reading also clears persisted images');
  } finally {
    if (root) await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
    dom.window.close();
  }
});

for (const offlineSignal of ['bridge', 'browser']) {
  test(`same mounted hook keeps the committed snapshot when the ${offlineSignal} signals offline`, async () => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
    const indexedDB = new IDBFactory();
    const changes = { window: dom.window, document: dom.window.document, indexedDB,
      localStorage: dom.window.localStorage, navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
      addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
      dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
    const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    let root;
    let current;
    function Probe({ props }) { current = useOfflineRead(props); return null; }
    async function render(props) {
      if (!root) root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => root.render(React.createElement(Probe, { props })));
    }
    const agent = { id: 'agent-a' };
    const hashi = { active_connection: 'instance-a', connections: [{ id: 'instance-a', remote_url: 'https://instance.test' }] };
    const oldState = { sessionId: 'session-a', contextGeneration: 1,
      messages: [{ role: 'assistant', content: 'OLD', messageRef: 'old' }] };
    const newState = { ...oldState,
      messages: [{ role: 'assistant', content: 'NEW', messageRef: 'new' }] };
    const scope = offlineReadScope({ connectionId: 'instance-a', endpoint: 'https://instance.test',
      agentId: agent.id, sessionId: oldState.sessionId, contextGeneration: 1 });
    const oldSnapshot = makeOfflineSnapshot({ scope, connectionId: 'instance-a', endpoint: 'https://instance.test',
      agent, state: oldState, refreshedAt: Date.now() - 1_000 });
    const storage = createOfflineReadStorage({ indexedDB });
    try {
      localStorage.setItem(OFFLINE_READ_PREF_KEY, '1');
      await storage.put(oldSnapshot);
      const onlineProps = { agents: [agent], hashi, system: { bridge: { online: true } },
        stateMap: { [agent.id]: oldState } };
      await render(onlineProps);
      await waitFor(() => assert.equal(current.restored[0]?.messages[0]?.content, 'OLD'));

      await render({ ...onlineProps, stateMap: { [agent.id]: newState } });
      let committed;
      await waitFor(async () => {
        committed = (await storage.list()).find((row) => row.scope === scope);
        assert.equal(committed?.messages[0]?.content, 'NEW');
      });

      if (offlineSignal === 'bridge') {
        await render({ ...onlineProps, system: { bridge: { online: false } }, stateMap: { [agent.id]: newState } });
      } else {
        await act(async () => globalThis.dispatchEvent(new dom.window.Event('offline')));
      }
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
      // Contract: only an unreachable bridge locks the reader. A browser that merely
      // reports itself offline keeps working, because Workbench and its local models
      // are served from the local bridge, not from the internet.
      assert.equal(current.readOnly, offlineSignal === 'bridge',
        'navigator.onLine=false must not lock the reader while the bridge answers');
      assert.equal(current.stateMap[agent.id].messages[0].content, 'NEW');
      assert.equal(current.lastContentAt, committed.refreshedAt);

      if (offlineSignal === 'bridge') {
        await render({ ...onlineProps, stateMap: { [agent.id]: newState } });
      } else {
        await act(async () => {
          globalThis.dispatchEvent(new dom.window.Event('online'));
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      }
      if (offlineSignal === 'bridge') {
        const originalOpen = indexedDB.open.bind(indexedDB);
        let releaseRead;
        indexedDB.open = (...args) => {
          const request = originalOpen(...args);
          request.addEventListener('success', () => {
            const db = request.result;
            const originalTransaction = db.transaction.bind(db);
            db.transaction = (...txArgs) => {
              const tx = originalTransaction(...txArgs);
              const objectStore = tx.objectStore.bind(tx);
              tx.objectStore = (name) => {
                const store = objectStore(name);
                const getAll = store.getAll.bind(store);
                store.getAll = () => {
                  const read = getAll();
                  read.addEventListener('success', (event) => {
                    event.stopImmediatePropagation();
                    releaseRead = () => read.onsuccess();
                  });
                  return read;
                };
                return store;
              };
              return tx;
            };
          });
          return request;
        };
        const staleReload = current.reload();
        await waitFor(() => assert.equal(typeof releaseRead, 'function'));
        indexedDB.open = originalOpen;
        const fencedState = { ...oldState,
          messages: [{ role: 'assistant', content: 'FENCED', messageRef: 'fenced' }] };
        await render({ ...onlineProps, stateMap: { [agent.id]: fencedState } });
        await waitFor(async () => {
          assert.equal((await storage.load(scope)).messages[0].content, 'FENCED');
          assert.equal(current.restored[0]?.messages[0]?.content, 'FENCED');
        });
        await act(async () => { releaseRead(); await staleReload; });
        assert.equal(current.restored[0]?.messages[0]?.content, 'FENCED',
          'a reload started before the newer commit must not restore its older rows');
      }
      const pendingState = { ...oldState,
        messages: [{ role: 'assistant', content: 'PENDING', messageRef: 'pending' }] };
      await render({ ...onlineProps, stateMap: { [agent.id]: pendingState } });
      let beforePendingCommit;
      await act(async () => { beforePendingCommit = await storage.load(scope); });
      assert.equal(beforePendingCommit.messages[0].content, offlineSignal === 'bridge' ? 'FENCED' : 'NEW');
      if (offlineSignal === 'bridge') {
        await render({ ...onlineProps, system: { bridge: { online: false } }, stateMap: { [agent.id]: pendingState } });
      } else {
        await act(async () => globalThis.dispatchEvent(new dom.window.Event('offline')));
      }
      // Only an unreachable bridge locks the reader; a browser-side offline flag alone
      // must not, or a local-only machine can never talk to its own models.
      assert.equal(current.readOnly, offlineSignal === 'bridge');
      if (offlineSignal === 'bridge') {
        assert.equal(current.stateMap[agent.id].messages[0].content, 'PENDING',
          'the live committed handoff must not fall back to the older stored row');
      }
      await waitFor(async () => {
        const persisted = await storage.load(scope);
        assert.equal(persisted.messages[0].content, 'PENDING');
        assert.equal(current.restored[0]?.messages[0]?.content, 'PENDING');
        assert.equal(current.lastContentAt, persisted.refreshedAt);
      });
    } finally {
      if (root) await act(async () => root.unmount());
      for (const key of Object.keys(changes)) {
        if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
        else delete globalThis[key];
      }
      dom.window.close();
    }
  });
}

test('offline hook surfaces IndexedDB clear failures instead of claiming success (W04, W05, W21)', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const indexedDB = new IDBFactory();
  const changes = { window: dom.window, document: dom.window.document, indexedDB,
    localStorage: dom.window.localStorage, navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root;
  let current;
  function Probe({ props }) { current = useOfflineRead(props); return null; }
  try {
    root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe, { props: { agents: [], system: { bridge: { online: false } } } })));
    assert.equal(current.enabled, true, 'offline read is enabled by default without pre-seeded localStorage');
    const origOpen = indexedDB.open.bind(indexedDB);
    indexedDB.open = () => { throw new Error('idb_clear_denied'); };
    let res;
    await act(async () => { res = await current.clear(); });
    assert.equal(res.ok, false);
    assert.match(current.storageError || '', /idb_clear_denied/);
    indexedDB.open = origOpen;
  } finally {
    if (root) await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
    dom.window.close();
  }
});

test('an upgraded cache keeps a member whose conversation was never opened in its saved group', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const indexedDB = new IDBFactory();
  const changes = { window: dom.window, document: dom.window.document, indexedDB,
    localStorage: dom.window.localStorage, navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root;
  let current;
  function Probe({ props }) { current = useOfflineRead(props); return null; }
  async function render(props) {
    if (!root) root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe, { props })));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  }
  const connectionId = 'instance-a';
  const endpoint = 'https://instance.test';
  const hashi = { active_connection: connectionId, connections: [{ id: connectionId, remote_url: endpoint }] };
  const lifecycle = { kqs: 'a'.repeat(32), may: 'b'.repeat(32) };
  const sessionId = { kqs: 'session-kqs', may: 'session-may' };
  const cachedAgents = [{ id: 'kqs', name: 'kqs', displayName: 'KQS' },
    { id: 'may', name: 'may', displayName: 'MAY' }];
  const mediaNamespace = JSON.stringify([offlineReadConnectionMarker({ connectionId, endpoint }), '', '']);
  const storage = createOfflineReadStorage({ indexedDB });
  try {
    localStorage.setItem(OFFLINE_READ_PREF_KEY, '1');
    // A cache written before the snapshots kept creation identities, for both
    // members, while the saved groups already hold both lifecycles.
    for (const agent of cachedAgents) {
      await storage.put(makeOfflineSnapshot({
        scope: offlineReadScope({ connectionId, endpoint, agentId: agent.id, sessionId: sessionId[agent.id] }),
        connectionId, endpoint, mediaNamespace, agent, session: { label: agent.id },
        state: { sessionId: sessionId[agent.id], messages: [{ role: 'assistant', content: 'cached ' + agent.id }] },
        refreshedAt: Date.now() - 60_000,
      }));
    }
    const onlineAgents = cachedAgents.map((agent) => ({ ...agent, agent_lifecycle_id: lifecycle[agent.id] }));
    const online = { agents: onlineAgents, hashi, system: { bridge: { online: true } },
      // The bridge reports every Agent's current conversation, opened or not;
      // that report is the evidence the repair matches a snapshot against.
      sessions: { kqs: { session_id: sessionId.kqs }, may: { session_id: sessionId.may } },
      // Only one of the two conversations is opened after the upgrade.
      stateMap: { kqs: { sessionId: sessionId.kqs, messages: [{ role: 'assistant', content: 'cached kqs' }] } } };
    await render(online);
    await waitFor(async () => {
      const rows = await storage.list();
      assert.equal(rows.find((row) => row.agent.id === 'kqs').agent.agent_lifecycle_id, lifecycle.kqs,
        'the opened conversation still stores its identity');
      assert.equal(rows.find((row) => row.agent.id === 'may').agent.agent_lifecycle_id, lifecycle.may,
        'the conversation that was never opened gains the identity the Agent list confirms');
    });

    await act(async () => root.unmount());
    root = null;
    await render({ system: { bridge: { online: false } } });
    assert.equal(current.readOnly, true);

    const scopeId = 'hashi-scope';
    const saved = projectAgentMembers(onlineAgents, scopeId);
    const layout = { scope_id: scopeId, revision: 3,
      groups: [{ id: 'engineering', name: 'Engineering', member_ids: saved.map((member) => member.id) }],
      ungrouped_member_ids: [] };
    const members = projectAgentMembers(current.agents, scopeId);
    assert.deepEqual(members.map((member) => member.id).sort(), saved.map((member) => member.id).sort());
    assert.ok(members.every((member) => member.identityVerified));
    const sections = projectRosterSections(layout, members).sections;
    assert.equal(sections[0].missingCount, 0);
    assert.deepEqual(sections[0].members.map((member) => member.subjectId).sort(), ['kqs', 'may']);
    assert.deepEqual(sections.at(-1).member_ids, [], 'nobody falls into Ungrouped');
  } finally {
    if (root) await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
    dom.window.close();
  }
});

test('a rebuilt Agent keeps the route but never adopts the conversation it replaced', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const indexedDB = new IDBFactory();
  const changes = { window: dom.window, document: dom.window.document, indexedDB,
    localStorage: dom.window.localStorage, navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root;
  let current;
  function Probe({ props }) { current = useOfflineRead(props); return null; }
  async function render(props) {
    if (!root) root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe, { props })));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  }
  const connectionId = 'instance-a';
  const endpoint = 'https://instance.test';
  const hashi = { active_connection: connectionId, connections: [{ id: connectionId, remote_url: endpoint }] };
  const mediaNamespace = JSON.stringify([offlineReadConnectionMarker({ connectionId, endpoint }), '', '']);
  const storage = createOfflineReadStorage({ indexedDB });
  // The rebuilt Agent reuses the route and the name and reports a new
  // conversation; kqs is left alone and proves the repair pass really ran.
  const beforeReplacement = 'before-replacement';
  const afterReplacement = 'after-replacement';
  const lifecycle = { beta: 'e'.repeat(32), kqs: 'f'.repeat(32) };
  try {
    localStorage.setItem(OFFLINE_READ_PREF_KEY, '1');
    for (const [agentId, sessionId] of [['beta', beforeReplacement], ['kqs', 'session-kqs']]) {
      await storage.put(makeOfflineSnapshot({
        scope: offlineReadScope({ connectionId, endpoint, agentId, sessionId }),
        connectionId, endpoint, mediaNamespace,
        agent: { id: agentId, name: agentId, displayName: agentId },
        session: { label: agentId },
        state: { sessionId, messages: [{ role: 'assistant', content: `cached ${agentId}` }] },
        refreshedAt: Date.now() - 60_000,
      }));
    }
    const onlineAgents = [
      { id: 'beta', name: 'beta', displayName: 'beta', agent_lifecycle_id: lifecycle.beta },
      { id: 'kqs', name: 'kqs', displayName: 'kqs', agent_lifecycle_id: lifecycle.kqs },
    ];
    await render({ agents: onlineAgents, hashi, system: { bridge: { online: true } }, stateMap: {},
      sessions: { beta: { session_id: afterReplacement }, kqs: { session_id: 'session-kqs' } } });
    await waitFor(async () => {
      const rows = await storage.list();
      assert.equal(rows.find((row) => row.agent.id === 'kqs').agent.agent_lifecycle_id, lifecycle.kqs,
        'the same conversation still gains the creation the Agent list confirms');
    });
    const betaRow = (await storage.list()).find((row) => row.agent.id === 'beta');
    assert.equal(betaRow.session.id, beforeReplacement);
    assert.equal(betaRow.agent.agent_lifecycle_id, undefined,
      'the replaced conversation must not borrow the rebuilt creation');

    await act(async () => root.unmount());
    root = null;
    await render({ system: { bridge: { online: false } } });
    assert.equal(current.readOnly, true);
    assert.equal(current.agents.find((agent) => agent.id === 'beta').agent_lifecycle_id, undefined);
    assert.equal(current.stateMap.beta.messages[0].content, 'cached beta',
      'the restored conversation is still the one that was cached');

    const scopeId = 'hashi-scope';
    const previousIncarnation = projectAgentMembers([{ id: 'beta', name: 'beta', agent_lifecycle_id: 'd'.repeat(32) }], scopeId);
    const layout = { scope_id: scopeId, revision: 1,
      groups: [{ id: 'engineering', name: 'Engineering', member_ids: previousIncarnation.map((member) => member.id) }],
      ungrouped_member_ids: [] };
    const members = projectAgentMembers(current.agents, scopeId);
    const betaMember = members.find((member) => member.subjectId === 'beta');
    assert.equal(betaMember.identityVerified, false, 'an unproven creation stays unconfirmed');
    assert.notEqual(betaMember.id, previousIncarnation[0].id, 'and takes no seat the old creation held');
    const sections = projectRosterSections(layout, members).sections;
    const engineering = sections.find((section) => section.id === 'engineering');
    assert.equal(engineering.missingCount, 1, 'the creation that actually owned that seat is gone');
    assert.deepEqual(engineering.members, [], 'the rebuilt Agent does not inherit the seat');
    assert.ok(sections.at(-1).member_ids.includes(betaMember.id),
      'the unconfirmed snapshot stays listed, but outside every saved group');
    assert.ok(!sections.at(-1).member_ids.includes(previousIncarnation[0].id),
      'and it is never listed under the creation it replaced');
  } finally {
    if (root) await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
    dom.window.close();
  }
});

test('an Agent report that outruns the session list never answers for the old conversation', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const indexedDB = new IDBFactory();
  const changes = { window: dom.window, document: dom.window.document, indexedDB,
    localStorage: dom.window.localStorage, navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root;
  let current;
  function Probe({ props }) { current = useOfflineRead(props); return null; }
  async function render(props) {
    if (!root) root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe, { props })));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  }
  const connectionId = 'instance-a';
  const endpoint = 'https://instance.test';
  const hashi = { active_connection: connectionId, connections: [{ id: connectionId, remote_url: endpoint }] };
  const mediaNamespace = JSON.stringify([offlineReadConnectionMarker({ connectionId, endpoint }), '', '']);
  const storage = createOfflineReadStorage({ indexedDB });
  // The rebuilt Agent reuses the route and reports a new conversation straight
  // away; the client's session list is refilled asynchronously and is still the
  // old one while the Agent data is already on screen.
  const beforeReplacement = 'old-conversation';
  const afterReplacement = 'new-conversation';
  const lifecycle = { beta: 'e'.repeat(32), kqs: 'f'.repeat(32) };
  try {
    localStorage.setItem(OFFLINE_READ_PREF_KEY, '1');
    for (const [agentId, sessionId] of [['beta', beforeReplacement], ['kqs', 'session-kqs']]) {
      await storage.put(makeOfflineSnapshot({
        scope: offlineReadScope({ connectionId, endpoint, agentId, sessionId }),
        connectionId, endpoint, mediaNamespace,
        agent: { id: agentId, name: agentId, displayName: agentId },
        session: { label: agentId },
        state: { sessionId, messages: [{ role: 'assistant', content: 'cached ' + agentId }] },
        refreshedAt: Date.now() - 60_000,
      }));
    }
    const onlineAgents = [
      { id: 'beta', name: 'beta', displayName: 'beta', agent_lifecycle_id: lifecycle.beta,
        frontend_session_id: afterReplacement },
      { id: 'kqs', name: 'kqs', displayName: 'kqs', agent_lifecycle_id: lifecycle.kqs },
    ];
    const envelope = { agents: onlineAgents, hashi, system: { bridge: { online: true } }, stateMap: {} };
    // First paint: the Agent list already names the new conversation while the
    // session list still holds the one it replaced. That disagreement is not
    // evidence of anything, so the stale snapshot must stay unconfirmed.
    await render({ ...envelope, sessions: { beta: { session_id: beforeReplacement }, kqs: { session_id: 'session-kqs' } } });
    await waitFor(async () => {
      const rows = await storage.list();
      assert.equal(rows.find((row) => row.agent.id === 'kqs').agent.agent_lifecycle_id, lifecycle.kqs,
        'the same conversation still gains the creation the Agent list confirms');
    });
    const duringConflict = (await storage.list()).find((row) => row.agent.id === 'beta');
    assert.equal(duringConflict.agent.agent_lifecycle_id, undefined,
      'a stale session list cannot vouch for the conversation it replaced');

    // The session list catches up; now every source names the same conversation
    // and the stored snapshot is proven to be the previous incarnation's.
    await render({ ...envelope, sessions: { beta: { session_id: afterReplacement }, kqs: { session_id: 'session-kqs' } } });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const betaRow = (await storage.list()).find((row) => row.agent.id === 'beta');
    assert.equal(betaRow.session.id, beforeReplacement);
    assert.equal(betaRow.agent.agent_lifecycle_id, undefined,
      'the replaced conversation must not borrow the rebuilt creation once the list agrees');

    await act(async () => root.unmount());
    root = null;
    await render({ system: { bridge: { online: false } } });
    assert.equal(current.readOnly, true);
    assert.equal(current.agents.find((agent) => agent.id === 'beta').agent_lifecycle_id, undefined);
    assert.equal(current.stateMap.beta.messages[0].content, 'cached beta',
      'the restored conversation is still the one that was cached');

    const scopeId = 'hashi-scope';
    const previousIncarnation = projectAgentMembers([{ id: 'beta', name: 'beta', agent_lifecycle_id: 'd'.repeat(32) }], scopeId);
    const layout = { scope_id: scopeId, revision: 1,
      groups: [{ id: 'engineering', name: 'Engineering', member_ids: previousIncarnation.map((member) => member.id) }],
      ungrouped_member_ids: [] };
    const members = projectAgentMembers(current.agents, scopeId);
    const betaMember = members.find((member) => member.subjectId === 'beta');
    assert.equal(betaMember.identityVerified, false, 'an unproven creation stays unconfirmed');
    const sections = projectRosterSections(layout, members).sections;
    const engineering = sections.find((section) => section.id === 'engineering');
    assert.deepEqual(engineering.members, [], 'the rebuilt Agent does not inherit the seat');
    assert.ok(sections.at(-1).member_ids.includes(betaMember.id),
      'the unconfirmed snapshot stays listed, but outside every saved group');
  } finally {
    if (root) await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
    dom.window.close();
  }
});

// The regular snapshot write refreshes the conversation the client has open,
// and Workbench keeps the previous messages on screen while the rebuilt
// Agent's conversation is being fetched. Writing the new Agent over those
// retained messages relabels a correct stored snapshot with a creation that
// never owned that conversation, so the write waits for the same evidence the
// identity repair uses instead of taking whatever is on screen.
test('a rebuilt Agent whose messages have not refreshed yet keeps the snapshot it stored', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const indexedDB = new IDBFactory();
  const changes = { window: dom.window, document: dom.window.document, indexedDB,
    localStorage: dom.window.localStorage, navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root;
  let current;
  function Probe({ props }) { current = useOfflineRead(props); return null; }
  async function render(props) {
    if (!root) root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe, { props })));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  }
  const connectionId = 'instance-a';
  const endpoint = 'https://instance.test';
  const hashi = { active_connection: connectionId, connections: [{ id: connectionId, remote_url: endpoint }] };
  const mediaNamespace = JSON.stringify([offlineReadConnectionMarker({ connectionId, endpoint }), '', '']);
  const storage = createOfflineReadStorage({ indexedDB });
  const beforeReplacement = 'old-conversation';
  const afterReplacement = 'new-conversation';
  const previousLifecycle = 'd'.repeat(32);
  const lifecycle = { beta: 'e'.repeat(32), kqs: 'f'.repeat(32) };
  try {
    localStorage.setItem(OFFLINE_READ_PREF_KEY, '1');
    // The disk already holds the right snapshot for the conversation the
    // rebuilt Agent replaces: that conversation and its own creation.
    await storage.put(makeOfflineSnapshot({
      scope: offlineReadScope({ connectionId, endpoint, agentId: 'beta', sessionId: beforeReplacement }),
      connectionId, endpoint, mediaNamespace,
      agent: { id: 'beta', name: 'beta', displayName: 'beta', agent_lifecycle_id: previousLifecycle },
      session: { label: 'beta' },
      state: { sessionId: beforeReplacement, messages: [{ role: 'assistant', content: 'cached beta' }] },
      refreshedAt: Date.now() - 60_000,
    }));
    const onlineAgents = [
      { id: 'beta', name: 'beta', displayName: 'beta', agent_lifecycle_id: lifecycle.beta, frontend_session_id: afterReplacement },
      { id: 'kqs', name: 'kqs', displayName: 'kqs', agent_lifecycle_id: lifecycle.kqs },
    ];
    const envelope = { agents: onlineAgents, hashi, system: { bridge: { online: true } },
      sessions: { beta: { session_id: afterReplacement }, kqs: { session_id: 'session-kqs' } } };
    // The Agent and session lists already name the new conversation while the
    // client still holds the messages of the one it replaced.
    await render({ ...envelope,
      stateMap: {
        beta: { sessionId: beforeReplacement, messages: [{ role: 'assistant', content: 'still showing the old conversation' }] },
        kqs: { sessionId: 'session-kqs', messages: [{ role: 'assistant', content: 'kqs live' }] },
      } });
    // kqs proves the write pass ran: its conversation is still the Agent's own.
    await waitFor(async () => {
      const rows = await storage.list();
      assert.equal(rows.find((row) => row.agent.id === 'kqs').messages[0].content, 'kqs live',
        'a conversation the Agent still owns is refreshed as usual');
    });
    const duringRefresh = (await storage.list()).find((row) => row.agent.id === 'beta');
    assert.equal(duringRefresh.session.id, beforeReplacement);
    assert.equal(duringRefresh.agent.agent_lifecycle_id, previousLifecycle,
      'the stored snapshot keeps the creation that actually owned its conversation');
    assert.equal(duringRefresh.messages[0].content, 'cached beta',
      'and keeps its own messages instead of the ones still on screen');

    // The conversation arrives; now the Agent and its messages agree.
    await render({ ...envelope,
      stateMap: {
        beta: { sessionId: afterReplacement, messages: [{ role: 'assistant', content: 'new conversation live' }] },
        kqs: { sessionId: 'session-kqs', messages: [{ role: 'assistant', content: 'kqs live' }] },
      } });
    await waitFor(async () => {
      const rows = await storage.list();
      const row = rows.find((item) => item.agent.id === 'beta' && item.session.id === afterReplacement);
      assert.ok(row, 'the refreshed conversation is cached once it is on screen');
      assert.equal(row.agent.agent_lifecycle_id, lifecycle.beta);
      assert.equal(row.messages[0].content, 'new conversation live');
    });
  } finally {
    if (root) await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
    dom.window.close();
  }
});

test('an alternate Session the operator picked is cached beside the primary one', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const indexedDB = new IDBFactory();
  const changes = { window: dom.window, document: dom.window.document, indexedDB,
    localStorage: dom.window.localStorage, navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root;
  function Probe({ props }) { useOfflineRead(props); return null; }
  async function render(props) {
    if (!root) root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe, { props })));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  }
  const connectionId = 'instance-a';
  const endpoint = 'https://instance.test';
  const hashi = { active_connection: connectionId, connections: [{ id: connectionId, remote_url: endpoint }] };
  const storage = createOfflineReadStorage({ indexedDB });
  const lifecycle = 'e'.repeat(32);
  const primary = 'primary-conversation';
  const alternate = 'alternate-conversation';
  const agents = [{ id: 'beta', name: 'beta', displayName: 'beta',
    agent_lifecycle_id: lifecycle, frontend_session_id: primary }];
  const sessions = { beta: { id: primary, session_id: primary, label: 'Primary conversation' } };
  const system = { bridge: { online: true } };
  try {
    localStorage.setItem(OFFLINE_READ_PREF_KEY, '1');
    // The Agent's own conversation is cached while it is on screen.
    await render({ agents, sessions, hashi, system,
      stateMap: { beta: { sessionId: primary, contextGeneration: 1,
        messages: [{ role: 'assistant', content: 'primary live' }] } } });
    await waitFor(async () => {
      const rows = await storage.list();
      assert.equal(rows.find((row) => row.session.id === primary)?.messages[0].content, 'primary live');
    });
    // Simple mode browses a Session the server confirmed for this Agent while
    // its primary report stays put: only this client knows the operator picked
    // it, and the messages on screen are that Session's own.
    await render({ agents, sessions, hashi, system, selectedSessions: { beta: { sessionId: alternate, lifecycle, confirmed: true } },
      stateMap: { beta: { sessionId: alternate, contextGeneration: 1,
        messages: [{ role: 'assistant', content: 'alternate live' }] } } });
    await waitFor(async () => {
      const rows = await storage.list();
      const row = rows.find((item) => item.session.id === alternate);
      assert.ok(row, 'the browsed conversation is cached instead of skipped');
      assert.equal(row.agent.agent_lifecycle_id, lifecycle,
        'it keeps the creation the operator picked it under');
      assert.equal(row.messages[0].content, 'alternate live');
      assert.equal(row.session.label || '', '', 'the primary title is not borrowed');
    });
    const rows = await storage.list();
    assert.equal(rows.find((item) => item.session.id === primary).messages[0].content, 'primary live',
      'the main conversation keeps its own snapshot');
    const restored = offlineReadViewFromRows(rows);
    assert.equal(restored.stateMap.beta.sessionId, alternate,
      'a reload restores the conversation that was last on screen');
    assert.equal(restored.stateMap.beta.messages[0].content, 'alternate live');
  } finally {
    if (root) await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
    dom.window.close();
  }
});

test('a Session picked before the Agent was rebuilt vouches for nothing', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const indexedDB = new IDBFactory();
  const changes = { window: dom.window, document: dom.window.document, indexedDB,
    localStorage: dom.window.localStorage, navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root;
  function Probe({ props }) { useOfflineRead(props); return null; }
  async function render(props) {
    if (!root) root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe, { props })));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  }
  const connectionId = 'instance-a';
  const endpoint = 'https://instance.test';
  const hashi = { active_connection: connectionId, connections: [{ id: connectionId, remote_url: endpoint }] };
  const mediaNamespace = JSON.stringify([offlineReadConnectionMarker({ connectionId, endpoint }), '', '']);
  const storage = createOfflineReadStorage({ indexedDB });
  const previousLifecycle = 'd'.repeat(32);
  const lifecycle = 'e'.repeat(32);
  const alternate = 'alternate-conversation';
  try {
    localStorage.setItem(OFFLINE_READ_PREF_KEY, '1');
    // The disk holds the browsed conversation with the creation that owned it.
    await storage.put(makeOfflineSnapshot({
      scope: offlineReadScope({ connectionId, endpoint, agentId: 'beta', sessionId: alternate }),
      connectionId, endpoint, mediaNamespace,
      agent: { id: 'beta', name: 'beta', displayName: 'beta', agent_lifecycle_id: previousLifecycle },
      session: { label: 'beta' },
      state: { sessionId: alternate, messages: [{ role: 'assistant', content: 'cached alternate' }] },
      refreshedAt: Date.now() - 60_000,
    }));
    const agents = [
      { id: 'beta', name: 'beta', displayName: 'beta', agent_lifecycle_id: lifecycle,
        frontend_session_id: 'new-conversation' },
      { id: 'kqs', name: 'kqs', displayName: 'kqs', agent_lifecycle_id: 'f'.repeat(32) },
    ];
    const sessions = { beta: { id: 'new-conversation', session_id: 'new-conversation' },
      kqs: { id: 'session-kqs', session_id: 'session-kqs' } };
    // The pick was made under the creation this Agent replaced, and the
    // messages on screen are still that creation's.
    await render({ agents, sessions, hashi, system: { bridge: { online: true } },
      selectedSessions: { beta: { sessionId: alternate, lifecycle: previousLifecycle, confirmed: true } },
      stateMap: {
        beta: { sessionId: alternate, messages: [{ role: 'assistant', content: 'the replaced conversation' }] },
        kqs: { sessionId: 'session-kqs', messages: [{ role: 'assistant', content: 'kqs live' }] },
      } });
    // kqs proves the write pass ran: its conversation is still the Agent's own.
    await waitFor(async () => {
      const rows = await storage.list();
      assert.equal(rows.find((row) => row.agent.id === 'kqs').messages[0].content, 'kqs live',
        'a conversation the Agent still owns is refreshed as usual');
    });
    const stored = (await storage.list()).find((row) => row.session.id === alternate);
    assert.equal(stored.agent.agent_lifecycle_id, previousLifecycle,
      'the conversation stays with the creation that owned it');
    assert.equal(stored.messages[0].content, 'cached alternate');
  } finally {
    if (root) await act(async () => root.unmount());
    for (const key of Object.keys(changes)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
    dom.window.close();
  }
});

test('a grace-buffered bridge answer never counts as a reachable bridge', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const changes = { window: dom.window, document: dom.window.document,
    navigator: dom.window.navigator, CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window),
    removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true };
  Object.defineProperty(dom.window.navigator, 'onLine', { value: false, configurable: true });
  const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(changes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  let root;
  let current;
  function Probe({ props }) { current = useOfflineRead(props); return null; }
  const render = async (props) => {
    if (!root) root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe, { props })));
  };
  try {
    await render({ system: { bridge: { online: true } } });
    assert.equal(current.connectionStatus, 'online', 'a confirmed bridge still lets an offline browser write');
    // connectionGraceFetch.degradedSystemPayload keeps online:true while the bridge is gone.
    await render({ system: { bridge: { online: true, degraded: true, connection_status: 'degraded' } } });
    assert.equal(current.connectionStatus, 'offline', 'a grace-buffered answer is not a reachable bridge');
  } finally {
    if (root) await act(async () => root.unmount());
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
});
