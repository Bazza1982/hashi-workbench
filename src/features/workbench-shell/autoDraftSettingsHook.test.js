import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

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

const { useAutoDraftReplySettings } = await import('./autoDraftReplySettings.js');

const PAYLOAD = {
  ok: true,
  enabled: true,
  configured: true,
  status: 'on',
  base_url: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  api_key_configured: true,
  api_key_masked: '••••1234',
  agents: {},
  revision: 2,
};

function respond(payload = PAYLOAD) {
  return { ok: true, json: async () => payload };
}

test('a settings read still lands after the StrictMode effect replay', async () => {
  const original = globalThis.fetch;
  const reads = [];
  globalThis.fetch = async (url) => { reads.push(String(url)); return respond(); };
  let seen = null;
  function Probe() {
    seen = useAutoDraftReplySettings({ enabled: true });
    return null;
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  // src/main.jsx mounts the app inside StrictMode, which runs an effect body,
  // its cleanup and the body again: the second read must not be mistaken for
  // the answer to an unmounted component.
  await act(async () => {
    root.render(React.createElement(React.StrictMode, null, React.createElement(Probe)));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  assert.ok(reads.length >= 1, 'the panel read its settings');
  assert.equal(seen.loading, false, 'loading must not stay stuck true');
  assert.equal(seen.settings.available, true);
  assert.equal(seen.settings.status, 'on');
  assert.equal(seen.requestError, '');

  await act(async () => { root.unmount(); });
  host.remove();
  globalThis.fetch = original;
});

test('a remount reads again instead of keeping the unmounted verdict', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => respond({ ...PAYLOAD, status: 'off', enabled: false });
  let seen = null;
  function Probe() {
    seen = useAutoDraftReplySettings({ enabled: true });
    return null;
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(Probe)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(seen.settings.status, 'off');
  await act(async () => { root.unmount(); });

  const second = createRoot(host);
  let again = null;
  function Probe2() {
    again = useAutoDraftReplySettings({ enabled: true });
    return null;
  }
  await act(async () => { second.render(React.createElement(Probe2)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(again.loading, false);
  assert.equal(again.settings.available, true);
  await act(async () => { second.unmount(); });
  host.remove();
  globalThis.fetch = original;
});
