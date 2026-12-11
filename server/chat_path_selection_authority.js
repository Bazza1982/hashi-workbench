import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A native file selection is authorised by the Electron main process, which
// is the only boundary that can open the operating system picker. The server
// cannot see Electron's in-memory registry, so the trusted native boundary
// issues a short-lived, server-verifiable capability (an HMAC proof over the
// exact selection fields) using a secret shared only between the Workbench
// server and Electron main on this machine. Browser-supplied attachment IDs,
// paths and `path_grant` flags are never treated as authority.

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKBENCH_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');

const SECRET_SCHEMA_VERSION = 1;
const SECRET_BYTES = 32;
// v2 signs the whole object identity (device, inode, size, mtime, ctime)
// instead of the device/inode pair, which a re-created file can repeat.
const PROOF_SCHEMA_VERSION = 2;
const NOTICE_SCHEMA_VERSION = 1;

// Selection records expire with the same TTL as the Electron registry.
export const CHAT_PATH_SELECTION_TTL_MS = 4 * 60 * 60 * 1000;

export function selectionProofPayload(record) {
  const identity = record?.target_identity || {};
  return JSON.stringify({
    v: PROOF_SCHEMA_VERSION,
    attachment_id: String(record?.attachment_id || ''),
    owner_id: String(record?.owner_id ?? ''),
    resolved_path: String(record?.resolved_path || ''),
    device: String(identity.device || ''),
    inode: String(identity.inode || ''),
    size: String(identity.size || ''),
    mtime_ns: String(identity.mtime_ns || ''),
    ctime_ns: String(identity.ctime_ns || ''),
    is_dir: Boolean(record?.is_dir),
    reference_mode: String(record?.reference_mode || 'live'),
    issued_at_ms: Number(record?.issued_at_ms || 0),
    usage_scope: String(record?.usage_scope || ''),
  });
}

export function issueSelectionProof(secret, record) {
  return crypto.createHmac('sha256', secret)
    .update(selectionProofPayload(record))
    .digest('hex');
}

export function verifySelectionProof(secret, record, { nowMs = Date.now() } = {}) {
  const issuedAt = Number(record?.issued_at_ms || 0);
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) return false;
  if (nowMs - issuedAt > CHAT_PATH_SELECTION_TTL_MS || issuedAt - nowMs > 60_000) return false;
  const expected = issueSelectionProof(secret, record);
  const actual = String(record?.selection_proof || '');
  const expectedBytes = Buffer.from(expected, 'hex');
  const actualBytes = Buffer.from(actual, 'hex');
  return expectedBytes.length === SECRET_BYTES
    && actualBytes.length === expectedBytes.length
    && crypto.timingSafeEqual(expectedBytes, actualBytes);
}

// The same local secret signs native-boundary notifications (for example
// selection revocation after a release). Never accept unsigned notifications
// from browser callers.
export function signSelectionNotice(secret, kind, values) {
  const payload = JSON.stringify({ v: NOTICE_SCHEMA_VERSION, kind, values });
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export function verifySelectionNotice(secret, kind, values, signature) {
  const expected = signSelectionNotice(secret, kind, values);
  const expectedBytes = Buffer.from(expected, 'hex');
  const actualBytes = Buffer.from(String(signature || ''), 'hex');
  return actualBytes.length === expectedBytes.length
    && crypto.timingSafeEqual(expectedBytes, actualBytes);
}

const REVOCATION_SCHEMA_VERSION = 1;

// A released selection must stay revoked for as long as its proof could still
// be presented. Keeping the fact only in process memory would let a server
// restart accept a proof the user already released, so revoked selection IDs
// are written to disk (fsync + rename) before the notification is confirmed.
export function createSelectionRevocationStore({
  filePath,
  ttlMs = CHAT_PATH_SELECTION_TTL_MS,
  fsImpl = fs,
  nowMs = () => Date.now(),
} = {}) {
  if (!filePath) throw new TypeError('createSelectionRevocationStore requires a filePath');
  let cache = null;

  function unreadable() {
    const error = new Error('revocation_state_unreadable');
    error.code = 'revocation_state_unreadable';
    return error;
  }

  function load() {
    if (cache) return cache;
    const map = new Map();
    let raw;
    try {
      raw = fsImpl.readFileSync(filePath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        cache = map;
        return map;
      }
      // Never guess: unreadable revocation state must not silently re-authorise
      // a selection the user already released.
      throw unreadable();
    }
    try {
      const value = JSON.parse(raw);
      if (
        value?.schema_version === REVOCATION_SCHEMA_VERSION
        && value.revoked
        && typeof value.revoked === 'object'
      ) {
        for (const [id, revokedAt] of Object.entries(value.revoked)) {
          if (typeof id === 'string' && Number.isFinite(revokedAt)) map.set(id, Number(revokedAt));
        }
      } else {
        throw unreadable();
      }
    } catch {
      throw unreadable();
    }
    cache = map;
    return map;
  }

  function persist(map) {
    const payload = `${JSON.stringify({
      schema_version: REVOCATION_SCHEMA_VERSION,
      revoked: Object.fromEntries([...map.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))),
    })}\n`;
    fsImpl.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    let handle;
    try {
      handle = fsImpl.openSync(temporary, 'wx', 0o600);
      fsImpl.writeFileSync(handle, payload);
      fsImpl.fsyncSync(handle);
      fsImpl.closeSync(handle);
      handle = undefined;
      fsImpl.renameSync(temporary, filePath);
      try { fsImpl.chmodSync(filePath, 0o600); } catch { /* best effort */ }
    } finally {
      if (handle !== undefined) { try { fsImpl.closeSync(handle); } catch { /* best effort */ } }
      try { fsImpl.rmSync(temporary, { force: true }); } catch { /* best effort */ }
    }
  }

  function prune(now = nowMs()) {
    const map = load();
    let changed = false;
    for (const [id, revokedAt] of map) {
      if (!Number.isFinite(revokedAt) || now - revokedAt > ttlMs) {
        map.delete(id);
        changed = true;
      }
    }
    if (changed) persist(map);
    return map;
  }

  return {
    isRevoked(attachmentId) {
      const revokedAt = load().get(String(attachmentId || ''));
      if (revokedAt === undefined) return false;
      return nowMs() - revokedAt <= ttlMs;
    },
    // Durable before returning: callers confirm the release only after this
    // write succeeded, otherwise the fact must stay queued on their side.
    revoke(attachmentIds) {
      const map = load();
      const now = nowMs();
      let changed = 0;
      for (const id of attachmentIds) {
        const value = String(id || '');
        if (!value) continue;
        map.set(value, now);
        changed += 1;
      }
      prune(now);
      persist(map);
      return changed;
    },
    prune,
    get size() {
      return load().size;
    },
  };
}

function writeSecretFile(secretPath, secret) {
  const payload = `${JSON.stringify({
    schema_version: SECRET_SCHEMA_VERSION,
    key_b64: secret.toString('base64'),
    created_at: new Date().toISOString(),
  }, null, 2)}\n`;
  const temporary = `${secretPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, payload);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, secretPath);
    try { fs.chmodSync(secretPath, 0o600); } catch { /* best effort */ }
  } finally {
    if (handle !== undefined) { try { fs.closeSync(handle); } catch { /* best effort */ } }
    try { fs.rmSync(temporary, { force: true }); } catch { /* best effort */ }
  }
}

export function loadOrCreateSelectionSecret({ stateDir, env = process.env, fsImpl = fs } = {}) {
  const stateRoot = path.resolve(
    stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_WORKBENCH_STATE_DIR,
  );
  const secretPath = path.join(stateRoot, 'chat-path-selection-secret.json');
  try {
    fsImpl.mkdirSync(path.dirname(secretPath), { recursive: true, mode: 0o700 });
  } catch { /* directory may already exist */ }
  let secret = null;
  try {
    const value = JSON.parse(fsImpl.readFileSync(secretPath, 'utf8'));
    const key = Buffer.from(String(value.key_b64 || ''), 'base64');
    if (value.schema_version === SECRET_SCHEMA_VERSION && key.length === SECRET_BYTES) {
      secret = key;
    }
  } catch {
    secret = null;
  }
  if (secret === null) {
    secret = crypto.randomBytes(SECRET_BYTES);
    writeSecretFile(secretPath, secret);
  }
  return { secret, secretPath };
}
