#!/usr/bin/env node
// Workbench self-update sidecar.
//
// Runs detached from the Workbench server so it survives the in-place restart
// it performs. Uses only Node built-ins and the pinned Workbench runtime.
//
// Safety contract (reviewed for PR #60):
//   1. The RUNNING deployment (source, dist, node_modules) is never touched
//      until the candidate release has been fully prepared and preflighted in
//      an isolated staging checkout on the same volume.
//   2. The previous release (HEAD, dist, node_modules) is preserved as
//      rollback assets; every failure after cutover automatically restores it.
//   3. Cancellation is honoured at every stage boundary and the FINAL check
//      happens immediately before the server kill. A cancel that arrives after
//      the kill drives the run to a defined terminal state (verified new
//      version, or automatic rollback) â€” never a half-updated deployment.
//   4. The server is never killed unless its identity, its actual listening
//      port and a live restart supervisor are all independently established.
//      The supervisor must pass an explicit capability handshake: its own
//      published record (process identity, release-gate protocol version,
//      loaded script) verified against the live process. A legacy or generic
//      supervisor is refused with a one-time restart instruction and the old
//      server stays online. `verified:false` is never reported as success.
//   5. Success requires the NEW process identity, the new PID actually owning
//      the listening port, the runtime source commit reported by the respawned
//      server, the served build manifest revision, HTTP readiness and the
//      essential UI route â€” never git HEAD alone.
//   6. A release gate file (<repo>/.wb-update-release/gate.json) coordinates
//      the sidecar with the restart supervisor: the supervisor never spawns a
//      server while the gate is "busy", so no mixed source/dist/node_modules
//      combination can ever start, regardless of how slow the swaps are.
//      Every sidecar exit path resolves a busy gate before leaving, and a
//      busy gate is released ONLY after the tree is statically verified
//      coherent (git HEAD, dist build manifest, node_modules, no parked
//      half-swap assets). An unrecoverable failure leaves the gate
//      "recovery_required" and preserves the assets for manual repair.
//   7. Staging directories are instance-owned (owner marker with the repo
//      identity). Cleanup removes only this instance's genuinely abandoned
//      staging directories (bounded), never another instance's.
//   8. Rollback assets are generation-marked and manifest-proven. Each
//      update generation writes a movement journal (.wb-update-release/
//      parked-assets.json, schema v2) that distinguishes INTENDED movements
//      from COMPLETED ones, and every parked directory carries its own
//      .wb-asset.json manifest (generation + source commit) written BEFORE
//      the move. After A->B completes, dist.pre-update and
//      node_modules.pre-update hold A (verified); during a later B->C update
//      the older copy is only renamed aside and is deleted strictly AFTER
//      B's replacement park has been verified and recorded as the new
//      rollback target - a crash can never restore A over a coherent B, and
//      an intent marker is never mistaken for a completed movement.
//   9. The live checkout's BRANCH is preserved: cutover and rollback check
//      the release out with `git checkout -B <branch>` whenever the branch's
//      tip has no unpublished commits (it is reachable from the fetched
//      remote ref); otherwise a detached checkout is used and the branch -
//      with its unpublished commits - is never moved. A successful update or
//      verified rollback leaves HEAD attached to the configured branch.
//  10. The cutover DETACHES HEAD and only moves the configured branch as a
//      safe fast-forward AFTER all swaps are complete (before the gate is
//      released), so an interrupted cutover leaves the branch at its
//      pre-update tip and recovery can restore the exact branch identity.
//  11. A repo-level sidecar lock (<repo>/.wb-update-release/sidecar.lock.json)
//      serialises updates across instances that share one checkout; before
//      the cutover the sidecar also proves that no OTHER live Workbench
//      instance uses the same checkout (listener + /status identity) and
//      refuses with a diagnostic. Rollback terminates ONLY the verified
//      update-owned process(es), never unrelated instances. Any release gate
//      other than absent/ready (busy, recovery_required, unreadable,
//      malformed, unsupported schema) refuses a new update.
//  12. The cancel flag is never deleted at sidecar boot: a cancel that lands
//      between the server's /start cleanup and this sidecar's startup is
//      honoured immediately, so "cancel right after Start" always wins.
//
// Test hooks (fault-injection only). They are honoured ONLY in an explicit
// non-production test context: the sidecar process must be launched with
// SELF_UPDATE_TEST_CONTEXT=1 AND NODE_ENV must not be "production". Persisted
// values (<state-dir>/self-update/test-overrides.json) and environment
// variables are both ignored in ordinary production runs, so a leftover
// override file can never weaken a real update.
//   SELF_UPDATE_TEST_SUPERVISOR_OK=1   skip supervisor proof (accept as ok)
//   SELF_UPDATE_TEST_NO_SUPERVISOR=1   force supervisor proof to fail
//   SELF_UPDATE_TEST_PORT_OK=1         skip listener proof (accept as ok)
//   SELF_UPDATE_TEST_PORT_FAIL=1       force listener proof to fail
//   SELF_UPDATE_TEST_SKIP_IDENTITY=1   skip server process identity proof
//   SELF_UPDATE_TEST_VERIFY_PROCESS_SKIP=1  skip new-process identity in verify
//   SELF_UPDATE_TEST_FAIL=<stage>      fail at: install|build|preflight|restart-verify
//   SELF_UPDATE_TEST_CANCEL_DURING=<stage>  self-cancel at: fetch|install|build|preflight|cutover|verify
//   SELF_UPDATE_TEST_CANCEL_AFTER_START_MS=<ms> write the cancel flag <ms> after start (lands mid-child: cancellation race proof)
//   SELF_UPDATE_TEST_SLOW_SWAP_MS=<ms> delay each cutover swap by <ms> (slow-swap race proof)
//   SELF_UPDATE_TEST_HOLD_STAGING_MS=<ms> hold the staging phase open (concurrency proof)
//   SELF_UPDATE_TEST_STOP_AT=staging   exit cleanly after staging, keeping the staging dir
//   SELF_UPDATE_FORCE=1                run the full pipeline even if already up to date
//   SELF_UPDATE_TARGET_REF=<ref>       override the deployment target
//   SELF_UPDATE_TEST_FAIL_ROLLBACK_GIT=1       force rollback's git checkout to fail
//   SELF_UPDATE_TEST_FAIL_ROLLBACK_DIST=1      force rollback's dist restore to fail
//   SELF_UPDATE_TEST_FAIL_ROLLBACK_MODULES=1   force rollback's node_modules restore to fail
//   SELF_UPDATE_TEST_INTERRUPT_CUTOVER=gate|source|dist|modules
//       |dist-pre-marker|dist-old-moved|dist-parked|modules-pre-marker
//       |modules-old-moved|modules-parked - hard-exit at the named cutover
//       boundary, leaving the busy gate behind for the supervisor's
//       verified self-heal (consecutive-update crash matrix).
//   SELF_UPDATE_TEST_INTERRUPT_ROLLBACK=source|dist|modules - hard-exit
//       mid-rollback after the named restore step (interrupted rollback).
//                                     hard-exit (code 86) after that swap, leaving
//                                     the busy gate behind for supervisor self-heal
//                                     Also accepted: dist-pre-marker and
//                                     modules-pre-marker, which hard-exit BETWEEN
//                                     the generation-marker write and the file swap.
//                                     The intent marker written BEFORE the swap must
//                                     still prove the parked asset for the
//                                     supervisor's self-heal.
//
// Exit codes: 0 done, 1 usage, 2 lock held (sidecar or repo lock), 3 failed, 4 cancelled,
//             5 rolled back (verified), 6 recovery required (manual repair),
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIVITY_LOG_FILENAME,
  appendActivityEntry,
} from '../server/self_update_activity_log.js';
import { selfUpdateFetchEnvironment } from '../server/self_update_git_auth.js';
import { sweepStaleBackups } from '../server/self_update_leftovers.js';
import { ensureDesktopRuntime } from '../server/desktop_runtime_install.js';
import { DESKTOP_PAYLOAD_ONLY_ENV, STAGING_OWNER_FILE, STAGING_PREFIX } from './desktop_runtime_install_policy.mjs';
import { resolveNpmInvocation } from './npm_invocation.mjs';
import {
  acquireRepoLock as acquireRepoLockFile,
  isPidAlive,
  releaseRepoLock as releaseRepoLockFile,
  repoIdentity as computeRepoIdentity,
} from '../server/self_update_repo_lock.js';
import { windowsListenerVerdict, windowsNodeListenerQuery } from '../server/self_update_listener_scan.js';

const LOG_MAX_BYTES = 256 * 1024;
const LOG_KEEP_BYTES = 128 * 1024;
const CHILD_TAIL_CHARS = 4000;
const KILL_WAIT_MS = 20000;
const CHILD_KILL_GRACE_MS = 10000;
const VERIFY_BUDGET_MS = 150000;
const VERIFY_INTERVAL_MS = 2000;
const STAGING_CLEANUP_LIMIT = 5;
const STAGING_ABANDONED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const RELEASE_GATE_DIR_NAME = '.wb-update-release';
const RELEASE_GATE_FILE_NAME = 'gate.json';
const SUPERVISOR_CAPABILITY_FILE_NAME = 'supervisor-capability.json';
const PARKED_ASSETS_FILE_NAME = 'parked-assets.json';
const PARKED_ASSETS_SCHEMA = 2;
const ASSET_MANIFEST_FILE_NAME = '.wb-asset.json';
const PARKED_ASSET_INTENT = 'intended';
const PARKED_ASSET_PARKED = 'parked';
const REQUIRED_SUPERVISOR_PROTOCOL = 1;

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key.startsWith('--')) {
      parsed[key.slice(2)] = argv[index + 1] || '';
      index += 1;
    }
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Flags, paths, logging, progress
// ---------------------------------------------------------------------------

function testContextActive() {
  return process.env.SELF_UPDATE_TEST_CONTEXT === '1' && process.env.NODE_ENV !== 'production';
}

function readTestOverrides(stateDir) {
  const disabled = {
    raw: {},
    supervisorOk: false,
    noSupervisor: false,
    portOk: false,
    portFail: false,
    skipIdentity: false,
    verifyProcessSkip: false,
    failStage: '',
    cancelDuring: '',
    cancelAfterStartMs: 0,
    force: false,
    targetRef: '',
    slowSwapMs: 0,
    holdStagingMs: 0,
    stopAt: '',
    failRollbackGit: false,
    failRollbackDist: false,
    failRollbackModules: false,
    interruptCutoverAfter: '',
    interruptRollbackAfter: '',
    skipDesktopRuntime: false,
  };
  if (!testContextActive()) {
    const present = Object.keys(process.env).filter(
      (key) => key.startsWith('SELF_UPDATE_TEST_') || key === 'SELF_UPDATE_FORCE' || key === 'SELF_UPDATE_TARGET_REF',
    );
    if (present.length > 0) {
      try {
        fs.mkdirSync(path.join(stateDir, 'self-update'), { recursive: true });
        fs.appendFileSync(
          path.join(stateDir, 'self-update', 'log.txt'),
          `[${new Date().toISOString()}] test hooks ignored outside a non-production test context (SELF_UPDATE_TEST_CONTEXT=${String(process.env.SELF_UPDATE_TEST_CONTEXT || '')}, NODE_ENV=${String(process.env.NODE_ENV || '')}): ${present.join(', ')}\n`,
          'utf8',
        );
      } catch { /* best effort */ }
    }
    return disabled;
  }
  const fromEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('SELF_UPDATE_TEST_') || key === 'SELF_UPDATE_FORCE' || key === 'SELF_UPDATE_TARGET_REF') {
      fromEnv[key] = value;
    }
  }
  let fromFile = {};
  try {
    const filePath = path.join(stateDir, 'self-update', 'test-overrides.json');
    if (fs.existsSync(filePath)) fromFile = JSON.parse(fs.readFileSync(filePath, 'utf8')) || {};
  } catch { /* absent or unreadable */ }
  const flags = { ...fromFile, ...fromEnv }; // env wins

  const yes = (value) => ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
  return {
    raw: flags,
    supervisorOk: yes(flags.SELF_UPDATE_TEST_SUPERVISOR_OK),
    noSupervisor: yes(flags.SELF_UPDATE_TEST_NO_SUPERVISOR),
    portOk: yes(flags.SELF_UPDATE_TEST_PORT_OK),
    portFail: yes(flags.SELF_UPDATE_TEST_PORT_FAIL),
    skipIdentity: yes(flags.SELF_UPDATE_TEST_SKIP_IDENTITY),
    verifyProcessSkip: yes(flags.SELF_UPDATE_TEST_VERIFY_PROCESS_SKIP),
    failStage: String(flags.SELF_UPDATE_TEST_FAIL || ''),
    cancelDuring: String(flags.SELF_UPDATE_TEST_CANCEL_DURING || ''),
    cancelAfterStartMs: Math.max(0, Number(flags.SELF_UPDATE_TEST_CANCEL_AFTER_START_MS) || 0),
    force: yes(flags.SELF_UPDATE_FORCE),
    targetRef: String(flags.SELF_UPDATE_TARGET_REF || ''),
    slowSwapMs: Math.max(0, Number(flags.SELF_UPDATE_TEST_SLOW_SWAP_MS) || 0),
    holdStagingMs: Math.max(0, Number(flags.SELF_UPDATE_TEST_HOLD_STAGING_MS) || 0),
    stopAt: String(flags.SELF_UPDATE_TEST_STOP_AT || ''),
    failRollbackGit: yes(flags.SELF_UPDATE_TEST_FAIL_ROLLBACK_GIT),
    failRollbackDist: yes(flags.SELF_UPDATE_TEST_FAIL_ROLLBACK_DIST),
    failRollbackModules: yes(flags.SELF_UPDATE_TEST_FAIL_ROLLBACK_MODULES),
    interruptCutoverAfter: String(flags.SELF_UPDATE_TEST_INTERRUPT_CUTOVER || ''),
    interruptRollbackAfter: String(flags.SELF_UPDATE_TEST_INTERRUPT_ROLLBACK || ''),
    skipDesktopRuntime: yes(flags.SELF_UPDATE_TEST_SKIP_DESKTOP_RUNTIME),
  };
}

function sleepMs(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function slowSwapDelay(label) {
  if (flags.slowSwapMs > 0) {
    log(`[test-hook] slow swap: delaying ${label} swap by ${flags.slowSwapMs}ms`);
    await sleepMs(flags.slowSwapMs);
  }
}

// Checkout identity and pid liveness live with the repository-level lock
// (server/self_update_repo_lock.js), so the sidecar and the server share one
// implementation instead of two that can drift.
function repoIdentity(root = repoRoot) {
  return computeRepoIdentity(root);
}

function pidAlive(pid) {
  return isPidAlive(pid);
}

const args = parseArgs(process.argv.slice(2));
const repoRoot = path.resolve(args['repo-root'] || '');
const stateDir = path.resolve(args['state-dir'] || '');
const dir = path.join(stateDir, 'self-update');
const serverPid = Number(args['server-pid'] || 0);
const port = Number(args['port'] || 0);
const remote = String(args['remote'] || 'origin');
const branch = String(args['branch'] || 'main');
const from = String(args['from'] || '');
let target = String(args['target'] || '');
const supervisorDescriptor = (() => {
  try { return JSON.parse(String(args['supervisor-descriptor'] || 'null')) || null; } catch { return null; }
})();
const flags = readTestOverrides(stateDir);
if (flags.targetRef) target = flags.targetRef;

const configPath = path.join(dir, 'config.json');
const progressPath = path.join(dir, 'progress.json');
const lockPath = path.join(dir, 'lock.json');
const cancelPath = path.join(dir, 'cancel.flag');
const logPath = path.join(dir, 'log.txt');
const activityLogPath = path.join(dir, ACTIVITY_LOG_FILENAME);
const rollbackPath = path.join(dir, 'rollback.json');
const deployedPath = path.join(dir, 'deployed.json');
const askpassPath = path.join(dir, 'git-askpass.cjs');
const askpassCmdPath = path.join(dir, 'git-askpass.cmd');
const nodeModulesPath = path.join(repoRoot, 'node_modules');
const previousModulesPath = path.join(repoRoot, 'node_modules.pre-update');
const previousModulesOldPath = path.join(repoRoot, 'node_modules.pre-update.old');
const failedModulesPath = path.join(repoRoot, 'node_modules.failed');
const distPath = path.join(repoRoot, 'dist');
const previousDistPath = path.join(repoRoot, 'dist.pre-update');
const previousDistOldPath = path.join(repoRoot, 'dist.pre-update.old');
const failedDistPath = path.join(repoRoot, 'dist.failed');
const releaseGatePath = path.join(repoRoot, RELEASE_GATE_DIR_NAME, RELEASE_GATE_FILE_NAME);
const supervisorCapabilityPath = path.join(repoRoot, RELEASE_GATE_DIR_NAME, SUPERVISOR_CAPABILITY_FILE_NAME);
const parkedAssetsPath = path.join(repoRoot, RELEASE_GATE_DIR_NAME, PARKED_ASSETS_FILE_NAME);
let updateGeneration = '';
let headStateAtStart = null;
const newServerPids = new Set();
let establishedAssets = { dist: null, node_modules: null };

const stats = { totalChildLaunches: 0, gitLaunches: 0, npmLaunches: 0, powershellLaunches: 0, taskkillLaunches: 0 };

function log(line) {
  // When the sidecar is imported without an explicit --state-dir (unit-test
  // probing), never write log files into the importing process's cwd.
  if (!args['state-dir']) return;
  const entry = `[${new Date().toISOString()}] ${line}\n`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    let existing = '';
    try { existing = fs.readFileSync(logPath, 'utf8'); } catch { /* first write */ }
    const combined = existing + entry;
    fs.writeFileSync(logPath, combined.length > LOG_MAX_BYTES ? combined.slice(-LOG_KEEP_BYTES) : combined, 'utf8');
  } catch { /* logging must never fail the update */ }
}

function logUserActivity(outcome, message, kind = 'update') {
  if (!args['state-dir']) return;
  const secret = String(readConfig()?.token || '');
  appendActivityEntry(activityLogPath, { kind, outcome, message }, { secret });
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, file);
}

function setProgress(patch) {
  try {
    let existing = {};
    try { existing = JSON.parse(fs.readFileSync(progressPath, 'utf8') || '{}'); } catch { /* first write */ }
    writeJsonAtomic(progressPath, { ...existing, ...patch, updatedAt: new Date().toISOString(), stats });
  } catch { /* best effort */ }
}

function readConfig() {
  try { return JSON.parse(fs.readFileSync(configPath, 'utf8') || '{}'); } catch { return {}; }
}

function cancelRequested() {
  try { return fs.existsSync(cancelPath); } catch { return false; }
}

function stageGateNow(stage) {
  if (flags.cancelDuring && stage === flags.cancelDuring) {
    log(`[test-hook] cancelling at stage ${flags.cancelDuring}`);
    fs.mkdirSync(dir, { recursive: true });
    try { fs.writeFileSync(cancelPath, new Date().toISOString(), 'utf8'); } catch { /* best effort */ }
  }
  if (flags.failStage && stage === flags.failStage) {
    log(`[test-hook] failing at stage ${flags.failStage}`);
  }
}

// ---------------------------------------------------------------------------
// Child process execution (cancellable, bounded)
// ---------------------------------------------------------------------------

function killTree(child) {
  if (!child?.pid) return Promise.resolve(false);
  stats.taskkillLaunches += 1;
  return new Promise((resolve) => {
    try { process.kill(child.pid); } catch { /* already gone */ }
    try {
      const killer = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true, timeout: 15000, stdio: ['ignore', 'ignore', 'ignore'],
      });
      void killer;
    } catch { /* taskkill unavailable */ }
    const started = Date.now();
    const wait = setInterval(() => {
      try { process.kill(child.pid, 0); } catch {
        clearInterval(wait);
        resolve(true);
        return;
      }
      if (Date.now() - started > CHILD_KILL_GRACE_MS) {
        clearInterval(wait);
        resolve(false); // bounded; report but do not hang forever
      }
    }, 250);
  });
}

/**
 * Runs a child with bounded wall-clock, cancellation-aware killing and a
 * bounded output tail. Returns { ok, code, cancelled, timeout, tail }.
 */
function runChild(command, runArgs, { cwd, env, timeoutMs, killOnCancel = true, countAs = 'git' } = {}) {
  stats.totalChildLaunches += 1;
  if (countAs === 'git') stats.gitLaunches += 1;
  if (countAs === 'npm') stats.npmLaunches += 1;
  if (countAs === 'powershell') stats.powershellLaunches += 1;
  log(`run: ${command} ${runArgs.join(' ').slice(0, 200)} (cwd=${cwd || repoRoot})`);
  return new Promise((resolve) => {
    let settled = false;
    let cancelFlagged = false;
    let tail = '';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watcher);
      resolve(result);
    };
    const child = spawn(command, runArgs, {
      cwd: cwd || repoRoot, env: env || process.env,
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const collect = (chunk) => {
      const text = String(chunk || '');
      tail = (tail + text).slice(-CHILD_TAIL_CHARS);
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    const timer = setTimeout(() => {
      log(`timeout after ${timeoutMs}ms: ${command} ${runArgs[0] || ''}`);
      void killTree(child).then((killed) => finish({ ok: false, timeout: true, killed, tail }));
    }, timeoutMs);
    const watcher = setInterval(() => {
      if (killOnCancel && cancelRequested()) {
        log(`cancelling child: ${command} ${runArgs[0] || ''}`);
        // The kill was caused by a cancellation: the child's own 'close'
        // event usually fires before killTree's promise resolves, so the
        // flag is set first - a cancel-killed child must NEVER be reported
        // as a plain failure.
        cancelFlagged = true;
        void killTree(child).then(() => finish({ cancelled: true, tail }));
      }
    }, 500);
    child.on('error', (error) => finish({ ok: false, spawnError: String(error.message || error), tail }));
    child.on('close', (code) => finish(cancelFlagged ? { cancelled: true, tail } : { ok: code === 0, code, tail }));
  });
}

async function gitResult(gitArgs, options = {}) {
  const {
    cwd, env, timeoutMs = 60000, killOnCancel = true,
  } = options;
  return runChild('git', gitArgs, {
    cwd: cwd || repoRoot, env: env || gitEnvironment(), timeoutMs, killOnCancel, countAs: 'git',
  });
}

async function gitText(gitArgs, options = {}) {
  const result = await gitResult(gitArgs, options);
  return { ...result, text: String(result.tail || '').trim() };
}

function gitEnvironment() {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0' };
}

function npmEnvironment() {
  // The Workbench server runs with NODE_ENV=production (npm would skip
  // devDependencies like kasumi's tsc during the update build otherwise) and
  // with instance-specific HASHI_WORKBENCH_* / HASHI_* / PORT environment
  // variables (state dir, UI dir, secrets, runtime identity). The staging
  // build must be FULLY isolated: leaking any of those would write build
  // artifacts or identity files into the LIVE deployment (for example
  // write_build_identity honours HASHI_WORKBENCH_UI_DIR and would replace the
  // running dist manifest). Only the deployment-agnostic process environment
  // is passed through to children.
  const environment = { ...process.env };
  delete environment.NODE_ENV;
  for (const key of Object.keys(environment)) {
    if (key.startsWith('HASHI_WORKBENCH_') || key.startsWith('HASHI_') || key === 'PORT') {
      delete environment[key];
    }
  }
  return environment;
}

async function runNpm(npmArgs, { cwd, timeoutMs, extraEnv = null }) {
  if (cancelRequested()) return { cancelled: true };
  const npm = resolveNpmInvocation();
  // `extraEnv` is applied AFTER npmEnvironment() has stripped the instance's
  // HASHI_*/PORT variables, so a deliberate build-mode flag survives without
  // reopening the isolation that stripping exists for.
  const env = { ...npmEnvironment(), ...(extraEnv || {}), npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' };
  if (npm.kind === 'cli') {
    return runChild(npm.command, [...npm.args, ...npmArgs], { cwd, env, timeoutMs, countAs: 'npm' });
  }
  // No npm bundled next to this node: use the platform's PATH shim (`npm.cmd`
  // on Windows, `npm` elsewhere), spawning it directly with the staging
  // directory as the child cwd.
  // (The former `cmd.exe /d /s /c cd /d "..." && npm ...` wrapper relied on
  // embedded double quotes inside a /c command line; Windows quoting turned
  // those into " sequences that cmd does not accept, so the invocation
  // always failed with "The filename, directory name, or volume label syntax
  // is incorrect".) The working directory is set by the spawn itself - no
  // `cd` is ever needed.
  return runChild(npm.command, npmArgs, {
    cwd, env, timeoutMs, countAs: 'npm',
  });
}

// ---------------------------------------------------------------------------
// Windows process / supervisor / port proofs (only at cutover, never in polls)
// ---------------------------------------------------------------------------

function powershellJson(script, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    stats.totalChildLaunches += 1;
    stats.powershellLaunches += 1;
    let output = '';
    const timer = setTimeout(() => { void killTree(child).then(() => resolve('')); }, timeoutMs);
    child.stdout?.on('data', (chunk) => { output += String(chunk || ''); });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(output);
    });
    child.on('error', () => { clearTimeout(timer); resolve(''); });
  });
}

async function psAncestors(pid) {
  const script = [
    '$ErrorActionPreference="SilentlyContinue";',
    `$id=[int]${Number.isSafeInteger(pid) ? pid : 0};`,
    'if($id -le 0){exit 0};',
    '$seen=@{};',
    'for($i=0;$i -lt 8;$i++){',
    '  $p=Get-CimInstance Win32_Process -Filter "ProcessId=$id";',
    '  if(-not $p){break};',
    '  $seen[$id]=$true;',
    '  $line=([PSCustomObject]@{pid=[int]$id;ppid=[int]$p.ParentProcessId;name=[string]$p.Name;cmd=[string]$p.CommandLine}) | ConvertTo-Json -Compress;',
    '  Write-Output $line;',
    '  $id=[int]$p.ParentProcessId;',
    '  if($id -eq 0 -or $seen.ContainsKey($id)){break}',
    '}',
  ].join('');
  const output = await powershellJson(script);
  return output.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean);
}

function readSupervisorCapability() {
  try {
    const raw = fs.readFileSync(supervisorCapabilityPath, 'utf8');
    const value = JSON.parse(raw);
    if (value && value.schema_version === 1
      && Number.isSafeInteger(Number(value.pid))
      && typeof value.protocol_version === 'number') {
      return { file: supervisorCapabilityPath, value };
    }
    return { file: supervisorCapabilityPath, value: null, reason: 'unrecognised capability record' };
  } catch {
    return { file: supervisorCapabilityPath, value: null, reason: 'capability file missing or unreadable' };
  }
}

/**
 * Verifies that the process recorded in the supervisor capability file is
 * the genuine running supervisor: the pid must exist, its start time must
 * match the recorded UTC start (a reused pid fails this) and its command
 * line must reference the recorded script. Fails closed on every mismatch.
 */
async function supervisorProcessIdentity(capability) {
  const pid = Number(capability.pid);
  const startedAt = String(capability.started_at_utc || '');
  const scriptPath = String(capability.script_path || '');
  const psQuoted = scriptPath.replace(/'/gu, "''");
  const startedQuoted = startedAt.replace(/'/gu, "''");
  const script = [
    '$ErrorActionPreference="SilentlyContinue";',
    `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${Number.isSafeInteger(pid) ? pid : 0}" | Select-Object -First 1;`,
    'if(-not $p){Write-Output "DEAD";exit 0};',
    '$startedUtc=$null;',
    'try{$startedUtc=([DateTime]$p.CreationDate).ToUniversalTime()}catch{Write-Output "NO_START";exit 0};',
    '$expected=$null;',
    `try{$expected=[DateTimeOffset]::Parse('${startedQuoted}',[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::AssumeUniversal).UtcDateTime}catch{Write-Output "BAD_TIMESTAMP";exit 0};`,
    '$delta=[Math]::Abs(($startedUtc - $expected).TotalSeconds);',
    'if($delta -gt 5){Write-Output ("START_MISMATCH " + $delta);exit 0};',
    '$cmd=[string]$p.CommandLine;',
    `if($cmd -notmatch [regex]::Escape('${psQuoted}')){Write-Output "CMD_MISMATCH";exit 0};`,
    'Write-Output "OK";',
  ].join('');
  const output = await powershellJson(script);
  const verdict = String(output || '').trim().split(/\r?\n/u).pop() || '';
  if (verdict === 'OK') return { ok: true };
  return { ok: false, reason: verdict || 'no process identity verdict' };
}

async function proveSupervisor(pid) {
  if (flags.supervisorOk) return { ok: true, testHook: true };
  if (flags.noSupervisor) {
    return { ok: false, reason: 'test hook forced absence', error_code: 'supervisor_not_established' };
  }
  // Explicit capability handshake: the RUNNING supervisor must have
  // published a capability record at its own startup, and that record must
  // match the live process. A generic PowerShell/NSSM/PM2 ancestor is never
  // accepted by itself - only the supervisor's own declaration counts.
  const capability = readSupervisorCapability();
  if (!capability.value) {
    return {
      ok: false,
      error_code: 'supervisor_legacy',
      migrationRequired: true,
      reason: `the RUNNING restart supervisor publishes no release-gate capability (${capability.reason}); it cannot hand over a safe restart. One-time migration: restart the Workbench Windows service once so the gate-aware supervisor starts, then retry. The server was NOT killed.`,
    };
  }
  const value = capability.value;
  if (!Number.isSafeInteger(value.protocol_version) || value.protocol_version !== REQUIRED_SUPERVISOR_PROTOCOL) {
    return {
      ok: false,
      error_code: 'supervisor_protocol_unsupported',
      migrationRequired: true,
      reason: `the running supervisor implements release-gate protocol ${value.protocol_version}, which this sidecar does not support; restart the Workbench Windows service once to load the current supervisor script, then retry. The server was NOT killed.`,
    };
  }
  if (Number.isSafeInteger(Number(value.port)) && Number(value.port) > 0 && Number(value.port) !== port) {
    return {
      ok: false,
      error_code: 'supervisor_port_mismatch',
      reason: `the running supervisor supervises port ${value.port}, not the server port ${port}; the handover cannot be verified. The server was NOT killed.`,
    };
  }
  if (Number(value.pid) === Number(pid)) {
    return {
      ok: false,
      error_code: 'supervisor_process_identity_mismatch',
      reason: 'the supervisor capability record points at the server process itself; the handover cannot be verified. The server was NOT killed.',
    };
  }
  const identity = await supervisorProcessIdentity(value);
  if (!identity.ok) {
    return {
      ok: false,
      error_code: 'supervisor_process_identity_mismatch',
      reason: `supervisor process identity not verified (${identity.reason}): the capability record must match the live supervisor process (pid reuse is rejected). The server was NOT killed.`,
    };
  }
  // An optional descriptor narrows the proof: when one was supplied it must
  // be consistent with the gate-capable supervisor process.
  if (supervisorDescriptor && Number.isSafeInteger(Number(supervisorDescriptor.pid))
    && Number(supervisorDescriptor.pid) !== Number(value.pid)) {
    const ancestors = await psAncestors(Number(value.pid));
    const described = ancestors.find((a) => a.pid === Number(supervisorDescriptor.pid));
    if (!described) {
      return {
        ok: false,
        error_code: 'supervisor_descriptor_mismatch',
        reason: 'the configured supervisor descriptor does not match the gate-capable supervisor process; the handover cannot be verified. The server was NOT killed.',
      };
    }
  }
  // The script the supervisor loaded may differ from the script now on disk
  // (an update replaced it while the service kept running). The handover
  // safety comes from the RUNNING supervisor's declared protocol version, so
  // a mismatch is recorded but not fatal; the on-disk script takes effect at
  // the next service restart.
  let scriptMismatch = false;
  try {
    scriptMismatch = sha256File(String(value.script_path || '')) !== String(value.script_sha256 || '').toLowerCase();
  } catch { scriptMismatch = true; }
  if (scriptMismatch) {
    log(`note: the supervisor script on disk differs from the script the running supervisor loaded (declared protocol ${value.protocol_version} is supported); handover proceeds, the on-disk script applies at the next service restart`);
  }
  return {
    ok: true,
    supervisor: {
      pid: Number(value.pid),
      protocolVersion: value.protocol_version,
      scriptPath: String(value.script_path || ''),
      startedAtUtc: String(value.started_at_utc || ''),
    },
    capability: capability.file,
    scriptMismatch,
  };
}

async function proveListener(portNumber, pid) {
  if (flags.portOk) return { ok: true, testHook: true };
  if (flags.portFail) return { ok: false, reason: 'test hook forced absence' };
  if (!Number.isSafeInteger(portNumber) || portNumber <= 0) {
    return { ok: false, reason: `port not established (got ${portNumber})` };
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) return { ok: false, reason: 'invalid server pid' };
  try {
    const netstat = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'netstat.exe');
    stats.totalChildLaunches += 1;
    const { stdout } = await promisify(execFile)(netstat, ['-ano', '-p', 'TCP'], {
      windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024,
    });
    const verdict = windowsListenerVerdict(stdout, portNumber, pid);
    if (!verdict.ok) return verdict;
  } catch (error) {
    const detail = error.killed ? 'timeout' : String(error.code ?? 'unknown');
    return { ok: false, reason: 'netstat query failed (' + detail + ')' };
  }
  let connectable = false;
  try {
    await new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: '127.0.0.1', port: Number(portNumber) });
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('connect timeout')); }, 3000);
      socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(); });
      socket.once('error', (error) => { clearTimeout(timer); reject(error); });
    });
    connectable = true;
  } catch { connectable = false; }
  if (!connectable) return { ok: false, reason: `port ${portNumber} not connectable on 127.0.0.1` };
  return { ok: true, port: portNumber, pid, connectable };
}

async function proveServerIdentity(pid) {
  if (flags.skipIdentity) return { ok: true, testHook: true };
  if (!Number.isSafeInteger(pid) || pid <= 0) return { ok: false, reason: 'server pid unknown' };
  const rows = await psAncestors(pid);
  const self = rows.find((row) => row.pid === pid) || null;
  const needle = repoRoot.replace(/\\/ug, '/').toLowerCase();
  const cmd = String(self?.cmd || '').replace(/\\/ug, '/').toLowerCase();
  if (!self) return { ok: false, reason: `server pid ${pid} not found` };
  if (!cmd.includes(needle) || !cmd.includes('observed_index.js')) {
    return { ok: false, reason: `pid ${pid} is not this Workbench server (${cmd.slice(0, 120)})` };
  }
  return { ok: true, startedAt: self.createdAt || null };
}

function waitForPidGone(pid, budgetMs = KILL_WAIT_MS) {
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      try { process.kill(pid, 0); } catch { resolve(true); return; }
      if (Date.now() - started > budgetMs) { resolve(false); return; }
      setTimeout(check, 500);
    };
    check();
  });
}

async function killServer(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return { ok: false, reason: 'no server pid' };
  try { process.kill(pid); } catch { /* already gone */ }
  // Never pass /T when killing the Workbench server: on Windows this sidecar
  // was spawned by serverPid, so a tree kill terminates the sidecar itself
  // mid-cutover and abandons the busy release gate.
  if (await waitForPidGone(pid, 2000)) return { ok: true, reason: '' };
  try {
    spawnSync('taskkill.exe', ['/PID', String(pid), '/F'], {
      windowsHide: true, timeout: 15000, stdio: ['ignore', 'ignore', 'ignore'],
    });
    stats.taskkillLaunches += 1;
  } catch { /* refused */ }
  const gone = await waitForPidGone(pid);
  return { ok: gone, reason: gone ? '' : 'server process did not exit after kill' };
}

async function findServerProcess({ excludePid = 0, since = null } = {}) {
  const script = [
    '$ErrorActionPreference="SilentlyContinue";',
    'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ForEach-Object {',
    '  $c=[string]$_.CommandLine;',
    `  if($c -like '*${repoRoot.replace(/\\/ug, '\\')}*observed_index.js*'){`,
    '    ([PSCustomObject]@{pid=[int]$_.ProcessId;created=[string]$_.CreationDate;cmd=$c}) | ConvertTo-Json -Compress;',
    '  }',
    '}',
  ].join('');
  const output = await powershellJson(script, 30000);
  const rows = output.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean);
  return rows.filter((row) => row.pid !== excludePid)
    .filter((row) => !since || Date.parse(row.created) >= since - 1000);
}

async function httpGet(urlPath, budgetMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const response = await fetch(`http://127.0.0.1:${port}${urlPath}`, { signal: controller.signal });
    if (!response.ok) return { ok: false, status: response.status };
    const body = await response.text();
    return { ok: true, status: response.status, body };
  } catch (error) {
    return { ok: false, error: String(error?.name || error?.message || 'fetch failed') };
  } finally {
    clearTimeout(timer);
  }
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

// ---------------------------------------------------------------------------
// Release gate (sidecar <-> restart supervisor coordination)
// ---------------------------------------------------------------------------

function classifyReleaseGate() {
  // Distinguishes every observable gate condition so the API, sidecar and
  // supervisor agree on the gate's meaning:
  //   absent (valid for a fresh installation), ready, busy, recovery_required,
  //   unreadable (file exists but cannot be parsed), malformed (parses but is
  //   not a valid gate record), unsupported_schema (valid shape, newer schema).
  // An unreadable or malformed gate is NEVER treated as permission to start.
  let exists = false;
  try { exists = fs.existsSync(releaseGatePath); } catch { exists = false; }
  if (!exists) return { state: 'absent', gate: null };
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(releaseGatePath, 'utf8')); } catch { raw = null; }
  if (raw === null) return { state: 'unreadable', gate: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { state: 'malformed', gate: raw };
  if (raw.schema_version !== 1) return { state: 'unsupported_schema', gate: raw };
  if (typeof raw.state !== 'string' || !['busy', 'ready', 'recovery_required'].includes(raw.state)) {
    return { state: 'malformed', gate: raw };
  }
  return { state: raw.state, gate: raw };
}

function readReleaseGate() {
  // Compatibility helper: returns the parsed record for well-formed released
  // states and null otherwise. Recovery decisions use classifyReleaseGate().
  const classified = classifyReleaseGate();
  return (classified.state === 'ready' || classified.state === 'busy' || classified.state === 'recovery_required')
    ? classified.gate : null;
}

function writeReleaseGate(patch) {
  const current = readReleaseGate() || {};
  const next = {
    schema_version: 1,
    ...current,
    ...patch,
    sidecar_pid: process.pid,
    updated_at: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(releaseGatePath), { recursive: true });
  writeJsonAtomic(releaseGatePath, next);
}

function releaseGateBusy({ from, to, branch }) {
  writeReleaseGate({
    state: 'busy',
    from: String(from || '').toLowerCase(),
    to: String(to || '').toLowerCase(),
    branch: String(branch || ''),
    generation: updateGeneration || undefined,
  });
}

function releaseGateReady(extra = {}) {
  writeReleaseGate({ state: 'ready', ...extra });
}

function readParkedAssets() {
  // Generation journal for the release assets parked in dist.pre-update /
  // node_modules.pre-update. Schema v2 distinguishes INTENDED movements
  // (state 'intended': a marker written before any file movement) from
  // COMPLETED movements (state 'parked': written only after the move finished
  // and the parked directory was verified against the source commit), so a
  // crash between a marker write and its file movement can never be mistaken
  // for proof that the movement completed. Assets retained by an older
  // completed update keep their older-generation records and are never
  // restored over a newer, coherent live tree. Legacy v1 records are never
  // used for recovery decisions (fail closed).
  try {
    const value = JSON.parse(fs.readFileSync(parkedAssetsPath, 'utf8') || '{}');
    if (value && value.schema_version === PARKED_ASSETS_SCHEMA) return value;
  } catch { /* absent or unreadable */ }
  return null;
}

function writeParkedAssets(patch) {
  const current = readParkedAssets() || {
    schema_version: PARKED_ASSETS_SCHEMA, generation: '', intent: null, dist: null, node_modules: null,
  };
  const next = {
    // The spread of the previous record comes FIRST: the current update's
    // generation must win over any value stored by an older journal write
    // (the intent record itself is written before the generation column was
    // ever reliable, and an empty generation would make every parked asset
    // unverifiable for recovery).
    ...current,
    schema_version: PARKED_ASSETS_SCHEMA,
    generation: updateGeneration || String(current.generation || ''),
    ...patch,
    updated_at: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(parkedAssetsPath), { recursive: true });
  writeJsonAtomic(parkedAssetsPath, next);
}

function writeAssetManifest(dirPath, { asset, commit, packageLockSha256 = '' }) {
  // Self-contained proof INSIDE the parked directory that this exact update
  // generation moved these assets there. A journal entry alone is never
  // treated as proof: recovery requires this manifest to match the expected
  // generation and source commit.
  const value = {
    schema_version: 1,
    generation: updateGeneration,
    asset,
    commit: String(commit || '').toLowerCase(),
    state: PARKED_ASSET_PARKED,
    parked_at: new Date().toISOString(),
    ...(packageLockSha256 ? { package_lock_sha256: packageLockSha256 } : {}),
  };
  writeJsonAtomic(path.join(dirPath, ASSET_MANIFEST_FILE_NAME), value);
}

function readAssetManifest(dirPath) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dirPath, ASSET_MANIFEST_FILE_NAME), 'utf8'));
    if (value && value.schema_version === 1) return value;
  } catch { /* absent or unreadable */ }
  return null;
}

function distBuildCommit(dirPath) {
  try {
    const parked = JSON.parse(fs.readFileSync(path.join(dirPath, 'workbench-build.json'), 'utf8') || '{}');
    return String(parked.source_commit || '').toLowerCase();
  } catch { return ''; }
}

function verifyParkedAssetDir(dirPath, { commit, generation }) {
  // Verifies that a parked directory really contains the intended release
  // assets: the in-dir manifest must prove the generation and commit, and the
  // payload must corroborate it (dist build identity, node_modules lockfile
  // hash recorded at park time). Filenames alone never release anything.
  const normalized = String(commit || '').toLowerCase();
  if (!/^[0-9a-f]{40}$/u.test(normalized)) return { ok: false, reason: 'no verifiable commit' };
  const manifest = readAssetManifest(dirPath);
  if (!manifest) return { ok: false, reason: 'parked asset manifest missing or unreadable' };
  if (manifest.state !== PARKED_ASSET_PARKED
    || manifest.generation !== String(generation || '')
    || manifest.commit !== normalized) {
    return { ok: false, reason: 'parked asset manifest does not match the expected generation or commit' };
  }
  if (manifest.asset === 'dist') {
    const buildCommit = distBuildCommit(dirPath);
    if (buildCommit !== normalized) {
      return { ok: false, reason: `parked dist build identity (${buildCommit.slice(0, 12) || 'missing'}) does not match ${normalized.slice(0, 12)}` };
    }
  }
  if (manifest.asset === 'node_modules' && manifest.package_lock_sha256) {
    try {
      if (sha256File(path.join(dirPath, '.package-lock.json')) !== manifest.package_lock_sha256) {
        return { ok: false, reason: 'parked node_modules package-lock hash mismatch' };
      }
    } catch {
      return { ok: false, reason: 'parked node_modules package-lock unreadable' };
    }
  }
  return { ok: true, manifest };
}

function newUpdateGeneration() {
  // Unique per-update token: the supervisor's self-heal only consumes parked
  // release assets whose markers were written by THIS update attempt. A
  // constant or colliding generation could let an older update's rollback
  // assets be restored over a newer, coherent live tree.
  return `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
}

function gitHeadSync() {
  try {
    const result = spawnSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8', windowsHide: true, timeout: 30000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    if (result.status === 0) return String(result.stdout || '').trim().toLowerCase();
  } catch { /* fall through */ }
  return '';
}

async function readHeadState() {
  // The actual running identity: HEAD commit, whether HEAD is attached to a
  // branch, and the configured branch tip. Eligibility decisions are made
  // against this, never against an assumed branch tip.
  const head = String((await gitText(['rev-parse', 'HEAD'], {
    cwd: repoRoot, timeoutMs: 30000, killOnCancel: false,
  })).text || '').trim().toLowerCase();
  const attachedRef = String((await gitText(['symbolic-ref', '-q', 'HEAD'], {
    cwd: repoRoot, timeoutMs: 30000, killOnCancel: false,
  })).text || '').trim();
  const attached = attachedRef.startsWith('refs/heads/') ? attachedRef.slice('refs/heads/'.length) : '';
  let branchTip = '';
  if (attached) {
    branchTip = String((await gitText(['rev-parse', '--verify', attached], {
      cwd: repoRoot, timeoutMs: 30000, killOnCancel: false,
    })).text || '').trim().toLowerCase();
  }
  return { head, attached, branchTip };
}

async function isAncestorOf(ancestor, descendant) {
  const result = await gitResult(['merge-base', '--is-ancestor', ancestor, descendant], {
    cwd: repoRoot, timeoutMs: 30000, killOnCancel: false,
  });
  if (result.ok) return true;
  if (result.code === 1) return false;
  return null;
}

function parkedDistManifestCommit() {
  try {
    const parked = JSON.parse(fs.readFileSync(path.join(previousDistPath, 'workbench-build.json'), 'utf8') || '{}');
    return String(parked.source_commit || '').toLowerCase();
  } catch { return ''; }
}

/**
 * Static release coherence: proves that the tree on disk is exactly one
 * coherent release before any gate release. This is the gate's release
 * condition - best-effort restoration is never enough.
 *
 * Parked-asset rule: dist.pre-update / node_modules.pre-update either hold
 * the CURRENT cutover's parked assets (which must have been consumed before
 * release) or stale assets from an older completed update (which arrive as a
 * dist+modules pair and are unrelated to the live tree, judged on its own).
 */
function verifyReleaseCoherence(commit) {
  const normalized = String(commit || '').toLowerCase();
  if (!/^[0-9a-f]{40}$/u.test(normalized)) return { ok: false, reason: 'no coherent target commit' };
  const head = gitHeadSync();
  if (!head || head !== normalized) {
    return { ok: false, reason: `git HEAD (${head.slice(0, 12) || 'unavailable'}) does not match ${normalized.slice(0, 12)}` };
  }
  let manifestCommit = '';
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(distPath, 'workbench-build.json'), 'utf8') || '{}');
    manifestCommit = String(manifest.source_commit || '').toLowerCase();
  } catch { manifestCommit = ''; }
  if (manifestCommit !== normalized) {
    return { ok: false, reason: `dist build manifest (${manifestCommit.slice(0, 12) || 'missing'}) does not match ${normalized.slice(0, 12)}` };
  }
  if (!fs.existsSync(nodeModulesPath) || !fs.statSync(nodeModulesPath).isDirectory()) {
    return { ok: false, reason: 'node_modules is not restored' };
  }
  const parkedDistExists = fs.existsSync(previousDistPath);
  const parkedModulesExists = fs.existsSync(previousModulesPath);
  const markers = readParkedAssets();
  if (parkedDistExists) {
    const markerCommit = String((markers && markers.dist && markers.dist.commit) || '').toLowerCase();
    const parked = markerCommit || parkedDistManifestCommit();
    if (parked === normalized) {
      return { ok: false, reason: 'the previous dist is still parked: the cutover was interrupted or the restore is incomplete' };
    }
    // Stale parked dist from an older completed update: ignore it and judge
    // the live tree on its own.
  }
  if (parkedModulesExists) {
    const markerCommit = String((markers && markers.node_modules && markers.node_modules.commit) || '').toLowerCase();
    if (!markerCommit) {
      return { ok: false, reason: 'parked node_modules have no generation record: their origin cannot be verified' };
    }
    if (markerCommit === normalized) {
      return { ok: false, reason: 'the previous node_modules are still parked: the restore is incomplete' };
    }
    // Stale parked node_modules from an older completed update: ignore them.
  }
  return { ok: true };
}

/**
 * Called from every terminal exit path. A busy gate must never outlive the
 * sidecar and strand the supervisor. The gate is released ONLY when the tree
 * is statically verified coherent for the recorded previous commit; a
 * recovery failure leaves the gate "recovery_required" with the assets
 * preserved for manual repair.
 */
function resolveReleaseGateOnExit({ recoveryRequired = false } = {}) {
  try {
    const gate = readReleaseGate();
    if (!gate || gate.state !== 'busy') return;
    const fromCommit = String(gate.from || '').toLowerCase();
    if (recoveryRequired) {
      writeReleaseGate({
        state: 'recovery_required', rollback: true, recovery_required: true,
        from: fromCommit, to: fromCommit, branch: String(gate.branch || ''),
        note: 'recovery failed; assets preserved for manual repair',
      });
      return;
    }
    const coherence = verifyReleaseCoherence(fromCommit);
    if (coherence.ok) {
      releaseGateReady({
        rollback: true, to: fromCommit, branch: String(gate.branch || ''),
        note: 'sidecar exited with the previous release coherent',
      });
    } else {
      writeReleaseGate({
        state: 'recovery_required', rollback: true, recovery_required: true,
        from: fromCommit, to: fromCommit, branch: String(gate.branch || ''),
        note: `sidecar exited without a coherent release: ${coherence.reason}`,
      });
    }
  } catch {
    // Leave the gate untouched: a busy gate locks the supervisor fail-safe
    // and its verified self-heal takes over.
  }
}

// ---------------------------------------------------------------------------
// Branch-preserving release checkout
// ---------------------------------------------------------------------------

/**
 * Checks the live checkout out at `commit` while preserving the configured
 * branch whenever that cannot lose unpublished work:
 *  - when the branch's current tip is reachable from the fetched remote ref
 *    (i.e. it has no unpublished commits), `git checkout -B <branch> <commit>`
 *    re-attaches (or creates) the branch exactly at the release commit, so
 *    the deployment stays attached to its configured branch;
 *  - otherwise `git checkout --detach <commit>` moves only HEAD and leaves
 *    the branch - with its unpublished commits - untouched.
 * The attached branch identity is part of deployment verification: the
 * runtime branch reported by the respawned server must reflect the
 * configured branch after a successful update or verified rollback.
 */
async function checkoutReleaseCommit(commit, branchName, { attachMode = 'prefer' } = {}) {
  // attachMode:
  //   'require' - the branch-preserving checkout MUST succeed; a failure is a
  //               clear failure and never silently detaches (used when the
  //               update started attached: the branch identity is part of the
  //               deployment contract);
  //   'prefer'  - try branch-preserving first, fall back to a detached
  //               checkout only when the branch cannot be moved without
  //               losing unpublished commits (accepted detached start);
  //   'detach'  - never move the branch; move HEAD only (detached-start
  //               rollback restores exactly the pre-update identity).
  const normalizedBranch = String(branchName || '');
  const canResetBranch = async () => {
    if (!normalizedBranch) return false;
    const tip = await gitText(['rev-parse', '--verify', normalizedBranch], {
      cwd: repoRoot, timeoutMs: 30000, killOnCancel: false,
    });
    if (!tip.text) return true; // branch does not exist yet: creating it is safe
    const published = await gitResult(['merge-base', '--is-ancestor', normalizedBranch, `refs/remotes/${remote}/${normalizedBranch}`], {
      cwd: repoRoot, timeoutMs: 30000, killOnCancel: false,
    });
    return published.ok; // tip reachable from the fetched remote => nothing unpublished is lost
  };
  if (attachMode !== 'detach' && (await canResetBranch())) {
    const attached = await runChild('git', ['checkout', '-B', normalizedBranch, commit], {
      cwd: repoRoot, env: gitEnvironment(), timeoutMs: 120000, killOnCancel: false, countAs: 'git',
    });
    if (attached.ok) {
      log(`branch-preserving checkout: HEAD attached to ${normalizedBranch} at ${commit.slice(0, 12)}`);
      return { ok: true, attached: true, tail: attached.tail };
    }
    if (attachMode === 'require') {
      return { ok: false, attached: false, tail: attached.tail || 'branch-preserving checkout failed' };
    }
    log(`branch-attached checkout failed (${attached.tail}); falling back to a detached checkout so the branch ref is never moved unsafely`);
  }
  const detached = await runChild('git', ['checkout', '--detach', commit], {
    cwd: repoRoot, env: gitEnvironment(), timeoutMs: 120000, killOnCancel: false, countAs: 'git',
  });
  if (detached.ok) log(`detached checkout at ${commit.slice(0, 12)} (branch ref preserved unchanged)`);
  return { ok: detached.ok, attached: false, tail: detached.tail };
}

// ---------------------------------------------------------------------------
// Staging (isolated candidate preparation, instance-owned)
// ---------------------------------------------------------------------------

function stagingDir() {
  return path.join(path.dirname(repoRoot), `${STAGING_PREFIX}${repoIdentity()}-${process.pid}`);
}

function writeStagingOwner(staging) {
  try {
    writeJsonAtomic(path.join(staging, STAGING_OWNER_FILE), {
      schema_version: 1,
      instance: repoIdentity(),
      repo_root: repoRoot,
      pid: process.pid,
      created_at: new Date().toISOString(),
    });
  } catch { /* best effort */ }
}

/**
 * Removes only THIS instance's genuinely abandoned staging directories.
 * Directories owned by another instance (or without an owner marker) are
 * never touched, so two instances sharing one parent directory can update
 * concurrently without deleting each other's active staging files.
 * Cleanup is bounded: at most STAGING_CLEANUP_LIMIT own directories per run.
 */
function removeStaleStagingDirs(root = repoRoot) {
  const parent = path.dirname(path.resolve(root));
  const identity = repoIdentity(root);
  let entries = [];
  try { entries = fs.readdirSync(parent, { withFileTypes: true }); } catch { return { removed: 0, skipped: 0 }; }
  const candidates = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(STAGING_PREFIX))
    .map((entry) => path.join(parent, entry.name))
    .sort((left, right) => {
      const leftMtime = (() => { try { return fs.statSync(left).mtimeMs; } catch { return 0; } })();
      const rightMtime = (() => { try { return fs.statSync(right).mtimeMs; } catch { return 0; } })();
      return leftMtime - rightMtime; // oldest first
    });
  let removed = 0;
  let skipped = 0;
  for (const dir of candidates) {
    const name = path.basename(dir);
    let owner = null;
    try { owner = JSON.parse(fs.readFileSync(path.join(dir, STAGING_OWNER_FILE), 'utf8') || 'null'); } catch { owner = null; }
    if (!owner || owner.schema_version !== 1 || typeof owner.instance !== 'string') {
      skipped += 1;
      log(`staging dir ${name} has no owner marker; leaving it in place`);
      continue;
    }
    if (owner.instance !== identity) {
      skipped += 1;
      log(`staging dir ${name} belongs to another instance (${String(owner.instance).slice(0, 12)}); leaving it in place`);
      continue;
    }
    const ageMs = Date.now() - Date.parse(String(owner.created_at || ''));
    const abandoned = !pidAlive(owner.pid)
      || (Number.isFinite(ageMs) && ageMs > STAGING_ABANDONED_MAX_AGE_MS);
    if (!abandoned) {
      skipped += 1;
      log(`own staging dir ${name} is still active; leaving it in place`);
      continue;
    }
    if (removed >= STAGING_CLEANUP_LIMIT) {
      skipped += 1;
      log(`own staging cleanup limit (${STAGING_CLEANUP_LIMIT}) reached; leaving ${name} for a later run`);
      continue;
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 });
      removed += 1;
      log(`cleared own abandoned staging dir ${name}`);
    } catch {
      skipped += 1;
      log(`could not clear own staging dir ${name}; leaving it in place`);
    }
  }
  return { removed, skipped };
}

function clearStaleDir(dirPath, label) {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 });
      log(`cleared stale ${label}`);
    }
  } catch {
    log(`${label} still in use; leaving it in place`);
  }
}

function moveAsideSuperseded(dirPath, oldPath) {
  if (!fs.existsSync(dirPath)) return true;
  // An older copy can survive a failed update. Move the current backup to a
  // free name until the new release passes the health checks.
  const parked = fs.existsSync(oldPath) ? `${oldPath}-${updateGeneration}` : oldPath;
  if (renameSwap(dirPath, parked)) {
    log(`previous ${path.basename(dirPath)} generation moved aside`);
    return true;
  }
  log(`could not move ${path.basename(dirPath)} aside`);
  return false;
}

function removeSupersededBackups() {
  const namePattern = /^(?:dist|node_modules)\.pre-update\.old(?:-[a-z0-9]+-[a-f0-9]{12})?$/u;
  let entries;
  try {
    entries = fs.readdirSync(repoRoot, { withFileTypes: true });
  } catch {
    log('unable to list superseded rollback assets; leaving them in place');
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !namePattern.test(entry.name)) continue;
    try {
      fs.rmSync(path.join(repoRoot, entry.name), { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 });
      log(`removed superseded rollback assets ${entry.name}`);
    } catch {
      log(`${entry.name} still in use; leaving it for a later verified update`);
    }
  }
}

async function findOtherLiveInstances() {
  // Before an in-place cutover, establish whether OTHER running Workbench
  // instances use this same checkout. Candidates are node.exe processes that
  // own a LISTENING socket, excluding this sidecar and the verified server
  // pid; each candidate is probed over HTTP and counts only when its own
  // /api/self-update/status proves it is a live Workbench on THIS repository
  // root. Multiple live instances sharing one checkout are never coordinated
  // in place and are never killed: the cutover refuses with a diagnostic.
  if (process.platform !== 'win32') return [];
  const script = windowsNodeListenerQuery(process.pid, serverPid);
  const output = await powershellJson(script, 30000);
  const rows = output.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter((row) => row && row.pid && row.port);
  const others = [];
  const normalizedRoot = repoRoot.replace(/[\\/]/ug, '/').toLowerCase();
  for (const row of rows) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const response = await fetch(`http://127.0.0.1:${row.port}/api/self-update/status`, { signal: controller.signal });
      clearTimeout(timer);
      if (!response.ok) continue;
      const body = await response.json().catch(() => null);
      if (body && body.ok === true && body.pid === row.pid) {
        const otherRoot = String(body.repoRoot || '');
        if (otherRoot && path.resolve(otherRoot).replace(/[\\/]/ug, '/').toLowerCase() === normalizedRoot) {
          others.push({ pid: row.pid, port: row.port });
        }
      }
    } catch { /* not a workbench or unresponsive */ }
  }
  return others;
}

async function prepareStaging() {
  const staging = stagingDir();
  fs.mkdirSync(staging, { recursive: true });
  // --shared keeps the staging object store on the same volume while making
  // the fetched target commit (which may only exist as a remote-tracking ref)
  // available to checkout in the isolated clone. The checkout is attached to
  // the configured branch name so the staged build identity records a real
  // source_branch (the official deployment verification rejects a
  // 'detached' identity, which a bare `--detach` checkout produced).
  const clone = await runChild('git', ['clone', '--shared', '--no-checkout', '--', repoRoot, staging], {
    cwd: path.dirname(repoRoot), env: gitEnvironment(), timeoutMs: 180000, killOnCancel: true,
  });
  // The owner marker is written only after the clone populated the directory
  // (git refuses to clone into a non-empty destination).
  if (clone.ok) {
    writeStagingOwner(staging);
    // The marker lives inside the staging root but is not part of the
    // project. Exclude it from the clone's own status so the staged build
    // identity (which reads `git status --porcelain`) reports a clean tree
    // instead of `source_dirty: true` caused by the marker itself.
    try {
      fs.appendFileSync(path.join(staging, '.git', 'info', 'exclude'), `\n${STAGING_OWNER_FILE}\n`, 'utf8');
    } catch { /* best effort; the marker may then show as untracked */ }
  }
  if (clone.cancelled) return { cancelled: true, staging };
  if (!clone.ok) return { ok: false, staging, reason: `staging clone failed: ${clone.tail}` };
  if (flags.holdStagingMs > 0) {
    log(`[test-hook] holding staging open for ${flags.holdStagingMs}ms`);
    await sleepMs(flags.holdStagingMs);
  }
  // Git can ignore --shared for a shallow source. Its remote-tracking tip
  // is then absent from staging. Fetch only the already verified local SHA.
  const present = await gitResult(['cat-file', '-e', target + '^{commit}'], { cwd: staging });
  if (present.cancelled) return { cancelled: true, staging };
  if (!present.ok) {
    const copy = await gitResult(['fetch', '--no-tags', '--no-recurse-submodules', '--', repoRoot, target], {
      cwd: staging, timeoutMs: 120000,
    });
    if (copy.cancelled) return { cancelled: true, staging };
    if (!copy.ok) return { ok: false, staging, reason: `staging target fetch failed: ${copy.tail}` };
  }
  const checkout = await runChild('git', ['checkout', '-B', branch, target], {
    cwd: staging, env: gitEnvironment(), timeoutMs: 120000, killOnCancel: true,
  });
  if (checkout.cancelled) return { cancelled: true, staging };
  if (!checkout.ok) return { ok: false, staging, reason: `staging checkout failed: ${checkout.tail}` };
  const head = await gitText(['rev-parse', 'HEAD'], { cwd: staging, env: gitEnvironment(), timeoutMs: 30000, killOnCancel: false });
  if (head.text.toLowerCase() !== String(target).toLowerCase()) {
    return { ok: false, staging, reason: `staging HEAD mismatch: ${head.text.slice(0, 12)}` };
  }
  // Workbench owns its desktop components in-tree and has no external
  // submodules (Workbench was retired), so a staging clone never needs a
  // submodule update.
  const submodules = 'none';
  return { ok: true, staging, submodules };
}

async function preflight(staging) {
  const indexFile = path.join(staging, 'dist', 'index.html');
  const manifestFile = path.join(staging, 'dist', 'workbench-build.json');
  if (!fs.existsSync(indexFile) || fs.statSync(indexFile).size < 100) {
    return { ok: false, reason: 'staged dist/index.html missing or empty' };
  }
  if (!fs.existsSync(path.join(staging, 'node_modules'))) {
    return { ok: false, reason: 'staged node_modules missing' };
  }
  if (!fs.existsSync(manifestFile)) return { ok: false, reason: 'staged workbench-build.json missing' };
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch {
    return { ok: false, reason: 'staged workbench-build.json unreadable' };
  }
  if (String(manifest?.source_commit || '').toLowerCase() !== String(target).toLowerCase()) {
    return { ok: false, reason: `staged build identity mismatch: ${String(manifest?.source_commit || '').slice(0, 12)}` };
  }
  // Parity with the official deployment verification
  // (scripts/verify_workbench_deployment.mjs), which rejects a staged build
  // whose recorded source branch differs from the configured target branch or
  // whose source tree was dirty. The self-update preflight must apply the
  // same identity gates BEFORE cutover so a wrong-branch or dirty build is
  // never swapped into place as if it were the verified release.
  if (String(manifest?.source_branch || '') !== String(branch)) {
    return { ok: false, reason: `staged build branch mismatch: ${String(manifest?.source_branch || '').slice(0, 40)}` };
  }
  if (manifest?.source_dirty !== false) {
    return { ok: false, reason: 'staged build came from a dirty working tree' };
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    return { ok: false, reason: 'staged build identity has no files' };
  }
  const actualIndexSha = sha256File(indexFile);
  if (manifest.index_sha256 && actualIndexSha !== String(manifest.index_sha256).toLowerCase()) {
    return { ok: false, reason: 'staged index.html hash does not match build identity' };
  }
  return { ok: true, manifest };
}

// ---------------------------------------------------------------------------
// Rollback / terminal helpers
// ---------------------------------------------------------------------------

function renameSwap(fromPath, toPath) {
  try {
    fs.renameSync(fromPath, toPath);
    return true;
  } catch {
    return false;
  }
}

function restorePreviousDist(fromHead) {
  clearStaleDir(failedDistPath, 'dist.failed');
  if (!fs.existsSync(previousDistPath)) {
    // Nothing was swapped away yet; the untouched dist must simply still exist.
    return fs.existsSync(distPath);
  }
  const markers = readParkedAssets();
  const markerCommit = String((markers && markers.dist && markers.dist.commit) || '').toLowerCase();
  const parked = markerCommit || parkedDistManifestCommit();
  const normalized = String(fromHead || '').toLowerCase();
  if (parked && parked !== normalized) {
    // Stale rollback assets from an older completed update: this run never
    // moved the live dist aside, so the live dist must simply still match.
    log(`previous dist assets belong to an older update (${parked.slice(0, 12)}); leaving the live dist untouched`);
    return fs.existsSync(distPath);
  }
  if (fs.existsSync(distPath) && !renameSwap(distPath, failedDistPath)) {
    log('could not move current dist aside during rollback');
    return false;
  }
  if (!renameSwap(previousDistPath, distPath)) {
    log('could not restore previous dist');
    return false;
  }
  return true;
}

function restorePreviousModules(fromHead) {
  clearStaleDir(failedModulesPath, 'node_modules.failed');
  if (!fs.existsSync(previousModulesPath)) {
    // Nothing was swapped away yet; the untouched modules must simply still exist.
    return fs.existsSync(nodeModulesPath);
  }
  // Stale rollback assets from an older completed update arrive as a
  // dist+modules PAIR: if the parked dist belongs to an older update, the
  // parked modules are stale too and the live node_modules stay untouched.
  if (fs.existsSync(previousDistPath)) {
    const parked = parkedDistManifestCommit();
    const normalized = String(fromHead || '').toLowerCase();
    if (parked && parked !== normalized) {
      log('previous node_modules assets belong to an older update; leaving the live node_modules untouched');
      return fs.existsSync(nodeModulesPath);
    }
  }
  if (fs.existsSync(nodeModulesPath) && !renameSwap(nodeModulesPath, failedModulesPath)) {
    log('could not move current node_modules aside during rollback');
    return false;
  }
  if (!renameSwap(previousModulesPath, nodeModulesPath)) {
    log('could not restore previous node_modules');
    return false;
  }
  return true;
}

function cleanupStaging(staging) {
  try { fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 }); } catch { /* ignore */ }
}

async function verifyDeployment(expectedCommit) {
  // HTTP readiness + build revision + essential UI asset route.
  const identity = await httpGet('/workbench-build.json', 5000);
  let manifest = null;
  if (identity.ok) {
    try { manifest = JSON.parse(identity.body || '{}'); } catch { manifest = null; }
  }
  if (!manifest || String(manifest.source_commit || '').toLowerCase() !== String(expectedCommit).toLowerCase()) {
    return { ok: false, reason: `served build identity does not match ${String(expectedCommit).slice(0, 12)}` };
  }
  const index = await httpGet('/', 5000);
  if (!index.ok || !(index.body || '').includes('<')) return { ok: false, reason: 'root UI route not ready' };
  const asset = (manifest.files || []).find((file) => file.path.endsWith('.js'));
  if (asset) {
    const assetResponse = await httpGet(`/${asset.path}`, 5000);
    if (!assetResponse.ok) return { ok: false, reason: `essential asset route failed: ${asset.path}` };
  }
  const status = await httpGet('/api/self-update/status', 5000);
  if (!status.ok) return { ok: false, reason: 'server API not ready' };
  return { ok: true, manifest };
}

async function verifyNewProcessIdentity(cutoverStartedAt, oldPid, expectedCommit) {
  const budgetStart = Date.now();
  let lastReason = 'updated server did not become healthy in time';
  while (Date.now() - budgetStart < VERIFY_BUDGET_MS) {
    const candidates = flags.verifyProcessSkip
      ? [{ pid: -1, created: new Date(cutoverStartedAt).toISOString() }]
      : await findServerProcess({ excludePid: oldPid, since: cutoverStartedAt });
    if (candidates.length > 0) {
      const candidatePid = candidates[0].pid === -1 ? null : candidates[0].pid;
      if (candidatePid) newServerPids.add(candidatePid);
      // The NEW pid must actually own the listening port; a stray process
      // that happens to match the command line is not a verified handover.
      if (candidatePid) {
        const listener = await proveListener(port, candidatePid);
        if (!listener.ok) {
          lastReason = `listener verification for pid ${candidatePid} on port ${port} failed: ${listener.reason}`;
          await new Promise((resolve) => setTimeout(resolve, VERIFY_INTERVAL_MS));
          continue;
        }
      }
      const check = await verifyDeployment(expectedCommit);
      if (check.ok) {
        lastReason = check.reason || lastReason;
        const runtime = await runtimeIdentity(expectedCommit);
        if (runtime.ok) {
          return {
            ok: true,
            newPid: candidatePid,
            manifest: check.manifest,
            runtimeSourceCommit: runtime.runtimeSourceCommit,
            runtimeSourceBranch: runtime.runtimeSourceBranch,
          };
        }
        lastReason = runtime.reason;
      }
      lastReason = check.reason || lastReason;
    }
    await new Promise((resolve) => setTimeout(resolve, VERIFY_INTERVAL_MS));
  }
  return { ok: false, reason: lastReason };
}

async function runtimeIdentity(expectedCommit) {
  const status = await httpGet('/api/self-update/status', 5000);
  let parsed = null;
  if (status.ok) {
    try { parsed = JSON.parse(status.body || '{}'); } catch { parsed = null; }
  }
  if (!parsed || parsed.ok !== true) return { ok: false, reason: 'server status API not ready' };
  const runtimeCommit = String(parsed.runtimeSourceCommit || '').toLowerCase();
  if (runtimeCommit !== String(expectedCommit).toLowerCase()) {
    return {
      ok: false,
      reason: `runtime source commit ${runtimeCommit.slice(0, 12) || 'empty'} does not match ${String(expectedCommit).slice(0, 12)}`,
    };
  }
  return {
    ok: true,
    runtimeSourceCommit: runtimeCommit,
    runtimeSourceBranch: String(parsed.runtimeSourceBranch || ''),
  };
}

function finish(extra = {}) {
  setProgress({ phase: 'done', completedAt: new Date().toISOString(), ...extra });
  const toShort = String(extra.to || target || '').slice(0, 7) || 'unknown';
  if (extra.verified === true) {
    logUserActivity('success', `Update completed and verified: now running ${toShort} on port ${port || 'unknown'}.`);
  } else if (extra.alreadyUpToDate) {
    logUserActivity('success', `Update skipped: local checkout is already at the target commit (${toShort}); no deployment was performed.`);
  } else {
    logUserActivity('success', `Update finished (${toShort}).`);
  }
  resolveReleaseGateOnExit();
  releaseRepoLock();
  releaseLock();
  log(`finished: done ${JSON.stringify(extra)}`);
  process.exit(0);
}

function fail(step, message, extra = {}) {
  try { process.stderr.write(`[sidecar] failed at ${step}: ${String(message || 'update_failed').slice(0, 400)}\n`); } catch { /* best effort */ }
  setProgress({ phase: 'failed', step, error: String(message || 'update_failed').slice(0, 400), failedAt: new Date().toISOString(), ...extra });
  logUserActivity('error', `Update failed during ${step}: ${String(message || 'unknown error').slice(0, 300)}.`);
  resolveReleaseGateOnExit();
  releaseRepoLock();
  releaseLock();
  log(`failed at ${step}: ${message}`);
  process.exit(3);
}

function cancelRun(extra = {}) {
  setProgress({ phase: 'cancelled', cancelledAt: new Date().toISOString(), ...extra });
  logUserActivity('warning', `Update cancelled during ${extra.stage || 'preparation'} before switching versions.`, 'cancel');
  resolveReleaseGateOnExit();
  releaseRepoLock();
  releaseLock();
  log(`cancelled ${JSON.stringify(extra)}`);
  process.exit(4);
}

function rolledBack(extra = {}) {
  setProgress({ phase: 'rolled_back', rolledBackAt: new Date().toISOString(), ...extra });
  const restored = String(extra.restoredTo || from || '').slice(0, 7) || 'previous version';
  logUserActivity('error', `Update rolled back: automatically restored and verified previous version (${restored}).`);
  resolveReleaseGateOnExit();
  releaseRepoLock();
  releaseLock();
  log(`rolled back: ${JSON.stringify(extra)}`);
  process.exit(5);
}

function recoveryRequired(step, message, extra = {}) {
  try { process.stderr.write(`[sidecar] recovery required at ${step}: ${String(message || 'recovery_required').slice(0, 400)}\n`); } catch { /* best effort */ }
  // Recovery could not establish a coherent version. The release gate must
  // NOT become ready: it is locked as recovery_required and the preserved
  // assets (staging, parked dist/node_modules) stay for manual repair.
  setProgress({ phase: 'recovery_required', step, error: String(message || 'recovery_required').slice(0, 400), failedAt: new Date().toISOString(), ...extra });
  logUserActivity('error', `Update failed during ${step} and automatic recovery could not complete: ${String(message || 'unknown error').slice(0, 300)}. Manual repair is required.`);
  resolveReleaseGateOnExit({ recoveryRequired: true });
  releaseRepoLock();
  releaseLock();
  log(`recovery required at ${step}: ${message}`);
  process.exit(6);
}

function writeRollbackManifest(value) {
  try { writeJsonAtomic(rollbackPath, { ...value, writtenAt: new Date().toISOString() }); } catch { /* best effort */ }
}

function writeDeployed(value) {
  try { writeJsonAtomic(deployedPath, { ...value, writtenAt: new Date().toISOString() }); } catch { /* best effort */ }
}

// ---------------------------------------------------------------------------
// Rollback (after cutover failure) â€” restores the previous release and VERIFIES it
// ---------------------------------------------------------------------------

async function rollbackToPrevious({ fromHead, staging, reason }) {
  log(`rolling back to previous release ${String(fromHead).slice(0, 12)} because: ${reason}`);
  logUserActivity('warning', `Verification failed (${String(reason || 'unknown reason').slice(0, 240)}). Automatically restoring previous version (${String(fromHead || '').slice(0, 7) || 'previous'})...`);
  setProgress({ phase: 'rolling_back', rollingBackAt: new Date().toISOString(), reason: String(reason).slice(0, 400) });
  const rollbackAssets = { head: fromHead, dist: 'dist.pre-update', nodeModules: 'node_modules.pre-update' };
  // Hold the release gate while the previous release is restored so the
  // supervisor can never respawn a half-restored tree.
  releaseGateBusy({ from: fromHead, to: fromHead, branch });
  // Terminate ONLY the verified process(es) owned by this update attempt: the
  // server killed at cutover plus any respawned pid observed while verifying
  // the candidate. Unrelated Workbench instances are never touched, even when
  // their command lines contain the same repository path.
  const killTargets = new Set([serverPid, ...newServerPids]);
  for (const pid of killTargets) {
    if (pid > 0 && pidAlive(pid)) {
      const killed = await killServer(pid);
      if (!killed.ok) log(`rollback: could not confirm exit of update-owned pid ${pid}: ${killed.reason}`);
    }
  }
  const source = flags.failRollbackGit
    ? { ok: false, tail: 'injected git checkout failure (test hook)' }
    : await checkoutReleaseCommit(fromHead, branch, { attachMode: headStateAtStart?.attached ? 'require' : 'detach' });
  if (!source.ok) {
    return recoveryRequired('rolling_back', `could not restore source to ${String(fromHead).slice(0, 12)}: ${source.tail}`, {
      rollbackAssets,
    });
  }
  if (flags.interruptRollbackAfter === 'source') {
    log('[test-hook] hard-exiting during rollback after source checkout (busy gate left behind)');
    process.exit(87);
  }
  const distOk = flags.failRollbackDist ? false : restorePreviousDist(fromHead);
  if (flags.interruptRollbackAfter === 'dist') {
    log('[test-hook] hard-exiting during rollback after dist restore (busy gate left behind)');
    process.exit(87);
  }
  // When the dist restore already failed the tree is unrecoverable in place:
  // never consume the parked node_modules - they must stay for manual repair.
  const modulesOk = distOk && !flags.failRollbackModules ? restorePreviousModules(fromHead) : false;
  if (flags.interruptRollbackAfter === 'modules') {
    log('[test-hook] hard-exiting during rollback after node_modules restore (busy gate left behind)');
    process.exit(87);
  }
  if (!distOk || !modulesOk) {
    return recoveryRequired('rolling_back', 'previous release assets could not be fully restored', {
      distOk, modulesOk, rollbackAssets,
    });
  }
  // A gate may become READY only after a coherent version is established.
  // Verify statically BEFORE releasing the supervisor; staging and every
  // preserved asset stay in place when verification fails.
  const coherence = verifyReleaseCoherence(fromHead);
  if (!coherence.ok) {
    return recoveryRequired('rolling_back', `restored tree is not coherent: ${coherence.reason}`, {
      rollbackAssets, preservedStaging: staging,
    });
  }
  releaseGateReady({ rollback: true, from: fromHead, to: fromHead, branch });
  log('rollback assets restored and statically verified; supervisor released to respawn the previous release');
  // Wait for the supervisor to respawn the old server, then verify the old build.
  const budgetStart = Date.now();
  let verified = false;
  while (Date.now() - budgetStart < VERIFY_BUDGET_MS) {
    const check = await verifyDeployment(fromHead);
    if (check.ok) {
      const runtime = await runtimeIdentity(fromHead);
      if (runtime.ok) { verified = true; break; }
    }
    await new Promise((resolve) => setTimeout(resolve, VERIFY_INTERVAL_MS));
  }
  if (!verified) {
    // The tree is statically coherent but did not become healthy: report a
    // recovery-required failure and preserve the staged candidate for repair.
    return recoveryRequired('rolling_back', 'previous release restored but did not become healthy; manual recovery required', {
      restoredTo: fromHead, rollbackAssets, preservedStaging: staging,
    });
  }
  cleanupStaging(staging);
  establishedAssets = { dist: null, node_modules: null };
  writeRollbackManifest({
    schema_version: 2,
    generation: updateGeneration,
    from: fromHead,
    to: target,
    headState: headStateAtStart,
    established: true,
    verified: true,
    assets: { dist: null, node_modules: null },
    reason,
  });
  rolledBack({ restoredTo: fromHead, restoreVerified: true, reason: String(reason).slice(0, 400) });
}

// ---------------------------------------------------------------------------
// Locking
// ---------------------------------------------------------------------------

function acquireLock() {
  fs.mkdirSync(dir, { recursive: true });
  const lock = { pid: process.pid, startedAt: new Date().toISOString() };
  const claim = () => {
    try {
      const handle = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(handle, JSON.stringify(lock), 'utf8');
      fs.closeSync(handle);
      return true;
    } catch { return false; }
  };
  if (claim()) return true;
  let existing = null;
  try { existing = JSON.parse(fs.readFileSync(lockPath, 'utf8') || '{}'); } catch { /* stale */ }
  if (existing?.pid && Number.isSafeInteger(existing.pid)) {
    try { process.kill(existing.pid, 0); return false; } catch { /* stale lock */ }
  }
  try { fs.rmSync(lockPath, { force: true }); } catch { /* ignore */ }
  return claim();
}

function releaseLock() {
  try { fs.rmSync(lockPath, { force: true }); } catch { /* ignore */ }
}

/**
 * Inter-instance serialisation for checkouts shared by more than one
 * Workbench instance. Unlike the per-instance state lock, this lock lives in
 * the repository itself so every sidecar - and the server's manual leftover
 * cleanup - agrees on it. A stale lock (dead pid) is stolen; a live holder
 * refuses the run with exit code 2 and the checkout is not modified.
 */
function acquireRepoLock() {
  const result = acquireRepoLockFile({
    repoRoot,
    instance: repoIdentity(),
    onHolderActive: (holder) => log(
      `repo-level sidecar lock held by live pid ${holder.pid} (instance ${String(holder.instance || '').slice(0, 12)}); refusing to run`,
    ),
  });
  return result.ok;
}

function releaseRepoLock() {
  // Only removes the claim while it still names this process: after a crash
  // the next sidecar steals the stale lock, and this must never delete it.
  releaseRepoLockFile({ repoRoot });
}

// ---------------------------------------------------------------------------
// Main pipeline
// ---------------------------------------------------------------------------

async function run() {
  if (!repoRoot || !stateDir) {
    log('missing required arguments (--repo-root / --state-dir)');
    process.exit(1);
  }
  if (!acquireLock()) {
    log('another self-update is already running');
    process.exit(2);
  }
  if (!acquireRepoLock()) {
    log('another sidecar is already updating this checkout (repo-level lock held)');
    releaseLock();
    process.exit(2);
  }
  // Only an absent or ready gate permits a new update. busy / recovery_required
  // mean the tree may be half-swapped and the supervisor's verified self-heal
  // (or a manual repair) must resolve it first. unreadable / malformed /
  // unsupported gates can never be treated as permission to start either:
  // the API, sidecar and supervisor all agree on this meaning.
  const gateStatus = classifyReleaseGate();
  if (gateStatus.state !== 'absent' && gateStatus.state !== 'ready') {
    const detail = gateStatus.state === 'unreadable'
      ? 'gate file exists but cannot be read'
      : gateStatus.state === 'malformed'
        ? 'gate record is malformed'
        : gateStatus.state === 'unsupported_schema'
          ? 'gate schema is not supported by this sidecar'
          : `gate is '${gateStatus.state}'`;
    log(`release gate state '${gateStatus.state}' blocks a new update (${detail})`);
    releaseRepoLock();
    releaseLock();
    process.exit(2);
  }
  // The cancel flag is honoured IMMEDIATELY and is never deleted at boot:
  // a cancel that lands between the server's /start cleanup and this
  // sidecar's startup (the "cancel right after Start" race) must win.
  stageGateNow('start');
  if (cancelRequested()) cancelRun({ stage: 'starting' });
  if (flags.cancelAfterStartMs > 0) {
    // Deliberately lands the cancel flag in the middle of a long child
    // (fetch / staging clone / npm ci / build): the child's own exit event
    // races the cancellation watcher, and the result must still be a
    // cancelled run - never a plain failure.
    log(`[test-hook] scheduling a cancel ${flags.cancelAfterStartMs}ms after start (cancellation race proof)`);
    setTimeout(() => {
      fs.mkdirSync(dir, { recursive: true });
      try { fs.writeFileSync(cancelPath, new Date().toISOString(), 'utf8'); } catch { /* best effort */ }
    }, flags.cancelAfterStartMs);
  }
  removeStaleStagingDirs();
  clearStaleDir(failedDistPath, 'dist.failed');
  clearStaleDir(failedModulesPath, 'node_modules.failed');
  // Sweep failed installs at startup. Superseded rollback assets are removed
  // only after this attempt verifies the new release.
  try {
    await sweepStaleBackups({ repoRoot, log });
  } catch (error) {
    log(`leftover backup cleanup skipped: ${String(error?.message || error).slice(0, 200)}`);
  }
  // Record the pre-update head identity (commit + branch attachment). It is
  // re-proven at cutover and drives branch restoration after rollback.
  headStateAtStart = await readHeadState();
  if (!headStateAtStart.head) {
    fail('starting', 'could not read the current HEAD before updating', { error_code: 'head_unavailable' });
  }
  setProgress({ phase: 'fetching', startedAt: new Date().toISOString(), from, to: target, port, remote, branch });
  log(`self-update started from=${from.slice(0, 12)} to=${target.slice(0, 12)} remote=${remote} branch=${branch} port=${port} flags=${JSON.stringify(flags.raw)}`);

  // Phase: fetching (read-only; the running deployment is untouched).
  stageGateNow('fetch');
  if (cancelRequested()) cancelRun({ stage: 'fetching' });
  const remoteUrl = await gitText(['remote', 'get-url', remote]);
  if (!remoteUrl.ok) fail('fetching', 'could not read the configured Git remote');
  const fetchEnv = selfUpdateFetchEnvironment(remoteUrl.text, readConfig().token, {
    dir, askpassPath, askpassCmdPath,
  });
  const fetched = await runChild('git', ['fetch', remote, branch], {
    cwd: repoRoot, env: { ...gitEnvironment(), ...fetchEnv },
    timeoutMs: 180000, killOnCancel: true, countAs: 'git',
  });
  if (fetched.cancelled) cancelRun({ stage: 'fetching' });
  if (!fetched.ok) fail('fetching', `git fetch failed: ${String(fetched.tail || '').slice(0, 300)}`);
  // P1-03: the commit THIS fetch delivered is authoritative. The
  // remote-tracking ref may be missing (fresh checkout / URL-only remote) or
  // stale (a narrowed fetch refspec that does not map this branch), and git
  // 2.56+ echoes the queried ref path on stdout even when the ref is
  // missing. FETCH_HEAD records exactly what the fetch just completed; only
  // a validated commit id may proceed, and it must match the routes' target.
  const fetchedHead = await gitText(['rev-parse', 'FETCH_HEAD'], { cwd: repoRoot, timeoutMs: 30000, killOnCancel: false });
  const trackedTarget = await gitText(['rev-parse', `refs/remotes/${remote}/${branch}`], { cwd: repoRoot, timeoutMs: 30000, killOnCancel: false });
  const fetchedTarget = fetchedHead.ok && /^[0-9a-f]{40}$/u.test(fetchedHead.text)
    ? fetchedHead
    : (trackedTarget.ok && /^[0-9a-f]{40}$/u.test(trackedTarget.text) ? trackedTarget : { ok: false, text: '' });
  if (!fetchedTarget.ok) fail('fetching', 'remote target ref unavailable');
  if (String(fetchedTarget.text).toLowerCase() !== String(target).toLowerCase() && !flags.targetRef) {
    fail('fetching', `remote target changed during fetch: ${fetchedTarget.text.slice(0, 12)}`);
  }
  if (cancelRequested()) cancelRun({ stage: 'fetching' });

  const currentHead = await gitText(['rev-parse', 'HEAD'], { cwd: repoRoot, timeoutMs: 30000, killOnCancel: false });
  if (!flags.force && currentHead.text.toLowerCase() === String(target).toLowerCase()) {
    finish({ alreadyUpToDate: true, to: target, verified: null });
  }

  // Phase: staging â€” an isolated checkout is prepared and validated first.
  setProgress({ phase: 'staging' });
  logUserActivity('info', `Preparing update in isolated staging workspace (${String(from || '').slice(0, 7) || 'current'} -> ${String(target || '').slice(0, 7) || 'target'}).`);
  stageGateNow('staging');
  if (cancelRequested()) cancelRun({ stage: 'staging' });
  const staged = await prepareStaging();
  if (staged.cancelled) {
    cleanupStaging(staged.staging);
    cancelRun({ stage: 'staging' });
  }
  if (!staged.ok) {
    cleanupStaging(staged.staging);
    fail('staging', staged.reason);
  }
  setProgress({ phase: 'staging', stagingDir: staged.staging, submodules: staged.submodules });
  if (flags.stopAt === 'staging') {
    setProgress({ phase: 'test_stopped', stopAt: 'staging', stagingDir: staged.staging });
    releaseLock();
    releaseRepoLock();
    log(`[test-hook] stopped after staging; staging dir retained at ${staged.staging}`);
    process.exit(7);
  }

  // Phase: installing (inside staging only).
  setProgress({ phase: 'installing' });
  logUserActivity('info', 'Installing dependencies for the new build.');
  stageGateNow('install');
  if (cancelRequested()) {
    cleanupStaging(staged.staging);
    cancelRun({ stage: 'installing' });
  }
  if (flags.failStage === 'install') {
    cleanupStaging(staged.staging);
    fail('installing', 'injected failure (test hook)');
  }
  log('step: installing (npm ci in staging)');
  const installed = await runNpm(['ci'], { cwd: staged.staging, timeoutMs: 20 * 60 * 1000 });
  if (installed.cancelled) {
    cleanupStaging(staged.staging);
    cancelRun({ stage: 'installing' });
  }
  if (!installed.ok) {
    const reason = installed.timeout ? 'npm ci timed out' : 'npm ci failed';
    cleanupStaging(staged.staging);
    fail('installing', reason, { tail: installed.tail });
  }

  // Phase: building (inside staging only).
  setProgress({ phase: 'building' });
  logUserActivity('info', `Building frontend assets for ${String(target || '').slice(0, 7) || 'target'}.`);
  stageGateNow('build');
  if (cancelRequested()) {
    cleanupStaging(staged.staging);
    cancelRun({ stage: 'building' });
  }
  if (flags.failStage === 'build') {
    cleanupStaging(staged.staging);
    fail('building', 'injected failure (test hook)');
  }
  log('step: building (npm run build in staging)');
  // The staging build produces the desktop runtime PAYLOAD only. Installing the
  // protected generation from here would target the clone's digest and could
  // abort the whole update on an install error that the post-cutover step is
  // meant to record as non-fatal.
  const built = await runNpm(['run', 'build'], { cwd: staged.staging, timeoutMs: 20 * 60 * 1000,
    extraEnv: { [DESKTOP_PAYLOAD_ONLY_ENV]: '1' } });
  if (built.cancelled) {
    cleanupStaging(staged.staging);
    cancelRun({ stage: 'building' });
  }
  if (!built.ok) {
    const reason = built.timeout ? 'npm run build timed out' : 'npm run build failed';
    cleanupStaging(staged.staging);
    fail('building', reason, { tail: built.tail });
  }

  // Phase: preflight â€” independent validation of the candidate.
  setProgress({ phase: 'preflight' });
  logUserActivity('info', 'Validating the candidate build before switching.');
  stageGateNow('preflight');
  if (cancelRequested()) {
    cleanupStaging(staged.staging);
    cancelRun({ stage: 'preflight' });
  }
  if (flags.failStage === 'preflight') {
    cleanupStaging(staged.staging);
    fail('preflight', 'injected failure (test hook)');
  }
  const preflighted = await preflight(staged.staging);
  if (!preflighted.ok) {
    cleanupStaging(staged.staging);
    fail('preflight', preflighted.reason);
  }

  // Phase: cutover gates â€” prove server identity, port and supervisor BEFORE any kill.
  setProgress({ phase: 'cutover' });
  stageGateNow('cutover');
  if (cancelRequested()) {
    cleanupStaging(staged.staging);
    cancelRun({ stage: 'cutover' });
  }
  const identity = await proveServerIdentity(serverPid);
  if (!identity.ok) {
    cleanupStaging(staged.staging);
    fail('cutover', `server identity not established: ${identity.reason}`, { error_code: 'server_identity_not_established' });
  }
  const listener = await proveListener(port, serverPid);
  if (!listener.ok) {
    cleanupStaging(staged.staging);
    fail('cutover', `port not established: ${listener.reason}`, { error_code: 'port_not_established' });
  }
  const supervisor = await proveSupervisor(serverPid);
  if (!supervisor.ok) {
    cleanupStaging(staged.staging);
    fail('cutover', `restart supervisor not established: ${supervisor.reason}`, { error_code: supervisor.error_code || 'supervisor_not_established' });
  }
  // FINAL cancellation gate: immediately before the server kill.
  if (cancelRequested()) {
    cleanupStaging(staged.staging);
    cancelRun({ stage: 'cutover', note: 'cancelled before server kill; deployment untouched' });
  }

  const fromHead = (await gitText(['rev-parse', 'HEAD'], { cwd: repoRoot, timeoutMs: 30000, killOnCancel: false })).text || from;
  const cutoverStartedAt = Date.now();
  // Re-prove update eligibility against the LIVE checkout immediately before
  // the kill: anything committed or moved since /start invalidates the run
  // rather than silently deploying over it.
  const nowState = await readHeadState();
  if (!nowState.head || nowState.head !== headStateAtStart.head) {
    cleanupStaging(staged.staging);
    fail('cutover', 'the live checkout HEAD changed during the update', { error_code: 'source_changed_during_update' });
  }
  if (nowState.attached && nowState.branchTip !== nowState.head) {
    cleanupStaging(staged.staging);
    fail('cutover', 'the configured branch tip changed during the update', { error_code: 'source_changed_during_update' });
  }
  const targetAncestry = await isAncestorOf(headStateAtStart.head, target);
  if (targetAncestry === false) {
    cleanupStaging(staged.staging);
    fail('cutover', 'the fetched target is not a descendant of the current HEAD; refusing to abandon work', { error_code: 'divergent_history' });
  }
  if (targetAncestry === null) {
    cleanupStaging(staged.staging);
    fail('cutover', 'could not verify the ancestry of the fetched target', { error_code: 'ancestry_unknown' });
  }
  const liveBuild = distBuildCommit(distPath);
  if (liveBuild !== fromHead.toLowerCase()) {
    cleanupStaging(staged.staging);
    fail('cutover', `The checkout (${fromHead.slice(0, 7)}) and live browser build (${liveBuild.slice(0, 7) || 'unknown'}) differ. Restore or rebuild the current release before updating.`,
      { error_code: 'live_build_mismatch' });
  }
  // Refuse the in-place update when ANOTHER live Workbench instance uses the
  // same checkout. Shared trees are never coordinated in place and unrelated
  // instances are never killed: a clear diagnostic beats a cross-kill.
  const otherInstances = await findOtherLiveInstances();
  if (otherInstances.length > 0) {
    cleanupStaging(staged.staging);
    fail('cutover', `another Workbench instance is using this checkout (pid ${otherInstances.map((row) => row.pid).join(', ')})`, { error_code: 'shared_checkout_instances' });
  }
  // Generation journal: INTENT first. An intent marker is NEVER proof that a
  // file movement completed - only the in-directory asset manifest written
  // before the move (and verified against the source commit afterwards) is.
  updateGeneration = newUpdateGeneration();
  writeParkedAssets({
    intent: {
      from: fromHead.toLowerCase(), to: String(target).toLowerCase(), branch,
      headState: headStateAtStart, startedAt: new Date().toISOString(),
    },
    dist: null, node_modules: null,
  });
  writeRollbackManifest({
    schema_version: 2, generation: updateGeneration, from: fromHead, to: target,
    headState: headStateAtStart, established: false, port, supervisor: supervisor.supervisor || null,
  });
  setProgress({ phase: 'cutover', cuttingOverAt: new Date().toISOString(), fromHead });
  log(`cutover: killing server ${serverPid} and swapping source/dist/node_modules`);
  logUserActivity('info', `Switching to ${String(target || '').slice(0, 7) || 'target'} and restarting Workbench on port ${port || 'unknown'}.`);

  // Kill the server only now. Cancellation arriving after this point runs the
  // pipeline to a DEFINED terminal state (verified new version, or rollback).
  // The release gate is raised BEFORE the kill so the supervisor can never
  // respawn a server while source/dist/node_modules are being swapped.
  releaseGateBusy({ from: fromHead, to: target, branch });
  const killed = await killServer(serverPid);
  if (!killed.ok) {
    fail('cutover', killed.reason || 'server kill failed', { error_code: 'kill_failed' });
  }
  if (flags.interruptCutoverAfter === 'gate') {
    log('[test-hook] hard-exiting right after the busy gate was raised and the server was killed (nothing parked yet)');
    process.exit(86);
  }
  const swapped = { source: false, dist: false, nodeModules: false };
  await slowSwapDelay('source');
  // The cutover itself only ever DETACHES HEAD; the configured branch is not
  // moved until the whole tree is swapped, so an interrupted cutover leaves
  // the branch at its pre-update tip and recovery can restore the exact
  // pre-update branch identity.
  const sourceSwap = await checkoutReleaseCommit(target, branch, { attachMode: 'detach' });
  if (!sourceSwap.ok) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: `source swap failed: ${sourceSwap.tail}` });
  }
  swapped.source = true;
  if (flags.interruptCutoverAfter === 'source') {
    log('[test-hook] hard-exiting after source swap (interrupted cutover; busy gate left behind)');
    process.exit(86);
  }
  await slowSwapDelay('dist');
  // dist: intent -> supersede the older generation's copy (kept, not deleted)
  // -> park THIS release into the canonical dir -> verify -> record the
  // completed movement. Keep the older copy until the new release is healthy.
  writeParkedAssets({ dist: { state: 'intended', dir: 'dist.pre-update', commit: fromHead.toLowerCase() } });
  if (flags.interruptCutoverAfter === 'dist-pre-marker') {
    log('[test-hook] hard-exiting between the dist intent marker and any file movement (busy gate left behind)');
    process.exit(86);
  }
  clearStaleDir(failedDistPath, 'dist.failed');
  if (!moveAsideSuperseded(previousDistPath, previousDistOldPath)) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: 'could not move the previous dist generation aside' });
  }
  if (flags.interruptCutoverAfter === 'dist-old-moved') {
    log('[test-hook] hard-exiting after the previous dist generation was moved aside (busy gate left behind)');
    process.exit(86);
  }
  // The asset manifest is written INTO the live dist just before the rename,
  // so the parked dir can never exist without its own proof of origin.
  writeAssetManifest(distPath, { asset: 'dist', commit: fromHead });
  if (fs.existsSync(distPath) && !renameSwap(distPath, previousDistPath)) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: 'could not move current dist aside' });
  }
  const distParked = verifyParkedAssetDir(previousDistPath, { commit: fromHead, generation: updateGeneration });
  if (!distParked.ok) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: `parked dist could not be verified: ${distParked.reason}` });
  }
  writeParkedAssets({ dist: { state: 'parked', dir: 'dist.pre-update', commit: fromHead.toLowerCase(), verified: true } });
  establishedAssets = { ...establishedAssets, dist: { dir: 'dist.pre-update', commit: fromHead.toLowerCase() } };
  writeRollbackManifest({
    schema_version: 2, generation: updateGeneration, from: fromHead, to: target,
    headState: headStateAtStart, established: true, port, assets: establishedAssets,
  });
  if (flags.interruptCutoverAfter === 'dist-parked') {
    log('[test-hook] hard-exiting after the dist was parked and verified but before the staged dist was installed (busy gate left behind)');
    process.exit(86);
  }
  if (!renameSwap(path.join(staged.staging, 'dist'), distPath)) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: 'could not move staged dist into place' });
  }
  swapped.dist = true;
  if (flags.interruptCutoverAfter === 'dist') {
    log('[test-hook] hard-exiting after dist swap (interrupted cutover; busy gate left behind)');
    process.exit(86);
  }
  await slowSwapDelay('node_modules');
  // node_modules: identical intent -> supersede -> park -> verify -> complete
  // sequence. The package-lock hash is recorded at park time and re-checked
  // whenever these assets are restored.
  writeParkedAssets({ node_modules: { state: 'intended', dir: 'node_modules.pre-update', commit: fromHead.toLowerCase() } });
  if (flags.interruptCutoverAfter === 'modules-pre-marker') {
    log('[test-hook] hard-exiting between the node_modules intent marker and any file movement (busy gate left behind)');
    process.exit(86);
  }
  clearStaleDir(failedModulesPath, 'node_modules.failed');
  if (!moveAsideSuperseded(previousModulesPath, previousModulesOldPath)) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: 'could not move the previous node_modules generation aside' });
  }
  if (flags.interruptCutoverAfter === 'modules-old-moved') {
    log('[test-hook] hard-exiting after the previous node_modules generation was moved aside (busy gate left behind)');
    process.exit(86);
  }
  let packageLockSha = '';
  try { packageLockSha = sha256File(path.join(nodeModulesPath, '.package-lock.json')); } catch { packageLockSha = ''; }
  writeAssetManifest(nodeModulesPath, { asset: 'node_modules', commit: fromHead, packageLockSha256: packageLockSha });
  if (fs.existsSync(nodeModulesPath) && !renameSwap(nodeModulesPath, previousModulesPath)) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: 'could not move current node_modules aside' });
  }
  const modulesParked = verifyParkedAssetDir(previousModulesPath, { commit: fromHead, generation: updateGeneration });
  if (!modulesParked.ok) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: `parked node_modules could not be verified: ${modulesParked.reason}` });
  }
  writeParkedAssets({ node_modules: { state: 'parked', dir: 'node_modules.pre-update', commit: fromHead.toLowerCase(), verified: true } });
  establishedAssets = { ...establishedAssets, node_modules: { dir: 'node_modules.pre-update', commit: fromHead.toLowerCase() } };
  writeRollbackManifest({
    schema_version: 2, generation: updateGeneration, from: fromHead, to: target,
    headState: headStateAtStart, established: true, port, assets: establishedAssets,
  });
  if (flags.interruptCutoverAfter === 'modules-parked') {
    log('[test-hook] hard-exiting after node_modules were parked and verified but before the staged modules were installed (busy gate left behind)');
    process.exit(86);
  }
  if (!renameSwap(path.join(staged.staging, 'node_modules'), nodeModulesPath)) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: 'could not move staged node_modules into place' });
  }
  swapped.nodeModules = true;
  if (flags.interruptCutoverAfter === 'modules') {
    log('[test-hook] hard-exiting after node_modules swap (interrupted cutover; busy gate left behind)');
    process.exit(86);
  }
  // Remove the asset manifests the park wrote into the directories that are
  // now LIVE again (they travelled with the rename).
  try { fs.unlinkSync(path.join(distPath, ASSET_MANIFEST_FILE_NAME)); } catch { /* none */ }
  try { fs.unlinkSync(path.join(nodeModulesPath, ASSET_MANIFEST_FILE_NAME)); } catch { /* none */ }
  // Attach the configured branch BEFORE releasing the supervisor so the
  // respawned server's runtime branch identity is correct from its first
  // start. The branch moves strictly as a safe fast-forward (or not at all);
  // an attached start that cannot re-attach is a clear failure, never a
  // silent detach.
  const attach = await checkoutReleaseCommit(target, branch, { attachMode: headStateAtStart?.attached ? 'require' : 'prefer' });
  if (!attach.ok && headStateAtStart?.attached) {
    await rollbackToPrevious({ fromHead, staging: staged.staging, reason: `branch re-attach failed: ${attach.tail}` });
  }
  // Every swap is complete: the protected desktop runtime must now describe
  // THIS tree (not the staging clone), before the release is announced as
  // successful and the supervisor is released. Non-fatal by contract.
  let desktopRuntime;
  try {
    desktopRuntime = await ensureDesktopRuntime({ root: repoRoot, staging: staged.staging, skip: flags.skipDesktopRuntime });
  } catch (error) {
    desktopRuntime = { installed: false, error: `desktop_runtime_check_failed: ${String(error?.message || error).slice(0, 160)}` };
  }
  setProgress({ desktop_runtime: desktopRuntime });
  // `installed` now means "installed AND passed the protected verification".
  // Anything else that carries a reason is logged as a failure, so the update
  // receipt never advertises a runtime the service will refuse to use.
  if (desktopRuntime?.installed === true && !desktopRuntime.error) {
    log(`desktop runtime installed and verified for the live tree (digest ${String(desktopRuntime.digest).slice(0, 12)})`);
  } else if (desktopRuntime?.error) {
    const exit = desktopRuntime.exit_code === undefined || desktopRuntime.exit_code === null ? '' : ` (installer exit ${desktopRuntime.exit_code})`;
    log(`desktop runtime not available for the live tree: ${desktopRuntime.error}${exit} (update continues; Remote Desktop reports the reason)`);
  } else if (desktopRuntime?.state === 'present') {
    log(`desktop runtime already matches the live tree (digest ${String(desktopRuntime.digest).slice(0, 12)}, installer payload ${desktopRuntime.payload || 'unknown'})`);
  }
  // All swaps are complete and the tree is coherent for the new release.
  releaseGateReady({ rollback: false, from: fromHead, to: target, branch });
  log('cutover swaps complete; supervisor released; waiting for the respawned server');

  // Phase: verifying â€” new process identity, build revision, HTTP readiness, UI route.
  setProgress({ phase: 'verifying', swapped });
  logUserActivity('info', `Verifying restarted Workbench on port ${port || 'unknown'} for ${String(target || '').slice(0, 7) || 'target'}.`);
  stageGateNow('verify');
  const cancelledAfterCutover = cancelRequested();
  if (flags.failStage === 'restart-verify') {
    // Verification is short-circuited, but the supervisor may already have
    // respawned the server for the new release. Those processes belong to
    // THIS update attempt and must be recorded so a rollback terminates them
    // - the rollback kills ONLY update-owned pids, so missing one here would
    // leave a stale server holding the port over the restored release.
    const spawned = await findServerProcess({ excludePid: serverPid, since: cutoverStartedAt });
    for (const row of spawned) newServerPids.add(row.pid);
  }
  const verified = flags.failStage === 'restart-verify'
    ? { ok: false, reason: 'injected verification failure (test hook)' }
    : await verifyNewProcessIdentity(cutoverStartedAt, serverPid, target);
  if (!verified.ok) {
    await rollbackToPrevious({
      fromHead, staging: staged.staging,
      reason: `${verified.reason}${cancelledAfterCutover ? ' (cancellation arrived after cutover)' : ''}`,
    });
  }
  writeDeployed({ commit: target, branch, verifiedAt: new Date().toISOString(), from: fromHead });
  writeRollbackManifest({
    schema_version: 2, generation: updateGeneration, from: fromHead, to: target,
    headState: headStateAtStart, established: true, verified: true, port,
    assets: establishedAssets,
  });
  removeSupersededBackups();
  cleanupStaging(staged.staging);
  finish({
    to: target, from: fromHead, verified: true,
    newPid: verified.newPid,
    rollbackAssets: establishedAssets,
    cancelledAfterCutover: Boolean(cancelledAfterCutover),
    submodules: staged.submodules,
    desktopRuntime,
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  run().catch((error) => {
    log(`unexpected sidecar error: ${String(error?.stack || error?.message || error)}`);
    logUserActivity('error', `Update failed unexpectedly: ${String(error?.message || 'unexpected_error').slice(0, 300)}.`);
    setProgress({ phase: 'failed', step: 'unexpected', error: String(error?.message || 'unexpected_error').slice(0, 400), failedAt: new Date().toISOString() });
    resolveReleaseGateOnExit();
    releaseRepoLock();
    releaseLock();
    process.exit(3);
  });
}

export {
  parseArgs, readTestOverrides, runChild, gitText, proveSupervisor, proveListener,
  proveServerIdentity, verifyDeployment, rollbackToPrevious, preflight, sha256File,
  removeStaleStagingDirs, stagingDir, repoIdentity, readReleaseGate, classifyReleaseGate,
  writeStagingOwner, testContextActive, verifyReleaseCoherence, STAGING_PREFIX, STAGING_OWNER_FILE,
  readSupervisorCapability, supervisorProcessIdentity, readParkedAssets, writeParkedAssets,
  readAssetManifest, verifyParkedAssetDir, findOtherLiveInstances, readHeadState,
  checkoutReleaseCommit, acquireRepoLock, releaseRepoLock, ensureDesktopRuntime,
};
