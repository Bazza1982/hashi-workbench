import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HashiConnectionRegistry } from './hashi_connections.js';
import { quarantineCorruptStateFile, writeDurableFile } from './state_file_durability.js';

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
