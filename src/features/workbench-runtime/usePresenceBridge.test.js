import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { usePresenceBridge } from './usePresenceBridge.js';

// F29: "Open Workbench" in Presence must reach a desktop profile whose HASHI is
// offline. Presence routes by the instance ids a profile publishes, so this
// covers the published route and the offline navigation through the real hook
// (not only the intent controller in isolation).

async function waitFor(assertion, timeout = 2000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      let result;
      await act(async () => { result = await assertion(); });
      return result;
    } catch (error) { lastError = error; }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  throw lastError || new Error('condition_not_met');
}

function installDom() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  const changes = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    CustomEvent: dom.window.CustomEvent,
    addEventListener: dom.window.addEventListener.bind(dom.window),
    removeEventListener: dom.window.removeEventListener.bind(dom.window),
    dispatchEvent: dom.window.dispatchEvent.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.fromEntries(
    Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  for (const [key, value] of Object.entries(changes)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  return {
    dom,
    restore() {
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

function fakePresenceBridge() {
  const published = [];
  const completed = [];
  let listener = null;
  return {
    bridge: {
      publish: async (state) => { published.push(state); return { ok: true }; },
      complete: (receipt) => { completed.push(receipt); return { ok: true }; },
      onIntent: (fn) => { listener = fn; return () => { listener = null; }; },
    },
    published,
    completed,
    deliver: (intent) => listener?.(intent),
    hasListener: () => Boolean(listener),
  };
}

function hashiState({ authenticated = true } = {}) {
  return {
    active_connection: 'c',
    connections: [{ id: 'c', enabled: true, remote_url: 'https://hashi.test' }],
    ...(authenticated ? { authenticated_instance_id: 'TEST' } : {}),
  };
}

function openIntent(overrides = {}) {
  return {
    request_id: 'req-open',
    action: 'open_workbench',
    target: {
      instance_id: 'TEST', agent_id: 'agent', session_id: 'ses_primary',
      context_generation: 2, route_revision: 3,
    },
    expires_at: new Date(Date.now() + 20_000).toISOString(),
    ...overrides,
  };
}

async function withHook({ props }, run) {
  const presence = fakePresenceBridge();
  globalThis.hashiPresence = presence.bridge;
  const { dom, restore } = installDom();
  const opened = [];
  let root;
  function Probe() {
    usePresenceBridge({
      controller: {
        hashi: props.hashi,
        stateMap: {},
        hashiSelecting: false,
        selectHashiConnection: async () => true,
        selectConversationSession: async () => true,
      },
      call: { active: false },
      phone: { activeCall: false },
      launcher: { canStart: true },
      activeAgentId: 'agent',
      openAgent: (id) => opened.push(id),
      offline: props.offline === true,
      bridgeOnline: props.bridgeOnline,
      connectionScope: 'scope-a',
    });
    return null;
  }
  try {
    root = createRoot(dom.window.document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    await run({ presence, opened });
  } finally {
    if (root) await act(async () => root.unmount());
    delete globalThis.hashiPresence;
    restore();
    dom.window.close();
  }
}

test('an offline profile still publishes its cached instance so Presence can route to it', async () => {
  await withHook({ props: { hashi: hashiState(), offline: true, bridgeOnline: false } }, async ({ presence, opened }) => {
    const publication = presence.published.at(-1);
    assert.deepEqual(publication.instances, ['TEST'],
      'an offline Workbench must not hide the instance Presence has to route to');
    assert.equal(presence.hasListener(), true);
    presence.deliver(openIntent());
    await waitFor(() => assert.ok(presence.completed.length > 0, 'intent receipt'));
    assert.equal(presence.completed.at(-1).result, 'opened');
    assert.deepEqual(opened, ['agent'], 'the cached conversation is opened locally');
  });
});

test('an unreachable bridge opens locally even when offline reading is off', async () => {
  await withHook({ props: { hashi: hashiState(), offline: false, bridgeOnline: false } }, async ({ presence, opened }) => {
    assert.deepEqual(presence.published.at(-1).instances, ['TEST']);
    presence.deliver(openIntent());
    await waitFor(() => assert.ok(presence.completed.length > 0, 'intent receipt'));
    assert.equal(presence.completed.at(-1).result, 'opened');
    assert.deepEqual(opened, ['agent']);
  });
});

test('no known identity is published, so Presence never routes to an invented profile', async () => {
  await withHook({ props: { hashi: hashiState({ authenticated: false }), offline: true, bridgeOnline: false } }, async ({ presence }) => {
    assert.deepEqual(presence.published.at(-1).instances, []);
  });
});

test('an online profile keeps publishing its live instance', async () => {
  await withHook({ props: { hashi: hashiState(), offline: false, bridgeOnline: true } }, async ({ presence }) => {
    assert.deepEqual(presence.published.at(-1).instances, ['TEST']);
  });
});
