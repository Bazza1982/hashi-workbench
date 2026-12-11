import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { createLocalWorkbenchRequestGuard } from '../server/local_workbench_request.js';
import {
  classifyGateFile,
  createSelfUpdateRouter,
  gatePermitsAssetMutation,
} from '../server/self_update_routes.js';
import { WORKBENCH_UI_TEXT } from '../src/features/workbench-shell/workbenchText.js';

const WORKBENCH_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WRITE_BUILD_IDENTITY = path.join(WORKBENCH_ROOT, 'scripts', 'write_build_identity.mjs');

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function runWriteBuildIdentity(uiDir) {
  return execFileSync(process.execPath, [WRITE_BUILD_IDENTITY], {
    cwd: WORKBENCH_ROOT,
    env: { ...process.env, HASHI_WORKBENCH_UI_DIR: uiDir },
    encoding: 'utf8',
    windowsHide: true,
  });
}

test('build identity manifest detects missing/drifted dist/workbench-build.json and recovers cleanly', (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-build-id-'));
  t.after(() => fs.rmSync(distDir, { recursive: true, force: true }));

  // Missing index.html fails honestly
  assert.throws(() => runWriteBuildIdentity(distDir), /index\.html is missing/i);

  // Valid dist produces matching workbench-build.json
  const indexHtml = '<!doctype html><html><body><div id="root"></div></body></html>\n';
  fs.writeFileSync(path.join(distDir, 'index.html'), indexHtml, 'utf8');
  const firstOut = JSON.parse(runWriteBuildIdentity(distDir));
  assert.equal(firstOut.ok, true);
  assert.match(firstOut.source_commit, /^[0-9a-f]{40}$/);

  const manifestPath = path.join(distDir, 'workbench-build.json');
  const manifest1 = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest1.index_sha256, sha256(Buffer.from(indexHtml, 'utf8')));

  // Simulate drift: index.html mutated without updating manifest
  const driftedHtml = '<!doctype html><html><body><div id="root">v2</div></body></html>\n';
  fs.writeFileSync(path.join(distDir, 'index.html'), driftedHtml, 'utf8');
  assert.notEqual(sha256(fs.readFileSync(path.join(distDir, 'index.html'))), manifest1.index_sha256);

  // Deleting manifest and regenerating recovers cleanly without lockup
  fs.rmSync(manifestPath, { force: true });
  assert.equal(fs.existsSync(manifestPath), false);
  runWriteBuildIdentity(distDir);
  const manifest2 = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest2.index_sha256, sha256(Buffer.from(driftedHtml, 'utf8')));
});

test('recovery_required state is surfaced honestly and recovers without permanent lockup', async (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-rec-repo-'));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-rec-state-'));
  t.after(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
  });

  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'ok\n', 'utf8');
  git('add', '.');
  git('commit', '-q', '-m', 'init');

  const releaseDir = path.join(repo, '.wb-update-release');
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '.wb-update-release/\n', 'utf8');
  const gatePath = path.join(releaseDir, 'gate.json');

  // Seed recovery_required gate state
  fs.writeFileSync(gatePath, JSON.stringify({
    schema_version: 1,
    state: 'recovery_required',
    updated_at_utc: new Date().toISOString(),
  }), 'utf8');
  assert.equal(classifyGateFile(repo).state, 'recovery_required');
  assert.equal(gatePermitsAssetMutation('recovery_required'), false);

  const app = express();
  app.use('/api', createLocalWorkbenchRequestGuard());
  app.use('/api/self-update', express.json({ limit: '16kb' }),
    createSelfUpdateRouter({ repoRoot: repo, stateDir: state, tightenStateAcl: () => true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${server.address().port}/api/self-update`;

  const lockedStatus = await (await fetch(`${base}/status`)).json();
  assert.equal(lockedStatus.ok, true);
  assert.equal(lockedStatus.gate?.state, 'recovery_required');

  // Once recovered back to ready, gate permits mutation and status recovers cleanly without permanent lockup
  fs.writeFileSync(gatePath, JSON.stringify({
    schema_version: 1,
    state: 'ready',
    updated_at_utc: new Date().toISOString(),
  }), 'utf8');
  assert.equal(classifyGateFile(repo).state, 'ready');
  assert.equal(gatePermitsAssetMutation('ready'), true);
  const recoveredStatus = await (await fetch(`${base}/status`)).json();
  assert.equal(recoveredStatus.ok, true);
  assert.equal(recoveredStatus.gate?.state, 'ready');
});

test('user-facing Workbench UI text never leaks internal dev branch names', () => {
  const internalBranchLeak = /\b(?:chore|fix|feat|hotfix|refactor)\/[a-z0-9._-]+/i;
  for (const [locale, table] of Object.entries(WORKBENCH_UI_TEXT)) {
    for (const [key, value] of Object.entries(table)) {
      if (typeof value !== 'string') continue;
      assert.doesNotMatch(value, internalBranchLeak, `dev branch leak in WORKBENCH_UI_TEXT.${locale}.${key}`);
    }
  }
});
