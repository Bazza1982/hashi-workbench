import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HeaStore } from './hea_store.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const HARNESS = path.join(SERVER_DIR, 'hea_crash_harness.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hea-crash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function env(root, extra = {}) {
  return { ...process.env, HEA_ROOT: root, ...extra };
}

function runHarness(root, extra, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HARNESS], {
      env: env(root, extra), cwd: SERVER_DIR, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const kill = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('exit', (code, signal) => {
      clearTimeout(kill);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

function hardKill(pid) {
  execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
}

function admissions(root) {
  const file = path.join(root, 'gateway-admissions.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).admissions; } catch { return {}; }
}

test('crash after registration recovers and admits exactly one Run', async (t) => {
  const root = fixture(t);
  const registered = await runHarness(root, { HEA_MODE: 'register' });
  assert.equal(registered.code, 0, registered.stderr);
  assert.match(registered.stdout, /REGISTERED/);
  const storeBefore = new HeaStore({ root });
  const jobId = Object.keys(storeBefore.data.jobs)[0];
  assert.equal(storeBefore.job(jobId).state, 'pending');
  assert.equal(storeBefore.cursor('connection1', 'HASHI1'), 10);

  // Abruptly kill the process between durable registration and admission.
  const second = spawn(process.execPath, [HARNESS], {
    env: env(root, { HEA_MODE: 'run', HEA_TEST_CRASH_POINT: 'ready' }), cwd: SERVER_DIR,
  });
  await new Promise((resolve) => {
    second.on('exit', () => resolve());
    setTimeout(() => {
      try { hardKill(second.pid); } catch { /* already exited */ }
      resolve();
    }, 3000);
  });

  // Recovery run: the durable Job must be admitted exactly once.
  const recovered = await runHarness(root, { HEA_MODE: 'run' });
  assert.match(recovered.stdout, /DONE/);
  const store = new HeaStore({ root });
  assert.equal(store.job(jobId).state, 'accepted');
  assert.ok(store.job(jobId).run_id);
  assert.equal(Object.keys(admissions(root)).length, 1);
});

test('crash between admission and accepted record reconciles the original Run', async (t) => {
  const root = fixture(t);
  await runHarness(root, { HEA_MODE: 'register' });
  const jobId = Object.keys(new HeaStore({ root }).data.jobs)[0];

  const crashed = await runHarness(root, {
    HEA_MODE: 'run', HEA_TEST_CRASH_POINT: 'accepted_before_record',
  });
  assert.equal(crashed.code, 97, crashed.stderr);
  assert.match(crashed.stderr, /HEA_TEST_CRASH:accepted_before_record/);
  const admitted = admissions(root);
  assert.equal(Object.keys(admitted).length, 1);
  const originalRunId = Object.values(admitted)[0].run_id;

  const recovered = await runHarness(root, { HEA_MODE: 'run' });
  assert.match(recovered.stdout, /DONE/);
  const store = new HeaStore({ root });
  assert.equal(store.job(jobId).state, 'accepted');
  assert.equal(store.job(jobId).run_id, originalRunId);
  // The recovery must reconcile via the probe and never create a second Run.
  assert.equal(Object.keys(admissions(root)).length, 1);
});

test('crash at admitting (before POST) resubmits safely once', async (t) => {
  const root = fixture(t);
  await runHarness(root, { HEA_MODE: 'register' });
  const jobId = Object.keys(new HeaStore({ root }).data.jobs)[0];

  const crashed = await runHarness(root, {
    HEA_MODE: 'run', HEA_TEST_CRASH_POINT: 'admitting',
  });
  assert.equal(crashed.code, 97, crashed.stderr);
  assert.equal(Object.keys(admissions(root)).length, 0);

  const recovered = await runHarness(root, { HEA_MODE: 'run' });
  assert.match(recovered.stdout, /DONE/);
  const store = new HeaStore({ root });
  assert.equal(store.job(jobId).state, 'accepted');
  assert.equal(Object.keys(admissions(root)).length, 1);
});
