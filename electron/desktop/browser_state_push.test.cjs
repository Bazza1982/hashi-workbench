'use strict';
// The Settings page cannot see the browser window, its PIN lock or an Agent
// takeover by itself: the main process must project the controller's real state
// and push it. This test drives the real host with a stand-in controller, so a
// page that only read the snapshot once would be caught.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const componentSourcePath = require.resolve('./component_source.cjs');
const realComponentSource = require('./component_source.cjs');

let controllerOptions = null;
// The stand-in bridge: its running flag is what the controller would flip when
// it starts or stops the bridge on its own.
let bridgeRunning = false;

// Replace only the loader: the component inspection stays real, so the host
// believes the in-tree browser is present exactly like it does in production.
require.cache[componentSourcePath] = {
  id: componentSourcePath,
  filename: componentSourcePath,
  loaded: true,
  exports: {
    ...realComponentSource,
    componentSource: (options = {}) => {
      const inspection = realComponentSource.inspectComponents(options);
      return {
        root: inspection.root,
        status: inspection.status,
        sourceType: inspection.sourceType,
        component: options.component || 'all',
        inspection: realComponentSource.safeComponentDiagnostic(inspection),
        load: () => ({
          createEmbeddedBrowserController: (controller) => {
            controllerOptions = controller;
            return {
              open: async () => {
                // A real window opens on the browser's own PIN screen.
                controller.onStateChange({ browser_open: true, locked: true, tab_count: 0, agent_control_active: false });
                return { ok: true };
              },
              bridgeServer: { status: () => ({ running: bridgeRunning }), instanceId: '' },
              refreshLocale() {},
              dispose: async () => {},
            };
          },
        }),
      };
    },
  },
};

const { createMockElectron } = require('./test_support/mock_electron.cjs');
const { installDesktopFeatures } = require('./host.cjs');
const { browserSnapshotState } = require('./browser_state.cjs');

function installHost(userDataDir, { webRequest = null } = {}) {
  bridgeRunning = false;
  const mock = createMockElectron(userDataDir);
  // A host without a web-request layer (the mock default) cannot refuse a
  // sandbox frame, and the snapshot has to say so.
  if (webRequest) mock.electron.session = { defaultSession: { webRequest } };
  // The host trusts a message only from its own window on its own origin (appOrigin). Make
  // the fixture's trusted event come from that window so the real handler runs.
  mock.trustedEvent.sender = mock.mainWindow.webContents;
  mock.trustedEvent.senderFrame = mock.mainWindow.webContents.mainFrame;
  mock.trustedEvent.senderFrame.url = 'http://127.0.0.1:5173/index.html';
  let stateHandler = null;
  const registerHandler = mock.electron.ipcMain.handle.bind(mock.electron.ipcMain);
  mock.electron.ipcMain.handle = (channel, fn) => {
    if (channel === 'workbench:desktop-state') stateHandler = fn;
    return registerHandler(channel, fn);
  };
  const features = installDesktopFeatures({
    electron: mock.electron,
    getMainWindow: () => mock.mainWindow,
    appOrigin: 'http://127.0.0.1:5173',
    apiOrigin: 'http://127.0.0.1:1',
    iconPath: 'dummy.ico',
  });
  // The renderer reads the snapshot through this handler; the test reads the
  // same one, from a sender the host trusts.
  const snapshot = () => stateHandler(mock.trustedEvent);
  return { mock, features, snapshot };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const pushes = mock => mock.sent.filter(item => item.channel === 'workbench:desktop-state-changed');

test('the controller state is projected verbatim, including the PIN lock', () => {
  const projecting = browserSnapshotState({ browser_open: true, locked: true, tab_count: 2, agent_control_active: false });
  assert.deepEqual(projecting, {
    windowOpen: true,
    locked: true,
    tabCount: 2,
    agentControlActive: false,
    bridgeRunning: false,
  });
  const unlocked = browserSnapshotState(
    { browser_open: true, locked: false, tab_count: 0, agent_control_active: true },
    { running: true }
  );
  assert.deepEqual(unlocked, {
    windowOpen: true,
    locked: false,
    tabCount: 0,
    agentControlActive: true,
    bridgeRunning: true,
  });
  const never = browserSnapshotState(undefined);
  assert.deepEqual(never, {
    windowOpen: false,
    locked: false,
    tabCount: 0,
    agentControlActive: false,
    bridgeRunning: false,
  });
});

test('the PIN state is never claimed before the controller reports it', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-browser-state-'));
  const { mock, features } = installHost(userDataDir);
  try {
    const snapshot = await mock.handlers.get('workbench:desktop-state')(mock.trustedEvent);
    assert.equal(snapshot.browser.opened, false);
    assert.equal(snapshot.browser.locked, null, 'an unread PIN state is "unknown", not "unlocked"');
  } finally {
    features.beforeQuit();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('opening the browser tells the page, and a changed state is pushed while it stays open', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-browser-push-'));
  const { mock, features } = installHost(userDataDir);
  try {
    const opened = await mock.handlers.get('workbench:desktop-browser')(mock.trustedEvent);
    assert.equal(opened.ok, true, JSON.stringify(opened));
    await tick();
    const afterOpen = pushes(mock);
    assert.ok(afterOpen.length >= 1, 'opening the window tells the page instead of waiting for a reload');
    const latest = afterOpen[afterOpen.length - 1].payload;
    assert.equal(latest.browser.opened, true);
    assert.equal(latest.browser.locked, true, 'the window is open but still PIN-locked');

    const report = state => controllerOptions.onStateChange(state);
    const baseline = pushes(mock).length;

    report({ browser_open: true, locked: false, tab_count: 1, agent_control_active: false });
    await tick();
    const afterUnlock = pushes(mock);
    assert.equal(afterUnlock.length, baseline + 1, 'unlocking with the PIN pushes again');
    assert.equal(afterUnlock[afterUnlock.length - 1].payload.browser.locked, false);
    assert.equal(afterUnlock[afterUnlock.length - 1].payload.browser.tabCount, 1);

    // The controller republishes for loading, URL and tab-title changes; those
    // are not Settings state and must not flood the page.
    report({ browser_open: true, locked: false, tab_count: 1, agent_control_active: false });
    await tick();
    assert.equal(pushes(mock).length, baseline + 1, 'an unchanged projection is not pushed twice');

    report({ browser_open: true, locked: false, tab_count: 1, agent_control_active: true });
    await tick();
    const afterTakeover = pushes(mock);
    assert.equal(afterTakeover.length, baseline + 2, 'an Agent takeover pushes too');
    assert.equal(afterTakeover[afterTakeover.length - 1].payload.browser.agentControlActive, true);
  } finally {
    features.beforeQuit();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
  assert.ok(controllerOptions, 'the stand-in controller was created');
});

// Saving the first information source starts the bridge, removing the last one
// stops it: the window, PIN lock, tab count and takeover flag all stand still,
// so a projection that only compared those never told the page.
test('the bridge starting or stopping on its own reaches the page without any other change', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-browser-bridge-'));
  const { mock, features } = installHost(userDataDir);
  try {
    const opened = await mock.handlers.get('workbench:desktop-browser')(mock.trustedEvent);
    assert.equal(opened.ok, true, JSON.stringify(opened));
    await tick();
    const report = state => controllerOptions.onStateChange(state);
    // One unlocked tab, no Agent takeover: identical for the rest of the test.
    const steady = { browser_open: true, locked: false, tab_count: 1, agent_control_active: false };
    report(steady);
    await tick();
    const baseline = pushes(mock).length;
    assert.equal(pushes(mock)[baseline - 1].payload.browser.bridgeRunning, false, 'the bridge starts out stopped');

    bridgeRunning = true;
    report(steady);
    await tick();
    const afterStart = pushes(mock);
    assert.equal(afterStart.length, baseline + 1, 'the bridge starting by itself must reach the page');
    assert.equal(afterStart[afterStart.length - 1].payload.browser.bridgeRunning, true);

    report(steady);
    await tick();
    assert.equal(pushes(mock).length, baseline + 1, 'a republished identical bridge state stays quiet');

    bridgeRunning = false;
    report(steady);
    await tick();
    const afterStop = pushes(mock);
    assert.equal(afterStop.length, baseline + 2, 'the bridge stopping by itself must reach the page');
    assert.equal(afterStop[afterStop.length - 1].payload.browser.bridgeRunning, false);
  } finally {
    features.beforeQuit();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

// The snapshot is what the renderer reads through the preload bridge, so the
// assertion goes through the same IPC handler the page uses.

test('the snapshot says whether the sandbox egress guard is really installed', async () => {
  const bare = installHost(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-guard-none-')));

  assert.equal((await bare.snapshot()).blackboard.sandboxEgressGuard, false, 'no layer, no promise');

  const guarded = installHost(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-guard-on-')), {
    webRequest: { onBeforeRequest: () => {} },
  });
  assert.equal((await guarded.snapshot()).blackboard.sandboxEgressGuard, true, 'the flag comes from the guard installing');
});
