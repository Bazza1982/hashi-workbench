// The System Settings panel must let an operator edit every setting, at every
// entry point, and never look "locked" without saying why. These tests render
// the real panel (not a stub) because the defect they guard against was a
// single missing prop between SystemSettings and its panel: the drawer threw
// while rendering, so every control on it was unreachable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { getSystemSettingsText } from './systemSettingsText.js';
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

const { SystemSettingsPanel } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { SystemSettingsPanel } from './SystemSettings.jsx';",
});

function tokenState(overrides = {}) {
  return {
    configured: true,
    source: 'inherited',
    env_locked: false,
    env_name: '',
    masked: '\u2022\u2022\u2022\u20223wgP',
    fingerprint: 'e7244693e454',
    updated_at: '',
    format_warning: '',
    error_code: '',
    ...overrides,
  };
}

function props(overrides = {}) {
  const saves = [];
  const clears = [];
  const value = {
    language: 'en',
    panelId: 'settings-panel',
    refreshMode: 'normal',
    onRefreshModeChange: () => {},
    readOnly: false,
    connectionId: 'hashi7',
    connectionScope: 'scope-fingerprint',
    desktop: {
      loading: false, saving: false, enabled: true, preparing: false, ready: true,
      error_code: '', request_error: '', setEnabled: () => {}, reload: async () => {},
    },
    sharedToken: {
      token: tokenState(),
      loading: false, saving: false, clearing: false, request_error: '', verification: null,
      save: async (draft) => { saves.push(draft); return { ok: true, token: tokenState({ source: 'workbench' }) }; },
      clear: async () => { clears.push('clear'); return { ok: true, inherited: true }; },
      refresh: async () => {},
    },
    diag: {
      enabled: false, remaining_seconds: null, can_toggle: true,
      operator: {
        authenticated: true, method: 'access', subject: 'ops', email: 'ops@example.test',
        local_control: false, login_available: false, reason: '',
      },
      local_control: null,
      access: {
        current_origin: 'http://127.0.0.1:5185', lan_candidates: [], lan_sign_in_url: '',
        current_origin_can_read_logs: true, logs_path: '/api/diag/logs',
      },
      loading: false, saving: false, request_error: '', setEnabled: () => {}, login: null,
      reload: async () => {},
    },
    herProviders: {
      connectionKey: 'hashi7', providers: [], engines: [], reasoningStyles: [], statuses: [],
      loading: false, saving: false, testing: false, deleting: '', requestError: '', notice: '',
      testResult: null, refresh: async () => {}, save: async () => ({ ok: true }),
      test: async () => ({ ok: true }), remove: async () => ({ ok: true }),
      clearSecret: async () => ({ ok: true }), clearTestResult: () => {}, clearNotice: () => {},
    },
    connectionAdminTokens: {
      connections: [{ id: 'hashi7', remote_url: 'http://127.0.0.1:18806', admin_token_configured: false }],
      loading: false, saving: false, clearing: false, request_error: '',
      save: async () => ({ ok: true }), clear: async () => ({ ok: true }), refresh: async () => {},
    },
    autoUpdate: {
      loading: false, saving: false, enabled: true, start: '0900', end: '1700', request_error: '',
      save: async () => ({ ok: true }), refresh: async () => {},
    },
    saves,
    clears,
    ...overrides,
  };
  return value;
}

async function render(panelProps) {
  const host = bootstrap.window.document.createElement('div');
  bootstrap.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(SystemSettingsPanel, panelProps)); });
  return {
    host,
    async cleanup() {
      await act(async () => { root.unmount(); });
      host.remove();
    },
  };
}

const byId = (host, id) => host.querySelector(`#${id}`);
const buttonByText = (host, pattern) => Array.from(host.querySelectorAll('button'))
  .find((button) => pattern.test(button.textContent || ''));

test('the panel renders and every setting is editable for an inherited token', async () => {
  const view = await render(props());
  try {
    const text = getSystemSettingsText('en');
    assert.ok(byId(view.host, 'settings-panel-refresh-mode'), 'the refresh mode select renders');
    assert.equal(byId(view.host, 'settings-panel-refresh-mode').disabled, false);
    assert.equal(byId(view.host, 'system-settings-shared-token-input').disabled, false,
      'an inherited token can be overridden from this page');
    const clear = buttonByText(view.host, new RegExp(text.sharedTokenClear, 'u'));
    assert.ok(clear, 'the Clear button is present');
    assert.equal(clear.disabled, false, 'Clear is offered for an inherited credential');
    const adminInput = byId(view.host, 'system-settings-admin-token-input');
    assert.ok(adminInput, 'the instance admin token field renders');
    assert.equal(adminInput.disabled, false);
    assert.equal(byId(view.host, 'system-settings-auto-start').disabled, false);
  } finally {
    await view.cleanup();
  }
});

test('a cached (offline or signed-out) view explains itself and still saves local settings', async () => {
  let retries = 0;
  const view = await render(props({ readOnly: true, onRetry: async () => { retries += 1; } }));
  try {
    const text = getSystemSettingsText('en');
    const notice = view.host.querySelector('.system-settings-readonly-notice');
    assert.ok(notice, 'the reason is shown instead of a silent grey page');
    assert.match(notice.textContent, new RegExp(text.settingsReadOnlyNotice.slice(0, 24).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
    const retry = buttonByText(view.host, new RegExp(text.settingsRetry, 'u'));
    assert.ok(retry, 'a retry control is offered');
    await act(async () => { retry.dispatchEvent(new bootstrap.window.MouseEvent('click', { bubbles: true })); });
    assert.equal(retries, 1);
    assert.equal(byId(view.host, 'settings-panel-refresh-mode').disabled, false,
      'refresh mode belongs to Workbench and stays editable');
    assert.equal(byId(view.host, 'system-settings-shared-token-input').disabled, false,
      'saving the token is a local write and stays possible');
    assert.equal(byId(view.host, 'system-settings-auto-start').disabled, false);
  } finally {
    await view.cleanup();
  }
});

test('a real environment lock blocks saving and names the variable', async () => {
  const base = props();
  const view = await render(props({
    sharedToken: {
      ...base.sharedToken,
      token: tokenState({ source: 'environment', env_locked: true, env_name: 'HASHI_REMOTE_SHARED_TOKEN' }),
    },
  }));
  try {
    assert.equal(byId(view.host, 'system-settings-shared-token-input').disabled, true);
    const text = getSystemSettingsText('en');
    const clear = buttonByText(view.host, new RegExp(text.sharedTokenClear, 'u'));
    assert.equal(clear.disabled, true, 'the environment outranks this page');
    assert.match(view.host.textContent, /HASHI_REMOTE_SHARED_TOKEN/u,
      'the panel says which variable is in force');
  } finally {
    await view.cleanup();
  }
});

test('clearing an inherited token reports what applies next, not "already saved"', async () => {
  const base = props();
  const view = await render(base);
  try {
    const text = getSystemSettingsText('en');
    const clear = buttonByText(view.host, new RegExp(text.sharedTokenClear, 'u'));
    await act(async () => { clear.dispatchEvent(new bootstrap.window.MouseEvent('click', { bubbles: true })); });
    assert.deepEqual(base.clears, ['clear']);
    assert.match(view.host.textContent, new RegExp(text.sharedTokenClearedInherited.slice(0, 20), 'u'));
  } finally {
    await view.cleanup();
  }
});

test('the settings page owns the call configuration entry once header buttons start directly', async () => {
  const opened = [];
  const withEntry = await render(props({ onOpenCallSettings: (entrypoint) => opened.push(entrypoint) }));
  try {
    const text = getSystemSettingsText('en');
    const click = async (entrypoint) => {
      const button = withEntry.host.querySelector(`[data-testid="call-settings-${entrypoint}"]`);
      assert.ok(button, `a ${entrypoint} settings entry renders`);
      await act(async () => { button.dispatchEvent(new bootstrap.window.MouseEvent('click', { bubbles: true })); });
    };
    await click('phone');
    await click('translate');
    await click('call');
    assert.deepEqual(opened, ['phone', 'translate', 'call'],
      'each entry opens its own setup panel from the settings page');
    assert.match(withEntry.host.textContent, new RegExp(text.callSettingsTitle, 'u'));
  } finally {
    await withEntry.cleanup();
  }

  const withoutEntry = await render(props());
  try {
    assert.equal(withoutEntry.host.querySelector('[data-testid^="call-settings-"]'), null,
      'the entry only appears when the page can open the setup panel');
  } finally {
    await withoutEntry.cleanup();
  }
});

// The report was a screenshot of a Chinese panel: the Agent-group block was
// still English while everything around it was Chinese, and the block itself
// rendered at the browser's default type because it had no rules behind it.
// These two cases lock the copy: one asserts what the Chinese panel *says*, the
// other asserts no language silently falls back to English for the group block.
test('the Chinese panel carries Chinese copy in every block, including Agent groups', async () => {
  const view = await render(props({ language: 'zh-CN' }));
  try {
    const body = view.host.textContent || '';
    assert.match(body, /智能体分组来源/u);
    assert.match(body, /一次性分组同步/u);
    assert.match(body, /立即同步/u);
    assert.doesNotMatch(body,
      /Agent group source|One-shot group sync|Sync now|Groups are stored|Where the Agent roster/u);
    // Two or more Latin words in a row would be an English sentence nobody
    // translated. Product names keep their spelling inside a Chinese sentence.
    const runs = [...body.matchAll(/[A-Za-z][A-Za-z'’.-]*(?:[ \t]+[A-Za-z][A-Za-z'’.-]*)+/gu)]
      .map((match) => match[0].trim())
      .filter((run) => !/^HASHI (?:Remote|secrets)$/u.test(run));
    assert.deepEqual(runs, [], 'no English sentence is left in the Chinese panel');
  } finally {
    await view.cleanup();
  }
});

test('both Chinese tables translate every key, including the group block', () => {
  const en = getSystemSettingsText('en');
  for (const language of ['zh-CN', 'zh-TW']) {
    const table = getSystemSettingsText(language);
    const missing = Object.keys(en).filter((key) => typeof table[key] !== 'string' || table[key] === '');
    assert.deepEqual(missing, [], `${language} falls back to English for: ${missing.join(', ')}`);
    for (const key of Object.keys(en).filter((name) => name.startsWith('group'))) {
      assert.match(table[key], /[\u4e00-\u9fff]/u, `${language}.${key} is translated`);
    }
  }
});

test('hubManaged mode hides Remote Desktop Access switch while standalone keeps it intact', async () => {
  const text = getSystemSettingsText('en');
  const standalone = await render(props({ hubManaged: false }));
  try {
    assert.ok(
      standalone.host.querySelector(`input[role="switch"][aria-label="${text.desktopAccess}"]`),
      'standalone shows Remote Desktop Access switch',
    );
  } finally {
    await standalone.cleanup();
  }

  const managed = await render(props({ hubManaged: true }));
  try {
    assert.equal(
      managed.host.querySelector(`input[role="switch"][aria-label="${text.desktopAccess}"]`),
      null,
      'hubManaged hides Remote Desktop Access switch',
    );
  } finally {
    await managed.cleanup();
  }
});
