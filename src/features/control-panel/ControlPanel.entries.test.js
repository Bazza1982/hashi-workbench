import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { getControlPanelText } from './controlPanelText.js';

// React decides once, at module load, whether it can rely on the native input
// event. Install a DOM before importing it so the panel behaves the way it
// does in a browser.
const bootstrap = new JSDOM('<div></div>', { url: 'http://localhost/' });
for (const [key, value] of Object.entries({
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
const ReactModule = await import('react');
const React = ReactModule.default;
const { act } = ReactModule;
const { createRoot } = await import('react-dom/client');

const { default: ControlPanel } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './ControlPanel.jsx';",
});

const AGENTS = [
  { id: 'lily', name: 'lily', displayName: 'lily', role: 'planner', engine: 'her-v3', status: 'active' },
  { id: 'mimi', name: 'mimi', displayName: 'mimi', role: 'builder', engine: 'her-v3', status: 'active' },
];

const READY_ROSTER = {
  key: 'instance:hashi4', status: 'ready', saving: false,
  layout: { schema_version: 1, scope_id: 'instance:hashi4', revision: 1,
    groups: [{ id: 'core', name: 'Core', member_ids: [] }], ungrouped_member_ids: [] },
  save: async (layout) => ({ ok: true, layout }),
  refresh: async () => null,
};

function baseProps(extra = {}) {
  return {
    agents: AGENTS,
    stateMap: {},
    unreadByAgent: {},
    connectionId: 'hashi4',
    connectionScope: 'instance',
    language: 'en',
    refreshing: false,
    onRefresh: () => {},
    onOpenChat: () => {},
    renderUserProfile: () => React.createElement('p', null, 'PROFILE-BODY'),
    renderSystemSettings: () => React.createElement('p', null, 'SYSTEM-BODY'),
    renderAnnouncements: () => React.createElement('p', null, 'ANNOUNCEMENTS-BODY'),
    renderCommandPanel: () => React.createElement('p', null, 'COMMANDS-BODY'),
    commandPanelLabel: 'Commands',
    ...extra,
  };
}

async function render(props) {
  const dom = new JSDOM('<!doctype html><div class="app"><div id="root"></div></div>', {
    url: 'https://workbench.test/',
    pretendToBeVisual: true,
  });
  const previous = {};
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  const click = async (element) => { await act(async () => { element.click(); }); };
  await act(async () => { root.render(React.createElement(ControlPanel, props)); });
  return {
    document: dom.window.document,
    byTestId: (id) => dom.window.document.querySelector(`[data-testid="${id}"]`),
    click,
    async close() {
      await act(async () => root.unmount());
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

test('a desktop puts the grouped navigation rail beside the Agent cards', async () => {
  const view = await render(baseProps({
    renderRosterControls: (options) => React.createElement('p', { 'data-testid': 'roster-stub' }, options.label),
  }));
  try {
    const shell = view.document.querySelector('.control-panel-shell');
    assert.ok(shell, 'the desktop uses the two column shell');
    const rail = shell.querySelector('.control-panel-nav');
    assert.ok(rail, 'the rail is inside the shell');
    const workspaces = [...rail.querySelectorAll('[data-testid="control-panel-nav-group-workspace"] .control-panel-nav-row')]
      .map((row) => row.getAttribute('data-testid'));
    assert.deepEqual(workspaces, [
      'control-panel-nav-agents', 'control-panel-nav-groups', 'control-panel-nav-manage', 'control-panel-nav-commands',
    ]);
    const preferences = [...rail.querySelectorAll('[data-testid="control-panel-nav-group-preferences"] .control-panel-nav-row')]
      .map((row) => row.getAttribute('data-testid'));
    assert.deepEqual(preferences, [
      'control-panel-nav-system', 'control-panel-nav-profile', 'control-panel-nav-announcements',
    ]);
    assert.equal(view.byTestId('control-panel-nav-agents').getAttribute('aria-current'), 'page');
    assert.equal(view.document.querySelectorAll('.control-panel-nav-row small').length, 0, 'no extra hint lines');
    assert.equal(view.byTestId('control-panel-refresh-entry'), null, 'the refresh button is gone');
    assert.equal(view.document.querySelectorAll('.control-panel-refresh, [data-testid="control-panel-menu-refresh"]').length, 0);
    const main = shell.querySelector('.control-panel-main');
    assert.ok(main.querySelector('.control-panel-agent-grid'), 'the Agent cards stay in the main column');
  } finally { await view.close(); }
});

test('a desktop row swaps the main column, leaves no drawer and the Groups row edits the roster', async () => {
  const calls = [];
  const view = await render(baseProps({
    roster: READY_ROSTER,
    renderRosterControls: (options) => {
      calls.push(options);
      return React.createElement('p', { 'data-testid': 'roster-stub' }, options.label);
    },
  }));
  try {
    await view.click(view.byTestId('control-panel-nav-system'));
    assert.match(view.document.body.textContent, /SYSTEM-BODY/);
    assert.ok(view.byTestId('control-panel-surface-system'), 'the section body takes the main column');
    assert.equal(view.document.querySelector('.control-panel-drawer'), null, 'no drawer covers the panel');
    assert.equal(view.byTestId('control-panel-nav-system').getAttribute('aria-current'), 'page');
    assert.equal(view.byTestId('control-panel-nav-agents').getAttribute('aria-current'), null);
    await view.click(view.byTestId('control-panel-nav-groups'));
    assert.equal(calls.at(-1).open, true, 'the roster editor opens from the menu row');
    assert.equal(calls.at(-1).hideTrigger, true, 'no second trigger button is printed');
    assert.ok(view.byTestId('control-panel-groups'), 'the Groups panel is the main column content');
  } finally { await view.close(); }
});

test('a phone shows the same grouped rows as a drill-down list with chevrons', async () => {
  const view = await render(baseProps({
    mobile: true,
    roster: READY_ROSTER,
    renderRosterControls: (options) => React.createElement('p', { 'data-testid': 'roster-stub' }, options.label),
  }));
  try {
    assert.ok(view.byTestId('control-panel-mobile-menu'), 'the phone starts on the menu');
    assert.ok(view.byTestId('control-panel-nav-group-workspace'));
    assert.ok(view.byTestId('control-panel-nav-group-preferences'));
    assert.equal(view.document.querySelectorAll('.control-panel-nav-chevron').length, 7);
    assert.equal(view.document.querySelectorAll('.control-panel-nav-row small').length, 0);
    assert.equal(view.byTestId('control-panel-menu-refresh'), null);
    await view.click(view.byTestId('control-panel-menu-groups'));
    assert.ok(view.byTestId('control-panel-groups'), 'the Groups row leads to the roster panel');
    assert.ok(view.byTestId('control-panel-back'), 'a back button leads home');
    await view.click(view.byTestId('control-panel-back'));
    assert.ok(view.byTestId('control-panel-mobile-menu'));
    await view.click(view.byTestId('control-panel-menu-system'));
    assert.match(view.document.querySelector('.control-panel-mobile-body').textContent, /SYSTEM-BODY/);
    assert.ok(view.byTestId('control-panel-back'), 'a back button leads home from the sub page');
    assert.equal(view.document.querySelector('.control-panel-drawer'), null);
    await view.click(view.byTestId('control-panel-back'));
    assert.ok(view.byTestId('control-panel-mobile-menu'));
    await view.click(view.byTestId('control-panel-menu-agents'));
    assert.ok(view.document.querySelector('.control-panel-agent-grid'));
  } finally { await view.close(); }
});

test('the Groups row disappears when the roster controls are not offered', async () => {
  const view = await render(baseProps({ mobile: true }));
  try {
    assert.equal(view.byTestId('control-panel-menu-groups'), null);
    assert.ok(view.byTestId('control-panel-menu-agents'));
  } finally { await view.close(); }
});

test('an offline workbench disables the Groups row instead of opening a dead editor', async () => {
  const calls = [];
  const view = await render(baseProps({
    readOnly: true,
    renderRosterControls: (options) => {
      calls.push(options);
      return React.createElement('p', { 'data-testid': 'roster-stub' }, options.label);
    },
  }));
  try {
    const row = view.byTestId('control-panel-nav-groups');
    assert.ok(row, 'the Groups row is still listed');
    assert.equal(row.disabled, true, 'read-only disables the row');
    assert.equal(row.getAttribute('aria-disabled'), 'true');
    await view.click(row);
    assert.equal(calls.filter((options) => options.open === true).length, 0,
      'clicking a disabled row must not ask the roster editor to open');
  } finally { await view.close(); }
});

test('a stale roster with a cached layout keeps the Groups row closed', async () => {
  const calls = [];
  const staleRoster = {
    key: 'instance:hashi4', status: 'stale', saving: false,
    layout: { schema_version: 1, scope_id: 'instance:hashi4', revision: 2,
      groups: [{ id: 'core', name: 'Core', member_ids: [] }], ungrouped_member_ids: [] },
    save: async (layout) => ({ ok: true, layout }),
    refresh: async () => null,
  };
  const view = await render(baseProps({
    roster: staleRoster,
    renderRosterControls: (options) => {
      calls.push(options);
      return React.createElement('p', { 'data-testid': 'roster-stub' }, options.label);
    },
  }));
  try {
    const row = view.byTestId('control-panel-nav-groups');
    assert.ok(row, 'the Groups row is still listed');
    assert.equal(row.disabled, true, 'a stale roster disables the row');
    assert.equal(row.getAttribute('aria-disabled'), 'true');
    await view.click(row);
    assert.equal(calls.filter((options) => options.open === true).length, 0,
      'clicking a disabled row must not ask the roster editor to open');
  } finally { await view.close(); }
});

test('every language names both navigation groups', () => {
  for (const language of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const text = getControlPanelText(language);
    assert.ok(text.navWorkspace && text.navWorkspace.length > 1, `${language} workspace label`);
    assert.ok(text.navPreferences && text.navPreferences.length > 1, `${language} preferences label`);
  }
  assert.equal(getControlPanelText('zh-CN').navWorkspace, '工作区');
  assert.equal(getControlPanelText('zh-TW').navWorkspace, '工作區');
  assert.equal(getControlPanelText('ja').navPreferences, '設定とアカウント');
});
test('App hands the offline read-only state to the Control Panel', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../../App.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('<ControlPanel');
  const end = source.indexOf('renderRosterControls', start);
  assert.ok(start >= 0 && end > start, 'App renders the Control Panel');
  const opening = source.slice(start, end);
  assert.equal(opening.includes('readOnly={offlineMode}'), true,
    'the panel must know the workbench is offline read-only');
  assert.equal(opening.includes('mobile={mobile}'), true, 'iPad stays on the two-column shell');
  assert.equal(source.includes('open embedded panel="global"'), true,
    'the command panel is handed to the column as embedded content, not an overlay');
});
