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

const { ConnectionAdminTokenSettings, useConnectionAdminTokens } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { ConnectionAdminTokenSettings } from './ConnectionAdminTokenSettings.jsx';"
    + "export { useConnectionAdminTokens } from './connectionAdminTokenSettings.js';",
});

function SettingsWithRequests(props) {
  const { timeoutMs, ...rest } = props;
  const settings = useConnectionAdminTokens(timeoutMs
    ? { readTimeoutMs: timeoutMs, writeTimeoutMs: timeoutMs }
    : undefined);
  return React.createElement(ConnectionAdminTokenSettings, { ...rest, settings });
}

const TOKEN = 'AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0123';
const HASHI6 = 'https://hashi6.example:8773';
const HASHI4 = 'https://hashi4.example:8773';

function settings(overrides = {}) {
  return {
    connections: [
      { id: 'hashi6', display_name: 'HASHI6', remote_url: HASHI6, admin_token_configured: true },
      { id: 'hashi4', display_name: 'HASHI4', remote_url: HASHI4, admin_token_configured: false },
    ],
    loading: false, saving: false, clearing: false, request_error: '',
    save: async () => ({ ok: true }),
    clear: async () => ({ ok: true }),
    refresh: async () => {},
    ...overrides,
  };
}

async function render(props, Component = ConnectionAdminTokenSettings) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map();
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.window.document,
    navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => root.render(React.createElement(Component, { language: 'en', ...props })));
  return {
    document: dom.window.document,
    type: async (value) => {
      const input = dom.window.document.getElementById('system-settings-admin-token-input');
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
      await act(async () => {
        setter.call(input, value);
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
    choose: async (connectionId) => {
      const select = dom.window.document.getElementById('system-settings-admin-token-connection');
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
      await act(async () => {
        setter.call(select, connectionId);
        select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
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

test('one connection at a time, with its own configured state', async () => {
  const rendered = await render({ settings: settings(), connectionId: 'hashi6' });
  try {
    const text = rendered.document.body.textContent;
    assert.match(text, /HASHI6/);
    assert.match(text, /Configured for this connection/);
    await rendered.choose('hashi4');
    assert.match(rendered.document.body.textContent, /Not configured for this connection/);
  } finally { await rendered.close(); }
});

test('a credential the environment never bound to an endpoint is not shown as configured', async () => {
  const rendered = await render({
    settings: settings({
      connections: [{ id: 'hashi6', display_name: 'HASHI6', admin_token_configured: false, admin_token_unbound: true }],
    }),
    connectionId: 'hashi6',
  });
  try {
    const text = rendered.document.body.textContent;
    assert.match(text, /names no endpoint, so it is never sent/);
    assert.doesNotMatch(text, /Not configured for this connection/);
  } finally { await rendered.close(); }
});

test('an invalid token never reaches the save action', async () => {
  const calls = [];
  const rendered = await render({
    settings: settings({ save: async (...args) => { calls.push(args); return { ok: true }; } }),
  });
  try {
    await rendered.type('too-short');
    await rendered.submit();
    assert.deepEqual(calls, []);
    assert.match(rendered.document.querySelector('[role="alert"]').textContent, /cannot be saved/);
  } finally { await rendered.close(); }
});

test('the credential is saved against the selected connection only', async () => {
  const calls = [];
  const rendered = await render({
    settings: settings({ save: async (...args) => { calls.push(args); return { ok: true }; } }),
    connectionId: 'hashi4',
  });
  try {
    await rendered.type(TOKEN);
    await rendered.submit();
    assert.deepEqual(calls, [['hashi4', TOKEN, HASHI4]]);
  } finally { await rendered.close(); }
});

test('clearing targets the selected connection', async () => {
  const cleared = [];
  const rendered = await render({
    settings: settings({ clear: async (id) => { cleared.push(id); return { ok: true }; } }),
    connectionId: 'hashi6',
  });
  try {
    const buttons = [...rendered.document.querySelectorAll('.system-settings-shared-token-actions button')];
    assert.equal(buttons[1].disabled, false);
    await rendered.click('.system-settings-shared-token-actions button[data-ui-variant="secondary"]');
    assert.deepEqual(cleared, ['hashi6']);
  } finally { await rendered.close(); }
});

test('a moved connection requires a refresh and fresh token entry before saving', async (t) => {
  const moved = 'https://changed.example:8773';
  let currentUrl = HASHI4;
  const saves = [];
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    if (init.method === 'PUT') {
      assert.equal(path, '/api/hashi/connections/hashi4/admin-token');
      const body = JSON.parse(init.body);
      saves.push(body);
      if (body.expected_remote_url !== currentUrl) {
        return Response.json({ ok: false, error_code: 'connection_admin_token_endpoint_changed' }, { status: 409 });
      }
      return Response.json({ ok: true });
    }
    assert.equal(path, '/api/hashi/connections');
    return Response.json({ connections: [{ id: 'hashi4', remote_url: currentUrl }] });
  });
  const rendered = await render({ connectionId: 'hashi4' }, SettingsWithRequests);
  try {
    const { document } = rendered;
    const input = document.getElementById('system-settings-admin-token-input');
    const submit = document.querySelector('button[type="submit"]');
    assert.match(document.body.textContent, /hashi4\.example/);
    await rendered.type(TOKEN);
    currentUrl = moved;
    await rendered.submit();
    assert.deepEqual(saves, [{ token: TOKEN, expected_remote_url: HASHI4 }]);
    assert.match(document.querySelector('[role="alert"]').textContent, /connection address changed/i);
    assert.equal(submit.disabled, true);

    const refresh = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Refresh connection');
    await act(async () => refresh.click());
    assert.match(document.body.textContent, /changed\.example/);
    assert.equal(input.value, '');
    assert.equal(submit.disabled, true);
    assert.equal(saves.length, 1);

    const replacement = 'correct-token-for-the-new-target';
    await rendered.type(replacement);
    await rendered.submit();
    assert.deepEqual(saves.at(-1), { token: replacement, expected_remote_url: moved });
    assert.match(document.body.textContent, /Saved for this connection/);
  } finally { await rendered.close(); }
});

// --- deadline: the connection list read must fail visibly, not look empty ---

const CONNECTIONS_BODY = {
  ok: true,
  connections: [
    { id: 'hashi7', display_name: 'HASHI7', remote_url: 'http://127.0.0.1:18806', admin_token_configured: false },
  ],
};

const adminJson = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

test('a connection list that never answers times out and offers a retry instead of claiming none exist', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; return new Promise(() => {}); };
  const view = await render({ timeoutMs: 40 }, SettingsWithRequests);
  try {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });
    const text = view.document.body.textContent;
    assert.equal(calls, 1);
    assert.doesNotMatch(text, /No HASHI connection is configured yet/u,
      'a failed read is not the same fact as "nothing is configured"');
    assert.match(text, /did not answer in time/u);
    const retry = view.document.querySelector('.system-settings-block-retry');
    assert.ok(retry, 'the failed read can be retried');
    assert.equal(retry.disabled, false, 'the busy state was released');

    globalThis.fetch = async () => adminJson(CONNECTIONS_BODY);
    await view.click('.system-settings-block-retry');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    const after = view.document.body.textContent;
    assert.match(after, /HASHI7/u, 'the retry read the real list');
    assert.doesNotMatch(after, /did not answer in time/u);
    assert.equal(view.document.getElementById('system-settings-admin-token-input').disabled, false);
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

test('a failed first read is reported as a read failure, not as an empty installation', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  const view = await render({ timeoutMs: 40 }, SettingsWithRequests);
  try {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    const text = view.document.body.textContent;
    assert.match(text, /connection list could not be read/u);
    assert.doesNotMatch(text, /No HASHI connection is configured yet/u);
    assert.ok(view.document.querySelector('.system-settings-block-retry'));
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

// A stale connection id used to lock the block, and the clear then aimed at it
// while the screen showed a different row. One target now drives the dropdown,
// the save and the clear.
test('clearing with a stale connection id clears the row on screen, not the id the page handed over', async () => {
  const cleared = [];
  const view = await render({
    settings: settings({ clear: async (id) => { cleared.push(id); return { ok: true }; } }),
    connectionId: 'previous-name',
  });
  try {
    const select = view.document.getElementById('system-settings-admin-token-connection');
    assert.equal(select.value, 'hashi6', 'the dropdown shows the row that is actually on screen');
    assert.match(view.document.body.textContent, /Configured for this connection/);
    await view.click('.system-settings-shared-token-actions button[data-ui-variant="secondary"]');
    assert.deepEqual(cleared, ['hashi6'], 'the clear targets the row that was shown');
  } finally { await view.close(); }
});

// --- deadline: an unanswered write is only saved when the read back proves it --

const OLD_LIST = {
  ok: true,
  connections: [
    { id: 'hashi6', display_name: 'HASHI6', remote_url: HASHI6, admin_token_configured: true },
    { id: 'hashi4', display_name: 'HASHI4', remote_url: HASHI4, admin_token_configured: false },
  ],
};

test('a replaced token with no answer is not called saved while the list still shows the old one', async () => {
  const original = globalThis.fetch;
  let puts = 0;
  globalThis.fetch = async (path, init = {}) => {
    if ((init.method || 'GET') === 'GET') return adminJson(OLD_LIST);
    puts += 1;
    return new Promise(() => {});
  };
  const view = await render({ timeoutMs: 40, connectionId: 'hashi6' }, SettingsWithRequests);
  try {
    await view.type(TOKEN);
    await view.submit();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)); });
    const text = view.document.body.textContent;
    assert.equal(puts, 1, 'the write is attempted exactly once');
    assert.doesNotMatch(text, /Saved for this connection/u,
      'the old credential is not reported as the new one being saved');
    assert.match(text, /did not confirm it/u, 'the panel says the result is unconfirmed');
    assert.equal(view.document.getElementById('system-settings-admin-token-input').value, TOKEN,
      'the typed value stays so it can be checked or retried');
    assert.ok(view.document.querySelector('.system-settings-block-retry'),
      'an unconfirmed save offers a re-read');
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

test('a first-time token with no answer is saved when the read back shows it configured', async () => {
  const original = globalThis.fetch;
  let gets = 0;
  let puts = 0;
  const CONFIGURED = {
    ok: true,
    connections: [
      { id: 'hashi6', display_name: 'HASHI6', remote_url: HASHI6, admin_token_configured: true },
      { id: 'hashi4', display_name: 'HASHI4', remote_url: HASHI4, admin_token_configured: false },
    ],
  };
  const NOT_CONFIGURED = {
    ok: true,
    connections: [
      { id: 'hashi6', display_name: 'HASHI6', remote_url: HASHI6, admin_token_configured: false },
      { id: 'hashi4', display_name: 'HASHI4', remote_url: HASHI4, admin_token_configured: false },
    ],
  };
  globalThis.fetch = async (path, init = {}) => {
    if ((init.method || 'GET') === 'GET') {
      gets += 1;
      return adminJson(gets === 1 ? NOT_CONFIGURED : CONFIGURED);
    }
    puts += 1;
    return new Promise(() => {});
  };
  const view = await render({ timeoutMs: 40, connectionId: 'hashi6' }, SettingsWithRequests);
  try {
    await view.type(TOKEN);
    await view.submit();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)); });
    const text = view.document.body.textContent;
    assert.equal(puts, 1, 'the write is never repeated');
    assert.equal(gets, 2, 'the write was followed by exactly one read back');
    assert.match(text, /Saved for this connection/u,
      'the read back shows the state moved, so the panel says saved');
    assert.doesNotMatch(text, /did not confirm it/u);
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

test('a connection id this page does not know leaves the field editable', async () => {
  const view = await render({
    settings: settings({ connections: [{ id: 'hashi7', display_name: 'HASHI7', remote_url: HASHI6, admin_token_configured: false }] }),
    connectionId: 'display-key-that-no-row-uses',
  });
  try {
    const input = view.document.getElementById('system-settings-admin-token-input');
    assert.equal(input.disabled, false, 'the field falls back to the row on screen instead of locking');
    assert.equal(view.document.getElementById('system-settings-admin-token-connection').disabled, false);
    await view.type(TOKEN);
    const save = [...view.document.querySelectorAll('button')]
      .find((button) => (button.textContent || '').trim() === 'Save');
    assert.equal(save.disabled, false, 'saving is possible once a token is typed');
  } finally { await view.close(); }
});

// The server accepted the write (2xx). The list refresh that follows is
// bookkeeping: when it fails, the save is still saved and must not be reported
// as "did not confirm it" — that would ask the user to retype a stored token.
test('a save the server accepted stays saved when the list refresh afterwards fails', async () => {
  const original = globalThis.fetch;
  let gets = 0;
  let puts = 0;
  globalThis.fetch = async (path, init = {}) => {
    if ((init.method || 'GET') === 'GET') {
      gets += 1;
      if (gets === 1) return adminJson(OLD_LIST);
      throw new TypeError('Failed to fetch');
    }
    puts += 1;
    return adminJson({ ok: true });
  };
  const view = await render({ timeoutMs: 40, connectionId: 'hashi6' }, SettingsWithRequests);
  try {
    await view.type(TOKEN);
    await view.submit();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });
    const text = view.document.body.textContent;
    assert.equal(puts, 1, 'the write is attempted exactly once');
    assert.equal(gets, 2, 'the receipt was followed by one refresh attempt');
    assert.match(text, /Saved for this connection/u, 'a server receipt is a save, not an unknown outcome');
    assert.doesNotMatch(text, /did not confirm it/u);
  } finally {
    globalThis.fetch = original;
    await view.close();
  }
});

// A clear the server accepted is a clear. Refreshing the list afterwards is
// bookkeeping: when that read fails the row must still show what the receipt
// confirmed, and the panel must offer a retry for the read alone.
test('a clear the server accepted stays cleared when the list refresh fails', async (t) => {
  let listReads = 0;
  let deletes = 0;
  t.mock.method(globalThis, 'fetch', async (path, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') {
      listReads += 1;
      if (listReads === 1) {
        return Response.json({
          connections: [{ id: 'hashi6', display_name: 'HASHI6', remote_url: HASHI6, admin_token_configured: true }],
        });
      }
      throw new TypeError('fetch failed');
    }
    assert.equal(path, '/api/hashi/connections/hashi6/admin-token');
    if (method === 'DELETE') {
      deletes += 1;
      return Response.json({
        ok: true,
        connections: [{ id: 'hashi6', display_name: 'HASHI6', remote_url: HASHI6, admin_token_configured: false }],
      });
    }
    throw new Error(`unexpected ${method}`);
  });
  const rendered = await render({ connectionId: 'hashi6' }, SettingsWithRequests);
  try {
    const { document } = rendered;
    assert.match(document.body.textContent, /Configured for this connection/u);
    await rendered.click('.system-settings-shared-token-actions button[data-ui-variant="secondary"]');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });

    assert.equal(deletes, 1, 'the clear was accepted exactly once');
    assert.ok(listReads >= 2, 'the panel did try to refresh the list');
    assert.doesNotMatch(document.body.textContent, /Configured for this connection/u,
      'a cleared credential must not keep showing as configured just because the refresh failed');
    assert.match(document.body.textContent, /The change was saved, but refreshing the connection list failed/u,
      'the panel reports the refresh failure separately from the write');
    const retry = document.querySelector('.system-settings-block-retry');
    assert.ok(retry, 'the failed refresh keeps a retry');

    // Retrying reads the list again; it must never repeat the destructive write.
    await act(async () => retry.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
    assert.equal(deletes, 1, 'a retry of the read does not repeat the clear');
  } finally {
    await rendered.close();
  }
});
