import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsListenerVerdict, windowsNodeListenerQuery } from './self_update_listener_scan.js';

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

test('Windows supervisor ignores stale managed -NodeExe after manifest upgrade while still rejecting unmanaged paths', {
  skip: process.platform !== 'win32',
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-su-stale-node-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifest = path.join(root, 'packaging', 'windows', 'node-runtime.json');
  const runtimeRoot = path.join(root, 'runtime');
  const port = 54948;
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, JSON.stringify({
    schema_version: 1,
    node_version: '24.24.0',
    extracted_directory: 'node-v24.24.0-win-x64',
    executable: 'node.exe',
  }));
  const supervisor = fileURLToPath(new URL('../scripts/start_workbench_v2_windows_service.ps1', import.meta.url));
  const staleManagedNode = path.join(runtimeRoot, 'runtime', 'node-v24.22.3-win-x64', 'node.exe');
  const staleResult = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', supervisor,
    '-RepoRoot', root, '-RuntimeRoot', runtimeRoot, '-NodeExe', staleManagedNode, '-Port', String(port),
  ], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(staleResult.error, undefined);
  assert.equal(staleResult.status, 1, staleResult.stderr);
  const logPath = path.join(runtimeRoot, 'logs', 'workbench-' + port + '.bootstrap.log');
  assert.ok(fs.existsSync(logPath), staleResult.stderr);
  const staleLog = fs.readFileSync(logPath, 'utf8');
  const expectedNode = path.join(runtimeRoot, 'runtime', 'node-v24.24.0-win-x64', 'node.exe');
  assert.ok(staleLog.includes('Ignoring stale managed -NodeExe'), staleLog);
  assert.ok(staleLog.includes('Required Workbench runtime file is missing: ' + expectedNode), staleLog);

  const port2 = 54949;
  const unmanagedNode = path.join(root, 'external', 'node.exe');
  const badResult = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', supervisor,
    '-RepoRoot', root, '-RuntimeRoot', runtimeRoot, '-NodeExe', unmanagedNode, '-Port', String(port2),
  ], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(badResult.error, undefined);
  assert.equal(badResult.status, 1, badResult.stderr);
  const badLogPath = path.join(runtimeRoot, 'logs', 'workbench-' + port2 + '.bootstrap.log');
  assert.ok(fs.existsSync(badLogPath), badResult.stderr);
  const badLog = fs.readFileSync(badLogPath, 'utf8');
  assert.ok(badLog.includes('NodeExe must match the Workbench runtime selected by the release manifest.'), badLog);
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

test('port proof requires an exact local listening endpoint and its owner', () => {
  const check = rows => windowsListenerVerdict(rows, 5176, 37368);
  const local = '  TCP    127.0.0.1:5176   0.0.0.0:0    LISTENING   37368';
  assert.equal(check(local).ok, true);
  assert.equal(check(local.replace('127.0.0.1', '0.0.0.0')).ok, true);
  assert.equal(check(local.replace('5176', '15176')).ok, false);
  assert.equal(check(local.replace('37368', '137368')).ok, false);
  assert.equal(check(local.replace('LISTENING', 'ESTABLISHED')).ok, false);
  assert.equal(check(local.replace('127.0.0.1', '192.0.2.1')).ok, false);
  assert.equal(check([local, local.replace('37368', '123')].join('\r\n')).ok, false);
  assert.match(check('').reason, /unreadable/);
  assert.match(check(local.replace('37368', '12')).reason, /owner/);
});

test('Windows native listener proof accepts the test socket and refuses another PID', {
  skip: process.platform !== 'win32',
}, async t => {
  const { proveListener } = await import('../scripts/self_update.mjs');
  const server = createServer(socket => socket.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const live = await proveListener(port, process.pid);
  assert.equal(live.ok, true, live.reason);
  assert.equal((await proveListener(port, process.pid + 1)).ok, false);
});
