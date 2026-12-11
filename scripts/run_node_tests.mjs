#!/usr/bin/env node
/**
 * One entry point for every Node test run (`node --test ...` and the
 * `scripts/verify_*.mjs` browser checks).
 *
 * Why this exists: on 2026-11-29 and 2026-11-30 a runaway Node test process grew
 * to ~57 GB and ~58 GB of resident memory and took the whole host's virtual
 * memory with it (Windows Event ID 2004), knocking over an unrelated HASHI
 * worker. Nothing in `package.json` limited the heap or bounded a hung case, so
 * a single bad test could ask for the entire machine.
 *
 * What it does, and nothing else:
 *   - caps the V8 heap at 4 GB for this process AND every Node child it spawns
 *     (the runner spawns one process per test file, so the cap has to travel
 *     through NODE_OPTIONS as well as the command line);
 *   - bounds each test case with `--test-timeout` so a wedged case fails instead
 *     of waiting forever;
 *   - bounds the whole run with a wall-clock limit that works for plain
 *     `scripts/verify_*.mjs` runs too, because those never enter `node:test`
 *     and so never see a case timeout at all;
 *   - keeps the default `node --test` parallelism small (4) instead of "one
 *     process per CPU": the 4 GB heap cap is per process, so 24 parallel files
 *     on this host were a 96 GB worst case before any test misbehaved;
 *   - watches the memory of the whole child process tree (Node children *and*
 *     the browsers the e2e checks launch) and kills it once it passes a host
 *     budget, because `--max-old-space-size` does not count Buffer/off-heap
 *     memory or a Chromium instance;
 *   - on Windows that budget counts *commit* (private bytes,
 *     `Win32_Process.PrivatePageCount`), not resident pages. Both incidents were
 *     Event ID 2004 "low virtual memory", which is commit charge, and a process
 *     can hold ~180 MB of commit while only ~36 MB is resident — a resident-only
 *     budget cannot see that allocation at all;
 *   - if the Windows watchdog cannot measure anything — it never starts, it
 *     exits, it reports "unmeasured", or it simply goes quiet — the run fails
 *     loudly instead of running unbounded and pretending to be protected, and
 *     that holds *after* a good sample too: one reading does not buy the rest
 *     of the run a pass;
 *   - passes every argument through untouched, so `--test-reporter`,
 *     `--test-concurrency` and file lists keep working exactly as before.
 *
 * Every limit is overridable for bounded probes:
 *   WB_TEST_HEAP_LIMIT_MB, WB_TEST_TIMEOUT_MS, WB_TEST_RUN_TIMEOUT_MS,
 *   WB_TEST_CONCURRENCY, WB_TEST_MEMORY_BUDGET_MB.
 *
 * No new dependency, no test framework, no scaffolding: this file is the whole
 * mechanism, and `tests/guards/test_suite_hygiene.test.mjs` fails if a test
 * entry ever bypasses it again.
 */
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const HEAP_LIMIT_MB = 4096;
const DEFAULT_TEST_TIMEOUT_MS = 120_000;
const DEFAULT_RUN_TIMEOUT_MS = 900_000;
const DEFAULT_MAX_CONCURRENCY = 4;
const DEFAULT_MEMORY_BUDGET_MB = 8192;
const HOST_MEMORY_SHARE = 0.3;
// Resolved without PATH: killing the tree must still work on a host where PATH
// is broken or trimmed, which is exactly when a probe runs with a stripped PATH.
const TASKKILL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');

const MEMORY_SAMPLE_MS = 1_000;
// How long we wait for a usable sample before calling the measurement
// unavailable rather than assume the run is fine. The clock restarts on every
// good reading, so this covers both the first sample and a watchdog that wedges
// half-way through a run — the second case is the one a start-up-only grace
// silently allowed to run unbounded.
const WATCHDOG_STALE_MS = 15_000;

const rawArgs = process.argv.slice(2);
// `node --test <file>` can execute this wrapper as if it were a test file.
// With no arguments the spawn below starts a bare `node`, which reads stdin
// and never exits, so the run sits there until the wall-clock limit kills it.
// Refusing immediately keeps that mistake visible instead of costing 15 minutes.
if (rawArgs.length === 0) {
  console.error('run_node_tests: refusing to run without arguments; ' +
    'pass `--test <files...>` or a script to run.');
  process.exit(2);
}
// `node:test` mode is the only mode where case-level flags mean anything; a
// plain `scripts/verify_*.mjs` run gets the wall-clock limit instead.
const isNodeTestRun = rawArgs.includes('--test');

function positiveNumber(raw) {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function requestedCaseTimeoutMs() {
  return positiveNumber(process.env.WB_TEST_TIMEOUT_MS) || DEFAULT_TEST_TIMEOUT_MS;
}

function requestedRunTimeoutMs() {
  const explicit = positiveNumber(process.env.WB_TEST_RUN_TIMEOUT_MS);
  if (explicit) return explicit;
  // A plain script has no per-case timer, so its single "case" is the run.
  if (!isNodeTestRun) {
    const single = positiveNumber(process.env.WB_TEST_TIMEOUT_MS);
    if (single) return single;
  }
  return DEFAULT_RUN_TIMEOUT_MS;
}

function requestedHeapLimitMb() {
  return Math.floor(positiveNumber(process.env.WB_TEST_HEAP_LIMIT_MB)) || HEAP_LIMIT_MB;
}

function requestedConcurrency() {
  const explicit = Math.floor(positiveNumber(process.env.WB_TEST_CONCURRENCY));
  if (explicit) return Math.max(1, explicit);
  return Math.max(1, Math.min(DEFAULT_MAX_CONCURRENCY, os.availableParallelism()));
}

function requestedMemoryBudgetMb() {
  const explicit = Math.floor(positiveNumber(process.env.WB_TEST_MEMORY_BUDGET_MB));
  if (explicit) return Math.max(1, explicit);
  const hostMb = Math.floor(os.totalmem() / (1024 * 1024));
  return Math.max(1024, Math.min(DEFAULT_MEMORY_BUDGET_MB, Math.floor(hostMb * HOST_MEMORY_SHARE)));
}

// Never stack a second case timeout or concurrency flag on a caller that set
// one, and never hand test-runner flags to a plain script (Node accepts them
// silently, which is exactly how the missing timeout went unnoticed).
function withCaps(args) {
  if (!isNodeTestRun) return args;
  const out = [];
  if (!args.some((arg) => arg === '--test-timeout' || arg.startsWith('--test-timeout='))) {
    out.push(`--test-timeout=${requestedCaseTimeoutMs()}`);
  }
  if (!args.some((arg) => arg === '--test-concurrency' || arg.startsWith('--test-concurrency='))) {
    out.push(`--test-concurrency=${requestedConcurrency()}`);
  }
  out.push(...args);
  return out;
}

const heapLimitMb = requestedHeapLimitMb();
const args = [`--max-old-space-size=${heapLimitMb}`, ...withCaps(rawArgs)];

// NODE_OPTIONS is what reaches the per-file children `node --test` spawns; the
// command-line flag above only covers this process.
const inherited = String(process.env.NODE_OPTIONS || '').trim();
const stripped = inherited.replace(/--max-old-space-size=\d+/g, '').trim();
const nodeOptions = `${stripped} --max-old-space-size=${heapLimitMb}`.trim();

const runTimeoutMs = requestedRunTimeoutMs();
const memoryBudgetMb = requestedMemoryBudgetMb();

const child = spawn(process.execPath, args, {
  stdio: 'inherit',
  env: { ...process.env, NODE_OPTIONS: nodeOptions },
  detached: process.platform !== 'win32',
  windowsHide: true,
});

// 'timeout' | 'memory' | 'watchdog' | null — whatever stopped the run on purpose.
let stoppedBy = null;

function killTree() {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    // Covers the Node children *and* the browsers the e2e checks launch; Node's
    // own child.kill() would orphan them.
    spawnSync(TASKKILL, ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

function stopRun(reason, message) {
  if (stoppedBy) return;
  stoppedBy = reason;
  console.error(message);
  killTree();
}

const runTimer = setTimeout(() => {
  stopRun('timeout',
    `run_node_tests: the run exceeded ${runTimeoutMs} ms (WB_TEST_RUN_TIMEOUT_MS); `
    + 'killing the test process tree so a hung case cannot hold the host.');
}, runTimeoutMs);

/**
 * Samples the memory of the child's whole process tree. On Windows the tree walk
 * lives in a single long-lived PowerShell process (a per-sample spawn would cost
 * more than the test run); elsewhere `ps` is cheap enough to poll.
 *
 * Windows sums private commit (`PrivatePageCount`, the same number as
 * `Process.PrivateMemorySize64`) because that is what Event ID 2004 runs out of.
 * A Job Object with a commit limit would be the harder bound, but creating one
 * needs a native addon or P/Invoke and this file is deliberately dependency-free,
 * so the per-sample commit budget is the equivalent constraint.
 *
 * Returns a stop function, or null when the platform gives us nothing usable.
 * `onUnavailable` is called when the measurement itself cannot work; the caller
 * treats that as a failure rather than silently running without a limit.
 */
function startMemoryWatch(rootPid, onExceed, onUnavailable) {
  if (!rootPid) return null;
  const budgetBytes = memoryBudgetMb * 1024 * 1024;

  if (process.platform === 'win32') {
    const script = [
      '$ErrorActionPreference = "SilentlyContinue"',
      `$root = ${Number(rootPid)}`,
      'while ($true) {',
      // Commit, not residency: an untouched allocation costs commit while
      // costing almost no resident pages, which is exactly how the 58 GB case
      // slipped past a working-set budget.
      '  $procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, PrivatePageCount',
      '  $ids = New-Object "System.Collections.Generic.HashSet[int]"',
      '  [void]$ids.Add([int]$root)',
      '  do { $added = $false',
      '    foreach ($p in $procs) {',
      '      if ($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId)) {',
      '        [void]$ids.Add([int]$p.ProcessId); $added = $true',
      '      }',
      '    }',
      '  } while ($added)',
      '  $sum = [int64]0',
      '  $measured = 0',
      '  foreach ($p in $procs) {',
      '    if (-not $ids.Contains([int]$p.ProcessId)) { continue }',
      '    $bytes = [int64]$p.PrivatePageCount',
      '    if ($bytes -gt 0) { $sum += $bytes; $measured += 1 }',
      '  }',
      // A tree that cannot be measured says so; it never reports "0, all fine".
      '  if ($measured -eq 0) { [Console]::Out.WriteLine("unmeasured") } else { [Console]::Out.WriteLine($sum) }',
      `  Start-Sleep -Milliseconds ${MEMORY_SAMPLE_MS}`,
      '}',
    ].join('; ');
    const monitor = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let buffered = '';
    // `stopped` means "this run is over, we killed the sampler ourselves";
    // `reported` means "we already failed this run". Nothing else may suppress a
    // watchdog complaint — least of all having produced a good sample earlier:
    // the budget has to hold for the whole run, not until the first reading.
    let stopped = false;
    let reported = false;
    let samples = 0;
    let lastBytes = 0;
    let staleTimer = null;
    const unavailable = (why) => {
      if (stopped || reported) return;
      reported = true;
      onUnavailable(why);
    };
    // Silence is a failure too, and it is measured from the *last* good sample:
    // the first sample needs the PowerShell host to start and one CIM query to
    // come back, and every later one gets the same window to arrive.
    const rearmStale = () => {
      if (staleTimer) clearTimeout(staleTimer);
      staleTimer = setTimeout(() => {
        unavailable(samples === 0
          ? `no usable sample within ${WATCHDOG_STALE_MS} ms`
          : `no usable sample for ${WATCHDOG_STALE_MS} ms after ${samples} sample(s)`);
      }, WATCHDOG_STALE_MS);
    };
    rearmStale();
    const stop = () => {
      stopped = true;
      if (staleTimer) clearTimeout(staleTimer);
      try { spawnSync(TASKKILL, ['/pid', String(monitor.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ }
    };
    monitor.stdout.setEncoding('utf8');
    monitor.stdout.on('data', (chunk) => {
      buffered += chunk;
      let index = buffered.indexOf('\n');
      while (index >= 0) {
        const line = buffered.slice(0, index).trim();
        buffered = buffered.slice(index + 1);
        if (line === 'unmeasured') {
          unavailable('the process tree reported no private commit figure');
        } else if (line) {
          const bytes = Number(line);
          if (Number.isFinite(bytes) && bytes > 0) {
            samples += 1;
            lastBytes = bytes;
            rearmStale();
            if (bytes > budgetBytes) onExceed(bytes);
          }
        }
        index = buffered.indexOf('\n');
      }
    });
    // A monitor we cannot start is a monitor we do not have — and running
    // without one is exactly the unbounded case this file exists to stop. The
    // same goes for one that dies or stops reporting part-way through: the run
    // would otherwise keep growing with no budget behind it.
    // Whichever signal arrives first, the message says how much protection the
    // run actually had when it stopped: no sample at all, or N good samples and
    // the last figure they reported.
    const stoppedHow = (what) => (samples === 0
      ? `${what} before any sample`
      : `${what} after ${samples} sample(s); the last good sample was `
        + `${Math.round(lastBytes / (1024 * 1024))} MB`);
    monitor.on('error', (error) => unavailable(`watchdog failed to start: ${error?.message || error}`));
    monitor.on('exit', (code, signal) => unavailable(
      stoppedHow(`watchdog exited with ${signal ? `signal ${signal}` : `code ${code}`}`)));
    monitor.stdout.on('close', () => unavailable(stoppedHow('the watchdog stopped reporting')));
    return stop;
  }

  let scanning = true;
  const timer = setInterval(() => {
    if (!scanning) return;
    const listing = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' });
    if (listing.status !== 0) {
      // Same rule as Windows: a measurement that stops working stops the run,
      // rather than quietly leaving it unbounded. `scanning` makes it fire once.
      scanning = false;
      clearInterval(timer);
      onUnavailable(`ps exited with code ${listing.status}`);
      return;
    }
    const rows = listing.stdout.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
    const children = new Map();
    const rss = new Map();
    for (const [pid, ppid, kb] of rows) {
      if (!Number.isFinite(pid)) continue;
      rss.set(pid, (kb || 0) * 1024);
      const siblings = children.get(ppid) || [];
      siblings.push(pid);
      children.set(ppid, siblings);
    }
    let bytes = 0;
    const stack = [Number(rootPid)];
    const seen = new Set(stack);
    while (stack.length) {
      const pid = stack.pop();
      bytes += rss.get(pid) || 0;
      for (const kid of children.get(pid) || []) {
        if (seen.has(kid)) continue;
        seen.add(kid);
        stack.push(kid);
      }
    }
    if (bytes > budgetBytes) onExceed(bytes);
  }, MEMORY_SAMPLE_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

const stopMemoryWatch = startMemoryWatch(child.pid, (bytes) => {
  stopRun('memory',
    `run_node_tests: the test process tree reached ${Math.round(bytes / (1024 * 1024))} MB of commit, above the `
    + `${memoryBudgetMb} MB budget (WB_TEST_MEMORY_BUDGET_MB); killing it.`);
}, (why) => {
  // No measurement, no limit. Failing here is the honest outcome: a run that
  // cannot be measured must not be allowed to grow into the host's commit charge.
  stopRun('watchdog',
    `run_node_tests: cannot measure the test process tree (${why}); refusing to run without a host `
    + 'memory budget.');
});

function finish() {
  clearTimeout(runTimer);
  if (stopMemoryWatch) stopMemoryWatch();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { killTree(); });
}

child.on('exit', (code, signal) => {
  finish();
  if (stoppedBy === 'timeout') return process.exit(124);
  if (stoppedBy === 'memory') return process.exit(137);
  if (stoppedBy === 'watchdog') return process.exit(138);
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code === null ? 1 : code);
});

child.on('error', (error) => {
  finish();
  console.error(`run_node_tests: could not start the test process: ${error?.message || error}`);
  process.exit(1);
});
