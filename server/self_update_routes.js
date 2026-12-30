// Workbench self-update control routes.
//
// Owns the instance-private update configuration (GitHub token, target remote
// and branch) under the Workbench state directory. Never persists tokens in
// the repository and never returns token values over HTTP.
//
// Privacy: every /api/self-update path is registered in the private
// request-content policy so bodies (especially the PAT) never enter HTTP
// diagnostics even when opt-in content logging is enabled.
//
// Performance: GET /status performs ZERO child-process launches (no git); it
// serves a cached identity snapshot that is refreshed only on explicit
// /check and /start calls. The sole exception is a one-shot reconciliation
// at process start, which re-runs the snapshot computation exactly once when
// the supervisor's runtime identity proves the persisted snapshot describes
// a different checkout (the normal case right after an update restart);
// that is a bounded startup action, never a per-request or polling loop.
// Idle Workbench performs no self-update polling.
//
// Operator access: all routes inherit the existing local-Workbench request
// guard mounted on /api in index.js; no separate authorization system.
import express from 'express';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIVITY_LOG_FILENAME,
  appendActivityEntry,
  describeErrorCode,
  formatActivityEntriesText,
  formatCommitRef,
  isIsoTimestamp,
  readActivityEntries,
  redactSecret,
} from './self_update_activity_log.js';
import {
  formatLeftoverBytes,
  removeStaleBackups,
  scanStaleBackups,
} from './self_update_leftovers.js';
import {
  acquireRepoLock,
  readRepoLock,
  releaseRepoLock,
} from './self_update_repo_lock.js';
import { windowsNodeListenerQuery } from './self_update_listener_scan.js';
import { selfUpdateFetchEnvironment } from './self_update_git_auth.js';
import { writeDurableFile } from './state_file_durability.js';
import { createAutoUpdateController } from './self_update_auto.js';
import { autoWindowOccurrence, normalizeHhmmInput, parseWindowTimeInput, readAutoWindow } from './self_update_window.js';

/**
 * Event-driven child execution. The Workbench API must stay responsive while
 * an update check or start is running, so git, PowerShell and icacls all run
 * asynchronously with a bounded timeout on request paths - a slow fetch or a
 * slow process probe can never freeze other API requests (concurrent API
 * responsiveness). `execFileSync` remains ONLY for the one-shot git probe at
 * router creation, which never runs on a request path.
 */
function runProcessAsync(command, args, { timeoutMs = 15000, env, trim = true } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: env ? { ...process.env, ...env } : process.env,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* already gone */ }
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, timedOut: false, stdout: '', stderr: String(error?.message || error), status: null });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0 && !timedOut,
        timedOut,
        stdout: trim ? stdout.trim() : stdout,
        stderr: stderr.trim(),
        status: code === null ? (timedOut ? null : 0) : Number(code),
      });
    });
  });
}
const RUNNING_PHASES = new Set(['queued', 'fetching', 'staging', 'installing', 'building', 'preflight', 'cutover', 'verifying', 'rolling_back']);
const TERMINAL_PHASES = new Set(['done', 'failed', 'cancelled', 'rolled_back', 'recovery_required']);
const TOKEN_MAX_LENGTH = 256;
const TOKEN_MIN_LENGTH = 8;
const SUPERVISOR_CACHE_MS = 60000;
const REQUIRED_SUPERVISOR_PROTOCOL = 1;

/**
 * Cheap, subprocess-free supervisor capability probe. The RUNNING gate-aware
 * supervisor publishes a capability record at its own startup
 * (<repo>/.wb-update-release/supervisor-capability.json). A legacy or generic
 * supervisor publishes nothing; the update is refused with a one-time
 * restart instruction instead of silently proceeding. The sidecar re-verifies
 * the record against the live process at cutover; this probe only enables an
 * early, clear refusal and a status badge.
 */
export function readSupervisorCapability({ repoRoot }) {
  const filePath = path.join(repoRoot, '.wb-update-release', 'supervisor-capability.json');
  let value = null;
  try {
    value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return { gateCapable: false, migrationRequired: true, reason: 'capability file missing or unreadable' };
  }
  if (!value || value.schema_version !== 1 || !Number.isSafeInteger(Number(value.pid))
    || typeof value.protocol_version !== 'number') {
    return { gateCapable: false, migrationRequired: true, reason: 'unrecognised capability record' };
  }
  if (value.protocol_version !== REQUIRED_SUPERVISOR_PROTOCOL) {
    return {
      gateCapable: false,
      migrationRequired: true,
      protocolVersion: value.protocol_version,
      reason: 'unsupported release-gate protocol',
    };
  }
  const pid = Number(value.pid);
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch { alive = false; }
  if (!alive) {
    return { gateCapable: false, migrationRequired: true, pid, reason: 'recorded supervisor process is not alive' };
  }
  return {
    gateCapable: true,
    migrationRequired: false,
    protocolVersion: value.protocol_version,
    pid,
    port: Number.isSafeInteger(Number(value.port)) ? Number(value.port) : null,
  };
}

function gitExecutable() {
  const candidates = ['git', 'C:\\Program Files\\Git\\cmd\\git.exe'];
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
      return candidate;
    } catch { /* try the next candidate */ }
  }
  return 'git';
}

export function isValidSelfUpdateToken(token) {
  return typeof token === 'string' && token.length >= TOKEN_MIN_LENGTH
    && token.length <= TOKEN_MAX_LENGTH && !/[\s\u0000-\u001f]/u.test(token);
}

export function maskSelfUpdateToken(token) {
  const text = String(token || '');
  if (text.length < TOKEN_MIN_LENGTH) return '\u2022\u2022\u2022\u2022';
  return `${text.slice(0, 10)}\u2026${text.slice(-4)}`;
}

export function resolveSelfUpdatePaths({
  repoRoot = process.env.HASHI_WORKBENCH_REPOSITORY_ROOT || '',
  stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || '',
} = {}) {
  const root = path.resolve(repoRoot || process.cwd());
  const base = path.resolve(stateDir || path.join(root, '.workbench-private'));
  const dir = path.join(base, 'self-update');
  return {
    repoRoot: root,
    stateDir: base,
    dir,
    configPath: path.join(dir, 'config.json'),
    progressPath: path.join(dir, 'progress.json'),
    snapshotPath: path.join(dir, 'snapshot.json'),
    deployedPath: path.join(dir, 'deployed.json'),
    rollbackPath: path.join(dir, 'rollback.json'),
    lockPath: path.join(dir, 'lock.json'),
    cancelPath: path.join(dir, 'cancel.flag'),
    logPath: path.join(dir, 'log.txt'),
    activityLogPath: path.join(dir, ACTIVITY_LOG_FILENAME),
    checkPath: path.join(dir, 'check.json'),
    askpassPath: path.join(dir, 'git-askpass.cjs'),
    askpassCmdPath: path.join(dir, 'git-askpass.cmd'),
  };
}

function readJson(filePath, fallback = null) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  writeDurableFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporary, filePath);
}

async function gitResult(gitExec, repoRoot, args, { timeout = 15000, env, trimStdout = true } = {}) {
  if (typeof gitExec === 'function') {
    // Injected test stub (kept for the deterministic concurrency and
    // zero-launch tests): may return a value, a promise, or throw.
    const value = gitExec(['-C', repoRoot, ...args]);
    const resolved = value && typeof value.then === 'function' ? await value : value;
    if (resolved && typeof resolved === 'object' && ('ok' in resolved || 'stdout' in resolved)) {
      const stdout = String(resolved.stdout || '');
      return {
        ok: resolved.ok !== false,
        stdout: trimStdout ? stdout.trim() : stdout,
        stderr: String(resolved.stderr || ''),
        status: resolved.status,
      };
    }
    const stdout = String(resolved || '');
    return { ok: true, stdout: trimStdout ? stdout.trim() : stdout, stderr: '' };
  }
  return runProcessAsync(gitExec, ['-C', repoRoot, ...args], { timeoutMs: timeout, env, trim: trimStdout });
}

async function isAncestorOf(gitExec, repoRoot, ancestor, descendant) {
  const result = await gitResult(gitExec, repoRoot, ['merge-base', '--is-ancestor', ancestor, descendant], { timeout: 10000 });
  if (result.ok) return true;
  if (result.status === 1) return false;
  return null;
}

function readConfig(paths) {
  const value = readJson(paths.configPath, {});
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value;
}

function writeConfig(paths, patch) {
  const next = { ...readConfig(paths), ...patch };
  writeJsonAtomic(paths.configPath, next);
  return next;
}

async function remoteFor(gitExec, repoRoot, config) {
  const name = String(config.remote || 'origin');
  const listed = await gitResult(gitExec, repoRoot, ['remote']);
  const names = (listed.stdout || '').split(/\r?\n/u).map((value) => value.trim()).filter(Boolean);
  if (!names.includes(name)) return null;
  const url = await gitResult(gitExec, repoRoot, ['remote', 'get-url', name]);
  return { name, url: url.stdout || '' };
}

function remoteHost(url) {
  if (!url) return '';
  if (/^(https?|ssh):\/\//u.test(url)) {
    try { return new URL(url).host || url; } catch { return url; }
  }
  return `local:${path.basename(url.replace(/[\\/]$/u, '')) || 'path'}`;
}

async function fetchRemote(gitExec, repoRoot, paths, config, {
  timeout = 120000, branch: branchOverride = '', autoWindowKey = '', autoGuard = null,
} = {}) {
  const remote = await remoteFor(gitExec, repoRoot, config);
  if (!remote) return { ok: false, code: 'remote_not_found' };
  // The automatic path must always follow main, whatever branch the manual
  // button was pointed at; manual clicks keep passing no override.
  const branch = String(branchOverride || config.branch || 'main');
  const env = selfUpdateFetchEnvironment(remote.url, config.token, paths);
  // P1 (round 3 review): every caller-side re-check sits BEFORE the awaits
  // above (remote lookup, askpass preparation), so a window that closes while
  // that preparation is in flight would still buy one more network round trip.
  // This is the last synchronous check before the git call itself: an
  // automatic caller that is no longer eligible returns "not run" without
  // fetching. A manual click carries no window key and is never gated here.
  if (autoWindowKey) {
    const still = typeof autoGuard === 'function'
      ? autoGuard(autoWindowKey)
      : { ok: false, reason: 'window_guard_missing' };
    if (!still || still.ok !== true) {
      const reason = (still && still.reason) || 'window_closed';
      return {
        ok: false,
        code: 'auto_window_closed',
        reason,
        detail: `the automatic upgrade window is no longer eligible (${reason})`,
      };
    }
  }
  const result = await gitResult(gitExec, repoRoot, ['fetch', remote.name, branch], { timeout, env });
  if (!result.ok) {
    const detail = String(result.stderr || result.stdout || 'git fetch failed').slice(0, 400);
    const redacted = config.token ? detail.split(config.token).join('\u2022\u2022\u2022') : detail;
    return { ok: false, code: 'fetch_failed', detail: redacted };
  }
  // P1-03: the target must come from THIS successful fetch. The
  // remote-tracking ref may not exist yet (fresh checkout / URL-only remote)
  // and git 2.56+ rev-parse echoes the queried ref path on stdout even when
  // the ref is missing, so a bare ref path must never be accepted as a
  // target. FETCH_HEAD is the authoritative record of the just-completed
  // fetch; its value must look like a real object id and be proven to exist
  // as a commit before it may drive check/start decisions.
  const fetchedHead = await gitResult(gitExec, repoRoot, ['rev-parse', 'FETCH_HEAD'], { timeout: 10000 });
  const target = String(fetchedHead.stdout || '');
  if (!fetchedHead.ok || !/^[0-9a-f]{40}$/u.test(target)) {
    return { ok: false, code: 'target_unresolvable', detail: 'the fetched commit could not be resolved from FETCH_HEAD' };
  }
  const verify = await gitResult(gitExec, repoRoot, ['cat-file', '-e', `${target}^{commit}`], { timeout: 10000 });
  if (!verify.ok) {
    return { ok: false, code: 'target_missing', detail: 'the fetched commit object is not present in the repository' };
  }
  return { ok: true, target, branch, remote: remote.name };
}

function updateIsRunning(paths, progress) {
  if (!progress || !RUNNING_PHASES.has(progress.phase)) return false;
  const lock = readJson(paths.lockPath, null);
  if (lock?.pid && Number.isSafeInteger(lock.pid)) {
    try { process.kill(lock.pid, 0); return true; } catch { /* pid gone; treat as stale */ }
  }
  const updatedAt = Date.parse(String(progress.updatedAt || ''));
  if (progress.phase === 'queued' && Number.isFinite(updatedAt) && Date.now() - updatedAt < 30000) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Identity snapshot (refreshed only on explicit check/start; NEVER per status)
// ---------------------------------------------------------------------------

async function readCommitDate(gitExec, repoRoot, ref) {
  const target = String(ref || '').trim();
  if (!target) return '';
  try {
    const result = await gitResult(gitExec, repoRoot, ['show', '-s', '--format=%cI', target], { timeout: 10000 });
    const value = result.ok ? String(result.stdout || '').trim() : '';
    return isIsoTimestamp(value) ? value : '';
  } catch {
    return '';
  }
}

async function computeSnapshot(gitExec, repoRoot, paths, config) {
  // P1-01: exit statuses of the identity commands are authoritative. A failed
  // probe must never be reported as a successful value (a failed branch probe
  // is not "detached", and a failed status probe is not "clean").
  const branchResult = await gitResult(gitExec, repoRoot, ['branch', '--show-current']);
  const branch = branchResult.ok ? (branchResult.stdout || 'detached') : 'unknown';
  const commitResult = await gitResult(gitExec, repoRoot, ['rev-parse', 'HEAD']);
  const commit = commitResult.ok ? (commitResult.stdout || '') : '';
  const commitDate = commit ? await readCommitDate(gitExec, repoRoot, commit) : '';
  // Never trim -z output: the leading status-code column of the first entry
  // starts with a space that trim() would silently swallow.
  const dirtyOutput = await gitResult(gitExec, repoRoot, ['status', '--porcelain', '-z', '--untracked-files=normal'], { timeout: 30000, trimStdout: false });
  // A failed `git status` must never fabricate a clean tree: dirty stays
  // null (unknown) and gitStatusOk=false marks the lists as unverifiable.
  const gitStatusOk = Boolean(dirtyOutput.ok);
  const trackedChanges = [];
  const untracked = [];
  if (gitStatusOk && dirtyOutput.stdout) {
    // -z output: NUL-separated 'XY path' entries; renames carry their origin
    // path as an extra NUL-terminated entry that carries no status code.
    const parts = dirtyOutput.stdout.split('\u0000');
    for (let index = 0; index < parts.length; index += 1) {
      const entry = parts[index];
      if (!entry || entry.length < 4) continue;
      const code = entry.slice(0, 2);
      const rel = entry.slice(3);
      if (code === '??') {
        untracked.push({ path: rel, kind: 'untracked' });
      } else {
        trackedChanges.push({ path: rel, kind: code });
        if (code[0] === 'R' || code[1] === 'R') index += 1; // skip rename origin
      }
    }
  }
  const dirty = gitStatusOk ? trackedChanges.length > 0 || untracked.length > 0 : null;
  const remote = await remoteFor(gitExec, repoRoot, config);
  let behind = null;
  let ahead = null;
  if (remote) {
    const ref = `refs/remotes/${remote.name}/${String(config.branch || 'main')}`;
    const counts = await gitResult(gitExec, repoRoot, ['rev-list', '--left-right', '--count', `HEAD...${ref}`]);
    if (counts.ok && /^\d+\t\d+$/u.test(counts.stdout)) {
      const [left, right] = counts.stdout.split('\t').map(Number);
      ahead = left;
      behind = right;
    }
  }
  return {
    branch,
    commit,
    commitShort: commit.slice(0, 7),
    commitDate,
    dirty,
    gitStatusOk,
    trackedChanges,
    untracked,
    remoteName: remote ? remote.name : null,
    remoteHost: remote ? remoteHost(remote.url) : null,
    branchTarget: String(config.branch || 'main'),
    behind,
    ahead,
    upToDate: behind === 0 && ahead === 0,
    computedAt: new Date().toISOString(),
  };
}

// Paths that `git checkout <target>` would touch, i.e. every tracked path
// that differs between the current HEAD and the fetched target. Untracked
// files at any of these paths would make the cutover checkout refuse (or,
// worse, be silently replaced) â€” those are the untracked files that must
// still block an automatic update.
async function pathsChangedBetween(gitExec, repoRoot, from, to) {
  if (!from || !to || from === to) return [];
  const diff = await gitResult(gitExec, repoRoot, ['diff', '--name-only', '-z', from, to], { timeout: 30000 });
  if (!diff.ok) return null;
  return String(diff.stdout || '').split('\u0000').filter(Boolean);
}

function untrackedConflicts(untracked, changedPaths) {
  // A null changedPaths means the target diff could not be computed: fail
  // safe by treating every untracked file as conflicting, so an automatic
  // update can never gamble on paths it could not verify.
  if (changedPaths === null) {
    return untracked.map((row) => ({ ...row, reason: 'target_diff_unavailable' }));
  }
  const changed = new Set(changedPaths.map((value) => value.replace(/\\/gu, '/')));
  return untracked
    .map((row) => String(row.path || '').replace(/\\/gu, '/'))
    .filter((rel) => changed.has(rel))
    .map((rel) => ({ path: rel, kind: 'untracked', reason: 'target_version_contains_path' }));
}

async function stashLocalChanges(gitExec, repoRoot) {
  const message = `workbench-self-update-${new Date().toISOString().replace(/[:.]/gu, '-')}`;
  const pushed = await gitResult(gitExec, repoRoot, ['stash', 'push', '--include-untracked', '-m', message], { timeout: 120000 });
  if (!pushed.ok) return { ok: false, detail: String(pushed.stderr || 'stash failed').slice(0, 300) };
  const verify = await gitResult(gitExec, repoRoot, ['status', '--porcelain', '--untracked-files=normal'], { timeout: 30000 });
  if (!verify.ok || verify.stdout !== '') {
    // Restore immediately so a partial stash can never be mistaken for
    // progress; if even that fails, the stash itself still holds the work.
    await gitResult(gitExec, repoRoot, ['stash', 'pop'], { timeout: 120000 });
    return { ok: false, detail: 'worktree not clean after stash; update refused' };
  }
  const list = await gitResult(gitExec, repoRoot, ['stash', 'list', '--format=%gd %s'], { timeout: 15000 });
  const refLine = String(list.stdout || '').split(/\r?\n/u)[0] || '';
  return { ok: true, ref: refLine.split(' ')[0] || 'stash@{0}', message };
}

// ---------------------------------------------------------------------------
// Supervisor discovery (server side). The sidecar re-proves this at cutover;
// the descriptor here is only a hint that narrows the proof.
// ---------------------------------------------------------------------------

async function detectSupervisor(pid, timeoutMs = 20000) {
  const script = [
    '$ErrorActionPreference="SilentlyContinue";',
    `$id=[int]${Number.isSafeInteger(pid) ? pid : 0};`,
    'if($id -le 0){exit 0};',
    '$seen=@{};',
    'for($i=0;$i -lt 8;$i++){',
    '  $p=Get-CimInstance Win32_Process -Filter "ProcessId=$id";',
    '  if(-not $p){break};',
    '  $seen[$id]=$true;',
    '  $name=[string]$p.Name;',
    '  $cmd=[string]$p.CommandLine;',
    '  $match = ($cmd -match "\\.ps1\\b") -or ($name -match "^(nssm|pm2|srvany)\\.exe$") -or ($name -eq "node.exe" -and $cmd -match "ecosystem\\.config");',
    '  if($match){',
    '    ([PSCustomObject]@{pid=[int]$id;name=$name;cmdlinePrefix=$cmd.Substring(0,[Math]::Min(160,$cmd.Length))}) | ConvertTo-Json -Compress;',
    '    exit 0;',
    '  }',
    '  $id=[int]$p.ParentProcessId;',
    '  if($id -eq 0 -or $seen.ContainsKey($id)){break}',
    '}',
  ].join('');
  const result = await runProcessAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeoutMs });
  if (!result.ok) return null;
  const line = String(result.stdout || '').trim().split(/\r?\n/u).pop() || '';
  try {
    const parsed = JSON.parse(line);
    if (parsed && parsed.pid) return parsed;
  } catch { /* not JSON */ }
  return null;
}

export async function tightenStateAcl(paths, deps = {}) {
  // The config.json holds the GitHub PAT. Restrict the instance self-update
  // state to SYSTEM + Administrators + the account the process actually runs
  // as (user account or service principal). Explicit Users/Everyone and
  // Authenticated Users grants are removed from every existing file and
  // directory, and new files only inherit the restricted entries.
  // Every child call is asynchronous with a bounded timeout: a token save can
  // never freeze other API requests, and a timeout or subprocess failure can
  // never be reported as success. The PAT is persisted only after the ACL
  // succeeds (fail closed). deps.runProcessAsync is injectable for tests.
  const runProc = deps.runProcessAsync || runProcessAsync;
  try {
    const grants = ['*S-1-5-18', 'Administrators'];
    const sidProbe = await runProc('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value'], { timeoutMs: 15000 });
    const currentSid = sidProbe.ok ? String(sidProbe.stdout || '').trim() : '';
    // The running account's SID is required to preserve its own access while
    // tightening. If we cannot resolve a SID-shaped identity, abort BEFORE
    // creating anything or touching any ACL: a failed probe must never be
    // treated as success, and guessing a wrong or empty principal could lock
    // the account out of its own state on the very next check.
    if (!sidProbe.ok || !/^S-1-\d[\d-]*$/u.test(currentSid)) {
      return false;
    }
    // Grant the account the process actually runs as for any SID-shaped
    // identity (user accounts AND service principals such as NETWORK
    // SERVICE). Without it, an account outside the always-granted set would
    // lose access to its own state files on the very next check after
    // tightening. Deduplicated against the always-granted entries.
    if (!grants.some((grant) => grant.replace(/^\*/u, '') === currentSid)) {
      grants.push(`*${currentSid}`);
    }
    fs.mkdirSync(paths.dir, { recursive: true });
    // Directories receive inheritance-bearing (OI)(CI) entries so files
    // created later inherit the restricted ACL. Existing files receive plain
    // F entries: passing (OI)(CI) entries to icacls for a file is not
    // portable, and together with `/inheritance:r /T` it can leave files with
    // an empty DACL â€” observed on NPWB2 as an EPERM on the very next update
    // check. Apply the entries per object kind instead of one blanket /T run.
    const directories = [];
    const files = [];
    const walk = (directory) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) { directories.push(absolute); walk(absolute); }
        else if (entry.isFile()) files.push(absolute);
        // Reparse points, symlinks and other special entries are skipped.
      }
    };
    walk(paths.dir);
    const runAcl = (target, kind) => runProc('icacls.exe', [
      target, '/inheritance:r',
      // Explicit Users/Everyone/Authenticated Users grants (not just
      // inherited ones) survive /inheritance:r, so remove them explicitly
      // before granting. Only the always-granted principals and the running
      // account keep access.
      '/remove:g', 'Users', 'Everyone', 'Authenticated Users',
      '/grant:r',
      ...grants.map((grant) => `${grant}:${kind === 'directory' ? '(OI)(CI)F' : 'F'}`),
      '/Q',
    ], { timeoutMs: 30000 });
    const directoryAcl = await runAcl(paths.dir, 'directory');
    if (!directoryAcl.ok) return false;
    for (const directory of directories) {
      const result = await runAcl(directory, 'directory');
      if (!result.ok) return false;
    }
    for (const file of files) {
      const result = await runAcl(file, 'file');
      if (!result.ok) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Gate-file classification shared by /status and /start. Distinguishes:
 * absent (valid for a fresh installation), ready, busy, recovery_required,
 * unreadable (file exists but cannot be parsed), malformed (parses but is not
 * a valid gate record), unsupported_schema. An unreadable or malformed gate
 * is NEVER treated as permission to start a new update.
 */
export function classifyGateFile(repoRoot) {
  const gatePath = path.join(repoRoot, '.wb-update-release', 'gate.json');
  let exists = false;
  try { exists = fs.existsSync(gatePath); } catch { exists = false; }
  if (!exists) return { state: 'absent', detail: '' };
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(gatePath, 'utf8')); } catch { raw = null; }
  if (raw === null) return { state: 'unreadable', detail: 'the gate file exists but cannot be read' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { state: 'malformed', detail: 'the gate file is not a valid gate record' };
  if (raw.schema_version !== 1) return { state: 'unsupported_schema', detail: 'the gate schema is not supported by this Workbench version' };
  if (typeof raw.state !== 'string' || !['busy', 'ready', 'recovery_required'].includes(raw.state)) {
    return { state: 'malformed', detail: 'the gate record has an unknown state' };
  }
  return { state: raw.state, detail: '' };
}

/**
 * The only gate states under which anything may mutate the release assets in
 * the checkout: absent (fresh installation) or ready (the last release is
 * coherent). busy / recovery_required mean an update or its recovery owns the
 * tree; unreadable / malformed / unsupported gates are never permission.
 * Exactly the rule the sidecar applies before starting an update.
 */
export function gatePermitsAssetMutation(state) {
  return state === 'absent' || state === 'ready';
}

async function findOtherRepoInstances(repoRoot, selfPid) {
  // Shared-checkout detection for the request path: enumerates node.exe
  // processes that own a LISTENING socket, then probes each one over HTTP and
  // counts it only when its own /api/self-update/status proves it is a live
  // Workbench on THIS repository root. Nothing is ever killed here; the
  // update is refused with a clear diagnostic instead.
  if (process.platform !== 'win32') return [];
  const script = windowsNodeListenerQuery(selfPid);
  const result = await runProcessAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeoutMs: 30000 });
  const rows = String(result.stdout || '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter((row) => row && row.pid && row.port);
  const others = [];
  const normalizedRoot = path.resolve(repoRoot).replace(/[\\/]/ug, '/').toLowerCase();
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

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export function createSelfUpdateRouter(options = {}) {
  const paths = resolveSelfUpdatePaths(options);
  // Injected only by tests; production uses the real Windows ACL tightening.
  const tightenAcl = options.tightenStateAcl || tightenStateAcl;
  // Default launcher: a detached node process so the update survives the
  // in-place server restart. Production mounts createSelfUpdateRouter({})
  // and inherit this behaviour; tests inject their own recorder.
  const spawnSidecar = options.spawnSidecar || ((payload) => {
    const child = spawn(process.execPath, [payload.script, ...payload.args], {
      cwd: path.dirname(payload.script),
      env: { ...process.env, ...(payload.env || {}) },
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore'],
      windowsHide: true,
    });
    child.unref();
  });
  const gitExec = options.gitExec || gitExecutable();
  let cachedSnapshot = readJson(paths.snapshotPath, null);
  // One-shot identity reconciliation at process start (NOT on every status):
  // when the supervisor's runtime identity proves the persisted snapshot was
  // written for a DIFFERENT checkout (the normal case right after an update
  // cutover + restart, where snapshot.json still describes the pre-update
  // tree), refresh the working-tree truth exactly once so a stale dirty list
  // from the previous release can never survive into this process. If the
  // refresh fails, /status marks the checkout stale instead of presenting a
  // fabricated clean tree or an obsolete dirty list. This is a bounded
  // startup action, never a polling loop: after this single attempt the
  // snapshot only refreshes on explicit /check and /start calls.
  const runtimeCommitAtBoot = String(process.env.HASHI_WORKBENCH_SOURCE_COMMIT || '').toLowerCase();
  let reconcilePromise = null;
  let reconcileFailed = false;
  if (runtimeCommitAtBoot && cachedSnapshot?.commit
    && String(cachedSnapshot.commit).toLowerCase() !== runtimeCommitAtBoot) {
    reconcilePromise = (async () => {
      try {
        const fresh = await computeSnapshot(gitExec, paths.repoRoot, paths, readConfig(paths));
        // P1-01/P1-02: a snapshot whose working-tree state could not be
        // verified is not a successful reconciliation - keep the stale
        // marking so /status reports unknown instead of presenting the
        // persisted (wrong-checkout) values as truth.
        if (fresh.gitStatusOk === false) throw new Error('worktree status unavailable at boot');
        cachedSnapshot = fresh;
        writeJsonAtomic(paths.snapshotPath, cachedSnapshot);
      } catch {
        reconcileFailed = true;
      }
    })();
  }
  // Shared across /status, /check and /start: the boot reconciliation runs at
  // most once, and every entry point awaits the SAME promise so a concurrent
  // /check or /start can never interleave with (and be clobbered by) the
  // startup refresh. No polling loop, no new lock.
  const awaitBootReconcile = async () => {
    const pending = reconcilePromise;
    if (!pending) return;
    try {
      await pending;
    } catch {
      reconcileFailed = true;
    } finally {
      // Retain the shared reference until the promise has fully settled. A
      // concurrent /status, /check or /start that captures `pending` before
      // it settles must await the SAME reconciliation instead of seeing a
      // null reference and bypassing the startup refresh (which could then
      // interleave with and clobber it). Clear it only while it still points
      // at the promise this caller awaited.
      if (reconcilePromise === pending) reconcilePromise = null;
    }
  };
  let supervisorDescriptor = null;
  let supervisorCheckedAt = 0;
  let aclTightened = false;
  const router = express.Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store, private'); next(); });
  const route = (handler) => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);

  const refreshSnapshot = async () => {
    try {
      const fresh = await computeSnapshot(gitExec, paths.repoRoot, paths, readConfig(paths));
      cachedSnapshot = fresh;
      writeJsonAtomic(paths.snapshotPath, cachedSnapshot);
      // P1-02: one genuinely successful refresh clears the stale marking left
      // by a failed boot reconciliation. A checkout/runtime version difference
      // alone never re-triggers it - both identities are simply shown.
      if (fresh.gitStatusOk !== false) reconcileFailed = false;
    } catch {
      // Keep the last verified snapshot if one exists, but never invent a
      // clean tree: an unverifiable snapshot is marked unknown, not clean.
      cachedSnapshot = cachedSnapshot || { commit: '', commitShort: '', commitDate: '', branch: 'unknown', dirty: null, gitStatusOk: false, trackedChanges: [], untracked: [], behind: null, ahead: null, upToDate: null, computedAt: null };
    }
    return cachedSnapshot;
  };

  const recordActivity = (kind, outcome, message, secret = '') => (
    appendActivityEntry(paths.activityLogPath, { kind, outcome, message }, { secret })
  );

  const currentSupervisor = async () => {
    const now = Date.now();
    if (supervisorDescriptor && now - supervisorCheckedAt < SUPERVISOR_CACHE_MS) return supervisorDescriptor;
    supervisorDescriptor = await detectSupervisor(process.pid);
    supervisorCheckedAt = now;
    return supervisorDescriptor;
  };

  // The panel lists failed installs, like the startup sweep. Cache and refresh
  // the scan in the background so status polls avoid full dependency walks.
  const LEFTOVERS_TTL_MS = 60_000;
  let leftoversCache = null;
  let leftoversScan = null;
  const scanLeftovers = () => {
    if (!leftoversScan) {
      leftoversScan = scanStaleBackups({ repoRoot: paths.repoRoot })
        .then((value) => { leftoversCache = { at: Date.now(), value }; return value; })
        .catch(() => leftoversCache?.value || null)
        .finally(() => { leftoversScan = null; });
    }
    return leftoversScan;
  };
  const readLeftovers = async () => {
    if (leftoversCache && Date.now() - leftoversCache.at < LEFTOVERS_TTL_MS) return leftoversCache.value;
    if (!leftoversCache) return scanLeftovers();
    void scanLeftovers();
    return leftoversCache.value;
  };

  // Lightweight: file reads only, zero child processes. Safe to poll.
  router.get('/status', route(async (_req, res) => {
    const config = readConfig(paths);
    const progress = readJson(paths.progressPath, null);
    const check = readJson(paths.checkPath, null);
    const deployed = readJson(paths.deployedPath, null);
    const rollback = readJson(paths.rollbackPath, null);
    const running = updateIsRunning(paths, progress) ? progress : null;
    const lastRun = !running && progress && TERMINAL_PHASES.has(progress.phase) ? progress : null;
    // The startup reconciliation is shared across requests: each /status
    // awaits the SAME single attempt (no new child processes per poll).
    await awaitBootReconcile();
    let snapshot = cachedSnapshot;
    if (!snapshot) snapshot = await refreshSnapshot();
    const runtimeCommit = runtimeCommitAtBoot;
    // P1-01: two independent identities. The checkout identity (top-level
    // commit/commitShort/branch plus the working-tree fields) is the git
    // truth of the checked-out tree. It is NEVER overwritten by the runtime
    // identity or by a deployment record, so the panel can always detect a
    // checkout that differs from the running build. The runtime identity is
    // reported separately via runtimeSourceCommit/runtimeSourceBranch.
    // P1-02: if the boot reconciliation could not refresh a snapshot that
    // the runtime identity proves was written for a DIFFERENT checkout, the
    // cached dirty/behind/ahead values are not evidence about the current
    // tree. Mark them unknown instead of presenting stale dirty lists or a
    // fabricated clean state; explicit /check and /start refresh them.
    // P1-02: stale means "the boot reconciliation could not verify this
    // snapshot" - a legitimate checkout/runtime version difference alone is
    // never stale (both identities are reported separately and both stay
    // visible). A successful explicit refresh (/check or /start) clears it.
    const checkoutStale = reconcileFailed && Boolean(runtimeCommit);
    if (checkoutStale) {
      snapshot = {
        ...snapshot,
        dirty: null,
        gitStatusOk: false,
        trackedChanges: [],
        untracked: [],
        behind: null,
        ahead: null,
        upToDate: null,
      };
    }
    // A2 (checkout-scoped counters): the behind/ahead/upToDate values from
    // the last /check describe a SPECIFIC checkout at a SPECIFIC remote and
    // branch. They are evidence about the current tree only while the current
    // checkout still matches that record. Otherwise they are unknown (null):
    // never a stale "behind=N" after a successful update / rollback / branch
    // switch / remote switch, and never a fabricated upToDate=true.
    const checkCurrent = Boolean(
      !checkoutStale
      && check?.checkoutCommit
      && snapshot.commit
      && String(check.checkoutCommit).toLowerCase() === String(snapshot.commit).toLowerCase()
      && check.remote === String(config.remote || 'origin')
      && check.branch === String(config.branch || 'main')
    );
    res.json({
      ok: true,
      configured: Boolean(config.token),
      masked: config.token ? maskSelfUpdateToken(config.token) : '',
      running,
      lastRun,
      deployed: deployed && deployed.commit ? deployed : null,
      rollback: rollback || null,
      // Runtime identity of the ACTUAL server process (set by the supervisor
      // at every start). Used by the sidecar to correlate the respawned
      // process with the requested release.
      runtimeSourceCommit: process.env.HASHI_WORKBENCH_SOURCE_COMMIT || '',
      runtimeSourceBranch: process.env.HASHI_WORKBENCH_SOURCE_BRANCH || '',
      // True when the checkout snapshot predates this process and could not
      // be reconciled (see P1-02): working-tree fields are reported as
      // unknown, never as stale-fake data. Explicit /check refreshes.
      checkoutStale,
      // Supervisor release-gate capability (file read only, no subprocess).
      supervisor: readSupervisorCapability({ repoRoot: paths.repoRoot }),
      // Classified release-gate state (file read only, no subprocess).
      gate: classifyGateFile(paths.repoRoot),
      // Instance identity for shared-checkout diagnostics.
      repoRoot: paths.repoRoot,
      ...snapshot,
      // A2: the update-available signal reflects the last VERIFIED /check
      // target (this-fetch FETCH_HEAD), never the remote-tracking-ref
      // snapshot, which can be stale (or absent on a fresh clone) and would
      // otherwise let the panel report upToDate=true while a newer commit
      // exists upstream.
      behind: checkCurrent ? check.behind : null,
      ahead: checkCurrent ? check.ahead : null,
      upToDate: checkCurrent ? (check.behind === 0 && check.ahead === 0) : null,
      checkedAt: checkCurrent ? check.checkedAt : null,
      targetCommit: checkCurrent ? (check.target || null) : null,
      targetCommitShort: checkCurrent && check.target ? String(check.target).slice(0, 7) : null,
      targetCommitDate: checkCurrent ? (check.targetDate || null) : null,
      // Latest local-change classification from the most recent /check
      // (target-aware conflict analysis), for the panel's choice dialog. Also
      // checkout-scoped: stale after update/rollback/remote/branch switch.
      localChangesCheck: checkCurrent ? check.localChanges : null,
      // Leftover backup directories this checkout is still carrying. Read
      // only; the panel offers the explicit cleanup below.
      leftovers: await readLeftovers(),
      pid: process.pid,
    });
  }));

  // C: explicit one-click cleanup of the leftovers /status reports. It applies
  // exactly the updater's own policy (same module) and never touches the
  // verified rollback copies. Deletion is coordinated with updates by reusing
  // their existing mechanisms, not by adding new ones:
  //   * a running update, or a release gate that is not absent/ready, refuses
  //     outright (busy / recovery_required mean the tree may be half-swapped;
  //     an unreadable or malformed gate is never permission to touch assets);
  //   * the same repository-level lock the sidecar holds for a whole update is
  //     held here for the WHOLE deletion, so an update can neither be running
  //     underneath it nor start halfway through it;
  //   * both conditions are re-read after the lock is held, because a crashed
  //     run can leave a blocking gate behind with no live lock holder.
  const cleanupBlockReason = () => {
    if (updateIsRunning(paths, readJson(paths.progressPath, null))) {
      return { error_code: 'update_in_progress', reason: 'an update is already running' };
    }
    const gateStatus = classifyGateFile(paths.repoRoot);
    if (!gatePermitsAssetMutation(gateStatus.state)) {
      return {
        error_code: 'update_in_progress',
        reason: `the release gate is '${gateStatus.state}' (an update or its recovery owns this checkout)`,
        gate_state: gateStatus.state,
        detail: gateStatus.detail || '',
      };
    }
    return null;
  };
  router.post('/leftovers/cleanup', route(async (_req, res) => {
    const blocked = cleanupBlockReason();
    if (blocked) {
      recordActivity('cleanup', 'warning', `Leftover cleanup skipped: ${blocked.reason}.`);
      return res.status(409).json({ ok: false, ...blocked });
    }
    const lock = acquireRepoLock({ repoRoot: paths.repoRoot, instance: `workbench-server:${process.pid}` });
    if (!lock.ok) {
      recordActivity('cleanup', 'warning', lock.holder?.pid
        ? `Leftover cleanup skipped: the repository update lock is held by live pid ${lock.holder.pid}.`
        : 'Leftover cleanup skipped: the repository update lock could not be taken.');
      return res.status(409).json({
        ok: false,
        error_code: 'update_in_progress',
        reason: 'the repository update lock is held by another operation',
        lock_holder_pid: lock.holder?.pid ?? null,
      });
    }
    try {
      const blockedUnderLock = cleanupBlockReason();
      if (blockedUnderLock) {
        recordActivity('cleanup', 'warning', `Leftover cleanup skipped: ${blockedUnderLock.reason}.`);
        return res.status(409).json({ ok: false, ...blockedUnderLock });
      }
      const scan = await scanStaleBackups({ repoRoot: paths.repoRoot });
      const result = await removeStaleBackups({ repoRoot: paths.repoRoot, items: scan.items });
      leftoversCache = null;
      let after = null;
      try { after = await scanLeftovers(); } catch { after = null; }
      if (result.removed.length > 0) {
        recordActivity(
          'cleanup',
          'success',
          `Cleared ${result.removed.length} leftover backup dir(s), freed ${formatLeftoverBytes(result.freedBytes)}: `
            + result.removed.map((row) => row.name).join(', '),
        );
      } else if (result.failed.length > 0) {
        recordActivity(
          'cleanup',
          'warning',
          `Leftover cleanup removed nothing: ${result.failed.map((row) => `${row.name} (${row.reason})`).join(', ')}`,
        );
      }
      return res.json({
        ok: true,
        removed: result.removed,
        failed: result.failed,
        freedBytes: result.freedBytes,
        freedHuman: formatLeftoverBytes(result.freedBytes),
        leftovers: after,
      });
    } finally {
      // Always release: a failed deletion must not strand the checkout's lock.
      releaseRepoLock({ repoRoot: paths.repoRoot });
    }
  }));

  router.post('/check', route(async (_req, res) => {
    // A4: settle the one-shot boot reconciliation BEFORE this explicit
    // refresh, so /check can never interleave with (and be overwritten by)
    // the startup snapshot reconciliation.
    await awaitBootReconcile();
    const config = readConfig(paths);
    if (updateIsRunning(paths, readJson(paths.progressPath, null))) {
      recordActivity('check', 'warning', 'Update check skipped: another update is already running.', config.token);
      return res.status(409).json({ ok: false, error_code: 'update_in_progress' });
    }
    const fetched = await fetchRemote(gitExec, paths.repoRoot, paths, config);
    if (!fetched.ok) {
      const detail = redactSecret(fetched.detail || '', config.token);
      const reason = describeErrorCode(fetched.code);
      recordActivity(
        'check',
        'error',
        detail ? `Update check failed (${reason}): ${detail}` : `Update check failed: ${reason}.`,
        config.token,
      );
      return res.status(502).json({ ok: false, error_code: fetched.code, detail });
    }
    await refreshSnapshot();
    // P1-03: count against the verified target commit from THIS fetch, not
    // against a remote-tracking ref that may not exist yet (fresh checkout /
    // URL-only remote). The target is already proven to be a real commit.
    const counts = await gitResult(gitExec, paths.repoRoot, ['rev-list', '--left-right', '--count', `HEAD...${fetched.target}`]);
    let behind = null;
    let ahead = null;
    if (counts.ok && /^\d+\t\d+$/u.test(counts.stdout)) {
      const [left, right] = counts.stdout.split('\t').map(Number);
      ahead = left;
      behind = right;
    }
    // Local-change classification for the panel: tracked changes and
    // target-conflicting untracked files require an explicit stash choice;
    // non-conflicting untracked files do not block an automatic update
    // (they stay in place untouched).
    const snapshotForCheck = cachedSnapshot ?? await computeSnapshot(gitExec, paths.repoRoot, paths, readConfig(paths));
    const fromForCheck = (await gitResult(gitExec, paths.repoRoot, ['rev-parse', 'HEAD'])).stdout || '';
    const targetDate = await readCommitDate(gitExec, paths.repoRoot, fetched.target);
    const changedForCheck = await pathsChangedBetween(gitExec, paths.repoRoot, fromForCheck, fetched.target);
    // P1-01: when the working tree could not be verified, the local-change
    // lists are unknown - never fabricate an empty (clean) classification.
    const worktreeStatusUnknown = snapshotForCheck.gitStatusOk === false;
    const conflictingForCheck = worktreeStatusUnknown ? [] : untrackedConflicts(snapshotForCheck.untracked, changedForCheck);
    const requiresChoiceForCheck = worktreeStatusUnknown ? false : (snapshotForCheck.trackedChanges.length > 0 || conflictingForCheck.length > 0);
    const checkedAt = new Date().toISOString();
    const checkoutCommit = fromForCheck || snapshotForCheck.commit || '';
    writeJsonAtomic(paths.checkPath, {
      checkedAt,
      behind, ahead, target: fetched.target, targetDate,
      // Checkout/remote/branch at check time. /status only trusts these
      // counters while the CURRENT checkout still matches this record, so a
      // successful update, rollback, branch switch or remote switch can never
      // keep presenting a stale "behind=N" (or a fabricated upToDate=true).
      checkoutCommit,
      remote: fetched.remote,
      branch: fetched.branch,
      localChanges: {
        tracked: worktreeStatusUnknown ? [] : snapshotForCheck.trackedChanges,
        untracked: worktreeStatusUnknown ? [] : snapshotForCheck.untracked,
        conflicting: conflictingForCheck,
        requiresChoice: requiresChoiceForCheck,
        statusUnknown: worktreeStatusUnknown,
      },
    });
    const branchRef = `${fetched.remote}/${fetched.branch}`;
    const currentRef = formatCommitRef(checkoutCommit, snapshotForCheck.commitDate);
    const latestRef = formatCommitRef(fetched.target, targetDate);
    if (behind === 0 && ahead === 0) {
      recordActivity('check', 'success', `Checked for updates (${branchRef}): already up to date at ${currentRef}.`, config.token);
    } else if (typeof behind === 'number' && behind > 0 && (!ahead || ahead === 0)) {
      recordActivity('check', 'warning', `Checked for updates (${branchRef}): ${behind} commit(s) behind. Current: ${currentRef} -> Latest: ${latestRef}.`, config.token);
    } else if (typeof ahead === 'number' && ahead > 0 && (!behind || behind === 0)) {
      recordActivity('check', 'warning', `Checked for updates (${branchRef}): local checkout is ${ahead} commit(s) ahead of ${branchRef} (current: ${currentRef}, remote: ${latestRef}).`, config.token);
    } else if (typeof behind === 'number' && typeof ahead === 'number') {
      recordActivity('check', 'warning', `Checked for updates (${branchRef}): diverged (${ahead} ahead, ${behind} behind; current: ${currentRef}, latest: ${latestRef}).`, config.token);
    } else {
      recordActivity('check', 'warning', `Checked for updates (${branchRef}): reached remote (${latestRef}), but commit difference could not be determined.`, config.token);
    }
    res.json({
      ok: true,
      behind,
      ahead,
      upToDate: behind === 0 && ahead === 0,
      target: fetched.target,
      targetShort: String(fetched.target || '').slice(0, 7),
      targetDate,
      checkedAt,
      commitDate: snapshotForCheck.commitDate || '',
      localChanges: {
        tracked: worktreeStatusUnknown ? [] : snapshotForCheck.trackedChanges,
        untracked: worktreeStatusUnknown ? [] : snapshotForCheck.untracked,
        conflicting: conflictingForCheck,
        requiresChoice: requiresChoiceForCheck,
        statusUnknown: worktreeStatusUnknown,
      },
    });
  }));

  router.post('/token', route(async (req, res) => {
    const token = req.body?.token;
    if (!isValidSelfUpdateToken(token)) {
      return res.status(400).json({ ok: false, error_code: 'token_invalid' });
    }
    if (!aclTightened) {
      const tightened = await tightenAcl(paths);
      if (!tightened) {
        // Fail closed: the PAT must never persist without the intended
        // private-state ACL, and this must never be reported as success.
        writeConfig(paths, { token: '' });
        return res.status(500).json({ ok: false, error_code: 'acl_setup_failed' });
      }
      aclTightened = true;
    }
    writeConfig(paths, { token });
    recordActivity('token', 'info', 'GitHub access token saved.', token);
    res.json({ ok: true, masked: maskSelfUpdateToken(token) });
  }));

  router.delete('/token', route(async (_req, res) => {
    const config = readConfig(paths);
    if (config.token) writeConfig(paths, { token: '' });
    if (updateIsRunning(paths, readJson(paths.progressPath, null))) {
      fs.mkdirSync(paths.dir, { recursive: true });
      fs.writeFileSync(paths.cancelPath, new Date().toISOString(), 'utf8');
    }
    recordActivity('token', 'info', 'GitHub access token removed.');
    res.json({ ok: true });
  }));

  // The branch the automatic window always follows. The manual button keeps
  // honouring the configured branch; the automatic path never does, so a
  // settings page pointed at a feature branch can never turn tonight's
  // unattended upgrade into a restart onto that branch.
  const AUTO_BRANCH = 'main';

  const autoNowMs = () => {
    const value = options.now ? Number(options.now()) : Date.now();
    return Number.isFinite(value) ? value : Date.now();
  };

  // Eligibility exactly as the scheduler decided it. Re-asked at the commit
  // point below, because the window can close, be switched off or lose its
  // token while the network work inside the handler runs.
  const autoStartStillEligible = (windowKey) => {
    const live = readConfig(paths);
    const window = readAutoWindow(live);
    if (!window.enabled) return { ok: false, reason: 'disabled' };
    if (!window.usable) return { ok: false, reason: window.unusableReason || 'invalid_window' };
    const occurrence = autoWindowOccurrence(window, autoNowMs());
    if (occurrence !== windowKey) {
      return { ok: false, reason: occurrence ? 'window_changed' : 'window_closed' };
    }
    return { ok: true };
  };

  // The one and only update entry point. The route below and the daily
  // auto-update window both call THIS handler, so the automatic path inherits
  // every check, refusal and side effect of the manual button instead of
  // growing a second update channel beside it.
  const handleStart = async (req, res) => {
    // A4: settle the one-shot boot reconciliation BEFORE this explicit
    // refresh, so /start can never interleave with (and be overwritten by)
    // the startup snapshot reconciliation.
    await awaitBootReconcile();
    const config = readConfig(paths);
    const refuseStart = (statusCode, body, outcome = 'error') => {
      const reason = describeErrorCode(body?.error_code);
      const detail = redactSecret(body?.detail || '', config.token);
      recordActivity(
        'update',
        outcome,
        detail ? `Update blocked (${reason}): ${detail}` : `Update blocked: ${reason}.`,
        config.token,
      );
      return res.status(statusCode).json(body);
    };
    if (updateIsRunning(paths, readJson(paths.progressPath, null))) {
      return refuseStart(409, { ok: false, error_code: 'update_in_progress' }, 'warning');
    }
    // The repository-level lock is the mutual-exclusion point this route shares
    // with the manual leftover cleanup: while it is held by a live process that
    // deletion is still in flight, and the sidecar could not take the lock
    // anyway. Refusing here (instead of letting the sidecar exit with code 2)
    // reports a real reason before any network work happens.
    const repoLock = readRepoLock(paths.repoRoot);
    if (repoLock.live) {
      return refuseStart(409, {
        ok: false,
        error_code: 'update_in_progress',
        detail: `another operation holds the repository update lock (pid ${repoLock.record.pid})`,
      }, 'warning');
    }
    // Only an absent or ready gate permits a new update. busy /
    // recovery_required mean the tree may be half-swapped; unreadable /
    // malformed / unsupported gates can never be treated as permission to
    // start either (file read only, no subprocess).
    const gateState = classifyGateFile(paths.repoRoot);
    if (!gatePermitsAssetMutation(gateState.state)) {
      return refuseStart(409, {
        ok: false, error_code: 'gate_blocks_update',
        gate_state: gateState.state, detail: gateState.detail || '',
      });
    }
    // P1 (round 2 review): the automatic caller already spent one fetch on its
    // "is there anything new" check. Re-prove the window HERE, before this
    // handler performs its own fetch: a window that closed while the check was
    // in flight must not buy a second network round trip, and must not reach
    // the commit point below either. A manual click carries no window key and
    // is never gated by this.
    if (req?.autoWindowKey) {
      const still = autoStartStillEligible(String(req.autoWindowKey));
      if (!still.ok) {
        return refuseStart(409, {
          ok: false,
          error_code: 'auto_window_closed',
          reason: still.reason,
          detail: `the automatic upgrade window is no longer eligible (${still.reason})`,
        }, 'warning');
      }
    }
    const remote = await remoteFor(gitExec, paths.repoRoot, config);
    if (!remote) {
      return refuseStart(409, { ok: false, error_code: 'remote_not_found' });
    }
    const fetched = await fetchRemote(gitExec, paths.repoRoot, paths, config, {
      ...(req?.autoBranch ? { branch: String(req.autoBranch) } : {}),
      // The automatic caller also re-proves the window inside the fetch itself,
      // after the remote and the credentials are prepared and immediately
      // before `git fetch`. A manual click passes no window key.
      ...(req?.autoWindowKey
        ? { autoWindowKey: String(req.autoWindowKey), autoGuard: autoStartStillEligible }
        : {}),
    });
    if (!fetched.ok) {
      // A window that closed during the preparation above is "not run", not a
      // failed upgrade: nothing was fetched, nothing will be queued.
      if (fetched.code === 'auto_window_closed') {
        return refuseStart(409, {
          ok: false,
          error_code: 'auto_window_closed',
          reason: fetched.reason || 'window_closed',
          detail: fetched.detail || '',
        }, 'warning');
      }
      return refuseStart(502, { ok: false, error_code: fetched.code, detail: fetched.detail || '' });
    }
    const branch = fetched.branch;
    const snapshot = await computeSnapshot(gitExec, paths.repoRoot, paths, config);
    // P1-01: an unverifiable working tree must never be treated as clean and
    // directly auto-updatable - the cutover checkout could silently replace
    // local files the failed `git status` could not see. Refuse honestly.
    if (snapshot.gitStatusOk === false) {
      return refuseStart(409, {
        ok: false, error_code: 'worktree_status_unknown',
        detail: 'git status could not be read; refusing to start an update that might silently overwrite local files',
      });
    }
    const mode = ['auto', 'stash'].includes(req.body?.mode) ? req.body.mode : 'auto';
    // Eligibility is decided against the ACTUAL running HEAD, not merely the
    // configured branch tip: a detached HEAD with unpublished commits (or a
    // branch/HEAD mismatch, or any unexpected divergence) refuses the update
    // instead of silently abandoning work.
    const from = (await gitResult(gitExec, paths.repoRoot, ['rev-parse', 'HEAD'])).stdout || '';
    const attachedRef = (await gitResult(gitExec, paths.repoRoot, ['symbolic-ref', '-q', 'HEAD'])).stdout || '';
    const attachedBranch = attachedRef.startsWith('refs/heads/') ? attachedRef.slice('refs/heads/'.length) : '';
    const branchTip = attachedBranch
      ? (await gitResult(gitExec, paths.repoRoot, ['rev-parse', '--verify', attachedBranch])).stdout || ''
      : '';
    if (attachedBranch && branchTip && branchTip !== from) {
      return refuseStart(409, { ok: false, error_code: 'head_branch_mismatch', detail: 'HEAD does not match the configured branch tip' });
    }
    if (from && from !== fetched.target) {
      const ancestry = await isAncestorOf(gitExec, paths.repoRoot, from, fetched.target);
      if (ancestry === false) {
        const reverse = await isAncestorOf(gitExec, paths.repoRoot, fetched.target, from);
        if (reverse === true) {
          const commits = await gitResult(gitExec, paths.repoRoot,
            ['log', '--format=%h', `${fetched.target}..${from}`]);
          return refuseStart(409, {
            ok: false, error_code: 'local_ahead',
            current_branch: attachedBranch || null,
            target_branch: branch,
            local_commits: commits.ok ? commits.stdout.split(/\s+/u).filter(id => /^[a-f0-9]{7,64}$/u.test(id)) : [],
          });
        }
        return refuseStart(409, { ok: false, error_code: 'divergent_history', detail: 'local and remote histories have diverged' });
      }
      if (ancestry === null) {
        return refuseStart(409, { ok: false, error_code: 'ancestry_unknown' });
      }
    }
    // Local-change classification. Untracked files that the target commit
    // never touches stay in place (the cutover checkout neither overwrites
    // nor deletes them); tracked changes or target-conflicting untracked
    // files require an explicit user choice: stash (recoverable). An
    // automatic update never discards or silently replaces local work. The
    // stash side effect runs only after every other refusal, so a refused
    // update can never leave the worktree moved aside.
    const changedPaths = await pathsChangedBetween(gitExec, paths.repoRoot, from, fetched.target);
    const conflicting = untrackedConflicts(snapshot.untracked, changedPaths);
    const changesRequireChoice = snapshot.trackedChanges.length > 0 || conflicting.length > 0;
    let localChanges = null;
    if (snapshot.dirty) {
      if (mode === 'auto' && !changesRequireChoice) {
        localChanges = { kind: 'untracked_kept_in_place', untracked: snapshot.untracked, conflicting: [] };
      } else if (mode === 'auto') {
        return refuseStart(409, {
          ok: false, error_code: 'local_changes_require_mode',
          tracked: snapshot.trackedChanges,
          untracked: snapshot.untracked,
          conflicting,
          detail: 'tracked changes or target-conflicting untracked files require an explicit stash choice',
        }, 'warning');
      }
    }
    // Refuse early when the RUNNING supervisor cannot prove release-gate
    // capability: the sidecar would refuse at cutover anyway, but the user
    // deserves the one-time migration instruction before any work starts.
    const capability = readSupervisorCapability({ repoRoot: paths.repoRoot });
    if (!capability.gateCapable) {
      return refuseStart(409, { ok: false, error_code: 'supervisor_legacy', detail: capability.reason || '' });
    }
    // Refuse the in-place update when ANOTHER live Workbench instance uses
    // the same checkout. Shared trees are never coordinated in place and
    // unrelated instances are never killed: a clear diagnostic beats a
    // cross-kill. The sidecar re-proves this immediately before cutover.
    const findOtherInstances = options.findOtherInstances || findOtherRepoInstances;
    const otherInstances = await findOtherInstances(paths.repoRoot, process.pid);
    if (otherInstances.length > 0) {
      return refuseStart(409, {
        ok: false, error_code: 'shared_checkout_instances',
        detail: `pid ${otherInstances.map((row) => row.pid).join(', ')}`,
      });
    }
    // The ACTUAL listening port of this server (default is 3001, not 0).
    const port = Number(req.socket?.localPort) || Number(process.env.PORT || 3001);
    const supervisor = await currentSupervisor();
    await refreshSnapshot();
    const now = new Date().toISOString();

    // Execute the chosen local-change handling only now: every refusal above
    // has already run, so the stash side effect cannot be stranded by a
    // later refusal.
    if (snapshot.dirty && changesRequireChoice) {
      const stashed = await stashLocalChanges(gitExec, paths.repoRoot);
      if (!stashed.ok) {
        return refuseStart(500, { ok: false, error_code: 'stash_failed', detail: stashed.detail });
      }
      localChanges = {
        kind: 'stash', stashRef: stashed.ref, message: stashed.message,
        stashedAt: new Date().toISOString(),
        tracked: snapshot.trackedChanges, untracked: snapshot.untracked,
        restoreHint: 'git stash pop',
      };
    }

    const targetDate = await readCommitDate(gitExec, paths.repoRoot, fetched.target);
    // P1: the automatic caller re-proves eligibility HERE, immediately before
    // the queued record and the sidecar exist. Everything above may have
    // waited on the network; a window that closed or was switched off
    // in the meantime must not start an update. A manual click
    // carries no window key and is never gated by this.
    let autoWindowKey = '';
    if (req?.autoWindowKey) {
      autoWindowKey = String(req.autoWindowKey);
      const still = autoStartStillEligible(autoWindowKey);
      if (!still.ok) {
        return refuseStart(409, {
          ok: false,
          error_code: 'auto_window_closed',
          reason: still.reason,
          detail: `the automatic upgrade window is no longer eligible (${still.reason})`,
        }, 'warning');
      }
    }
    // P1 (round 2 review): progress.json is shared with the manual button. A
    // manual click that lands BEFORE anything read the panel would otherwise
    // erase the terminal state of the last automatic attempt and leave the
    // recorded result stuck on "started" forever, with its real reason lost.
    // Adopt the matching automatic terminal state before this record replaces
    // it. For the automatic call itself the recorded result is still
    // "running", so this is a no-op there.
    reconcileAutoResult();
    // Clear any stale cancellation flag BEFORE publishing queued state so a
    // subsequent POST /cancel after queued is published is preserved for the
    // sidecar to honour.
    try { fs.unlinkSync(paths.cancelPath); } catch { /* absent */ }
    writeJsonAtomic(paths.progressPath, {
      phase: 'queued', startedAt: now, updatedAt: now,
      from, to: fetched.target, port, remote: remote.name, branch,
      localChanges,
      // Stamped only for automatic runs, so the terminal state of THIS run can
      // be told apart from a later manual one (progress.json is shared).
      ...(autoWindowKey ? { autoWindowKey } : {}),
    });
    recordActivity(
      'update',
      'info',
      `Update started (${remote.name}/${branch}, mode: ${mode}): ${formatCommitRef(from, snapshot.commitDate)} -> ${formatCommitRef(fetched.target, targetDate)}.`,
      config.token,
    );
    const sidecarArgs = ['--repo-root', paths.repoRoot, '--state-dir', paths.stateDir,
      '--server-pid', String(process.pid), '--port', String(port),
      '--remote', remote.name, '--branch', branch,
      '--target', fetched.target, '--from', from];
    sidecarArgs.push('--supervisor-descriptor', supervisor ? JSON.stringify(supervisor) : '');
    spawnSidecar({
      script: path.join(paths.repoRoot, 'scripts', 'self_update.mjs'),
      args: sidecarArgs,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    res.status(202).json({ ok: true, startedAt: now, from, to: fetched.target, port, supervisor: supervisor ? 'established' : 'undetermined' });
  };

  router.post('/start', route((req, res) => handleStart(req, res)));

  // ---- daily auto-update window -------------------------------------------
  // The settings live in the same private config as the token and the branch.
  // The scheduler never performs an update by itself: it calls `handleStart`
  // with a synthetic request/response pair and reports whatever that handler
  // decided, which is why a refused automatic update carries the same
  // error_code a manual click would have produced.
  const listeningPort = () => Number(options.getListeningPort?.())
    || Number(process.env.PORT || 3001);

  const checkForAutoUpdate = async (context = {}) => {
    const config = readConfig(paths);
    const remote = await remoteFor(gitExec, paths.repoRoot, config);
    if (!remote) return { ok: false, code: 'remote_not_found' };
    // Always main: the automatic window never follows the configured branch.
    // The window occurrence travels with the check so the fetch itself can
    // refuse once the window is gone (the remote lookup above may have waited).
    const autoWindowKey = String(context?.windowKey || '');
    const fetched = await fetchRemote(gitExec, paths.repoRoot, paths, config, {
      branch: AUTO_BRANCH,
      ...(autoWindowKey ? { autoWindowKey, autoGuard: autoStartStillEligible } : {}),
    });
    if (!fetched.ok) {
      return {
        ok: false,
        code: fetched.code,
        detail: fetched.detail || '',
        ...(fetched.reason ? { reason: fetched.reason } : {}),
      };
    }
    const counts = await gitResult(gitExec, paths.repoRoot,
      ['rev-list', '--left-right', '--count', `HEAD...${fetched.target}`]);
    if (!counts.ok || !/^\d+\t\d+$/u.test(counts.stdout)) {
      return { ok: false, code: 'ancestry_unknown', detail: counts.stderr || '' };
    }
    const [ahead, behind] = counts.stdout.split('\t').map(Number);
    return { ok: true, behind, ahead, target: fetched.target };
  };

  const startUpdateFromWindow = async (context = {}) => {
    let captured = { status: 0, body: null };
    const syntheticRes = {
      status(code) { captured = { ...captured, status: Number(code) }; return syntheticRes; },
      json(value) { captured = { ...captured, body: value }; return syntheticRes; },
    };
    await handleStart({
      body: { mode: 'auto' },
      socket: { localPort: listeningPort() },
      // The window occurrence this attempt belongs to (re-checked by the
      // handler) and the branch the automatic path is pinned to.
      autoWindowKey: String(context?.windowKey || ''),
      autoBranch: AUTO_BRANCH,
    }, syntheticRes);
    return captured;
  };

  const autoController = createAutoUpdateController({
    readConfig: () => readConfig(paths),
    writeConfig: (patch) => writeConfig(paths, patch),
    checkForUpdate: checkForAutoUpdate,
    startUpdate: startUpdateFromWindow,
    // The scheduler re-asks the same eligibility the commit point uses, so a
    // window that closed while this attempt waited starts no fetch at all.
    stillEligible: (windowKey) => autoStartStillEligible(windowKey),
    isUpdateRunning: () => updateIsRunning(paths, readJson(paths.progressPath, null)),
    now: options.now || (() => Date.now()),
  });

  // The controller is reachable from the router for the automatic-window
  // tests and for a deliberate one-off tick; it is not an HTTP route, so it
  // cannot be triggered from a browser.
  // P1: the automatic result must belong to THAT attempt. progress.json is
  // shared with the manual button, so a later manual update (or a restart)
  // would otherwise decide what the panel says about the automatic run. The
  // queued record carries the window occurrence it was started for, so the
  // terminal state is only adopted when it belongs to the recorded attempt.
  const AUTO_PHASE_RESULTS = {
    done: 'succeeded',
    failed: 'failed',
    cancelled: 'cancelled',
    rolled_back: 'rolled_back',
    recovery_required: 'recovery_required',
  };

  const reconcileAutoResult = () => {
    const config = readConfig(paths);
    const last = config.autoLast;
    if (!last || typeof last !== 'object' || Array.isArray(last)) return null;
    if (String(last.result || '') !== 'started') return last;
    const progress = readJson(paths.progressPath, null);
    if (!progress || String(progress.autoWindowKey || '') !== String(last.windowKey || '')) return last;
    const phase = String(progress.phase || '');
    if (!TERMINAL_PHASES.has(phase)) return last;
    let result = AUTO_PHASE_RESULTS[phase] || 'failed';
    let detail = String(progress.error || progress.step || '').slice(0, 400);
    // `done` without the verifier's confirmation is never a success.
    if (phase === 'done' && progress.verified !== true) {
      result = 'failed';
      detail = detail || 'finished_unverified';
    }
    const next = {
      ...last,
      result,
      detail,
      phase,
      finishedAt: String(progress.completedAt || progress.failedAt || progress.cancelledAt
        || progress.rolledBackAt || progress.updatedAt || new Date(autoNowMs()).toISOString()),
    };
    writeConfig(paths, { autoLast: next });
    return next;
  };

  // Reconcile first, so one tick both records the outcome of the previous
  // automatic attempt and then decides whether a new one may start.
  router.autoUpdate = {
    controller: autoController,
    tick: () => { reconcileAutoResult(); return autoController.tick(); },
    reconcile: () => reconcileAutoResult(),
  };

  // One tick per minute. unref() so a short-lived CLI or a test run is never
  // kept alive by the scheduler.
  if (options.autoUpdate !== false) {
    const timer = setInterval(() => {
      reconcileAutoResult();
      void autoController.tick().catch(() => {});
    }, 60_000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  const autoPayload = () => {
    // Reading the panel is also what turns a finished sidecar run into the
    // recorded outcome of the automatic attempt (and only that attempt).
    reconcileAutoResult();
    const config = readConfig(paths);
    const window = readAutoWindow(config);
    const at = autoNowMs();
    const occurrence = autoWindowOccurrence(window, at);
    const progress = readJson(paths.progressPath, null);
    const running = updateIsRunning(paths, progress);
    const last = config.autoLast && typeof config.autoLast === 'object' && !Array.isArray(config.autoLast)
      ? config.autoLast
      : null;
    // Only a record stamped with this attempt's window occurrence belongs to
    // the automatic run; anything else (a manual click, an older attempt) is
    // deliberately not offered to the panel as the automatic outcome.
    const autoRun = last && progress
      && String(progress.autoWindowKey || '') !== ''
      && String(progress.autoWindowKey || '') === String(last.windowKey || '')
      && (running || TERMINAL_PHASES.has(String(progress.phase || '')))
      ? progress
      : null;
    return {
      ok: true,
      enabled: window.enabled,
      start: window.start,
      end: window.end,
      invalid: window.invalid,
      unusable_reason: window.unusableReason,
      // Only a usable window can be "in window": a switched-off setting keeps
      // its stored times but never runs, so the panel must not report the
      // automatic path as active (the automatic path itself refuses earlier).
      in_window: window.usable && occurrence !== null,
      // Requirement: an unfinished auto update must be visible as such, not as
      // a success and not as "never ran".
      running,
      token_available: Boolean(String(config.token || '').trim()),
      last: last ? {
        windowKey: String(last.windowKey || ''),
        at: String(last.at || ''),
        finishedAt: String(last.finishedAt || ''),
        result: String(last.result || ''),
        detail: String(last.detail || ''),
      } : null,
      // The persisted record of THIS automatic attempt, so the panel can
      // present a completed automatic upgrade as a success without inventing
      // one - and a manual update can never be shown as the automatic result.
      lastRun: autoRun,
      checkedAt: new Date(at).toISOString(),
    };
  };

  router.get('/auto', route(async (_req, res) => {
    res.json(autoPayload());
  }));

  const saveAutoWindow = route(async (req, res) => {
    const body = req.body || {};
    const enabled = body.enabled === true;
    const startRaw = String(body.start ?? '').trim();
    const endRaw = String(body.end ?? '').trim();
    if (enabled) {
      const startMinutes = parseWindowTimeInput(startRaw);
      const endMinutes = parseWindowTimeInput(endRaw);
      if (startMinutes === null || endMinutes === null) {
        return res.status(400).json({ ok: false, error_code: 'auto_window_invalid' });
      }
      if (startMinutes === endMinutes) {
        return res.status(400).json({ ok: false, error_code: 'auto_window_empty' });
      }
    } else if ((startRaw && parseWindowTimeInput(startRaw) === null) || (endRaw && parseWindowTimeInput(endRaw) === null)) {
      // Even while switched off, a stored value that cannot be parsed would
      // silently re-enable as broken later: refuse it now.
      return res.status(400).json({ ok: false, error_code: 'auto_window_invalid' });
    }
    writeConfig(paths, {
      autoEnabled: enabled,
      autoStart: normalizeHhmmInput(startRaw) || startRaw,
      autoEnd: normalizeHhmmInput(endRaw) || endRaw,
    });
    recordActivity('auto', 'info', enabled
      ? `Daily auto-update window set to ${normalizeHhmmInput(startRaw)}-${normalizeHhmmInput(endRaw)}.`
      : 'Daily auto-update window switched off.', readConfig(paths).token);
    return res.json(autoPayload());
  });

  router.post('/auto', saveAutoWindow);
  router.put('/auto', saveAutoWindow);

  router.post('/cancel', route(async (_req, res) => {
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(paths.cancelPath, new Date().toISOString(), 'utf8');
    const cancelled = updateIsRunning(paths, readJson(paths.progressPath, null));
    recordActivity(
      'cancel',
      'warning',
      cancelled ? 'Update cancellation requested.' : 'Update cancellation requested (no active update was running).',
    );
    res.json({ ok: true, cancelled });
  }));

  router.get('/log', route(async (_req, res) => {
    const progress = readJson(paths.progressPath, null);
    const running = updateIsRunning(paths, progress);
    const lastRun = !running && progress && TERMINAL_PHASES.has(progress.phase) ? progress : null;
    const check = readJson(paths.checkPath, null);
    const deployed = readJson(paths.deployedPath, null);
    const entries = readActivityEntries(paths.activityLogPath, {
      limit: 60,
      fallback: { check, lastRun, deployed },
    });
    res.json({ ok: true, entries, tail: formatActivityEntriesText(entries) });
  }));

  router.use((error, _req, res, _next) => {
    const status = error?.status >= 400 && error?.status <= 599 ? error.status : 500;
    res.status(status).json({ ok: false, error_code: String(error?.code || 'self_update_failed').slice(0, 120) });
  });

  return router;
}
