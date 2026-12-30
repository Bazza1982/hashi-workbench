import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HashiConnectionRegistry } from './hashi_connections.js';
import { MinatoIssueDismissals } from './minato_issue_dismissals.js';
import { RemoteDesktopInstallation } from './remote_desktop_installation.js';
import {
  publishDurableFile, quarantineCorruptStateFile, uniqueStateTempPath, writeDurableFile,
} from './state_file_durability.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-state-durability-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(root, 'connections.json');
  const warnings = [];
  const registry = new HashiConnectionRegistry({
    env: { HASHI_REMOTE_URL: 'http://127.0.0.1:8768', HASHI_REMOTE_SHARED_TOKEN: 'synthetic-durability-token' },
    configPath,
    stateDir: root,
    log: (code, detail) => warnings.push({ code, detail }),
  });
  return { root, configPath, registry, warnings };
}

function corruptFiles(root) {
  return fs.readdirSync(root).filter((name) => name.startsWith('connections.json.corrupt-'));
}

test('a NUL-filled connections.json is isolated and the registry rebuilds from its seed', (t) => {
  const { root, configPath, registry, warnings } = fixture(t);
  fs.writeFileSync(configPath, Buffer.alloc(1067, 0));

  const config = registry.load();

  assert.equal(config.connections.length, 1, 'the seeded instance is back immediately');
  assert.equal(config.connections[0].remote_url, 'http://127.0.0.1:8768');
  assert.equal(config.active_connection, config.connections[0].id);
  const isolated = corruptFiles(root);
  assert.equal(isolated.length, 1, 'the unreadable bytes are kept for inspection, not overwritten');
  assert.equal(fs.statSync(path.join(root, isolated[0])).size, 1067);
  assert.equal(warnings.filter((entry) => entry.code === 'state_file_corrupt_isolated').length, 1);
  assert.equal(warnings[0].detail.isolated, path.join(root, isolated[0]));
  // The reader saved a fresh, parseable file so the next start is healthy.
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).connections.length, 1);
});

test('a truncated connections.json is isolated instead of deadlocking the read', (t) => {
  const { root, configPath, registry } = fixture(t);
  fs.writeFileSync(configPath, '{"schema_version":1,"active_connection":"studio","connections":[{"id":"studio","remote_url":"http://127.0.0.1:876');

  const config = registry.load();

  assert.equal(config.connections.length, 1);
  assert.equal(corruptFiles(root).length, 1);
  assert.deepEqual(registry.list().map((connection) => connection.remote_url), ['http://127.0.0.1:8768']);
});

test('atomicJsonWrite fsyncs the temporary file before renaming it into place', (t) => {
  const { configPath, registry } = fixture(t);
  const originalFsync = fs.fsyncSync;
  const originalRename = fs.renameSync;
  const events = [];
  fs.fsyncSync = (descriptor) => { events.push('fsync'); return originalFsync(descriptor); };
  fs.renameSync = (from, to) => { events.push('rename'); return originalRename(from, to); };
  t.after(() => { fs.fsyncSync = originalFsync; fs.renameSync = originalRename; });

  registry.create({ id: 'studio', display_name: 'STUDIO', remote_url: 'http://127.0.0.1:8771' });

  assert.ok(events.includes('fsync'), 'the write path flushed through fsyncSync');
  assert.ok(events.indexOf('fsync') < events.indexOf('rename'), 'the flush lands before the rename publishes the file');
  const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.ok(saved.connections.some((connection) => connection.id === 'studio'));
});

test('writeDurableFile opens, writes through the descriptor, fsyncs and closes in order', (t) => {
  const calls = [];
  const io = {
    openSync: (filePath, flags, mode) => { calls.push(['open', filePath, flags, mode]); return 7; },
    writeFileSync: (descriptor, data, encoding) => { calls.push(['write', descriptor, encoding]); },
    fsyncSync: (descriptor) => { calls.push(['fsync', descriptor]); },
    closeSync: (descriptor) => { calls.push(['close', descriptor]); },
  };

  writeDurableFile('state.json.tmp', '{"ok":true}\n', { io });

  assert.deepEqual(calls.map((call) => call[0]), ['open', 'write', 'fsync', 'close']);
  assert.equal(calls[0][2], 'wx');
  assert.equal(calls[0][3], 0o600);
});

test('a quarantine failure never fails the read it was protecting', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-state-quarantine-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const missing = path.join(root, 'gone.json');
  const warnings = [];

  const isolated = quarantineCorruptStateFile(missing, {
    log: (code, detail) => warnings.push({ code, detail }),
    reason: 'Unexpected end of JSON input',
  });

  assert.equal(isolated, null);
  assert.equal(warnings[0].code, 'state_file_corrupt_isolated');
  assert.equal(warnings[0].detail.isolated, null);
  assert.equal(warnings[0].detail.reason, 'Unexpected end of JSON input');
});

const tempLeftovers = (root) => fs.readdirSync(root).filter((name) => name.includes('.tmp-'));

function failOnceOn(name) {
  const original = fs[name];
  let armed = true;
  fs[name] = (...args) => {
    if (armed) {
      armed = false;
      const error = new Error(`${name} failed once`);
      error.code = name === 'fsyncSync' ? 'EIO' : 'EPERM';
      throw error;
    }
    return original(...args);
  };
  return () => { fs[name] = original; };
}

test('publishDurableFile uses a fresh temp name per attempt and removes it when the publish fails', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-publish-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'state.json');
  assert.notEqual(uniqueStateTempPath(target), uniqueStateTempPath(target));

  const originalRename = fs.renameSync;
  const names = [];
  let armed = true;
  fs.renameSync = (from, to) => {
    names.push(path.basename(from));
    if (armed) {
      armed = false;
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
    }
    return originalRename(from, to);
  };
  try {
    assert.throws(() => publishDurableFile(target, '{"first":1}\n'), /EPERM/u);
    assert.equal(fs.existsSync(target), false);
    assert.deepEqual(fs.readdirSync(root), [], 'the failed attempt left no temp file behind');

    publishDurableFile(target, '{"second":2}\n');
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(fs.readFileSync(target, 'utf8'), '{"second":2}\n');
  assert.equal(names.length, 2);
  assert.notEqual(names[0], names[1], 'each attempt gets its own temp name, so wx never sees a leftover');
  assert.deepEqual(fs.readdirSync(root), ['state.json']);
});

function desktopSettings(root) {
  return new RemoteDesktopInstallation({
    platform: 'win32',
    hostIdentity: () => ({ physical_host_id: 'a'.repeat(64), interactive_session_id: '1' }),
    env: { HASHI_WORKBENCH_STATE_DIR: root, HASHI_WORKBENCH_DESKTOP: '1' },
    registry: { list: () => [] },
    gateway: {},
  });
}

test('a transient rename failure does not block disabling the remote desktop in the same process', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-desktop-retry-rename-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installation = desktopSettings(root);
  assert.equal(installation.status().enabled, true);
  assert.equal(installation.status().revision, 0);

  const restore = failOnceOn('renameSync');
  try {
    assert.throws(() => installation.setEnabled(false, { expectedRevision: 0 }), /renameSync failed once/u);
  } finally {
    restore();
  }
  assert.equal(installation.config.enabled, true, 'a failed save leaves the in-memory setting untouched');

  const status = installation.setEnabled(false, { expectedRevision: 0 });
  assert.equal(status.enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'desktop-installation.json'), 'utf8')).enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'desktop-installation.intent.json'), 'utf8')).enabled, false);
  assert.deepEqual(tempLeftovers(root), [], 'no temp residue after the retry');
  assert.equal(desktopSettings(root).status().enabled, false, 'a fresh process reads the disabled setting back');
});

test('a transient fsync failure does not block a later save of the same target', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-desktop-retry-fsync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installation = desktopSettings(root);

  const restore = failOnceOn('fsyncSync');
  try {
    assert.throws(() => installation.setEnabled(false, { expectedRevision: 0 }), /fsyncSync failed once/u);
  } finally {
    restore();
  }
  assert.equal(installation.config.enabled, true);
  assert.deepEqual(tempLeftovers(root), [], 'the failed flush removed its temp file');

  const status = installation.setEnabled(false, { expectedRevision: 0 });
  assert.equal(status.enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'desktop-installation.json'), 'utf8')).enabled, false);
  assert.equal(desktopSettings(root).status().enabled, false);
  assert.deepEqual(tempLeftovers(root), []);
});

test('residue at the legacy fixed PID temp path never blocks a later save in the same process', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-desktop-legacy-residue-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installation = desktopSettings(root);
  // Exactly what the old `<target>.<pid>.tmp` naming left behind when its
  // first write failed: the residue used to make every later save of the same
  // target fail with EEXIST (wx refuses to reopen the name).
  const settings = path.join(root, 'desktop-installation.json');
  const intent = path.join(root, 'desktop-installation.intent.json');
  fs.writeFileSync(`${settings}.${process.pid}.tmp`, 'partial');
  fs.writeFileSync(`${intent}.${process.pid}.tmp`, 'partial');

  const status = installation.setEnabled(false, { expectedRevision: 0 });

  assert.equal(status.enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(intent, 'utf8')).enabled, false);
  assert.equal(desktopSettings(root).status().enabled, false, 'a fresh process reads the disabled setting back');
});

test('a transient publish failure still lets the next dismissal reach the disk', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-minato-retry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, 'minato_issue_dismissals.json');
  const store = new MinatoIssueDismissals({ filePath });

  const restore = failOnceOn('renameSync');
  try {
    store.record('issue-first', { code: 'gateway_lost_events', component: 'gateway' });
  } finally {
    restore();
  }
  assert.equal(fs.existsSync(filePath), false, 'the failed write did not publish anything');
  assert.deepEqual(tempLeftovers(root), [], 'the failed write left no temp file behind');

  store.record('issue-second', { code: 'gateway_lost_events', component: 'gateway' });
  const reopened = new MinatoIssueDismissals({ filePath });
  assert.deepEqual(reopened.instances().sort(), ['issue-first', 'issue-second'],
    'both dismissals are on disk after the retry');
  assert.deepEqual(fs.readdirSync(root), ['minato_issue_dismissals.json']);
});
