// Where the protected desktop runtime may be installed from.
//
// A self-update builds in an isolated staging clone. Installing the protected
// generation from that clone is wrong twice:
//
//   * the clone's content digest is not necessarily the live tree's digest
//     (line-ending normalisation, and cutover only rewrites the files that
//     differ between commits), so the generation it publishes is one the live
//     service will never ask for;
//   * an install failure there - "directory in use", a permission problem -
//     aborts the whole update in the building phase, before the non-fatal
//     post-cutover step that is supposed to record it and continue.
//
// So the staging build only produces the payload, and the protected install
// happens after the cutover from the live tree
// (server/desktop_runtime_install.js). A plain `npm run build` keeps its old
// behaviour.
import fs from 'node:fs';
import path from 'node:path';

export const DESKTOP_PAYLOAD_ONLY_ENV = 'HASHI_DESKTOP_RUNTIME_PAYLOAD_ONLY';

// The staging markers `scripts/self_update.mjs` writes into its clone. They are
// defined here (and imported there) so the build that runs INSIDE a clone and
// the updater that created it can never disagree about what a clone looks like.
export const STAGING_PREFIX = '.wb-update-staging-';
export const STAGING_OWNER_FILE = '.wb-staging-owner.json';

/**
 * `true` when `root` is a self-update staging clone rather than a live tree.
 *
 * This is the compatibility path for upgrades performed by an OLDER updater:
 * that sidecar does not know about DESKTOP_PAYLOAD_ONLY_ENV, so it cannot pass
 * the flag. It does, however, create its clone with the staging owner marker
 * (that marker exists in every released version), which is enough for the
 * candidate's own build to recognise where it is running and defer the
 * protected install to the post-cutover step instead of failing the update in
 * the building phase.
 */
export function isStagingBuild(root) {
  if (!root) return false;
  const resolved = path.resolve(String(root));
  if (path.basename(resolved).startsWith(STAGING_PREFIX)) return true;
  try { return fs.existsSync(path.join(resolved, STAGING_OWNER_FILE)); } catch { return false; }
}

export function shouldInstallProtectedRuntime(env = process.env, { root = '' } = {}) {
  if (String(env?.[DESKTOP_PAYLOAD_ONLY_ENV] ?? '') === '1') return false;
  return !isStagingBuild(root);
}
