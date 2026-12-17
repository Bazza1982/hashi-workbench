import test from 'node:test';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { removeStaleBackups, sweepStaleBackups } from './self_update_leftovers.js';

const DAY = 24 * 60 * 60 * 1000;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-leftovers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function makeDir(root, name, marker, ageMs = 0) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marker.txt'), marker);
  if (ageMs) {
    const when = new Date(Date.now() - ageMs);
    fs.utimesSync(dir, when, when);
  }
  return dir;
}

test('the general sweeper leaves superseded rollback assets for the verified updater', async (t) => {
  const root = fixture(t);
  makeDir(root, 'dist.pre-update', 'B');
  makeDir(root, 'dist.pre-update.old', 'A', 3 * DAY);
  makeDir(root, 'node_modules.pre-update', 'B');
  makeDir(root, 'node_modules.pre-update.old-abc-0123456789ab', 'A', 3 * DAY);

  const sweep = await sweepStaleBackups({ repoRoot: root });
  assert.deepEqual(sweep.removed, []);
  const cleanup = await removeStaleBackups({ repoRoot: root, items: [{ name: 'dist.pre-update.old' }] });
  assert.deepEqual(cleanup.removed, []);
  assert.equal(fs.readFileSync(path.join(root, 'dist.pre-update.old', 'marker.txt'), 'utf8'), 'A');
  assert.equal(fs.readFileSync(path.join(root, 'node_modules.pre-update.old-abc-0123456789ab', 'marker.txt'), 'utf8'), 'A');
});

test('the rollback generation is never swept, however old it is', async (t) => {
  const root = fixture(t);
  makeDir(root, 'dist.pre-update', 'A', 400 * DAY);
  makeDir(root, 'node_modules.pre-update', 'A', 400 * DAY);

  await sweepStaleBackups({ repoRoot: root });

  assert.equal(fs.existsSync(path.join(root, 'dist.pre-update', 'marker.txt')), true);
  assert.equal(fs.existsSync(path.join(root, 'node_modules.pre-update', 'marker.txt')), true);
});

test('broken install copies are cleared and never compete with the rollback generation', async (t) => {
  const root = fixture(t);
  makeDir(root, 'dist.failed-2026-09-01T00-00-00-000Z', 'stale', 3 * DAY);
  makeDir(root, 'dist.failed-fresh', 'fresh', 0);
  makeDir(root, 'dist.pre-update', 'A');

  await sweepStaleBackups({ repoRoot: root });

  // `dist.failed*` copies are broken installs, not rollback state: the sweep
  // takes both the old and the fresh one, leaving the verified generation as
  // the only copy on disk.
  assert.equal(fs.existsSync(path.join(root, 'dist.failed-2026-09-01T00-00-00-000Z')), false,
    'an old failed copy is removed');
  assert.equal(fs.existsSync(path.join(root, 'dist.failed-fresh')), false,
    'a recent failed copy is removed as well');
  assert.equal(fs.readFileSync(path.join(root, 'dist.pre-update', 'marker.txt'), 'utf8'), 'A',
    'the verified rollback generation is untouched');
});

// ---- Round 3: the updater inventory is not the sweeper's business ----

test('the sweep never touches the updater inventory under backups/ and rollback/', async (t) => {
  const root = fixture(t);
  const ancient = (Date.now() - 400 * DAY) / 1000;

  const backups = path.join(root, 'backups', 'self-update-2026-01-01');
  const rollback = path.join(root, 'rollback', 'ops');
  fs.mkdirSync(backups, { recursive: true });
  fs.mkdirSync(rollback, { recursive: true });
  const keepTar = path.join(backups, 'dist.pre-update.tar');
  const keepModules = path.join(backups, 'node_modules.pre-update.tar');
  const keepRollback = path.join(rollback, 'rollback.json');
  fs.writeFileSync(keepTar, 'generation-1');
  fs.writeFileSync(keepModules, 'generation-1');
  fs.writeFileSync(keepRollback, '{}');

  // A genuine leftover of the kind the sweeper owns, sitting in the checkout.
  const staleFailed = path.join(root, 'dist.failed-20260101');
  fs.mkdirSync(staleFailed);

  for (const target of [backups, rollback, keepTar, keepModules, keepRollback, staleFailed]) {
    fs.utimesSync(target, ancient, ancient);
  }

  await sweepStaleBackups({ repoRoot: root });

  assert.ok(fs.existsSync(keepTar), 'backups/ holds the updater inventory and must survive');
  assert.ok(fs.existsSync(keepModules), 'backups/ holds the updater inventory and must survive');
  assert.ok(fs.existsSync(keepRollback), 'rollback/ holds the updater inventory and must survive');
  assert.equal(fs.existsSync(staleFailed), false, 'a real stale leftover is still swept');
});

test('the updater preserves the older backup through verification and through health rollback', async (t) => {
  const root = fixture(t);
  const seed = path.join(root, 'seed');
  const remote = path.join(root, 'remote.git');
  const live = path.join(root, 'live');
  const state = path.join(root, 'state');
  const sidecar = fileURLToPath(new URL('../scripts/self_update.mjs', import.meta.url));
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  const run = promisify(execFile);
  const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const assets = ['dist', 'node_modules'];
  const generation = (suffix = '') => assets.map((asset) => (
    fs.readFileSync(path.join(live, asset + suffix, 'release.txt'), 'utf8').trim()
  ));

  fs.mkdirSync(seed);
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'config', 'user.name', 'Workbench test');
  git(seed, 'config', 'user.email', 'test@localhost');
  fs.writeFileSync(path.join(seed, '.gitignore'), '/dist*\n/node_modules*\n/.hashi-*\n/.workbench-*\n');
  fs.writeFileSync(path.join(seed, 'package.json'), JSON.stringify({
    name: 'workbench-fixture', version: '1.0.0', type: 'module', scripts: { build: 'node scripts/build.mjs' },
  }));
  fs.writeFileSync(path.join(seed, 'package-lock.json'), JSON.stringify({
    name: 'workbench-fixture', version: '1.0.0', lockfileVersion: 3, packages: { '': {
      name: 'workbench-fixture', version: '1.0.0',
    } },
  }));
  fs.mkdirSync(path.join(seed, 'scripts'));
  fs.copyFileSync(new URL('../scripts/write_build_identity.mjs', import.meta.url), path.join(seed, 'scripts', 'identity.mjs'));
  fs.writeFileSync(path.join(seed, 'scripts', 'build.mjs'), [
    "import fs from 'node:fs';",
    "const release = fs.readFileSync('release.txt', 'utf8');",
    "for (const dir of ['dist', 'node_modules']) {",
    "  fs.mkdirSync(dir, { recursive: true });",
    "  fs.writeFileSync(dir + '/release.txt', release);",
    "}",
    "fs.writeFileSync('dist/index.html', '<html><body>' + release.repeat(110) + '</body></html>');",
    "fs.writeFileSync('dist/app.js', 'console.log(' + JSON.stringify(release) + ');');",
    "fs.writeFileSync('node_modules/.package-lock.json', JSON.stringify({ release }));",
    "await import('./identity.mjs');",
  ].join('\n'));

  function publish(label) {
    fs.writeFileSync(path.join(seed, 'release.txt'), label);
    git(seed, 'add', '.');
    git(seed, 'commit', '-qm', label);
    git(seed, 'push', '-q', remote, 'main');
    return git(seed, 'rev-parse', 'HEAD');
  }
  const a = publish('A');
  // Exercise a depth-one deployment with the update reachable only via origin/main.
  git(root, 'clone', '-q', '--depth=1', pathToFileURL(remote).href, live);
  assert.equal(git(live, 'rev-parse', '--is-shallow-repository'), 'true');
  await run(process.execPath, ['scripts/build.mjs'], { cwd: live });

  let watchedCommit = '';
  let beforeHealth;
  const listener = createServer((req, res) => {
    try {
      const manifest = read(path.join(live, 'dist', 'workbench-build.json'));
      if (req.url === '/workbench-build.json' && manifest.source_commit === watchedCommit && beforeHealth === undefined) {
        beforeHealth = assets.map((asset) => {
          const older = path.join(live, asset + '.pre-update.old', 'release.txt');
          return fs.existsSync(older) ? fs.readFileSync(older, 'utf8').trim() : null;
        });
      }
      if (req.url === '/api/self-update/status') {
        res.end(JSON.stringify({ ok: true, runtimeSourceCommit: manifest.source_commit, runtimeSourceBranch: 'main' }));
      } else {
        const filename = ({
          '/': 'index.html', '/workbench-build.json': 'workbench-build.json', '/app.js': 'app.js',
        })[req.url];
        if (!filename) { res.writeHead(404).end(); return; }
        res.end(fs.readFileSync(path.join(live, 'dist', filename)));
      }
    } catch {
      res.writeHead(503).end();
    }
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise((resolve) => listener.close(resolve)));

  async function update(from, target, failHealth = false) {
    const disposable = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    await once(disposable, 'spawn');
    watchedCommit = target;
    beforeHealth = undefined;
    try {
      const result = await run(process.execPath, [
        sidecar, '--repo-root', live, '--state-dir', state,
        '--server-pid', String(disposable.pid), '--port', String(listener.address().port),
        '--target', target, '--from', from,
      ], {
        timeout: 34000,
        env: {
          ...process.env, NODE_ENV: 'test', SELF_UPDATE_TEST_CONTEXT: '1',
          SELF_UPDATE_TEST_SUPERVISOR_OK: '1', SELF_UPDATE_TEST_PORT_OK: '1',
          SELF_UPDATE_TEST_SKIP_IDENTITY: '1', SELF_UPDATE_TEST_VERIFY_PROCESS_SKIP: '1',
          SELF_UPDATE_TEST_SKIP_DESKTOP_RUNTIME: '1', SELF_UPDATE_TEST_FAIL: failHealth ? 'restart-verify' : '',
        },
      }).then(() => ({ code: 0 }), (error) => ({ code: error.code, stderr: error.stderr }));
      const progress = read(path.join(state, 'self-update', 'progress.json'));
      assert.equal(result.code, failHealth ? 5 : 0, result.stderr || JSON.stringify(progress));
      return progress;
    } finally {
      disposable.kill();
    }
  }

  const b = publish('B');
  assert.equal((await update(a, b)).verified, true);
  assert.deepEqual(generation('.pre-update'), ['A', 'A']);

  assert.equal(git(live, 'rev-parse', 'HEAD'), b);
  // Exercise the regular shared clone for the following updates and rollback.
  git(live, 'fetch', '-q', '--unshallow', 'origin');
  const c = publish('C');
  assert.equal((await update(b, c)).verified, true);
  assert.deepEqual(beforeHealth, ['A', 'A']);
  assert.deepEqual(generation('.pre-update'), ['B', 'B']);
  assert.deepEqual(generation(), ['C', 'C']);
  for (const asset of assets) assert.ok(!fs.existsSync(path.join(live, asset + '.pre-update.old')));

  const d = publish('D');
  const rollback = await update(c, d, true);
  assert.equal(rollback.phase, 'rolled_back');
  assert.equal(rollback.restoreVerified, true);
  assert.equal(git(live, 'rev-parse', 'HEAD'), c);
  assert.deepEqual(generation(), ['C', 'C']);
  assert.deepEqual(generation('.pre-update.old'), ['B', 'B']);

  assert.equal((await update(c, d)).verified, true);
  assert.deepEqual(beforeHealth, ['B', 'B']);
  assert.deepEqual(generation('.pre-update'), ['C', 'C']);
  for (const asset of assets) assert.ok(!fs.existsSync(path.join(live, asset + '.pre-update.old')));
});
