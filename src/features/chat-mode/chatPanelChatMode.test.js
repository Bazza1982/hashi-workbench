import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

import { CHAT_PANEL_RAIL_WIDTH } from './chatPanelLayout.js';
import { normalizeMessages } from '../chat-panel/messagePolicy.js';
import { composeChatPathTurn } from '../../../server/chat_path_attachments.js';
import { parseTranscriptText } from '../../../server/transcript_policy.js';

const { default: ChatMode } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './ChatMode.jsx';",
});

function installGlobals(dom) {
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    location: dom.window.location,
    localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' }),
  };
  const saved = Object.fromEntries(Object.keys(replacements)
    .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  return () => {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
}

async function renderChatMode({ mobile = false, regular = false, panelLayout = null,
  agents = [{ id: 'may', name: 'may', displayName: 'May', state: 'active' }],
  stateMap = { may: { messages: [] } } } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.example/#wb/telegram',
    pretendToBeVisual: true,
  });
  const restore = installGlobals(dom);
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => {
    root.render(React.createElement(ChatMode, {
      agents,
      sessions: {},
      stateMap,
      activeAgentId: 'may',
      language: 'en',
      ui: { chats: 'Chats', you: 'You' },
      connectionId: 'hashi4',
      connectionScope: '',
      renderAgentPanel: () => React.createElement('div', { className: 'panel' }, 'conversation'),
      mobile,
      regular,
      visible: true,
      readOnly: true,
      panelLayout,
      roster: null,
    }));
  });
  return { dom, root, restore };
}

test('desktop chat mode renders panel separators and honours a collapse', async () => {
  const layout = { leftWidth: 300, rightWidth: null, leftCollapsed: false, rightCollapsed: false };
  const toggles = [];
  const { dom, root, restore } = await renderChatMode({
    panelLayout: {
      layout,
      setWidth: () => {},
      toggle: (side) => toggles.push(side),
    },
  });
  try {
    const grid = dom.window.document.querySelector('main.telegram-layout');
    assert.ok(grid, 'chat mode layout rendered');
    assert.equal(grid.getAttribute('data-panel-layout'), 'desktop');
    assert.equal(grid.getAttribute('data-panel-left'), 'expanded');
    assert.equal(grid.style.getPropertyValue('--wb-chat-panel-left-track'), '300px',
      'a stored width is applied to the grid track');
    const left = dom.window.document.querySelector('[data-chat-panel-separator="left"]');
    assert.ok(left, 'the chat-list separator is present on desktop');
    assert.equal(left.getAttribute('role'), 'separator');
    // The collapse control belongs to the panel it hides, not to the header.
    const inlineToggle = dom.window.document.querySelector('#chat-mode-sidebar [data-panel-toggle="left"]');
    assert.ok(inlineToggle, 'the chat list carries its own collapse control');
    assert.equal(inlineToggle.getAttribute('data-panel-toggle-state'), 'expanded');
    assert.equal(inlineToggle.getAttribute('aria-expanded'), 'true');

    await act(async () => {
      root.render(React.createElement(ChatMode, {
        agents: [{ id: 'may', name: 'may', displayName: 'May', state: 'active' }],
        sessions: {},
        stateMap: { may: { messages: [] } },
        activeAgentId: 'may',
        language: 'en',
        ui: { chats: 'Chats', you: 'You' },
        connectionId: 'hashi4',
        connectionScope: '',
        renderAgentPanel: () => React.createElement('div', { className: 'panel' }, 'conversation'),
        visible: true,
        readOnly: true,
        roster: null,
        panelLayout: {
          layout: { ...layout, leftCollapsed: true },
          setWidth: () => {},
          toggle: (side) => toggles.push(side),
        },
      }));
    });
    const collapsedGrid = dom.window.document.querySelector('main.telegram-layout');
    assert.equal(collapsedGrid.getAttribute('data-panel-left'), 'collapsed');
    assert.equal(collapsedGrid.style.getPropertyValue('--wb-chat-panel-left-track'),
      `${CHAT_PANEL_RAIL_WIDTH}px`, 'the collapsed column keeps its expand rail lane');
    assert.equal(
      dom.window.document.querySelector('[data-chat-panel-separator="left"]'),
      null,
      'a collapsed panel exposes no drag handle',
    );
    assert.equal(
      dom.window.document.getElementById('chat-mode-sidebar').hasAttribute('hidden'),
      true,
      'the collapsed panel is hidden, so the conversation column takes the space',
    );
    const rail = collapsedGrid.querySelector('[data-panel-toggle="left"]');
    assert.ok(rail, 'a collapsed panel leaves a rail in its own grid lane');
    assert.equal(rail.getAttribute('data-panel-toggle-state'), 'collapsed');
    assert.equal(rail.getAttribute('aria-expanded'), 'false');
    assert.equal(rail.getAttribute('aria-label'), 'Expand chat list');
    assert.equal(
      dom.window.document.querySelector('#chat-mode-sidebar [data-panel-toggle]'),
      null,
      'a collapsed panel does not hide its own way back inside the hidden panel',
    );
  } finally {
    await act(async () => { root.unmount(); });
    restore();
  }
});

test('phone and tablet chat layouts get no panel controls at all', async () => {
  for (const mode of [{ mobile: true }, { regular: true }]) {
    const { dom, root, restore } = await renderChatMode({
      ...mode,
      panelLayout: {
        layout: { leftWidth: 300, rightWidth: null, leftCollapsed: false, rightCollapsed: false },
        setWidth: () => {},
        toggle: () => {},
      },
    });
    try {
      const grid = dom.window.document.querySelector('main.telegram-layout');
      assert.equal(grid.getAttribute('data-panel-layout'), null);
      assert.equal(grid.getAttribute('style'), null,
        'no inline grid track is written below the desktop breakpoint');
      assert.equal(dom.window.document.querySelector('[data-chat-panel-separator]'), null);
      assert.equal(dom.window.document.querySelector('[data-panel-toggle]'), null,
        'no panel control exists below the desktop breakpoint');
      assert.equal(
        dom.window.document.getElementById('chat-mode-sidebar').hasAttribute('hidden'),
        false,
      );
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  }
});

// A saved collapse is a desktop arrangement. On phone and tablet widths the
// side panels carry the only way to move between list, conversation and
// details, and the toggle that would bring a hidden panel back is not rendered
// there — so the stored preference must not be applied at all.
test('a saved desktop collapse never hides the phone or tablet panels', async () => {
  for (const mode of [{ mobile: true }, { regular: true }]) {
    const { dom, root, restore } = await renderChatMode({
      ...mode,
      panelLayout: {
        layout: { leftWidth: 300, rightWidth: 280, leftCollapsed: true, rightCollapsed: true },
        setWidth: () => {},
        toggle: () => {},
      },
    });
    try {
      const sidebar = dom.window.document.getElementById('chat-mode-sidebar');
      assert.equal(sidebar.hasAttribute('hidden'), false,
        "the stored desktop collapse does not hide this breakpoint's chat list");
      const grid = dom.window.document.querySelector('main.telegram-layout');
      assert.equal(grid.getAttribute('data-panel-layout'), null);
      assert.equal(grid.getAttribute('style'), null);
      assert.equal(dom.window.document.querySelector('[data-chat-panel-separator]'), null);
      assert.equal(dom.window.document.querySelector('[data-panel-toggle]'), null);
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  }
});

test('narrowing the window after a collapse leaves the chat list reachable', async () => {
  const panelLayout = {
    layout: { leftWidth: 300, rightWidth: null, leftCollapsed: true, rightCollapsed: false },
    setWidth: () => {},
    toggle: () => {},
  };
  const { dom, root, restore } = await renderChatMode({ panelLayout });
  try {
    const desktopGrid = dom.window.document.querySelector('main.telegram-layout');
    assert.equal(desktopGrid.getAttribute('data-panel-left'), 'collapsed');
    assert.equal(
      dom.window.document.getElementById('chat-mode-sidebar').hasAttribute('hidden'),
      true,
      'the desktop collapse hides the chat list while the toggle is available',
    );

    // Same stored preference, now painted at phone width: no toggle exists, so
    // the panel has to come back on its own.
    await act(async () => {
      root.render(React.createElement(ChatMode, {
        agents: [{ id: 'may', name: 'may', displayName: 'May', state: 'active' }],
        sessions: {},
        stateMap: { may: { messages: [] } },
        activeAgentId: 'may',
        language: 'en',
        ui: { chats: 'Chats', you: 'You' },
        connectionId: 'hashi4',
        connectionScope: '',
        renderAgentPanel: () => React.createElement('div', { className: 'panel' }, 'conversation'),
        mobile: true,
        mobilePage: 'list',
        visible: true,
        readOnly: true,
        roster: null,
        panelLayout,
      }));
    });
    assert.equal(
      dom.window.document.getElementById('chat-mode-sidebar').hasAttribute('hidden'),
      false,
      'the phone layout ignores the stored desktop collapse',
    );
  } finally {
    await act(async () => { root.unmount(); });
    restore();
  }
});
// A shadow agent has no live Run: HASHI only echoes the inbox delivery ack and
// the real answer arrives later through /api/admin/notify.
test('a shadow agent keeps the typing dots until its out-of-band reply lands', async () => {
  const at = (offset) => new Date(Date.now() - offset).toISOString();
  const ask = { role: 'user', content: 'is port 40729 listening?', timestamp: at(60_000) };
  const ack = { role: 'assistant', channel: 'final', kind: 'final', timestamp: at(59_000),
    content: '📥 Delivered to shadow inbox (message_20261203_040000_1.md).' };
  const reply = { role: 'assistant', channel: 'notification', history_eligible: false,
    timestamp: at(30_000), content: 'Port 40729 is listening.' };
  const shadow = { id: 'may', name: 'may', displayName: 'May', state: 'active', active_backend: 'shadow' };

  for (const [messages, expected] of [[[ask, ack], true], [[ask, ack, reply], false]]) {
    const { dom, root, restore } = await renderChatMode({ agents: [shadow], stateMap: { may: { messages } } });
    try {
      const dots = dom.window.document.querySelector('.telegram-chat-item .typing-dots');
      assert.equal(Boolean(dots), expected, messages.map(message => message.channel || message.role).join(','));
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  }

  // The same messages on an ordinary agent must not light the indicator.
  const plain = { ...shadow, active_backend: 'her-v3' };
  const { dom, root, restore } = await renderChatMode({ agents: [plain], stateMap: { may: { messages: [ask, ack] } } });
  try {
    assert.equal(dom.window.document.querySelector('.telegram-chat-item .typing-dots'), null);
  } finally {
    await act(async () => { root.unmount(); });
    restore();
  }
});

// The same indicator must respect the two ways the relay flow ends early: a send
// HASHI rejected, and HASHI's own restart receipts sharing the notification channel.
test('a rejected shadow question or a HASHI receipt keeps the dots honest', async () => {
  const at = (offset) => new Date(Date.now() - offset).toISOString();
  const ask = { role: 'user', content: 'check the build', timestamp: at(120_000) };
  const ack = { role: 'assistant', channel: 'final', kind: 'final', timestamp: at(119_000),
    content: '📥 Delivered to shadow inbox (message_20261203_060000_1.md).' };
  // HASHI labels its own rendered receipts at the publisher (Bazza1982/HASHI#344).
  const receipt = { role: 'assistant', channel: 'notification', timestamp: at(90_000),
    contentFormat: 'plain-text', kind: 'system-receipt', content: '✅ LAB has restarted and is back online.' };
  const reply = { role: 'assistant', channel: 'notification', timestamp: at(60_000),
    contentFormat: 'markdown', content: 'Port 40729 is listening.' };
  const shadow = { id: 'may', name: 'may', displayName: 'May', state: 'active', active_backend: 'shadow' };

  for (const [messages, expected] of [
    [[{ ...ask, optimistic: true, optimisticId: 'optimistic-1', deliveryState: 'failed' }], false],
    [[ask, ack, receipt], true],
    [[ask, ack, receipt, reply], false],
    // A relayed plain-text answer led by a glyph is an answer, not a receipt.
    [[ask, ack, receipt, { ...reply, contentFormat: 'plain-text', content: '✅ Port 40729 is listening.' }], false],
  ]) {
    const { dom, root, restore } = await renderChatMode({ agents: [shadow], stateMap: { may: { messages } } });
    try {
      assert.equal(Boolean(dom.window.document.querySelector('.telegram-chat-item .typing-dots')), expected,
        messages.map(message => message.deliveryState || message.contentFormat || message.channel || message.role).join(','));
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  }
});

// A slash command is answered by HASHI Core, not the relay: it must not light
// the dots when the agent is idle, nor clear them while a real question is open.
test('a shadow slash command neither lights nor clears the typing dots', async () => {
  const at = (offset) => new Date(Date.now() - offset).toISOString();
  const ask = { role: 'user', content: 'is port 40729 listening?', timestamp: at(60_000) };
  const ack = { role: 'assistant', channel: 'final', kind: 'final', timestamp: at(59_000),
    content: '📥 Delivered to shadow inbox (message_20261207_000000_1.md).' };
  const version = { role: 'user', content: '/version', channel: 'command', timestamp: at(30_000) };
  const shadow = { id: 'may', name: 'may', displayName: 'May', state: 'active', active_backend: 'shadow' };

  for (const [messages, expected] of [[[version], false], [[ask, ack, version], true]]) {
    const { dom, root, restore } = await renderChatMode({ agents: [shadow], stateMap: { may: { messages } } });
    try {
      assert.equal(Boolean(dom.window.document.querySelector('.telegram-chat-item .typing-dots')), expected,
        messages.map(message => message.content).join(','));
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  }
});

// A pending send keeps the dots on: the row the user just sent carries the Run the
// controller dispatched, so it is ordinary chat however it starts. A bare command
// row (no attachment, no run identity) stays quiet.
test('a pending shadow send keeps the typing dots while its row is pending', async () => {
  const at = (offset) => new Date(Date.now() - offset).toISOString();
  const pending = { optimisticId: 'optimistic-1', optimistic: true, role: 'user',
    content: '/version', timestamp: at(30_000), deliveryState: 'accepted', requestId: 'req_1' };
  const bare = { role: 'user', content: '/version', channel: 'command', timestamp: at(30_000) };
  // The compat record of a path turn: visible text is the stripped line, the send
  // fact survives the conversion.
  const pathLine = JSON.stringify({ role: 'user', timestamp: at(30_000),
    text: composeChatPathTurn('/status', [{ filename: 'C:/logs', kind: 'folder', is_dir: true }]) });
  const [pathTurn] = normalizeMessages(parseTranscriptText(`${pathLine}\n`));
  const shadow = { id: 'may', name: 'may', displayName: 'May', state: 'active', active_backend: 'shadow' };

  for (const [messages, expected] of [[[pending], true], [[pathTurn], true], [[bare], false]]) {
    const { dom, root, restore } = await renderChatMode({ agents: [shadow], stateMap: { may: { messages } } });
    try {
      assert.equal(Boolean(dom.window.document.querySelector('.telegram-chat-item .typing-dots')), expected,
        messages.map(message => message.content).join(','));
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  }
});

// A "/" line is only a command when it carries no attachment: sent with a file it
// becomes ordinary chat to the inbox, so the dots have to stay on.
test('a shadow slash line sent with an attachment keeps the typing dots', async () => {
  const at = (offset) => new Date(Date.now() - offset).toISOString();
  const withFile = { role: 'user', content: '/version', timestamp: at(30_000),
    attachments: [{ kind: 'file', filename: 'version-log.txt', mime_type: 'text/plain' }] };
  const bare = { role: 'user', content: '/version', channel: 'command', timestamp: at(30_000) };
  const shadow = { id: 'may', name: 'may', displayName: 'May', state: 'active', active_backend: 'shadow' };

  for (const [messages, expected] of [[[withFile], true], [[bare], false]]) {
    const { dom, root, restore } = await renderChatMode({ agents: [shadow], stateMap: { may: { messages } } });
    try {
      assert.equal(Boolean(dom.window.document.querySelector('.telegram-chat-item .typing-dots')), expected,
        messages.map(message => message.content).join(','));
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  }
});