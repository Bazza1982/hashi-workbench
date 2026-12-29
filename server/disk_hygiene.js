// Bounded disk hygiene for the two Workbench directories that grow without a
// writer-side cap: exported diagnostics bundles (`diagnostics/*.zip`, one new
// file per export) and the rotated log siblings (`logs/*.jsonl.<n>`).
//
// The log writer already rotates its own file (`debug_log.cjs`), and the
// self-updater keeps a single fixed-name rollback generation
// (`dist.pre-update` / `node_modules.pre-update`), so neither needs a copy
// here. What was missing is a sweep over the directories themselves, run at
// start and on an interval, so a long-lived install does not accumulate.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DIAGNOSTICS_KEEP = 10;
export const DIAGNOSTICS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const ROTATED_LOG_KEEP = 60;
export const ROTATED_LOG_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
// Windows stall traces (`workbench-stall-*.etl`) are only useful for the
// incident that produced them and have no writer-side cap.
export const STALL_TRACE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
// A file written seconds ago may still be open by the process that created it.
export const WRITE_GRACE_MS = 60 * 1000;

// The exporter writes every bundle as `workbench-diagnostics-<ISO stamp>.zip`
// (scripts/export_diagnostics.mjs). Only that shape is ours to reclaim: an
// archive a person named by hand and dropped into the same directory (e.g.
// `workbench-diagnostics-team-archive.zip`) is not ours to delete, even
// inside the managed directory (round 3).
const DIAGNOSTICS_FILE = /^workbench-diagnostics-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.zip$/;
// Only rotated siblings carry a numeric suffix; the live `<component>.jsonl`
// is deliberately left alone.
const ROTATED_LOG_FILE = /\.(jsonl|log)\.\d+$/;
const STALL_TRACE_FILE = /^workbench-stall-.+\.etl$/;
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

// Delete archives that are beyond `keep` newest, older than `maxAgeMs`, or
// both. Files modified inside `graceMs` are never touched and `keepPath` is
// always spared, so an export that is still being written survives its own
// sweep. Returns the deleted paths.
export function sweepArchives(directory, options = {}) {
  const keep = Math.max(0, Number.isSafeInteger(options.keep) ? options.keep : 10);
  const maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : 0;
  const graceMs = Number.isFinite(options.graceMs) ? options.graceMs : WRITE_GRACE_MS;
  const match = typeof options.match === 'function' ? options.match : () => true;
  const now = Number.isFinite(options.now) ? options.now : Date.now();

  let entries = [];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }

  const spared = new Set();
  if (options.keepPath) spared.add(path.resolve(options.keepPath));

  const candidates = [];
  for (const entry of entries) {
    if (!entry.isFile() || !match(entry.name)) continue;
    const filePath = path.join(directory, entry.name);
    if (spared.has(path.resolve(filePath))) continue;
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (now - stat.mtimeMs < graceMs) continue;
    candidates.push({ filePath, modified: stat.mtimeMs });
  }

  candidates.sort((left, right) => right.modified - left.modified);
  const budget = Math.max(0, keep - spared.size);
  const removed = [];
  candidates.forEach((entry, index) => {
    const tooMany = index >= budget;
    const tooOld = maxAgeMs > 0 && now - entry.modified > maxAgeMs;
    if (!tooMany && !tooOld) return;
    try {
      fs.rmSync(entry.filePath, { force: true });
      removed.push(entry.filePath);
    } catch {
      // Best effort: a locked file is retried on the next sweep.
    }
  });
  return removed;
}

export function sweepDiagnostics(directory, options = {}) {
  return sweepArchives(directory, {
    keep: DIAGNOSTICS_KEEP,
    maxAgeMs: DIAGNOSTICS_MAX_AGE_MS,
    match: name => DIAGNOSTICS_FILE.test(name),
    ...options,
  });
}

export function sweepRotatedLogs(directory, options = {}) {
  return sweepArchives(directory, {
    keep: ROTATED_LOG_KEEP,
    maxAgeMs: ROTATED_LOG_MAX_AGE_MS,
    match: name => ROTATED_LOG_FILE.test(name),
    ...options,
  });
}

// Age-only sweep for stall traces: a trace older than the retention window is
// removed, anything inside the write grace window is kept, and unrelated
// `.etl` files are never matched.
export function sweepStallTraces(directory, options = {}) {
  return sweepArchives(directory, {
    keep: Number.MAX_SAFE_INTEGER,
    maxAgeMs: STALL_TRACE_MAX_AGE_MS,
    match: name => STALL_TRACE_FILE.test(name),
    ...options,
  });
}

// One resolver for the directory the Workbench owns. The expiry sweep and the
// export that writes the bundles must agree on it: when they disagreed the
// sweep kept scanning the checkout while the bundles piled up under the state
// directory (or the other way round), so nothing was ever reclaimed.
export function resolveDiagnosticsDir({ root = path.resolve(MODULE_DIR, '..') } = {}) {
  if (process.env.HASHI_WORKBENCH_DIAGNOSTICS_DIR) {
    return path.resolve(process.env.HASHI_WORKBENCH_DIAGNOSTICS_DIR);
  }
  if (process.env.HASHI_WORKBENCH_STATE_DIR) {
    return path.join(path.resolve(process.env.HASHI_WORKBENCH_STATE_DIR), 'diagnostics');
  }
  return path.join(root, 'diagnostics');
}

function comparableDir(directory) {
  return path.resolve(directory).replace(/\\/g, '/').toLowerCase();
}

export function isManagedDiagnosticsDir(directory, { root } = {}) {
  if (!directory) return false;
  return comparableDir(directory) === comparableDir(resolveDiagnosticsDir({ root }));
}

// Only the Workbench-managed directory is swept. A directory a person chose
// with --out (a team archive folder, a share) only receives the bundle this
// run writes; nothing in it is ever deleted by hygiene.
export function sweepManagedDiagnostics(directory, options = {}) {
  if (!isManagedDiagnosticsDir(directory, { root: options.root })) {
    return { removed: [], skipped: 'not_managed' };
  }
  return sweepDiagnostics(directory, options);
}

// Mirrors `defaultLogPath` in debug_log.cjs so the sweep looks where the
// writer actually writes.
export function defaultDirectories(root = path.resolve(MODULE_DIR, '..')) {
  const diagnostics = resolveDiagnosticsDir({ root });
  const observability = process.env.HASHI_WORKBENCH_OBSERVABILITY_DIR;
  const stateDir = process.env.HASHI_WORKBENCH_STATE_DIR;
  const logs = observability
    ? path.resolve(observability)
    : stateDir
      ? path.join(path.resolve(stateDir), 'logs')
      : path.join(root, 'state', 'logs');
  return { diagnostics, logs };
}

// Stall traces are written next to the diagnostics bundles
// (`state/diagnostics/workbench-stall-*.etl`), which is where the recorded
// stalls actually piled up; an older install may still hold them under `logs`.
// Sweep both, once per directory, so neither location is missed.
function stallTraceDirectories(directories) {
  const seen = new Set();
  const result = [];
  for (const directory of [directories.diagnostics, directories.logs]) {
    if (!directory) continue;
    const key = comparableDir(directory);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(directory);
  }
  return result;
}

export function sweepWorkbenchDisk(options = {}) {
  const directories = options.directories || defaultDirectories(options.root);
  return {
    diagnostics: sweepDiagnostics(directories.diagnostics, options),
    logs: sweepRotatedLogs(directories.logs, options),
    stallTraces: stallTraceDirectories(directories)
      .flatMap((directory) => sweepStallTraces(directory, options)),
  };
}

export default {
  DIAGNOSTICS_KEEP,
  DIAGNOSTICS_MAX_AGE_MS,
  ROTATED_LOG_KEEP,
  ROTATED_LOG_MAX_AGE_MS,
  STALL_TRACE_MAX_AGE_MS,
  WRITE_GRACE_MS,
  sweepArchives,
  sweepDiagnostics,
  sweepRotatedLogs,
  sweepStallTraces,
  defaultDirectories,
  resolveDiagnosticsDir,
  isManagedDiagnosticsDir,
  sweepManagedDiagnostics,
  sweepWorkbenchDisk,
};
