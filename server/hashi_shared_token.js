// HASHI Shared Token private store.
//
// Workbench used to be read-only for the HASHI Remote shared token: the value
// had to be exported as HASHI_REMOTE_SHARED_TOKEN or placed in a HASHI
// secrets.json by hand. This module owns the Workbench-private copy so the
// System Settings panel can save, clear and fingerprint the credential
// without ever returning the value over HTTP.
//
// Resolution order is deliberate and matches what operators expect:
//   1. HASHI_REMOTE_SHARED_TOKEN  (explicit operational override)
//   2. this private store         (configured in the Workbench UI)
//   3. inherited HASHI secrets    (existing installations keep working)
//
// ACL handling is fail-closed on Windows: the private directory must be
// restricted BEFORE the value is written, and an ACL failure is reported as a
// failed save rather than a partial success.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { tightenStateAcl } from './self_update_routes.js';
import { writeDurableFile } from './state_file_durability.js';

export const SHARED_TOKEN_MIN_LENGTH = 16;
export const SHARED_TOKEN_MAX_LENGTH = 512;
export const SHARED_TOKEN_STORE_FILENAME = 'shared-token.json';
// The credential lives in its own directory so the Windows ACL hardening below
// can be scoped to that directory alone. Hardening the shared Workbench state
// directory would recursively rewrite the ACL of every unrelated application
// file that happens to live there.
export const SHARED_TOKEN_STORE_DIRNAME = 'shared-token';

const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/u;
const UNUSUAL_SHAPE = /^[A-Za-z0-9_-]{64}$/u;

export class SharedTokenStoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SharedTokenStoreError';
    this.code = code;
  }
}

export function normalizeSharedToken(input) {
  return typeof input === 'string' ? input.trim() : '';
}

/**
 * Returns '' when valid, otherwise a stable machine-readable issue code.
 * Surrounding whitespace is trimmed by normalizeSharedToken before calling
 * this, so a pasted trailing newline is accepted while an embedded space or
 * control character is rejected instead of being persisted.
 */
export function sharedTokenIssue(input) {
  const value = normalizeSharedToken(input);
  if (!value) return 'missing';
  if (CONTROL_OR_SPACE.test(value)) return 'contains_whitespace_or_control';
  if (value.length < SHARED_TOKEN_MIN_LENGTH) return 'too_short';
  if (value.length > SHARED_TOKEN_MAX_LENGTH) return 'too_long';
  return '';
}

/** Non-reversible, stable identifier safe to display and to log. */
export function sharedTokenFingerprint(token) {
  const value = String(token || '');
  if (!value) return '';
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12);
}

/**
 * Identifier carried with one write, echoed back on every later read.
 *
 * A save whose answer never arrives can only be confirmed by proving that THIS
 * submission landed. The visible tail cannot prove it: a new value that ends in
 * the same four characters as the one already stored is indistinguishable by
 * tail, and the record's timestamp can move for reasons that have nothing to do
 * with this write. The write identifier removes the guesswork.
 */
export function normalizeSharedTokenWriteId(value) {
  const text = String(value || '').trim();
  return /^[A-Za-z0-9:_-]{1,80}$/.test(text) ? text : '';
}

/** Masked display form. The middle of the credential is never echoed. */
export function maskSharedToken(token) {
  const value = String(token || '');
  if (!value) return '';
  const tail = value.length >= 4 ? value.slice(-4) : '';
  return `••••${tail}`;
}

/** A 64-character base64url value is the common generated shape. */
export function sharedTokenFormatWarning(token) {
  return UNUSUAL_SHAPE.test(String(token || '')) ? '' : 'unusual_format';
}

export function resolveSharedTokenDirectory(stateDir) {
  return path.join(path.resolve(stateDir), SHARED_TOKEN_STORE_DIRNAME);
}

export function resolveSharedTokenPath(stateDir) {
  return path.join(resolveSharedTokenDirectory(stateDir), SHARED_TOKEN_STORE_FILENAME);
}

function readJsonFile(pathname) {
  let raw;
  try {
    raw = fs.readFileSync(pathname, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new SharedTokenStoreError('shared_token_store_unreadable', 'The private Shared Token store could not be read.');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new SharedTokenStoreError('shared_token_store_invalid', 'The private Shared Token store is not valid JSON.');
  }
}

function atomicWrite(pathname, payload) {
  fs.mkdirSync(path.dirname(pathname), { recursive: true, mode: 0o700 });
  const temporary = `${pathname}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeDurableFile(temporary, `${JSON.stringify(payload, null, 2)}\n`);
    fs.renameSync(temporary, pathname);
    try { fs.chmodSync(pathname, 0o600); } catch { /* Windows uses ACLs. */ }
  } finally {
    try { fs.rmSync(temporary, { force: true }); } catch { /* rename already moved it */ }
  }
}

export class SharedTokenStore {
  constructor({
    filePath,
    stateDir,
    env = process.env,
    platform = process.platform,
    tightenAcl = tightenStateAcl,
    now = () => new Date().toISOString(),
  } = {}) {
    this.env = env;
    this.platform = platform;
    this.tightenAcl = tightenAcl;
    this.now = now;
    this.filePath = path.resolve(filePath || resolveSharedTokenPath(stateDir || env.HASHI_WORKBENCH_STATE_DIR || path.join(process.cwd(), 'state', 'workbench')));
  }

  read() {
    const record = readJsonFile(this.filePath);
    if (!record) return { token: '', updated_at: '', write_id: '' };
    if (typeof record !== 'object' || Array.isArray(record)) {
      throw new SharedTokenStoreError('shared_token_store_invalid', 'The private Shared Token store has an unexpected shape.');
    }
    const token = typeof record.token === 'string' ? record.token.trim() : '';
    return {
      token,
      updated_at: typeof record.updated_at === 'string' ? record.updated_at : '',
      write_id: typeof record.write_id === 'string' ? record.write_id : '',
    };
  }

  async _restrictDirectory() {
    const directory = path.dirname(this.filePath);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (this.platform === 'win32') {
      // Only the dedicated credential directory is hardened. Its parent (the
      // general Workbench state directory) and every unrelated file in it keep
      // their existing ACL.
      const ok = await this.tightenAcl({ dir: directory });
      if (!ok) {
        throw new SharedTokenStoreError('shared_token_acl_failed', 'The private credential directory could not be restricted; nothing was saved.');
      }
      return;
    }
    try { fs.chmodSync(directory, 0o700); }
    catch {
      throw new SharedTokenStoreError('shared_token_acl_failed', 'The private credential directory could not be restricted; nothing was saved.');
    }
  }

  async save(input, { writeId = '' } = {}) {
    const issue = sharedTokenIssue(input);
    if (issue) {
      throw new SharedTokenStoreError('shared_token_invalid', `The Shared Token is not valid (${issue}).`);
    }
    const token = normalizeSharedToken(input);
    await this._restrictDirectory();
    const record = {
      schema_version: 1,
      token,
      updated_at: this.now(),
      write_id: normalizeSharedTokenWriteId(writeId) || crypto.randomUUID(),
    };
    atomicWrite(this.filePath, record);
    return { token, updated_at: record.updated_at, write_id: record.write_id };
  }

  async clear({ writeId = '' } = {}) {
    await this._restrictDirectory();
    const record = {
      schema_version: 1,
      token: '',
      updated_at: this.now(),
      write_id: normalizeSharedTokenWriteId(writeId) || crypto.randomUUID(),
    };
    atomicWrite(this.filePath, record);
    return { token: '', updated_at: record.updated_at, write_id: record.write_id };
  }

  /** Best-effort inherited credentials, evaluated only after the private copy. */
  inheritedToken() {
    const candidates = [
      this.env.HASHI_WORKBENCH_SECRETS_FILE,
      this.env.HASHI_SECRETS_FILE,
      this.env.HASHI_ROOT ? path.join(this.env.HASHI_ROOT, 'secrets.json') : '',
    ].filter(Boolean);
    for (const candidate of candidates) {
      let data;
      try {
        data = readJsonFile(path.resolve(candidate));
      } catch {
        return '';
      }
      const token = String(data?.hashi_remote_shared_token || '').trim();
      if (token) return token;
    }
    return '';
  }

  /**
   * Describe the effective credential without ever returning it. The state is
   * recomputed on every call so an external edit of the inherited secrets file
   * is reflected without restarting Workbench.
   */
  describe() {
    const envToken = String(this.env.HASHI_REMOTE_SHARED_TOKEN || '').trim();
    if (envToken) {
      // Name the variable in its own field so the panel can say which lock is
      // in force without parsing prose, and so every entry point agrees.
      return this._describeToken(envToken, {
        source: 'environment', env_locked: true, updated_at: '', env_name: 'HASHI_REMOTE_SHARED_TOKEN',
      });
    }
    let stored;
    try {
      stored = this.read();
    } catch (error) {
      return {
        configured: false,
        source: 'invalid',
        env_locked: false,
        masked: '',
        fingerprint: '',
        updated_at: '',
        write_id: '',
        error_code: error?.code || 'shared_token_store_unreadable',
      };
    }
    if (stored.token) {
      return this._describeToken(stored.token, {
        source: 'workbench', env_locked: false, updated_at: stored.updated_at, write_id: stored.write_id || '',
      });
    }
    // A clear keeps the record and only empties its token, so the record still
    // names the write that emptied it. Both states that clear can produce --
    // falling back to an inherited credential, or having none at all -- have to
    // carry that id: otherwise a panel whose clear receipt timed out can never
    // confirm the clear, because every later read looks like it came before it.
    const clearedWriteId = stored.write_id || '';
    const clearedUpdatedAt = stored.updated_at || '';
    const inherited = this.inheritedToken();
    if (inherited) {
      return this._describeToken(inherited, {
        source: 'inherited', env_locked: false, updated_at: clearedUpdatedAt, write_id: clearedWriteId,
      });
    }
    return {
      configured: false,
      source: 'missing',
      env_locked: false,
      masked: '',
      fingerprint: '',
      updated_at: clearedUpdatedAt,
      write_id: clearedWriteId,
      error_code: '',
    };
  }

  _describeToken(token, { source, env_locked, updated_at, env_name = '', write_id = '' }) {
    return {
      configured: true,
      source,
      env_locked,
      env_name,
      masked: maskSharedToken(token),
      fingerprint: sharedTokenFingerprint(token),
      updated_at,
      // The id of the write that produced the state being described: the save
      // that stored a Workbench value, or the clear that emptied the store and
      // left this inherited/none state behind. It lets a panel tell "my write
      // landed" apart from "an old value that looks the same".
      write_id,
      format_warning: sharedTokenFormatWarning(token),
      error_code: '',
    };
  }
}
