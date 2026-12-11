// Sweep failed-install copies in the checkout. The updater retains rollback
// assets until the new release passes its health checks.

import fsp from 'node:fs/promises';
import path from 'node:path';

const SIZE_WALK_ENTRY_LIMIT = 400_000;
const FAILED_BACKUP_PATTERN = /^(?:dist|node_modules)\.failed(?:-.+)?$/u;

export function formatLeftoverBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${Math.round(value)} B`;
}

async function directorySize(dirPath, counter) {
  let entries;
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    if (counter.entries >= SIZE_WALK_ENTRY_LIMIT) {
      counter.truncated = true;
      return total;
    }
    counter.entries += 1;
    const child = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await directorySize(child, counter);
    } else if (entry.isFile()) {
      try {
        total += (await fsp.lstat(child)).size;
      } catch {
        /* A file that vanished mid-walk contributes nothing. */
      }
    }
  }
  return total;
}

/**
 * Read-only scan of direct children of the checkout root. Never follows a
 * symlink or junction: those are reported, not measured, and never deleted.
 */
export async function scanStaleBackups({
  repoRoot, now = Date.now(),
} = {}) {
  const items = [];
  let totalBytes = 0;
  const sizeCounter = { entries: 0, truncated: false };
  let entries = [];
  try {
    entries = await fsp.readdir(repoRoot, { withFileTypes: true });
  } catch {
    return { items, totalBytes, truncated: false, scannedAt: new Date(now).toISOString() };
  }
  for (const entry of entries) {
    if (!FAILED_BACKUP_PATTERN.test(entry.name)) continue;
    const target = path.join(repoRoot, entry.name);
    let stat;
    try {
      stat = await fsp.lstat(target);
    } catch {
      continue;
    }
    const link = stat.isSymbolicLink();
    const bytes = link ? 0 : await directorySize(target, sizeCounter);
    items.push({
      name: entry.name,
      kind: 'failed_backup',
      bytes,
      link,
      modifiedAt: new Date(Number(stat.mtimeMs || 0)).toISOString(),
      ageMs: Math.max(0, now - Number(stat.mtimeMs || 0)),
    });
    totalBytes += bytes;
  }
  items.sort((a, b) => b.bytes - a.bytes);
  return {
    items,
    totalBytes,
    truncated: sizeCounter.truncated,
    scannedAt: new Date(now).toISOString(),
  };
}

/**
 * Delete exactly the scanned items, re-checking the policy and the parent
 * directory for every entry so a stale scan can never escape the checkout.
 */
export async function removeStaleBackups({ repoRoot, items = [] } = {}) {
  const root = path.resolve(repoRoot);
  const removed = [];
  const failed = [];
  for (const item of items) {
    const name = String(item?.name || '');
    const target = path.resolve(root, name);
    if (path.dirname(target) !== root) {
      failed.push({ name, reason: 'outside_repo_root' });
      continue;
    }
    let stat;
    try {
      stat = await fsp.lstat(target);
    } catch {
      continue; // Already gone: nothing to report.
    }
    if (stat.isSymbolicLink()) {
      failed.push({ name, reason: 'symlink' });
      continue;
    }
    if (!FAILED_BACKUP_PATTERN.test(name)) {
      failed.push({ name, reason: 'no_longer_eligible' });
      continue;
    }
    try {
      await fsp.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
      removed.push({ name, kind: 'failed_backup', bytes: Number(item.bytes) || 0 });
    } catch {
      failed.push({ name, reason: 'in_use' });
    }
  }
  return { removed, failed, freedBytes: removed.reduce((sum, row) => sum + row.bytes, 0) };
}

/** Scan + delete, logging a single human-readable line each way. */
export async function sweepStaleBackups({ repoRoot, log = () => {}, now = Date.now() } = {}) {
  const scan = await scanStaleBackups({ repoRoot, now });
  if (scan.items.length === 0) return { ...scan, removed: [], failed: [], freedBytes: 0 };
  const result = await removeStaleBackups({ repoRoot, items: scan.items });
  if (result.removed.length > 0) {
    log(`cleared ${result.removed.length} leftover backup dir(s), freed ${formatLeftoverBytes(result.freedBytes)}: `
      + result.removed.map((row) => row.name).join(', '));
  }
  if (result.failed.length > 0) {
    log(`left ${result.failed.length} leftover backup dir(s) in place: `
      + result.failed.map((row) => `${row.name} (${row.reason})`).join(', '));
  }
  return { ...scan, ...result };
}
