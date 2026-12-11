import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * A runaway test must die on its own, not eat the machine.
 *
 * On 2026-11-29 a `node scripts/verify_agent_notepad.mjs` run reached ~57 GB and
 * on 2026-11-30 a command-panel test reached ~58 GB; both took the host's
 * virtual memory with them and broke an unrelated HASHI worker. Nothing in
 * `package.json` bounded the heap, so every one of those entries could ask for
 * the whole computer.
 *
 * These checks keep the ceiling in place: every Node test entry has to run
 * through `scripts/run_node_tests.mjs`, that wrapper has to keep a real ceiling
 * for heap, wall clock and host memory, and a process that ignores all of them
 * has to be killed in seconds.
 *
 * Every probe below is deliberately *bounded*: it runs with a tiny heap cap, a
 * tiny memory budget and a short wall clock, so if the wrapper ever regresses
 * the probe still dies long before it can reach the host's memory.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WRAPPER = 'scripts/run_node_tests.mjs';
const WRAPPER_PATH = path.join(ROOT, WRAPPER);
// Test-only helper that decides which PowerShell process is *this* run's memory
// watchdog sampler. Probes and the selection test share it, so the rule that
// keeps a probe from killing someone else's sampler is the rule under test.
const SELECT_SAMPLER = path.join(ROOT, 'tests', 'guards', 'fixtures', 'select_watchdog_sampler.ps1');

function readPackage() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
}

// Entries that run Node tests or browser checks. `npm run test:kasumi` drives
// the separate vitest workspace and is capped by vitest, not by this wrapper.
function nodeTestEntries() {
  const entries = [];
  for (const [name, command] of Object.entries(readPackage().scripts || {})) {
    if (name === 'test:kasumi') continue;
    // Either shape counts as a Node test entry, so a fresh entry that forgets
    // the wrapper is still caught rather than silently ignored by the scan.
    const runsNodeTests = /(^|\s)node\s+--test(\s|$)/.test(command)
      || /(^|\s)node\s+scripts\/verify_/.test(command)
      || /(^|\s)node\s+scripts\/run_node_tests\.mjs(\s|$)/.test(command);
    if (runsNodeTests) entries.push({ name, command });
  }
  return entries;
}

function withFixture(name, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-cap-'));
  const fixture = path.join(dir, name);
  fs.writeFileSync(fixture, source);
  return { dir, fixture };
}

const fixtures = [];

test.after(() => {
  for (const dir of fixtures) fs.rmSync(dir, { recursive: true, force: true });
});

function runWrapper(fixture, env) {
  const started = Date.now();
  const childEnv = { ...process.env, ...env };
  // The probe has to exit with its own status, not report through this runner.
  delete childEnv.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [WRAPPER_PATH, fixture], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    env: childEnv,
  });
  return {
    result,
    elapsedMs: Date.now() - started,
    output: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

test('every Node test entry runs under the shared memory cap', () => {
  const entries = nodeTestEntries();
  assert.ok(entries.length > 10, 'the scan still finds the test entries it is meant to protect');
  const bypassing = entries
    .filter(({ command }) => !command.includes(WRAPPER))
    .map(({ name }) => name);
  assert.deepEqual(bypassing, [],
    `these test entries could still balloon the host because they skip ${WRAPPER}: ${bypassing.join(', ')}`);
});

test('the wrapper keeps a heap ceiling, a case timeout, a run timeout and a host memory budget', () => {
  const source = fs.readFileSync(WRAPPER_PATH, 'utf8');
  assert.match(source, /HEAP_LIMIT_MB\s*=\s*4096\b/,
    'the heap ceiling is 4 GB');
  assert.match(source, /max-old-space-size=\$\{heapLimitMb\}/,
    'the ceiling is passed as an actual Node flag');
  assert.match(source, /--test-timeout=\$\{requestedCaseTimeoutMs\(\)\}/,
    'each case is bounded by a timeout instead of waiting forever');
  assert.match(source, /NODE_OPTIONS/,
    'the ceiling also reaches the per-file child processes the runner spawns');
  assert.match(source, /DEFAULT_RUN_TIMEOUT_MS\s*=\s*900_000/,
    'a run has a wall-clock limit even when it never enters node:test');
  assert.match(source, /WB_TEST_RUN_TIMEOUT_MS/,
    'the wall-clock limit is overridable for bounded probes');
  assert.match(source, /DEFAULT_MAX_CONCURRENCY\s*=\s*4\b/,
    'parallel test files are capped instead of one process per CPU');
  assert.match(source, /--test-concurrency=\$\{requestedConcurrency\(\)\}/,
    'the cap is actually passed to the runner');
  assert.match(source, /DEFAULT_MEMORY_BUDGET_MB\s*=\s*8192\b/,
    'the whole child process tree has a host memory budget');
  assert.match(source, /WB_TEST_MEMORY_BUDGET_MB/,
    'the host budget is overridable for bounded probes');
  assert.match(source, /PrivatePageCount/,
    'on Windows the budget counts commit (private bytes), which is what Event ID 2004 runs out of');
  assert.doesNotMatch(source, /WorkingSetSize/,
    'a working-set-only budget cannot see an allocation that is committed but not yet touched');
  assert.match(source, /unmeasured/,
    'a process tree that cannot be measured says so instead of reporting "within budget"');
  assert.match(source, /stoppedBy === 'watchdog'\) return process\.exit\(138\)/,
    'a run whose memory cannot be measured fails loudly instead of running unbounded');
  assert.match(source, /if \(stopped \|\| reported\) return;/,
    'only "the run is over" or "already failed" may suppress a watchdog complaint');
  assert.doesNotMatch(source, /measuredOnce/,
    'one good reading must not exempt the rest of the run from the memory budget');
  assert.match(source, /function killTree\(/, 'over-budget runs are killed as a process tree');
});

test('the wrapper only adds node:test flags to node:test runs', () => {
  const source = fs.readFileSync(WRAPPER_PATH, 'utf8');
  assert.match(source, /if \(!isNodeTestRun\) return args;/,
    'a plain scripts/verify_*.mjs run must not receive --test-* flags it cannot use');
  assert.match(source, /const isNodeTestRun = rawArgs\.includes\('--test'\)/,
    'node:test mode is detected from the actual argument list');
});

test('a deliberately unbounded heap is stopped by the cap instead of the host', () => {
  // Grows the heap as fast as it can until a cap stops it. Without a cap this is
  // the exact shape of the two incidents: tens of GB until Windows gives up.
  // The fixture stops by itself at ~1.2 GB, so even a fully regressed wrapper
  // cannot reach the host's memory before the probe fails loudly.
  const { dir, fixture } = withFixture('runaway.mjs', [
    'const hoard = [];',
    "process.stdout.write('growing\\n');",
    'for (let i = 0; i < 150; i += 1) hoard.push(new Array(1_000_000).fill(i));',
    "process.stdout.write('grew to the probe ceiling without being stopped\\n');",
  ].join('\n'));
  fixtures.push(dir);

  const { result, elapsedMs, output } = runWrapper(fixture, {
    WB_TEST_HEAP_LIMIT_MB: '256',
    WB_TEST_RUN_TIMEOUT_MS: '45000',
    WB_TEST_MEMORY_BUDGET_MB: '512',
  });

  assert.equal(result.error, undefined, `the cap run must not need an outer kill: ${result.error?.message || ''}`);
  assert.notEqual(result.status, 0, 'an unbounded heap is a failure, not a pass');
  assert.match(output, /JavaScript heap out of memory/i,
    'V8 stops the process itself instead of it growing without limit');
  assert.ok(elapsedMs < 45_000, `the runaway died in ${elapsedMs} ms`);
});

test('a hung plain script (no node:test, so no case timeout) is killed by the run limit', () => {
  // This is the gap the first round missed: `npm run test:e2e:agent-notepad`
  // runs a plain script, so `--test-timeout` never applied and a wedged browser
  // or server could hold the host forever.
  const { dir, fixture } = withFixture('hang.mjs', [
    "process.stdout.write('waiting\\n');",
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  fixtures.push(dir);

  const { result, elapsedMs, output } = runWrapper(fixture, {
    WB_TEST_RUN_TIMEOUT_MS: '800',
    WB_TEST_TIMEOUT_MS: '',
    WB_TEST_MEMORY_BUDGET_MB: '1024',
  });

  assert.equal(result.error, undefined, 'the probe must not need an outer kill');
  assert.notEqual(result.status, 0, 'a hung plain script has to fail, not wait forever');
  assert.match(output, /exceeded 800 ms/i, 'the run limit is what stopped it');
  assert.ok(elapsedMs < 30_000, `the hung script was stopped in ${elapsedMs} ms`);
});

test('memory that never touches the V8 heap (Buffer) is stopped by the host budget', () => {
  // --max-old-space-size says nothing about Buffer/off-heap memory, and the e2e
  // checks additionally launch a browser process the heap cap cannot see.
  // The probe checks its running total against ONE explicit ceiling (512 MiB)
  // before each allocation, so a regressed or unavailable watchdog leaves this
  // probe at 512 MiB instead of the 6.25 GiB the previous version could reach.
  const { dir, fixture } = withFixture('offheap.mjs', [
    'const CHUNK_BYTES = 8 * 1024 * 1024;',
    'const MAX_TOTAL_BYTES = 512 * 1024 * 1024;',
    'const keep = [];',
    "process.stdout.write('allocating\\n');",
    'let held = 0;',
    'const timer = setInterval(() => {',
    '  if (held + CHUNK_BYTES > MAX_TOTAL_BYTES) {',
    '    clearInterval(timer);',
    // Stay alive long enough for a working watchdog to sample the total; a
    // regressed one lets the probe reach its own exit and the assertion fails.
    '    setTimeout(() => {',
    '      process.stdout.write(`held ${Math.round(held / (1024 * 1024))} MB without being stopped\\n`);',
    '    }, 12000);',
    '    return;',
    '  }',
    '  keep.push(Buffer.alloc(CHUNK_BYTES, 1));',
    '  held += CHUNK_BYTES;',
    '}, 25);',
  ].join('\n'));
  fixtures.push(dir);

  const { result, elapsedMs, output } = runWrapper(fixture, {
    WB_TEST_MEMORY_BUDGET_MB: '192',
    WB_TEST_RUN_TIMEOUT_MS: '45000',
  });

  assert.equal(result.error, undefined, 'the probe must not need an outer kill');
  assert.notEqual(result.status, 0, 'off-heap growth has to fail');
  assert.match(output, /above the 192 MB budget/i, 'the host memory budget is what stopped it');
  assert.ok(elapsedMs < 45_000, `off-heap growth was stopped in ${elapsedMs} ms`);
});

test('Windows: commit that is never touched is stopped by the budget too',
  { skip: process.platform === 'win32' ? false : 'commit accounting is the Windows failure mode' },
  () => {
    // Event ID 2004 is "low virtual memory", i.e. commit charge, and a process
    // can commit far past the budget while staying tiny in resident pages
    // (measured: ~180 MB private commit vs ~37 MB working set for this shape).
    // So this probe reserves 160 MiB and deliberately never writes into it.
    const { dir, fixture } = withFixture('untouched.mjs', [
      'const keep = [];',
      // allocUnsafe: reserved, pages never touched
      'for (let i = 0; i < 20; i += 1) keep.push(Buffer.allocUnsafe(8 * 1024 * 1024));',
      "process.stdout.write('reserved 160 MB without touching it\\n');",
      'setTimeout(() => {',
      '  process.stdout.write(`held ${keep.length * 8} MB with untouched pages\\n`);',
      '}, 6000);',
    ].join('\n'));
    fixtures.push(dir);

    const { result, elapsedMs, output } = runWrapper(fixture, {
      WB_TEST_MEMORY_BUDGET_MB: '96',
      WB_TEST_RUN_TIMEOUT_MS: '30000',
    });

    assert.equal(result.error, undefined, 'the probe must not need an outer kill');
    assert.equal(result.status, 137,
      `commit above the budget has to be killed, not tolerated: ${output}`);
    assert.match(output, /above the 96 MB budget/i, 'the commit budget is what stopped it');
    assert.ok(elapsedMs < 30_000, `commit growth was stopped in ${elapsedMs} ms`);
  });

test('Windows: a watchdog that cannot measure refuses to run unbounded',
  { skip: process.platform === 'win32' ? false : 'the watchdog is the Windows path' },
  () => {
    // The dangerous outcome is not a loud failure, it is a quiet one: if the
    // measurement cannot work, the run must stop instead of proceeding as if a
    // budget were in force. PATH is stripped so the PowerShell sampler cannot
    // start; the probe itself stays alive until it is killed.
    const { dir, fixture } = withFixture('unmeasurable.mjs', [
      "process.stdout.write('waiting\\n');",
      'setInterval(() => {}, 1000);',
    ].join('\n'));
    fixtures.push(dir);

    const { result, elapsedMs, output } = runWrapper(fixture, {
      PATH: path.join(os.tmpdir(), 'wb-no-tools-here'),
      WB_TEST_RUN_TIMEOUT_MS: '20000',
    });

    assert.equal(result.error, undefined, 'the probe must not need an outer kill');
    assert.equal(result.status, 138,
      `an unmeasurable run has to fail, not run unbounded: ${output}`);
    assert.match(output, /cannot measure the test process tree/i,
      'the failure names the measurement, not something downstream');
    assert.ok(elapsedMs < 30_000, `it failed in ${elapsedMs} ms`);
  });

test('Windows: a watchdog that dies after a good sample still stops the run',
  { skip: process.platform === 'win32' ? false : 'the watchdog is the Windows path' },
  () => {
    // The gap this covers: a start-up grace that is cancelled by the first
    // sample. Once the sampler exited (or stopped printing) the run kept going
    // with nothing measuring it, and a short test could even exit 0. The probe
    // (fixtures/watchdog_dies_probe.mjs) lets the sampler report for a few
    // seconds, then kills the one sampler watching *this* process tree, and
    // expects the run to fail rather than finish.
    const probe = path.join(ROOT, 'tests', 'guards', 'fixtures', 'watchdog_dies_probe.mjs');
    const { result, elapsedMs, output } = runWrapper(probe, {
      WB_TEST_RUN_TIMEOUT_MS: '40000',
    });

    assert.equal(result.error, undefined, 'the probe must not need an outer kill');
    assert.match(output, /stopped the only sampler \(pid \d+\)/,
      `the probe has to kill exactly this run's sampler, never a pid-prefix neighbour: ${output}`);
    assert.equal(result.status, 138,
      `a watchdog that stopped measuring has to fail the run, not let it finish: ${output}`);
    assert.match(output, /after \d+ sample\(s\)/i,
      'the failure says the watchdog died after having reported, not that it never started');
    assert.ok(elapsedMs < 40_000, `it failed in ${elapsedMs} ms`);
  });

test('Windows: the sampler kill accepts one exact pid assignment from this run only',
  { skip: process.platform === 'win32' ? false : 'the watchdog is the Windows path' },
  () => {
    // The probe above is only safe while "which sampler is mine" is answered
    // exactly. The previous rule was `CommandLine -like "*root = <pid>*"` plus
    // "not my own PowerShell": a sampler watching pid 2400 also matched a probe
    // watching 240, and a sampler belonging to a parallel run matched as well,
    // so a guard test could stop another test's watchdog. Synthetic records, so
    // no live process is touched.
    const needle = '$root = 240;';
    const record = (ProcessId, ParentProcessId, Name, CommandLine) => ({ ProcessId, ParentProcessId, Name, CommandLine });
    const sampler = (root) => `$ErrorActionPreference = "SilentlyContinue"; $root = ${root}; while ($true) { }`;
    const records = [
      record(4321, 100, 'powershell.exe', sampler(2400)), // pid-prefix neighbour
      record(4322, 999, 'powershell.exe', sampler(240)), // right text, another run
      record(4323, 100, 'powershell.exe', sampler(240)), // this run's sampler
      record(4324, 100, 'cmd.exe', sampler(240)), // not a sampler
      record(4325, 100, 'powershell.exe', 'Get-CimInstance Win32_Process # 240 names no assignment'),
    ];

    const run = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', SELECT_SAMPLER,
      '-ParentPid', '100', '-Needle', needle,
      '-ProcessesJson', JSON.stringify(records),
    ], { encoding: 'utf8' });

    assert.equal(run.status, 0, `the selection helper has to run: ${run.stderr}`);
    assert.deepEqual(
      run.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      ['4323'],
      'only this parent\u2019s powershell with the exact `$root = 240;` assignment may be selected');
  });
