import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { JSDOM } from 'jsdom';
import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';
import { emptyRosterLayout } from '../../../shared/roster_layout_contract.js';
import { addRosterGroup, materializeRosterDraft, moveRosterMembers, projectAgentMembers,
  rosterMarkableUnreadMembers, projectRosterSections } from './rosterPolicy.js';
import { getRosterText } from './rosterText.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const chatUrl = new URL('../chat-mode/ChatMode.jsx', import.meta.url);
const { default: ChatMode } = await loadJsxModule({
  fromUrl: chatUrl,
  resolveDir: fileURLToPath(new URL('.', chatUrl)),
  contents: await fs.readFile(chatUrl, 'utf8'),
});

const h = React.createElement;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const AGENTS = [
  { id: 'a', name: 'Alpha', displayName: 'Alpha', isActive: true, online: true, agent_lifecycle_id: 'life-a' },
  { id: 'b', name: 'Beta', displayName: 'Beta', isActive: true, online: true, agent_lifecycle_id: 'life-b' },
  { id: 'c', name: 'Gamma', displayName: 'Gamma', isActive: true, online: true, agent_lifecycle_id: 'life-c' },
];

function rosterLayout() {
  const members = projectAgentMembers(AGENTS, 'scope-a');
  let layout = materializeRosterDraft(emptyRosterLayout('scope-a'), members);
  layout = addRosterGroup(layout, 'eng', 'Engineering');
  layout = addRosterGroup(layout, 'ops', 'Ops');
  layout = moveRosterMembers(layout, [members[0].id, members[1].id], 'eng');
  layout = moveRosterMembers(layout, [members[2].id], 'ops');
  return layout;
}

const unread = (counts) => Object.fromEntries(Object.entries(counts)
  .map(([agentId, count]) => [agentId, { count, badge: count ? String(count) : '', loading: false }]));

async function renderChat({ mobile = false, unreadByAgent = unread({ a: 2, c: 5 }), onMarkGroupRead } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example/#wb/chats', pretendToBeVisual: true });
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
  dom.window.HTMLElement.prototype.getClientRects = function () { return [{ width: 600, height: 200 }]; };
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 600, bottom: 100, height: 100, width: 600 });

  const root = createRoot(dom.window.document.getElementById('root'));
  const ui = { ...WORKBENCH_UI_TEXT.en, chatMessageLocale: 'en', chatTranscriptLabel: 'Transcript' };
  const base = {
    roster: { key: 'roster-a', status: 'ready', layout: rosterLayout() },
    agents: AGENTS, sessions: {}, stateMap: {}, activeAgentId: 'a', connectionId: 'connection-a',
    backendLabel: 'HASHI test', language: 'en', ui, mobile, visible: true,
    mobilePage: mobile ? 'list' : 'chat', showInactiveAgents: true, unreadByAgent,
    onActiveAgentChange() {}, onMobilePageChange() {}, onMobileBack() {},
    onShowInactiveAgentsChange() {}, renderAgentPanel: () => null, onMarkGroupRead,
  };
  const render = async (props = {}) => {
    await act(async () => root.render(h(ChatMode, { ...base, ...props })));
    await act(async () => { await delay(20); });
  };
  await render();
  return {
    body: dom.window.document.body,
    render,
    section: (name) => [...dom.window.document.body.querySelectorAll('.roster-section-heading strong')]
      .find(node => node.textContent === name)?.closest('.roster-section'),
    unmount: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    },
  };
}

const markButtons = body => [...body.querySelectorAll('.roster-section-mark-read')];

test('a group with no unread renders no mark-all-read control at all', async () => {
  const view = await renderChat({ unreadByAgent: unread({ a: 0, b: 0, c: 0 }), onMarkGroupRead: async () => ({ ok: true }) });
  try {
    assert.deepEqual(markButtons(view.body), [], 'no button, no disabled placeholder');
    assert.ok(view.body.querySelectorAll('.roster-section-heading').length >= 2, 'the group rows still render');
    assert.equal(view.body.querySelector('.roster-section > small.roster-section-mark-error'), null);
  } finally {
    await view.unmount();
  }
});

test('the control belongs to the group header row and is only offered where unread exists', async () => {
  const view = await renderChat({ unreadByAgent: unread({ a: 2 }), onMarkGroupRead: async () => ({ ok: true }) });
  try {
    const engineering = view.section('Engineering');
    const ops = view.section('Ops');
    const button = engineering.querySelector('.roster-section-mark-read');
    assert.ok(button, 'Engineering has 2 unread, so the action is visible in its header');
    assert.equal(button.closest('.roster-section-header'), engineering.querySelector('.roster-section-heading').closest('.roster-section-header'),
      'the action shares the header row with the heading');
    assert.equal(button.textContent, 'Mark all read');
    assert.equal(button.getAttribute('aria-label'), 'Mark all messages in Engineering as read');
    assert.equal(button.getAttribute('data-ui-variant'), 'quiet', 'approved quiet control variant, no bespoke colours');
    assert.equal(button.closest('button.roster-section-heading'), null, 'never nested inside the collapse toggle');
    assert.equal(ops.querySelector('.roster-section-mark-read'), null, 'a group without unread keeps no control');
    assert.equal(engineering.querySelector('.roster-section-heading').textContent.includes('2 unread'), true);
  } finally {
    await view.unmount();
  }
});

test('one click marks only the unread members of that group and reports honestly', async () => {
  const calls = [];
  let resolveMark;
  const pending = new Promise((resolve) => { resolveMark = resolve; });
  const view = await renderChat({
    unreadByAgent: unread({ a: 2, c: 5 }),
    onMarkGroupRead: (ids) => { calls.push(ids); return pending; },
  });
  try {
    const button = view.section('Engineering').querySelector('.roster-section-mark-read');
    await act(async () => { Simulate.click(button); });
    assert.deepEqual(calls, [['a']], 'only Engineering\'s unread member is marked, Ops is untouched');
    const busy = view.section('Engineering').querySelector('.roster-section-mark-read');
    assert.equal(busy.disabled, true, 'a second click cannot submit twice');
    await act(async () => { Simulate.click(busy); });
    assert.equal(calls.length, 1, 'the repeated click is ignored');
    await act(async () => { resolveMark({ ok: true }); await delay(20); });
    const live = view.body.querySelector('.roster-visually-hidden[role="status"]');
    assert.equal(live.textContent, 'Marked Engineering as read', 'assistive technology hears the outcome');
    assert.equal(view.section('Engineering').querySelector('.roster-section-mark-error'), null);
  } finally {
    await view.unmount();
  }
});

test('clearing the counts removes the control and keeps the row intact', async () => {
  const view = await renderChat({ unreadByAgent: unread({ a: 2 }), onMarkGroupRead: async () => ({ ok: true }) });
  try {
    const before = [...view.body.querySelectorAll('.roster-section-heading strong')].map(node => node.textContent);
    await view.render({ unreadByAgent: unread({ a: 0 }) });
    assert.deepEqual(markButtons(view.body), [], 'zero unread leaves no control behind');
    assert.deepEqual([...view.body.querySelectorAll('.roster-section-heading strong')].map(node => node.textContent), before,
      'the other row elements keep their place');
  } finally {
    await view.unmount();
  }
});

test('a failed commit keeps the unread counts and says so', async () => {
  const view = await renderChat({ unreadByAgent: unread({ a: 2 }), onMarkGroupRead: async () => ({ ok: false, failed: ['scope'] }) });
  try {
    await act(async () => { Simulate.click(view.section('Engineering').querySelector('.roster-section-mark-read')); });
    await act(async () => { await delay(20); });
    const error = view.section('Engineering').querySelector('small.roster-section-mark-error');
    assert.ok(error, 'the failure is surfaced next to the group');
    assert.equal(error.getAttribute('role'), 'alert');
    assert.equal(error.textContent, 'Could not mark this group as read. Unread counts are unchanged.');
    assert.equal(view.section('Engineering').querySelector('.roster-section-heading').textContent.includes('2 unread'), true,
      'nothing pretends to be read');
    assert.equal(view.body.querySelector('.roster-visually-hidden[role="status"]').textContent,
      'Could not mark this group as read. Unread counts are unchanged.');
  } finally {
    await view.unmount();
  }
});

test('a commit that only persisted in part does not claim the counts are untouched', async () => {
  const view = await renderChat({
    unreadByAgent: unread({ a: 2 }),
    onMarkGroupRead: async () => ({ ok: false, code: 'unread_partial_commit', committed: ['scope-a'], failed: ['scope-b'] }),
  });
  try {
    await act(async () => { Simulate.click(view.section('Engineering').querySelector('.roster-section-mark-read')); });
    await act(async () => { await delay(20); });
    const error = view.section('Engineering').querySelector('small.roster-section-mark-error');
    assert.equal(error?.textContent,
      'Only part of this group could be marked as read; the counts now show what was saved.');
    assert.equal(view.body.querySelector('.roster-visually-hidden[role="status"]').textContent,
      'Only part of this group could be marked as read; the counts now show what was saved.');
  } finally {
    await view.unmount();
  }
});

test('a commit whose receipt never came back does not promise the counts are untouched', async () => {
  const view = await renderChat({
    unreadByAgent: unread({ a: 2 }),
    onMarkGroupRead: async () => ({
      ok: false, undetermined: true, code: 'unread_commit_unverified', committed: [], failed: ['scope-a'],
    }),
  });
  try {
    await act(async () => { Simulate.click(view.section('Engineering').querySelector('.roster-section-mark-read')); });
    await act(async () => { await delay(20); });
    const error = view.section('Engineering').querySelector('small.roster-section-mark-error');
    assert.equal(error?.textContent,
      'The service could not confirm whether this group was marked as read. Reload in a moment to see what was actually saved.');
    assert.equal(view.body.querySelector('.roster-visually-hidden[role="status"]').textContent,
      'The service could not confirm whether this group was marked as read. Reload in a moment to see what was actually saved.');
  } finally {
    await view.unmount();
  }
});

test('a group that cannot fit in one commit says nothing was changed', async () => {
  const view = await renderChat({
    unreadByAgent: unread({ a: 2 }),
    onMarkGroupRead: async () => ({ ok: false, code: 'unread_group_scope_limit', marked: 0 }),
  });
  try {
    await act(async () => { Simulate.click(view.section('Engineering').querySelector('.roster-section-mark-read')); });
    await act(async () => { await delay(20); });
    const error = view.section('Engineering').querySelector('small.roster-section-mark-error');
    assert.equal(error?.textContent,
      'This group has more conversations than one action can clear, so nothing was changed. Open a conversation, then try again.');
  } finally {
    await view.unmount();
  }
});

test('the mobile list header carries the same control', async () => {
  const view = await renderChat({ mobile: true, unreadByAgent: unread({ c: 5 }), onMarkGroupRead: async () => ({ ok: true }) });
  try {
    const opsButton = view.section('Ops')?.querySelector('.roster-section-mark-read');
    assert.ok(opsButton, 'Ops has unread, so mobile shows the action');
    assert.equal(view.section('Engineering')?.querySelector('.roster-section-mark-read') || null, null,
      'Engineering has no unread on mobile either');
    assert.equal(opsButton.getAttribute('aria-label'), 'Mark all messages in Ops as read');
  } finally {
    await view.unmount();
  }
});

test('markable members ignore missing, loading and zero-count entries', () => {
  const members = projectAgentMembers(AGENTS, 'scope-a');
  const section = projectRosterSections(rosterLayout(), members).sections[0];
  assert.deepEqual(rosterMarkableUnreadMembers(section, unread({ a: 2, b: 0 })), ['a']);
  assert.deepEqual(rosterMarkableUnreadMembers(section, { a: { count: 2, loading: true } }), []);
  assert.deepEqual(rosterMarkableUnreadMembers(section, {}), []);
});

test('every shipped language translates the new group actions', () => {
  const placeholders = {
    markGroupRead: [], markGroupReadAria: ['{group}'], markGroupReadDone: ['{group}'], markGroupReadFailed: [],
    markGroupReadPartial: [], markGroupReadTooLarge: [], markGroupReadUndetermined: [],
  };
  for (const language of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const text = getRosterText(language);
    for (const [key, expected] of Object.entries(placeholders)) {
      assert.equal(typeof text[key], 'string', `${language}.${key} is missing`);
      assert.ok(text[key].trim().length > 0, `${language}.${key} is empty`);
      const found = [...text[key].matchAll(/\{[a-z]+\}/g)].map(match => match[0]);
      assert.deepEqual(found, expected, `${language}.${key} placeholders`);
    }
  }
});
