// Per-connection HASHI admin token.
//
// The command panel reaches HASHI through the Remote gateway. The Remote
// authenticates the Workbench with the Shared Token (HMAC) and injects the
// *local* instance's admin credential on its own loopback hop. When that local
// credential is unavailable, `/api/admin/command` answers 403 and a configured
// Workbench admin token is the only credential left that can identify this
// Workbench to the instance it selected.
//
// Two properties matter and both are structural here:
//
//   * the credential belongs to ONE connection. A process-wide token would be
//     offered to whichever instance happens to be selected, which is the
//     cross-instance exposure the earlier attempt was rejected for;
//   * the value never leaves this module through the API. Only a fingerprint
//     and a masked form are ever produced for display.
//
// The value is stored beside the Shared Token in the same hardened directory,
// so the ACL rule is the one already proven for Workbench credentials.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { tightenStateAcl } from './self_update_routes.js';
import { resolveSharedTokenDirectory } from './hashi_shared_token.js';
import { writeDurableFile } from './state_file_durability.js';

export const CONNECTION_ADMIN_TOKEN_STORE_FILENAME = 'connection-admin-tokens.json';
export const CONNECTION_ADMIN_TOKEN_MIN_LENGTH = 16;
export const CONNECTION_ADMIN_TOKEN_MAX_LENGTH = 512;
// An explicit operational override, useful for A/B testing and for deployments
// that inject credentials instead of pasting them into the panel. Its entries
// carry the same endpoint binding as a saved one:
//
//   {"hashi4": {"token": "…", "remote_url": "https://hashi4.example:8773"}}
//
// A bare string entry names no endpoint, so it is never submitted — the value
// is kept and reported as unbound, never guessed onto whichever connection
// happens to be selected.
export const CONNECTION_ADMIN_TOKENS_ENV = 'HASHI_WORKBENCH_CONNECTION_ADMIN_TOKENS_JSON';

const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/u;
const CONNECTION_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

export class ConnectionAdminTokenStoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ConnectionAdminTokenStoreError';
    this.code = code;
  }
}

export function normalizeConnectionAdminToken(input) {
  return typeof input === 'string' ? input.trim() : '';
}

/** '' when valid, otherwise a stable machine-readable issue code. */
export function connectionAdminTokenIssue(input) {
  const value = normalizeConnectionAdminToken(input);
  if (!value) return 'missing';
  if (CONTROL_OR_SPACE.test(value)) return 'contains_whitespace_or_control';
  if (value.length < CONNECTION_ADMIN_TOKEN_MIN_LENGTH) return 'too_short';
  if (value.length > CONNECTION_ADMIN_TOKEN_MAX_LENGTH) return 'too_long';
  return '';
}

export function connectionAdminTokenFingerprint(token) {
  const value = String(token || '');
  if (!value) return '';
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12);
}

export function maskConnectionAdminToken(token) {
  const value = String(token || '');
  if (!value) return '';
  return `••••${value.length >= 4 ? value.slice(-4) : ''}`;
}

/**
 * One canonical form per endpoint, so "http://host:8771/" and
 * "http://HOST:8771" describe the same binding.
 */
export function normalizeRemoteUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    const port = url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '');
    return `${url.protocol}//${host}${port ? `:${port}` : ''}`;
  } catch {
    return raw.toLowerCase();
  }
}

/**
 * A replayable admin credential may only travel where the hop is confidential.
 * HTTPS qualifies; over plain HTTP only a loopback endpoint does, because that
 * traffic never leaves the machine.
 */
export function adminTokenTransportAllowed(remoteUrl) {
  let url;
  try { url = new URL(String(remoteUrl || '')); } catch { return false; }
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  const host = url.hostname.toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

export function resolveConnectionAdminTokenPath(stateDir) {
  return path.join(resolveSharedTokenDirectory(stateDir), CONNECTION_ADMIN_TOKEN_STORE_FILENAME);
}

function readJsonFile(pathname) {
  let raw;
  try {
    raw = fs.readFileSync(pathname, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new ConnectionAdminTokenStoreError(
      'connection_admin_token_store_unreadable',
      'The private connection credential store could not be read.',
    );
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new ConnectionAdminTokenStoreError(
      'connection_admin_token_store_invalid',
      'The private connection credential store is not valid JSON.',
    );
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

/**
 * Token per connection ID.
 *
 * A record is `{ schema_version: 1, tokens: { <id>: { token, updated_at } } }`.
 * Unknown or legacy shapes are refused rather than interpreted, so a corrupted
 * store can never be read as "no credential configured anywhere".
 */
export class ConnectionAdminTokenStore {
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
    this.filePath = path.resolve(
      filePath
      || env.HASHI_WORKBENCH_CONNECTION_ADMIN_TOKENS_FILE
      || resolveConnectionAdminTokenPath(
        stateDir || env.HASHI_WORKBENCH_STATE_DIR || path.join(process.cwd(), 'state', 'workbench'),
      ),
    );
  }

  _environmentTokens() {
    const raw = String(this.env[CONNECTION_ADMIN_TOKENS_ENV] || '').trim();
    if (!raw) return {};
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return {}; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const tokens = {};
    for (const [id, value] of Object.entries(parsed)) {
      const key = String(id || '').trim().toLowerCase();
      if (!CONNECTION_ID.test(key)) continue;
      // Two shapes are accepted: an object that names the endpoint the
      // credential belongs to, and a bare string. The bare string is legacy and
      // is treated as unbound — see the endpoint check in get()/describe().
      const entry = value && typeof value === 'object' && !Array.isArray(value)
        ? value
        : { token: value };
      const token = normalizeConnectionAdminToken(entry.token);
      if (!token) continue;
      tokens[key] = {
        token,
        remoteUrl: String(entry.remote_url ?? entry.remoteUrl ?? entry.url ?? ''),
      };
    }
    return tokens;
  }

  read() {
    const record = readJsonFile(this.filePath);
    if (!record) return { schema_version: 1, tokens: {} };
    if (typeof record !== 'object' || Array.isArray(record)) {
      throw new ConnectionAdminTokenStoreError(
        'connection_admin_token_store_invalid',
        'The private connection credential store has an unexpected shape.',
      );
    }
    const tokens = {};
    const source = record.tokens;
    if (source !== undefined) {
      if (!source || typeof source !== 'object' || Array.isArray(source)) {
        throw new ConnectionAdminTokenStoreError(
          'connection_admin_token_store_invalid',
          'The private connection credential store has an unexpected shape.',
        );
      }
      for (const [id, entry] of Object.entries(source)) {
        const key = String(id || '').trim().toLowerCase();
        if (!CONNECTION_ID.test(key)) continue;
        const token = normalizeConnectionAdminToken(entry?.token);
        if (!token) continue;
        tokens[key] = {
          token,
          remote_url: String(entry?.remote_url || ''),
          updated_at: String(entry?.updated_at || ''),
        };
      }
    }
    return { schema_version: 1, tokens };
  }

  /**
   * The credential for one connection, bound to the endpoint it was saved for.
   *
   * A connection's address can be edited by hand or replaced by a discovery
   * answer, and the same connection ID would then carry the credential to a
   * different machine. The binding makes that impossible: an address that does
   * not match the one recorded at save time yields no credential at all, so a
   * re-point cannot replay an old target's secret at a new one.
   */
  get(connectionId, remoteUrl) {
    const id = String(connectionId || '').trim().toLowerCase();
    if (!id) return '';
    const bound = normalizeRemoteUrl(remoteUrl);
    const fromEnv = this._environmentTokens()[id];
    if (fromEnv) {
      // An injected credential is offered only to the endpoint it names. An
      // entry that names none cannot be confirmed against this connection, so
      // it is never sent: an unconfirmed target is exactly the replay the
      // binding exists to prevent, and an environment variable is a credential
      // source like any other.
      const declared = normalizeRemoteUrl(fromEnv.remoteUrl);
      return declared && bound && declared === bound ? fromEnv.token : '';
    }
    try {
      const entry = this.read().tokens[id];
      if (!entry?.token) return '';
      if (!bound || normalizeRemoteUrl(entry.remote_url) !== bound) return '';
      return entry.token;
    } catch {
      // An unreadable store must not silently fall through to "no credential":
      // the caller reports the failure instead of guessing.
      throw new ConnectionAdminTokenStoreError(
        'connection_admin_token_store_unreadable',
        'The private connection credential store could not be read.',
      );
    }
  }

  /** Effective state for one connection, without the value. */
  describe(connectionId, remoteUrl) {
    const id = String(connectionId || '').trim().toLowerCase();
    if (!id) return { configured: false, source: 'missing', masked: '', fingerprint: '' };
    const fromEnv = this._environmentTokens()[id];
    if (fromEnv) {
      const declared = normalizeRemoteUrl(fromEnv.remoteUrl);
      const askedUrl = normalizeRemoteUrl(remoteUrl);
      if (!declared) {
        // Nothing to bind to: the value is held but never submitted, and the
        // operator is told why instead of seeing "configured".
        return {
          configured: false,
          source: 'environment_unbound',
          env_locked: true,
          unbound: true,
          masked: maskConnectionAdminToken(fromEnv.token),
          fingerprint: connectionAdminTokenFingerprint(fromEnv.token),
        };
      }
      if (!askedUrl || askedUrl !== declared) {
        return {
          configured: false,
          source: 'stale_endpoint',
          stale: true,
          env_locked: true,
          masked: maskConnectionAdminToken(fromEnv.token),
          fingerprint: connectionAdminTokenFingerprint(fromEnv.token),
          bound_remote_url: fromEnv.remoteUrl,
        };
      }
      return {
        configured: true,
        source: 'environment',
        env_locked: true,
        masked: maskConnectionAdminToken(fromEnv.token),
        fingerprint: connectionAdminTokenFingerprint(fromEnv.token),
        bound_remote_url: fromEnv.remoteUrl,
      };
    }
    let token = '';
    let updatedAt = '';
    let boundUrl = '';
    try {
      const entry = this.read().tokens[id];
      token = entry?.token || '';
      updatedAt = entry?.updated_at || '';
      boundUrl = entry?.remote_url || '';
    } catch {
      return {
        configured: false,
        source: 'invalid',
        env_locked: false,
        masked: '',
        fingerprint: '',
        updated_at: '',
      };
    }
    if (!token) {
      return { configured: false, source: 'missing', env_locked: false, masked: '', fingerprint: '', updated_at: '' };
    }
    const asked = normalizeRemoteUrl(remoteUrl);
    const bound = normalizeRemoteUrl(boundUrl);
    if (!bound || (asked && asked !== bound)) {
      // Saved for a different endpoint (or for none). It is not offered, and it
      // is not silently treated as valid either: the operator is told to
      // confirm the credential for this address.
      return {
        configured: false,
        source: 'stale_endpoint',
        stale: true,
        env_locked: false,
        masked: maskConnectionAdminToken(token),
        fingerprint: connectionAdminTokenFingerprint(token),
        bound_remote_url: boundUrl,
        updated_at: updatedAt,
      };
    }
    return {
      configured: true,
      source: 'workbench',
      env_locked: false,
      masked: maskConnectionAdminToken(token),
      fingerprint: connectionAdminTokenFingerprint(token),
      bound_remote_url: boundUrl,
      updated_at: updatedAt,
    };
  }

  async _restrictDirectory() {
    const directory = path.dirname(this.filePath);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (this.platform === 'win32') {
      const ok = await this.tightenAcl({ dir: directory });
      if (!ok) {
        throw new ConnectionAdminTokenStoreError(
          'connection_admin_token_acl_failed',
          'The private credential directory could not be restricted; nothing was saved.',
        );
      }
      return;
    }
    try { fs.chmodSync(directory, 0o700); }
    catch {
      throw new ConnectionAdminTokenStoreError(
        'connection_admin_token_acl_failed',
        'The private credential directory could not be restricted; nothing was saved.',
      );
    }
  }

  async _write(tokens) {
    const payload = { schema_version: 1, tokens };
    atomicWrite(this.filePath, payload);
    return payload;
  }

  async save(connectionId, input, { remoteUrl, assertEndpoint } = {}) {
    const id = String(connectionId || '').trim().toLowerCase();
    if (!CONNECTION_ID.test(id)) {
      throw new ConnectionAdminTokenStoreError(
        'connection_admin_token_connection_invalid',
        'A valid connection ID is required.',
      );
    }
    if (this.describe(id).env_locked) {
      throw new ConnectionAdminTokenStoreError(
        'connection_admin_token_env_locked',
        `${CONNECTION_ADMIN_TOKENS_ENV} configures this connection and takes precedence.`,
      );
    }
    const issue = connectionAdminTokenIssue(input);
    if (issue) {
      throw new ConnectionAdminTokenStoreError(
        'connection_admin_token_invalid',
        `The admin token is not valid (${issue}).`,
      );
    }
    const token = normalizeConnectionAdminToken(input);
    const bound = normalizeRemoteUrl(remoteUrl);
    if (!bound) {
      throw new ConnectionAdminTokenStoreError(
        'connection_admin_token_endpoint_required',
        'The credential must be bound to the connection’s current endpoint.',
      );
    }
    await this._restrictDirectory();
    // The ACL step can yield while discovery or another tab changes the address.
    assertEndpoint?.();
    const tokens = this.read().tokens;
    tokens[id] = { token, remote_url: bound, updated_at: this.now() };
    await this._write(tokens);
    return this.describe(id, remoteUrl);
  }

  async clear(connectionId) {
    const id = String(connectionId || '').trim().toLowerCase();
    if (this.describe(id).env_locked) {
      throw new ConnectionAdminTokenStoreError(
        'connection_admin_token_env_locked',
        `${CONNECTION_ADMIN_TOKENS_ENV} configures this connection and takes precedence.`,
      );
    }
    await this._restrictDirectory();
    const tokens = this.read().tokens;
    if (Object.hasOwn(tokens, id)) {
      delete tokens[id];
      await this._write(tokens);
    }
    return this.describe(id);
  }

  /** Drop the credential when its connection is deleted. */
  async forget(connectionId) {
    const id = String(connectionId || '').trim().toLowerCase();
    if (!id || !Object.hasOwn(this.read().tokens, id)) return;
    await this._restrictDirectory();
    const tokens = this.read().tokens;
    if (!Object.hasOwn(tokens, id)) return;
    delete tokens[id];
    await this._write(tokens);
  }
}
