import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { JSDOM } from 'jsdom';
import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const chatUrl = new URL('./ChatMode.jsx', import.meta.url);
const { default: ChatMode } = await loadJsxModule({
  fromUrl: chatUrl,
  resolveDir: fileURLToPath(new URL('.', chatUrl)),
  contents: await fs.readFile(chatUrl, 'utf8'),
});

const h = React.createElement;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const ACTIVE_AGENTS = [
  { id: 'a', name: 'Alpha', displayName: 'Alpha', isActive: true, online: true },
  { id: 'b', name: 'Beta', displayName: 'Beta', isActive: true, online: true },
];
const MIXED_AGENTS = [...ACTIVE_AGENTS, { id: 'c', name: 'Gamma', displayName: 'Gamma', isActive: false, online: false }];

async function renderChat({ agents, mobile = false, showInactiveAgents = false }) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example/#wb/chats', pretendToBeVisual: true });
  const toggles = [];
  const replacements = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    location: dom.window.location, localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    fetch: async () => Response.json({ ok: true }),
  };
  const saved = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  dom.window.HTMLElement.prototype.attachEvent = () => {};
  dom.window.HTMLElement.prototype.detachEvent = () => {};
  Object.defineProperty(dom.window.document, 'visibilityState', { get: () => 'visible' });
  dom.window.HTMLElement.prototype.getClientRects = function () { return this.closest('[hidden]') ? [] : [{ width: 600, height: 200 }]; };
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 600, bottom: 100, height: 100, width: 600 });

  const root = createRoot(dom.window.document.getElementById('root'));
  const ui = { ...WORKBENCH_UI_TEXT.en, chatMessageLocale: 'en', chatTranscriptLabel: 'Transcript' };
  const props = {
    agents, sessions: {}, stateMap: {}, activeAgentId: 'a', connectionId: 'connection-a',
    backendLabel: 'HASHI test', language: 'en', ui, mobile, visible: true,
    mobilePage: mobile ? 'list' : 'chat', showInactiveAgents,
    onActiveAgentChange() {}, onMobilePageChange() {}, onMobileBack() {},
    onShowInactiveAgentsChange: next => { toggles.push(next); },
    renderAgentPanel: () => null,
  };
  await act(async () => root.render(h(ChatMode, props)));
  await act(async () => { await delay(20); });
  return {
    body: dom.window.document.body,
    toggles,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    },
  };
}

const sidebarChildren = body => [...body.querySelector('.telegram-sidebar').children]
  .map(node => node.className || node.tagName.toLowerCase());

test('inactive filter row is hidden entirely when no member is inactive', async () => {
  const view = await renderChat({ agents: ACTIVE_AGENTS });
  try {
    assert.equal(view.body.querySelector('.telegram-inactive-filter'), null, 'a zero count leaves no filter row behind');
    assert.equal(view.body.querySelector('.telegram-sidebar-options'), null, 'no empty wrapper, border or spacing is rendered');
    assert.ok(view.body.querySelector('#telegram-chat-list'), 'the member list still renders');
    assert.deepEqual(sidebarChildren(view.body), ['telegram-sidebar-header', 'chat-search-entry', 'chat-search-panel', 'telegram-chat-list']);
  } finally {
    await view.unmount();
  }
});

test('inactive filter row sits below the member list and keeps its toggle behaviour', async () => {
  const view = await renderChat({ agents: MIXED_AGENTS, showInactiveAgents: false });
  try {
    const row = view.body.querySelector('.telegram-sidebar-options');
    const list = view.body.querySelector('#telegram-chat-list');
    assert.ok(row, 'the row appears once at least one member is inactive');
    assert.equal(row.querySelector('.telegram-inactive-count').textContent, '1', 'count matches the hidden members');
    const children = sidebarChildren(view.body);
    assert.equal(children.at(-1), 'telegram-sidebar-options', 'the row is the last thing in the sidebar, under the list');
    assert.ok(list.compareDocumentPosition(row) & 4, 'the list precedes the row in document order');
    const button = row.querySelector('.telegram-inactive-filter');
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    assert.equal(button.getAttribute('aria-controls'), 'telegram-chat-list');
    await act(async () => Simulate.click(button));
    assert.deepEqual(view.toggles, [true]);
  } finally {
    await view.unmount();
  }
});

test('compact layout keeps the previous behaviour and never shows the row', async () => {
  const view = await renderChat({ agents: MIXED_AGENTS, mobile: true });
  try {
    assert.equal(view.body.querySelector('.telegram-inactive-filter'), null);
  } finally {
    await view.unmount();
  }
});
