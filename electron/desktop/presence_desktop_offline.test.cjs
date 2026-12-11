'use strict';
// F128: saving a locally validated Browser Worker configuration must not need a
// live HASHI connection. Focused mock-electron coverage; no real window or API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { installDesktopFeatures } = require('./host.cjs');

function supportedPython() {
  const candidates = [process.env.HASHI_TEST_PYTHON, 'python', 'python3'].filter(Boolean);
  for (const candidate of candidates) {
    try {
      // The desktop Worker validation needs a real executable file, not a PATH alias.
      return execFileSync(candidate, ['-c', 'import sys; assert sys.version_info[0] == 3 and sys.version_info[1] in (11, 12, 13, 14); print(sys.executable)'], {
        encoding: 'utf8', timeout: 5000, windowsHide: true,
      }).trim();
    } catch {}
  }
  return '';
}

const { createMockElectron } = require('./test_support/mock_electron.cjs');

function workerTree({ instanceId }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-worker-'));
  const tools = path.join(root, 'tools');
  const home = path.join(root, 'home');
  fs.mkdirSync(tools, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(tools, 'device_control_worker.py'), '# worker\n');
  fs.writeFileSync(path.join(tools, 'embedded_browser_bridge.py'), '# bridge\n');
  fs.writeFileSync(path.join(home, 'agents.json'), JSON.stringify({ global: { instance_id: instanceId } }));
  return { root, home, python: '' };
}

async function withHost({ context }, run) {
  const python = supportedPython();
  if (!python) return;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-host-'));
  const tree = workerTree({ instanceId: 'HASHI6' });
  tree.python = python;
  const mock = createMockElectron(userDataDir);
  const selections = [tree.python, tree.root, tree.home];
  mock.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selections.shift()] });
  const features = installDesktopFeatures({
    electron: mock.electron,
    getMainWindow: () => mock.mainWindow,
    appOrigin: 'http://127.0.0.1:5173',
    // Unreachable on purpose: saving is local and must not call HASHI.
    apiOrigin: 'http://127.0.0.1:1',
    iconPath: 'dummy.ico',
  });
  try {
    await mock.handlers.get('workbench:desktop-context')(mock.trustedEvent, context);
    await run({ mock, features, settingsFile: path.join(userDataDir, 'desktop', 'preferences.json'), tree });
  } finally {
    features.beforeQuit();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(tree.root, { recursive: true, force: true });
  }
}

test('F128: an offline desktop still saves a locally valid Worker configuration', { skip: !supportedPython() && 'no supported local Python' }, async () => {
  await withHost({ context: {} }, async ({ mock, settingsFile, tree }) => {
    const result = await mock.handlers.get('workbench:desktop-action')(mock.trustedEvent, 'configure-worker');
    assert.equal(result.ok, true, JSON.stringify(result));
    const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.deepEqual(saved.worker, { python: tree.python, root: tree.root, home: tree.home });
    const snapshot = await mock.handlers.get('workbench:desktop-state')(mock.trustedEvent);
    assert.equal(snapshot.worker.configured, true);
  });
});

test('F128: a Worker configuration for another instance is still rejected, not saved', { skip: !supportedPython() && 'no supported local Python' }, async () => {
  await withHost({
    context: {
      connection_id: 'c', remote_url: 'https://hashi.example', authorization_namespace: 'ns',
      authenticated_instance_id: 'HASHI3', connection_epoch: 3, agent_id: 'agent', session_id: 'ses', context_generation: 1,
    },
  }, async ({ mock, settingsFile }) => {
    const result = await mock.handlers.get('workbench:desktop-action')(mock.trustedEvent, 'configure-worker');
    assert.equal(result.ok, false);
    assert.equal(result.error_code, 'worker_instance_mismatch', JSON.stringify(result));
    assert.equal(fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')).worker : undefined, undefined);
  });
});

