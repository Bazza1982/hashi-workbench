import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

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
  { id: 'lily', name: 'lily', displayName: 'lily', role: 'planner', engine: 'her-v3' },
  { id: 'mimi', name: 'mimi', displayName: 'mimi', role: 'builder', engine: 'her-v3' },
];

function drawerProps(extra = {}) {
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
  const click = async (element) => {
    await act(async () => { element.click(); });
  };
  await act(async () => { root.render(React.createElement(ControlPanel, props)); });
  return {
    document: dom.window.document,
    byTestId: (id) => dom.window.document.querySelector(`[data-testid="${id}"]`),
    click,
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

test('desktop puts profile, system, announcements and refresh straight in the top bar', async () => {
  const page = await render(drawerProps());
  try {
    for (const id of ['profile', 'system', 'announcements', 'refresh']) {
      assert.ok(page.byTestId(`control-panel-${id}-entry`), `${id} entry must be directly visible`);
    }
    // Nothing common may hide behind a "More" disclosure any longer.
    assert.equal(page.document.querySelector('.control-panel-more-actions'), null);
    assert.equal(page.document.querySelector('summary'), null);

    await page.click(page.byTestId('control-panel-profile-entry'));
    assert.match(page.document.body.textContent, /PROFILE-BODY/u);
  } finally {
    await page.close();
  }
});

test('desktop keeps every former More entry one click away', async () => {
  const page = await render(drawerProps());
  try {
    for (const [testId, body] of [
      ['control-panel-system-entry', /SYSTEM-BODY/u],
      ['control-panel-announcements-entry', /ANNOUNCEMENTS-BODY/u],
    ]) {
      await page.click(page.byTestId(testId));
      assert.match(page.document.body.textContent, body);
      await page.click([...page.document.querySelectorAll('[data-ui-variant="quiet"]')]
        .find((node) => node.textContent === 'Close'));
    }
  } finally {
    await page.close();
  }
});

test('a phone opens on the sub-menu list, not on the Agent cards', async () => {
  const page = await render(drawerProps({ mobile: true }));
  try {
    assert.ok(page.byTestId('control-panel-mobile-menu'), 'menu must be the first screen');
    assert.equal(page.document.querySelector('.control-panel-agent-card'), null);
    for (const entry of ['agents', 'system', 'profile', 'announcements', 'commands', 'manage', 'refresh']) {
      assert.ok(page.byTestId(`control-panel-menu-${entry}`), `${entry} must be listed`);
    }
  } finally {
    await page.close();
  }
});

test('a phone lists the grouping entry on the first menu screen and keeps its desktop conditions', async () => {
  const calls = [];
  const page = await render(drawerProps({
    mobile: true,
    readOnly: true,
    renderRosterControls: ({ label, disabled } = {}) => {
      calls.push({ label, disabled });
      return React.createElement('button', { type: 'button', disabled }, label);
    },
  }));
  try {
    const slots = page.document.querySelectorAll('[data-testid="control-panel-menu-grouping"]');
    assert.equal(slots.length, 1, 'the grouping entry must sit on the first menu screen');
    assert.match(slots[0].textContent, /Groups/u);
    // One and the same control as the desktop bar: same label, same read-only rule.
    assert.deepEqual(calls, [{ label: 'Groups', disabled: true }]);
    // It belongs beside the Agent entry, not behind it.
    assert.equal(slots[0].previousElementSibling?.getAttribute('data-testid'),
      'control-panel-menu-agents');
  } finally {
    await page.close();
  }
});

test('a phone without a roster shows no empty grouping row', async () => {
  const page = await render(drawerProps({ mobile: true }));
  try {
    assert.equal(page.document.querySelector('[data-testid="control-panel-menu-grouping"]'), null);
  } finally {
    await page.close();
  }
});

test('the Agent cards stay reachable on a phone and the path back to the menu works', async () => {
  const page = await render(drawerProps({ mobile: true }));
  try {
    await page.click(page.byTestId('control-panel-menu-agents'));
    assert.equal(page.byTestId('control-panel-mobile-menu'), null);
    assert.equal(page.document.querySelectorAll('.control-panel-agent-card').length, AGENTS.length);

    await page.click(page.byTestId('control-panel-back'));
    assert.ok(page.byTestId('control-panel-mobile-menu'));
    assert.equal(page.document.querySelector('.control-panel-agent-card'), null);
  } finally {
    await page.close();
  }
});

test('a generic management request lands on a phone sub-menu instead of covering it', async () => {
  let handled = 0;
  const page = await render(drawerProps({
    mobile: true,
    agentManagementRequest: { agentId: '', action: 'manage', connectionId: 'hashi4', connectionScope: 'instance' },
    onAgentManagementRequestHandled: () => { handled += 1; },
  }));
  try {
    assert.ok(page.byTestId('control-panel-mobile-menu'), 'the phone keeps the sub-menu as its first screen');
    assert.equal(Boolean(page.document.querySelector('.control-panel-drawer')), false,
      'no drawer may cover the entry list');
    assert.equal(Boolean(page.document.querySelector('.control-panel-drawer-backdrop')), false);
    assert.equal(handled, 1, 'the request is consumed even when the phone does not open a drawer');
  } finally {
    await page.close();
  }
});

test('a request that names an Agent still opens that drawer on a phone', async () => {
  const page = await render(drawerProps({
    mobile: true,
    agentManagementRequest: { agentId: 'lily', action: 'rename', connectionId: 'hashi4', connectionScope: 'instance' },
    onAgentManagementRequestHandled: () => {},
    renderAgentRegistry: ({ agentId, action } = {}) => React.createElement('p', null, `REGISTRY:${agentId}:${action}`),
  }));
  try {
    const drawer = page.document.querySelector('.control-panel-drawer');
    assert.ok(drawer, 'a deep link still opens its drawer');
    assert.match(drawer.textContent, /REGISTRY:lily:rename/u);
  } finally {
    await page.close();
  }
});

test('a desktop generic management request still opens the drawer', async () => {
  const page = await render(drawerProps({
    agentManagementRequest: { agentId: '', action: 'manage', connectionId: 'hashi4', connectionScope: 'instance' },
    onAgentManagementRequestHandled: () => {},
    renderAgentRegistry: () => React.createElement('p', null, 'REGISTRY-BODY'),
  }));
  try {
    assert.match(page.document.body.textContent, /REGISTRY-BODY/u);
    assert.ok(page.document.querySelector('.control-panel-drawer'));
  } finally {
    await page.close();
  }
});

test('a phone sub-menu entry opens its drawer and stays one tap from the list', async () => {
  const page = await render(drawerProps({ mobile: true }));
  try {
    await page.click(page.byTestId('control-panel-menu-system'));
    assert.match(page.document.body.textContent, /SYSTEM-BODY/u);
    assert.ok(page.byTestId('control-panel-menu-system'), 'the list must still be the surface behind the drawer');
  } finally {
    await page.close();
  }
});
