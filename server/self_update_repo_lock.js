// Repository-level update lock for one Workbench checkout.
//
// The self-update sidecar holds <repo>/.wb-update-release/sidecar.lock.json for
// the WHOLE update (claim -> cutover -> verify -> gate release). Anything else
// that mutates the release assets in the same tree - currently the panel's
// manual leftover cleanup - must take this same lock for the whole mutation.
// Both sides therefore share this module instead of growing a second lock:
//
//   * claiming is an exclusive create ('wx'), so two claimers can never both
//     succeed;
//   * a lock whose pid is gone is stale and may be stolen;
//   * a lock whose pid is alive is NEVER removed by anybody but its owner;
//   * release only removes the file while it still names the releasing pid, so
//     a crash survivor can never delete a newer owner's claim.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const RELEASE_GATE_DIR_NAME = '.wb-update-release';
export const REPO_SIDECAR_LOCK_FILE = 'sidecar.lock.json';

export function repoLockPath(repoRoot) {
  return path.join(repoRoot, RELEASE_GATE_DIR_NAME, REPO_SIDECAR_LOCK_FILE);
}

/** Stable identity of a checkout, independent of case and separator style. */
export function repoIdentity(root) {
  return crypto.createHash('sha256')
    .update(path.resolve(root).replace(/[\\/]/gu, '/').toLowerCase())
    .digest('hex')
    .slice(0, 12);
}

export function isPidAlive(pid) {
  const value = Number(pid);
  if (!Number.isSafeInteger(value) || value <= 0) return false;
  try { process.kill(value, 0); return true; } catch { return false; }
}

/**
 * Read the current claim without touching it. `record` is null when the file
 * is absent or unreadable (an unreadable claim is treated as stale, exactly
 * like the sidecar always has).
 */
export function readRepoLock(repoRoot) {
  let record = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(repoLockPath(repoRoot), 'utf8') || '{}');
    record = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch { record = null; }
  return { record, live: Boolean(record) && isPidAlive(record.pid) };
}

/**
 * Take the repository-level lock.
 *
 * Returns { ok: true, record } on success, or
 * { ok: false, reason, holder } where reason is 'held' (a live pid owns it),
 * 'contended' (another claimer won the race) or 'directory_unavailable'.
 * `onHolderActive` receives the live holder record for diagnostics.
 */
export function acquireRepoLock({
  repoRoot, pid = process.pid, instance = '', onHolderActive = () => {},
} = {}) {
  const lockFile = repoLockPath(repoRoot);
  try { fs.mkdirSync(path.dirname(lockFile), { recursive: true }); } catch {
    return { ok: false, reason: 'directory_unavailable', holder: null };
  }
  const record = {
    schema_version: 1,
    pid,
    instance,
    started_at: new Date().toISOString(),
  };
  const claim = () => {
    try {
      const handle = fs.openSync(lockFile, 'wx');
      fs.writeFileSync(handle, JSON.stringify(record), 'utf8');
      fs.closeSync(handle);
      return true;
    } catch { return false; }
  };
  if (claim()) return { ok: true, record };
  const existing = readRepoLock(repoRoot).record;
  if (existing?.pid && Number.isSafeInteger(existing.pid) && isPidAlive(existing.pid)) {
    onHolderActive(existing);
    return { ok: false, reason: 'held', holder: existing };
  }
  // Stale (dead pid) or unreadable claim: steal it exactly once.
  try { fs.rmSync(lockFile, { force: true }); } catch { /* ignore */ }
  if (claim()) return { ok: true, record };
  return { ok: false, reason: 'contended', holder: null };
}

/** Release only a claim that still belongs to `pid`. */
export function releaseRepoLock({ repoRoot, pid = process.pid } = {}) {
  try {
    const existing = JSON.parse(fs.readFileSync(repoLockPath(repoRoot), 'utf8') || '{}');
    if (Number(existing?.pid) === Number(pid)) fs.rmSync(repoLockPath(repoRoot), { force: true });
  } catch { /* absent or unreadable: nothing to release */ }
}
