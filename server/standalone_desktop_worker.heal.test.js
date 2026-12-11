import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StandaloneDesktopWorker, desktopPayloadFault, readDesktopPayloadStamp,
  prepareDesktopPayload, publishedRuntimeFault, publishedRuntimeTreeAsync,
  runtimeTreeFault } from './standalone_desktop_worker.js';
import { persistPayloadForLiveTree, liveTreeFor } from '../scripts/desktop_payload_handover.mjs';
import { STAGING_OWNER_FILE, STAGING_PREFIX } from '../scripts/desktop_runtime_install_policy.mjs';
import { acquireRepoLock, releaseRepoLock, repoIdentity } from './self_update_repo_lock.js';

// Post-self-update recovery (card bc596c80). The deployment's digest is not the
// staging clone's digest, so the protected generation installed during the
// build can be absent for the tree that is actually live. The worker must
// reinstall it once, and never act as if a failure were an ordinary request
// error without a reason.

function makePaths() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-heal-'));
  const source = path.join(root, 'standalone_desktop');
  const built = path.join(root, 'desktop-runtime');
  fs.mkdirSync(source); fs.mkdirSync(built);
  fs.writeFileSync(path.join(source, 'worker.py'), 'print("worker")\n');
  fs.writeFileSync(path.join(built, 'host.exe'), 'host');
  return { root, source, built };
}

function withProgramData(programData, body) {
  const previous = process.env.ProgramData;
  process.env.ProgramData = programData;
  return Promise.resolve().then(body).finally(() => {
    if (previous === undefined) delete process.env.ProgramData;
    else process.env.ProgramData = previous;
  });
}

test('an elevated worker reinstalls a missing protected generation exactly once per digest', async () => {
  const { root, source, built } = makePaths();
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  let installs = 0;
  let present = false;
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: 'a'.repeat(32) },
        systemCheck: async () => true,
        checkProtected: async () => {
          if (!present) throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' });
        },
        installRuntime: async () => { installs += 1; present = true; return { ok: true, reason: '', exit_code: 0, stderr: '' }; },
      });
      const runtime = await worker.runtime();
      assert.equal(installs, 1, 'the missing generation is installed once');
      assert.ok(runtime.system);
      assert.ok(runtime.host.endsWith(path.join('host.exe')), 'the verified protected host is used');
      // A second request reuses the verified generation: no 30 MB reinstall.
      await worker.runtime();
      assert.equal(installs, 1, 'a verified generation is never reinstalled');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

test('a failed self-heal reports a diagnosable 503 and does not retry in-process', async () => {
  const { root, source, built } = makePaths();
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  let installs = 0;
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: 'b'.repeat(32) },
        systemCheck: async () => true,
        checkProtected: async () => { throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' }); },
        installRuntime: async () => {
          installs += 1;
          return { ok: false, reason: 'installer_failed', exit_code: 10, stderr: 'requires an administrator' };
        },
      });
      await assert.rejects(worker.runtime(), (error) => {
        assert.equal(error.code, 'desktop_runtime_unavailable');
        assert.equal(error.status, 503);
        assert.equal(error.detail.digest, 'b'.repeat(32));
        assert.equal(error.detail.fault, 'directory_missing');
        assert.equal(error.detail.exit_code, 10);
        assert.match(error.detail.stderr, /administrator/);
        return true;
      });
      // The bound must not swallow the cause: a later request still reports the
      // first attempt's digest, exit code and stderr instead of only saying
      // that an attempt already happened.
      await assert.rejects(worker.runtime(), (error) => {
        assert.equal(error.detail?.already_attempted, true);
        assert.equal(error.detail?.installed, false);
        assert.equal(error.detail?.exit_code, 10);
        assert.match(error.detail?.stderr, /administrator/);
        return true;
      });
      assert.equal(installs, 1, 'one bounded attempt per digest per process');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

test('a generation that verifies after install is used without a second heal', async () => {
  const { root, source, built } = makePaths();
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  let checks = 0;
  let installs = 0;
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: 'c'.repeat(32) },
        systemCheck: async () => true,
        checkProtected: async () => { checks += 1; if (checks === 1) throw new Error('missing'); },
        installRuntime: async () => { installs += 1; return { ok: true }; },
      });
      await worker.runtime();
      assert.equal(installs, 1);
      assert.equal(checks, 2, 'the install is followed by the real protected verification');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

test('an install that still fails the protected verification is a failure, not a heal', async () => {
  const { root, source, built } = makePaths();
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  let checks = 0;
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: 'f'.repeat(32) },
        systemCheck: async () => true,
        // The uninstallable fault is gone (a generation exists) but its ACL is
        // still wrong: the install exits 0 and the generation is still unusable.
        checkProtected: async () => { checks += 1; throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' }); },
        installRuntime: async () => ({ ok: true, reason: '', exit_code: 0, stderr: '' }),
      });
      await assert.rejects(worker.runtime(), (error) => {
        assert.equal(error.code, 'desktop_runtime_unavailable');
        assert.equal(error.detail?.installed, false, 'an unverified generation is never reported as installed');
        assert.equal(error.detail?.reason, 'acl_verification_failed_after_install');
        assert.equal(error.detail?.fault, 'directory_missing');
        return true;
      });
      assert.equal(checks, 2, 'the generation is checked again after the install');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

test('a BOM-prefixed ready marker is read as a marker, not as unreadable', async () => {
  const fs2 = await import('node:fs');
  const base = fs2.mkdtempSync(path.join(os.tmpdir(), 'wb-marker-'));
  try {
    fs2.writeFileSync(path.join(base, 'ready.json'), '\uFEFF{"source":"' + 'd'.repeat(32) + '"}', 'utf8');
    const { protectedRuntimeFault } = await import('./standalone_desktop_worker.js');
    assert.notEqual(protectedRuntimeFault(base, 'd'.repeat(32)), 'marker_unreadable');
    assert.equal(protectedRuntimeFault(base, 'e'.repeat(32)), 'marker_mismatch');
  } finally { fs2.rmSync(base, { recursive: true, force: true }); }
});

test('concurrent requests share one protected install instead of racing the installer', async () => {
  const { root, source, built } = makePaths();
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  let installs = 0;
  let present = false;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: '1'.repeat(32) },
        systemCheck: async () => true,
        checkProtected: async () => {
          if (!present) throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' });
        },
        installRuntime: async () => {
          installs += 1;
          await gate;
          present = true;
          return { ok: true, reason: '', exit_code: 0, stderr: '' };
        },
      });
      // Two requests arrive while the first install is still running: toggling
      // the desktop setting advances the installation generation, so the
      // request coalescing in RemoteDesktopInstallation.prepare does not join
      // them, and both reach the worker.
      const first = worker.runtime();
      const second = worker.runtime();
      release();
      const runtime = await Promise.all([first, second]);
      assert.equal(installs, 1, 'one installer run for two concurrent requests');
      assert.ok(runtime.every((entry) => entry.host.endsWith('host.exe')));
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

test('concurrent requests on a failing install share one attempt and the same diagnosis', async () => {
  const { root, source, built } = makePaths();
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  let installs = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: '2'.repeat(32) },
        systemCheck: async () => true,
        checkProtected: async () => { throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' }); },
        installRuntime: async () => {
          installs += 1;
          await gate;
          return { ok: false, reason: 'installer_failed', exit_code: 10, stderr: 'directory in use' };
        },
      });
      const first = worker.runtime();
      const second = worker.runtime();
      release();
      const settled = await Promise.allSettled([first, second]);
      assert.equal(installs, 1, 'a shared attempt is never doubled');
      for (const entry of settled) {
        assert.equal(entry.status, 'rejected');
        assert.equal(entry.reason.detail.exit_code, 10);
        assert.match(entry.reason.detail.stderr, /directory in use/);
      }
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Round 4
// ---------------------------------------------------------------------------

// A protected check that was already in flight when a heal completed resolves
// after it. Its failure describes the directory as it was BEFORE the install,
// so it must not start a second install of a generation that now verifies.
test('a verification receipt that arrives after a completed heal does not install again', async () => {
  const { root, source, built } = makePaths();
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  let installs = 0;
  let checks = 0;
  let present = false;
  let release;
  const lateGate = new Promise((resolve) => { release = resolve; });
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: '3'.repeat(32) },
        systemCheck: async () => true,
        checkProtected: async () => {
          checks += 1;
          // The second check belongs to a request that read the directory
          // before the heal and only resolves after the heal has finished: its
          // failure describes a state that no longer exists.
          if (checks === 2) {
            await lateGate;
            throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' });
          }
          if (present) return;
          throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' });
        },
        installRuntime: async () => { installs += 1; present = true; return { ok: true, exit_code: 0, stderr: '' }; },
      });
      const first = worker.runtime();
      const second = worker.runtime();
      await first;
      release();
      await second;
      assert.equal(installs, 1, 'one generation, one install - a late failure is a stale conclusion');
      assert.ok(checks >= 3, 'the late receipt still had to be answered');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

// A generation the previous updater published. Every part the official
// installer writes can be left out, so a test can reproduce a directory that
// LOOKS like a generation and is not one.
function publishedGeneration(programData, { pillow = true, av = true, dll = true, marker = true,
  digest = 'e'.repeat(32), python = 'python' } = {}) {
  const dir = path.join(programData, 'HASHIWorkbenchStandalone', digest);
  const pythonDir = path.join(dir, 'python-3.14.10');
  const site = path.join(pythonDir, 'Lib', 'site-packages');
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(pythonDir, 'python.exe'), python);
  fs.writeFileSync(path.join(pythonDir, 'python314._pth'), '.\n');
  if (dll) fs.writeFileSync(path.join(pythonDir, 'python314.dll'), 'dll');
  if (av) fs.mkdirSync(path.join(site, 'av-16.1.0.dist-info'));
  if (pillow) fs.mkdirSync(path.join(site, 'pillow-13.0.0.dist-info'));
  fs.writeFileSync(path.join(dir, 'host.exe'), 'published-host');
  if (marker) fs.writeFileSync(path.join(dir, 'ready.json'), `{"source":"${digest}"}`);
  return dir;
}

// The first upgrade after a release whose updater never persisted a payload runs
// no payload preparation at all: staging is gone, the live payload has no stamp
// and may not even exist. What such a deployment DOES have is the generations
// that release published. Assembling the payload from one of those (plus this
// deployment's own host.cs) is what makes the first upgrade self-heal instead
// of answering `runtime_payload_unavailable` until someone installs by hand.
test('the first upgrade without a carried payload heals from a published generation', async () => {
  const { root, source, built } = makePaths();
  fs.writeFileSync(path.join(source, 'host.cs'), 'static class Host {}\n');
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  const generation = publishedGeneration(programData);
  const compiled = [];
  let installs = 0;
  let present = false;
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: '4'.repeat(32) },
        systemCheck: async () => true,
        // A temp directory is not an ACL-protected generation; the protected
        // path check itself is covered by its own tests.
        verifyPublished: () => true,
        compile: ({ sourceDir, output }) => {
          compiled.push(sourceDir);
          fs.writeFileSync(path.join(output, 'host.exe'), 'live-host');
        },
        checkProtected: async () => {
          if (!present) throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' });
        },
        // Mirrors the official installer's own contract: no verifiable payload,
        // no install.
        installRuntime: async ({ source: installSource, built: installBuilt, digest: installDigest }) => {
          installs += 1;
          const fault = desktopPayloadFault(installBuilt, installDigest, installSource);
          if (fault) return { ok: false, reason: fault, exit_code: null, stderr: '' };
          present = true;
          return { ok: true, exit_code: 0, stderr: '' };
        },
      });
      await worker.runtime();
      assert.equal(installs, 1);
      assert.deepEqual(compiled, [source], 'the supervisor is compiled from this deployment, never borrowed');
      assert.equal(fs.readFileSync(path.join(built, 'python-3.14.10', 'python.exe'), 'utf8'), 'python',
        'the runtime tree comes from the generation the previous release published');
      const stamp = readDesktopPayloadStamp(built);
      assert.equal(stamp.digest, '4'.repeat(32), 'the payload is stamped for the live digest');
      assert.equal(stamp.provenance, 'published');
      assert.notEqual(generation, built);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

// The fallback is evidence-based, never optimistic: with no staging payload, no
// live payload and no matching generation, nothing is invented and no stamp is
// written to make an empty directory look installable.
test('a deployment with no payload anywhere is reported, not invented', async () => {
  const { root, source, built } = makePaths();
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  let installs = 0;
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: '5'.repeat(32) },
        systemCheck: async () => true,
        compile: () => { throw new Error('nothing to compile from'); },
        checkProtected: async () => { throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' }); },
        installRuntime: async ({ source: installSource, built: installBuilt, digest: installDigest }) => {
          installs += 1;
          const fault = desktopPayloadFault(installBuilt, installDigest, installSource);
          if (fault) return { ok: false, reason: fault, exit_code: null, stderr: '' };
          return { ok: true, exit_code: 0, stderr: '' };
        },
      });
      await assert.rejects(worker.runtime(), (error) => {
        assert.equal(error.code, 'desktop_runtime_unavailable');
        assert.equal(error.detail?.reason, 'runtime_payload_incomplete');
        return true;
      });
      assert.equal(installs, 1);
      assert.equal(readDesktopPayloadStamp(built), null, 'no stamp is written for a payload that was never assembled');
      assert.equal(fs.existsSync(path.join(built, 'python-3.14.10')), false);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

// A generation from another runtime version is not an installer input: the
// digest attests to python-3.14.10 + pillow-13.0.0, so only a tree that carries
// that distribution may stand in for the payload.
test('a published generation from another runtime version is never borrowed', async () => {
  const { root, source, built } = makePaths();
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  publishedGeneration(programData, { pillow: false, digest: 'd'.repeat(32) });
  publishedGeneration(programData, { av: false });
  const compiled = [];
  try {
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: '6'.repeat(32) },
        systemCheck: async () => true,
        verifyPublished: () => true,
        compile: ({ output }) => { compiled.push(output); fs.writeFileSync(path.join(output, 'host.exe'), 'live-host'); },
        checkProtected: async () => { throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' }); },
        installRuntime: async ({ source: installSource, built: installBuilt, digest: installDigest }) => {
          const fault = desktopPayloadFault(installBuilt, installDigest, installSource);
          return fault ? { ok: false, reason: fault, exit_code: null, stderr: '' } : { ok: true, exit_code: 0, stderr: '' };
        },
      });
      await assert.rejects(worker.runtime(), (error) => {
        assert.equal(error.detail?.reason, 'runtime_payload_incomplete');
        return true;
      });
      assert.deepEqual(compiled, [], 'a foreign runtime tree never reaches the compiler');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

// Round 5: a directory under HASHIWorkbenchStandalone is not automatically a
// usable generation. It has to carry its own readiness marker, the files the
// official installer writes (including the interpreter library, not just the
// launcher) and still pass the protected path check - otherwise a broken tree
// would be stamped into a payload that installs and then cannot start.
test('a published generation that lost its interpreter library is never borrowed', async () => {
  const { root, source, built } = makePaths();
  fs.writeFileSync(path.join(source, 'host.cs'), 'static class Host {}\n');
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  const broken = publishedGeneration(programData, { digest: 'd'.repeat(32), dll: false, python: 'broken' });
  const good = publishedGeneration(programData, { digest: 'c'.repeat(32), python: 'good' });
  try {
    assert.equal(publishedRuntimeFault(broken, { verifyProtected: () => true }), 'runtime_incomplete',
      'the launcher without python314.dll is an incomplete generation');
    assert.equal(publishedRuntimeFault(good, { verifyProtected: () => true }), '',
      'a complete, self-marked generation is borrowable');
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: '7'.repeat(32) },
        systemCheck: async () => true,
        verifyPublished: () => true,
        compile: ({ output }) => fs.writeFileSync(path.join(output, 'host.exe'), 'live-host'),
        checkProtected: async () => { throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' }); },
        installRuntime: async ({ source: installSource, built: installBuilt, digest: installDigest }) => {
          const fault = desktopPayloadFault(installBuilt, installDigest, installSource);
          return fault ? { ok: false, reason: fault, exit_code: null, stderr: '' } : { ok: true, exit_code: 0, stderr: '' };
        },
      });
      await assert.rejects(worker.runtime(), (error) => {
        assert.equal(error.code, 'desktop_runtime_unavailable');
        return true;
      });
      assert.equal(fs.readFileSync(path.join(built, 'python-3.14.10', 'python.exe'), 'utf8'), 'good',
        'the complete generation is the one that gets borrowed');
      assert.equal(fs.existsSync(path.join(built, 'python-3.14.10', 'python314.dll')), true,
        'the borrowed tree carries the interpreter library as well');
      assert.equal(readDesktopPayloadStamp(built)?.provenance, 'published');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

test('a published generation without its own readiness marker is skipped, not borrowed', async () => {
  const { root, source, built } = makePaths();
  fs.writeFileSync(path.join(source, 'host.cs'), 'static class Host {}\n');
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  const unmarked = publishedGeneration(programData, { digest: 'b'.repeat(32), marker: false });
  try {
    assert.equal(publishedRuntimeFault(unmarked, { verifyProtected: () => true }), 'marker_missing');
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: '8'.repeat(32) },
        systemCheck: async () => true,
        verifyPublished: () => true,
        compile: ({ output }) => fs.writeFileSync(path.join(output, 'host.exe'), 'live-host'),
        checkProtected: async () => { throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' }); },
        installRuntime: async ({ built: installBuilt, digest: installDigest, source: installSource }) => {
          const fault = desktopPayloadFault(installBuilt, installDigest, installSource);
          return fault ? { ok: false, reason: fault, exit_code: null, stderr: '' } : { ok: true, exit_code: 0, stderr: '' };
        },
      });
      await assert.rejects(worker.runtime(), (error) => {
        assert.equal(error.detail?.reason, 'runtime_payload_incomplete');
        return true;
      });
      assert.equal(readDesktopPayloadStamp(built), null, 'an unmarked generation never becomes a stamped payload');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

test('a published generation that fails the protected path check is not borrowed', async () => {
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  const generation = publishedGeneration(programData, { digest: 'a1'.repeat(16) });
  try {
    assert.equal(publishedRuntimeFault(generation, { verifyProtected: () => false }), 'not_protected');
    assert.equal(await publishedRuntimeTreeAsync(generation, { verifyProtected: async () => { throw new Error('not protected'); } }), false);
    assert.equal(await publishedRuntimeTreeAsync(generation, { verifyProtected: async () => {} }), true);
  } finally {
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

// The worker and the official installer must agree on what "complete" means:
// the installer writes the generation and the worker decides whether a
// generation may be borrowed, so a missing interpreter library has to be a
// failure in both places.
test('the installer requires the interpreter library the worker checks for', () => {
  const installer = fs.readFileSync(new URL('../scripts/install_standalone_desktop.ps1', import.meta.url), 'utf8');
  assert.match(installer, /desktopRequiredArtifacts\s*=\s*@\([^)]*python314\.dll/u,
    'the installer refuses a generation without python314.dll');
  const worker = fs.readFileSync(new URL('./standalone_desktop_worker.js', import.meta.url), 'utf8');
  assert.match(worker, /PAYLOAD_ARTIFACTS = \[\['host\.exe'\], \['python-3\.14\.10', 'python\.exe'\], \['python-3\.14\.10', 'python314\.dll'\]\]/u,
    'the payload completeness check covers the same files');
});

// The default is the real protected-path verification, not a bypass: a
// directory that merely sits on disk (inherited ACL, ordinary owner) must never
// be accepted as a generation to borrow from.
test('a plain directory on disk is not a protected generation', async () => {
  if (process.platform !== 'win32') return;
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  const generation = publishedGeneration(programData, { digest: 'f1'.repeat(16) });
  try {
    assert.equal(await publishedRuntimeTreeAsync(generation), false,
      'the default check is the protected path verification, not an assumption');
  } finally {
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

// Round 6, P1-2: a payload that is already on disk must be used without
// touching the older generations at all. The scan is not merely wasteful - each
// refused candidate costs a PowerShell process (up to its 10 s timeout) and, run
// synchronously, froze every other request in the web process.
function completePayload(dir, { python = 'python' } = {}) {
  const pythonDir = path.join(dir, 'python-3.14.10');
  const site = path.join(pythonDir, 'Lib', 'site-packages');
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(pythonDir, 'python.exe'), python);
  fs.writeFileSync(path.join(pythonDir, 'python314.dll'), 'dll');
  fs.mkdirSync(path.join(site, 'pillow-13.0.0.dist-info'), { recursive: true });
  fs.mkdirSync(path.join(site, 'av-16.1.0.dist-info'));
  return dir;
}

test('a heal that finds a local payload never lists or verifies older generations', async () => {
  const { root, source, built } = makePaths();
  fs.writeFileSync(path.join(source, 'host.cs'), 'static class Host {}\n');
  completePayload(built);
  let listed = 0;
  try {
    const result = await prepareDesktopPayload({
      source, built, digest: '1'.repeat(32),
      listPublished: () => { listed += 1; throw new Error('the older generations were scanned'); },
      compile: ({ output }) => fs.writeFileSync(path.join(output, 'host.exe'), 'live-host'),
    });
    assert.equal(result.ok, true);
    assert.equal(result.provenance, 'live', 'the payload already on disk is the installer input');
    assert.equal(listed, 0, 'no generation on the machine is even listed');
    assert.equal(runtimeTreeFault(built), '', 'the tree is complete for this release');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Round 6, P1-2: when a borrow really is needed, each candidate is vetted
// through the ASYNC protected-path verification, one at a time, and the first
// one that verifies wins. A synchronous verifier would block the event loop for
// as long as PowerShell took to refuse a directory.
test('older generations are vetted asynchronously, one at a time, until one verifies', async () => {
  const { root, source, built } = makePaths();
  fs.writeFileSync(path.join(source, 'host.cs'), 'static class Host {}\n');
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  const refused = publishedGeneration(programData, { digest: '1'.repeat(32), python: 'refused' });
  const accepted = publishedGeneration(programData, { digest: '2'.repeat(32), python: 'accepted' });
  const checked = [];
  let ticked = 0;
  try {
    const result = await prepareDesktopPayload({
      source, built, digest: '9'.repeat(32), programData,
      publishedTrees: [refused, accepted],
      verifyPublished: async (dir) => {
        await new Promise((resolve) => setImmediate(resolve));
        ticked += 1;
        checked.push(path.basename(dir));
        if (path.basename(dir) === path.basename(refused)) throw new Error('not protected');
      },
      compile: ({ output }) => fs.writeFileSync(path.join(output, 'host.exe'), 'live-host'),
    });
    assert.equal(result.ok, true);
    assert.equal(result.provenance, 'published');
    assert.deepEqual(checked, [path.basename(refused), path.basename(accepted)],
      'candidates are verified newest first, and the scan stops at the first good tree');
    assert.ok(ticked > 0, 'the verification really ran through the async path');
    assert.equal(fs.readFileSync(path.join(built, 'python-3.14.10', 'python.exe'), 'utf8'), 'accepted');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});

// Round 6, P1-1: the payload a staging build produces has to reach the live
// tree, because the updater performing a FIRST upgrade carries nothing but
// `dist` and `node_modules` across the cutover and then deletes the clone.
function legacyHandoverLayout(parent, liveName = 'workbench-live') {
  const live = path.join(parent, liveName);
  const source = path.join(live, 'standalone_desktop');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(live, 'package.json'), '{}\n');
  fs.writeFileSync(path.join(source, 'host.cs'), 'live host\n');
  const instance = repoIdentity(live);
  // Match the old updater's stagingDir(), writeStagingOwner() and live lock.
  assert.equal(acquireRepoLock({ repoRoot: live, instance }).ok, true);
  const staging = path.join(parent, `${STAGING_PREFIX}${instance}-${process.pid}`);
  const owner = {
    schema_version: 1, instance, repo_root: live, pid: process.pid, created_at: new Date().toISOString(),
  };
  fs.mkdirSync(staging);
  fs.writeFileSync(path.join(staging, STAGING_OWNER_FILE), JSON.stringify(owner));
  return { live, staging, source, owner };
}

test('a staging build hands its runtime tree to the live tree the cutover keeps', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-handover-'));
  try {
    const { live, staging } = legacyHandoverLayout(parent);
    const payload = completePayload(path.join(staging, '.package-build', 'desktop-runtime'),
      { python: 'from-staging' });
    fs.writeFileSync(path.join(payload, 'host.exe'), 'staging-host');

    assert.equal(liveTreeFor(staging), live, 'the clone names the deployment beside it');
    assert.equal(liveTreeFor(live), '', 'a live tree never hands a payload to a parent');

    const first = persistPayloadForLiveTree({ root: staging, payload, logger: { warn() {} } });
    const built = path.join(live, '.package-build', 'desktop-runtime');
    assert.equal(first.stored, true);
    assert.equal(first.built, built);
    assert.equal(fs.readFileSync(path.join(built, 'python-3.14.10', 'python.exe'), 'utf8'), 'from-staging');
    assert.equal(fs.existsSync(path.join(built, 'host.exe')), false,
      'the supervisor is never carried over: it is compiled from the live host.cs');

    const second = persistPayloadForLiveTree({ root: staging, payload, logger: { warn() {} } });
    assert.equal(second.reason, 'already_present', 'a complete live payload is not recopied');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('a handover requires the matching sibling deployment and its active update lock', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-handover-'));
  try {
    const { live, staging, owner } = legacyHandoverLayout(parent);
    const other = legacyHandoverLayout(parent, 'other-workbench');
    const marker = path.join(staging, STAGING_OWNER_FILE);
    const payload = completePayload(path.join(staging, '.package-build', 'desktop-runtime'));

    fs.writeFileSync(marker, JSON.stringify(other.owner));
    assert.equal(persistPayloadForLiveTree({ root: staging, payload }).stored, false);
    assert.equal(fs.existsSync(path.join(other.live, '.package-build')), false);

    fs.writeFileSync(marker, JSON.stringify(owner));
    releaseRepoLock({ repoRoot: live });
    assert.equal(persistPayloadForLiveTree({ root: staging, payload }).stored, false);
    assert.equal(fs.existsSync(path.join(live, '.package-build')), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Round 6, P1-1 end to end: after such a cutover the deployment may have no
// staging clone and no generation from an earlier release - only the handed-over
// payload. The service must still heal, and it must not need anything else.
test('the first upgrade heals from the handed-over payload, with no staging and no older generation', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-handover-'));
  const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-pd-'));
  try {
    const { live, staging, source } = legacyHandoverLayout(parent);
    fs.writeFileSync(path.join(source, 'worker.py'), 'print(1)\n');
    const payload = completePayload(path.join(staging, '.package-build', 'desktop-runtime'),
      { python: 'handed-over' });
    const handover = persistPayloadForLiveTree({ root: staging, payload, logger: { warn() {} } });
    assert.equal(handover.stored, true);
    // The older updater deletes its clone as soon as the release is announced.
    fs.rmSync(staging, { recursive: true, force: true });

    const built = path.join(live, '.package-build', 'desktop-runtime');
    let installs = 0;
    let present = false;
    let publishedChecks = 0;
    await withProgramData(programData, async () => {
      const worker = new StandaloneDesktopWorker({
        paths: { source, built, digest: '3'.repeat(32) },
        systemCheck: async () => true,
        // Nothing older exists on this machine; a scan would find nothing and
        // the heal must not depend on it either way.
        verifyPublished: async () => { publishedChecks += 1; throw new Error('nothing to borrow'); },
        compile: ({ output }) => fs.writeFileSync(path.join(output, 'host.exe'), 'live-host'),
        checkProtected: async () => {
          if (!present) throw Object.assign(new Error('desktop_runtime_unavailable'), { code: 'desktop_runtime_unavailable' });
        },
        installRuntime: async ({ source: installSource, built: installBuilt, digest: installDigest }) => {
          installs += 1;
          const fault = desktopPayloadFault(installBuilt, installDigest, installSource);
          if (fault) return { ok: false, reason: fault, exit_code: null, stderr: '' };
          present = true;
          return { ok: true, exit_code: 0, stderr: '' };
        },
      });
      const runtime = await worker.runtime();
      assert.ok(runtime.system);
      assert.equal(installs, 1);
      assert.equal(publishedChecks, 0, 'the heal never looked for an older generation');
      const stamp = readDesktopPayloadStamp(built);
      assert.equal(stamp.digest, '3'.repeat(32));
      assert.equal(stamp.provenance, 'live');
      assert.equal(fs.readFileSync(path.join(built, 'python-3.14.10', 'python.exe'), 'utf8'), 'handed-over',
        'the installer input is the tree the candidate build handed over');
    });
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
    fs.rmSync(programData, { recursive: true, force: true });
  }
});
