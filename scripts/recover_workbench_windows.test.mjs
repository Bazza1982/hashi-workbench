import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { planRecovery, restoreRelease } from './recover_workbench_windows.mjs';
import { acquireRepoLock, releaseRepoLock, readRepoLock } from '../server/self_update_repo_lock.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-recovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const write = (file, data) => fs.writeFileSync(path.join(root, file), data);
  const writeJson = (file, data) => write(file, JSON.stringify(data));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.test');
  git('config', 'user.name', 'Recovery Test');
  write('.gitignore', 'dist/\nnode_modules/\n.wb-update-release/\n');
  write('package-lock.json', '{}');
  write('server.js', '// deployed release\n');
  git('add', '.');
  git('commit', '-qm', 'known build');
  const deployed = git('rev-parse', 'HEAD');
  write('server.js', '// reviewed source pending deployment\n');
  git('commit', '-qam', 'new source');
  const checkout = git('rev-parse', 'HEAD');
  for (const directory of ['dist', 'node_modules', '.wb-update-release']) fs.mkdirSync(path.join(root, directory));
  const index = '<!doctype html><title>Previous Workbench</title>';
  const digest = createHash('sha256').update(index).digest('hex');
  write('dist/index.html', index);
  writeJson('dist/workbench-build.json', {
    schema_version: 1, source_commit: deployed, source_dirty: false, index_sha256: digest,
    files: [{ path: 'index.html', bytes: Buffer.byteLength(index), sha256: digest }],
  });
  write('node_modules/.package-lock.json', '{}');
  const gatePath = '.wb-update-release/gate.json';
  const journalPath = '.wb-update-release/parked-assets.json';
  const gate = { schema_version: 1, state: 'recovery_required', from: checkout, sidecar_pid: 0 };
  writeJson(gatePath, gate);
  writeJson(journalPath, { schema_version: 2, intent: { from: checkout }, node_modules: null });
  return { root, git, write, writeJson, gatePath, journalPath, gate, checkout, deployed,
    readGate: () => JSON.parse(fs.readFileSync(path.join(root, gatePath), 'utf8')) };
}

function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  server.closeAllConnections();
  return new Promise(resolve => server.close(resolve));
}

test('offline entry verifies the retained build apart from HEAD without mutating the checkout', t => {
  const f = fixture(t);
  const output = execFileSync(process.execPath, [
    fileURLToPath(new URL('./recover_workbench_windows.mjs', import.meta.url)),
    '--repo-root', f.root,
  ], { encoding: 'utf8' });
  assert.match(output, new RegExp(`Verified recovery candidate: ${f.deployed}`));
  assert.equal(f.git('rev-parse', 'HEAD'), f.checkout);
  assert.deepEqual(f.readGate(), f.gate);
  f.write('dist/index.html', 'corrupted');
  assert.throws(() => planRecovery(f.root), /checksum mismatch/u);
});

test('recovery refuses a dirty tree or a dependency swap without verified live assets', t => {
  const f = fixture(t);
  f.write('server.js', '// unsaved\n');
  assert.throws(() => planRecovery(f.root), /local source changes/u);
  f.git('restore', 'server.js');
  f.writeJson(f.journalPath, { schema_version: 2, intent: { from: f.checkout }, node_modules: { state: 'parked' } });
  assert.throws(() => planRecovery(f.root), /cannot prove the live dependencies/u);
});

test('recovery preserves branch tips and waits for the matching runtime and browser build', async t => {
  const f = fixture(t);
  const server = http.createServer((req, res) => {
    const data = req.url === '/api/self-update/status'
      ? { runtimeSourceCommit: f.git('rev-parse', 'HEAD') }
      : JSON.parse(fs.readFileSync(path.join(f.root, 'dist/workbench-build.json'), 'utf8'));
    res.end(JSON.stringify(data));
  });
  const port = await listen(server);
  await close(server);
  t.after(() => close(server));
  const actions = [];
  const plan = await restoreRelease(f.root, { port, controlService(action) {
    actions.push(action);
    if (action === 'start') server.listen(port, '127.0.0.1');
  } });
  assert.deepEqual(actions, ['stop', 'start']);
  assert.equal(plan.commit, f.deployed);
  assert.equal(f.git('rev-parse', 'HEAD'), f.deployed);
  assert.equal(f.git('rev-parse', 'main'), f.checkout);
  assert.equal(f.readGate().state, 'ready');
  assert.equal(readRepoLock(f.root).live, false);
});

test('recovery does not override a live lock and restores the blocked gate on failed verification', async t => {
  const f = fixture(t);
  const server = http.createServer();
  const port = await listen(server);
  await close(server);
  const actions = [];
  const options = { port, controlService: action => actions.push(action),
    verify: async () => { throw new Error('runtime mismatch'); } };
  assert.equal(acquireRepoLock({ repoRoot: f.root }).ok, true);
  await assert.rejects(restoreRelease(f.root, options), /holds the Workbench repository lock/u);
  assert.deepEqual(actions, []);
  releaseRepoLock({ repoRoot: f.root });
  await assert.rejects(restoreRelease(f.root, options), /runtime mismatch/u);
  assert.deepEqual(actions, ['stop', 'start', 'stop']);
  assert.equal(f.readGate().state, 'recovery_required');
  assert.equal(f.readGate().from, f.checkout);
  assert.equal(f.git('rev-parse', 'main'), f.checkout);
  assert.equal(readRepoLock(f.root).live, false);
});
