import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const workspaceUrl = new URL('./SimpleWorkspace.jsx', import.meta.url);
const { SimpleWorkspace } = await loadJsxModule({
  fromUrl: workspaceUrl,
  resolveDir: fileURLToPath(new URL('.', workspaceUrl)),
  contents: await fs.readFile(workspaceUrl, 'utf8'),
});

const h = React.createElement;

// The desktop host owns notifications, the resident tray and the Windows
// captions hand-off. Nothing on the Accessibility page may claim a capability
// the host does not have, so the stub refuses exactly like preload.cjs does.
function desktopHost(initial) {
  let state = initial;
  const calls = { preferences: [], actions: [] };
  return {
    calls,
    state: () => state,
    getState: async () => ({ ok: true, ...state }),
    onState() { return () => {}; },
    setPreferences: async update => {
      calls.preferences.push(update);
      state = { ...state, preferences: { ...state.preferences, ...update } };
      return { ok: true, ...state };
    },
    action: async name => {
      calls.actions.push(name);
      if (name === 'open-captions' && state.refuseCaptions) throw new Error('desktop_captions_unavailable');
      if (name === 'open-captions' && state.platform !== 'win32') throw new Error('desktop_captions_unavailable');
      if (name === 'test-notification' && state.preferences?.notifications === false) {
        throw new Error('desktop_notifications_disabled');
      }
      return { ok: true, ...state };
    },
    openBrowser: async () => ({ ok: true }),
  };
}

const DESKTOP = {
  platform: 'win32',
  preferences: { notifications: true, keepRunning: true, companionEnabled: false },
  browser: { available: true, opened: false, locked: null, tabCount: 0, agentControlConfigured: true },
  worker: { configured: true, validationReason: '' },
};

const controller = {
  language: 'en',
  hashi: {
    connections: [{
      id: 'conn-1',
      remote_url: 'http://127.0.0.1:1',
      authorization_namespace: 'ns-1',
      authenticated_instance_id: 'HASHI6',
      connection_epoch: 1,
      label: 'Local',
    }],
    active_connection: 'conn-1',
    authorization_namespace: 'ns-1',
    authenticated_instance_id: 'HASHI6',
    connection_epoch: 1,
  },
  stateMap: { may: { sessionId: 'ses-1', contextGeneration: 1 } },
  commandMap: {},
  selectConversationSession: async () => ({ sessionId: 'ses-1', contextGeneration: 1 }),
  runAgentCommand: async () => ({ ok: true }),
  sendMessage: async () => ({ ok: true }),
  prepareOutgoingMessage: () => ({ text: '', uploads: [], pathAttachments: [] }),
};
const agent = { id: 'may', name: 'May', display_name: 'May', displayName: 'May' };

function mountWorkspace(host, { bridge = true } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.example/#wb/simple',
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
    // Filled in below: the browser build ships neither bridge.
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, sessions: [] }) }),
  };
  // The desktop shell injects both globals; the browser build injects neither.
  // mountWorkspace(null, { bridge: false }) mounts that shape through the same
  // loader, so the no-bridge case is real code, not a mocked shortcut.
  if (bridge) {
    replacements.hashiDesktop = host;
    replacements.hashiWorkbench = { systemLanguages: [] };
  }
  const saved = Object.fromEntries(Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
  return {
    dom,
    document: dom.window.document,
    root,
    settle,
    async render() {
      await act(async () => root.render(h(SimpleWorkspace, { controller, agent })));
      await settle();
    },
    click(element) {
      return act(async () => {
        element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    },
    toggle(input) {
      return act(async () => {
        input.click();
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    },
    restore() {
      act(() => root.unmount());
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    },
  };
}

const pageText = node => node?.textContent?.replace(/\s+/gu, ' ') || '';

async function openAccessibilityPage(view) {
  const entry = view.document.querySelector('.simple-settings-entry');
  assert.ok(entry, 'the settings entry exists');
  await view.click(entry);
  const links = [...view.document.querySelectorAll('.simple-settings-link')];
  const link = links.find(node => /Accessib/i.test(node.textContent));
  assert.ok(link, `an Accessibility category exists: ${links.map(node => node.textContent).join(' | ')}`);
  assert.equal(link.querySelector('.simple-settings-link-unavailable'), null,
    'a category that is wired to the host is not advertised as unavailable');
  await view.click(link);
  return view.document.querySelector('.simple-settings-page-content');
}

// The resident-tray row lives on the help/device page, not on Accessibility,
// so it gets its own way in.
async function openDevicePage(view) {
  const entry = view.document.querySelector('.simple-settings-entry');
  assert.ok(entry, 'the settings entry exists');
  await view.click(entry);
  const links = [...view.document.querySelectorAll('.simple-settings-link')];
  // Match the category heading: summaries mention devices too ("Linked-device
  // connection"), so a loose match opens the wrong page.
  const heading = node => node.querySelector('.simple-settings-link-heading')?.textContent || '';
  const link = links.find(node => /device|help/i.test(heading(node)));
  assert.ok(link, `a device category exists: ${links.map(node => node.textContent).join(' | ')}`);
  await view.click(link);
  return view.document.querySelector('.simple-settings-page-content');
}

test('the Accessibility page shows the desktop notification switch and sends it to the host', async () => {
  const host = desktopHost(DESKTOP);
  const view = mountWorkspace(host);
  try {
    await view.render();
    const page = await openAccessibilityPage(view);

    const toggle = page.querySelector('.simple-toggle-row input[type="checkbox"]');
    assert.ok(toggle, 'the notification switch is rendered');
    assert.equal(toggle.checked, true, 'the switch shows what the host reports');
    assert.equal(toggle.disabled, false, 'a wired switch is operable');

    await view.toggle(toggle);
    await view.settle();

    assert.deepEqual(host.calls.preferences, [{ notifications: false }],
      'the switch is sent to the desktop host, not kept in the page');
    const after = view.document.querySelector('.simple-settings-page-content');
    assert.equal(after.querySelector('.simple-toggle-row input[type="checkbox"]').checked, false,
      'the switch follows the state the host accepted');
  } finally {
    view.restore();
  }
});

test('the test-notification button asks the host, and reports what the host refused', async () => {
  const host = desktopHost({ ...DESKTOP, preferences: { ...DESKTOP.preferences, notifications: false } });
  const view = mountWorkspace(host);
  try {
    await view.render();
    let page = await openAccessibilityPage(view);
    const sendButton = () => [...view.document.querySelectorAll('button')]
      .find(node => /Send test/i.test(pageText(node)));

    assert.equal(sendButton().disabled, true,
      'a test cannot be sent while the switch is off');
    assert.match(pageText(page), /Turn notifications on to send a test/i,
      'the row says why the button is unavailable');

    // The host is the authority: even when the page allows the click, a refusal
    // must reach the person instead of looking like success.
    const toggle = page.querySelector('.simple-toggle-row input[type="checkbox"]');
    await view.toggle(toggle);
    await view.settle();
    page = view.document.querySelector('.simple-settings-page-content');
    await view.click(sendButton());
    await view.settle();
    assert.ok(host.calls.actions.includes('test-notification'), 'the click reaches the host');
    assert.equal(host.calls.actions.filter(name => name === 'test-notification').length, 1,
      'one click sends one request');
  } finally {
    view.restore();
  }
});

test('Windows Live Captions is offered on Windows and explained elsewhere', async () => {
  const windows = desktopHost(DESKTOP);
  const windowsView = mountWorkspace(windows);
  try {
    await windowsView.render();
    const page = await openAccessibilityPage(windowsView);
    const openButton = [...page.querySelectorAll('button')].find(node => /Open settings/i.test(pageText(node)));
    assert.ok(openButton, 'the Windows captions section offers to open the settings page');
    assert.equal(openButton.disabled, false);
    assert.doesNotMatch(pageText(page), /only available in the Windows desktop app/i);

    await windowsView.click(openButton);
    await windowsView.settle();
    assert.deepEqual(windows.calls.actions, ['open-captions']);
  } finally {
    windowsView.restore();
  }

  const mac = desktopHost({ ...DESKTOP, platform: 'darwin' });
  const macView = mountWorkspace(mac);
  try {
    await macView.render();
    const page = await openAccessibilityPage(macView);
    const openButton = [...page.querySelectorAll('button')].find(node => /Open settings/i.test(pageText(node)));
    assert.equal(openButton.disabled, true, 'a Windows-only action is not offered on another platform');
    assert.match(pageText(page), /only available in the Windows desktop app/i,
      'the page says why instead of leaving a dead button');
    assert.deepEqual(mac.calls.actions, []);
  } finally {
    macView.restore();
  }
});

test('a host refusal becomes a readable message, not a silent failure', async () => {
  const host = desktopHost({ ...DESKTOP, refuseCaptions: true });
  const view = mountWorkspace(host);
  try {
    await view.render();
    const page = await openAccessibilityPage(view);
    const openButton = [...page.querySelectorAll('button')].find(node => /Open settings/i.test(pageText(node)));
    await view.click(openButton);
    await view.settle();
    assert.deepEqual(host.calls.actions, ['open-captions']);
    const banner = view.document.querySelector('.simple-settings-body .simple-upgrade-notice');
    assert.ok(banner, 'the failure is shown in Settings');
    assert.match(pageText(banner), /only available in the Windows desktop app/i,
      'the message names the real reason');
  } finally {
    view.restore();
  }
});

test('the caption-bar shells that could never work are gone', async () => {
  const view = mountWorkspace(desktopHost(DESKTOP));
  try {
    await view.render();
    const page = await openAccessibilityPage(view);
    const text = pageText(page);
    for (const dead of ['Show caption bar', 'Background opacity', 'Maximum lines', 'hearing support mode', 'Screen caption bar']) {
      assert.doesNotMatch(text, new RegExp(dead, 'i'), `"${dead}" is a shell with nothing behind it`);
    }
    assert.equal(page.querySelector('input[type="range"]'), null, 'the fake opacity slider is removed');
    assert.equal(page.querySelector('.simple-unavailable-badge'), null,
      'a page that works does not label its own sections unavailable');
  } finally {
    view.restore();
  }
});

test('the device page states the resident tray policy instead of offering a switch that cannot work', async () => {
  // policy.cjs pins keepRunning: the host is a resident shell, so a switch
  // would snap back to on. A control nobody can use is worse than a sentence,
  // so the row reports the state and the note says what closing and leaving do.
  const host = desktopHost(DESKTOP);
  const view = mountWorkspace(host);
  try {
    await view.render();
    const page = await openDevicePage(view);
    const section = [...page.querySelectorAll('.simple-settings-section')]
      .find(node => /system tray/i.test(pageText(node)));
    assert.ok(section, 'the desktop-app section is on the device page');
    assert.equal(section.querySelector('input[type="checkbox"]'), null,
      'no switch is offered for something the host will never let anyone turn off');
    assert.match(pageText(section), /Always on/i,
      'the page says the host keeps Workbench resident');
    assert.match(pageText(section), /Closing the window hides it/i,
      'and what closing the window does');
    assert.match(pageText(section), /leave from the tray menu/i,
      'and how leaving works');
    assert.deepEqual(host.calls.preferences, [], 'a status row asks the host for nothing');
  } finally {
    view.restore();
  }
});

test('a browser build with no desktop bridge never claims a resident tray', async () => {
  // The web build has no host and no tray: nothing keeps running after the tab
  // closes, and there is no tray menu to leave from. Showing the row there would
  // describe a desktop shell the person is not running.
  const view = mountWorkspace(null, { bridge: false });
  try {
    await view.render();
    const page = await openDevicePage(view);
    const text = pageText(page);

    assert.doesNotMatch(text, /Always on/i,
      'the browser build never says the app keeps itself running');
    assert.doesNotMatch(text, /leave from the tray menu/i,
      'and never points at a tray the browser does not have');
    assert.doesNotMatch(text, /system tray/i,
      'the desktop-app section is not rendered without a host');
    const refresh = [...page.querySelectorAll('button')].find(node => /refresh/i.test(pageText(node)));
    assert.ok(refresh, 'the rest of the device page still renders');
  } finally {
    view.restore();
  }
});

test('every Accessibility string exists in all four shipped languages', async () => {
  const source = await fs.readFile(new URL('./simpleSettingsText.js', import.meta.url), 'utf8');
  const start = source.indexOf('const CATALOG = Object.freeze(');
  const end = source.indexOf('\n});\n\nconst ALIASES');
  assert.ok(start > 0 && end > start, 'the catalog literal is where the module says it is');
  const catalog = new Function(`return ${source.slice(start + 'const CATALOG = Object.freeze('.length, end + 2)}`)();
  const locales = ['en', 'ja', 'zh-CN', 'zh-TW'];
  const enKeys = Object.keys(catalog.en).sort();
  for (const locale of locales) {
    assert.deepEqual(Object.keys(catalog[locale] || {}).sort(), enKeys, `${locale} key parity`);
  }
  const keys = [
    'captions_intro', 'captions_notification_send', 'captions_notification_test',
    'captions_notifications_enabled', 'captions_notifications_note', 'captions_notifications_off_note',
    'captions_windows_body', 'captions_windows_open', 'captions_windows_open_action',
    'captions_windows_unavailable', 'workbench_keep_running_note', 'workbench_keep_running_state',
  ];
  for (const locale of locales) {
    for (const key of keys) {
      const value = catalog[locale][key];
      assert.equal(typeof value, 'string', `${locale}.${key} exists`);
      assert.ok(value.trim().length > 0, `${locale}.${key} is not empty`);
    }
    if (locale !== 'en') {
      assert.notEqual(catalog[locale].captions_windows_unavailable, catalog.en.captions_windows_unavailable,
        `${locale} really translates the Windows-only note`);
      assert.notEqual(catalog[locale].workbench_keep_running_state, catalog.en.workbench_keep_running_state,
        `${locale} really translates the resident-tray state`);
    }
  }
});
