import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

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

const { AutoDraftReplySettings } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { AutoDraftReplySettings } from './AutoDraftReplySettings.jsx';",
});

const SAVED = {
  ok: true,
  available: true,
  enabled: true,
  configured: true,
  status: 'on',
  base_url: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  api_key_configured: true,
  api_key_masked: '••••1234',
  agents: {},
  revision: 3,
};

function harness(overrides = {}) {
  const calls = { save: [], test: [] };
  const settings = {
    settings: SAVED,
    loading: false,
    saving: false,
    testing: false,
    requestError: '',
    notice: '',
    testResult: null,
    refresh: async () => {},
    save: async (patch) => { calls.save.push(patch); return { ...SAVED, ...patch }; },
    test: async (payload) => { calls.test.push(payload); return { ok: true }; },
    clearNotice: () => {},
    clearTestResult: () => {},
    ...overrides,
  };
  return { calls, settings };
}

async function render(element) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(element); });
  return { host, root, rerender: async (next) => act(async () => { root.render(next); }) };
}

test('the settings row is one line with a badge and one button, never a bare form', async () => {
  const { settings } = harness();
  const { host, root } = await render(
    React.createElement(AutoDraftReplySettings, { language: 'zh-CN', settings }),
  );
  const row = host.querySelector('.autodraft-entry');
  assert.ok(row);
  assert.equal(row.querySelectorAll('button').length, 1);
  assert.equal(row.querySelectorAll('input').length, 0);
  assert.equal(row.querySelector('[data-testid="auto-draft-badge"]').textContent, '已开启');
  assert.equal(row.querySelector('[data-testid="auto-draft-configure"]').textContent, '配置');
  assert.equal(document.querySelector('[role="dialog"]'), null);
  await act(async () => { root.unmount(); });
  host.remove();
});

test('the panel holds exactly the switch, three presets, three fields, a test and a save', async () => {
  const { calls, settings } = harness();
  const { host, root } = await render(
    React.createElement(AutoDraftReplySettings, { language: 'en', settings }),
  );
  await act(async () => { host.querySelector('[data-testid="auto-draft-configure"]').click(); });
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.equal(dialog.querySelectorAll('input[type="checkbox"][role="switch"]').length, 1);
  assert.equal(dialog.querySelectorAll('.autodraft-preset').length, 3);
  assert.equal(dialog.querySelectorAll('input[type="text"], input[type="password"], input[type="url"]').length, 3);
  assert.ok(dialog.querySelector('[data-testid="auto-draft-test"]'));
  assert.ok(dialog.querySelector('[data-testid="auto-draft-save"]'));

  // The saved key is shown as a mask inside the placeholder — the field
  // itself starts empty, so the plaintext never reaches the page.
  const keyInput = dialog.querySelector('[data-testid="auto-draft-api-key"]');
  assert.equal(keyInput.value, '');
  assert.equal(keyInput.type, 'password');
  assert.match(keyInput.getAttribute('placeholder'), /••••1234/);
  assert.ok(!document.body.innerHTML.includes('sk-'));

  // A preset fills the address and the model. Moving the address also retires
  // the saved key: the mask hint goes, because that key will not be sent to
  // 127.0.0.1, and the field is left for a key that will.
  await act(async () => { dialog.querySelector('[data-testid="auto-draft-preset-hashi_compute"]').click(); });
  assert.equal(dialog.querySelector('[data-testid="auto-draft-base-url"]').value, 'http://127.0.0.1:8080/v1');
  assert.equal(dialog.querySelector('[data-testid="auto-draft-model"]').value, 'hashi-compute');
  assert.ok(!(dialog.querySelector('[data-testid="auto-draft-api-key"]').getAttribute('placeholder') || '').includes('••••1234'),
    'the mask of the old address is gone once the address moved');
  assert.equal(dialog.querySelector('[data-testid="auto-draft-api-key"]').value, '');

  await act(async () => { dialog.querySelector('[data-testid="auto-draft-test"]').click(); });
  assert.equal(calls.test.length, 1);
  assert.equal(calls.test[0].base_url, 'http://127.0.0.1:8080/v1');
  assert.equal(calls.test[0].api_key, undefined);

  await act(async () => { dialog.querySelector('[data-testid="auto-draft-save"]').click(); });
  assert.equal(calls.save.length, 1);
  // The save carries an explicit empty key: the stored key of the old address
  // is cleared instead of being kept for an address it was never given to.
  assert.deepEqual(calls.save[0], {
    enabled: true, base_url: 'http://127.0.0.1:8080/v1', model: 'hashi-compute', api_key: '',
  });
  await act(async () => { root.unmount(); });
  host.remove();
});

test('the test result is a single green or red line', async () => {
  const { settings, } = harness({ testResult: { ok: true } });
  const { host, root, rerender } = await render(
    React.createElement(AutoDraftReplySettings, { language: 'en', settings }),
  );
  await act(async () => { host.querySelector('[data-testid="auto-draft-configure"]').click(); });
  let result = document.querySelector('[data-testid="auto-draft-test-result"]');
  assert.equal(result.textContent, 'Connected');
  assert.ok(result.className.includes('is-ok'));
  await rerender(React.createElement(AutoDraftReplySettings, {
    language: 'en', settings: { ...settings, testResult: { ok: false } },
  }));
  result = document.querySelector('[data-testid="auto-draft-test-result"]');
  assert.equal(result.textContent, 'Connection failed');
  assert.ok(result.className.includes('is-fail'));
  await act(async () => { root.unmount(); });
  host.remove();
});

test('every locale translates every key of the auto draft text table', async () => {
  const { getAutoDraftReplyText } = await import('./autoDraftReplyText.js');
  const keys = Object.keys(getAutoDraftReplyText('en')).sort();
  for (const language of ['zh-CN', 'zh-TW', 'ja']) {
    assert.deepEqual(Object.keys(getAutoDraftReplyText(language)).sort(), keys, language);
  }
});
