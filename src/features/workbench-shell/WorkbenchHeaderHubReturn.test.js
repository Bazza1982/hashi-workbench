import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { WORKBENCH_UI_TEXT } from './workbenchText.js';
import { HUB_PORTAL_URL_STORAGE_KEY } from '../workbench-runtime/hubPreferences.js';

const bootstrap = new JSDOM('<div></div>', { url: 'http://localhost/' });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
for (const [key, value] of Object.entries({
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
  localStorage: bootstrap.window.localStorage,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });

const ReactModule = await import('react');
const React = ReactModule.default;
const { act } = ReactModule;
const { createRoot } = await import('react-dom/client');

const { default: WorkbenchHeader } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './WorkbenchHeader.jsx';",
});

function baseProps(overrides = {}) {
  const language = overrides.language || 'zh-CN';
  return {
    hashi: { active_connection: 'local', connections: [{ id: 'local', enabled: true, display_name: 'Local' }] },
    hashiSelecting: false,
    language,
    layout: 'telegram',
    onLanguageChange: () => {},
    onLayoutChange: () => {},
    onHashiConnectionChange: () => {},
    onThemeChange: () => {},
    system: { bridge: { online: true } },
    theme: 'bright',
    ui: WORKBENCH_UI_TEXT[language],
    mobile: false,
    mobileText: { settings: 'Settings', agentManagement: 'Agents', agentManagementHint: 'Manage agents' },
    onOpenAgentManagement: () => {},
    hubManaged: false,
    hubPortalUrl: null,
    ...overrides,
  };
}

async function renderHeader(props) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(WorkbenchHeader, props));
  });
  return {
    host,
    cleanup: async () => {
      await act(async () => { root.unmount(); });
      host.remove();
    },
  };
}

test('desktop header renders ← HASHI Hub pill ONLY when hubManaged is true and URL is valid', async () => {
  localStorage.clear();
  const managed = await renderHeader(baseProps({
    hubManaged: true,
    hubPortalUrl: 'https://hub.example.com/portal',
    language: 'zh-CN',
  }));
  const pill = managed.host.querySelector('[data-testid="hub-return-pill"]');
  assert.ok(pill, 'desktop pill renders when hubManaged && valid URL');
  assert.ok(pill.closest('.header-right .metrics'), 'desktop pill lives in the right-side metrics bar');
  assert.equal(pill.closest('.header-brand'), null, 'desktop pill is not glued to the left brand logo');
  assert.equal(pill.getAttribute('href'), 'https://hub.example.com/portal');
  assert.equal(pill.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(pill.getAttribute('aria-label'), '返回 HASHI Hub');
  assert.equal(pill.getAttribute('title'), '返回 HASHI Hub');
  assert.match(pill.textContent, /←\s*HASHI Hub/);
  assert.equal(managed.host.querySelector('[data-testid="hub-return-mobile-link"]'), null);
  await managed.cleanup();

  const english = await renderHeader(baseProps({
    hubManaged: true,
    hubPortalUrl: 'http://127.0.0.1:4410/',
    language: 'en',
  }));
  const enPill = english.host.querySelector('[data-testid="hub-return-pill"]');
  assert.equal(enPill.getAttribute('aria-label'), 'Return to HASHI Hub');
  assert.equal(enPill.getAttribute('title'), 'Return to HASHI Hub');
  await english.cleanup();
});

test('desktop header falls back to valid localStorage URL when hubManaged is true and rejects javascript: URLs', async () => {
  localStorage.setItem(HUB_PORTAL_URL_STORAGE_KEY, 'http://192.168.0.10:3000/');
  const fromStorage = await renderHeader(baseProps({ hubManaged: true, hubPortalUrl: null }));
  const pill = fromStorage.host.querySelector('[data-testid="hub-return-pill"]');
  assert.ok(pill, 'uses localStorage fallback when server URL is omitted');
  assert.equal(pill.getAttribute('href'), 'http://192.168.0.10:3000/');
  await fromStorage.cleanup();

  localStorage.setItem(HUB_PORTAL_URL_STORAGE_KEY, 'javascript:alert(1)');
  const unsafe = await renderHeader(baseProps({ hubManaged: true, hubPortalUrl: 'javascript:alert(2)' }));
  assert.equal(unsafe.host.querySelector('[data-testid="hub-return-pill"]'), null);
  await unsafe.cleanup();
  localStorage.clear();
});

test('standalone mode (hubManaged false) renders nothing on desktop or mobile even when URLs are present', async () => {
  localStorage.setItem(HUB_PORTAL_URL_STORAGE_KEY, 'https://hub.example.com/');
  const desktop = await renderHeader(baseProps({
    hubManaged: false,
    hubPortalUrl: 'https://hub.example.com/',
    mobile: false,
  }));
  assert.equal(desktop.host.querySelector('[data-testid="hub-return-pill"]'), null);
  assert.equal(desktop.host.querySelector('[data-testid="hub-return-mobile-link"]'), null);
  await desktop.cleanup();

  const mobile = await renderHeader(baseProps({
    hubManaged: false,
    hubPortalUrl: 'https://hub.example.com/',
    mobile: true,
  }));
  assert.equal(mobile.host.querySelector('[data-testid="hub-return-pill"]'), null);
  assert.equal(mobile.host.querySelector('[data-testid="hub-return-mobile-link"]'), null);
  await mobile.cleanup();
  localStorage.clear();
});

test('mobile header menu renders ← HASHI Hub entry ONLY when hubManaged is true and URL is valid', async () => {
  localStorage.clear();
  const mobile = await renderHeader(baseProps({
    hubManaged: true,
    hubPortalUrl: 'https://hub.example.com/mobile',
    mobile: true,
    language: 'zh-CN',
  }));
  assert.equal(mobile.host.querySelector('[data-testid="hub-return-pill"]'), null);
  const link = mobile.host.querySelector('[data-testid="hub-return-mobile-link"]');
  assert.ok(link, 'mobile menu renders ← HASHI Hub link');
  assert.equal(link.getAttribute('href'), 'https://hub.example.com/mobile');
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(link.getAttribute('aria-label'), '返回 HASHI Hub');
  assert.match(link.textContent, /←\s*HASHI Hub/);
  await mobile.cleanup();
});

test('header fold toggle is omitted on normal desktop heights and renders/toggles only on short windows', async () => {
  const originalHeight = window.innerHeight;
  try {
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true, writable: true });
    const desktop = await renderHeader(baseProps());
    assert.equal(desktop.host.querySelector('[data-testid="header-details-toggle"]'), null, 'no fold toggle at 900px desktop height');
    assert.equal(desktop.host.querySelector('header.wb-head')?.getAttribute('data-details'), 'open');
    await desktop.cleanup();

    Object.defineProperty(window, 'innerHeight', { value: 500, configurable: true, writable: true });
    const short = await renderHeader(baseProps());
    const toggle = short.host.querySelector('[data-testid="header-details-toggle"]');
    assert.ok(toggle, 'fold toggle renders on short 500px viewport');
    assert.equal(short.host.querySelector('header.wb-head')?.getAttribute('data-details'), 'closed');
    await act(async () => { toggle.click(); });
    assert.equal(short.host.querySelector('header.wb-head')?.getAttribute('data-details'), 'open');
    await act(async () => { toggle.click(); });
    assert.equal(short.host.querySelector('header.wb-head')?.getAttribute('data-details'), 'closed');
    await short.cleanup();
  } finally {
    Object.defineProperty(window, 'innerHeight', { value: originalHeight, configurable: true, writable: true });
  }
});
