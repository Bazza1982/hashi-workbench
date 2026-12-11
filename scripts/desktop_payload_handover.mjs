// Carry the freshly built desktop runtime payload into the LIVE tree.
//
// A self-update performs its `npm run build` inside an isolated staging clone
// that sits next to the live tree. Since the protected install now happens
// after the cutover, the payload has to outlive the clone - and the updater
// performing the FIRST upgrade after this release does not know that: the
// released sidecar (`scripts/self_update.mjs` in the deployed version) carries
// exactly two assets across the cutover, `dist` and `node_modules`, then
// deletes the clone. Everything under the clone's `.package-build` dies with
// it, and the new service would then have no installer input at all - it would
// report `runtime_payload_unavailable` until somebody installed by hand, or
// until it happened to find an equally versioned generation left over from an
// earlier release.
//
// So the candidate build hands the runtime tree to the live tree itself, in the
// one directory the running service already treats as its own payload
// (`<live>/.package-build/desktop-runtime`, see `desktopRuntimePaths` in
// server/standalone_desktop_worker.js). That directory is not swapped, parked
// or cleaned by any cutover, so the tree survives the upgrade regardless of
// which updater performed it.
//
// What is written is only the runtime tree. `host.exe` is never copied: the
// digest covers `host.cs`, and the live tree's own `host.cs` may not even be
// byte-identical to the clone's. The payload is compiled and stamped with the
// live digest by the post-cutover step / the service's self-heal, which are the
// only places that know the tree that is actually serving.
import fs from 'node:fs';
import path from 'node:path';
import { isStagingBuild, STAGING_OWNER_FILE, STAGING_PREFIX } from './desktop_runtime_install_policy.mjs';
import { readRepoLock, repoIdentity } from '../server/self_update_repo_lock.js';
import { runtimeTreeFault } from '../server/standalone_desktop_worker.js';

export const PYTHON_TREE = 'python-3.14.10';

/**
 * Resolve the deployment from the owner marker already written by the older
 * updater. The clone is beside that deployment, under their common parent.
 * Only hand over to the deployment currently locked by that marker's updater.
 */
export function liveTreeFor(root) {
  if (!root) return '';
  try {
    const staging = path.resolve(root);
    if (!fs.lstatSync(staging).isDirectory()) return '';
    const owner = JSON.parse(fs.readFileSync(path.join(staging, STAGING_OWNER_FILE), 'utf8'));
    if (owner?.schema_version !== 1 || typeof owner.repo_root !== 'string'
        || !path.isAbsolute(owner.repo_root) || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) return '';

    const live = path.resolve(owner.repo_root);
    const instance = repoIdentity(live);
    if (owner.instance !== instance || path.basename(staging) !== `${STAGING_PREFIX}${instance}-${owner.pid}`) return '';
    if (isStagingBuild(live) || !fs.lstatSync(live).isDirectory()) return '';
    const stagingParent = path.dirname(fs.realpathSync(staging));
    const liveParent = path.dirname(fs.realpathSync(live));
    if (path.relative(stagingParent, liveParent) !== '') return '';

    const lock = readRepoLock(live);
    if (!lock.live || lock.record.pid !== owner.pid || lock.record.instance !== instance) return '';
    if (!fs.statSync(path.join(live, 'package.json')).isFile()
        || !fs.statSync(path.join(live, 'standalone_desktop', 'host.cs')).isFile()) return '';
    return live;
  } catch {
    return '';
  }
}

/**
 * Copy the runtime tree of `payload` into the live tree's payload directory.
 *
 * Never throws: a payload that cannot be carried over must not fail the update.
 * That would be the very failure mode this module exists to remove - a desktop
 * runtime problem aborting a Workbench update in the building phase. An already
 * complete live tree is left untouched, so repeated builds do not recopy 30 MB.
 */
export function persistPayloadForLiveTree({ root, payload, logger = console } = {}) {
  const live = liveTreeFor(root);
  if (!live) return { stored: false, reason: 'not_a_staging_build', built: '' };
  const built = path.join(live, '.package-build', 'desktop-runtime');
  try {
    for (const directory of [path.dirname(built), built, path.join(built, PYTHON_TREE)]) {
      const existing = fs.lstatSync(directory, { throwIfNoEntry: false });
      if (existing && !existing.isDirectory()) return { stored: false, reason: 'invalid_live_payload_path', built };
    }
    if (runtimeTreeFault(built) === '') return { stored: false, reason: 'already_present', built };
    const sourceFault = runtimeTreeFault(payload);
    if (sourceFault) return { stored: false, reason: sourceFault, built };
    fs.mkdirSync(path.dirname(built), { recursive: true });
    fs.cpSync(path.join(payload, PYTHON_TREE), path.join(built, PYTHON_TREE),
      { recursive: true, force: true });
  } catch (error) {
    const reason = `copy_failed: ${String(error?.message || error).slice(0, 160)}`;
    try { logger?.warn?.(`Desktop runtime payload not handed to the live tree (${reason}).`); } catch { /* logging only */ }
    return { stored: false, reason, built };
  }
  const fault = runtimeTreeFault(built);
  return { stored: !fault, reason: fault || '', built };
}
