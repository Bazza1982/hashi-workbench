import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function sameDir(a, b) {
  const norm = (value) => {
    let resolved = path.resolve(value);
    try {
      resolved = fs.realpathSync.native(resolved);
    } catch {
      /* keep the resolved path */
    }
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return norm(a) === norm(b);
}

// Enumerate the files a checkout actually contains: everything tracked plus
// untracked-but-not-ignored files. Gitignored local artifacts (node_modules*,
// .package-build, .wb-update-release, dist) therefore never show up as false
// orphans, while a test written but never `git add`ed is still caught.
//
// Trust Git only when it reports THIS directory as its own top level. A packaged
// source tree extracted inside another repository's ignored directory would
// otherwise make `git ls-files` succeed with an empty list (everything there is
// ignored by the outer repo), silently reporting "no unregistered tests".
function gitFileList() {
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (!sameDir(top, ROOT)) {
    throw new Error(`git top level ${top} is not this source root: ${ROOT}`);
  }
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
}

// Fallback for a non-git source tree (packaged tarball): walk instead, skipping
// dependency and build directories by name so local artifacts cannot inflate the
// orphan list.
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const skip = entry.name === '.git'
      || entry.name === 'dist'
      || entry.name === 'dist-electron'
      || entry.name === 'kasumi'
      || entry.name.startsWith('node_modules')
      || entry.name === '.package-build'
      || entry.name === '.wb-update-release';
    if (skip) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(path.relative(ROOT, full).replace(/\\/g, '/'));
  }
  return out;
}

function listCandidateFiles() {
  try {
    return gitFileList();
  } catch {
    return walk(ROOT);
  }
}

function globToRegex(glob) {
  let re = '^';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      re += '.*';
      i += 1;
      if (glob[i + 1] === '/') i += 1;
    } else if (ch === '*') {
      re += '[^/]*';
    } else if ('+?^${}()|[]\\'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  return new RegExp(`${re}$`);
}

// `kasumi/` is a separate npm workspace wired through `npm run test:kasumi`,
// which this guard's path-token parsing cannot see; keep it out of the scan
// exactly as the directory walk did before.
function collectTestFiles() {
  return listCandidateFiles()
    .filter((rel) => !rel.startsWith('kasumi/'))
    .filter((rel) => /\.(test|spec)\.[cm]?js$/.test(rel));
}

test('every JavaScript test file is wired into package.json, ci_suites.json, or a workflow (no orphans)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const suites = JSON.parse(fs.readFileSync(path.join(ROOT, '.github', 'ci_suites.json'), 'utf8'));
  const wfDir = path.join(ROOT, '.github', 'workflows');
  const workflowTexts = fs.readdirSync(wfDir).map((name) => fs.readFileSync(path.join(wfDir, name), 'utf8'));

  const patterns = [];
  for (const cmd of Object.values(pkg.scripts || {})) {
    for (const tok of cmd.split(/\s+/)) {
      const clean = tok.replace(/^['"]|['"]$/g, '');
      if (clean.includes('.test.') || clean.includes('.spec.') || clean.startsWith('tests/')) {
        patterns.push(globToRegex(clean));
      }
    }
  }
  for (const suite of Object.values(suites)) {
    for (const item of suite.tests || []) patterns.push(globToRegex(item));
  }
  for (const text of workflowTexts) {
    for (const m of text.matchAll(/(?:src|server|shared|electron|scripts|tests)\/[a-zA-Z0-9_.*\/-]+\.[cm]?js/g)) {
      patterns.push(globToRegex(m[0]));
    }
  }

  // Playwright demo spec is wired via playwright.demo.config.js (test:e2e:demo)
  const playwrightSpecs = new Set(['tests/demo-e2e/demo.spec.js']);
  const orphans = collectTestFiles().filter((rel) => {
    if (playwrightSpecs.has(rel)) return false;
    return !patterns.some((re) => re.test(rel));
  });

  assert.deepEqual(orphans, [], `orphan test files not wired to any CI suite or npm script: ${orphans.join(', ')}`);
});


// A packaged source tree (no .git of its own) must still be scanned when it is
// extracted inside another repository's ignored directory. There `git ls-files`
// succeeds with an empty list, so the guard would report "no unregistered tests"
// unless it first confirms Git's top level is this very directory.
const GUARD_SOURCE = fileURLToPath(import.meta.url);

function buildSourcePackage(dir) {
  fs.mkdirSync(path.join(dir, 'tests', 'guards'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', scripts: {} }, null, 2));
  fs.writeFileSync(path.join(dir, '.github', 'ci_suites.json'), '{}');
  fs.writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'name: ci\n');
  fs.copyFileSync(GUARD_SOURCE, path.join(dir, 'tests', 'guards', 'test_suite_hygiene.test.mjs'));
  fs.writeFileSync(path.join(dir, 'src', 'orphanProbe.test.js'), "import test from 'node:test';\ntest('probe', () => {});\n");
}

function runGuard(cwd) {
  // `node --test` exports NODE_TEST_CONTEXT to child processes; passing it on
  // makes the nested run report through this runner instead of exiting with the
  // orphan result, so strip it for an independent exit code.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // The fixture copies this file, so the nested run would otherwise build its own
  // fixture forever. The flag makes the copied copy skip this scenario.
  env.WB_GUARD_FIXTURE = '1';
  return spawnSync(process.execPath, ['--test', 'tests/guards/test_suite_hygiene.test.mjs'], {
    cwd,
    encoding: 'utf8',
    env,
  });
}

test('a source package inside another repository is still scanned for orphans', {
  skip: process.env.WB_GUARD_FIXTURE === '1' ? 'inside the fixture copy' : false,
}, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-guard-'));
  try {
    const standalone = path.join(base, 'standalone');
    buildSourcePackage(standalone);
    const standaloneRun = runGuard(standalone);
    assert.notEqual(standaloneRun.status, 0, 'standalone source package must report the orphan');
    assert.match(`${standaloneRun.stdout}${standaloneRun.stderr}`, /orphan test files/i);

    const outer = path.join(base, 'outer');
    fs.mkdirSync(outer, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: outer, stdio: 'ignore' });
    fs.writeFileSync(path.join(outer, '.gitignore'), '.package-build/\n');
    const packaged = path.join(outer, '.package-build', 'source');
    buildSourcePackage(packaged);
    const packagedRun = runGuard(packaged);
    assert.notEqual(packagedRun.status, 0, 'source package inside an outer repository must still report the orphan');
    assert.match(`${packagedRun.stdout}${packagedRun.stderr}`, /orphan test files/i);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
