'use strict';
// Desktop-local actions the Settings page now offers: a test notification and
// the Windows Live Captions settings page. The host must refuse honestly where
// the system cannot do it, instead of reporting success or opening nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createMockElectron } = require('./test_support/mock_electron.cjs');
const { installDesktopFeatures } = require('./host.cjs');

function installHost(userDataDir, platform) {
  const mock = createMockElectron(userDataDir);
  const features = installDesktopFeatures({
    electron: mock.electron,
    getMainWindow: () => mock.mainWindow,
    appOrigin: 'http://127.0.0.1:5173',
    apiOrigin: 'http://127.0.0.1:1',
    iconPath: 'dummy.ico',
    platform,
  });
  const call = (channel, payload) => mock.handlers.get(channel)(mock.trustedEvent, payload);
  return { mock, features, call };
}

function withHost(platform, run) {
  return async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-local-'));
    const host = installHost(userDataDir, platform);
    try {
      await run(host);
    } finally {
      host.features.beforeQuit();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  };
}

test('the notification switch is the master switch for a test notification',
  withHost('win32', async ({ mock, call }) => {
    mock.setNotificationSupported(true);

    const off = await call('workbench:desktop-preferences', { notifications: false });
    assert.equal(off.ok, true);
    assert.equal(off.preferences.notifications, false, 'the switch is stored as given');

    const refused = await call('workbench:desktop-action', 'test-notification');
    assert.equal(refused.ok, false);
    assert.equal(refused.error_code, 'desktop_notifications_disabled',
      'an explicit test is not sent while notifications are switched off');
    assert.deepEqual(mock.notifications, []);

    const on = await call('workbench:desktop-preferences', { notifications: true });
    assert.equal(on.preferences.notifications, true);

    const sent = await call('workbench:desktop-action', 'test-notification');
    assert.equal(sent.ok, true);
    assert.equal(mock.notifications.length, 1, 'exactly one notification is shown');
    assert.match(mock.notifications[0].body, /notifications are working/i,
      'the test says what it proves, in the app language');
  }));

test('a system without notification support says so instead of pretending',
  withHost('win32', async ({ mock, call }) => {
    mock.setNotificationSupported(false);
    const result = await call('workbench:desktop-action', 'test-notification');
    assert.equal(result.ok, false);
    assert.equal(result.error_code, 'desktop_notification_unsupported');
    assert.deepEqual(mock.notifications, []);
  }));

test('the resident tray is not something the renderer can switch off',
  withHost('win32', async ({ call }) => {
    const result = await call('workbench:desktop-preferences', { keepRunning: false });
    assert.equal(result.ok, true);
    assert.equal(result.preferences.keepRunning, true,
      'the host keeps Workbench resident whatever the renderer asks for');

    const snapshot = await call('workbench:desktop-state');
    assert.equal(snapshot.preferences.keepRunning, true,
      'the snapshot the page reads reports the same policy, so the status row cannot contradict the host');

    // The refusal is specific to keepRunning: other preferences still travel,
    // otherwise the page would look wired while ignoring every input.
    const notifications = await call('workbench:desktop-preferences', { notifications: false });
    assert.equal(notifications.preferences.notifications, false, 'other preferences are still applied');
    assert.equal(notifications.preferences.keepRunning, true, 'and the tray policy still holds');
  }));

test('Windows Live Captions opens the Windows caption settings',
  withHost('win32', async ({ mock, call }) => {
    const snapshot = await call('workbench:desktop-state');
    assert.equal(snapshot.platform, 'win32', 'the page needs the platform to offer this at all');

    const result = await call('workbench:desktop-action', 'open-captions');
    assert.equal(result.ok, true);
    assert.deepEqual(mock.openedExternal, ['ms-settings:easeofaccess-closedcaptioning']);
  }));

test('another platform answers with a reason instead of opening a missing page',
  withHost('darwin', async ({ mock, call }) => {
    const snapshot = await call('workbench:desktop-state');
    assert.equal(snapshot.platform, 'darwin');

    const result = await call('workbench:desktop-action', 'open-captions');
    assert.equal(result.ok, false);
    assert.equal(result.error_code, 'desktop_captions_unavailable');
    assert.equal(result.reason_code, 'darwin', 'the reason names the platform it found');
    assert.deepEqual(mock.openedExternal, []);
  }));

test('an unknown desktop action is still rejected', withHost('win32', async ({ call }) => {
  const result = await call('workbench:desktop-action', 'not-a-real-action');
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'desktop_action_unsupported');
}));
