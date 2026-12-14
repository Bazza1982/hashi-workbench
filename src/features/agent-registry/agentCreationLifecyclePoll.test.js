import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { JSDOM } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { resetWorkbenchEventHubForTests } from '../workbench-runtime/workbenchEvents.js';
import { getAgentRegistryText } from './agentRegistryText.js';

let Harness;
test.before(async () => {
  ({ Harness } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: `import React from 'react';
      import { useWorkbenchController } from '../workbench-runtime/useWorkbenchController.js';
      import AgentRegistry from './AgentRegistry.jsx';
      export function Harness({ observe, openAddOnMount = true }) {
        const controller = useWorkbenchController();
        observe(controller);
        return React.createElement(AgentRegistry, {
          agentLifecycle: controller.agentLifecycle,
          agents: controller.agents,
          backendCatalogue: {
            'codex-cli': {
              id: 'codex-cli',
              label: 'Codex CLI',
              available: true,
              creation: { mode: 'model' },
              models: ['gpt-5.4'],
              default_model: 'gpt-5.4',
            },
          },
          selected: controller.selected,
          language: 'en',
          ui: controller.ui,
          refreshing: controller.refreshing,
          onRefresh: controller.refreshAgents,
          onSelectionChange: controller.updateAgentSelection,
          onSaveIdentity: controller.saveAgentIdentity,
          onToggleActive: controller.toggleAgentActive,
          onTrackAgentLifecycle: controller.trackAgentLifecycle,
          onAgentDeleted: controller.handleAgentDeleted,
          connectionId: controller.hashi.active_connection || 'a',
          connectionScope: 'https://a.invalid',
          defaultOpen: true,
          openAddOnMount,
        });
      }`,
  }));
});

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function mountRegistry(t, { configHandler, createAgentHandler, openAddOnMount = true } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.test/',
    pretendToBeVisual: true,
  });
  let controller;
  let activeConnection = 'a';
  const connections = [
    { id: 'a', display_name: 'HASHI A', remote_url: 'https://a.invalid', enabled: true },
    { id: 'b', display_name: 'HASHI B', remote_url: 'https://b.invalid', enabled: true },
  ];
  const configCalls = [];
  const createCalls = [];

  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input, dom.window.location.href);
    const method = String(options.method || 'GET').toUpperCase();
    if (url.pathname === '/api/config') {
      configCalls.push({ connection: activeConnection, at: Date.now() });
      const agents = configHandler
        ? await configHandler({ count: configCalls.length, connection: activeConnection })
        : [{ id: 'base', name: 'base', display_name: 'Base', online: true, is_active: true, status: 'online' }];
      return json({
        hashi: {
          active_connection: activeConnection,
          connections,
          authenticated_instance_id: `inst-${activeConnection}`,
          authorization_namespace: `auth-${activeConnection}`,
        },
        agents,
      });
    }
    if (url.pathname === '/api/agents' && method === 'POST') {
      const body = JSON.parse(String(options.body || '{}'));
      createCalls.push(body);
      return createAgentHandler
        ? createAgentHandler(body)
        : json({ ok: true, agent: { id: body.name, is_active: true, online: false, status: 'starting' }, lifecycle: { status: 'starting' } }, 202);
    }
    if (/^\/api\/hashi\/connections\/[^/]+\/select$/u.test(url.pathname) && method === 'POST') {
      const id = url.pathname.split('/')[4];
      activeConnection = id;
      return json({
        ok: true,
        mode: 'connected',
        active_connection: activeConnection,
        connections,
        probe: { id, online: true, authenticated: true, status: 200 },
      });
    }
    if (url.pathname === '/api/sessions') return json({ sessions: {} });
    if (url.pathname === '/api/system') return json({ bridge: { online: true }, instance: { name: 'HASHI' } });
    if (url.pathname === '/api/backends/catalogue') return json({ backends: {}, creation_backends: {} });
    if (url.pathname === '/api/agents/capabilities') return json({ capabilities: {} });
    if (url.pathname === '/api/chat/ingress-confirmations') return json({ ok: true, confirmations: [] });
    if (url.pathname.includes('/messages') || url.pathname.includes('/previews')) return json({ ok: true, messages: [], previews: {} });
    return json({ ok: true });
  };

  const saved = {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    MouseEvent: dom.window.MouseEvent,
    EventSource: undefined,
    indexedDB: new IDBFactory(),
    fetch: fetchImpl,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  resetWorkbenchEventHubForTests();
  const root = createRoot(dom.window.document.getElementById('root'));

  await act(async () => {
    root.render(React.createElement(Harness, {
      openAddOnMount,
      observe: (next) => { controller = next; },
    }));
    for (let i = 0; i < 10; i += 1) await tick();
  });

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await act(async () => {
      root.unmount();
      await tick();
    });
    resetWorkbenchEventHubForTests();
    dom.window.close();
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  };
  t.after(close);

  return {
    get controller() { return controller; },
    dom,
    configCalls,
    createCalls,
    close,
  };
}

async function submitCreateAndStart(dom, name) {
  const input = dom.window.document.querySelector('.agent-create-dialog input');
  assert.ok(input, 'agent name input exists');
  await act(async () => {
    Simulate.change(input, { target: { value: name } });
    await tick();
  });
  const createAndStartBtn = dom.window.document.querySelector('.agent-create-actions button[data-ui-variant="primary"]');
  assert.ok(createAndStartBtn, 'Create & Start button exists');
  await act(async () => {
    createAndStartBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    for (let i = 0; i < 8; i += 1) await tick();
  });
}

test('creating an agent with 202 starting polls at 1.5s, resolves online on 2nd fast poll, clears notice, and stops polling', async (t) => {
  const realSetTimeout = globalThis.setTimeout;
  const scheduledIntervals = [];
  t.after(() => { globalThis.setTimeout = realSetTimeout; });

  let novaStage = 0;
  const page = await mountRegistry(t, {
    configHandler: () => {
      const base = { id: 'base', name: 'base', display_name: 'Base', online: true, is_active: true, status: 'online' };
      if (novaStage === 0) return [base];
      if (novaStage <= 2) {
        novaStage += 1;
        return [base, { id: 'nova', name: 'nova', display_name: 'Nova', online: false, is_active: true, status: 'starting' }];
      }
      return [base, { id: 'nova', name: 'nova', display_name: 'Nova', online: true, is_active: true, status: 'online' }];
    },
    createAgentHandler: () => {
      novaStage = 1;
      return json({
        ok: true,
        agent: { id: 'nova', is_active: true, online: false, status: 'starting' },
        lifecycle: { status: 'starting' },
      }, 202);
    },
  });

  // Hold the reconcile timer so the pending state can be asserted without a race.
  let reconcile;
  globalThis.setTimeout = (fn, delay, ...args) => {
    if (delay === 1500) {
      scheduledIntervals.push(delay);
      reconcile = () => fn(...args);
      return 0;
    }
    return realSetTimeout(fn, delay, ...args);
  };

  await submitCreateAndStart(page.dom, 'nova');
  assert.equal(page.createCalls.length, 1);
  assert.equal(page.createCalls[0].name, 'nova');
  assert.equal(page.createCalls[0].is_active, true);

  assert.ok(page.dom.window.document.querySelector('[data-agent-id="nova"] .status-dot.yellow'));
  await act(async () => { reconcile(); await tick(); });
  // Wait for the second fast poll to settle.
  await act(async () => {
    for (let i = 0; i < 40 && page.controller.agentLifecycle.has('nova'); i += 1) {
      await new Promise((r) => realSetTimeout(r, 10));
    }
    await tick();
  });

  assert.deepEqual(scheduledIntervals, [1500], 'must poll at 1.5s cadence');
  assert.equal(page.controller.agentLifecycle.get('nova'), undefined, 'pending lifecycle state must clear once online');
  const nova = page.controller.agents.find((agent) => agent.id === 'nova');
  assert.equal(nova?.online, true);
  assert.ok(page.dom.window.document.querySelector('[data-agent-id="nova"] .status-dot.green'));
  assert.equal(nova?.isActive, true);
  assert.equal(page.dom.window.document.querySelector('.agent-create-notice'), null, 'starting notice must clear once online');

  // Verify polling stopped cleanly (no extra /api/config polls after settling).
  const callsAfterSettle = page.configCalls.length;
  await new Promise((r) => realSetTimeout(r, 40));
  assert.equal(page.configCalls.length, callsAfterSettle, 'no further lifecycle polls after agent reaches online');
});

test('creating an agent whose lifecycle transitions to failed surfaces failure and stops polling', async (t) => {
  const realSetTimeout = globalThis.setTimeout;
  t.after(() => { globalThis.setTimeout = realSetTimeout; });

  let brokenStage = 0;
  const page = await mountRegistry(t, {
    configHandler: () => {
      const base = { id: 'base', name: 'base', display_name: 'Base', online: true, is_active: true, status: 'online' };
      if (brokenStage === 0) return [base];
      if (brokenStage === 1) {
        brokenStage = 2;
        return [base, { id: 'broken', name: 'broken', display_name: 'Broken', online: false, is_active: true, status: 'starting' }];
      }
      return [base, {
        id: 'broken',
        name: 'broken',
        display_name: 'Broken',
        online: false,
        is_active: true,
        status: 'failed',
        status_reason: 'worker_boot_failed',
      }];
    },
    createAgentHandler: () => {
      brokenStage = 1;
      return json({
        ok: true,
        agent: { id: 'broken', is_active: true, online: false, status: 'starting' },
        lifecycle: { status: 'starting' },
      }, 202);
    },
  });

  globalThis.setTimeout = (fn, delay, ...args) => (
    delay === 1500 ? realSetTimeout(fn, 5, ...args) : realSetTimeout(fn, delay, ...args)
  );

  await submitCreateAndStart(page.dom, 'broken');

  await act(async () => {
    for (let i = 0; i < 40 && page.controller.agentLifecycle.get('broken')?.pending; i += 1) {
      await new Promise((r) => realSetTimeout(r, 10));
    }
    await tick();
  });

  assert.equal(page.controller.agentLifecycle.get('broken')?.pending, false);
  assert.equal(page.controller.agentLifecycle.get('broken')?.error, true);
  assert.ok(page.dom.window.document.querySelector('[data-agent-id="broken"] .status-dot.red'));
  const notice = page.dom.window.document.querySelector('.agent-create-notice');
  assert.equal(notice?.textContent, getAgentRegistryText('en').createStartedFailed);

  const callsAfterFailure = page.configCalls.length;
  await new Promise((r) => realSetTimeout(r, 40));
  assert.equal(page.configCalls.length, callsAfterFailure, 'polling must stop immediately after failure');
});

test('trackAgentLifecycle cancels cleanly on connection switch and unmount with zero leaked requests', async (t) => {
  const realSetTimeout = globalThis.setTimeout;
  t.after(() => { globalThis.setTimeout = realSetTimeout; });

  const page = await mountRegistry(t, {
    openAddOnMount: false,
    configHandler: ({ connection }) => (
      connection === 'a'
        ? [{ id: 'slow_a', name: 'slow_a', display_name: 'Slow A', online: false, is_active: true, status: 'starting' }]
        : [{ id: 'slow_b', name: 'slow_b', display_name: 'Slow B', online: false, is_active: true, status: 'starting' }]
    ),
  });

  globalThis.setTimeout = (fn, delay, ...args) => (
    delay === 1500 ? realSetTimeout(fn, 15, ...args) : realSetTimeout(fn, delay, ...args)
  );

  // 1. Start tracking on connection A, then switch to connection B.
  await act(async () => {
    const first = page.controller.trackAgentLifecycle('slow_a', true);
    const dup = page.controller.trackAgentLifecycle('slow_a', true);
    assert.equal(first.status, 'pending');
    assert.equal(dup.status, 'busy', 'overlapping polls for the same agent must be prevented');
    await tick();
  });
  assert.equal(page.controller.agentLifecycle.get('slow_a')?.pending, true);

  await act(async () => {
    await page.controller.selectHashiConnection('b');
    for (let i = 0; i < 6; i += 1) await tick();
  });
  assert.equal(page.controller.agentLifecycle.get('slow_a'), undefined, 'connection switch clears stale lifecycle entry');
  const aCallsAfterSwitch = page.configCalls.filter((c) => c.connection === 'a').length;
  await new Promise((r) => realSetTimeout(r, 50));
  assert.equal(
    page.configCalls.filter((c) => c.connection === 'a').length,
    aCallsAfterSwitch,
    'no leaked lifecycle polls for connection A after switching to B',
  );

  // 2. Start tracking on connection B, then unmount.
  await act(async () => {
    assert.equal(page.controller.trackAgentLifecycle('slow_b', true).status, 'pending');
    await tick();
  });
  await page.close();
  const totalCallsAfterUnmount = page.configCalls.length;
  await new Promise((r) => realSetTimeout(r, 50));
  assert.equal(page.configCalls.length, totalCallsAfterUnmount, 'no leaked lifecycle polls after unmount');
});
