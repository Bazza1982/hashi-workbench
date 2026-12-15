import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { emptyRosterLayout, makeRosterMemberId } from '../../../shared/roster_layout_contract.js';
import { projectAgentMembers, projectRosterSections } from './rosterPolicy.js';
import { placeAbsentRosterMembers } from './rosterIntegrationPolicy.js';
import { getRosterText } from './rosterText.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const sectionsUrl = new URL('./RosterSections.jsx', import.meta.url);
const { RosterSections, RosterControls } = await loadJsxModule({
  fromUrl: sectionsUrl,
  resolveDir: fileURLToPath(new URL('.', sectionsUrl)),
  contents: await fs.readFile(sectionsUrl, 'utf8'),
});

const editorUrl = new URL('./RosterEditor.jsx', import.meta.url);
const { default: RosterEditor } = await loadJsxModule({
  fromUrl: editorUrl,
  resolveDir: fileURLToPath(new URL('.', editorUrl)),
  contents: await fs.readFile(editorUrl, 'utf8'),
});

const h = React.createElement;
const SCOPE = 'scope-unavailable';
const LIVE = { id: 'agent7', name: 'Meimei', displayName: '梅梅', agent_lifecycle_id: 'life-live' };
const seat = subject => makeRosterMemberId('hashi', SCOPE, subject);

function layoutWith(memberIds) {
  const layout = emptyRosterLayout(SCOPE);
  layout.groups.push({ id: 'eng', name: '工程', member_ids: memberIds });
  return layout;
}

function seats() {
  const members = projectAgentMembers([LIVE], SCOPE);
  const layout = layoutWith([
    members[0].id,
    // An old record of an Agent that still exists: the reference carries its id.
    seat('@unverified/agent7'),
    // A creation that no longer exists: the reference carries no name at all.
    seat('@lifecycle/00000000000000000000000000000000'),
    // A name-shaped reference saved by an older Workbench.
    seat('Old Name'),
  ]);
  return { members, layout };
}

test('every saved seat keeps a name when its reference still carries one', () => {
  const { members, layout } = seats();
  const [group] = projectRosterSections(layout, members).sections;
  assert.equal(group.all.length, 4, 'each saved seat is a row of its own');
  assert.equal(group.memberCount, 1);
  assert.equal(group.missingCount, 3);
  const [, oldRecord, goneCreation, legacyName] = group.all;
  assert.equal(oldRecord.label, '梅梅', 'an Agent id in the reference names the Agent');
  assert.equal(oldRecord.unavailable, 'identity');
  assert.equal(goneCreation.label, '', 'a creation id is not a name');
  assert.equal(legacyName.label, 'Old Name');
  assert.notEqual(goneCreation.unavailable, 'removed', 'an absent Agent is not reported as removed');
  assert.notEqual(legacyName.unavailable, 'removed', 'an absent Agent is not reported as removed');
});

test('an absent seat reports the evidence the list has, never a removal', () => {
  const { members, layout } = seats();
  const statuses = presence => projectRosterSections(layout, members, () => true, presence).sections[0]
    .all.map(member => member.unavailable ?? '');
  assert.deepEqual(statuses('unknown'), ['', 'identity', 'unknown', 'unknown']);
  assert.deepEqual(statuses('offline'), ['', 'identity', 'offline', 'offline']);
  assert.deepEqual(statuses('loading'), ['', 'identity', 'loading', 'loading']);
});

async function renderSections({ language = 'zh-CN', unreadByAgent = {}, agents = [LIVE], childrenIds = [LIVE.id],
  presence, status = 'ready', view = 'chat', query = '', layout = null } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example/#wb/chats', pretendToBeVisual: true });
  const replacements = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    location: dom.window.location, localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  };
  const saved = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const root = createRoot(dom.window.document.getElementById('root'));
  const byId = new Map([LIVE].map(agent => [agent.id, agent]));
  const children = childrenIds.map(id => h('button', { key: id, type: 'button', 'data-agent-id': id }, byId.get(id)?.displayName || id));
  const render = async next => act(async () => root.render(h(RosterSections, {
    roster: { key: 'roster-unavailable', status, layout: next?.layout || layout || seats().layout },
    agents: next?.agents || agents, language, view, query: next?.query ?? query, unreadByAgent, presence,
  }, next?.children || children)));
  await render();
  const text = (...nodes) => nodes.map(node => node.textContent).join(' ');
  const rowIds = () => [...dom.window.document.querySelectorAll('[data-roster-item-id^="member:"]')]
    .map(node => node.getAttribute('data-roster-item-id').slice('member:'.length));
  return { dom, root, document: dom.window.document, text, rowIds, rerender: render, restore() {
    act(() => root.unmount());
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  } };
}

test('a group shows the saved members it cannot resolve instead of a reference count', async () => {
  const view = await renderSections();
  try {
    const header = view.document.querySelector('.roster-section-heading');
    assert.equal(header.querySelector('.roster-section-count').textContent, '4',
      'the group count is the number of members it shows');
    const rows = [...view.document.querySelectorAll('.roster-member-unavailable')];
    assert.equal(rows.length, 3);
    assert.match(view.text(rows[0]), /梅梅/u);
    assert.match(view.text(rows[0]), /保存于身份确认之前/u);
    assert.match(view.text(rows[1]), /未命名成员/u);
    assert.match(view.text(rows[1]), /暂时无法确认/u);
    assert.match(view.text(rows[2]), /Old Name/u);
    for (const row of rows) assert.doesNotMatch(view.text(row), /已不在 HASHI 中|移除|引用/u,
      'a seat that is merely absent does not claim to be removed');
    assert.equal(rows[0].getAttribute('title'), getRosterText('zh-CN').unavailableHintIdentity);
    assert.equal(rows[1].getAttribute('title'), getRosterText('zh-CN').unavailableHintUnknown);
    assert.doesNotMatch(view.text(view.document.querySelector('.roster-sections')), /引用|參照|reference/u);
    assert.equal(view.document.querySelector('.roster-member-list').children.length, 4,
      'the live member and the three saved seats are the rows on screen');
  } finally { view.restore(); }
});

test('the status of an absent seat follows the evidence the list actually has', async () => {
  const offline = await renderSections({ presence: 'offline' });
  try {
    const rows = [...offline.document.querySelectorAll('.roster-member-unavailable')];
    assert.match(offline.text(rows[1]), /HASHI 未连接/u);
    assert.equal(rows[1].getAttribute('title'), getRosterText('zh-CN').unavailableHintOffline);
    assert.equal(rows[1].getAttribute('data-roster-unavailable'), 'offline');
  } finally { offline.restore(); }
  const loading = await renderSections({ status: 'loading' });
  try {
    const rows = [...loading.document.querySelectorAll('.roster-member-unavailable')];
    assert.match(loading.text(rows[1]), /正在读取成员/u);
    assert.equal(rows[1].getAttribute('data-roster-unavailable'), 'loading');
  } finally { loading.restore(); }
});

test('a member that is briefly missing keeps its place in the group', async () => {
  const alpha = { id: 'alpha', displayName: 'Alpha', agent_lifecycle_id: 'life-alpha' };
  const beta = { id: 'beta', displayName: 'Beta', agent_lifecycle_id: 'life-beta' };
  const gamma = { id: 'gamma', displayName: 'Gamma', agent_lifecycle_id: 'life-gamma' };
  const saved = projectAgentMembers([alpha, beta, gamma], SCOPE);
  const layout = layoutWith(saved.map(member => member.id));
  const view = await renderSections({ agents: [beta, gamma], childrenIds: ['beta', 'gamma'], layout });
  try {
    assert.deepEqual(view.rowIds(), saved.map(member => member.id), 'the absent member keeps its saved slot');
    const absentRow = view.document.querySelector('.roster-member-unavailable');
    assert.equal(absentRow.getAttribute('data-roster-item-id'), `member:${saved[0].id}`);
    assert.equal(absentRow.getAttribute('data-roster-unavailable'), 'unknown');
    await view.rerender({ agents: [alpha, beta, gamma], children: [alpha, beta, gamma].map(agent =>
      h('button', { key: agent.id, type: 'button', 'data-agent-id': agent.id }, agent.displayName)) });
    assert.deepEqual(view.rowIds(), saved.map(member => member.id), 'and the same slot when it comes back');
    assert.equal(view.document.querySelectorAll('.roster-member-unavailable').length, 0);
  } finally { view.restore(); }
});

test('a filter hides an absent member too, and the count matches the rows on screen', async () => {
  const live = projectAgentMembers([LIVE], SCOPE)[0];
  const layout = layoutWith([live.id, seat('Old Name'), seat('@lifecycle/00000000000000000000000000000000')]);
  const filtered = await renderSections({ layout, view: 'registry', query: 'Old', childrenIds: [] });
  try {
    assert.deepEqual(filtered.rowIds(), [seat('Old Name')], 'only the matching seat is a row');
    const header = filtered.document.querySelector('.roster-section-heading');
    assert.equal(header.querySelector('.roster-section-count').textContent, '1',
      'the count matches the rows the filter leaves');
    assert.match(filtered.text(filtered.document.querySelector('.roster-section')), /2 位成员被筛选隐藏/u,
      'the rows the filter hid — the live member and the other seat — are reported, not dropped');
  } finally { filtered.restore(); }
  const unfiltered = await renderSections({ layout, view: 'registry', childrenIds: [LIVE.id] });
  try {
    assert.equal(unfiltered.rowIds().length, 3);
    assert.equal(unfiltered.document.querySelector('.roster-section-heading .roster-section-count').textContent, '3');
    assert.equal(unfiltered.document.querySelectorAll('.roster-section > small').length, 0);
  } finally { unfiltered.restore(); }
});

test('a saved member without an Agent cannot make a known unread total unknown', async () => {
  const unreadByAgent = { agent7: { count: 3, badge: '3', loading: false } };
  const view = await renderSections({ unreadByAgent });
  try {
    const header = view.document.querySelector('.roster-section-heading');
    assert.match(view.text(header), /3 条未读/u);
    assert.equal(Boolean(header.querySelector('[aria-label="' + getRosterText('zh-CN').unknownUnread + '"]')), false,
      'an empty seat has no conversations, so the total is still known');
  } finally { view.restore(); }
});

const domGlobals = dom => ({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  location: dom.window.location, localStorage: dom.window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
  cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
});

async function renderEditor({ language = 'zh-CN', members, layout, presence, status = 'ready' } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example/#wb/chats', pretendToBeVisual: true });
  const replacements = domGlobals(dom);
  const saved = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const roster = {
    key: 'roster-editor', status, source: 'hashi', saving: false,
    layout: layout || seats().layout, save: async () => ({ ok: true }), refresh: async () => roster.layout,
  };
  const seed = members || projectAgentMembers([LIVE], SCOPE);
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => root.render(h(RosterEditor, { roster, members: seed, language, presence, onClose: () => {} })));
  const rows = () => [...dom.window.document.querySelectorAll('.roster-editor-member')];
  return { document: dom.window.document, rows,
    text: (...nodes) => nodes.map(node => node.textContent).join(' '),
    restore() {
      act(() => root.unmount());
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    } };
}

test('the group editor reports an absent seat the same way the list does', async () => {
  const { members, layout } = seats();
  const view = await renderEditor({ members, layout });
  try {
    const texts = view.rows().map(row => view.text(row));
    assert.equal(texts.length, 4, 'every saved seat is a row of its own');
    for (const text of texts) assert.doesNotMatch(text, /已不在 HASHI 中|No longer in HASHI|HASHI に存在しません/u,
      'a seat outside the current list is not reported as removed');
    assert.match(texts[0], /梅梅/u, 'the live member keeps its name');
    assert.match(texts[1], /保存于身份确认之前/u, 'the old record reports what is known about it');
    assert.match(texts[2], /未命名成员/u);
    assert.match(texts[2], /暂时无法确认/u);
    // The missing name and the member state are separate facts on that row.
    const [unnamed] = view.rows().slice(2);
    assert.equal(unnamed.querySelector('.roster-editor-member-status').textContent, '暂时无法确认');
    assert.equal(unnamed.getAttribute('data-roster-unavailable'), 'unknown');
    assert.equal(unnamed.getAttribute('title'), getRosterText('zh-CN').unavailableHintUnknown);
  } finally { view.restore(); }
});

test('the group editor follows the same evidence as the list', async () => {
  const { members, layout } = seats();
  const offline = await renderEditor({ members, layout, presence: 'offline' });
  try {
    const [row] = offline.rows().slice(2);
    assert.match(offline.text(row), /HASHI 未连接/u);
    assert.equal(row.getAttribute('data-roster-unavailable'), 'offline');
  } finally { offline.restore(); }
  const loading = await renderEditor({ members, layout, status: 'loading' });
  try {
    const [row] = loading.rows().slice(2);
    assert.match(loading.text(row), /正在读取成员/u);
    assert.equal(row.getAttribute('data-roster-unavailable'), 'loading');
  } finally { loading.restore(); }
});

test('an absent member keeps its place in the recent-first chat order', async () => {
  const alpha = { id: 'alpha', displayName: 'Alpha', agent_lifecycle_id: 'life-alpha' };
  const beta = { id: 'beta', displayName: 'Beta', agent_lifecycle_id: 'life-beta' };
  const gamma = { id: 'gamma', displayName: 'Gamma', agent_lifecycle_id: 'life-gamma' };
  const saved = projectAgentMembers([alpha, beta, gamma], SCOPE);
  const layout = layoutWith(saved.map(member => member.id));
  const byAgent = { alpha, beta, gamma };
  const rows = ids => ids.map(id => h('button', { key: id, type: 'button', 'data-agent-id': id }, byAgent[id].displayName));
  const absentId = saved.find(member => member.subjectId === 'alpha').id;
  // Two recent-first orders: the saved order would put Alpha in a different slot
  // in both, so keeping the seat where it was is visibly not the saved order.
  for (const recent of [['gamma', 'alpha', 'beta'], ['alpha', 'gamma', 'beta']]) {
    const view = await renderSections({ agents: recent.map(id => byAgent[id]), layout, childrenIds: recent });
    try {
      const before = view.rowIds();
      assert.equal(before.length, 3);
      assert.deepEqual(before, recent.map(id => saved.find(member => member.subjectId === id).id),
        'the chat list starts in its recent-first order');
      await view.rerender({ agents: recent.filter(id => id !== 'alpha').map(id => byAgent[id]),
        children: rows(recent.filter(id => id !== 'alpha')) });
      assert.deepEqual(view.rowIds(), before, 'the absent member holds its place among its recent neighbours');
      await view.rerender({ agents: recent.map(id => byAgent[id]), children: rows(recent) });
      assert.deepEqual(view.rowIds(), before, 'and it is back in the same place when it returns');
      assert.equal(view.document.querySelectorAll('.roster-member-unavailable').length, 0);
    } finally { view.restore(); }
  }
});

test('a paged group counts the rows it shows, not the ones the filter kept', async () => {
  const crowd = Array.from({ length: 13 }, (_, index) => ({ id: `agent${index}`, displayName: `Member ${index}`,
    agent_lifecycle_id: `life-${index}` }));
  const members = projectAgentMembers(crowd, SCOPE);
  const layout = layoutWith(members.map(member => member.id));
  const view = await renderSections({ agents: crowd, layout, view: 'registry', childrenIds: crowd.map(agent => agent.id) });
  try {
    const header = () => view.document.querySelector('.roster-section-heading .roster-section-count').textContent;
    assert.equal(view.rowIds().length, 12, 'the registry pages at twelve rows');
    assert.equal(header(), '12', 'the heading matches the rows on screen');
    const showAll = [...view.document.querySelectorAll('.roster-section > button')].at(-1);
    assert.match(showAll.textContent, /13/u, 'the rest stays one action away');
    await act(async () => { showAll.click(); });
    assert.equal(view.rowIds().length, 13);
    assert.equal(header(), '13', 'and the heading follows the rows it gained');
  } finally { view.restore(); }
});

test('a group that drops out as a whole keeps the order it last showed', async () => {
  const alpha = { id: 'alpha', displayName: 'Alpha', agent_lifecycle_id: 'life-alpha' };
  const beta = { id: 'beta', displayName: 'Beta', agent_lifecycle_id: 'life-beta' };
  const gamma = { id: 'gamma', displayName: 'Gamma', agent_lifecycle_id: 'life-gamma' };
  const saved = projectAgentMembers([alpha, beta, gamma], SCOPE);
  const layout = layoutWith(saved.map(member => member.id));
  const byAgent = { alpha, beta, gamma };
  const rows = ids => ids.map(id => h('button', { key: id, type: 'button', 'data-agent-id': id }, byAgent[id].displayName));
  // A recent-first order the saved order would not produce: A/C/B against A/B/C.
  const recent = ['alpha', 'gamma', 'beta'];
  const view = await renderSections({ agents: recent.map(id => byAgent[id]), layout, childrenIds: recent });
  try {
    const before = view.rowIds();
    assert.deepEqual(before, recent.map(id => saved.find(member => member.subjectId === id).id));
    await view.rerender({ agents: [], children: [] });
    assert.deepEqual(view.rowIds(), before, 'a group that drops out at once keeps its order, not its reverse');
    assert.equal(view.document.querySelectorAll('.roster-member-unavailable').length, 3);
    await view.rerender({ agents: recent.map(id => byAgent[id]), children: rows(recent) });
    assert.deepEqual(view.rowIds(), before, 'and the members come back where they were');
  } finally { view.restore(); }
  // Never shown before: the saved order is the only evidence there is.
  const first = await renderSections({ agents: [], childrenIds: [], layout, view: 'registry' });
  try {
    assert.deepEqual(first.rowIds(), saved.map(member => member.id), 'a group first opened while absent keeps its saved order');
  } finally { first.restore(); }
});

test('seats sharing the only live neighbour keep their remembered order', () => {
  const seat = id => ({ id, missing: true });
  const ids = list => list.map(row => row.id).join(',');
  assert.equal(ids(placeAbsentRosterMembers([{ id: 'D' }], [seat('A'), seat('B'), seat('C')], ['A', 'B', 'C', 'D'])),
    'A,B,C,D', 'three seats before one live neighbour are not inserted in front of each other');
  assert.equal(ids(placeAbsentRosterMembers([], [seat('A'), seat('B'), seat('C')], ['C', 'A', 'B'])),
    'C,A,B', 'with no live row left the remembered order survives');
});

test('a host-opened roster editor survives the first render and closes when the authority changes', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example/#wb/chats', pretendToBeVisual: true });
  const replacements = domGlobals(dom);
  const saved = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const root = createRoot(dom.window.document.getElementById('root'));
  const changes = [];
  const layout = seats().layout;
  const render = async roster => act(async () => root.render(h(RosterControls, {
    roster, agents: [LIVE], language: 'en', open: true, onOpenChange: (next) => changes.push(next), hideTrigger: true,
  })));
  try {
    await render({ key: 'conn-a', source: 'hashi', status: 'ready', layout });
    assert.deepEqual(changes, [], 'mounting does not close the editor the host opened');
    assert.ok(dom.window.document.querySelector('.roster-editor'), 'the roster editor is on screen');
    await render({ key: 'conn-b', source: 'hashi', status: 'ready', layout });
    assert.deepEqual(changes, [false], 'a connection change still closes the old draft');
  } finally {
    act(() => root.unmount());
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
});
