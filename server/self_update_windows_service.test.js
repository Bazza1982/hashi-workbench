import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsNodeListenerQuery } from './self_update_listener_scan.js';

test('Windows supervisor resolves its default manifest from the selected checkout', {
  skip: process.platform !== 'win32',
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-su-manifest-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifest = path.join(root, 'packaging', 'windows', 'node-runtime.json');
  const runtimeRoot = path.join(root, 'runtime');
  const port = 54947;
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, JSON.stringify({
    schema_version: 1,
    node_version: '24.22.3',
    extracted_directory: 'node-v24.22.3-win-x64',
    executable: 'node.exe',
  }));
  const supervisor = fileURLToPath(new URL('../scripts/start_workbench_v2_windows_service.ps1', import.meta.url));
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', supervisor,
    '-RepoRoot', root, '-RuntimeRoot', runtimeRoot, '-Port', String(port),
  ], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stderr);
  const logPath = path.join(runtimeRoot, 'logs', 'workbench-' + port + '.bootstrap.log');
  assert.ok(fs.existsSync(logPath), result.stderr);
  const log = fs.readFileSync(logPath, 'utf8');
  const expectedNode = path.join(runtimeRoot, 'runtime', 'node-v24.22.3-win-x64', 'node.exe');
  assert.ok(log.includes('Required Workbench runtime file is missing: ' + expectedNode), log);
});

test('Windows listener query includes a loopback Node listener and respects process exclusions', {
  skip: process.platform !== 'win32',
}, async t => {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  const { port } = server.address();

  function listeners(...excludedPids) {
    const output = execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command', windowsNodeListenerQuery(...excludedPids),
    ], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    return output.trim().split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line));
  }

  assert.ok(listeners().some(row => row.pid === process.pid && row.port === port));
  assert.ok(listeners(process.pid).every(row => row.pid !== process.pid));
});
