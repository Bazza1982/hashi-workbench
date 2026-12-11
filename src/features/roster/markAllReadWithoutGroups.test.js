import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { JSDOM } from 'jsdom';
import { emptyRosterLayout } from '../../../shared/roster_layout_contract.js';
import { getRosterText } from './rosterText.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const sectionsUrl = new URL('./RosterSections.jsx', import.meta.url);
const { RosterSections } = await loadJsxModule({
  fromUrl: sectionsUrl,
  resolveDir: fileURLToPath(new URL('.', sectionsUrl)),
  contents: await fs.readFile(sectionsUrl, 'utf8'),
});

const h = React.createElement;
const SCOPE = 'scope-no-groups';
const AGENTS = [{ id: 'a', name: 'Alice' }, { id: 'c', name: 'Cara' }];
const unreadOne = { a: { count: 2, badge: '2', loading: false } };

async function render({ unreadByAgent, onMarkGroupRead, roster = null, rows = null }) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.example/#wb/chats', pretendToBeVisual: true,
  });
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  };
  const saved = Object.fromEntries(Object.keys(replacements)
    .map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  const layout = emptyRosterLayout(SCOPE);
  const children = rows || h('div', { 'data-flat-list': 'yes' }, 'agent rows');
  const props = {
    roster: roster || { status: 'ready', layout, saving: false, key: SCOPE, source: 'hashi' },
    agents: AGENTS, language: 'en', view: 'chat', unreadByAgent, onMarkGroupRead, children,
  };
  await act(async () => root.render(h(RosterSections, props)));
  const document = dom.window.document;
  return {
    document,
    buttons: [...document.querySelectorAll('.roster-mark-read-row button')],
    async rerender(next) { await act(async () => root.render(h(RosterSections, { ...props, ...next }))); },
    restore() {
      act(() => root.unmount());
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    },
  };
}

test('with no groups the list shows mark all read without an Ungrouped heading', async () => {
  const text = getRosterText('en');
  const calls = [];
  const view = await render({ unreadByAgent: unreadOne, onMarkGroupRead: async ids => { calls.push(ids); return { ok: true }; } });
  try {
    assert.equal(view.document.querySelector('.roster-section-heading'), null, 'no section heading');
    assert.equal(view.document.body.textContent.includes(text.ungrouped), false, 'no Ungrouped title');
    assert.equal(view.document.querySelector('[data-flat-list]').textContent, 'agent rows');
    assert.equal(view.buttons.length, 1);
    assert.equal(view.buttons[0].textContent.trim(), text.markGroupRead);
    await act(async () => { Simulate.click(view.buttons[0]); });
    assert.deepEqual(calls, [['a']], 'marks the one Agent with unread messages');
  } finally { view.restore(); }
});

test('with no groups and nothing unread the list stays untouched', async () => {
  const view = await render({ unreadByAgent: {}, onMarkGroupRead: async () => ({ ok: true }) });
  try {
    assert.equal(view.buttons.length, 0, 'no action when there is nothing to mark');
    assert.equal(view.document.querySelector('[data-flat-list]').textContent, 'agent rows');
  } finally { view.restore(); }
});

test('a first unread keeps the flat run mounted and the keyboard focus in place', async () => {
  const rows = h('div', { 'data-flat-list': 'yes' },
    h('button', { type: 'button', key: 'a', 'data-agent-id': 'a' }, 'Alice'),
    h('button', { type: 'button', key: 'c', 'data-agent-id': 'c' }, 'Cara'));
  const mounted = await render({ unreadByAgent: {}, onMarkGroupRead: async () => ({ ok: true }), rows });
  try {
    const first = mounted.document.querySelector('button[data-agent-id="a"]');
    first.focus();
    assert.equal(mounted.document.activeElement, first);
    await mounted.rerender({ unreadByAgent: { a: { count: 2 }, c: { count: 1 } } });
    const same = mounted.document.querySelector('button[data-agent-id="a"]');
    assert.equal(same, first, 'the conversation row must not be rebuilt');
    assert.equal(mounted.document.activeElement, first, 'focus stays on the row');
    assert.equal(mounted.document.querySelectorAll('.roster-mark-read-row button').length, 1);
  } finally {
    mounted.restore();
  }
});

test('clearing every unread keeps the announce region mounted for the receipt', async () => {
  const seen = [];
  const mounted = await render({
    unreadByAgent: { a: { count: 3 } },
    onMarkGroupRead: async ids => { seen.push(ids); return { ok: true }; },
  });
  try {
    await act(async () => { Simulate.click(mounted.buttons[0]); });
    await mounted.rerender({ unreadByAgent: {} });
    const status = mounted.document.querySelector('[role="status"]');
    assert.ok(status, 'the live region must stay mounted once unread reaches zero');
    assert.ok(status.textContent.length > 0, 'the receipt still has a region to speak through');
    assert.deepEqual(seen, [['a']]);
  } finally {
    mounted.restore();
  }
});

test('a layout that failed to load still offers the action from the agents', async () => {
  const seen = [];
  const mounted = await render({
    unreadByAgent: { a: { count: 2 }, c: { count: 1 } },
    onMarkGroupRead: async ids => { seen.push(ids); return { ok: true }; },
    roster: { status: 'error', layout: null, saving: false, key: SCOPE, source: 'hashi' },
  });
  try {
    assert.equal(mounted.buttons.length, 1, 'the flat list keeps its read action');
    assert.equal(mounted.document.body.textContent.includes('Ungrouped'), false);
    await act(async () => { Simulate.click(mounted.buttons[0]); });
    assert.deepEqual(seen, [['a', 'c']]);
  } finally {
    mounted.restore();
  }
});
