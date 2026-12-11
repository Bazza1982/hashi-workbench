'use strict';
// The published Agent bridge descriptor is the only thing that points an Agent
// at this desktop's browser. It must never survive a run that no longer owns the
// bridge, and the desktop must report the bridge state it really has so the
// Settings page stops claiming the browser is unavailable.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createMockElectron } = require('./test_support/mock_electron.cjs');
const { installDesktopFeatures } = require('./host.cjs');
const descriptor = require('./browser_descriptor.cjs');
const { EmbeddedBrowserBridgeServer } = require('./browser/embedded_browser_bridge_server.js');

function tempBridge() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-bridge-'));
  const bridgeDirectory = path.join(root, 'browser-bridge');
  fs.mkdirSync(bridgeDirectory, { recursive: true });
  return { root, bridgeDirectory, file: descriptor.descriptorPath(bridgeDirectory) };
}

function liveBridgeDescriptor(bridgeDirectory, overrides = {}) {
  const payload = {
    schema_version: 1,
    backend: 'workbench_embedded',
    enabled: true,
    transport: 'windows_named_pipe_jsonl',
    endpoint: '\\\\.\\pipe\\wb-descriptor-test',
    auth_file: path.join(bridgeDirectory, 'agent-bridge.key'),
    instance_id: 'bridge-instance',
    state_directory: bridgeDirectory,
    pid: process.pid,
    ...overrides,
  };
  fs.writeFileSync(descriptor.bridgeDescriptorPath(bridgeDirectory), JSON.stringify(payload, null, 2));
  return payload;
}

function readPublished(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

test('publishing names the bound HASHI instance and keeps the live bridge fields', () => {
  const bridge = tempBridge();
  try {
    liveBridgeDescriptor(bridge.bridgeDirectory);
    const result = descriptor.publishDescriptor({ bridgeDirectory: bridge.bridgeDirectory, instanceId: 'HASHI6' });
    assert.equal(result.published, true, JSON.stringify(result));
    assert.equal(result.enabled, true);
    const published = readPublished(bridge.file);
    assert.equal(published.hashi_instance_id, 'HASHI6');
    assert.equal(published.schema_version, 1);
    assert.equal(published.instance_id, 'bridge-instance');
    assert.equal(published.endpoint, '\\\\.\\pipe\\wb-descriptor-test');
  } finally {
    fs.rmSync(bridge.root, { recursive: true, force: true });
  }
});

test('a bridge descriptor owned by another process is never published', () => {
  const bridge = tempBridge();
  try {
    liveBridgeDescriptor(bridge.bridgeDirectory, { pid: process.pid + 1 });
    const result = descriptor.publishDescriptor({ bridgeDirectory: bridge.bridgeDirectory, instanceId: 'HASHI6' });
    assert.equal(result.published, false);
    assert.equal(result.reason, 'bridge_descriptor_stale');
    assert.equal(fs.existsSync(bridge.file), false, 'a stale bridge must not leave a usable descriptor behind');
  } finally {
    fs.rmSync(bridge.root, { recursive: true, force: true });
  }
});

test('a switched-off bridge is published as switched off, not hidden', () => {
  const bridge = tempBridge();
  try {
    liveBridgeDescriptor(bridge.bridgeDirectory, { enabled: false });
    const result = descriptor.publishDescriptor({ bridgeDirectory: bridge.bridgeDirectory, instanceId: 'HASHI6' });
    assert.equal(result.published, true);
    assert.equal(result.enabled, false);
    assert.equal(readPublished(bridge.file).enabled, false);
  } finally {
    fs.rmSync(bridge.root, { recursive: true, force: true });
  }
});

test('nothing is published before this run has a bridge', () => {
  const bridge = tempBridge();
  try {
    const result = descriptor.publishDescriptor({ bridgeDirectory: bridge.bridgeDirectory, instanceId: 'HASHI6' });
    assert.equal(result.published, false);
    assert.equal(result.reason, 'bridge_descriptor_absent');
    assert.equal(fs.existsSync(bridge.file), false);
  } finally {
    fs.rmSync(bridge.root, { recursive: true, force: true });
  }
});

test('clearing removes the descriptor and reports its absence afterwards', () => {
  const bridge = tempBridge();
  try {
    liveBridgeDescriptor(bridge.bridgeDirectory);
    descriptor.publishDescriptor({ bridgeDirectory: bridge.bridgeDirectory, instanceId: 'HASHI6' });
    assert.equal(descriptor.clearDescriptor(bridge.file).cleared, true);
    assert.equal(fs.existsSync(bridge.file), false);
    const second = descriptor.clearDescriptor(bridge.file);
    assert.equal(second.cleared, false);
    assert.equal(second.reason, 'absent');
  } finally {
    fs.rmSync(bridge.root, { recursive: true, force: true });
  }
});

function installHost(userDataDir) {
  const mock = createMockElectron(userDataDir);
  const features = installDesktopFeatures({
    electron: mock.electron,
    getMainWindow: () => mock.mainWindow,
    appOrigin: 'http://127.0.0.1:5173',
    // Unreachable on purpose: the desktop state must be honest while offline.
    apiOrigin: 'http://127.0.0.1:1',
    iconPath: 'dummy.ico',
  });
  return { mock, features };
}

test('starting the desktop removes the descriptor an earlier run left behind', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-host-'));
  const staleBridgeDirectory = path.join(userDataDir, 'desktop', 'browser-bridge');
  fs.mkdirSync(staleBridgeDirectory, { recursive: true });
  const staleFile = path.join(staleBridgeDirectory, 'workbench-agent-bridge.json');
  fs.writeFileSync(staleFile, JSON.stringify({ enabled: true, pid: 999999, hashi_instance_id: 'HASHI9' }));
  const { mock, features } = installHost(userDataDir);
  try {
    assert.equal(fs.existsSync(staleFile), false, 'an Agent must not inherit the previous run descriptor');
    const snapshot = await mock.handlers.get('workbench:desktop-state')(mock.trustedEvent);
    assert.equal(snapshot.browser.available, true, JSON.stringify(snapshot.components));
    assert.equal(snapshot.browser.opened, false);
    assert.equal(snapshot.browser.loaded, false);
    assert.equal(snapshot.browser.agentControlConfigured, false);
    assert.equal(snapshot.browser.agentControlActive, false);
    assert.equal(snapshot.browser.bridgeRunning, false);
    assert.equal(snapshot.browser.descriptorPublished, false);
    assert.equal(snapshot.browser.reasonCode, 'ready');
  } finally {
    features.beforeQuit();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('leaving an instance stops the descriptor from naming it', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-host-'));
  const { mock, features } = installHost(userDataDir);
  const context = (id) => ({
    connection_id: id,
    remote_url: 'http://127.0.0.1:1',
    authorization_namespace: id,
    connection_epoch: 1,
    authenticated_instance_id: 'HASHI6',
    agent_id: 'may',
    session_id: 'ses',
    context_generation: 1,
    language: 'en',
  });
  try {
    await mock.handlers.get('workbench:desktop-context')(mock.trustedEvent, context('first'));
    const publishedFile = path.join(userDataDir, 'desktop', 'browser-bridge', 'workbench-agent-bridge.json');
    fs.mkdirSync(path.dirname(publishedFile), { recursive: true });
    fs.writeFileSync(publishedFile, JSON.stringify({ enabled: true, pid: process.pid, hashi_instance_id: 'HASHI6' }));
    await mock.handlers.get('workbench:desktop-context')(mock.trustedEvent, context('second'));
    assert.equal(fs.existsSync(publishedFile), false, 'the old connection must not keep an Agent pointed at this desktop');
    const snapshot = await mock.handlers.get('workbench:desktop-state')(mock.trustedEvent);
    assert.equal(snapshot.browser.descriptorPublished, false);
  } finally {
    features.beforeQuit();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

// A bridge that has stopped is not a bridge that is serving. Stopping the real
// server rewrites its descriptor with `enabled:false`, and the host still
// publishes that copy (it only asks whether the file was written), so the
// Settings page must read the server's own running flag instead of the file.
test('a stopped bridge keeps a published descriptor, and that descriptor says enabled:false', async () => {
  const bridge = tempBridge();
  const server = new EmbeddedBrowserBridgeServer({
    stateDirectory: bridge.root,
    bridgeDirectory: bridge.bridgeDirectory,
    execute: async () => ({ ok: true }),
    logger: { warn() {}, log() {}, error() {} },
  });
  try {
    await server.start();
    assert.equal(server.status().running, true);
    const live = descriptor.publishDescriptor({ bridgeDirectory: bridge.bridgeDirectory, instanceId: 'HASHI6' });
    assert.equal(live.published, true, JSON.stringify(live));
    assert.equal(live.enabled, true);
    assert.equal(readPublished(bridge.file).enabled, true);

    await server.stop();
    assert.equal(server.status().running, false);
    const stopped = descriptor.publishDescriptor({ bridgeDirectory: bridge.bridgeDirectory, instanceId: 'HASHI6' });
    assert.equal(stopped.published, true, JSON.stringify(stopped));
    assert.equal(stopped.enabled, false, 'a stopped bridge must publish as switched off');
    const published = readPublished(bridge.file);
    assert.equal(published.enabled, false);
    assert.equal(published.hashi_instance_id, 'HASHI6', 'the descriptor still names the bound instance');
  } finally {
    await server.stop().catch(() => {});
    fs.rmSync(bridge.root, { recursive: true, force: true });
  }
});