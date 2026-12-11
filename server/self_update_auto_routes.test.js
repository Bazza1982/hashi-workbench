import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createLocalWorkbenchRequestGuard } from './local_workbench_request.js';
import { createSelfUpdateRouter } from './self_update_routes.js';

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }).trim();
}

/**
 * A real git runner that only watches: every `git fetch` the server performs
 * is recorded, so a test can prove that a closed window bought no network
 * round trip. Everything else behaves exactly like the production runner.
 */
function countingGit(fetches) {
  return (args) => {
    if (args.includes('fetch')) fetches.push(args.join(' '));
    const run = spawnSync('git', args, { encoding: 'utf8', windowsHide: true });
    return { ok: run.status === 0, stdout: run.stdout || '', stderr: run.stderr || '', status: run.status };
  };
}

function gitInit(cwd) {
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
}

function writeFile(cwd, name, content = '') {
  const absolute = path.join(cwd, name);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content, 'utf8');
}

function commit(cwd, message) {
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
}

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeConfig(stateDir, value) {
  const dir = path.join(stateDir, 'self-update');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(value), 'utf8');
}

function readConfig(stateDir) {
  const file = path.join(stateDir, 'self-update', 'config.json');
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeSupervisorCapability(repo) {
  const dir = path.join(repo, '.wb-update-release');
  fs.mkdirSync(dir, { recursive: true });
  const infoDir = path.join(repo, '.git', 'info');
  fs.mkdirSync(infoDir, { recursive: true });
  fs.appendFileSync(path.join(infoDir, 'exclude'), '.wb-update-release/\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'supervisor-capability.json'), JSON.stringify({
    schema_version: 1,
    protocol_version: 1,
    pid: process.pid,
    started_at_utc: new Date().toISOString(),
    port: null,
    script_path: 'C:\\workbench\\scripts\\start_workbench_v2_windows_service.ps1',
    script_sha256: '0'.repeat(64),
    written_at_utc: new Date().toISOString(),
  }), 'utf8');
}

async function serve(t, { repoRoot, stateDir, spawnSidecar, findOtherInstances, now, gitExec } = {}) {
  const root = repoRoot || tmpDir(t, 'wb-au-repo-');
  const state = stateDir || tmpDir(t, 'wb-au-state-');
  const app = express();
  app.use('/api', createLocalWorkbenchRequestGuard());
  const router = createSelfUpdateRouter({
    repoRoot: root, stateDir: state, spawnSidecar,
    gitExec,
    findOtherInstances: findOtherInstances || (() => []),
    // The periodic timer is not started here: the tests tick explicitly.
    autoUpdate: false,
    now,
  });
  app.use('/api/self-update', express.json({ limit: '16kb' }), router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/self-update`;
  return {
    base, repoRoot: root, stateDir: state, router,
    call: async (route, options = {}) => fetch(base + route, {
      ...options,
      headers: { Accept: 'application/json', ...(options.headers || {}) },
    }),
  };
}

/** A checkout whose remote really has one more commit waiting. */
async function remoteFixture(t, { newCommit = true, token = 'ghp_example_token' } = {}) {
  const repo = tmpDir(t, 'wb-au-repo-');
  const bare = path.join(tmpDir(t, 'wb-au-bare-'), 'remote.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  gitInit(repo);
  writeFile(repo, 'index.txt', 'one');
  commit(repo, 'first');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main');
  if (newCommit) {
    const upstream = tmpDir(t, 'wb-au-upstream-');
    gitInit(upstream);
    git(upstream, 'remote', 'add', 'origin', bare);
    git(upstream, 'fetch', '-q', 'origin', 'main');
    git(upstream, 'reset', '-q', '--hard', 'origin/main');
    writeFile(upstream, 'next.txt', 'two');
    commit(upstream, 'second');
    git(upstream, 'push', '-q', 'origin', 'main');
  }
  const state = tmpDir(t, 'wb-au-state-');
  writeConfig(state, { remote: 'origin', branch: 'main', token });
  writeSupervisorCapability(repo);
  return { repo, state, bare };
}

// 10:00 local on a fixed date, inside 0900-1700.
const INSIDE = new Date('2026-12-01T10:00:00').getTime();

test('GET /auto reports a switched-off window by default, without inventing a token', async (t) => {
  const { call } = await serve(t);
  const response = await call('/auto');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.enabled, false);
  assert.equal(body.start, '');
  assert.equal(body.end, '');
  assert.equal(body.invalid, false);
  assert.equal(body.in_window, false);
  assert.equal(body.token_available, false);
  assert.equal(body.last, null);
});

test('saving a cross-midnight window persists it across a server restart', async (t) => {
  const state = tmpDir(t, 'wb-au-state-');
  const first = await serve(t, { stateDir: state });
  const saved = await first.call('/auto', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, start: '23:30', end: '01:30' }),
  });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.equal(savedBody.enabled, true);
  // 'HH:MM' from the time input is stored in the HHMM shape.
  assert.equal(savedBody.start, '2330');
  assert.equal(savedBody.end, '0130');
  assert.equal(readConfig(state).autoEnabled, true);

  // A brand-new router (a restarted process) reads the same setting back.
  const second = await serve(t, { stateDir: state });
  const reloaded = await (await second.call('/auto')).json();
  assert.equal(reloaded.enabled, true);
  assert.equal(reloaded.start, '2330');
  assert.equal(reloaded.end, '0130');
});

test('a malformed or zero-length window is refused and nothing is stored', async (t) => {
  const state = tmpDir(t, 'wb-au-state-');
  const { call } = await serve(t, { stateDir: state });
  const malformed = await call('/auto', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, start: '9am', end: '0130' }),
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error_code, 'auto_window_invalid');

  const zeroLength = await call('/auto', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, start: '12:00', end: '12:00' }),
  });
  assert.equal(zeroLength.status, 400);
  assert.equal((await zeroLength.json()).error_code, 'auto_window_empty');
  assert.equal(readConfig(state).autoEnabled, undefined, 'a refused save stores no setting at all');
});

test('switching the window off keeps the stored times but stops the automatic path', async (t) => {
  const state = tmpDir(t, 'wb-au-state-');
  // 10:00 is inside the stored 0900-1700 times, so a switched-off window still
  // looking "in window" would fail here whatever the runner's timezone is.
  const { call } = await serve(t, { stateDir: state, now: () => INSIDE });
  await call('/auto', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, start: '0900', end: '1700' }),
  });
  const off = await call('/auto', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false, start: '0900', end: '1700' }),
  });
  const body = await off.json();
  assert.equal(body.enabled, false);
  assert.equal(body.start, '0900');
  assert.equal(body.in_window, false);
});

test('GET /auto surfaces the token requirement and the last attempt verbatim', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, {
    remote: 'origin', branch: 'main', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
    autoLast: { windowKey: '2026-12-01', at: '2026-12-01T02:00:00.000Z', finishedAt: '2026-12-01T02:00:05.000Z', result: 'failed', detail: 'fetch_failed' },
  });
  const { call } = await serve(t, { repoRoot: repo, stateDir: state });
  const body = await (await call('/auto')).json();
  assert.equal(body.token_available, true);
  assert.equal(body.last.result, 'failed');
  assert.equal(body.last.detail, 'fetch_failed');

  writeConfig(state, { remote: 'origin', branch: 'main', token: '' });
  const noToken = await (await call('/auto')).json();
  assert.equal(noToken.token_available, false);
});

test('a tick inside the window drives the SAME start handler and spawns one sidecar', async (t) => {
  const { repo, state } = await remoteFixture(t);
  const spawns = [];
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: (payload) => spawns.push(payload),
    now: () => INSIDE,
  });
  writeConfig(state, { remote: 'origin', branch: 'main', token: 'ghp_example_token', autoEnabled: true, autoStart: '0900', autoEnd: '1700' });
  const outcome = await router.autoUpdate.tick();
  assert.equal(outcome.reason, 'started');
  assert.equal(spawns.length, 1, 'the automatic path must use the existing update entry point');
  const progress = JSON.parse(fs.readFileSync(path.join(state, 'self-update', 'progress.json'), 'utf8'));
  assert.equal(progress.phase, 'queued');
  assert.equal(readConfig(state).autoLast.result, 'started');

  // Same window, second tick: no second update.
  const again = await router.autoUpdate.tick();
  assert.equal(again.reason, 'already_attempted');
  assert.equal(spawns.length, 1);
});

test('a tick with nothing new reports up_to_date and never restarts', async (t) => {
  const { repo, state } = await remoteFixture(t, { newCommit: false });
  writeConfig(state, { remote: 'origin', branch: 'main', token: 'ghp_example_token', autoEnabled: true, autoStart: '0900', autoEnd: '1700' });
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: () => assert.fail('nothing new: a restart must not be requested'),
    now: () => INSIDE,
  });
  const outcome = await router.autoUpdate.tick();
  assert.equal(outcome.reason, 'up_to_date');
  assert.equal(readConfig(state).autoLast.result, 'up_to_date');
  assert.equal(fs.existsSync(path.join(state, 'self-update', 'progress.json')), false);
});

test('a tick outside the window never touches git or the update path', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, { remote: 'origin', branch: 'main', token: 'ghp_example_token', autoEnabled: true, autoStart: '0900', autoEnd: '1700' });
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: () => assert.fail('outside the window nothing may start'),
    now: () => new Date('2026-12-01T20:00:00').getTime(),
  });
  const outcome = await router.autoUpdate.tick();
  assert.equal(outcome.reason, 'outside_window');
  assert.equal(fs.existsSync(path.join(state, 'self-update', 'progress.json')), false);
});

test('a refused automatic update keeps the handler error code, never a success', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, { remote: 'origin', branch: 'main', token: 'ghp_example_token', autoEnabled: true, autoStart: '0900', autoEnd: '1700' });
  // A dirty tracked file makes the existing handler refuse with its own code.
  writeFile(repo, 'index.txt', 'dirty');
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: () => assert.fail('a refused update must not spawn the sidecar'),
    now: () => INSIDE,
  });
  const outcome = await router.autoUpdate.tick();
  assert.equal(outcome.reason, 'failed');
  assert.equal(readConfig(state).autoLast.result, 'failed');
  assert.equal(readConfig(state).autoLast.detail, 'local_changes_require_mode');
});

// ---- round 1 review: the automatic path may never outlive its window -------

test('a window that closed during the handler starts nothing and is recorded as not run', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, {
    remote: 'origin', branch: 'main', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
  });
  const spawns = [];
  // First read decides "inside the window" (16:59:59-ish); every read the
  // shared handler makes afterwards already sees 17:00:30.
  let clockReads = 0;
  const justAfter = new Date('2026-12-01T17:00:30').getTime();
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: (payload) => spawns.push(payload),
    now: () => (clockReads++ === 0 ? INSIDE : justAfter),
  });
  const outcome = await router.autoUpdate.tick();
  assert.equal(outcome.reason, 'not_run');
  assert.equal(spawns.length, 0, 'a closed window must never spawn the sidecar');
  assert.equal(fs.existsSync(path.join(state, 'self-update', 'progress.json')), false,
    'nothing may be published as queued after the window closed');
  const last = readConfig(state).autoLast;
  assert.equal(last.result, 'not_run');
  assert.equal(last.detail, 'window_closed');
});

test('switching the window off during the handler stops the start', async (t) => {
  const cases = [
    { name: 'off', patch: { autoEnabled: false }, detail: 'disabled' },
  ];
  for (const scenario of cases) {
    const { repo, state } = await remoteFixture(t);
    const base = {
      remote: 'origin', branch: 'main', token: 'ghp_example_token',
      autoEnabled: true, autoStart: '0900', autoEnd: '1700',
    };
    writeConfig(state, base);
    const spawns = [];
    const { router } = await serve(t, {
      repoRoot: repo, stateDir: state,
      spawnSidecar: (payload) => spawns.push(payload),
      now: () => INSIDE,
      // A real point inside the shared handler, after the network work: the
      // user saves the settings (or the token is removed) right here.
      findOtherInstances: async () => {
        writeConfig(state, { ...base, ...scenario.patch });
        return [];
      },
    });
    const outcome = await router.autoUpdate.tick();
    assert.equal(outcome.reason, 'not_run', scenario.name);
    assert.equal(readConfig(state).autoLast.detail, scenario.detail, scenario.name);
    assert.equal(spawns.length, 0, scenario.name);
    assert.equal(fs.existsSync(path.join(state, 'self-update', 'progress.json')), false, scenario.name);
  }
});

// ---- round 1 review: the automatic result belongs to that attempt ----------

test('a later manual update never rewrites the recorded automatic result', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, {
    remote: 'origin', branch: 'main', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
  });
  const spawns = [];
  const { call, router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: (payload) => spawns.push(payload),
    now: () => INSIDE,
  });
  const progressFile = path.join(state, 'self-update', 'progress.json');
  assert.equal((await router.autoUpdate.tick()).reason, 'started');
  const queued = JSON.parse(fs.readFileSync(progressFile, 'utf8'));
  assert.equal(queued.autoWindowKey, readConfig(state).autoLast.windowKey,
    'the queued record must carry the occurrence it was started for');

  // The sidecar finishes successfully.
  fs.writeFileSync(progressFile, JSON.stringify({
    ...queued, phase: 'done', verified: true,
    completedAt: '2026-12-01T02:05:00.000Z', updatedAt: '2026-12-01T02:05:00.000Z',
  }), 'utf8');
  let payload = await (await call('/auto')).json();
  assert.equal(payload.last.result, 'succeeded');
  assert.equal(payload.lastRun.phase, 'done');

  // A later MANUAL click runs the same handler; its record carries no key.
  const manual = await call('/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'auto' }),
  });
  assert.equal(manual.status, 202);
  const manualProgress = JSON.parse(fs.readFileSync(progressFile, 'utf8'));
  assert.equal(manualProgress.autoWindowKey, undefined,
    'a manual run must not be stamped as an automatic one');
  fs.writeFileSync(progressFile, JSON.stringify({
    ...manualProgress, phase: 'failed', step: 'install', error: 'npm install failed',
    failedAt: '2026-12-01T02:20:00.000Z', updatedAt: '2026-12-01T02:20:00.000Z',
  }), 'utf8');

  payload = await (await call('/auto')).json();
  assert.equal(payload.last.result, 'succeeded', 'a manual failure is not the automatic result');
  assert.equal(payload.last.detail, '');
  assert.equal(payload.lastRun, null, 'a manual record is never presented as this automatic attempt');

  // The recorded outcome also survives a restart (both files persist).
  const restarted = await serve(t, { repoRoot: repo, stateDir: state });
  const reloaded = await (await restarted.call('/auto')).json();
  assert.equal(reloaded.last.result, 'succeeded');
  assert.equal(spawns.length, 2);
});

test('a cancelled automatic run is recorded as cancelled for that attempt', async (t) => {
  const { repo, state } = await remoteFixture(t);
  const windowKey = '2026-12-01';
  writeConfig(state, {
    remote: 'origin', branch: 'main', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
    autoLast: { windowKey, at: '2026-12-01T02:00:00.000Z', finishedAt: '', result: 'started', detail: '' },
  });
  fs.mkdirSync(path.join(state, 'self-update'), { recursive: true });
  fs.writeFileSync(path.join(state, 'self-update', 'progress.json'), JSON.stringify({
    phase: 'cancelled', cancelledAt: '2026-12-01T02:03:00.000Z', updatedAt: '2026-12-01T02:03:00.000Z',
    autoWindowKey: windowKey, from: 'a'.repeat(40), to: 'b'.repeat(40),
  }), 'utf8');
  const { call } = await serve(t, { repoRoot: repo, stateDir: state, now: () => INSIDE });
  const payload = await (await call('/auto')).json();
  assert.equal(payload.last.result, 'cancelled');
});

// ---- round 1 review: the automatic path is pinned to main ------------------

test('the automatic check follows main, never a configured preview branch', async (t) => {
  const { repo, state, bare } = await remoteFixture(t, { newCommit: false });
  // A preview branch that IS ahead of main.
  const upstream = tmpDir(t, 'wb-au-preview-');
  gitInit(upstream);
  git(upstream, 'remote', 'add', 'origin', bare);
  git(upstream, 'fetch', '-q', 'origin', 'main');
  git(upstream, 'reset', '-q', '--hard', 'origin/main');
  git(upstream, 'checkout', '-q', '-b', 'preview');
  writeFile(upstream, 'preview.txt', 'p');
  commit(upstream, 'preview work');
  git(upstream, 'push', '-q', 'origin', 'preview');
  writeConfig(state, {
    remote: 'origin', branch: 'preview', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
  });
  const spawns = [];
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: (payload) => spawns.push(payload),
    now: () => INSIDE,
  });
  const outcome = await router.autoUpdate.tick();
  assert.equal(outcome.reason, 'up_to_date', 'main has nothing new, so nothing may run');
  assert.equal(spawns.length, 0);
  assert.equal(readConfig(state).autoLast.result, 'up_to_date');
});

test('an automatic start pins the sidecar to main even when another branch is configured', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, {
    remote: 'origin', branch: 'preview', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
  });
  const spawns = [];
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: (payload) => spawns.push(payload),
    now: () => INSIDE,
  });
  assert.equal((await router.autoUpdate.tick()).reason, 'started');
  const args = spawns[0].args;
  const at = args.indexOf('--branch');
  assert.notEqual(at, -1, 'the sidecar is always told which branch to follow');
  assert.equal(args[at + 1], 'main');
  const progress = JSON.parse(fs.readFileSync(path.join(state, 'self-update', 'progress.json'), 'utf8'));
  assert.equal(progress.branch, 'main');
});

// ---- round 2 review: a closed window buys no new fetch ---------------------

test('a window that closes after the check fetch never buys a second fetch', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, {
    remote: 'origin', branch: 'main', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
  });
  const fetches = [];
  const spawns = [];
  let clockReads = 0;
  const justAfter = new Date('2026-12-01T17:00:05').getTime();
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: (payload) => spawns.push(payload),
    gitExec: countingGit(fetches),
    // The decision, the scheduler's re-check AND the check fetch's own
    // last-moment guard are still inside the window; the handler's re-check
    // happens after 17:00:00.
    now: () => (clockReads++ < 3 ? INSIDE : justAfter),
  });
  const outcome = await router.autoUpdate.tick();
  assert.equal(outcome.reason, 'not_run');
  assert.equal(outcome.detail, 'window_closed');
  assert.equal(fetches.length, 1,
    'the check fetch ran inside the window; a closed window must not start another one');
  assert.equal(spawns.length, 0);
  assert.equal(fs.existsSync(path.join(state, 'self-update', 'progress.json')), false);
  assert.equal(readConfig(state).autoLast.result, 'not_run');
});

// ---- round 2 review: a manual click may not erase the automatic outcome ----

test('an automatic failure survives a manual start issued before the panel is read', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, {
    remote: 'origin', branch: 'main', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
  });
  const spawns = [];
  const { call, router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: (payload) => spawns.push(payload),
    now: () => INSIDE,
  });
  const progressFile = path.join(state, 'self-update', 'progress.json');
  assert.equal((await router.autoUpdate.tick()).reason, 'started');
  const queued = JSON.parse(fs.readFileSync(progressFile, 'utf8'));

  // The sidecar fails. The panel is deliberately NEVER read here - no GET
  // /auto and no periodic reconcile - so the recorded result is still
  // "started" and the terminal state lives only in progress.json.
  fs.writeFileSync(progressFile, JSON.stringify({
    ...queued, phase: 'failed', step: 'install', error: 'npm install failed',
    failedAt: '2026-12-01T02:20:00.000Z', updatedAt: '2026-12-01T02:20:00.000Z',
  }), 'utf8');
  assert.equal(readConfig(state).autoLast.result, 'started', 'nothing adopted it yet');

  // A manual click arrives first and replaces the shared progress record.
  const manual = await call('/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'auto' }),
  });
  assert.equal(manual.status, 202);
  const manualProgress = JSON.parse(fs.readFileSync(progressFile, 'utf8'));
  assert.equal(manualProgress.autoWindowKey, undefined, 'the manual record carries no window key');

  // The FIRST panel read still reports the automatic failure and its reason.
  const payload = await (await call('/auto')).json();
  assert.equal(payload.last.result, 'failed');
  assert.equal(payload.last.detail, 'npm install failed');
  assert.equal(payload.lastRun, null, 'the manual record is never shown as this automatic attempt');
  assert.equal(spawns.length, 2);
});

// ---- round 3 review: the last check sits immediately before `git fetch` -----

test('a window that closes while the check resolves the remote buys no fetch at all', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, {
    remote: 'origin', branch: 'main', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
  });
  const fetches = [];
  const spawns = [];
  let crossed = false;
  const justAfter = new Date('2026-12-01T17:00:00').getTime();
  const base = countingGit(fetches);
  // The interleaving from the review: eligibility passed at 16:59:59 and the
  // clock crossed 17:00:00 while `git remote get-url` was being resolved.
  const gitExec = (args) => {
    const run = base(args);
    if (!crossed && args.includes('get-url')) crossed = true;
    return run;
  };
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: (payload) => spawns.push(payload),
    gitExec,
    now: () => (crossed ? justAfter : INSIDE),
  });
  const outcome = await router.autoUpdate.tick();
  assert.equal(outcome.reason, 'not_run');
  assert.equal(outcome.detail, 'window_closed');
  assert.equal(fetches.length, 0, 'a window that closed during preparation must buy no fetch');
  assert.equal(spawns.length, 0);
  assert.equal(fs.existsSync(path.join(state, 'self-update', 'progress.json')), false);
  assert.equal(readConfig(state).autoLast.result, 'not_run');
});

test('a window that closes while the handler prepares its fetch keeps that fetch unspent', async (t) => {
  const { repo, state } = await remoteFixture(t);
  writeConfig(state, {
    remote: 'origin', branch: 'main', token: 'ghp_example_token',
    autoEnabled: true, autoStart: '0900', autoEnd: '1700',
  });
  const fetches = [];
  const spawns = [];
  let crossed = false;
  let urlsAfterFetch = 0;
  const justAfter = new Date('2026-12-01T17:00:00').getTime();
  const base = countingGit(fetches);
  const gitExec = (args) => {
    const run = base(args);
    // Remote resolution #2 after the check fetch belongs to fetchRemote itself,
    // i.e. it is the preparation of the handler's own fetch.
    if (!crossed && args.includes('get-url') && fetches.length === 1) {
      urlsAfterFetch += 1;
      if (urlsAfterFetch === 2) crossed = true;
    }
    return run;
  };
  const { router } = await serve(t, {
    repoRoot: repo, stateDir: state,
    spawnSidecar: (payload) => spawns.push(payload),
    gitExec,
    now: () => (crossed ? justAfter : INSIDE),
  });
  const outcome = await router.autoUpdate.tick();
  assert.equal(outcome.reason, 'not_run');
  assert.equal(outcome.detail, 'window_closed');
  assert.equal(fetches.length, 1,
    'the in-window check fetch ran; a closed window must not add a second one');
  assert.equal(spawns.length, 0);
  assert.equal(fs.existsSync(path.join(state, 'self-update', 'progress.json')), false);
  assert.equal(readConfig(state).autoLast.result, 'not_run');
});
