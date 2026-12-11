import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { getMinatoText } from './minatoText.js';

const consoleUrl = new URL('./MinatoConsole.jsx', import.meta.url);
const { default: MinatoConsole } = await loadJsxModule({
  fromUrl: consoleUrl,
  resolveDir: fileURLToPath(new URL('.', consoleUrl)),
  contents: await fs.readFile(consoleUrl, 'utf8'),
});

const h = React.createElement;

// Nothing is running behind this console, so every read fails closed: the
// panels still render, they simply have no rows to show.
async function mount({ announcements = [], language = 'en' } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.example/#wb/console',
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
  };
  const saved = new Map();
  for (const [key, value] of Object.entries(replacements)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  saved.set('fetch', Object.getOwnPropertyDescriptor(globalThis, 'fetch'));
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async () => ({ ok: false, status: 503, json: async () => ({ ok: false }) }),
  });

  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => {
    root.render(h(MinatoConsole, {
      announcements,
      approvals: [],
      canvases: [],
      agents: [],
      issues: [],
      connectionId: 'inst-a',
      connectionScope: 'workspace',
      decisionScopes: [],
      language,
      text: getMinatoText(language),
    }));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  const close = async () => {
    await act(() => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
  return { document: dom.window.document, close };
}

test('announcements get their own panel, never inside the issues panel', async () => {
  const messages = ['Bridge notice one', 'Bridge notice two'];
  const { document, close } = await mount({ announcements: messages });
  try {
    const announcementsPanel = document.querySelector('[data-minato-panel="announcements"]');
    const issuesPanel = document.querySelector('[data-minato-panel="issues"]');
    assert.ok(announcementsPanel, 'the announcements panel renders when there are announcements');
    assert.ok(issuesPanel, 'the issues panel still renders');

    assert.equal(announcementsPanel.querySelector('h2').textContent, 'Announcements');
    assert.equal(
      announcementsPanel.querySelector('.minato-panel-count').textContent,
      String(messages.length),
      'the announcements heading counts the notices it lists',
    );
    assert.equal(issuesPanel.querySelector('.minato-panel-count').textContent, '0');
    assert.deepEqual(
      [...announcementsPanel.querySelectorAll('li')].map((node) => node.textContent),
      messages,
    );
    // Siblings under the console grid, and the issue panel holds none of it.
    assert.equal(announcementsPanel.parentElement, issuesPanel.parentElement);
    assert.equal(issuesPanel.querySelector('[data-minato-panel="announcements"]'), null);
    assert.equal(issuesPanel.querySelector('.minato-announcement-list'), null);
    assert.equal(issuesPanel.querySelectorAll('li').length, 0);
    assert.equal(issuesPanel.querySelector('.minato-panel-empty').textContent, 'No open issues.');
    assert.ok(!issuesPanel.textContent.includes('Bridge notice'), 'no announcement text leaks into issues');
    assert.equal(issuesPanel.querySelector('.minato-panel-count').textContent, '0');
  } finally {
    await close();
  }
});

test('a console with no announcements keeps a single issues panel', async () => {
  const { document, close } = await mount({ announcements: [] });
  try {
    assert.equal(document.querySelector('[data-minato-panel="announcements"]'), null);
    const issuesPanel = document.querySelector('[data-minato-panel="issues"]');
    assert.ok(issuesPanel);
    assert.equal(issuesPanel.querySelectorAll('li').length, 0);
    assert.equal(issuesPanel.querySelector('.minato-panel-empty').textContent, 'No open issues.');
  } finally {
    await close();
  }
});

test('the announcements heading is translated with the console', async () => {
  const { document, close } = await mount({ announcements: ['桥接公告'], language: 'zh-CN' });
  try {
    const panel = document.querySelector('[data-minato-panel="announcements"]');
    assert.equal(panel.querySelector('h2').textContent, '公告');
    assert.equal(panel.querySelector('li').textContent, '桥接公告');
  } finally {
    await close();
  }
});
