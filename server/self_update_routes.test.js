import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createLocalWorkbenchRequestGuard } from './local_workbench_request.js';
import {
  createSelfUpdateRouter, isValidSelfUpdateToken, maskSelfUpdateToken, tightenStateAcl,
} from './self_update_routes.js';

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }).trim();
}

function gitInit(cwd) {
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
}

function commit(cwd, message) {
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
}

function writeFile(cwd, name, content = '') {
  const absolute = path.join(cwd, name);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content, 'utf8');
}

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function serve(t, { repoRoot, stateDir, spawnSidecar, gitExec, tightenStateAcl, findOtherInstances } = {}) {
  const root = repoRoot || tmpDir(t, 'wb-su-repo-');
  const state = stateDir || tmpDir(t, 'wb-su-state-');
  const app = express();
  app.use('/api', createLocalWorkbenchRequestGuard());
  app.use('/api/self-update', express.json({ limit: '16kb' }),
    createSelfUpdateRouter({ repoRoot: root, stateDir: state, spawnSidecar, gitExec, tightenStateAcl, findOtherInstances }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/self-update`;
  return {
    base, repoRoot: root, stateDir: state,
    call: async (route, options = {}) => fetch(base + route, {
      ...options,
      headers: { Accept: 'application/json', ...(options.headers || {}) },
    }),
  };
}

function writeConfig(stateDir, value) {
  const dir = path.join(stateDir, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(value), 'utf8');
}

function writeSupervisorCapability(repo, { pid, protocolVersion = 1, port = null } = {}) {
  const dir = path.join(repo, '.wb-update-release');
  fs.mkdirSync(dir, { recursive: true });
  // Keep the capability record out of git status so the worktree stays clean
  // (real deployments gitignore .wb-update-release/; the fixture repo has no
  // .gitignore yet).
  const infoDir = path.join(repo, '.git', 'info');
  fs.mkdirSync(infoDir, { recursive: true });
  fs.appendFileSync(path.join(infoDir, 'exclude'), '.wb-update-release/\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'supervisor-capability.json'), JSON.stringify({
    schema_version: 1,
    protocol_version: protocolVersion,
    pid,
    started_at_utc: new Date().toISOString(),
    port,
    script_path: 'C:\\workbench\\scripts\\start_workbench_v2_windows_service.ps1',
    script_sha256: '0'.repeat(64),
    written_at_utc: new Date().toISOString(),
  }), 'utf8');
}

test('status reports the checkout identity without exposing the token', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  const { call, stateDir } = await serve(t, { repoRoot: repo, tightenStateAcl: () => true }); // ACL enforcement is covered by its dedicated negative test below; this test is about token masking and status identity.
  const status = await (await call('/status')).json();
  assert.equal(status.ok, true);
  assert.equal(status.configured, false);
  assert.equal(status.masked, '');
  assert.equal(status.branch, 'main');
  assert.equal(status.commit, firstCommit);
  assert.equal(status.commitShort, firstCommit.slice(0, 7));
  assert.equal(status.dirty, false);
  assert.equal(status.remoteName, null);
  assert.equal(status.running, null);
  assert.equal(status.lastRun, null);
  await (await call('/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'github_pat_test_token_1234567890' }) })).json();
  const after = await (await call('/status')).json();
  assert.equal(after.configured, true);
  assert.match(after.masked, /\u2026/u);
  assert.ok(!after.masked.includes('test_token_1234567890'));
  void stateDir;
});

test('status reports leftover backups and the cleanup route removes only those', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  const infoDir = path.join(repo, '.git', 'info');
  fs.mkdirSync(infoDir, { recursive: true });
  fs.appendFileSync(path.join(infoDir, 'exclude'), 'dist.failed-*/\nnode_modules.failed/\n', 'utf8');
  fs.mkdirSync(path.join(repo, 'dist.failed-20261125063758'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'dist.failed-20261125063758', 'a.bin'), Buffer.alloc(2048));
  fs.mkdirSync(path.join(repo, 'node_modules.failed'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules.failed', 'b.bin'), Buffer.alloc(1024));
  // The verified rollback copy is not a leftover and must survive.
  fs.mkdirSync(path.join(repo, 'dist.pre-update'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'dist.pre-update', 'keep.bin'), Buffer.alloc(4096));

  const { call } = await serve(t, { repoRoot: repo, tightenStateAcl: () => true });
  const status = await (await call('/status')).json();
  assert.equal(status.ok, true);
  assert.equal(status.leftovers.items.length, 2);
  assert.equal(status.leftovers.totalBytes, 2048 + 1024);

  const cleaned = await (await call('/leftovers/cleanup', { method: 'POST' })).json();
  assert.equal(cleaned.ok, true);
  assert.equal(cleaned.removed.length, 2);
  assert.equal(cleaned.freedBytes, 2048 + 1024);
  assert.equal(cleaned.leftovers.items.length, 0);
  assert.equal(fs.existsSync(path.join(repo, 'dist.failed-20261125063758')), false);
  assert.equal(fs.existsSync(path.join(repo, 'node_modules.failed')), false);
  assert.equal(fs.existsSync(path.join(repo, 'dist.pre-update')), true);
});

test('leftover cleanup refuses to run while an update is in progress', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  fs.mkdirSync(path.join(repo, 'dist.failed-20261125063758'), { recursive: true });
  const state = tmpDir(t, 'wb-su-state-');
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, tightenStateAcl: () => true });
  const progressDir = path.join(state, 'self-update');
  fs.mkdirSync(progressDir, { recursive: true });
  fs.writeFileSync(path.join(progressDir, 'progress.json'), JSON.stringify({
    phase: 'queued', updatedAt: new Date().toISOString(),
  }), 'utf8');

  const response = await call('/leftovers/cleanup', { method: 'POST' });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error_code, 'update_in_progress');
  assert.equal(fs.existsSync(path.join(repo, 'dist.failed-20261125063758')), true);
});

function writeReleaseGate(repo, value) {
  const dir = path.join(repo, '.wb-update-release');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'gate.json'),
    typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
}

function writeRepoLock(repo, record) {
  const dir = path.join(repo, '.wb-update-release');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sidecar.lock.json'), JSON.stringify(record), 'utf8');
}

function repoLockFile(repo) {
  return path.join(repo, '.wb-update-release', 'sidecar.lock.json');
}

test('leftover cleanup refuses while the release gate still owns the tree', async (t) => {
  const cases = [
    { label: 'busy', gate: { schema_version: 1, state: 'busy', pid: 1 } },
    { label: 'recovery_required', gate: { schema_version: 1, state: 'recovery_required', pid: 1 } },
    { label: 'malformed', gate: '{not json' },
  ];
  for (const item of cases) {
    const repo = tmpDir(t, 'wb-su-repo-');
    gitInit(repo);
    writeFile(repo, 'index.txt', 'one');
    commit(repo, 'first');
    fs.mkdirSync(path.join(repo, 'dist.failed-20261125063758'), { recursive: true });
    writeReleaseGate(repo, item.gate);
    const { call } = await serve(t, { repoRoot: repo, tightenStateAcl: () => true });

    const response = await call('/leftovers/cleanup', { method: 'POST' });
    assert.equal(response.status, 409, `${item.label} gate must refuse cleanup`);
    const body = await response.json();
    assert.equal(body.error_code, 'update_in_progress');
    assert.equal(fs.existsSync(path.join(repo, 'dist.failed-20261125063758')), true,
      `${item.label} gate must leave the leftovers untouched`);
    assert.equal(fs.existsSync(repoLockFile(repo)), false,
      `${item.label} gate must refuse before anything takes the repository lock`);
  }
});

test('leftover cleanup refuses while a live operation holds the repository lock', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  fs.mkdirSync(path.join(repo, 'dist.failed-20261125063758'), { recursive: true });
  writeRepoLock(repo, {
    schema_version: 1, pid: process.pid, instance: 'update-running', started_at: new Date().toISOString(),
  });
  const { call } = await serve(t, { repoRoot: repo, tightenStateAcl: () => true });

  const response = await call('/leftovers/cleanup', { method: 'POST' });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error_code, 'update_in_progress');
  assert.equal(body.lock_holder_pid, process.pid);
  assert.equal(fs.existsSync(path.join(repo, 'dist.failed-20261125063758')), true);
  assert.equal(JSON.parse(fs.readFileSync(repoLockFile(repo), 'utf8')).instance, 'update-running',
    'a live claim is never displaced by cleanup');
});

test('leftover cleanup deletes under the repository lock and always releases it', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  fs.mkdirSync(path.join(repo, 'dist.failed-20261125063758'), { recursive: true });
  const { call } = await serve(t, { repoRoot: repo, tightenStateAcl: () => true });

  const response = await call('/leftovers/cleanup', { method: 'POST' });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.removed.length, 1);
  assert.equal(fs.existsSync(path.join(repo, 'dist.failed-20261125063758')), false);
  assert.equal(fs.existsSync(repoLockFile(repo)), false, 'the lock must not outlive the deletion');
});

test('update start refuses while manual cleanup holds the repository lock', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  writeRepoLock(repo, {
    schema_version: 1, pid: process.pid, instance: 'cleanup', started_at: new Date().toISOString(),
  });
  let spawned = 0;
  const { call, stateDir } = await serve(t, {
    repoRoot: repo,
    tightenStateAcl: () => true,
    spawnSidecar: () => { spawned += 1; return { pid: 4242 }; },
    gitExec: async () => ({ ok: true, stdout: '' }),
  });
  writeConfig(stateDir, { token: 'github_pat_test_token_1234567890', remote: 'origin', branch: 'main' });

  const response = await call('/start', { method: 'POST' });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error_code, 'update_in_progress');
  assert.match(String(body.detail || ''), /repository update lock/u);
  assert.equal(spawned, 0, 'no sidecar may be spawned while cleanup holds the lock');
  assert.equal(fs.existsSync(repoLockFile(repo)), true, 'cleanup keeps its claim');
});

test('token save fails closed when the private-state ACL cannot be established', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  const { call } = await serve(t, {
    repoRoot: repo,
    stateDir: state,
    tightenStateAcl: () => false,
  });
  const response = await call('/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'github_pat_test_token_1234567890' }),
  });
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error_code, 'acl_setup_failed');
  // The PAT must not remain on disk without its intended protection.
  const config = JSON.parse(fs.readFileSync(path.join(state, 'self-update', 'config.json'), 'utf8'));
  assert.equal(config.token, '', 'token cleared when ACL setup fails');
  const status = await (await call('/status')).json();
  assert.equal(status.configured, false, 'status must not report a configured token');
});

test('status keeps the runtime and checkout identities separate (P1-01)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  const previousBranch = process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
  try {
    // The supervisor claims the running process was built from a different
    // commit than the checked-out tree. /status must report BOTH identities
    // instead of overwriting the checkout identity with the runtime one.
    process.env.HASHI_WORKBENCH_SOURCE_COMMIT = '0123456789abcdef0123456789abcdef01234567';
    process.env.HASHI_WORKBENCH_SOURCE_BRANCH = 'release-test';
    const { call } = await serve(t, { repoRoot: repo });
    const status = await (await call('/status')).json();
    assert.equal(status.runtimeSourceCommit, '0123456789abcdef0123456789abcdef01234567');
    assert.equal(status.runtimeSourceBranch, 'release-test');
    // Top-level commit/branch are the CHECKOUT identity (the git truth) and
    // are never overwritten by the runtime identity.
    assert.equal(status.commit, firstCommit);
    assert.equal(status.commitShort, firstCommit.slice(0, 7));
    assert.equal(status.branch, 'main');
    assert.equal(status.checkoutStale, false);
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
    if (previousBranch === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
    else process.env.HASHI_WORKBENCH_SOURCE_BRANCH = previousBranch;
  }
});

test('a successful update restart reconciles the stale dirty snapshot exactly once (P1-02)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  writeFile(repo, 'index.txt', 'two');
  const secondCommit = commit(repo, 'second');
  // Simulate the snapshot persisted by the PRE-update process: old commit
  // plus dirty lists from before the stash (the tracked-changes -> stash ->
  // update -> restart sequence).
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: firstCommit, commitShort: firstCommit.slice(0, 7),
    dirty: true, trackedChanges: [{ path: 'index.txt' }], untracked: ['notes.txt'],
    behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({
    phase: 'done', verified: true, from: firstCommit, to: secondCommit,
    startedAt: new Date().toISOString(),
  }));
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  const previousBranch = process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
  try {
    process.env.HASHI_WORKBENCH_SOURCE_COMMIT = secondCommit;
    process.env.HASHI_WORKBENCH_SOURCE_BRANCH = 'main';
    let gitLaunchCount = 0;
    const countingGit = (args) => {
      gitLaunchCount += 1;
      try {
        const stdout = execFileSync('git', args, { encoding: 'utf8', windowsHide: true });
        return { ok: true, stdout, stderr: '' };
      } catch (error) {
        return { ok: false, stdout: '', stderr: String(error?.stderr || error?.message || ''), status: Number(error?.status || 1) };
      }
    };
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: countingGit });
    const status = await (await call('/status')).json();
    assert.equal(status.ok, true);
    // The one-shot reconciliation recomputed the truth: clean tree at the
    // new commit. The stale dirty lists are gone and nothing is fabricated.
    assert.equal(status.commit, secondCommit);
    assert.equal(status.runtimeSourceCommit, secondCommit);
    assert.equal(status.dirty, false);
    assert.deepEqual(status.trackedChanges, []);
    assert.deepEqual(status.untracked, []);
    assert.equal(status.checkoutStale, false);
    // P1-02: the reconciliation ran exactly ONCE (at process start).
    // Subsequent /status calls must not launch git again (no polling).
    const launchesAfterFirstStatus = gitLaunchCount;
    await (await call('/status')).json();
    assert.equal(gitLaunchCount, launchesAfterFirstStatus, 'no git polling on later /status calls');
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
    if (previousBranch === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
    else process.env.HASHI_WORKBENCH_SOURCE_BRANCH = previousBranch;
  }
});

test('checkoutStale is never set when the checkout identity was freshly computed (real mismatch stays visible)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: 'cafebabe', commitShort: 'cafebab',
    dirty: true, trackedChanges: [], untracked: ['ghost.txt'],
    behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  const previousBranch = process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
  try {
    process.env.HASHI_WORKBENCH_SOURCE_COMMIT = '0123456789abcdef0123456789abcdef01234567';
    process.env.HASHI_WORKBENCH_SOURCE_BRANCH = 'main';
    // REAL git: the boot reconciliation succeeds and recomputes the truth.
    const { call } = await serve(t, { repoRoot: repo, stateDir: state });
    const status = await (await call('/status')).json();
    // Fresh working-tree truth replaced the stale snapshot values.
    assert.equal(status.commit, firstCommit);
    assert.equal(status.dirty, false);
    assert.deepEqual(status.untracked, []);
    // The fields are fresh, so the snapshot is NOT marked stale even though
    // the runtime identity differs from the checkout: that mismatch is a
    // real, visible signal for the frontend (P1-01), not unknown state.
    assert.equal(status.checkoutStale, false);
    assert.equal(status.runtimeSourceCommit, '0123456789abcdef0123456789abcdef01234567');
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
    if (previousBranch === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
    else process.env.HASHI_WORKBENCH_SOURCE_BRANCH = previousBranch;
  }
});

test('a failed git status is unknown state, never a fabricated clean, and /start refuses (P1-01)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  writeFile(repo, 'index.txt', 'two');
  const secondCommit = commit(repo, 'second');
  writeFile(repo, 'index.txt', 'local-edit');
  // A real origin so /start can complete its fetch path before it reaches
  // the worktree-status gate.
  const bare = tmpDir(t, 'wb-su-remote-');
  execFileSync('git', ['init', '-q', '--bare', bare], { windowsHide: true });
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main');
  // Snapshot persisted by a previous process for a different commit: the
  // boot reconciliation must run and will hit the broken git status.
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: firstCommit, commitShort: firstCommit.slice(0, 7),
    dirty: true, trackedChanges: [{ path: 'index.txt' }], untracked: ['notes.txt'],
    behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  const previousBranch = process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
  try {
    process.env.HASHI_WORKBENCH_SOURCE_COMMIT = secondCommit;
    process.env.HASHI_WORKBENCH_SOURCE_BRANCH = 'main';
    const calls = [];
    const statusBrokenGit = (args) => {
      calls.push(args.slice());
      if (args.includes('status')) {
        return { ok: false, stdout: '', stderr: 'fatal: git status failed (injected)', status: 128 };
      }
      try {
        const stdout = execFileSync('git', args, { encoding: 'utf8', windowsHide: true });
        return { ok: true, stdout, stderr: '' };
      } catch (error) {
        return { ok: false, stdout: '', stderr: String(error?.stderr || error?.message || ''), status: Number(error?.status || 1) };
      }
    };
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: statusBrokenGit });
    // Unknown, not clean: the persisted dirty lists are masked and the
    // snapshot is explicitly marked unverifiable.
    const status = await (await call('/status')).json();
    assert.equal(status.ok, true);
    assert.equal(status.checkoutStale, true);
    assert.equal(status.gitStatusOk, false);
    assert.equal(status.dirty, null);
    assert.deepEqual(status.trackedChanges, []);
    assert.deepEqual(status.untracked, []);
    // /start must refuse: the unknown tree may not be treated as directly
    // auto-updatable and no stash/checkout may be attempted.
    const start = await call('/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'auto' }),
    });
    assert.equal(start.status, 409);
    const startBody = await start.json();
    assert.equal(startBody.ok, false);
    assert.equal(startBody.error_code, 'worktree_status_unknown');
    assert.equal(calls.some((args) => args.includes('stash')), false, 'no stash may be attempted on an unverifiable tree');
    assert.equal(calls.some((args) => args.includes('checkout')), false, 'no checkout may be attempted on an unverifiable tree');
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
    if (previousBranch === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
    else process.env.HASHI_WORKBENCH_SOURCE_BRANCH = previousBranch;
  }
});

test('a successful /check clears the boot reconciliation failure and both identities stay visible (P1-02)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  writeFile(repo, 'index.txt', 'two');
  const secondCommit = commit(repo, 'second');
  const bare = tmpDir(t, 'wb-su-remote-');
  execFileSync('git', ['init', '-q', '--bare', bare], { windowsHide: true });
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'reset', '-q', '--hard', firstCommit); // checkout != runtime
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: firstCommit, commitShort: firstCommit.slice(0, 7),
    dirty: false, trackedChanges: [], untracked: [],
    behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  const previousBranch = process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
  try {
    process.env.HASHI_WORKBENCH_SOURCE_COMMIT = secondCommit;
    process.env.HASHI_WORKBENCH_SOURCE_BRANCH = 'main';
    let gitBroken = true;
    const recoveringGit = (args) => {
      if (gitBroken) {
        return { ok: false, stdout: '', stderr: 'fatal: git unavailable (injected)', status: 128 };
      }
      try {
        const stdout = execFileSync('git', args, { encoding: 'utf8', windowsHide: true });
        return { ok: true, stdout, stderr: '' };
      } catch (error) {
        return { ok: false, stdout: '', stderr: String(error?.stderr || error?.message || ''), status: Number(error?.status || 1) };
      }
    };
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: recoveringGit });
    // Boot-time git was unavailable: the snapshot stays honestly stale.
    const staleStatus = await (await call('/status')).json();
    assert.equal(staleStatus.ok, true);
    assert.equal(staleStatus.checkoutStale, true);
    assert.equal(staleStatus.gitStatusOk, false);
    assert.equal(staleStatus.dirty, null);
    // Git recovers: one explicit /check refreshes the truth.
    gitBroken = false;
    const check = await (await call('/check', { method: 'POST' })).json();
    assert.equal(check.ok, true);
    assert.equal(check.behind, 1);
    assert.equal(check.upToDate, false);
    assert.equal(check.localChanges.statusUnknown, false);
    assert.equal(check.localChanges.requiresChoice, false);
    // The stale marking is cleared and both identities are reported
    // separately - the checkout/runtime difference is real, not stale.
    const status = await (await call('/status')).json();
    assert.equal(status.checkoutStale, false);
    assert.equal(status.gitStatusOk, true);
    assert.equal(status.commit, firstCommit);
    assert.equal(status.runtimeSourceCommit, secondCommit);
    assert.equal(status.dirty, false);
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
    if (previousBranch === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
    else process.env.HASHI_WORKBENCH_SOURCE_BRANCH = previousBranch;
  }
});

test('a rev-parse that fails and echoes the ref path is never accepted as a target (P1-03)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  writeFile(repo, 'index.txt', 'two');
  commit(repo, 'second');
  const bare = tmpDir(t, 'wb-su-remote-');
  execFileSync('git', ['init', '-q', '--bare', bare], { windowsHide: true });
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main');
  const echoGit = (args) => {
    if (args.includes('rev-parse') && args.includes('FETCH_HEAD')) {
      // git 2.56+ behaviour for a missing ref: non-zero exit, input echoed.
      return { ok: false, stdout: 'refs/remotes/origin/main', stderr: 'fatal: ambiguous argument', status: 128 };
    }
    try {
      const stdout = execFileSync('git', args, { encoding: 'utf8', windowsHide: true });
      return { ok: true, stdout, stderr: '' };
    } catch (error) {
      return { ok: false, stdout: '', stderr: String(error?.stderr || error?.message || ''), status: Number(error?.status || 1) };
    }
  };
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: echoGit });
  const check = await call('/check', { method: 'POST' });
  assert.equal(check.status, 502);
  const body = await check.json();
  assert.equal(body.ok, false);
  assert.equal(body.error_code, 'target_unresolvable');
});

test('a fetched commit that cannot be proven present is never accepted as a target (P1-03)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  writeFile(repo, 'index.txt', 'two');
  commit(repo, 'second');
  const bare = tmpDir(t, 'wb-su-remote-');
  execFileSync('git', ['init', '-q', '--bare', bare], { windowsHide: true });
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main');
  const missingObjectGit = (args) => {
    if (args.includes('cat-file')) {
      return { ok: false, stdout: '', stderr: 'fatal: Not a valid object name', status: 128 };
    }
    try {
      const stdout = execFileSync('git', args, { encoding: 'utf8', windowsHide: true });
      return { ok: true, stdout, stderr: '' };
    } catch (error) {
      return { ok: false, stdout: '', stderr: String(error?.stderr || error?.message || ''), status: Number(error?.status || 1) };
    }
  };
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: missingObjectGit });
  const check = await call('/check', { method: 'POST' });
  assert.equal(check.status, 502);
  const body = await check.json();
  assert.equal(body.ok, false);
  assert.equal(body.error_code, 'target_missing');
});

test('the first fetch works without any remote-tracking ref (fresh checkout) (P1-03)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  writeFile(repo, 'index.txt', 'two');
  const secondCommit = commit(repo, 'second');
  const bare = tmpDir(t, 'wb-su-remote-');
  execFileSync('git', ['init', '-q', '--bare', bare], { windowsHide: true });
  git(repo, 'remote', 'add', 'origin', bare);
  // Remove the default fetch refspec: like a fresh URL-only checkout, the
  // fetch must not create refs/remotes/origin/main. FETCH_HEAD must still
  // yield the real fetched commit.
  git(repo, 'config', '--unset-all', 'remote.origin.fetch');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'reset', '-q', '--hard', firstCommit);
  const { call } = await serve(t, { repoRoot: repo, stateDir: state });
  const check = await (await call('/check', { method: 'POST' })).json();
  assert.equal(check.ok, true);
  assert.equal(check.target, secondCommit);
  assert.equal(check.behind, 1);
  assert.equal(check.upToDate, false);
  assert.equal(check.localChanges.statusUnknown, false);
});

test('status never lets a stale verified record overwrite the checkout identity or fake working-tree state', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  // Persisted snapshot from a previous process: real dirty state, older commit.
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: 'cafebabe', commitShort: 'cafebab',
    dirty: true, trackedChanges: [{ path: 'server/index.js' }], untracked: ['notes.txt'],
    behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  // A verified 'done' record from an OLD update; the tree has since been
  // rebuilt from a different commit (the NPWB2 case).
  fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({
    phase: 'done', verified: true, from: 'aaaaaaaa', to: 'cafebabe',
    startedAt: new Date().toISOString(),
  }));
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  const previousBranch = process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
  try {
    process.env.HASHI_WORKBENCH_SOURCE_COMMIT = 'd195dff2a8878105874311356b344687b8923fdf';
    process.env.HASHI_WORKBENCH_SOURCE_BRANCH = 'main';
    const explodingGit = () => { throw new Error('a child process was launched during /status'); };
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: explodingGit });
    const status = await (await call('/status')).json();
    assert.equal(status.ok, true);
    // P1-01: the checkout identity is preserved; neither the runtime
    // identity nor the stale record overwrites it.
    assert.equal(status.commit, 'cafebabe');
    assert.equal(status.commitShort, 'cafebab');
    assert.equal(status.branch, 'main');
    assert.equal(status.runtimeSourceCommit, 'd195dff2a8878105874311356b344687b8923fdf');
    // P1-02: the runtime identity proves the snapshot describes a different
    // checkout and the one-shot refresh failed (exploding git). Working-tree
    // fields are reported UNKNOWN, never as stale dirty lists and never as a
    // fabricated clean tree.
    assert.equal(status.checkoutStale, true);
    assert.equal(status.dirty, null);
    assert.deepEqual(status.trackedChanges, []);
    assert.deepEqual(status.untracked, []);
    assert.equal(status.behind, null);
    assert.equal(status.ahead, null);
    assert.equal(status.upToDate, null);
    // The record itself stays visible as lastRun for the panel.
    assert.equal(status.lastRun.phase, 'done');
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
    if (previousBranch === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
    else process.env.HASHI_WORKBENCH_SOURCE_BRANCH = previousBranch;
  }
});

test('status drops stale fetch counters instead of faking them from a record', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  const runtime = 'd195dff2a8878105874311356b344687b8923fdf';
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: 'cafebabe', commitShort: 'cafebab',
    dirty: true, trackedChanges: [], untracked: ['notes.txt'],
    behind: 3, ahead: 0, upToDate: false, computedAt: new Date().toISOString(),
  }));
  fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({
    phase: 'done', verified: true, from: 'cafebabe', to: runtime,
    startedAt: new Date().toISOString(),
  }));
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  const previousBranch = process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
  try {
    process.env.HASHI_WORKBENCH_SOURCE_COMMIT = runtime;
    process.env.HASHI_WORKBENCH_SOURCE_BRANCH = 'main';
    const explodingGit = () => { throw new Error('a child process was launched during /status'); };
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: explodingGit });
    const status = await (await call('/status')).json();
    assert.equal(status.ok, true);
    // The checkout identity is preserved and the runtime identity is
    // reported separately.
    assert.equal(status.commit, 'cafebabe');
    assert.equal(status.commitShort, 'cafebab');
    assert.equal(status.runtimeSourceCommit, runtime);
    // The snapshot describes a different checkout and could not be
    // reconciled: stale fetch counters and dirty state are reported unknown,
    // never faked from the record.
    assert.equal(status.checkoutStale, true);
    assert.equal(status.behind, null);
    assert.equal(status.ahead, null);
    assert.equal(status.upToDate, null);
    assert.equal(status.dirty, null);
    assert.deepEqual(status.untracked, []);
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
    if (previousBranch === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
    else process.env.HASHI_WORKBENCH_SOURCE_BRANCH = previousBranch;
  }
});

test('status does not present a rolled_back record that contradicts the running process', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: 'cafebabe', commitShort: 'cafebab',
    dirty: false, behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({
    phase: 'rolled_back', restoredTo: 'beefbeef', startedAt: new Date().toISOString(),
  }));
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  const previousBranch = process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
  try {
    process.env.HASHI_WORKBENCH_SOURCE_COMMIT = 'd195dff2a8878105874311356b344687b8923fdf';
    process.env.HASHI_WORKBENCH_SOURCE_BRANCH = 'main';
    const explodingGit = () => { throw new Error('a child process was launched during /status'); };
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: explodingGit });
    const status = await (await call('/status')).json();
    assert.equal(status.ok, true);
    // The rolled_back record is preserved for display but never overwrites
    // the checkout identity (P1-01/P1-03).
    assert.equal(status.commit, 'cafebabe');
    assert.equal(status.runtimeSourceCommit, 'd195dff2a8878105874311356b344687b8923fdf');
    assert.equal(status.lastRun.phase, 'rolled_back');
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
    if (previousBranch === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
    else process.env.HASHI_WORKBENCH_SOURCE_BRANCH = previousBranch;
  }
});

test('token save validates length and whitespace', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  const { call } = await serve(t, { repoRoot: repo });
  for (const bad of ['short', 'has space inside', 'x'.repeat(300)]) {
    const response = await call('/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: bad }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error_code, 'token_invalid');
  }
  assert.equal(isValidSelfUpdateToken('short'), false);
  assert.equal(isValidSelfUpdateToken('github_pat_valid_12345678'), true);
  assert.match(maskSelfUpdateToken('github_pat_valid_12345678'), /\u2026/u);
});

test('a public HTTPS checkout checks and starts without a saved GitHub token', async (t) => {
  const { repo, state, bare } = await advancedRemoteFixture(t, {
    mutateUpstream: (upstream) => writeFile(upstream, 'index.txt', 'two'),
  });
  const publicUrl = 'https://github.com/Bazza1982/hashi-workbench.git';
  git(repo, 'remote', 'set-url', 'updatetest', publicUrl);
  writeSupervisorCapability(repo, { pid: process.pid });
  const requests = [];
  const localUpstream = ([, cwd, ...args]) => {
    if (args[0] === 'fetch') {
      requests.push(args);
      return { ok: true, stdout: git(cwd, 'fetch', bare, 'main') };
    }
    try {
      return { ok: true, stdout: git(cwd, ...args) };
    } catch (error) {
      return { ok: false, stderr: String(error.stderr || error.message) };
    }
  };
  const spawns = [];
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: localUpstream,
    spawnSidecar: (payload) => spawns.push(payload) });
  const check = await call('/check', { method: 'POST' });
  assert.equal(check.status, 200, JSON.stringify(await check.json()));
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 202, JSON.stringify(await response.json()));
  assert.equal(requests.length, 2);
  assert.equal(spawns.length, 1);
});

// Shared fixture: a local repo on 'first' plus a bare remote advanced to
// 'second' (built by the test via upstream()). Returns { repo, state, bare,
// first, second, pushSecond }.
async function advancedRemoteFixture(t, { mutateUpstream = null } = {}) {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const upstream = tmpDir(t, 'wb-su-upstream-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const first = commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  gitInit(upstream);
  git(upstream, 'remote', 'add', 'updatetest', bare);
  git(upstream, 'fetch', '-q', 'updatetest', 'main');
  git(upstream, 'reset', '-q', '--hard', 'updatetest/main');
  if (mutateUpstream) mutateUpstream(upstream);
  const second = commit(upstream, 'second');
  git(upstream, 'push', '-q', 'updatetest', 'main');
  writeConfig(state, { remote: 'updatetest' });
  return { repo, state, bare, first, second };
}

test('start with an untracked file the target never touches proceeds automatically and keeps it in place', async (t) => {
  const { repo, state, first, second } = await advancedRemoteFixture(t, {
    mutateUpstream: (upstream) => writeFile(upstream, 'other.txt', 'new'),
  });
  writeFile(repo, 'local-notes.txt', 'mine');
  writeSupervisorCapability(repo, { pid: process.pid });
  const spawns = [];
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: (payload) => spawns.push(payload) });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.from, first);
  assert.equal(body.to, second);
  assert.equal(spawns.length, 1);
  const progress = JSON.parse(fs.readFileSync(path.join(state, 'self-update', 'progress.json'), 'utf8'));
  assert.equal(progress.localChanges.kind, 'untracked_kept_in_place');
  assert.equal(progress.localChanges.conflicting.length, 0);
  assert.equal(fs.readFileSync(path.join(repo, 'local-notes.txt'), 'utf8'), 'mine', 'untracked file preserved');
});

test('start with an untracked file that collides with the target requires an explicit choice', async (t) => {
  const { repo, state } = await advancedRemoteFixture(t, {
    mutateUpstream: (upstream) => writeFile(upstream, 'collide.txt', 'upstream'),
  });
  writeFile(repo, 'collide.txt', 'local');
  writeSupervisorCapability(repo, { pid: process.pid });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn') });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error_code, 'local_changes_require_mode');
  assert.deepEqual(body.conflicting.map((row) => row.path), ['collide.txt']);
  assert.equal(body.untracked.length, 1);
});

test('start with tracked changes requires an explicit choice instead of a bare worktree_dirty refusal', async (t) => {
  const { repo, state } = await advancedRemoteFixture(t, {
    mutateUpstream: (upstream) => writeFile(upstream, 'other.txt', 'new'),
  });
  writeFile(repo, 'index.txt', 'dirty');
  writeSupervisorCapability(repo, { pid: process.pid });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn') });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error_code, 'local_changes_require_mode');
  assert.deepEqual(body.tracked.map((row) => row.path), ['index.txt']);
});

test('stash mode saves tracked and untracked changes and proceeds', async (t) => {
  const { repo, state, first, second } = await advancedRemoteFixture(t, {
    mutateUpstream: (upstream) => writeFile(upstream, 'other.txt', 'new'),
  });
  writeFile(repo, 'index.txt', 'dirty');
  writeFile(repo, 'local-notes.txt', 'mine');
  writeSupervisorCapability(repo, { pid: process.pid });
  const spawns = [];
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: (payload) => spawns.push(payload) });
  const response = await call('/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'stash' }),
  });
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.from, first);
  assert.equal(body.to, second);
  assert.equal(spawns.length, 1);
  const progress = JSON.parse(fs.readFileSync(path.join(state, 'self-update', 'progress.json'), 'utf8'));
  assert.equal(progress.localChanges.kind, 'stash');
  assert.match(progress.localChanges.stashRef, /^stash@\{\d+\}$/u);
  assert.equal(git(repo, 'status', '--porcelain', '--untracked-files=normal'), '', 'worktree clean after stash');
  assert.match(git(repo, 'stash', 'list'), /workbench-self-update-/u);
});

test('invalid mode values fall back to automatic handling (never a privilege bypass)', async (t) => {
  const { repo, state } = await advancedRemoteFixture(t, {
    mutateUpstream: (upstream) => writeFile(upstream, 'other.txt', 'new'),
  });
  writeFile(repo, 'index.txt', 'dirty');
  writeSupervisorCapability(repo, { pid: process.pid });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn') });
  const response = await call('/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'delete-everything' }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'local_changes_require_mode');
});

test('check classifies local changes against the fetched target', async (t) => {
  const { repo, state } = await advancedRemoteFixture(t, {
    mutateUpstream: (upstream) => writeFile(upstream, 'other.txt', 'new'),
  });
  writeFile(repo, 'local-notes.txt', 'mine');
  const { call } = await serve(t, { repoRoot: repo, stateDir: state });
  const response = await call('/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.behind, 1);
  assert.equal(body.localChanges.requiresChoice, false, 'non-conflicting untracked file needs no choice');
  assert.deepEqual(body.localChanges.untracked.map((row) => row.path), ['local-notes.txt']);
  writeFile(repo, 'index.txt', 'dirty');
  const second = await call('/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const secondBody = await second.json();
  assert.equal(secondBody.localChanges.requiresChoice, true, 'tracked changes require an explicit choice');
  assert.deepEqual(secondBody.localChanges.tracked.map((row) => row.path), ['index.txt']);
});

test('check fetches a local remote and reports behind counts', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const upstream = tmpDir(t, 'wb-su-upstream-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  gitInit(upstream);
  git(upstream, 'remote', 'add', 'updatetest', bare);
  git(upstream, 'fetch', '-q', 'updatetest', 'main');
  git(upstream, 'reset', '-q', '--hard', 'updatetest/main');
  writeFile(upstream, 'index.txt', 'two');
  commit(upstream, 'second');
  git(upstream, 'push', '-q', 'updatetest', 'main');
  writeConfig(state, { remote: 'updatetest' });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn') });
  const check = await (await call('/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  assert.equal(check.ok, true);
  assert.equal(check.behind, 1);
  assert.equal(check.ahead, 0);
  assert.equal(check.upToDate, false);
});

test('status reflects the last verified check target, not a stale remote-tracking ref (A2)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const upstream = tmpDir(t, 'wb-su-upstream-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  gitInit(upstream);
  git(upstream, 'remote', 'add', 'updatetest', bare);
  git(upstream, 'fetch', '-q', 'updatetest', 'main');
  git(upstream, 'reset', '-q', '--hard', 'updatetest/main');
  writeFile(upstream, 'index.txt', 'two');
  commit(upstream, 'second');
  git(upstream, 'push', '-q', 'updatetest', 'main');
  // Point the local remote-tracking ref at HEAD (stale): a snapshot computed
  // against it would report behind=0 / upToDate=true even though the bare
  // remote actually has one newer commit. /status must never trust that.
  git(repo, 'update-ref', 'refs/remotes/updatetest/main', firstCommit);
  writeConfig(state, { remote: 'updatetest' });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn') });
  const before = await (await call('/status')).json();
  assert.equal(before.ok, true);
  assert.equal(before.upToDate, null, 'stale remote-tracking ref must not fake upToDate=true');
  assert.equal(before.behind, null);
  const check = await (await call('/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  assert.equal(check.ok, true);
  assert.equal(check.behind, 1);
  assert.equal(check.upToDate, false);
  const after = await (await call('/status')).json();
  assert.equal(after.behind, 1, '/status must reflect the verified /check target');
  assert.equal(after.ahead, 0);
  assert.equal(after.upToDate, false, '/status must not report upToDate=true after /check found an update');
  assert.equal(after.commit, firstCommit);
});

test('tightenStateAcl aborts before touching any ACL when the running-account SID cannot be resolved (A3)', async (t) => {
  const base = tmpDir(t, 'wb-su-acl-');
  const paths = { dir: path.join(base, 'state', 'self-update') };
  const calls = [];
  const fakeRun = async (exe) => {
    calls.push(exe);
    return { ok: false, stdout: '', stderr: 'probe failed' };
  };
  const ok = await tightenStateAcl(paths, { runProcessAsync: fakeRun });
  assert.equal(ok, false);
  assert.deepEqual(calls, ['powershell.exe'], 'must abort after the SID probe, before any icacls');
  assert.equal(fs.existsSync(paths.dir), false, 'must not create the state directory when the SID is unknown');
});

test('an explicit /check settles the pending boot reconciliation so a later /status stays poll-free (A4)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  writeFile(repo, 'index.txt', 'two');
  const secondCommit = commit(repo, 'second');
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: firstCommit, commitShort: firstCommit.slice(0, 7),
    dirty: true, trackedChanges: [{ path: 'index.txt' }], untracked: [],
    behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  writeConfig(state, { remote: 'updatetest' });
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  const previousBranch = process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
  try {
    process.env.HASHI_WORKBENCH_SOURCE_COMMIT = secondCommit;
    process.env.HASHI_WORKBENCH_SOURCE_BRANCH = 'main';
    let gitLaunchCount = 0;
    const countingGit = (args) => {
      gitLaunchCount += 1;
      try {
        const stdout = execFileSync('git', args, { encoding: 'utf8', windowsHide: true });
        return { ok: true, stdout, stderr: '' };
      } catch (error) {
        return { ok: false, stdout: '', stderr: String(error?.stderr || error?.message || ''), status: Number(error?.status || 1) };
      }
    };
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: countingGit, spawnSidecar: () => assert.fail('must not spawn') });
    const check = await (await call('/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    assert.equal(check.ok, true);
    assert.equal(check.behind, 0);
    gitLaunchCount = 0;
    const status = await (await call('/status')).json();
    assert.equal(gitLaunchCount, 0, 'status launched git although the boot reconcile was already settled by /check');
    assert.equal(status.checkoutStale, false);
    assert.equal(status.commit, secondCommit);
    assert.equal(status.dirty, false);
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
    if (previousBranch === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_BRANCH;
    else process.env.HASHI_WORKBENCH_SOURCE_BRANCH = previousBranch;
  }
});

test('concurrent /status and /check both await the boot reconciliation (A4 race)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  writeFile(repo, 'index.txt', 'two');
  const secondCommit = commit(repo, 'second');
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: firstCommit, commitShort: firstCommit.slice(0, 7),
    dirty: false, trackedChanges: [], untracked: [],
    behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }), 'utf8');

  // Controllable gate: the FIRST `git status --porcelain -z` is the boot
  // reconciliation's snapshot probe. It blocks until released, so we can prove
  // a later /check waits for the SAME reconciliation instead of bypassing it
  // (the old code cleared the shared reference before awaiting, letting a
  // concurrent caller skip the still-running startup refresh).
  let statusCalls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const gitExec = async (argv) => {
    const sub = argv[2];
    if (sub === 'status' && argv.includes('--porcelain')) {
      statusCalls += 1;
      if (statusCalls === 1) await gate;
    }
    const stdout = execFileSync('git', argv, { encoding: 'utf8', windowsHide: true });
    return { ok: true, stdout: stdout.trim(), stderr: '' };
  };

  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  process.env.HASHI_WORKBENCH_SOURCE_COMMIT = secondCommit;
  try {
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec, spawnSidecar: () => assert.fail('must not spawn') });
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const statusP = call('/status');
    await sleep(120); // let /status reach (and block on) the gated reconciliation
    const checkP = call('/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const raced = await Promise.race([
      checkP.then(() => 'resolved'),
      sleep(300).then(() => 'timeout'),
    ]);
    assert.equal(raced, 'timeout', '/check must await the same boot reconciliation, not bypass it');
    release();
    const [statusRes, checkRes] = await Promise.all([statusP, checkP]);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.commit, secondCommit, '/status must observe the post-reconcile checkout');
    // No remote configured: /check only reaches fetch after the reconcile settles, then fails closed.
    assert.equal(checkRes.status, 502);
    assert.equal((await checkRes.json()).error_code, 'remote_not_found');
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
  }
});

test('a successful update invalidates the previous /check counters (A2 stale check.json)', async (t) => {
  const state = tmpDir(t, 'wb-su-state-');
  const commitA = 'a'.repeat(40);
  const commitB = 'b'.repeat(40);

  const makeGit = ({ head, target }) => async (argv) => {
    const sub = argv[2];
    const a3 = argv[3];
    if (sub === 'branch' && a3 === '--show-current') return { ok: true, stdout: 'main', stderr: '' };
    if (sub === 'rev-parse') {
      if (a3 === 'HEAD') return { ok: true, stdout: head, stderr: '' };
      if (a3 === 'FETCH_HEAD') return { ok: true, stdout: target, stderr: '' };
      return { ok: true, stdout: '', stderr: '' };
    }
    if (sub === 'status' && a3 === '--porcelain') return { ok: true, stdout: '', stderr: '' };
    if (sub === 'remote') {
      if (a3 === 'get-url') return { ok: true, stdout: 'https://github.com/example/workbench.git', stderr: '' };
      return { ok: true, stdout: 'origin', stderr: '' };
    }
    if (sub === 'rev-list' && a3 === '--left-right') {
      const refArg = argv[argv.length - 1];
      if (refArg.includes('refs/remotes/')) return { ok: true, stdout: '0\t0', stderr: '' };
      return { ok: true, stdout: '0\t1', stderr: '' };
    }
    if (sub === 'fetch') return { ok: true, stdout: '', stderr: '' };
    if (sub === 'cat-file') return { ok: true, stdout: '', stderr: '' };
    if (sub === 'diff') return { ok: true, stdout: '', stderr: '' };
    return { ok: true, stdout: '', stderr: '' };
  };

  // Pre-deploy: checkout is A. /check verifies target B => behind=1.
  {
    const repo = tmpDir(t, 'wb-su-repo-a-');
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: makeGit({ head: commitA, target: commitB }), spawnSidecar: () => assert.fail('must not spawn') });
    const check = await (await call('/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    assert.equal(check.ok, true);
    assert.equal(check.behind, 1);
    assert.equal(check.upToDate, false);
    const status = await (await call('/status')).json();
    assert.equal(status.behind, 1, '/status reflects the verified check while checkout still matches');
    assert.equal(status.upToDate, false);
  }

  // Post-deploy: checkout is now B (runtime identity = B). The persisted
  // snapshot still describes A, so boot reconciliation refreshes it to B. The
  // old check.json was written for checkout A and must NOT keep showing behind=1.
  const previousCommit = process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
  process.env.HASHI_WORKBENCH_SOURCE_COMMIT = commitB;
  try {
    const repo = tmpDir(t, 'wb-su-repo-b-');
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: makeGit({ head: commitB, target: commitB }), spawnSidecar: () => assert.fail('must not spawn') });
    const status = await (await call('/status')).json();
    assert.equal(status.commit, commitB);
    assert.equal(status.behind, null, 'stale behind=1 must be dropped after a successful update');
    assert.equal(status.upToDate, null, 'stale check must not fabricate upToDate=true');
  } finally {
    if (previousCommit === undefined) delete process.env.HASHI_WORKBENCH_SOURCE_COMMIT;
    else process.env.HASHI_WORKBENCH_SOURCE_COMMIT = previousCommit;
  }
});

test('stale /check counters are dropped on rollback, remote switch and branch switch (A2)', async (t) => {
  const commitA = 'a'.repeat(40);
  const commitB = 'b'.repeat(40);

  const scenarios = [
    { name: 'rollback B->A invalidates a B-record', checkout: commitA, checkCheckout: commitB, config: {}, expectTrusted: false },
    { name: 'remote switch invalidates an old-remote record', checkout: commitA, checkCheckout: commitA, config: { remote: 'upstream' }, expectTrusted: false },
    { name: 'branch switch invalidates an old-branch record', checkout: commitA, checkCheckout: commitA, config: { branch: 'dev' }, expectTrusted: false },
    { name: 'matching checkout keeps the counters', checkout: commitA, checkCheckout: commitA, config: {}, expectTrusted: true },
  ];

  for (const scenario of scenarios) {
    const state = tmpDir(t, 'wb-su-state-');
    const repo = tmpDir(t, 'wb-su-repo-');
    const dir = path.join(state, 'self-update');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
      branch: 'main', commit: scenario.checkout, commitShort: scenario.checkout.slice(0, 7),
      dirty: false, trackedChanges: [], untracked: [],
      behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
    }), 'utf8');
    fs.writeFileSync(path.join(dir, 'check.json'), JSON.stringify({
      checkedAt: new Date().toISOString(), behind: 1, ahead: 0, target: commitB,
      checkoutCommit: scenario.checkCheckout, remote: 'origin', branch: 'main',
      localChanges: { tracked: [], untracked: [], conflicting: [], requiresChoice: false, statusUnknown: false },
    }), 'utf8');
    if (scenario.config && Object.keys(scenario.config).length) writeConfig(state, scenario.config);
    const gitExec = async (argv) => {
      const sub = argv[2];
      const a3 = argv[3];
      if (sub === 'branch' && a3 === '--show-current') return { ok: true, stdout: 'main', stderr: '' };
      if (sub === 'rev-parse' && a3 === 'HEAD') return { ok: true, stdout: scenario.checkout, stderr: '' };
      if (sub === 'status' && a3 === '--porcelain') return { ok: true, stdout: '', stderr: '' };
      if (sub === 'remote') {
        if (a3 === 'get-url') return { ok: true, stdout: 'https://github.com/example/workbench.git', stderr: '' };
        return { ok: true, stdout: 'origin', stderr: '' };
      }
      return { ok: true, stdout: '', stderr: '' };
    };
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec, spawnSidecar: () => assert.fail('must not spawn') });
    const status = await (await call('/status')).json();
    if (scenario.expectTrusted) {
      assert.equal(status.behind, 1, `${scenario.name}: matching checkout keeps the counters`);
      assert.equal(status.upToDate, false);
    } else {
      assert.equal(status.behind, null, `${scenario.name}: stale counters must be dropped`);
      assert.equal(status.upToDate, null, `${scenario.name}: must not fabricate upToDate=true`);
    }
  }
});

test('start refuses when local main has unpublished commits', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const upstream = tmpDir(t, 'wb-su-upstream-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  gitInit(upstream);
  git(upstream, 'remote', 'add', 'updatetest', bare);
  git(upstream, 'fetch', '-q', 'updatetest', 'main');
  git(upstream, 'reset', '-q', '--hard', 'updatetest/main');
  writeFile(upstream, 'index.txt', 'two');
  commit(upstream, 'second');
  git(upstream, 'push', '-q', 'updatetest', 'main');
  writeFile(repo, 'local.txt', 'unpublished');
  commit(repo, 'unpublished local');
  writeConfig(state, { remote: 'updatetest' });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn') });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'divergent_history');
});

test('start spawns the sidecar with the fetched target and records queued progress', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const upstream = tmpDir(t, 'wb-su-upstream-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  gitInit(upstream);
  git(upstream, 'remote', 'add', 'updatetest', bare);
  git(upstream, 'fetch', '-q', 'updatetest', 'main');
  git(upstream, 'reset', '-q', '--hard', 'updatetest/main');
  writeFile(upstream, 'index.txt', 'two');
  const secondCommit = commit(upstream, 'second');
  git(upstream, 'push', '-q', 'updatetest', 'main');
  writeConfig(state, { remote: 'updatetest' });
  writeSupervisorCapability(repo, { pid: process.pid });
  const spawns = [];
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: (payload) => spawns.push(payload) });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.from, firstCommit);
  assert.equal(body.to, secondCommit);
  assert.equal(spawns.length, 1);
  const spawned = spawns[0];
  assert.ok(String(spawned.script).endsWith(`scripts${path.sep}self_update.mjs`));
  assert.ok(spawned.args.includes('--repo-root'));
  assert.ok(spawned.args.includes('--target'));
  assert.ok(spawned.args.includes(secondCommit));
  const progress = JSON.parse(fs.readFileSync(path.join(state, 'self-update', 'progress.json'), 'utf8'));
  assert.equal(progress.phase, 'queued');
  assert.equal(progress.to, secondCommit);
});

test('cancel writes the cancel flag while an update is running', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({
    phase: 'fetching', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }), 'utf8');
  fs.writeFileSync(path.join(dir, 'lock.json'), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), 'utf8');
  const { call } = await serve(t, { repoRoot: repo, stateDir: state });
  const cancel = await (await call('/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  assert.equal(cancel.ok, true);
  assert.equal(cancel.cancelled, true);
  assert.equal(fs.existsSync(path.join(dir, 'cancel.flag')), true);
  const start = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(start.status, 409);
  assert.equal((await start.json()).error_code, 'update_in_progress');
});

test('status performs zero child-process launches (idle polling stays free)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: 'cafebabe', commitShort: 'cafebab',
    dirty: false, behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  const explodingGit = () => { throw new Error('a child process was launched during /status'); };
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: explodingGit });
  const status = await (await call('/status')).json();
  assert.equal(status.ok, true);
  assert.equal(status.commit, 'cafebabe');
  assert.equal(status.commitShort, 'cafebab');
});

test('status reports the supervisor release-gate capability without launching subprocesses', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: 'cafebabe', commitShort: 'cafebab',
    dirty: false, behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  const explodingGit = () => { throw new Error('a child process was launched during /status'); };
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: explodingGit });
  const before = await (await call('/status')).json();
  assert.equal(before.ok, true);
  assert.equal(before.supervisor.gateCapable, false, 'no capability record means a legacy supervisor');
  assert.equal(before.supervisor.migrationRequired, true);
  writeSupervisorCapability(repo, { pid: process.pid });
  const after = await (await call('/status')).json();
  assert.equal(after.supervisor.gateCapable, true);
  assert.equal(after.supervisor.migrationRequired, false);
  assert.equal(after.supervisor.protocolVersion, 1);
  assert.equal(after.supervisor.pid, process.pid);
});

test('status reports a stale capability record as not gate-capable', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const dir = path.join(state, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: 'cafebabe', commitShort: 'cafebab',
    dirty: false, behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }));
  const explodingGit = () => { throw new Error('a child process was launched during /status'); };
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: explodingGit });
  writeSupervisorCapability(repo, { pid: 999999999, protocolVersion: 1 });
  const status = await (await call('/status')).json();
  assert.equal(status.supervisor.gateCapable, false, 'a dead recorded supervisor is not gate-capable');
  assert.equal(status.supervisor.migrationRequired, true);
});

test('start refuses with supervisor_legacy when the running supervisor publishes no capability', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const upstream = tmpDir(t, 'wb-su-upstream-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  gitInit(upstream);
  git(upstream, 'remote', 'add', 'updatetest', bare);
  git(upstream, 'fetch', '-q', 'updatetest', 'main');
  git(upstream, 'reset', '-q', '--hard', 'updatetest/main');
  writeFile(upstream, 'index.txt', 'two');
  commit(upstream, 'second');
  git(upstream, 'push', '-q', 'updatetest', 'main');
  writeConfig(state, { remote: 'updatetest' });
  const { call } = await serve(t, {
    repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn'),
  });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error_code, 'supervisor_legacy');
  assert.ok(String(body.detail).length > 0);
});

// ---------------------------------------------------------------------------
// PR #60 branch/cancellation review round: gate-blocked start, detached HEAD,
// unpublished-commit refusal from a detached HEAD and concurrent API
// responsiveness (asynchronous git on request paths).
// ---------------------------------------------------------------------------

test('start refuses while a previous update left the release gate busy', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  writeConfig(state, {});
  const gateDir = path.join(repo, '.wb-update-release');
  fs.mkdirSync(gateDir, { recursive: true });
  fs.writeFileSync(path.join(gateDir, 'gate.json'), JSON.stringify({
    schema_version: 1, state: 'busy',
    from: 'a'.repeat(40), to: 'a'.repeat(40), branch: 'main',
  }), 'utf8');
  const { call } = await serve(t, {
    repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn'),
  });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'gate_blocks_update');
});

test('start refuses while a previous update locked the gate for recovery', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  writeConfig(state, {});
  const gateDir = path.join(repo, '.wb-update-release');
  fs.mkdirSync(gateDir, { recursive: true });
  fs.writeFileSync(path.join(gateDir, 'gate.json'), JSON.stringify({
    schema_version: 1, state: 'recovery_required', rollback: true, recovery_required: true,
    from: 'a'.repeat(40), to: 'a'.repeat(40), branch: 'main',
  }), 'utf8');
  const { call } = await serve(t, {
    repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn'),
  });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'gate_blocks_update');
});

test('start from a detached HEAD still spawns the sidecar (branch re-attach is the sidecar\'s job)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const upstream = tmpDir(t, 'wb-su-upstream-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  const firstCommit = commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  gitInit(upstream);
  git(upstream, 'remote', 'add', 'updatetest', bare);
  git(upstream, 'fetch', '-q', 'updatetest', 'main');
  git(upstream, 'reset', '-q', '--hard', 'updatetest/main');
  writeFile(upstream, 'index.txt', 'two');
  const secondCommit = commit(upstream, 'second');
  git(upstream, 'push', '-q', 'updatetest', 'main');
  // The deployed checkout is in a detached state (e.g. after a legacy
  // sidecar or an interrupted cutover): the update must still be accepted
  // and the branch ref must stay intact for the sidecar to re-attach.
  git(repo, 'checkout', '-q', '--detach', firstCommit);
  assert.equal(git(repo, 'branch', '--show-current'), '', 'fixture must start detached');
  writeConfig(state, { remote: 'updatetest' });
  writeSupervisorCapability(repo, { pid: process.pid });
  const spawns = [];
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: (payload) => spawns.push(payload) });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.from, firstCommit);
  assert.equal(body.to, secondCommit);
  assert.equal(spawns.length, 1);
});

test('start refuses unpublished local commits even when HEAD is detached', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const upstream = tmpDir(t, 'wb-su-upstream-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  gitInit(upstream);
  git(upstream, 'remote', 'add', 'updatetest', bare);
  git(upstream, 'fetch', '-q', 'updatetest', 'main');
  git(upstream, 'reset', '-q', '--hard', 'updatetest/main');
  writeFile(upstream, 'index.txt', 'two');
  commit(upstream, 'second');
  git(upstream, 'push', '-q', 'updatetest', 'main');
  writeFile(repo, 'local.txt', 'unpublished');
  commit(repo, 'unpublished local');
  git(repo, 'checkout', '-q', '--detach', 'HEAD');
  writeConfig(state, { remote: 'updatetest' });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn') });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'divergent_history');
});

test('other API requests stay responsive while /check runs a slow fetch (asynchronous git)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', 'https://example.invalid/x.git');
  writeConfig(state, { remote: 'updatetest' });
  // Pre-cached snapshot: /status must never need git even on the first call.
  fs.mkdirSync(path.join(state, 'self-update'), { recursive: true });
  fs.writeFileSync(path.join(state, 'self-update', 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: 'cafebabe', commitShort: 'cafebab',
    dirty: false, behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }), 'utf8');
  const slowGit = async (argv) => {
    const joined = argv.join(' ');
    if (joined.includes(' fetch ')) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      return 'fetch-done';
    }
    if (joined.includes('refs/remotes')) return 'cafebabe'.repeat(5);
    if (joined.includes('rev-parse')) return 'cafebabe'.repeat(5);
    if (joined.includes('remote')) {
      if (joined.includes('get-url')) return 'https://example.invalid/x.git';
      return 'updatetest';
    }
    return '';
  };
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, gitExec: slowGit });
  const checkPromise = call('/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const startedAt = Date.now();
  const statusResponse = await call('/status');
  const elapsed = Date.now() - startedAt;
  const status = await statusResponse.json();
  assert.equal(status.ok, true);
  assert.equal(status.commit, 'cafebabe', '/status serves the cached snapshot during a slow check');
  assert.ok(elapsed < 1500, `/status must not wait for the slow fetch (took ${elapsed}ms)`);
  const check = await checkPromise;
  assert.equal(check.status, 200, 'the slow check still completes normally');
});


test('start refuses a pure-ahead HEAD (unpublished commits, remote not advanced) with local_ahead', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  // The remote does NOT advance; only local unpublished commits exist, so the
  // refusal is local_ahead (not divergence).
  git(repo, 'switch', '-c', 'fix/trial');
  writeFile(repo, 'local.txt', 'unpublished');
  commit(repo, 'unpublished local');
  writeConfig(state, { remote: 'updatetest' });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn') });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    ok: false, error_code: 'local_ahead', current_branch: 'fix/trial', target_branch: 'main',
    local_commits: [git(repo, 'rev-parse', '--short', 'HEAD')],
  });
});

test('start refuses unreadable, malformed and unsupported release gates (never permission)', async (t) => {
  const cases = [
    { name: 'unreadable', content: '{ not json', expected: 'unreadable' },
    { name: 'malformed-state', content: JSON.stringify({ schema_version: 1, state: 'weird' }), expected: 'malformed' },
    { name: 'unsupported-schema', content: JSON.stringify({ schema_version: 99, state: 'ready' }), expected: 'unsupported_schema' },
    { name: 'not-an-object', content: '"just a string"', expected: 'malformed' },
  ];
  for (const entry of cases) {
    const repo = tmpDir(t, 'wb-su-repo-');
    const state = tmpDir(t, 'wb-su-state-');
    gitInit(repo);
    writeFile(repo, 'index.txt', 'one');
    commit(repo, 'first');
    const gateDir = path.join(repo, '.wb-update-release');
    fs.mkdirSync(gateDir, { recursive: true });
    fs.writeFileSync(path.join(gateDir, 'gate.json'), entry.content, 'utf8');
    writeConfig(state, {});
    const { call } = await serve(t, { repoRoot: repo, stateDir: state, spawnSidecar: () => assert.fail('must not spawn') });
    const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 409, entry.name);
    const body = await response.json();
    assert.equal(body.error_code, 'gate_blocks_update', entry.name);
    assert.equal(body.gate_state, entry.expected, entry.name);
  }
});

test('status reports the classified release-gate state and the instance repository root', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  const gateDir = path.join(repo, '.wb-update-release');
  fs.mkdirSync(gateDir, { recursive: true });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state });
  fs.writeFileSync(path.join(gateDir, 'gate.json'), JSON.stringify({
    schema_version: 1, state: 'recovery_required', from: 'a'.repeat(40), to: 'a'.repeat(40),
    branch: 'main', sidecar_pid: 0, updated_at: new Date().toISOString(),
  }), 'utf8');
  let response = await call('/status');
  let body = await response.json();
  assert.equal(body.gate.state, 'recovery_required');
  assert.equal(path.resolve(body.repoRoot), path.resolve(repo));
  fs.writeFileSync(path.join(gateDir, 'gate.json'), '{ broken', 'utf8');
  response = await call('/status');
  body = await response.json();
  assert.equal(body.gate.state, 'unreadable');
  fs.rmSync(path.join(gateDir, 'gate.json'), { force: true });
  response = await call('/status');
  body = await response.json();
  assert.equal(body.gate.state, 'absent');
});

test('start refuses when another live instance shares the checkout', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  const bare = path.join(tmpDir(t, 'wb-su-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  git(repo, 'remote', 'add', 'updatetest', bare);
  git(repo, 'push', '-q', 'updatetest', 'main');
  const publisher = tmpDir(t, 'wb-su-pub-');
  git(publisher, 'clone', '-q', bare, publisher);
  git(publisher, 'config', 'user.email', 'test@example.com');
  git(publisher, 'config', 'user.name', 'Test');
  writeFile(publisher, 'index.txt', 'two');
  commit(publisher, 'second');
  git(publisher, 'push', '-q', 'origin', 'main');
  writeConfig(state, { remote: 'updatetest' });
  writeSupervisorCapability(repo, { pid: process.pid, port: 0 });
  const { call } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: () => assert.fail('must not spawn'),
    findOtherInstances: async () => [{ pid: 4242, port: 9001 }],
  });
  const response = await call('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error_code, 'shared_checkout_instances');
  assert.match(body.detail, /4242/);
});

test('a slow ACL operation never freezes other API requests (token save stays asynchronous)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  // Pre-cached snapshot so /status stays child-free during the probe.
  fs.mkdirSync(path.join(state, 'self-update'), { recursive: true });
  fs.writeFileSync(path.join(state, 'self-update', 'snapshot.json'), JSON.stringify({
    branch: 'main', commit: 'cafebabe', commitShort: 'cafebab',
    dirty: false, behind: null, ahead: null, upToDate: null, computedAt: new Date().toISOString(),
  }), 'utf8');
  const slowAcl = async () => {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    return true;
  };
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, tightenStateAcl: slowAcl });
  const startedAt = Date.now();
  const tokenPromise = call('/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'github_pat_exampletoken123' }),
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const statusResponse = await call('/status');
  const statusMs = Date.now() - startedAt;
  assert.equal(statusResponse.status, 200);
  assert.ok(statusMs < 1200, `a concurrent /status took ${statusMs}ms while the ACL was slow`);
  const tokenResponse = await tokenPromise;
  assert.equal(tokenResponse.status, 200);
  const body = await tokenResponse.json();
  assert.equal(body.ok, true);
});

test('an ACL subprocess timeout is never reported as success (fail closed)', async (t) => {
  const repo = tmpDir(t, 'wb-su-repo-');
  const state = tmpDir(t, 'wb-su-state-');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  // Simulates a timed-out icacls/powershell: the token must not persist and
  // the response must be a failure.
  const failingAcl = async () => false;
  const { call, stateDir } = await serve(t, { repoRoot: repo, stateDir: state, tightenStateAcl: failingAcl });
  const response = await call('/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'github_pat_exampletoken123' }),
  });
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.error_code, 'acl_setup_failed');
  const config = JSON.parse(fs.readFileSync(path.join(stateDir, 'self-update', 'config.json'), 'utf8'));
  assert.equal(config.token, '', 'the PAT must never persist without the ACL');
});
