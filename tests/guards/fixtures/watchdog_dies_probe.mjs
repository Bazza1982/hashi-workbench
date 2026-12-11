// Probe for "Windows: a watchdog that dies after a good sample still stops the run"
// in tests/guards/test_memory_ceiling.test.mjs.
//
// This file is run *by* scripts/run_node_tests.mjs, so `process.pid` is the root
// pid the memory watchdog is watching and `process.ppid` is the launcher that
// spawned that watchdog. After a few seconds of healthy sampling it kills
// exactly that one sampler and then keeps waiting: a run with a working
// watchdog has to be stopped (exit 138) instead of finishing normally.
//
// It must never touch another run's sampler, so the decision lives in
// select_watchdog_sampler.ps1, which requires a unique parent match and an exact
// `$root = <pid>;` assignment (pid 240 must not match pid 2400). When the match
// is missing or ambiguous the probe kills nothing: the run then survives and the
// test fails safely instead of a bystander dying.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELECT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'select_watchdog_sampler.ps1');
// The sampler's command line carries `$root = <pid>;` for the tree it watches.
const NEEDLE = `$root = ${process.pid};`;
const PARENT = process.ppid;

function powershell(args) {
  return execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
    { encoding: 'utf8' });
}

let attempts = 0;
function strike() {
  attempts += 1;
  try {
    const ids = powershell(['-File', SELECT, '-ParentPid', String(PARENT), '-Needle', NEEDLE])
      .split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (ids.length === 1) {
      powershell(['-Command', `Stop-Process -Id ${Number(ids[0])} -Force`]);
      process.stdout.write(`stopped the only sampler (pid ${ids[0]})\n`);
    } else {
      process.stdout.write(`no unique sampler to stop: ${ids.length} match(es)\n`);
    }
  } catch (error) {
    process.stdout.write(`sampler selection failed: ${error.message}\n`);
  }
  if (attempts < 3) setTimeout(strike, 2000);
}

process.stdout.write('waiting\n');
setTimeout(strike, 5000);
setTimeout(() => {
  process.stdout.write(`still ran for ${attempts} strike(s) without a watchdog\n`);
}, 14000);
