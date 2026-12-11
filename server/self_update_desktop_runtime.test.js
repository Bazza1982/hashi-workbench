import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDesktopRuntime } from './desktop_runtime_install.js';
import { desktopRuntimePaths, installProtectedRuntime, writeDesktopPayloadStamp, desktopPayloadStampPath } from './standalone_desktop_worker.js';

// Card bc596c80 plan A: after the cutover the protected desktop runtime must
// describe the LIVE deployment tree, not the isolated staging clone, and the
// step must be idempotent and non-fatal.
//
// Round 2: the installer input (Python tree + host.exe) is produced by the
// staging build, and staging is deleted when the release is announced. The
// payload therefore has to be carried into the live tree and stamped with the
// live digest, or a cutover install that failed can never be retried.

const compile = ({ output }) => fs.writeFileSync(path.join(output, 'host.exe'), 'host');

function liveTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-live-'));
  const source = path.join(root, 'standalone_desktop');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'worker.py'), 'print("worker")\n');
  fs.writeFileSync(path.join(source, 'capture.py'), 'x = 1\n');
  fs.writeFileSync(path.join(source, 'host.cs'), 'static class Host {}\n');
  const built = path.join(root, '.package-build', 'desktop-runtime');
  fs.mkdirSync(path.join(built, 'python-3.14.10'), { recursive: true });
  fs.writeFileSync(path.join(built, 'python-3.14.10', 'python.exe'), 'python');
  fs.writeFileSync(path.join(built, 'python-3.14.10', 'python314.dll'), 'dll');
  fs.mkdirSync(path.join(built, 'python-3.14.10', 'Lib', 'site-packages', 'pillow-13.0.0.dist-info'), { recursive: true });
  fs.mkdirSync(path.join(built, 'python-3.14.10', 'Lib', 'site-packages', 'av-16.1.0.dist-info'));
  fs.writeFileSync(path.join(built, 'python314._pth'), '.\n');
  return { root, source, built, digest: desktopRuntimePaths(root, '').digest };
}

function stagingClone() {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-staging-'));
  const payload = path.join(staging, '.package-build', 'desktop-runtime');
  fs.mkdirSync(path.join(payload, 'python-3.14.10'), { recursive: true });
  fs.writeFileSync(path.join(payload, 'python-3.14.10', 'python.exe'), 'staged-python');
  fs.writeFileSync(path.join(payload, 'python-3.14.10', 'python314.dll'), 'dll');
  fs.mkdirSync(path.join(payload, 'python-3.14.10', 'Lib', 'site-packages', 'pillow-13.0.0.dist-info'), { recursive: true });
  fs.mkdirSync(path.join(payload, 'python-3.14.10', 'Lib', 'site-packages', 'av-16.1.0.dist-info'));
  fs.writeFileSync(path.join(payload, 'python314._pth'), '.\n');
  fs.writeFileSync(path.join(payload, 'host.exe'), 'staged-host');
  fs.mkdirSync(path.join(staging, 'standalone_desktop'));
  fs.writeFileSync(path.join(staging, 'standalone_desktop', 'host.cs'), 'static class Host {}\n');
  return { staging, payload };
}

test('a verified protected generation for the live tree is never reinstalled', async () => {
  const { root } = liveTree();
  let installs = 0;
  try {
    const result = await ensureDesktopRuntime({
      root,
      compile,
      verify: async () => {},
      install: async () => { installs += 1; return { ok: true }; },
    });
    if (process.platform !== 'win32') { assert.equal(result.skipped, 'platform'); return; }
    assert.equal(result.installed, false);
    assert.equal(result.state, 'present');
    assert.equal(installs, 0);
    assert.match(result.digest, /^[a-f0-9]{32}$/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a missing generation is installed from the live deployment tree and re-verified', async () => {
  const { root, source } = liveTree();
  const calls = [];
  let verified = false;
  try {
    const result = await ensureDesktopRuntime({
      root,
      compile,
      verify: async (base, digest) => { calls.push({ base, digest }); if (!verified) throw new Error('missing'); },
      install: async (input) => { calls.push(input); verified = true; return { ok: true, exit_code: 0, stderr: '' }; },
    });
    if (process.platform !== 'win32') { assert.equal(result.skipped, 'platform'); return; }
    assert.equal(result.installed, true);
    assert.equal(result.state, 'installed');
    const install = calls.find((call) => call.source);
    assert.equal(install.source, source, 'the live tree is the install source, not the staging clone');
    assert.equal(install.digest, result.digest);
    assert.equal(calls.filter((call) => call.digest && call.base).length, 2, 'verified after install');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an install failure is reported, never thrown, so the update can continue', async () => {
  const { root } = liveTree();
  try {
    const result = await ensureDesktopRuntime({
      root,
      compile,
      verify: async () => { throw new Error('missing'); },
      install: async () => ({ ok: false, reason: 'installer_failed', exit_code: 10, stderr: 'requires an administrator' }),
    });
    if (process.platform !== 'win32') { assert.equal(result.skipped, 'platform'); return; }
    assert.equal(result.installed, false);
    assert.equal(result.error, 'installer_failed');
    assert.equal(result.exit_code, 10);
    assert.match(result.stderr, /administrator/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a generation that still fails verification after install is not reported as installed', async () => {
  const { root } = liveTree();
  try {
    const result = await ensureDesktopRuntime({
      root,
      compile,
      verify: async () => { throw new Error('acl'); },
      install: async () => ({ ok: true, exit_code: 0, stderr: '' }),
    });
    if (process.platform !== 'win32') { assert.equal(result.skipped, 'platform'); return; }
    assert.equal(result.installed, false, 'installing is not the same as being ready');
    assert.equal(result.state, 'installed_unverified');
    assert.equal(result.error, 'verification_failed_after_install');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a disabled or unreadable deployment reports instead of guessing', async () => {
  const skipped = await ensureDesktopRuntime({ root: 'C:\\nonexistent-deployment', skip: true });
  assert.equal(skipped.skipped, 'disabled');
  if (process.platform !== 'win32') return;
  const missing = await ensureDesktopRuntime({
    root: fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-empty-')),
    verify: async () => {}, install: async () => ({ ok: true }),
  });
  assert.equal(missing.installed, false);
  assert.equal(missing.error, 'deployment_source_missing');
});

// The payload is the only thing staging produces that a later self-heal needs.
test('the installer payload outlives the staging cleanup, so a retry still has an input', async () => {
  const live = liveTree();
  const { staging } = stagingClone();
  const installs = [];
  try {
    let present = false;
    const first = await ensureDesktopRuntime({
      root: live.root, staging, compile,
      verify: async () => { if (!present) throw new Error('missing'); },
      install: async (input) => { installs.push(input); return { ok: false, reason: 'installer_failed', exit_code: 10, stderr: 'directory in use' }; },
    });
    if (process.platform !== 'win32') { assert.equal(first.skipped, 'platform'); return; }
    assert.equal(first.error, 'installer_failed');
    assert.equal(installs.length, 1);
    assert.equal(installs[0].built, live.built, 'the installer input is the live payload');
    assert.ok(fs.existsSync(path.join(live.built, 'host.exe')), 'the payload carries its own host.exe');
    // The updater deletes staging as soon as the release is announced.
    fs.rmSync(staging, { recursive: true, force: true });
    // The obstruction is cleared; the next attempt still has an installer input.
    const second = await ensureDesktopRuntime({
      root: live.root, compile,
      verify: async () => { if (!present) throw new Error('missing'); },
      install: async (input) => { installs.push(input); present = true; return { ok: true, exit_code: 0, stderr: '' }; },
    });
    assert.equal(second.installed, true);
    assert.equal(installs[1].built, live.built);
    assert.ok(fs.existsSync(path.join(live.built, 'python-3.14.10', 'python.exe')), 'the runtime tree survived the cleanup');
  } finally {
    fs.rmSync(live.root, { recursive: true, force: true });
    fs.rmSync(staging, { recursive: true, force: true });
  }
});

test('the payload supervisor is compiled from the live tree, never copied from staging', async () => {
  const live = liveTree();
  const { staging } = stagingClone();
  const compiled = [];
  try {
    const result = await ensureDesktopRuntime({
      root: live.root, staging, verify: async () => {}, install: async () => ({ ok: true }),
      compile: (input) => { compiled.push(input); fs.writeFileSync(path.join(input.output, 'host.exe'), 'live-host'); },
    });
    if (process.platform !== 'win32') { assert.equal(result.skipped, 'platform'); return; }
    assert.equal(compiled.length, 1);
    assert.equal(compiled[0].sourceDir, live.source);
    assert.equal(fs.readFileSync(path.join(live.built, 'host.exe'), 'utf8'), 'live-host',
      'the staged executable is not what gets installed for this deployment');
  } finally {
    fs.rmSync(live.root, { recursive: true, force: true });
    fs.rmSync(staging, { recursive: true, force: true });
  }
});

test('a payload produced for another version is refused, never installed', async () => {
  const live = liveTree();
  try {
    fs.writeFileSync(path.join(live.built, 'host.exe'), 'old-host');
    writeDesktopPayloadStamp(live.built, { digest: 'f'.repeat(32), sourceDir: live.source });
    const refused = await installProtectedRuntime({
      source: live.source, built: live.built, digest: live.digest,
      execute: async () => { throw new Error('the installer must not run for a stale payload'); },
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'runtime_payload_unverified');

    writeDesktopPayloadStamp(live.built, { digest: live.digest, sourceDir: live.source });
    const calls = [];
    const accepted = await installProtectedRuntime({
      source: live.source, built: live.built, digest: live.digest,
      execute: async (...args) => { calls.push(args); },
    });
    assert.equal(accepted.ok, true);
    assert.equal(calls.length, 1, 'a payload for this version reaches the installer');
  } finally { fs.rmSync(live.root, { recursive: true, force: true }); }
});

// Round 3: a payload that lost part of itself must be repaired, not reused.
// `host.exe` alone is not an installer input - the official installer requires
// the Python runtime as well and refuses an incomplete tree.
test('a payload that lost its python runtime is repaired, never reported present', async () => {
  const live = liveTree();
  const { staging } = stagingClone();
  try {
    fs.rmSync(path.join(live.built, 'python-3.14.10'), { recursive: true, force: true });
    writeDesktopPayloadStamp(live.built, { digest: live.digest, sourceDir: live.source });
    const result = await ensureDesktopRuntime({
      root: live.root, staging, compile,
      verify: async () => {},
      install: async () => ({ ok: true }),
    });
    if (process.platform !== 'win32') { assert.equal(result.skipped, 'platform'); return; }
    assert.ok(fs.existsSync(path.join(live.built, 'python-3.14.10', 'python.exe')),
      'the missing runtime tree is copied back from the build payload');
  } finally {
    fs.rmSync(live.root, { recursive: true, force: true });
    fs.rmSync(staging, { recursive: true, force: true });
  }
});

test('an incomplete payload is refused before the installer and is never stamped', async () => {
  const live = liveTree();
  try {
    fs.rmSync(path.join(live.built, 'python-3.14.10'), { recursive: true, force: true });
    fs.writeFileSync(path.join(live.built, 'host.exe'), 'live-host');
    fs.rmSync(desktopPayloadStampPath(live.built), { force: true });
    const refused = await installProtectedRuntime({
      source: live.source, built: live.built, digest: live.digest,
      execute: async () => { throw new Error('the installer must not run for an incomplete payload'); },
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'runtime_payload_incomplete');

    // No staging copy exists either: the payload cannot be made complete here,
    // so it must be reported unprepared - and no stamp may claim otherwise.
    const result = await ensureDesktopRuntime({
      root: live.root, compile,
      verify: async () => { throw new Error('missing'); },
      install: async () => ({ ok: true }),
    });
    if (process.platform !== 'win32') { assert.equal(result.skipped, 'platform'); return; }
    assert.equal(result.installed, false);
    assert.equal(result.error, 'runtime_payload_incomplete');
    assert.equal(fs.existsSync(desktopPayloadStampPath(live.built)), false,
      'an incomplete candidate never gets a stamp that would make it look reusable');
  } finally {
    fs.rmSync(live.root, { recursive: true, force: true });
  }
});

test('the staging build only produces a payload; the protected install waits for cutover', async () => {
  const { shouldInstallProtectedRuntime, isStagingBuild, DESKTOP_PAYLOAD_ONLY_ENV, STAGING_OWNER_FILE, STAGING_PREFIX } =
    await import('../scripts/desktop_runtime_install_policy.mjs');
  assert.equal(shouldInstallProtectedRuntime({}), true, 'a plain build still installs');
  assert.equal(shouldInstallProtectedRuntime({ [DESKTOP_PAYLOAD_ONLY_ENV]: '1' }), false,
    'a self-update build does not');
  const build = fs.readFileSync(new URL('../scripts/build_standalone_desktop.mjs', import.meta.url), 'utf8');
  assert.match(build, /shouldInstallProtectedRuntime\(process\.env,\{root\}\)/u,
    'the build script consults the install policy for its own root');
  const update = fs.readFileSync(new URL('../scripts/self_update.mjs', import.meta.url), 'utf8');
  assert.match(update, /\['run',\s*'build'\][\s\S]{0,260}extraEnv:\s*\{\s*\[DESKTOP_PAYLOAD_ONLY_ENV\]/u,
    'the self-update staging build runs in payload-only mode');

  // Round 5: the FIRST upgrade of a deployment runs on the OLD updater, which
  // cannot pass the flag - it does not know it exists. It does write its
  // staging owner marker though, so the candidate's own build must recognise
  // where it is running and defer the protected install to the post-cutover
  // step instead of aborting the update in the building phase.
  const oldStaging = fs.mkdtempSync(path.join(os.tmpdir(), `${STAGING_PREFIX}legacy-`));
  const live = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-desktop-live-root-'));
  try {
    fs.writeFileSync(path.join(oldStaging, STAGING_OWNER_FILE), '{"schema_version":1}\n');
    assert.equal(isStagingBuild(oldStaging), true, 'an old updater clone is recognised by its owner marker');
    assert.equal(shouldInstallProtectedRuntime({}, { root: oldStaging }), false,
      'an old updater build defers the protected install instead of failing the update');
    assert.equal(shouldInstallProtectedRuntime({}, { root: live }), true,
      'the same code still installs when it runs on a live tree');
  } finally {
    fs.rmSync(oldStaging, { recursive: true, force: true });
    fs.rmSync(live, { recursive: true, force: true });
  }
  assert.match(update, /from '\.\/desktop_runtime_install_policy\.mjs'/u,
    'the updater takes the staging markers from the policy module, so both sides agree');
  assert.doesNotMatch(update, /const STAGING_PREFIX =/u,
    'the marker names have exactly one definition');
});

// Ordering guard: the stamp is what makes a payload reusable, so it may only be
// written after the candidate is physically complete.
test('a payload is never stamped when its supervisor was not produced', async () => {
  const live = liveTree();
  try {
    const { prepareDesktopRuntimePayload } = await import('./desktop_runtime_install.js');
    fs.rmSync(desktopPayloadStampPath(live.built), { force: true });
    const result = await prepareDesktopRuntimePayload({ root: live.root, compile: () => {} });
    if (process.platform !== 'win32') { assert.equal(result.ok, false); return; }
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'runtime_payload_unavailable');
    assert.equal(fs.existsSync(desktopPayloadStampPath(live.built)), false,
      'a stamp must never advertise a payload that has no supervisor');
  } finally { fs.rmSync(live.root, { recursive: true, force: true }); }
});

// Round 4, the other half of the first-upgrade contract: a deployment that
// already carries a stamped payload for this digest is a LATER upgrade of the
// fixed updater and must reuse it - no rebuild, and the published generations
// of earlier releases are not even consulted.
test('a later upgrade reuses the carried payload instead of rebuilding it', async () => {
  const { prepareDesktopRuntimePayload } = await import('./desktop_runtime_install.js');
  const live = liveTree();
  try {
    fs.writeFileSync(path.join(live.built, 'host.exe'), 'host');
    writeDesktopPayloadStamp(live.built, { digest: live.digest, sourceDir: live.source });
    let compiled = 0;
    const result = await prepareDesktopRuntimePayload({
      root: live.root, publishedTrees: [],
      compile: () => { compiled += 1; fs.writeFileSync(path.join(live.built, 'host.exe'), 'rebuilt'); },
    });
    if (process.platform !== 'win32') { assert.equal(result.ok, false); return; }
    assert.equal(result.state, 'present');
    assert.equal(compiled, 0, 'a carried payload is never rebuilt');
    assert.equal(fs.readFileSync(path.join(live.built, 'host.exe'), 'utf8'), 'host');
  } finally { fs.rmSync(live.root, { recursive: true, force: true }); }
});
