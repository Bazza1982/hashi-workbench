import assert from 'node:assert/strict';
import test from 'node:test';

import { BROWSER_BRIDGE_STATUS, browserPageStatus, BROWSER_PAGE_STATUS } from './browserPageStatus.js';
import { simpleSettingsText } from './simpleSettingsText.js';

const LOCALES = ['en', 'ja', 'zh-CN', 'zh-TW'];
const STATUS_KEYS = [
  BROWSER_PAGE_STATUS.UNAVAILABLE,
  BROWSER_PAGE_STATUS.WINDOW_NOT_OPEN,
  BROWSER_PAGE_STATUS.AGENT_NOT_OPEN,
  BROWSER_PAGE_STATUS.AGENT_NEEDS_WORKER,
  BROWSER_PAGE_STATUS.AGENT_LOCKED,
  BROWSER_PAGE_STATUS.AGENT_NO_TABS,
  BROWSER_PAGE_STATUS.AGENT_READY,
  BROWSER_PAGE_STATUS.AGENT_ACTIVE,
];

test('the browser page reports the desktop host state instead of a blanket unavailable', () => {
  const cases = [
    {
      name: 'no desktop projection at all',
      desktop: null,
      expected: { available: false, opened: false, window: 'workbench_unavailable', agent: 'workbench_unavailable', action: '', bridge: 'on-demand' },
    },
    {
      name: 'browser components unavailable',
      desktop: { browser: { available: false, opened: false, agentControlConfigured: true, reasonCode: 'browser_tree_missing' } },
      expected: { available: false, opened: false, window: 'workbench_unavailable', agent: 'workbench_unavailable', action: '', bridge: 'on-demand' },
    },
    {
      name: 'worker configured but the browser window is closed',
      desktop: { browser: { available: true, opened: false, agentControlConfigured: true } },
      expected: { available: true, opened: false, window: 'workbench_browser_not_open', agent: 'workbench_browser_agent_not_open', action: 'open-browser', bridge: 'on-demand' },
    },
    {
      name: 'browser ready but the local Worker is missing',
      desktop: { browser: { available: true, opened: true, agentControlConfigured: false }, worker: { validationReason: 'Python executable not found.' } },
      expected: { available: true, opened: true, window: 'workbench_device_ready', agent: 'workbench_browser_agent_needs_worker', action: 'configure-worker', detail: 'Python executable not found.', bridge: 'on-demand' },
    },
    {
      name: 'a closed browser still reports the missing Worker first',
      desktop: { browser: { available: true, opened: false, agentControlConfigured: false } },
      expected: { available: true, opened: false, window: 'workbench_browser_not_open', agent: 'workbench_browser_agent_needs_worker', action: 'configure-worker', bridge: 'on-demand' },
    },
    {
      name: 'the window is open but the PIN lock is still on',
      desktop: { browser: { available: true, opened: true, locked: true, tabCount: 1, agentControlConfigured: true } },
      expected: { available: true, opened: true, window: 'workbench_device_ready', agent: 'workbench_browser_agent_locked', action: '', bridge: 'on-demand' },
    },
    {
      name: 'unlocked, but nothing is open to take over',
      desktop: { browser: { available: true, opened: true, locked: false, tabCount: 0, agentControlConfigured: true } },
      expected: { available: true, opened: true, window: 'workbench_device_ready', agent: 'workbench_browser_agent_no_tabs', action: '', bridge: 'on-demand' },
    },
    {
      name: 'unlocked with a tab and a configured Worker',
      desktop: { browser: { available: true, opened: true, locked: false, tabCount: 2, agentControlConfigured: true } },
      expected: { available: true, opened: true, window: 'workbench_device_ready', agent: 'workbench_browser_agent_ready', action: '', bridge: 'on-demand' },
    },
    {
      name: 'an unreported PIN state is not reported as locked',
      desktop: { browser: { available: true, opened: true, tabCount: 1, agentControlConfigured: true } },
      expected: { available: true, opened: true, window: 'workbench_device_ready', agent: 'workbench_browser_agent_ready', action: '', bridge: 'on-demand' },
    },
    {
      // A stopped bridge rewrites its descriptor with `enabled:false` and the
      // host still publishes that copy: a descriptor on disk is not a bridge
      // that is serving requests.
      name: 'a descriptor left behind by a stopped bridge is not a running bridge',
      desktop: {
        browser: {
          available: true, opened: true, locked: false, tabCount: 1,
          agentControlConfigured: true, agentControlActive: false,
          bridgeRunning: false, descriptorPublished: true,
        },
      },
      expected: { available: true, opened: true, window: 'workbench_device_ready', agent: 'workbench_browser_agent_ready', action: '', bridge: 'on-demand' },
    },
    {
      name: 'an Agent is holding a tab',
      desktop: {
        browser: {
          available: true, opened: true, locked: false, tabCount: 1,
          agentControlConfigured: true, agentControlActive: true,
          bridgeRunning: true, descriptorPublished: true,
        },
      },
      expected: { available: true, opened: true, window: 'workbench_device_ready', agent: 'workbench_browser_agent_active', action: '', bridge: 'running' },
    },
  ];

  for (const item of cases) {
    const status = browserPageStatus(item.desktop);
    assert.equal(status.available, item.expected.available, item.name);
    assert.equal(status.opened, item.expected.opened, item.name);
    assert.equal(status.windowStatus, item.expected.window, item.name);
    assert.equal(status.agentStatus, item.expected.agent, item.name);
    assert.equal(status.action, item.expected.action, item.name);
    assert.equal(
      status.bridgeStatus,
      item.expected.bridge === 'running' ? BROWSER_BRIDGE_STATUS.RUNNING : BROWSER_BRIDGE_STATUS.ON_DEMAND,
      item.name + ': the bridge is only "running" once an Agent has actually taken over',
    );
    if ('detail' in item.expected) assert.equal(status.detail, item.expected.detail, item.name);
    if (item.expected.available) {
      assert.notEqual(status.agentStatus, BROWSER_PAGE_STATUS.UNAVAILABLE, item.name + ': a usable browser is never "temporarily unavailable"');
    }
  }
});

test('a running bridge is not claimed before it runs', () => {
  const ready = browserPageStatus({
    browser: { available: true, opened: true, locked: false, tabCount: 1, agentControlConfigured: true, bridgeRunning: false },
  });
  assert.equal(ready.agentStatus, BROWSER_PAGE_STATUS.AGENT_READY);
  assert.equal(ready.bridgeStatus, BROWSER_BRIDGE_STATUS.ON_DEMAND);
  const running = browserPageStatus({
    browser: { available: true, opened: true, locked: false, tabCount: 1, agentControlConfigured: true, bridgeRunning: true },
  });
  assert.equal(running.bridgeStatus, BROWSER_BRIDGE_STATUS.RUNNING);
  // Stopping the bridge leaves its descriptor on disk (rewritten with
  // `enabled:false`, and republished by the host), so file presence alone
  // must not keep the row on "running".
  const stopped = browserPageStatus({
    browser: {
      available: true, opened: true, locked: false, tabCount: 1, agentControlConfigured: true,
      bridgeRunning: false, descriptorPublished: true,
    },
  });
  assert.equal(stopped.bridgeStatus, BROWSER_BRIDGE_STATUS.ON_DEMAND);
});

test('every browser page status has copy in all four locales', () => {
  const bridgeKeys = [BROWSER_BRIDGE_STATUS.ON_DEMAND, BROWSER_BRIDGE_STATUS.RUNNING];
  for (const locale of LOCALES) {
    const copy = simpleSettingsText(locale);
    const seen = new Set();
    for (const key of [...STATUS_KEYS, ...bridgeKeys]) {
      const text = copy.t(key);
      assert.notEqual(text, key, `${locale} is missing copy for ${key}`);
      assert.ok(text.trim().length > 0, `${locale}.${key} is empty`);
      assert.ok(!seen.has(text), `${locale}.${key} duplicates another status sentence`);
      seen.add(text);
    }
    assert.notEqual(
      copy.t(BROWSER_PAGE_STATUS.AGENT_READY),
      copy.t(BROWSER_PAGE_STATUS.UNAVAILABLE),
      `${locale} must not describe a ready Agent bridge as unavailable`,
    );
    assert.notEqual(copy.t('browser_settings_bridge'), 'browser_settings_bridge', `${locale} is missing the bridge row label`);
  }
});