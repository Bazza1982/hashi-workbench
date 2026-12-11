import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import diskHygiene from './disk_hygiene.js';

// disk_hygiene is CommonJS (like its siblings), so take the named members off the
// default export instead of relying on static named-export detection.
const { DIAGNOSTICS_KEEP, sweepArchives, sweepDiagnostics, sweepRotatedLogs } = diskHygiene;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-disk-hygiene-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// Each file gets a distinct age so ordering is unambiguous.
function seed(directory, names, { now, ageMs }) {
  fs.mkdirSync(directory, { recursive: true });
  const paths = [];
  names.forEach((name, index) => {
    const filePath = path.join(directory, name);
    fs.writeFileSync(filePath, name);
    const modified = new Date(now - ageMs * (index + 1));
    fs.utimesSync(filePath, modified, modified);
    paths.push(filePath);
  });
  return paths;
}

test('the diagnostics sweep keeps the newest bundles and removes the rest', (t) => {
  const root = fixture(t);
  const directory = path.join(root, 'diagnostics');
  const now = Date.now();
  const names = Array.from({ length: DIAGNOSTICS_KEEP + 4 }, (_, index) => `workbench-diagnostics-2026-09-${String(index + 1).padStart(2, '0')}T00-00-00-000Z.zip`);
  seed(directory, names, { now, ageMs: HOUR });

  const removed = sweepDiagnostics(directory, { now });

  assert.equal(removed.length, names.length - DIAGNOSTICS_KEEP);
  const remaining = fs.readdirSync(directory).sort();
  assert.deepEqual(remaining, names.slice(0, DIAGNOSTICS_KEEP).sort(),
    'the newest bundles stay and the oldest ones go');
});

test('a bundle still being written is never swept away', (t) => {
  const root = fixture(t);
  const directory = path.join(root, 'diagnostics');
  const now = Date.now();
  const names = Array.from({ length: DIAGNOSTICS_KEEP + 2 }, (_, index) => `workbench-diagnostics-2026-08-${String(index + 1).padStart(2, '0')}T00-00-00-000Z.zip`);
  seed(directory, names, { now, ageMs: HOUR });
  const fresh = path.join(directory, 'workbench-diagnostics-2026-12-08T00-00-00-000Z.zip');
  fs.writeFileSync(fresh, 'x');

  sweepDiagnostics(directory, { now });

  assert.equal(fs.existsSync(fresh), true, 'a file written seconds ago survives the grace window');
  assert.equal(fs.readdirSync(directory).filter((name) => name.startsWith('workbench-diagnostics-2026-08-')).length, DIAGNOSTICS_KEEP);
});

test('an explicit keepPath is spared and still counts against the budget', (t) => {
  const root = fixture(t);
  const directory = path.join(root, 'diagnostics');
  const now = Date.now();
  const names = Array.from({ length: 4 }, (_, index) => `workbench-diagnostics-2026-07-0${index + 1}T00-00-00-000Z.zip`);
  const [, , , output] = seed(directory, names, { now, ageMs: HOUR });

  // Pretend the export just wrote `output`; it is older than the grace window
  // here so only keepPath can protect it.
  const removed = sweepDiagnostics(directory, { now, keepPath: output, keep: 2 });

  assert.equal(fs.existsSync(output), true, 'the export that triggered the sweep is kept');
  assert.equal(removed.length, 2);
  assert.equal(fs.readdirSync(directory).length, 2);
});

test('old bundles go even when the count is small', (t) => {
  const root = fixture(t);
  const directory = path.join(root, 'diagnostics');
  const now = Date.now();
  const names = ['workbench-diagnostics-2026-10-01T00-00-00-000Z.zip', 'workbench-diagnostics-2026-12-07T00-00-00-000Z.zip'];
  seed(directory, names, { now, ageMs: 0 });
  // ancient is 40 days old, recent is an hour old.
  const ancient = path.join(directory, names[0]);
  const old = new Date(now - 40 * DAY);
  fs.utimesSync(ancient, old, old);

  sweepDiagnostics(directory, { now });

  assert.equal(fs.existsSync(ancient), false, 'a bundle past the retention age is removed');
  assert.equal(fs.existsSync(path.join(directory, names[1])), true);
});

test('the rotated-log sweep never touches the live log or unrelated files', (t) => {
  const root = fixture(t);
  const directory = path.join(root, 'logs');
  fs.mkdirSync(directory, { recursive: true });
  const now = Date.now();
  const write = (name, ageMs) => {
    const filePath = path.join(directory, name);
    fs.writeFileSync(filePath, name);
    const modified = new Date(now - ageMs);
    fs.utimesSync(filePath, modified, modified);
    return filePath;
  };
  const live = write('workbench-server.jsonl', 90 * DAY);
  const rotated = write('workbench-server.jsonl.1', 90 * DAY);
  const unrelated = write('notes.txt', 90 * DAY);

  sweepRotatedLogs(directory, { now });

  assert.equal(fs.existsSync(live), true, 'the live log is never deleted');
  assert.equal(fs.existsSync(rotated), false, 'an ancient rotated sibling is removed');
  assert.equal(fs.existsSync(unrelated), true, 'unrelated files are left alone');
});

test('a missing directory is a no-op rather than an error', () => {
  assert.deepEqual(sweepDiagnostics(path.join(os.tmpdir(), 'workbench-disk-hygiene-missing-xyz'), {}), []);
  assert.deepEqual(sweepArchives(path.join(os.tmpdir(), 'workbench-disk-hygiene-missing-xyz'), {}), []);
});

test('the sweep is wired into startup and into the diagnostics export', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const server = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  assert.match(server, /sweepWorkbenchDisk\(\)/, 'the server sweeps at startup');
  assert.match(server, /setInterval\(runDiskHygiene,/, 'and repeats the sweep on a timer');
  const exporter = fs.readFileSync(path.join(root, 'scripts', 'export_diagnostics.mjs'), 'utf8');
  assert.match(exporter, /diskHygiene\.sweepManagedDiagnostics\(path\.dirname\(output\), \{ keepPath: output \}\)/,
    'the export keeps the newest bundles without deleting the file it just wrote');
  assert.match(exporter, /diskHygiene\.resolveDiagnosticsDir\(\{ root \}\)/,
    'the bundle lands in the same directory the sweep looks at');
});

// ---- Round 3: one resolver, and only the managed directory is swept ----

const {
  resolveDiagnosticsDir,
  isManagedDiagnosticsDir,
  sweepManagedDiagnostics,
  defaultDirectories,
} = diskHygiene;

function withDiagnosticsEnv(t) {
  const saved = {
    diagnostics: process.env.HASHI_WORKBENCH_DIAGNOSTICS_DIR,
    state: process.env.HASHI_WORKBENCH_STATE_DIR,
  };
  delete process.env.HASHI_WORKBENCH_DIAGNOSTICS_DIR;
  delete process.env.HASHI_WORKBENCH_STATE_DIR;
  t.after(() => {
    for (const [key, value] of [
      ['HASHI_WORKBENCH_DIAGNOSTICS_DIR', saved.diagnostics],
      ['HASHI_WORKBENCH_STATE_DIR', saved.state],
    ]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

test('the sweep, the export and the environment agree on one diagnostics directory', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-diagdirs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  withDiagnosticsEnv(t);

  assert.equal(resolveDiagnosticsDir({ root }), path.join(root, 'diagnostics'));

  process.env.HASHI_WORKBENCH_STATE_DIR = path.join(root, 'state');
  assert.equal(resolveDiagnosticsDir({ root }), path.join(root, 'state', 'diagnostics'));
  assert.equal(defaultDirectories(root).diagnostics, path.join(root, 'state', 'diagnostics'));

  process.env.HASHI_WORKBENCH_DIAGNOSTICS_DIR = path.join(root, 'elsewhere');
  assert.equal(resolveDiagnosticsDir({ root }), path.join(root, 'elsewhere'));
  assert.equal(defaultDirectories(root).diagnostics, path.join(root, 'elsewhere'));
  assert.equal(isManagedDiagnosticsDir(path.join(root, 'elsewhere')), true);
  assert.equal(isManagedDiagnosticsDir(path.join(root, 'state', 'diagnostics')), false);
});

test('a directory a person chose for --out is never swept, the managed one still is', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-diagout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  withDiagnosticsEnv(t);
  process.env.HASHI_WORKBENCH_STATE_DIR = path.join(root, 'state');

  const ancient = (Date.now() - 40 * 24 * 60 * 60 * 1000) / 1000;

  const managed = path.join(root, 'state', 'diagnostics');
  fs.mkdirSync(managed, { recursive: true });
  const staleManaged = path.join(managed, 'workbench-diagnostics-2026-10-01T00-00-00-000Z.zip');
  fs.writeFileSync(staleManaged, 'old managed bundle');
  fs.utimesSync(staleManaged, ancient, ancient);

  const manual = path.join(root, 'team-archive');
  fs.mkdirSync(manual, { recursive: true });
  const handNamed = path.join(manual, 'workbench-diagnostics-team-archive.zip');
  fs.writeFileSync(handNamed, 'a person put this here');
  fs.utimesSync(handNamed, ancient, ancient);

  const skipped = sweepManagedDiagnostics(manual, { keepPath: path.join(manual, 'workbench-diagnostics-2026-12-08T01-00-00-000Z.zip') });
  assert.equal(skipped.skipped, 'not_managed');
  assert.ok(fs.existsSync(handNamed), 'a hand-named archive outside the managed directory must survive');

  sweepManagedDiagnostics(managed, { keepPath: path.join(managed, 'workbench-diagnostics-2026-12-08T01-00-00-000Z.zip') });
  assert.equal(fs.existsSync(staleManaged), false, 'the managed directory still reclaims its own expired bundles');

  // A hand-named archive that happens to sit in the managed directory was not
  // written by the exporter, so it is not ours to delete (round 3).
  const handManaged = path.join(managed, 'workbench-diagnostics-team-archive.zip');
  fs.writeFileSync(handManaged, 'a person put this here');
  fs.utimesSync(handManaged, ancient, ancient);
  sweepManagedDiagnostics(managed, { keepPath: path.join(managed, 'workbench-diagnostics-2026-12-08T02-00-00-000Z.zip') });
  assert.ok(fs.existsSync(handManaged), 'a hand-named archive inside the managed directory survives the sweep');
});
