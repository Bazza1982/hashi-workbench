import path from 'node:path';
import { desktopRuntimePaths, verifyProtectedRuntime, installProtectedRuntime,
  prepareDesktopPayload, compileHostExecutable } from './standalone_desktop_worker.js';

// The payload assembly lives with the worker: the service's own self-heal is
// the entry point for a deployment whose updater never persisted a payload, so
// both paths must run the same code. Re-exported here for the updater and its
// tests.
export { compileHostExecutable };

/**
 * Match the protected desktop runtime to the tree that is ACTUALLY live.
 *
 * The staged build installs the runtime for the staging clone's digest. That is
 * not necessarily the deployment's digest: an isolated clone can normalise line
 * endings differently from the live checkout (`core.autocrlf` comes from the
 * machine's git config and `git clone` does not carry a repository's local
 * config into the new clone), and self-update only rewrites the files that
 * differ between commits. A live tree whose files do not all share one line
 * ending then hashes differently from the all-CRLF clone, so the digest
 * installed during `npm run build` exists for the clone and not for the tree
 * that is now serving - every desktop request answered
 * `desktop_runtime_unavailable`.
 *
 * The installer input (Python runtime tree plus `host.exe`) is produced by
 * `npm run build` in the staging clone, and the staging clone is deleted as
 * soon as the release is announced. So the payload is persisted into the live
 * tree here, stamped with the live digest and the hash of the live `host.cs`,
 * before the update decides whether an install is needed. Without that, a
 * cutover install that fails (occupied directory, wrong permissions) leaves the
 * running service with no installer input at all: even after the operator
 * clears the obstruction, every request reports `runtime_payload_unavailable`.
 */

/**
 * Make `<live root>/.package-build/desktop-runtime` a verified installer input
 * for the live digest. Idempotent: an already-stamped payload that matches the
 * live digest and live `host.cs` is left untouched.
 *
 * `publishedTrees` is left undefined for the updater: it always has the staging
 * payload or a live payload, and the runtime trees of earlier generations are
 * the SERVICE's last resort (see the worker's self-heal), so the updater path
 * stays deterministic.
 */
export async function prepareDesktopRuntimePayload({ root, staging = '', compile = compileHostExecutable,
  programData, publishedTrees } = {}) {
  if (process.platform !== 'win32') return { ok: false, reason: 'platform' };
  if (!root) return { ok: false, reason: 'deployment_root_unknown' };
  let live;
  try { live = desktopRuntimePaths(root, ''); }
  catch (error) { return { ok: false, reason: `source_unreadable: ${String(error?.message || error).slice(0, 160)}` }; }
  if (!/^[a-f0-9]{32}$/u.test(live.digest || '')) return { ok: false, reason: 'deployment_source_missing' };
  return prepareDesktopPayload({ source: live.source, built: live.built, digest: live.digest, staging, compile,
    ...(programData === undefined ? {} : { programData }),
    ...(Array.isArray(publishedTrees) ? { publishedTrees } : {}) });
}

// `verify` and `install` are injectable so the decision logic can be tested
// without a protected Windows installation.
export async function ensureDesktopRuntime({ root, staging = '', skip = false, compile,
  publishedTrees = [], verify = verifyProtectedRuntime, install = installProtectedRuntime } = {}) {
  if (skip) return { skipped: 'disabled' };
  if (process.platform !== 'win32') return { skipped: 'platform' };
  if (!root) return { digest: '', installed: false, error: 'deployment_root_unknown' };
  let live;
  try { live = desktopRuntimePaths(root, ''); }
  catch (error) { return { digest: '', installed: false, error: `source_unreadable: ${String(error?.message || error).slice(0, 160)}` }; }
  if (!/^[a-f0-9]{32}$/u.test(live.digest || '')) return { digest: '', installed: false, error: 'deployment_source_missing' };
  const base = path.join(process.env.ProgramData || 'C:\\ProgramData', 'HASHIWorkbenchStandalone', live.digest);
  // Persist the payload for THIS deployment before deciding whether an install
  // is needed: staging disappears when the release is announced, and a later
  // self-heal must not be left without an installer input.
  let payload;
  try { payload = await prepareDesktopRuntimePayload({ root, staging, publishedTrees, ...(compile ? { compile } : {}) }); }
  catch (error) { payload = { ok: false, reason: `payload_prepare_failed: ${String(error?.message || error).slice(0, 160)}` }; }
  try {
    await verify(base, live.digest);
    return { digest: live.digest, installed: false, state: 'present', payload: payload?.state || 'unprepared' };
  } catch { /* missing or mismatched: install below */ }
  if (!payload?.ok) {
    return { digest: live.digest, installed: false, payload: payload?.state || 'unprepared',
      error: payload?.reason || 'runtime_payload_unavailable' };
  }
  const result = await install({ source: live.source, built: payload.built || live.built, digest: live.digest });
  if (!result?.ok) {
    return { digest: live.digest, installed: false, error: String(result?.reason || 'installer_failed'),
      exit_code: Number.isInteger(result?.exit_code) ? result.exit_code : null, stderr: String(result?.stderr || '') };
  }
  // "Installed" has to mean usable. Reporting success for a generation that
  // still fails the protected verification made the update log a success and
  // hid the real fault from the operator.
  try { await verify(base, live.digest); }
  catch {
    return { digest: live.digest, installed: false, state: 'installed_unverified',
      error: 'verification_failed_after_install', exit_code: 0, stderr: '' };
  }
  return { digest: live.digest, installed: true, state: 'installed' };
}
