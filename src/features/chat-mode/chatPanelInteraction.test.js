import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

import { CHAT_PANEL_DEFAULT_WIDTH, CHAT_PANEL_MAX_WIDTH, CHAT_PANEL_MIN_WIDTH } from './chatPanelLayout.js';

const { default: ChatPanelSeparator } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './ChatPanelSeparator.jsx';",
});
const { default: ChatPanelToggle } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './ChatPanelToggle.jsx';",
});

function installGlobals(dom) {
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    location: dom.window.location,
    localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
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

async function mount(element) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.example/#wb/telegram',
    pretendToBeVisual: true,
  });
  const restore = installGlobals(dom);
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => { root.render(element); });
  return { dom, root, restore };
}

function pointerEvent(dom, type, { pointerId = 1, clientX = 0, button = 0 } = {}) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX, button });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  return event;
}

test('each panel owns its toggle, and a collapsed panel keeps a rail', async () => {
  const toggled = [];
  const { dom, root, restore } = await mount(React.createElement(ChatPanelToggle, {
    side: 'left',
    label: 'Collapse chat list',
    controls: 'chat-mode-sidebar',
    onToggle: (side) => toggled.push(side),
  }));
  try {
    const inline = dom.window.document.querySelector('[data-panel-toggle="left"]');
    assert.ok(inline, 'the left panel renders its own control');
    // Keyboard users reach the toggle: it is a real button, not a div.
    assert.equal(inline.tagName, 'BUTTON');
    assert.equal(inline.getAttribute('aria-label'), 'Collapse chat list');
    assert.equal(inline.getAttribute('aria-expanded'), 'true');
    assert.equal(inline.getAttribute('aria-controls'), 'chat-mode-sidebar');
    assert.equal(inline.getAttribute('data-panel-toggle-state'), 'expanded');
    assert.equal(inline.className.includes('is-rail'), false,
      'an expanded panel carries the control inside its own header');
    assert.equal(inline.textContent.trim(), '‹', 'the expanded left panel offers a collapse arrow');

    await act(async () => { inline.click(); });
    assert.deepEqual(toggled, ['left']);

    await act(async () => {
      root.render(React.createElement(ChatPanelToggle, {
        side: 'left',
        collapsed: true,
        label: 'Expand chat list',
        controls: 'chat-mode-sidebar',
        onToggle: (side) => toggled.push(side),
      }));
    });
    const rail = dom.window.document.querySelector('[data-panel-toggle="left"]');
    assert.equal(rail.getAttribute('aria-expanded'), 'false');
    assert.equal(rail.getAttribute('data-panel-toggle-state'), 'collapsed');
    assert.equal(rail.getAttribute('aria-label'), 'Expand chat list',
      'a collapsed panel still advertises how to bring it back');
    assert.equal(rail.getAttribute('aria-controls'), 'chat-mode-sidebar');
    assert.ok(rail.className.includes('is-rail'), 'a collapsed panel leaves its edge rail behind');
    assert.equal(rail.textContent.trim(), '›', 'a collapsed panel points back out');
  } finally {
    await act(async () => { root.unmount(); });
    restore();
  }
});

test('the right panel mirrors the same control toward its own edge', async () => {
  const { dom, root, restore } = await mount(React.createElement(ChatPanelToggle, {
    side: 'right',
    label: 'Collapse Agent overview',
    controls: 'chat-agent-overview',
  }));
  try {
    const inline = dom.window.document.querySelector('[data-panel-toggle="right"]');
    assert.equal(inline.getAttribute('aria-controls'), 'chat-agent-overview');
    assert.equal(inline.textContent.trim(), '›', 'the expanded right panel collapses toward the right edge');

    await act(async () => {
      root.render(React.createElement(ChatPanelToggle, {
        side: 'right',
        collapsed: true,
        label: 'Expand Agent overview',
        controls: 'chat-agent-overview',
      }));
    });
    const rail = dom.window.document.querySelector('[data-panel-toggle="right"]');
    assert.equal(rail.getAttribute('aria-label'), 'Expand Agent overview');
    assert.equal(rail.textContent.trim(), '‹', 'the collapsed right panel points back toward the middle');
  } finally {
    await act(async () => { root.unmount(); });
    restore();
  }
});
test('dragging the separator never takes the panel below its floor', async () => {
  const previews = [];
  const commits = [];
  const { dom, root, restore } = await mount(React.createElement(ChatPanelSeparator, {
    available: 1600,
    label: 'Resize chat list',
    otherWidth: CHAT_PANEL_DEFAULT_WIDTH,
    side: 'left',
    value: CHAT_PANEL_DEFAULT_WIDTH,
    onPreview: (width) => previews.push(width),
    onCommit: (width) => commits.push(width),
    onCancel: () => {},
  }));
  try {
    const handle = dom.window.document.querySelector('[data-chat-panel-separator="left"]');
    await act(async () => {
      handle.dispatchEvent(pointerEvent(dom, 'pointerdown', { clientX: 400 }));
      // Far past the floor in one move: the clamp holds at the minimum.
      handle.dispatchEvent(pointerEvent(dom, 'pointermove', { clientX: -400 }));
    });
    assert.ok(previews.length > 0);
    assert.equal(previews.at(-1), CHAT_PANEL_MIN_WIDTH);
    await act(async () => {
      handle.dispatchEvent(pointerEvent(dom, 'pointerup', { clientX: -400 }));
    });
    assert.equal(commits.at(-1), CHAT_PANEL_MIN_WIDTH);
  } finally {
    await act(async () => { root.unmount(); });
    restore();
  }
});

test('the separator also resizes from the keyboard', async () => {
  const commits = [];
  const { dom, root, restore } = await mount(React.createElement(ChatPanelSeparator, {
    available: 1600,
    label: 'Resize chat list',
    otherWidth: CHAT_PANEL_DEFAULT_WIDTH,
    side: 'left',
    value: CHAT_PANEL_DEFAULT_WIDTH,
    onPreview() {},
    onCommit: (width) => commits.push(width),
    onCancel() {},
  }));
  try {
    const handle = dom.window.document.querySelector('[data-chat-panel-separator="left"]');
    const press = async (key) => {
      await act(async () => {
        handle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      });
    };
    await press('ArrowRight');
    await press('End');
    await press('Home');
    assert.deepEqual(commits, [CHAT_PANEL_DEFAULT_WIDTH + 16, CHAT_PANEL_MAX_WIDTH, CHAT_PANEL_MIN_WIDTH]);
  } finally {
    await act(async () => { root.unmount(); });
    restore();
  }
});
