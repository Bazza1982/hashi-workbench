// Mounts the real System Settings panel in a browser so the settings matrix can
// be measured on each entry point (loopback page, LAN page, cached/offline
// view). The props mirror what the server answers per entry: a loopback page
// gets the local control handle, a LAN page has to sign in for the diagnostics
// switch only, and everything else is Workbench-local and must stay editable.
import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { SystemSettingsPanel } from '../../src/features/workbench-shell/SystemSettings.jsx';
import { useAutoUpdateWindow } from '../../src/features/workbench-shell/autoUpdateSettings.js';

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') || 'loopback';
const realAuto = params.get('auto') === 'real';

const token = {
  configured: true,
  source: 'inherited',
  env_locked: false,
  env_name: '',
  masked: '\u2022\u2022\u2022\u20223wgP',
  fingerprint: 'e7244693e454',
  updated_at: '',
  format_warning: '',
  error_code: '',
};

const loopback = mode !== 'lan';
// "readfailed": both token reads ended without an answer. The panel must say so
// and offer a retry, not grey itself out or claim nothing is configured.
const readFailed = mode === 'readfailed';
const diag = {
  // The switch belongs to the page, on every entry: no identity, no sign-in.
  enabled: false,
  remaining_seconds: null,
  can_toggle: true,
  can_read: false,
  logs_url: `${window.location.origin}/api/diag/logs`,
  loading: false,
  saving: false,
  error_code: '',
  setEnabled: async () => ({ ok: true, error: '' }),
};


const settings = {
  // The panel's language follows the entry point: `?lang=zh-CN` renders the
  // same panel a Chinese UI shows, so the copy and type can be measured there.
  language: params.get('lang') || 'en',
  panelId: 'settings-panel',
  variant: 'control-panel',
  refreshMode: 'normal',
  onRefreshModeChange: () => {},
  readOnly: mode === 'offline',
  onRetry: async () => { window.fixture.retried = (window.fixture.retried || 0) + 1; },
  connectionId: 'hashi7',
  connectionScope: 'scope-fingerprint',
  desktop: {
    loading: false, saving: false, enabled: true, preparing: false, ready: true,
    error_code: '', request_error: '', setEnabled: () => {}, reload: async () => {},
  },
  sharedToken: {
    token, loading: false, saving: false, clearing: false,
    request_error: readFailed ? 'settings_request_timeout' : '', verification: null,
    save: async () => ({ ok: true, token }),
    clear: async () => ({ ok: true, inherited: true }),
    refresh: async () => {},
  },
  diag,
  // One HERV3 provider, so the HERV3 block (and the buttons inside its form) is
  // part of what the panel audit measures.
  herProviders: {
    providers: [{
      name: 'fixture-provider',
      engine: 'openai',
      base_url: 'http://127.0.0.1:18080/v1',
      models: ['fixture-model'],
      default_reasoning: 'medium',
      efforts: ['low', 'medium'],
      secret_configured: true,
      reasoning_style: 'openai_effort',
      status: 'stable',
    }],
    loading: false, saving: false, deleting: '', testing: '', testResult: null,
    notice: '', connectionKey: 'fixture-key', requestError: '',
    clearNotice: () => {}, clearTestResult: () => {},
    save: async () => ({ ok: true }),
    remove: async () => ({ ok: true }),
    test: async () => ({ ok: true }),
    clearSecret: async () => ({ ok: true }),
    refresh: async () => {},
  },
  connectionAdminTokens: {
    connections: readFailed
      ? []
      : [{ id: 'hashi7', remote_url: 'http://127.0.0.1:18806', admin_token_configured: true }],
    loading: false, saving: false, clearing: false,
    request_error: readFailed ? 'settings_request_timeout' : '',
    save: async () => ({ ok: true }), clear: async () => ({ ok: true }), refresh: async () => {},
  },
  autoUpdate: {
    loading: false, saving: false, enabled: true, start: '0900', end: '1700', request_error: '',
    save: async () => ({ ok: true }), refresh: async () => {},
  },
};

function Fixture() {
  useEffect(() => { window.fixture.ready = true; }, []);
  return React.createElement(SystemSettingsPanel, settings);
}

// `?auto=real` swaps the fixed automatic-upgrade stub for the product's own
// hook, so the window fields talk to the real route (a save round trip).
function LiveAutoFixture() {
  useEffect(() => { window.fixture.ready = true; }, []);
  const autoUpdate = useAutoUpdateWindow({ enabled: true });
  return React.createElement(SystemSettingsPanel, { ...settings, autoUpdate });
}

window.fixture = window.fixture || {};
createRoot(document.getElementById('root')).render(
  React.createElement(realAuto ? LiveAutoFixture : Fixture),
);
