import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function writeAtomicJson(filePath, value) {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(directory, 0o700); } catch {}
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch {}
    try {
      const directoryHandle = fs.openSync(directory, 'r');
      try { fs.fsyncSync(directoryHandle); } finally { fs.closeSync(directoryHandle); }
    } catch {}
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    try { fs.rmSync(temporary, { force: true }); } catch {}
  }
}
export function readJsonOr(filePath, fallback) {
  if (!fs.existsSync(filePath)) return structuredClone(fallback);
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    // F125: a missing database is normal, but an unreadable one is not. Falling
    // back here would let the next write replace real data with an empty
    // collection, so unreadable/corrupt state fails loudly instead.
    throw Object.assign(new Error('sidecar_storage_unreadable'), {
      code: 'sidecar_storage_unreadable', status: 500, cause: error,
    });
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw Object.assign(new Error('sidecar_storage_corrupt'), {
      code: 'sidecar_storage_corrupt', status: 500, cause: error,
    });
  }
}
