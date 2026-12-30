// Durability for the small JSON state files Workbench keeps on disk.
//
// An unexpected power cut (2026-12-30 14:33 on MSI) left state/connections.json
// as 1067 NUL bytes: NTFS had published the directory entry before the data
// blocks reached the platter, and the atomic rename made that half-written file
// visible. Two properties keep a state file usable across that failure:
//
//   * every write goes through ONE open descriptor that is fsynced before the
//     rename publishes it, so the name never points at unflushed data;
//   * a file that no longer parses is moved aside (never silently overwritten)
//     and reported, so the reader can rebuild from its seed instead of throwing
//     on every call and deadlocking whatever waited on it.
import crypto from 'node:crypto';
import fs from 'node:fs';

/**
 * Write `data` to `filePath`, flush it to stable storage, then close it.
 *
 * `io` is the injectable file-system surface the stores already accept in
 * tests; it defaults to the real module.
 */
export function writeDurableFile(filePath, data, { io = fs, encoding = 'utf8', mode = 0o600 } = {}) {
  const descriptor = io.openSync(filePath, 'wx', mode);
  try {
    io.writeFileSync(descriptor, data, encoding);
    io.fsyncSync(descriptor);
  } finally {
    io.closeSync(descriptor);
  }
}

/**
 * The sibling temp name for one publish attempt: unique per write, so a retry
 * after a failed attempt never collides with the residue of the last one.
 */
export function uniqueStateTempPath(filePath) {
  return `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
}

/**
 * Publish `data` at `filePath`: write + fsync a unique sibling temp file, then
 * rename it into place.
 *
 * `wx` (inside writeDurableFile) refuses to reuse an existing name, so the
 * temp path must be unique per attempt — a fixed `<target>.<pid>.tmp` turns
 * one transient failure (EPERM on rename, EIO on fsync) into a permanent
 * EEXIST for every later save in the same process. Whatever fails before the
 * rename publishes the file, the temp file this attempt created is removed, so
 * the next attempt starts clean instead of finding residue in the way.
 */
export function publishDurableFile(filePath, data, {
  io = fs, encoding = 'utf8', mode = 0o600, temporary = uniqueStateTempPath(filePath),
} = {}) {
  let published = false;
  try {
    writeDurableFile(temporary, data, { io, encoding, mode });
    io.renameSync(temporary, filePath);
    published = true;
  } finally {
    if (!published) {
      const cleanup = typeof io.unlinkSync === 'function' ? io : fs;
      try { cleanup.unlinkSync(temporary); } catch { /* never created, or already gone */ }
    }
  }
}

/**
 * Move a state file that failed to parse out of the way and report it.
 *
 * The original bytes are preserved as `<file>.corrupt-<timestamp>` for the
 * operator to inspect; the caller then treats the state as absent. A rename
 * that fails (locked file, vanished file) never makes the read fail — the
 * caller still gets "absent" and the reason is logged.
 */
export function quarantineCorruptStateFile(pathname, { io = fs, log = null, reason = '' } = {}) {
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  const isolated = `${pathname}.corrupt-${stamp}`;
  let moved = false;
  try {
    io.renameSync(pathname, isolated);
    moved = true;
  } catch { /* the reader still recovers; only the evidence is lost */ }
  const detail = { path: pathname, isolated: moved ? isolated : null, reason: String(reason || '') };
  if (typeof log === 'function') {
    try { log('state_file_corrupt_isolated', detail); } catch { /* diagnostics never fail a read */ }
  } else {
    try {
      console.warn(`[workbench] state file is not valid JSON and was isolated: ${isolated}${detail.reason ? ` (${detail.reason})` : ''}`);
    } catch { /* logging never fails a read */ }
  }
  return moved ? isolated : null;
}
