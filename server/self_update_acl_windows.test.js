// Real-Windows ACL probe for the self-update state hardening (P1-04 / P2).
//
// Exercises the PRODUCTION tightenStateAcl against a temporary state tree
// with pre-existing files, a subdirectory and explicit Users/Everyone
// grants, then verifies inheritance for files created afterwards, the PAT
// write/read round trip, and the fail-closed path. Skipped on non-Windows
// platforms (the hardening itself is Windows-only).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveSelfUpdatePaths, tightenStateAcl } from './self_update_routes.js';

const IS_WINDOWS = process.platform === 'win32';
const probeOptions = IS_WINDOWS ? {} : { skip: 'real Windows ACL probe requires win32' };

function icacls(target, ...args) {
  return execFileSync('icacls.exe', [target, ...args], { encoding: 'utf8', windowsHide: true });
}

function currentAccountSid() {
  return execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  ], { encoding: 'utf8', windowsHide: true }).trim();
}

function currentAccountName() {
  return execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    '[System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
  ], { encoding: 'utf8', windowsHide: true }).trim();
}

function regexEscape(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

// icacls prints a *SID grant as the resolved account name, so accept either
// form in the listings.
function accountPattern(sid, name) {
  return `(?:${regexEscape(sid)}|${regexEscape(name)})`;
}

function newStateTree(base) {
  const stateDir = path.join(base, 'state');
  const paths = resolveSelfUpdatePaths({ repoRoot: base, stateDir });
  fs.mkdirSync(paths.dir, { recursive: true });
  const nested = path.join(paths.dir, 'nested');
  fs.mkdirSync(nested);
  fs.writeFileSync(paths.configPath, JSON.stringify({
    token: 'probe_pat_12345678', remote: 'origin', branch: 'main',
  }));
  fs.writeFileSync(path.join(paths.dir, 'progress.json'), JSON.stringify({ phase: 'done' }));
  fs.writeFileSync(path.join(nested, 'nested.txt'), 'nested');
  return { paths, nested };
}

test('real Windows ACL: existing files and subdirectories are tightened, explicit Users/Everyone grants removed', probeOptions, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-su-acl-probe-'));
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* leave */ } });
  const { paths, nested } = newStateTree(base);
  // Deliberately plant explicit (non-inherited) Users/Everyone grants: they
  // survive /inheritance:r alone and must be removed explicitly.
  icacls(paths.dir, '/grant', 'Users:(OI)(CI)F', '/Q');
  icacls(paths.dir, '/grant', 'Everyone:R', '/Q');
  icacls(paths.dir, '/grant', 'Authenticated Users:R', '/Q');
  icacls(nested, '/grant', 'Everyone:R', '/Q');
  icacls(paths.configPath, '/grant', 'Users:F', '/Q');

  const ok = await tightenStateAcl(paths);
  assert.equal(ok, true);
  const sid = currentAccountSid();
  assert.match(sid, /^S-1-\d[\d-]*$/u, 'probe must obtain a real account SID');
  const ownerPattern = accountPattern(sid, currentAccountName());

  for (const target of [paths.dir, nested]) {
    const listing = icacls(target);
    assert.match(listing, /BUILTIN\\Administrators:\(OI\)\(CI\)\(F\)/u, `Administrators entry on ${target}`);
    assert.match(listing, /NT AUTHORITY\\SYSTEM:\(OI\)\(CI\)\(F\)/u, `SYSTEM entry on ${target}`);
    assert.match(listing, new RegExp(`${ownerPattern}:\\(OI\\)\\(CI\\)\\(F\\)`, 'u'), `running-account entry on ${target}`);
    assert.doesNotMatch(listing, /Users:/u, `no Users grants on ${target}`);
    assert.doesNotMatch(listing, /Everyone:/u, `no Everyone grants on ${target}`);
    assert.doesNotMatch(listing, /Authenticated Users:/u, `no Authenticated Users grants on ${target}`);
  }
  for (const target of [paths.configPath, path.join(paths.dir, 'progress.json'), path.join(nested, 'nested.txt')]) {
    const listing = icacls(target);
    assert.match(listing, /BUILTIN\\Administrators:\(F\)/u, `Administrators file entry on ${target}`);
    assert.match(listing, /NT AUTHORITY\\SYSTEM:\(F\)/u, `SYSTEM file entry on ${target}`);
    assert.match(listing, new RegExp(`${ownerPattern}:\\(F\\)`, 'u'), `running-account file entry on ${target}`);
    assert.doesNotMatch(listing, /Users:/u, `no Users grants on ${target}`);
    assert.doesNotMatch(listing, /Everyone:/u, `no Everyone grants on ${target}`);
    assert.doesNotMatch(listing, /Authenticated Users:/u, `no Authenticated Users grants on ${target}`);
  }
});

test('real Windows ACL: new files inherit the restricted ACL and the PAT round-trips', probeOptions, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-su-acl-probe-'));
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* leave */ } });
  const { paths } = newStateTree(base);
  icacls(paths.dir, '/grant', 'Everyone:(OI)(CI)R', '/Q');

  const ok = await tightenStateAcl(paths);
  assert.equal(ok, true);
  const ownerPattern = accountPattern(currentAccountSid(), currentAccountName());

  // Files created AFTER tightening inherit the directory's (OI)(CI) entries
  // and nothing else.
  const fresh = path.join(paths.dir, 'fresh.txt');
  fs.writeFileSync(fresh, 'new');
  const freshListing = icacls(fresh);
  assert.match(freshListing, /BUILTIN\\Administrators:\(I\)\(F\)/u, 'inherited Administrators entry');
  assert.match(freshListing, /NT AUTHORITY\\SYSTEM:\(I\)\(F\)/u, 'inherited SYSTEM entry');
  assert.match(freshListing, new RegExp(`${ownerPattern}:\\(I\\)\\(F\\)`, 'u'), 'inherited running-account entry');
  assert.doesNotMatch(freshListing, /Users:/u, 'no inherited Users grant');
  assert.doesNotMatch(freshListing, /Everyone:/u, 'no inherited Everyone grant');

  // PAT write and re-read after the ACL changed (the NPWB2 EPERM regression).
  const first = JSON.parse(fs.readFileSync(paths.configPath, 'utf8')).token;
  assert.equal(first, 'probe_pat_12345678');
  fs.writeFileSync(paths.configPath, JSON.stringify({ token: 'probe_pat_87654321' }));
  const second = JSON.parse(fs.readFileSync(paths.configPath, 'utf8')).token;
  assert.equal(second, 'probe_pat_87654321');
});

test('real Windows ACL: a structural failure is reported, never as success', probeOptions, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-su-acl-probe-'));
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* leave */ } });
  // The state "directory" is a plain FILE: every real step (mkdir + icacls)
  // fails. tightenStateAcl must fail closed instead of claiming success.
  const blocker = path.join(base, 'blocker.txt');
  fs.writeFileSync(blocker, 'x');
  const paths = resolveSelfUpdatePaths({ repoRoot: base, stateDir: path.join(blocker, 'impossible') });
  const ok = await tightenStateAcl(paths);
  assert.equal(ok, false);
});

test('real Windows ACL: batch processing time is bounded (P2 measurement)', probeOptions, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-su-acl-probe-'));
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* leave */ } });
  const { paths } = newStateTree(base);
  // ~65 targets (dirs + files) - deliberately larger than any real state
  // tree, to exercise the per-target loop.
  for (let d = 0; d < 5; d += 1) {
    const sub = path.join(paths.dir, `batch-${d}`);
    fs.mkdirSync(sub);
    for (let f = 0; f < 10; f += 1) fs.writeFileSync(path.join(sub, `f-${f}.json`), '{}');
  }
  const started = performance.now();
  const ok = await tightenStateAcl(paths);
  const elapsedMs = performance.now() - started;
  assert.equal(ok, true);
  t.diagnostic(`tightened 64 targets in ${Math.round(elapsedMs)} ms`);
  // Each icacls call has its own 30s timeout; a batch this size must stay
  // far below that in normal conditions. Optimize the loop only if real
  // measurements approach the bound.
  assert.ok(elapsedMs < 10000, `ACL batch took ${Math.round(elapsedMs)} ms; consider batching icacls invocations`);
});
