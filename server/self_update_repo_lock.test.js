import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  acquireRepoLock, isPidAlive, readRepoLock, releaseRepoLock, repoIdentity, repoLockPath,
} from './self_update_repo_lock.js';

function tmpRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-repo-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function deadPid() {
  // A child that has already exited: its pid is guaranteed not to be running
  // (and cannot be reused before this test finishes in any realistic way).
  const child = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  return Number(child.pid);
}

function writeLock(root, record) {
  fs.mkdirSync(path.join(root, '.wb-update-release'), { recursive: true });
  fs.writeFileSync(repoLockPath(root), typeof record === 'string' ? record : JSON.stringify(record), 'utf8');
}

test('the lock lives in the checkout and records the owner identity', (t) => {
  const root = tmpRoot(t);
  assert.equal(repoLockPath(root), path.join(root, '.wb-update-release', 'sidecar.lock.json'));
  assert.equal(repoIdentity(root), repoIdentity(`${root}${path.sep}`), 'identity ignores a trailing separator');

  const acquired = acquireRepoLock({ repoRoot: root, pid: process.pid, instance: 'test-instance' });
  assert.equal(acquired.ok, true);
  const record = JSON.parse(fs.readFileSync(repoLockPath(root), 'utf8'));
  assert.equal(record.schema_version, 1);
  assert.equal(record.pid, process.pid);
  assert.equal(record.instance, 'test-instance');
  assert.equal(readRepoLock(root).live, true);

  releaseRepoLock({ repoRoot: root });
  assert.equal(fs.existsSync(repoLockPath(root)), false);
  assert.equal(readRepoLock(root).record, null);
});

test('a live holder is never displaced and never reported as stale', (t) => {
  const root = tmpRoot(t);
  writeLock(root, { schema_version: 1, pid: process.pid, instance: 'other', started_at: 'x' });
  const holders = [];
  const attempted = acquireRepoLock({
    repoRoot: root,
    pid: 1, // a different owner
    instance: 'cleanup',
    onHolderActive: (holder) => holders.push(holder),
  });
  assert.equal(attempted.ok, false);
  assert.equal(attempted.reason, 'held');
  assert.equal(attempted.holder.pid, process.pid);
  assert.equal(holders.length, 1, 'the live holder is reported for diagnostics');
  assert.equal(JSON.parse(fs.readFileSync(repoLockPath(root), 'utf8')).instance, 'other',
    'a live claim is never overwritten');
});

test('a stale claim (dead pid) is stolen, an unreadable one too', (t) => {
  const root = tmpRoot(t);
  const dead = deadPid();
  assert.equal(isPidAlive(dead), false);
  writeLock(root, { schema_version: 1, pid: dead, instance: 'crashed', started_at: 'x' });
  const stolen = acquireRepoLock({ repoRoot: root, pid: process.pid, instance: 'next' });
  assert.equal(stolen.ok, true);
  assert.equal(readRepoLock(root).record.instance, 'next');

  releaseRepoLock({ repoRoot: root });
  writeLock(root, 'not json at all');
  assert.equal(readRepoLock(root).record, null);
  assert.equal(readRepoLock(root).live, false);
  assert.equal(acquireRepoLock({ repoRoot: root, pid: process.pid, instance: 'after-garbage' }).ok, true);
});

test('release never removes a claim that belongs to someone else', (t) => {
  const root = tmpRoot(t);
  const dead = deadPid();
  writeLock(root, { schema_version: 1, pid: dead, instance: 'survivor', started_at: 'x' });
  releaseRepoLock({ repoRoot: root, pid: process.pid });
  assert.equal(fs.existsSync(repoLockPath(root)), true, 'a non-owner release is a no-op');
  assert.equal(JSON.parse(fs.readFileSync(repoLockPath(root), 'utf8')).instance, 'survivor');
});
