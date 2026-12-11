import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { getSystemSettingsText } from './systemSettingsText.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

// React decides once, at module load, whether it can rely on the native input
// event. Install a DOM before importing it so simulated typing takes the same
// path a real browser does instead of the legacy propertychange polyfill.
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

const { SharedTokenSettings, useSharedTokenSettings } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { SharedTokenSettings } from './SharedTokenSettings.jsx';"
    + "export { useSharedTokenSettings } from './hashiSharedTokenSettings.js';",
});

// Renders the real hook behind the real panel: the deadline behaviour is a
// property of the request path, not of a stubbed settings object.
function SharedTokenWithRequests(props) {
  const { timeoutMs, ...rest } = props;
  const settingsState = useSharedTokenSettings(timeoutMs
    ? { readTimeoutMs: timeoutMs, writeTimeoutMs: timeoutMs }
    : undefined);
  return React.createElement(SharedTokenSettings, { language: 'en', ...rest, settings: settingsState });
}

const TOKEN = 'AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0123';

function settings(overrides = {}) {
  return {
    token: {
      configured: true, source: 'workbench', env_locked: false,
      masked: '••••WXYZ', fingerprint: 'a1b2c3d4e5f6', updated_at: '', format_warning: '', error_code: '',
    },
    loading: false, saving: false, clearing: false, request_error: '', verification: null,
    save: async () => ({ ok: true, token: {}, verification: null }),
    clear: async () => ({ ok: true, token: {}, verification: null }),
    refresh: async () => {},
    ...overrides,
  };
}

async function render(props, Component = SharedTokenSettings) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => root.render(React.createElement(Component, { language: 'en', ...props })));
  return {
    document: dom.window.document,
    dom,
    type: async (value) => {
      const input = dom.window.document.getElementById('system-settings-shared-token-input');
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
      await act(async () => {
        setter.call(input, value);
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
    submit: async () => {
      const form = dom.window.document.querySelector('.system-settings-shared-token-form');
      await act(async () => form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
    },
    click: async (selector) => {
      const button = dom.window.document.querySelector(selector);
      await act(async () => button.dispatchEvent(new dom.window.Event('click', { bubbles: true })));
    },
    async close() {
      await act(async () => root.unmount());
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
      dom.window.close();
    },
  };
}

test('shows the masked credential, fingerprint and live verification per connection', async () => {
  const rendered = await render({
    settings: settings({
      verification: {
        connections: [
          { id: 'a', name: 'HASHI4', outcome: 'authenticated' },
          { id: 'b', name: 'HASHI9', outcome: 'authentication_failed' },
        ],
      },
    }),
  });
  try {
    const text = rendered.document.body.textContent;
    assert.match(text, /••••WXYZ/);
    assert.match(text, /a1b2c3d4e5f6/);
    assert.match(text, /HASHI4: authenticated/);
    assert.match(text, /HASHI9: reached, but rejected the token/);
    assert.match(text, /every HASHI connection/);
  } finally { await rendered.close(); }
});

test('an environment override disables the form and explains why', async () => {
  const rendered = await render({
    settings: settings({ token: { ...settings().token, source: 'environment', env_locked: true } }),
  });
  try {
    const { document } = rendered;
    const input = document.getElementById('system-settings-shared-token-input');
    assert.equal(input.disabled, true);
    // The sentence is plain English and still names the variable that is in
    // force, so the operator knows what to remove.
    assert.match(document.body.textContent, /environment variable that sets the Shared Token/u);
    assert.match(document.body.textContent, /HASHI_REMOTE_SHARED_TOKEN/u);
    const buttons = [...document.querySelectorAll('.system-settings-shared-token-actions button')];
    assert.ok(buttons.every((button) => button.disabled));
  } finally { await rendered.close(); }
});

test('invalid input is rejected before any save request', async () => {
  let calls = 0;
  const rendered = await render({ settings: settings({ save: async () => { calls += 1; return { ok: true }; } }) });
  try {
    await rendered.type('too-short');
    await rendered.submit();
    assert.equal(calls, 0);
    assert.match(rendered.document.querySelector('[role="alert"]').textContent, /16 and 512/);
  } finally { await rendered.close(); }
});

test('a valid token is handed to the save action and the field clears', async () => {
  const saved = [];
  const rendered = await render({ settings: settings({ save: async (value) => { saved.push(value); return { ok: true, token: { format_warning: '' } }; } }) });
  try {
    await rendered.type(TOKEN);
    await rendered.submit();
    assert.deepEqual(saved, [TOKEN]);
    assert.equal(rendered.document.getElementById('system-settings-shared-token-input').value, '');
    assert.match(rendered.document.body.textContent, /Saved\. Check the live verification/);
  } finally { await rendered.close(); }
});

test('the Shared Token copy exists in every supported language', () => {
  const english = getSystemSettingsText('en');
  const keys = Object.keys(english).filter((key) => key.startsWith('sharedToken'));
  assert.ok(keys.length > 20);
  for (const locale of ['en', 'zh-CN', 'zh-TW', 'ja']) {
    const catalog = getSystemSettingsText(locale);
    for (const key of keys) {
      assert.equal(typeof catalog[key], 'string', `${locale} is missing ${key}`);
      assert.ok(catalog[key].trim().length > 0, `${locale}.${key} is empty`);
    }
  }
});

test('clear is offered for an inherited credential and reports what applies next', async () => {
  // "Clear" means "drop the Workbench override and say what applies now". An
  // inherited credential has no override to drop, but the truthful answer ("the
  // inherited value still applies") is exactly what the operator asked for, so
  // the control is not hidden behind a dead disabled button.
  const inherited = await render({
    settings: settings({
      token: { ...settings().token, source: 'inherited' },
      clear: async () => ({ ok: true, inherited: true }),
    }),
  });
  try {
    const button = inherited.document.querySelectorAll('.system-settings-shared-token-actions button')[1];
    assert.equal(button.disabled, false);
    await inherited.click('.system-settings-shared-token-actions button:nth-child(2)');
    assert.match(inherited.document.body.textContent, /Cleared\. Workbench now uses the credential inherited/);
  } finally { await inherited.close(); }
  const own = await render({ settings: settings() });
  try {
    const button = own.document.querySelectorAll('.system-settings-shared-token-actions button')[1];
    assert.equal(button.disabled, false);
    await own.click('.system-settings-shared-token-actions button:nth-child(2)');
    assert.match(own.document.body.textContent, /Cleared\. No credential is configured/);
  } finally { await own.close(); }
  // Clearing the private copy can leave an inherited credential in force; the
  // notice has to say so instead of claiming Workbench is unconfigured.
  const fallback = await render({ settings: settings({ clear: async () => ({ ok: true, token: {}, verification: null, inherited: true, credential_source: 'inherited' }) }) });
  try {
    await fallback.click('.system-settings-shared-token-actions button:nth-child(2)');
    assert.match(fallback.document.body.textContent, /Cleared\. Workbench now uses the credential inherited/);
  } finally { await fallback.close(); }
});

// --- deadline: a read that never answers must release the form --------------

const TOKEN_BODY = {
  ok: true,
  token: {
    configured: true, source: 'workbench', env_locked: false,
    masked: '\u2022\u2022\u2022\u2022WXYZ', fingerprint: 'a1b2c3d4e5f6',
    updated_at: '', write_id: 'seed-write', format_warning: '', error_code: '',
  },
  verification: null,
};

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

test('a read that never answers times out, unlocks the form and offers a retry', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; return new Promise(() => {}); };
  const view = await render({ timeoutMs: 40 }, SharedTokenWithRequests);
  try {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });
    const text = view.document.body.textContent;
    assert.equal(calls, 1);
    assert.match(text, /did not answer in time/u, 'the panel says why instead of spinning for ever');
    const input = view.document.getElementById('system-settings-shared-token-input');
    assert.equal(input.disabled, false, 'the busy state was released');
    const retry = view.document.querySelector('.system-settings-block-retry');
    assert.ok(retry, 'a retry control is offered for the failed read');
    assert.equal(retry.disabled, false);

    // The network comes back: retrying reads the value and clears the error.
    globalThis.fetch = async () => jsonResponse(TOKEN_BODY);
    await view.click('.system-settings-block-retry');
    const after = view.document.body.textContent;
    assert.equal(calls, 1, 'the hung attempt is not counted again');
    assert.doesNotMatch(after, /did not answer in time/u);
    assert.match(after, /\u2022\u2022\u2022\u2022WXYZ/u, 'the retry read the real state');
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

// Replacing an existing token: "a Workbench token is configured" is true both
// before and after, so reading back the OLD value must never be reported as a
// successful save of the new one.
test('a save with no answer is not called saved while the server still holds the old token', async () => {
  const original = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') return jsonResponse(TOKEN_BODY);
    posts += 1;
    return new Promise(() => {});
  };
  const view = await render({ timeoutMs: 40 }, SharedTokenWithRequests);
  try {
    await view.type(TOKEN);
    await view.submit();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    const text = view.document.body.textContent;
    assert.equal(posts, 1, 'the write was attempted exactly once');
    assert.doesNotMatch(text, /Saved\./u, 'the old value is not reported as the new save');
    assert.match(text, /did not confirm it/u, 'the panel says the result is unconfirmed');
    assert.equal(view.document.getElementById('system-settings-shared-token-input').value, TOKEN,
      'the typed value stays so it can be checked or retried');
    assert.ok(view.document.querySelector('.system-settings-block-retry'),
      'an unconfirmed save offers a re-read');
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

test('a save with no answer is saved only when the read back carries this submission', async () => {
  const original = globalThis.fetch;
  let gets = 0;
  let posts = 0;
  let sentWriteId = '';
  // The read back carries the write id this very panel sent, which is the only
  // thing that distinguishes "my write landed" from "a value that looks alike".
  const newBody = () => ({
    ok: true,
    token: {
      configured: true, source: 'workbench', env_locked: false,
      masked: '\u2022\u2022\u2022\u20220123', fingerprint: 'ffffffffff99',
      updated_at: '2026-12-02T19:05:00.000Z', write_id: sentWriteId,
      format_warning: '', error_code: '',
    },
    verification: null,
  });
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') {
      gets += 1;
      return jsonResponse(gets === 1 ? TOKEN_BODY : newBody());
    }
    posts += 1;
    sentWriteId = init.headers?.['X-Write-Id'] || '';
    assert.ok(sentWriteId, 'every save names its write so a read back can be checked');
    return new Promise(() => {});
  };
  const view = await render({ timeoutMs: 40 }, SharedTokenWithRequests);
  try {
    await view.type(TOKEN);
    await view.submit();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    const text = view.document.body.textContent;
    assert.equal(posts, 1, 'the write is never repeated');
    assert.equal(gets, 2, 'the write was followed by exactly one read back');
    assert.match(text, /Saved/u, 'the read back carries this submission, so the panel says saved');
    assert.doesNotMatch(text, /did not confirm it/u);
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

// Re-entering the value that is currently inherited from the instance: the
// inherited record carries the same visible tail, and its fingerprint can move
// on its own. Neither is proof that this submission became a Workbench override.
test('a save with no answer is not called saved when the tail belongs to an inherited value', async () => {
  const original = globalThis.fetch;
  let gets = 0;
  let posts = 0;
  const inherited = (fingerprint) => ({
    ok: true,
    token: {
      configured: true, source: 'inherited', env_locked: false,
      masked: '\u2022\u2022\u2022\u20220123', fingerprint, updated_at: '',
      format_warning: '', error_code: '',
    },
    verification: null,
  });
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') {
      gets += 1;
      return jsonResponse(inherited(gets === 1 ? 'inherit0001' : 'inherit0002'));
    }
    posts += 1;
    return new Promise(() => {});
  };
  const view = await render({ timeoutMs: 40 }, SharedTokenWithRequests);
  try {
    await view.type(TOKEN);
    await view.submit();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    const text = view.document.body.textContent;
    assert.equal(posts, 1, 'the write is attempted exactly once');
    assert.doesNotMatch(text, /Saved\./u,
      'an inherited credential is not the Workbench override this save was meant to store');
    assert.match(text, /did not confirm it/u, 'the panel says the result is unconfirmed');
    assert.equal(view.document.getElementById('system-settings-shared-token-input').value, TOKEN,
      'the typed value stays so it can be checked or retried');
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

// The reviewer's case: the stored value ends in the same four characters as this
// submission and the record really did move (timestamp *and* fingerprint), but
// the write that moved it was not this one. Tail plus movement is not proof, so
// the panel must not claim the save.
test('a save with no answer is not called saved when the record moved for another reason', async () => {
  const original = globalThis.fetch;
  let gets = 0;
  let posts = 0;
  let sentWriteId = '';
  const lookalike = {
    ok: true,
    token: {
      configured: true, source: 'workbench', env_locked: false,
      masked: '\u2022\u2022\u2022\u20220123', fingerprint: 'ffffffffff99',
      updated_at: '2026-12-02T19:20:00.000Z', write_id: 'write-from-someone-else',
      format_warning: '', error_code: '',
    },
    verification: null,
  };
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') {
      gets += 1;
      return jsonResponse(gets === 1 ? TOKEN_BODY : lookalike);
    }
    posts += 1;
    sentWriteId = init.headers?.['X-Write-Id'] || '';
    return new Promise(() => {});
  };
  const view = await render({ timeoutMs: 40 }, SharedTokenWithRequests);
  try {
    await view.type(TOKEN);
    await view.submit();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    const text = view.document.body.textContent;
    assert.equal(posts, 1, 'the write is attempted exactly once');
    assert.ok(sentWriteId, 'the save names its write');
    assert.notEqual(sentWriteId, 'write-from-someone-else');
    assert.doesNotMatch(text, /Saved\./u,
      'a stored value with the same tail, moved by an unrelated write, is not this save landing');
    assert.match(text, /did not confirm it/u, 'the panel says the result is unconfirmed');
    assert.equal(view.document.getElementById('system-settings-shared-token-input').value, TOKEN,
      'the typed value stays so it can be checked or retried');
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

// A clear is confirmed by the same proof: the read back has to carry the write id
// of this clear, and the value has to be gone from Workbench.
test('a clear with no answer is confirmed only by this clear of this panel', async () => {
  const original = globalThis.fetch;
  let gets = 0;
  let deletes = 0;
  let sentWriteId = '';
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') {
      gets += 1;
      if (gets === 1) return jsonResponse(TOKEN_BODY);
      return jsonResponse({
        ok: true,
        token: {
          configured: false, source: 'missing', env_locked: false,
          masked: '', fingerprint: '', updated_at: '2026-12-02T19:25:00.000Z',
          write_id: sentWriteId, format_warning: '', error_code: '',
        },
        verification: null,
      });
    }
    deletes += 1;
    sentWriteId = init.headers?.['X-Write-Id'] || '';
    return new Promise(() => {});
  };
  const view = await render({ timeoutMs: 40 }, SharedTokenWithRequests);
  try {
    await view.click('.system-settings-shared-token-actions button[data-ui-variant="secondary"]');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    const text = view.document.body.textContent;
    assert.equal(deletes, 1, 'the clear is attempted exactly once');
    assert.ok(sentWriteId, 'the clear names its write');
    assert.match(text, /Cleared\./u, 'a clear whose write id comes back is confirmed');
    assert.doesNotMatch(text, /did not confirm it/u);
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});
