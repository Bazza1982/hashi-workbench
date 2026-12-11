import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const workspaceUrl = new URL('./SimpleWorkspace.jsx', import.meta.url);
const { SimpleWorkspace } = await loadJsxModule({
  fromUrl: workspaceUrl,
  resolveDir: fileURLToPath(new URL('.', workspaceUrl)),
  contents: await fs.readFile(workspaceUrl, 'utf8'),
});

const h = React.createElement;

// The desktop host: it owns the window, the PIN lock and Agent takeover, and it
// reports them by pushing a snapshot. Settings must follow it, not its own
// memory of what the browser looked like when the panel opened.
function desktopHost(initial) {
  let state = initial;
  const listeners = new Set();
  return {
    state: () => state,
    getState: async () => ({ ok: true, ...state }),
    onState(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    openBrowser: async () => {
      state = {
        ...state,
        browser: { ...state.browser, opened: true, locked: true, tabCount: 0 },
      };
      return { ok: true };
    },
    report(next) {
      state = { ...state, ...next };
      for (const listener of listeners) listener({ ok: true, ...state });
    },
    listenerCount: () => listeners.size,
  };
}

const CLOSED = {
  browser: { available: true, opened: false, locked: null, tabCount: 0, agentControlConfigured: true },
  worker: { configured: true, validationReason: '' },
};

const controller = {
  language: 'en',
  hashi: {
    connections: [{
      id: 'conn-1',
      remote_url: 'http://127.0.0.1:1',
      authorization_namespace: 'ns-1',
      authenticated_instance_id: 'HASHI6',
      connection_epoch: 1,
      label: 'Local',
    }],
    active_connection: 'conn-1',
    authorization_namespace: 'ns-1',
    authenticated_instance_id: 'HASHI6',
    connection_epoch: 1,
  },
  stateMap: { may: { sessionId: 'ses-1', contextGeneration: 1 } },
  commandMap: {},
  selectConversationSession: async () => ({ sessionId: 'ses-1', contextGeneration: 1 }),
  runAgentCommand: async () => ({ ok: true }),
  sendMessage: async () => ({ ok: true }),
  prepareOutgoingMessage: () => ({ text: '', uploads: [], pathAttachments: [] }),
};
const agent = { id: 'may', name: 'May', display_name: 'May', displayName: 'May' };

function mountWorkspace(host) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.example/#wb/simple',
    pretendToBeVisual: true,
  });
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    location: dom.window.location,
    localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    hashiDesktop: host,
    hashiWorkbench: { systemLanguages: [] },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, sessions: [] }) }),
  };
  const saved = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
  return {
    dom,
    document: dom.window.document,
    root,
    settle,
    async render() {
      await act(async () => root.render(h(SimpleWorkspace, { controller, agent })));
      await settle();
    },
    click(element) {
      return act(async () => {
        element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    },
    restore() {
      act(() => root.unmount());
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    },
  };
}

async function openBrowserPage(view) {
  const entry = view.document.querySelector('.simple-settings-entry');
  assert.ok(entry, 'the settings entry exists');
  await view.click(entry);
  const links = [...view.document.querySelectorAll('.simple-settings-link')];
  const browserLink = links.find(node => /Browser/i.test(node.textContent));
  assert.ok(browserLink, `a Browser settings category exists: ${links.map(node => node.textContent).join(' | ')}`);
  await view.click(browserLink);
  return view.document.querySelector('.simple-settings-page-content');
}

const pageText = node => node?.textContent?.replace(/\s+/gu, ' ') || '';
const agentRow = node => [...node.querySelectorAll('div')]
  .map(row => pageText(row))
  .find(row => /PIN|Ready|tab|Agent/i.test(row)) || '';

test('the Browser page follows the desktop host while the person stays on it', async () => {
  const host = desktopHost(CLOSED);
  const view = mountWorkspace(host);
  try {
    await view.render();
    const page = await openBrowserPage(view);
    assert.match(pageText(page), /Not open/u, 'starts from the closed window the host reported');

    // Opening the window happens in the main process; the page must stop saying
    // "Not open" without being remounted or navigating away.
    const openButton = [...page.querySelectorAll('button')].find(node => /Open browser/u.test(pageText(node)));
    assert.ok(openButton, 'the page offers to open the browser');
    await view.click(openButton);
    await view.settle();
    assert.doesNotMatch(pageText(view.document.querySelector('.simple-settings-page-content')), /Not open/u,
      'the page follows the window that just opened');
    assert.match(pageText(view.document.querySelector('.simple-settings-page-content')), /PIN/u,
      'a window on its PIN screen is not "ready for an Agent"');

    // The person unlocks and opens a page inside the browser window: the main
    // process pushes that, and the row must change while they watch.
    await act(async () => {
      // The bridge has been stopped: its descriptor is still on disk (the stop
      // rewrites it as switched off and the host republishes it), so the row
      // must read the running flag, not the file.
      host.report({
        browser: {
          available: true, opened: true, locked: false, tabCount: 1, agentControlConfigured: true,
          bridgeRunning: false, descriptorPublished: true,
        },
      });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await view.settle();
    const unlocked = view.document.querySelector('.simple-settings-page-content');
    assert.match(pageText(unlocked), /Ready/u, 'unlocked with a tab is ready for takeover');
    assert.doesNotMatch(pageText(unlocked), /PIN/u);
    assert.match(pageText(unlocked), /Starts when an Agent takes over/u,
      'a stopped bridge with a leftover descriptor is not claimed to be running');
    assert.doesNotMatch(pageText(unlocked), /Running/u, 'the bridge row never says "Running" while nothing serves');

    // A push can be missed while the window is in the background (the PIN even
    // re-locks on a timer): coming back to Workbench re-reads the host.
    await act(async () => {
      host.state = () => ({ ...CLOSED, browser: { ...CLOSED.browser, opened: true, locked: true, tabCount: 2 } });
      host.getState = async () => ({ ok: true, ...host.state() });
      window.dispatchEvent(new view.dom.window.Event('focus'));
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await view.settle();
    const relocked = view.document.querySelector('.simple-settings-page-content');
    assert.match(pageText(relocked), /PIN/u, 'returning to the window picks up the PIN auto-lock');
  } finally {
    view.restore();
  }
  assert.equal(host.listenerCount(), 0, 'the page stops listening when it goes away');
});