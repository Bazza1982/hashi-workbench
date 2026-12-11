import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { JSDOM } from 'jsdom';
import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const panelUrl = new URL('../chat-panel/AgentPanel.jsx', import.meta.url);
const { ChatMode, ChatTranscript, highlightSearchTree } = await loadJsxModule({
  fromUrl: panelUrl,
  resolveDir: fileURLToPath(new URL('.', panelUrl)),
  contents: `${await fs.readFile(panelUrl, 'utf8')}\nexport { default as ChatMode } from '../chat-mode/ChatMode.jsx';\nexport { highlightSearchTree } from '../chat-search/SearchHistory.jsx';`,
});

const h = React.createElement;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const rows = Array.from({ length: 3 }, (_, i) => ({ result_id: `hit-${i}`, agent_id: 'b', session_id: 'old-b',
  context_generation: 1, role: 'assistant', snippet: `needle historic ${i}`, timestamp: '2026-09-01T00:00:00Z' }));
const messages = Array.from({ length: 41 }, (_, i) => ({ message_ref: `message:${i}`, role: 'assistant',
  text: i === 20 ? '**needle**\n\n```js\nneedle [x].*\n```\n![private image](https://not-used.invalid/image)\n<img src=x onerror="alert(1)">' : `Historic context ${i}`,
  content_format: 'markdown', timestamp: '2026-09-01T00:00:00Z' }));

test('safe Markdown highlighter creates text/mark nodes, never evaluates the literal query as markup or regex', () => {
  const tree = { children: [{ type: 'text', value: 'Here [x].* and <script> are literal.' }] };
  highlightSearchTree(tree, '[x].*');
  assert.equal(tree.children.filter(node => node.tagName === 'mark').length, 1);
  assert.equal(tree.children.find(node => node.tagName === 'mark').children[0].value, '[x].*');
  assert.equal(tree.children.filter(node => node.tagName === 'script').length, 0);
});

for (const [mode, mobile, regular] of [['wide', false, false], ['regular', false, true], ['compact', true, false]]) {
  test(`actual ChatMode and ChatTranscript preserve drafts/unread and isolate historical browsing (${mode})`, { timeout: 10000 }, async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example/#wb/chats', pretendToBeVisual: true });
    const calls = []; let active = 'a', readCount = 0, panelMounted = 0, extraLive = false;
    const agents = [{ id: 'a', name: 'Alpha', displayName: 'Alpha', isActive: true, online: true },
      { id: 'b', name: 'Beta', displayName: 'Beta', isActive: false, online: false }];
    const replacements = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
      location: dom.window.location, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
      requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
      fetch: async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : {}; calls.push({ url, body });
        let result = { ok: true, overview: {} };
        if (url.endsWith('/query')) result = { ok: true, connection_id: 'connection-a', search_id: 'search-a',
          results: rows, found_count: 3, done: true, next_offset: null, coverage: { complete: true, reasons: [] } };
        if (url.endsWith('/context')) result = { ok: true, connection_id: 'connection-a', result_id: body.result_id,
          agent_id: 'b', session_id: 'old-b', context_generation: 1, target_ref: 'message:20', messages, read_only: true };
        return Response.json(result);
      },
    };
    const saved = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    // React was imported outside a browser; jsdom needs harmless legacy focus shims.
    dom.window.HTMLElement.prototype.attachEvent = () => {};
    dom.window.HTMLElement.prototype.detachEvent = () => {};
    Object.defineProperty(dom.window.document, 'visibilityState', { get: () => 'visible' });
    Object.defineProperties(dom.window.HTMLElement.prototype, {
      clientHeight: { configurable: true, get() { return this.classList.contains('chat-search-history-messages') ? 300 : 200; } },
      scrollHeight: { configurable: true, get() { return 1000; } },
    });
    dom.window.HTMLElement.prototype.getClientRects = function () { return this.closest('[hidden]') ? [] : [{ width: 600, height: 200 }]; };
    dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
      const viewport = this.closest('.chat-search-history-messages');
      return { top: this.dataset.searchMessage ? Number(this.dataset.searchMessage.split(':')[1]) * 100 - (viewport?.scrollTop || 0) : 0,
        left: 0, right: 600, bottom: 100, height: 100, width: 600 };
    };
    const root = createRoot(dom.window.document.getElementById('root'));
    const ui = { ...WORKBENCH_UI_TEXT.en, chatMessageLocale: 'en', chatTranscriptLabel: 'Transcript' };
    const live = [{ messageRef: 'live', role: 'assistant', content: 'Current live reply', timestamp: '2026-09-16T00:00:00Z' }];
    const readSnapshot = { scopeToken: 'only-current', highWater: 1 };
    function Panel({ agent, properties }) {
      const [draft] = useState(() => { panelMounted++; return 'unsent draft'; });
      const navigation = properties.historyNavigation;
      const transcript = navigation?.messages || (extraLive ? [...live, { ...live[0], messageRef: 'new-live', content: 'New arriving reply' }] : live);
      return h('section', { className: 'panel' },
        h('button', { className: 'test-agent-search', onClick: properties.onSearch }, 'Search agent'),
        navigation ? h('div', { className: 'chat-original-navigation' },
          h('button', { className: 'test-back-search', onClick: navigation.onBack }, 'Back to results'),
          h('button', { className: 'test-current', onClick: navigation.onCurrent }, 'Return to current conversation')) : null,
        h(ChatTranscript, { agentId: agent.id, displayName: agent.name, messages: transcript,
          ui, quoteUi: { copy: 'Copy', copied: 'Copied', copyFailed: 'Copy failed', quoteReply: 'Quote reply', actions: 'Actions' },
          historyNavigation: navigation, visible: properties.transcriptVisible, scrollRequest: properties.conversationOpenRequest,
          captureRendered: navigation ? null : () => readSnapshot, onAcknowledgeRendered: navigation ? null : () => { readCount++; } }),
        navigation?.readOnly ? null : h('textarea', { value: draft, readOnly: true, 'data-testid': 'retained-draft' }));
    }
    let props;
    const render = () => act(async () => root.render(h(ChatMode, props)));
    const click = async node => { assert.ok(node); await act(async () => Simulate.click(node)); };
    const waitFor = async predicate => { for (let i = 0; i < 100 && !predicate(); i++) await act(async () => { await delay(15); }); assert.ok(predicate()); };
    const body = dom.window.document;
    props = { agents, sessions: {}, stateMap: { a: { messages: live }, b: { messages: [] } },
      activeAgentId: active, connectionId: 'connection-a', backendLabel: 'HASHI test', language: 'en', ui,
      mobile, regular, mobilePage: mobile ? 'list' : 'chat', visible: true,
      onActiveAgentChange: id => { active = id; }, onMobilePageChange() {}, onMobileBack() {},
      unreadByAgent: { b: { count: 7, badge: '7' } },
      renderAgentPanel: (agent, properties) => h(Panel, { key: agent.id, agent, properties }),
    };
    try {
      await render(); await act(async () => { await delay(40); });
      await click(body.querySelector('.chat-search-entry'));
      const input = body.querySelector('input[type=search]');
      await act(async () => Simulate.change(input, { target: { value: 'needle' } }));
      await waitFor(() => body.querySelectorAll('.chat-search-result').length === 3);
      assert.equal(calls.find(call => call.url.endsWith('/query')).body.agent_id, null);
      const readBefore = readCount;
      body.querySelector('.chat-search-results').scrollTop = 125;
      await click(body.querySelector('.chat-search-result'));
      await waitFor(() => body.querySelector('.chat-original-navigation') && body.querySelector('.chat-transcript .is-search-target'));
      await act(async () => { await delay(50); });
      assert.equal(active, 'a', 'Historical browsing presents Beta without switching the live Alpha Session');
      assert.equal(readCount, readBefore, 'Historical navigation cannot clear unread at the live high-water');
      assert.equal(body.querySelector('.telegram-chat-unread').textContent, '7');
      assert.equal(body.querySelector('.chat-search-history'), null, 'The separate history viewer is no longer the destination');
      assert.equal(body.querySelector('.chat-search-live:not([hidden]) [data-testid=retained-draft]'), null, 'Archived Session hides the live composer');
      assert.equal(panelMounted, 2, 'Moving to the source Agent mounts that Agent panel once');
      const viewport = body.querySelector('.chat-search-live:not([hidden]) .chat-transcript .chat');
      viewport.scrollTop = 200; extraLive = true; await render(); await act(async () => { await delay(50); });
      assert.equal(viewport.scrollTop, 200); assert.equal(readCount, readBefore);
      await click(body.querySelector('.test-back-search'));
      await act(async () => { await delay(50); });
      assert.equal(input.value, 'needle'); assert.equal(body.querySelector('.chat-search-results').scrollTop, 125);
      assert.equal(body.querySelector('.chat-search-panel').hidden, false);
      assert.ok(!body.querySelector('.chat-search-history'), 'Back never resurrects the separate reader');
      if (mobile) {
        await click(body.querySelector('.chat-search-result'));
        await waitFor(() => body.querySelector('.chat-original-navigation'));
        await act(async () => { dom.window.history.back(); await delay(50); });
        assert.ok(!body.querySelector('.chat-original-navigation'), 'native Back clears presented history');
        assert.equal(body.querySelector('.telegram-main').hidden, true, 'only search results occupy the compact page');
        assert.equal(input.value, 'needle');
        assert.equal(body.querySelector('.chat-search-results').scrollTop, 125);
        await act(async () => { dom.window.history.forward(); await delay(50); });
        await waitFor(() => body.querySelector('.chat-original-navigation'));
        await click(body.querySelector('.mobile-chat-back'));
        await act(async () => { await delay(50); });
        assert.ok(!body.querySelector('.chat-original-navigation'), 'header Back uses search navigation');
      }
      await click(body.querySelector('.chat-search-result'));
      await waitFor(() => body.querySelector('.chat-original-navigation'));
      await click(body.querySelector('.test-current'));
      assert.equal(active, 'b'); assert.equal(body.querySelector('.chat-original-navigation'), null);
      assert.equal(body.querySelector('.chat-search-live:not([hidden]) [data-testid=retained-draft]').value, 'unsent draft');
      await click(body.querySelector('.chat-search-live:not([hidden]) .test-agent-search'));
      await waitFor(() => calls.filter(call => call.url.endsWith('/query')).at(-1)?.body.agent_id === 'a');
      assert.equal(body.querySelectorAll('.chat-search-panel').length, 1);
      assert.equal(calls.some(call => /\/api\/chat$|\/fresh$|\/runs$|\/select$/.test(call.url)), false);
    } finally {
      await act(async () => root.unmount()); dom.window.close();
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    }
  });
}

// Reuse the exact transcript on one Agent, including an existing frozen live
// window. A cross-Agent test alone remounts it and cannot expose this regression.
test('original navigation isolates a frozen live window and re-locates the same target after return', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example', pretendToBeVisual: true });
  const replacements = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window) };
  const saved = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  dom.window.HTMLElement.prototype.attachEvent = () => {};
  dom.window.HTMLElement.prototype.detachEvent = () => {};
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientHeight: { configurable: true, get() { return 200; } },
    scrollHeight: { configurable: true, get() { return 1000; } },
    scrollTop: { configurable: true, get() { return this.testScrollTop || 0; },
      set(value) { this.testScrollTop = Math.max(0, Math.min(800, value)); } },
  });
  dom.window.HTMLElement.prototype.getClientRects = () => [{ width: 600, height: 200 }];
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    const top = this.dataset.messageKey ? 520 - (this.closest('.chat')?.scrollTop || 0) : 0;
    return { top, left: 0, right: 600, bottom: top + 200, height: 200, width: 600 };
  };
  const root = createRoot(dom.window.document.getElementById('root'));
  const ui = { ...WORKBENCH_UI_TEXT.en, chatMessageLocale: 'en', chatTranscriptLabel: 'Transcript' };
  const live = [{ messageRef: 'live-1', role: 'assistant', content: 'Live reading passage' }];
  const historical = [{ messageRef: 'original-1', role: 'assistant', content: 'Original retained passage' }];
  const navigation = { key: 'session-old:1:original-1', targetMessageRef: 'original-1', readOnly: true };
  const render = async (messages, historyNavigation = null, scrollRequest = 0) => act(async () => {
    root.render(h(ChatTranscript, { agentId: 'a', displayName: 'Alpha', messages, visible: true,
      ui, quoteUi: { copy: 'Copy', quoteReply: 'Quote reply', actions: 'Actions' }, historyNavigation, scrollRequest }));
  });
  try {
    await render(live);
    const chat = dom.window.document.querySelector('.chat');
    await act(async () => {
      chat.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -1, bubbles: true }));
      chat.scrollTop = 180; Simulate.scroll(chat);
    });
    assert.ok(dom.window.document.querySelector('.chat-jump-to-latest'), 'live reading is frozen');
    await render(historical, navigation);
    assert.ok(!dom.window.document.querySelector('[data-message-key="live-1"]'), 'frozen live body cannot shadow the original');
    assert.ok(dom.window.document.querySelector('[data-message-key="original-1"]'));
    assert.ok(!dom.window.document.querySelector('.chat-jump-to-latest'), 'history has no live-follow control');
    assert.equal(chat.scrollTop, 520, 'original is located in the shared transcript');
    await act(async () => { chat.scrollTop = 250; Simulate.scroll(chat); });
    const advancedLive = [...live, { messageRef: 'live-2', role: 'assistant', content: 'Later live arrival' }];
    await render(advancedLive);
    assert.equal(chat.scrollTop, 180, 'Back restores the live anchor, not the historical offset');
    assert.ok(!dom.window.document.querySelector('[data-message-key="live-2"]'), 'Back preserves the frozen live window');
    await render(historical, navigation);
    assert.equal(chat.scrollTop, 520, 'reopening the same original locates it again');
    await act(async () => { chat.scrollTop = 90; Simulate.scroll(chat); });
    await render(historical, { ...navigation });
    assert.equal(chat.scrollTop, 90, 'ordinary re-render cannot steal manual historical scrolling');
    await render(historical, { ...navigation, key: 'session-old:2:original-1' });
    assert.equal(chat.scrollTop, 520, 'same message ref in a new generation is a new navigation');
    await render(advancedLive, null, 1);
    assert.equal(chat.scrollTop, 800, 'explicit current conversation resumes the live edge');
    assert.ok(dom.window.document.querySelector('[data-message-key="live-2"]'));
  } finally {
    await act(async () => root.unmount()); dom.window.close();
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
});
