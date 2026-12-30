import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildHashiAuthHeaders } from './hashi_gateway_auth.js';
import { quarantineCorruptStateFile, writeDurableFile } from './state_file_durability.js';
import { SharedTokenStore } from './hashi_shared_token.js';
import { ConnectionAdminTokenStore } from './hashi_connection_admin_tokens.js';
import { fingerprintText } from '../shared/chat_draft_contract.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_WORKBENCH_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
export const MAX_HASHI_CONNECTIONS = 32;
// A saved remote that has not answered for this long is forgotten. Only the
// connection record goes; the instance is still found again by LAN discovery
// or by connecting to it by hand.
export const STALE_CONNECTION_MS = 7 * 24 * 60 * 60 * 1000;
// The Remote paces each relayed route with its own budget (30 s for the command
// proxy). A request that legitimately needs longer declares it on that same
// request: the Remote clamps the declaration to its ceiling and keeps the
// default for everything that does not ask.
export const HASHI_GATEWAY_BUDGET_HEADER = 'x-hashi-gateway-budget-ms';
const CONNECTION_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

export class HashiConnectionError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'HashiConnectionError';
    this.code = code;
    this.status = status;
  }
}

function abortReason(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function isAbortError(error) {
  return error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
}

// Relay credential failures must reach the caller unchanged; the direct
// transport error would otherwise hide that the operator has to fix auth.
function isRelayAuthError(error) {
  return error instanceof HashiConnectionError && [401, 403].includes(error.status);
}

// Credential refusals raised before/while talking to a Remote. Each one means
// "the credential was rejected", never "the network is down", so the status and
// the code travel to the caller instead of being flattened into a 503.
const CREDENTIAL_REJECTION_CODES = new Set([
  'hashi_shared_token_missing',
  'hashi_connection_authentication_failed',
  'hashi_exchange_relay_unauthorized',
  'hashi_exchange_relay_forbidden',
]);

function credentialRejection(error) {
  const code = String(error?.code || '');
  const status = Number(error?.status);
  const rejected = CREDENTIAL_REJECTION_CODES.has(code) || [401, 403].includes(status);
  if (!rejected) return null;
  const httpStatus = [401, 403].includes(status)
    ? status
    : (code === 'hashi_exchange_relay_forbidden' ? 403 : 401);
  return {
    code: CREDENTIAL_REJECTION_CODES.has(code) ? code : 'hashi_connection_authentication_failed',
    status: httpStatus,
    layer: code === 'hashi_shared_token_missing' ? 'credential' : 'remote_authentication',
  };
}

/**
 * The error a selection attempt must fail with, derived from the probe it ran
 * and the connection being selected. Kept beside the probe so the route and
 * its tests cannot disagree: a credential refusal keeps its status and code
 * (the selection entry is where the operator learns the token is wrong) and an
 * address that answers as a different instance is refused instead of adopted.
 */
export function connectionSelectionError(probe, connection = null) {
  const expected = String(connection?.id || probe?.id || '').trim().toLowerCase();
  const answered = String(probe?.instance?.instance_id || '').trim().toLowerCase();
  if (probe?.online && probe?.authenticated) {
    if (answered && expected && answered !== expected) {
      return new HashiConnectionError(
        'hashi_connection_identity_mismatch',
        `The connection answered as ${answered.toUpperCase()}, not ${expected.toUpperCase()}.`,
        409,
      );
    }
    return null;
  }
  const rejection = credentialRejection({
    code: probe?.error_code, status: probe?.status,
  });
  if (rejection) {
    return new HashiConnectionError(
      rejection.code,
      rejection.code === 'hashi_shared_token_missing'
        ? 'HASHI shared token is not configured.'
        : 'HASHI connection credential was rejected.',
      rejection.status,
    );
  }
  return new HashiConnectionError(
    'hashi_connection_unavailable',
    'HASHI connection is not currently available.',
    503,
  );
}

function normalizeRemoteUrl(value) {
  let parsed;
  try { parsed = new URL(String(value || '').trim()); }
  catch { throw new HashiConnectionError('hashi_connection_url_invalid', 'HASHI Remote URL is invalid.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new HashiConnectionError('hashi_connection_url_invalid', 'HASHI Remote URL must use HTTP or HTTPS.');
  }
  if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new HashiConnectionError('hashi_connection_url_invalid', 'HASHI Remote URL must contain only an origin.');
  }
  const pathname = parsed.pathname.replace(/\/+$/u, '');
  if (pathname && pathname !== '/') {
    throw new HashiConnectionError('hashi_connection_url_invalid', 'HASHI Remote URL must not contain a path.');
  }
  return parsed.origin;
}

function normalizeConnection(input, previous = null) {
  const id = String(input?.id ?? previous?.id ?? '').trim().toLowerCase();
  if (!CONNECTION_ID.test(id)) {
    throw new HashiConnectionError(
      'hashi_connection_id_invalid',
      'Connection ID must use 1-64 lowercase letters, numbers, dots, dashes, or underscores.',
    );
  }
  const displayName = String(input?.display_name ?? input?.displayName ?? previous?.display_name ?? id)
    .trim().slice(0, 120);
  if (!displayName) throw new HashiConnectionError('hashi_connection_name_invalid', 'Connection display name is required.');
  const remoteUrl = normalizeRemoteUrl(input?.remote_url ?? input?.remoteUrl ?? previous?.remote_url);
  // Liveness memory: last_seen_at is when the instance last answered, and
  // first_seen_at is the fallback age for records written before this field
  // existed, so an old record is never mistaken for a brand new one.
  const lastSeen = String(input?.last_seen_at ?? previous?.last_seen_at ?? '').trim() || null;
  const firstSeen = String(
    input?.first_seen_at ?? previous?.first_seen_at ?? input?.updated_at ?? previous?.updated_at ?? '',
  ).trim() || null;
  return {
    id,
    display_name: displayName,
    remote_url: remoteUrl,
    enabled: (input?.enabled ?? previous?.enabled ?? true) !== false,
    // Set only for an instance whose requests go through the local Remote's
    // Exchange relay egress because no direct LAN address is known for it.
    ...(String(input?.transport ?? previous?.transport ?? '') === 'exchange'
      ? { transport: 'exchange' } : {}),
    last_seen_at: lastSeen,
    first_seen_at: firstSeen,
  };
}

function parseSeedConnections(raw) {
  if (!String(raw || '').trim()) return null;
  const parsed = JSON.parse(raw);
  const source = Array.isArray(parsed) ? { connections: parsed } : parsed;
  return {
    schema_version: 1,
    active_connection: String(source?.active_connection || source?.activeConnection || '').trim().toLowerCase(),
    // Seeds are operator input too: one malformed entry must not blank the list,
    // so they are validated per entry by load() instead of in one batch here.
    connections: Array.isArray(source?.connections) ? source.connections : [],
  };
}

function safeJson(pathname, log = null) {
  let raw;
  try { raw = fs.readFileSync(pathname, 'utf8'); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
  try { return JSON.parse(raw); }
  catch (error) {
    // A power cut can leave this file as NUL bytes or a truncated document.
    // Throwing here deadlocked load() and with it automatic discovery, so the
    // unreadable file is moved aside (kept for inspection) and the caller
    // rebuilds from its seed instead.
    quarantineCorruptStateFile(pathname, { log, reason: String(error?.message || error || '') });
    return null;
  }
}

function atomicJsonWrite(pathname, payload) {
  fs.mkdirSync(path.dirname(pathname), { recursive: true, mode: 0o700 });
  const temporary = `${pathname}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeDurableFile(temporary, `${JSON.stringify(payload, null, 2)}\n`);
    fs.renameSync(temporary, pathname);
    try { fs.chmodSync(pathname, 0o600); } catch { /* Windows permissions differ. */ }
  } finally {
    try { fs.rmSync(temporary, { force: true }); } catch { /* Atomic rename removed it. */ }
  }
}

export class HashiConnectionRegistry {
  constructor({ env = process.env, stateDir, configPath, sharedTokenStore, adminTokenStore, log = null } = {}) {
    this.env = env;
    this.log = log;
    this.unusableSignature = null;
    this.stateDir = path.resolve(stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_WORKBENCH_STATE_DIR);
    this.configPath = path.resolve(configPath || env.HASHI_WORKBENCH_CONNECTIONS_FILE || path.join(this.stateDir, 'connections.json'));
    this.sharedTokenStore = sharedTokenStore || new SharedTokenStore({ env, stateDir: this.stateDir });
    // The instance admin token is scoped to one connection. It is deliberately
    // not a process-wide credential: the same Workbench may point at several
    // instances, and a token offered to the wrong one is a credential leak.
    this.adminTokenStore = adminTokenStore || new ConnectionAdminTokenStore({ env, stateDir: this.stateDir });
    // In-memory observation of which transport the last answered request took:
    // 'direct' or 'exchange_relay'. Never persisted — it describes now, not the
    // saved connection.
    this.transportPaths = new Map();
  }

  /** Record the transport a request actually used; true when it changed. */
  noteTransportPath(connectionId, transportPath) {
    const wanted = String(connectionId || '').trim().toLowerCase();
    const path = transportPath === 'exchange_relay' ? 'exchange_relay' : 'direct';
    if (!wanted) return false;
    const previous = this.transportPaths.get(wanted);
    if (previous === path) return false;
    this.transportPaths.set(wanted, path);
    return true;
  }

  transportPathFor(connectionId) {
    return this.transportPaths.get(String(connectionId || '').trim().toLowerCase()) || '';
  }

  _seed() {
    const fromJson = parseSeedConnections(this.env.HASHI_WORKBENCH_CONNECTIONS_JSON);
    if (fromJson) return fromJson;
    const remoteUrl = String(this.env.HASHI_REMOTE_URL || '').trim();
    if (!remoteUrl) return { schema_version: 1, active_connection: '', connections: [] };
    const id = String(this.env.HASHI_REMOTE_INSTANCE_ID || 'hashi').trim().toLowerCase();
    const connection = normalizeConnection({
      id,
      display_name: this.env.HASHI_REMOTE_DISPLAY_NAME || id.toUpperCase(),
      remote_url: remoteUrl,
    });
    return { schema_version: 1, active_connection: connection.id, connections: [connection] };
  }

  /**
   * Read the saved connections one entry at a time.
   *
   * Validating the whole document in one batch meant a single malformed entry
   * (bad URL, bad id, duplicate id) blanked every healthy instance on screen,
   * and made the broken entry undeletable because delete also read the file
   * first. Each entry is judged on its own now: a broken one is skipped,
   * reported once, and kept in `entries` so remove() can still delete it.
   */
  load() {
    const raw = safeJson(this.configPath, (code, detail) => {
      if (typeof this.log === 'function') this.log(code, detail);
      else console.warn(`[workbench] ${code}: ${detail.isolated || detail.path}`);
    }) || this._seed();
    const entries = (Array.isArray(raw?.connections) ? raw.connections : []).slice(0, MAX_HASHI_CONNECTIONS);
    const connections = [];
    const unusable = [];
    const ids = new Set();
    for (const [entryIndex, entry] of entries.entries()) {
      let connection;
      try { connection = normalizeConnection(entry); }
      catch (error) {
        unusable.push({
          id: String(entry?.id ?? '').trim().toLowerCase(),
          // The raw slot: two records may share one id, and only the broken
          // one may be deleted without taking the healthy row with it.
          entry_index: entryIndex,
          error_code: error?.code || 'hashi_connection_invalid',
          error: String(error?.message || ''),
        });
        continue;
      }
      if (ids.has(connection.id)) {
        unusable.push({
          id: connection.id,
          entry_index: entryIndex,
          error_code: 'hashi_connection_duplicate',
          error: `Duplicate connection ID: ${connection.id}`,
        });
        continue;
      }
      ids.add(connection.id);
      connections.push(connection);
    }
    this._reportUnusable(unusable);
    let activeConnection = String(raw?.active_connection || '').trim().toLowerCase();
    if (!connections.some((connection) => connection.id === activeConnection && connection.enabled)) {
      activeConnection = connections.find((connection) => connection.enabled)?.id || '';
    }
    // A record with no liveness memory of its own starts counting from now:
    // a legacy or freshly saved row must never be aged out on the first read.
    const now = new Date().toISOString();
    let baselineEstablished = false;
    for (const connection of connections) {
      if (!connection.first_seen_at) {
        connection.first_seen_at = now;
        baselineEstablished = true;
      }
    }
    // The baseline has to outlive the read that invented it. Kept in memory only
    // it is re-dated to "now" on every read, so a legacy row would never age out.
    if (baselineEstablished) {
      try {
        this.save({ schema_version: 1, active_connection: activeConnection, connections, entries });
      } catch { /* an unwritable state directory must not fail a read */ }
    }
    return { schema_version: 1, active_connection: activeConnection, connections, unusable, entries };
  }

  /** One line per distinct set of skipped entries: a read must not spam the log. */
  _reportUnusable(unusable) {
    const signature = unusable.map((item) => `${item.id}:${item.error_code}`).join('|');
    if (signature === this.unusableSignature) return;
    this.unusableSignature = signature;
    if (unusable.length === 0 || typeof this.log !== 'function') return;
    try {
      this.log('hashi_connections_skipped_invalid', { count: unusable.length, connections: unusable });
    } catch { /* diagnostics cannot fail a read */ }
  }

  save(config) {
    const connections = (config?.connections || []).map((connection) => normalizeConnection(connection));
    // Entries this read had to skip are carried through untouched: deleting one
    // broken connection must not delete the others, or drop their data.
    const entries = [];
    const placed = new Set();
    const byId = new Map(connections.map((connection) => [connection.id, connection]));
    for (const entry of Array.isArray(config?.entries) ? config.entries : []) {
      let id = '';
      try { id = normalizeConnection(entry).id; } catch { entries.push(entry); continue; }
      const connection = byId.get(id);
      if (!connection) continue;
      if (placed.has(id)) { entries.push(entry); continue; } // a second record with that id is data, not a rewrite
      placed.add(id);
      entries.push(connection);
    }
    for (const connection of connections) {
      if (!placed.has(connection.id)) { placed.add(connection.id); entries.push(connection); }
    }
    if (entries.length > MAX_HASHI_CONNECTIONS) {
      throw new HashiConnectionError('hashi_connection_limit', `No more than ${MAX_HASHI_CONNECTIONS} HASHI connections may be configured.`);
    }
    const normalized = {
      schema_version: 1,
      active_connection: String(config?.active_connection || '').trim().toLowerCase(),
      connections: entries,
    };
    if (!connections.some((connection) => connection.id === normalized.active_connection && connection.enabled)) {
      normalized.active_connection = connections.find((connection) => connection.enabled)?.id || '';
    }
    atomicJsonWrite(this.configPath, normalized);
    return { ...normalized, connections };
  }

  list() { return this.load().connections.map((connection) => ({ ...connection })); }
  active() {
    const config = this.load();
    return config.connections.find((connection) => connection.id === config.active_connection) || null;
  }
  get(connectionId) {
    const wanted = String(connectionId || '').trim().toLowerCase();
    const connection = this.load().connections.find((item) => item.id === wanted);
    if (!connection) throw new HashiConnectionError('hashi_connection_not_found', 'HASHI connection was not found.', 404);
    return connection;
  }
  create(input) {
    const config = this.load();
    if (config.entries.length >= MAX_HASHI_CONNECTIONS) throw new HashiConnectionError('hashi_connection_limit', 'HASHI connection limit reached.', 409);
    const connection = normalizeConnection(input);
    // A skipped entry still owns its id in the file: refuse to shadow it so the
    // operator deletes it (which is possible now) instead of forking the id.
    if (config.entries.some((entry) => String(entry?.id ?? '').trim().toLowerCase() === connection.id)) {
      throw new HashiConnectionError('hashi_connection_duplicate', 'HASHI connection ID already exists.', 409);
    }
    config.connections.push(connection);
    config.entries.push(connection);
    if (!config.active_connection && connection.enabled) config.active_connection = connection.id;
    this.save(config);
    return connection;
  }
  update(connectionId, input) {
    const config = this.load();
    const index = config.connections.findIndex((item) => item.id === String(connectionId || '').toLowerCase());
    if (index < 0) throw new HashiConnectionError('hashi_connection_not_found', 'HASHI connection was not found.', 404);
    if (Object.hasOwn(input || {}, 'id') && String(input.id).toLowerCase() !== config.connections[index].id) {
      throw new HashiConnectionError('hashi_connection_id_immutable', 'HASHI connection ID cannot be changed.');
    }
    const updated = normalizeConnection(input, config.connections[index]);
    config.connections[index] = updated;
    this.save(config);
    return updated;
  }
  remove(connectionId) {
    const config = this.load();
    const wanted = String(connectionId || '').trim().toLowerCase();
    // A record the read had to skip is deleted from its own slot first: a
    // duplicate or malformed row and the healthy row may share an id, and the
    // delete must not take the healthy one (or its active state) with it.
    // Deleting the healthy connection itself is then a second call.
    const skipped = config.unusable.find((item) => item.id === wanted);
    if (skipped) {
      config.entries.splice(skipped.entry_index, 1);
      this.save(config);
      return { id: wanted, display_name: wanted, remote_url: '', enabled: false, unusable: true };
    }
    const index = config.connections.findIndex((item) => item.id === wanted);
    if (index < 0) throw new HashiConnectionError('hashi_connection_not_found', 'HASHI connection was not found.', 404);
    const [removed] = config.connections.splice(index, 1);
    this.save(config);
    return removed;
  }

  /** Remember that this instance just answered. Never throws into delivery. */
  touchSeen(connectionId, now = new Date().toISOString()) {
    const wanted = String(connectionId || '').trim().toLowerCase();
    if (!wanted) return null;
    try {
      const config = this.load();
      const connection = config.connections.find((item) => item.id === wanted);
      if (!connection) return null;
      connection.last_seen_at = now;
      if (!connection.first_seen_at) connection.first_seen_at = now;
      this.save(config);
      return connection;
    } catch {
      return null;
    }
  }

  /**
   * Forget saved remotes that have been unreachable for a week. The active
   * connection is never dropped, and an instance that comes back is simply
   * discovered or added again.
   */
  pruneStale(now = Date.now(), staleMs = STALE_CONNECTION_MS) {
    const config = this.load();
    const age = (connection) => {
      const stamp = Date.parse(connection.last_seen_at || connection.first_seen_at || '');
      return Number.isFinite(stamp) ? now - stamp : 0;
    };
    const stale = config.connections.filter((connection) => (
      connection.id !== config.active_connection && age(connection) > staleMs
    ));
    if (!stale.length) return [];
    const staleIds = new Set(stale.map((connection) => connection.id));
    const next = {
      ...config,
      connections: config.connections.filter((connection) => !staleIds.has(connection.id)),
    };
    this.save(next);
    return stale.map((connection) => connection.id);
  }
  select(connectionId) {
    const config = this.load();
    const connection = config.connections.find((item) => item.id === String(connectionId || '').toLowerCase());
    if (!connection) throw new HashiConnectionError('hashi_connection_not_found', 'HASHI connection was not found.', 404);
    if (!connection.enabled) throw new HashiConnectionError('hashi_connection_disabled', 'Disabled HASHI connection cannot be selected.', 409);
    config.active_connection = connection.id;
    this.save(config);
    return connection;
  }
  reconcileDiscovered(discoveredConnections, { pruneMissing = false } = {}) {
    const config = this.load();
    const discoveredById = new Map();
    for (const input of Array.isArray(discoveredConnections) ? discoveredConnections : []) {
      const connection = normalizeConnection(input);
      const previous = discoveredById.get(connection.id);
      if (!previous || (!previous.enabled && connection.enabled)) {
        discoveredById.set(connection.id, connection);
      }
    }

    const added = [];
    const updated = [];
    const removed = [];
    const nextConnections = [];
    for (const existing of config.connections) {
      const discovered = discoveredById.get(existing.id);
      if (!discovered) {
        if (pruneMissing) removed.push(existing);
        else nextConnections.push(existing);
        continue;
      }
      discoveredById.delete(existing.id);
      // Discovery observes availability; it does not own the user's topology.
      // A connection the user explicitly ignored (`enabled: false`) stays
      // ignored when the instance answers again, otherwise "ignore" would undo
      // itself on the next sweep.
      const merged = existing.enabled === false
        ? { ...discovered, enabled: false }
        : discovered;
      nextConnections.push(merged);
      if (
        merged.display_name !== existing.display_name
        || merged.remote_url !== existing.remote_url
        || merged.enabled !== existing.enabled
      ) {
        updated.push(merged);
      }
    }

    for (const connection of discoveredById.values()) {
      if (nextConnections.length >= MAX_HASHI_CONNECTIONS) break;
      nextConnections.push(connection);
      added.push(connection);
    }

    if (added.length > 0 || updated.length > 0 || removed.length > 0) {
      this.save({ ...config, connections: nextConnections });
    }
    const clone = (connection) => ({ ...connection });
    return {
      added: added.map(clone),
      updated: updated.map(clone),
      removed: removed.map(clone),
    };
  }
  sharedToken() {
    // Environment override first, then the Workbench-private value saved in
    // System Settings, then inherited HASHI secrets. Re-read on every call so
    // an external edit takes effect without restarting Workbench.
    const direct = String(this.env.HASHI_REMOTE_SHARED_TOKEN || '').trim();
    if (direct) return direct;
    try {
      const stored = this.sharedTokenStore.read().token;
      if (stored) return stored;
    } catch {
      // An unreadable or malformed private store must not silently fall
      // through to a different credential.
      return '';
    }
    return this.sharedTokenStore.inheritedToken();
  }

  sharedTokenState() {
    return this.sharedTokenStore.describe();
  }
  /**
   * The admin credential belonging to one connection.
   *
   * Returns '' when this connection has none; never another connection's token.
   * An unreadable store is reported by the caller rather than treated as "no
   * credential", so a broken file cannot silently degrade into a 403.
   */
  adminToken(connectionId) {
    const connection = this.get(connectionId);
    return this.adminTokenStore.get(connection.id, connection.remote_url);
  }

  adminTokenState(connectionId) {
    const connection = this.get(connectionId);
    return this.adminTokenStore.describe(connection.id, connection.remote_url);
  }

  /** Save the token only for the endpoint the operator confirmed. */
  async setAdminToken(connectionId, token, expectedRemoteUrl) {
    if (typeof expectedRemoteUrl !== 'string' || !expectedRemoteUrl.trim()) {
      throw new HashiConnectionError(
        'connection_admin_token_endpoint_required',
        'Refresh the connection details and confirm the current endpoint before saving.',
      );
    }
    const remoteUrl = normalizeRemoteUrl(expectedRemoteUrl);
    const assertEndpoint = () => {
      const connection = this.get(connectionId);
      if (connection.remote_url !== remoteUrl) {
        throw new HashiConnectionError(
          'connection_admin_token_endpoint_changed',
          'The connection address changed. Refresh and confirm the new address before saving.',
          409,
        );
      }
      return connection.id;
    };
    const id = assertEndpoint();
    const state = await this.adminTokenStore.save(id, token, { remoteUrl, assertEndpoint });
    return { connection_id: id, ...state };
  }

  async clearAdminToken(connectionId) {
    const connection = this.get(connectionId);
    const state = await this.adminTokenStore.clear(connection.id);
    return { connection_id: connection.id, ...state };
  }

  async forgetAdminToken(connectionId) {
    await this.adminTokenStore.forget(connectionId);
  }
  publicState() {
    const config = this.load();
    return {
      schema_version: 1,
      mode: config.active_connection ? 'connected' : 'offline',
      active_connection: config.active_connection || null,
      shared_token_configured: Boolean(this.sharedToken()),
      connections: config.connections.map((connection) => ({
        ...connection,
        ...(this.transportPathFor(connection.id) ? { transport_path: this.transportPathFor(connection.id) } : {}),
        // Only whether a credential exists. The value and its fingerprint stay
        // behind the settings endpoint.
        ...(() => {
          const state = this.adminTokenStore.describe(connection.id, connection.remote_url);
          return {
            admin_token_configured: state.configured === true,
            // An injected credential with no declared endpoint is held but never
            // submitted; the operator has to see that instead of "configured".
            ...(state.unbound ? { admin_token_unbound: true } : {}),
            ...(state.stale ? { admin_token_stale: true } : {}),
            ...(state.source ? { admin_token_source: state.source } : {}),
          };
        })(),
      })),
      // Entries the read had to skip are listed so the operator can delete the
      // one bad record instead of losing every healthy instance with it.
      ...(config.unusable.length > 0 ? { unusable_connections: config.unusable } : {}),
    };
  }
}

export class HashiGatewayClient {
  constructor({
    registry, fetchImpl = null, fromInstance, timeoutMs, onGatewayResponse = null, exchangeRelay = null,
    onTransportPathChange = null,
  } = {}) {
    this.registry = registry || new HashiConnectionRegistry();
    this.identityReads = new Map();
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.onGatewayResponse = typeof onGatewayResponse === 'function' ? onGatewayResponse : null;
    this.onTransportPathChange = typeof onTransportPathChange === 'function' ? onTransportPathChange : null;
    // Optional Exchange relay bridge. Without it every request stays direct,
    // which is the behaviour a Workbench with no local Remote expects.
    this.exchangeRelay = exchangeRelay && typeof exchangeRelay.forward === 'function' ? exchangeRelay : null;
    this.fromInstance = String(
      fromInstance || this.registry.env.HASHI_WORKBENCH_CLIENT_ID || 'WORKBENCH',
    ).trim().toUpperCase();
    this.timeoutMs = Math.max(
      1_000,
      Math.min(Number(timeoutMs || this.registry.env.HASHI_WORKBENCH_REMOTE_TIMEOUT_MS || 30_000), 120_000),
    );
  }

  // One call may ask for a wider (or narrower) deadline than the connection
  // default: a single heavy admin command is not evidence that every request
  // needs a four-minute budget. The ceiling is the one the constructor applies,
  // so a caller can never buy an unbounded wait. The same override is declared
  // to the Remote below, because waiting longer here cannot extend the Remote's
  // own budget for the route.
  _deadlineMs(init) {
    const requested = Number(init?.timeoutMs);
    if (!Number.isFinite(requested) || requested <= 0) return this.timeoutMs;
    return Math.max(1_000, Math.min(requested, 120_000));
  }

  _activeFetch(fetchImpl) {
    const selected = fetchImpl || this.fetchImpl || globalThis.fetch;
    if (typeof selected !== 'function') throw new HashiConnectionError('hashi_fetch_unavailable', 'HASHI network transport is unavailable.', 503);
    return selected;
  }

  /**
   * Hand one request to the local Remote's Exchange relay egress. Without a
   * bridge, or for a peer that is not relay-capable, nothing is sent: a strict
   * caller (relay-only connection) gets a named error and a fallback caller
   * gets null so the original direct failure is what the operator sees.
   */
  async _relayForward({ connection, targetPath, method, headers, payload, strict = false, signal }) {
    if (signal?.aborted) throw abortReason(signal);
    const bridge = this.exchangeRelay;
    if (!bridge) {
      if (strict) {
        throw new HashiConnectionError(
          'hashi_exchange_relay_unavailable', 'Exchange relay is not configured in this Workbench.', 503,
        );
      }
      return null;
    }
    const available = await bridge.relayAvailable(connection.id, { signal });
    if (signal?.aborted) throw abortReason(signal);
    if (!available) {
      if (strict) {
        throw new HashiConnectionError(
          'hashi_exchange_relay_unavailable', 'This instance is not reachable over the Exchange relay.', 503,
        );
      }
      return null;
    }
    if (signal?.aborted) throw abortReason(signal);
    return bridge.forward({
      targetInstanceId: connection.id, path: targetPath, method, headers, body: payload, signal,
    });
  }

  async _requestTarget(connection, targetPath, init = {}, fetchImpl = null) {
    const callerSignal = init.signal;
    if (callerSignal?.aborted) throw abortReason(callerSignal);
    const activeFetch = this._activeFetch(fetchImpl);
    const method = String(init.method || 'GET').toUpperCase();
    const url = `${connection.remote_url}${targetPath}`;
    const token = this.registry.sharedToken();
    if (!token) {
      throw new HashiConnectionError('hashi_shared_token_missing', 'HASHI shared token is not configured.', 401);
    }
    const requestOptions = { method, headers: init.headers || {} };
    if (!['GET', 'HEAD'].includes(method) && init.body !== undefined) requestOptions.body = init.body;
    const prepared = new Request(url, requestOptions);
    const payload = ['GET', 'HEAD'].includes(method) ? Buffer.alloc(0) : Buffer.from(await prepared.arrayBuffer());
    const headers = Object.fromEntries(prepared.headers.entries());
    Object.assign(headers, buildHashiAuthHeaders({
      sharedToken: token,
      method,
      target: targetPath,
      fromInstance: this.fromInstance,
      body: payload,
    }));
    // Declare a per-call deadline to the Remote on the request it applies to.
    // Without this the Remote keeps pacing the route with its own budget (30 s
    // for the command proxy) and answers a timeout while the command is still
    // running here. Only an explicit override is declared: ordinary traffic
    // keeps the Remote default.
    if (Number(init?.timeoutMs) > 0) {
      headers[HASHI_GATEWAY_BUDGET_HEADER] = String(this._deadlineMs(init));
    }
    // An Exchange-only instance has no direct address: its traffic always
    // leaves through the local Remote's relay egress. Sending it to the local
    // /workbench/v1/proxy route instead would answer for the local instance,
    // which is the wrong device.
    if (connection.transport === 'exchange') {
      return this._relayForward({
        connection, targetPath, method, headers, payload, strict: true, signal: callerSignal,
      });
    }
    // A deadline uses our own controller so the timer is cleared once the
    // request settles; AbortSignal.timeout leaves a hidden referenced timer
    // behind after an external abort. The caller-supplied lifecycle signal is
    // composed with (never replaced by) the gateway deadline.
    const deadlineController = new AbortController();
    const deadlineTimer = setTimeout(() => deadlineController.abort(), this._deadlineMs(init));
    deadlineTimer.unref?.();
    const signals = [];
    if (callerSignal) signals.push(callerSignal);
    signals.push(deadlineController.signal);
    const combinedSignal = AbortSignal.any(signals);
    const clearDeadline = () => clearTimeout(deadlineTimer);
    if (combinedSignal.aborted) clearDeadline();
    else combinedSignal.addEventListener('abort', clearDeadline, { once: true });
    try {
      return await activeFetch(url, {
        method,
        headers,
        redirect: 'error',
        body: ['GET', 'HEAD'].includes(method) ? undefined : payload,
        signal: combinedSignal,
      });
    } catch (error) {
      clearDeadline();
      // A caller that cancelled its own request is reporting its own decision,
      // not an upstream failure, so it travels unchanged.
      if (callerSignal?.aborted) throw error;
      const errorCode = String(error?.code || error?.cause?.code || '');
      const errorName = String(error?.name || error?.cause?.name || '');
      // A connect timeout is still a timeout: only repeatable methods may fall
      // back over the relay after one. A POST that timed out may already be
      // running on the peer.
      const timedOut = deadlineController.signal.aborted
        || errorName === 'TimeoutError'
        || errorName === 'ConnectTimeoutError'
        || ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ETIMEDOUT']
          .includes(errorCode);
      // The direct path did not deliver. When this peer is reachable over the
      // Exchange relay, carry the same request there — but only when the direct
      // attempt provably did not reach the peer: a refused or unroutable
      // connection, or a timeout on a request that is safe to repeat.
      const connectFailed = /^(ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN)$/u
        .test(errorCode);
      const repeatable = ['GET', 'HEAD', 'OPTIONS'].includes(method);
      if (this.exchangeRelay && (connectFailed || (timedOut && repeatable))) {
        if (callerSignal?.aborted) throw abortReason(callerSignal);
        let relayed = null;
        try {
          relayed = await this._relayForward({
            connection, targetPath, method, headers, payload, signal: callerSignal,
          });
        } catch (relayError) {
          // Cancellation and credential refusals are the caller's business:
          // they must not be hidden behind the direct transport failure.
          if (callerSignal?.aborted || isAbortError(relayError) || isRelayAuthError(relayError)) {
            throw relayError;
          }
          // An unsupported relay (404/405/501) leaves the original direct
          // error as the answer.
          relayed = null;
        }
        if (relayed) return relayed;
      }
      if (timedOut) {
        const wrapped = new HashiConnectionError(
          'hashi_gateway_timeout',
          'HASHI gateway connection timed out; the remote outcome is not yet known.',
          504,
        );
        wrapped.cause = error;
        throw wrapped;
      }
      // Everything else here is the transport: the Remote is refusing
      // connections, mid-restart, or dropping the socket. That is "temporarily
      // unavailable", not an internal defect — reporting it as a bare 500 sent
      // operators looking for a Workbench bug during every restart window.
      const code = errorCode;
      const wrapped = new HashiConnectionError(
        'hashi_gateway_unreachable',
        'The HASHI Remote did not answer; it may be restarting or unreachable.',
        503,
      );
      wrapped.cause = error;
      if (/^[A-Z0-9_]{1,40}$/u.test(code)) wrapped.upstream_code = code;
      throw wrapped;
    } finally {
      clearDeadline();
    }
  }

  async request(apiPath, init = {}, connectionId = null, fetchImpl = null) {
    const connection = connectionId ? this.registry.get(connectionId) : this.registry.active();
    if (!connection || !connection.enabled) {
      throw new HashiConnectionError('hashi_connection_unavailable', 'No enabled HASHI connection is selected.', 503);
    }
    const rawPath = String(apiPath || '');
    if (!rawPath.startsWith('/api/') && rawPath !== '/api') {
      throw new HashiConnectionError('hashi_api_path_invalid', 'HASHI API path must begin with /api.');
    }
    const response = await this._requestTarget(connection, `/workbench/v1/proxy${rawPath}`, init, fetchImpl);
    // Consume the transport marker: the UI labels the actual path (direct vs
    // Exchange relay) and drops the relay label as soon as direct answers again.
    const transportPath = response?.headers?.get?.('x-hashi-workbench-transport') === 'exchange_relay'
      ? 'exchange_relay' : 'direct';
    const pathChanged = typeof this.registry.noteTransportPath === 'function'
      && this.registry.noteTransportPath(connection.id, transportPath);
    if (pathChanged && this.onTransportPathChange) {
      try { this.onTransportPathChange({ connection, transportPath }); } catch { /* display only */ }
    }
    if (this.onGatewayResponse) {
      if (response.status === 503 && typeof response.clone === 'function') {
        response.clone().json().then((body) => {
          if (body && body.remote_alive === true && ['inactive', 'starting'].includes(String(body.hashi_status || '').toLowerCase())) {
            this.onGatewayResponse({
              connection,
              status: response.status,
              hashiStatus: String(body.hashi_status).toLowerCase(),
              workbenchOnline: false,
              canStartHashi: typeof body.can_start === 'boolean' ? body.can_start : null,
              reasonCode: String(body.reason_code || (body.hashi_status === 'starting' ? 'hashi_starting' : 'hashi_inactive')),
            });
          }
        }).catch(() => {});
      } else if (response.ok) {
        try {
          this.onGatewayResponse({
            connection,
            status: response.status,
            hashiStatus: 'active',
            workbenchOnline: true,
            canStartHashi: null,
            reasonCode: 'authenticated_gateway_ready',
          });
        } catch {
          // Liveness observation must never break normal request delivery.
        }
      }
    }
    // Liveness is bookkeeping: a registry without it (a probe stub, an older
    // injection) must still deliver the answer.
    if (response && typeof this.registry.touchSeen === 'function') this.registry.touchSeen(connection.id);
    return response;
  }

  async startHashi(connectionId, { reason = 'workbench_start_inactive_hashi', signal } = {}) {
    const connection = connectionId ? this.registry.get(connectionId) : this.registry.active();
    if (!connection) {
      throw new HashiConnectionError('hashi_connection_not_found', 'HASHI connection was not found.', 404);
    }
    const response = await this._requestTarget(connection, '/control/hashi/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ reason: String(reason || 'workbench_start_inactive_hashi').slice(0, 200) }),
      ...(signal ? { signal } : {}),
    });
    const body = await response.json().catch(() => ({}));
    return {
      ok: response.ok && body?.ok === true,
      status: response.status,
      body,
    };
  }

  async probe(connectionId, { signal } = {}) {
    const connection = this.registry.get(connectionId);
    const started = Date.now();
    try {
      const response = await this._requestTarget(connection, '/workbench/v1/status', {
        headers: { Accept: 'application/json' },
        ...(signal ? { signal } : {}),
      });
      const body = await response.json().catch(() => ({}));
      const result = {
        id: connection.id,
        online: response.ok && body?.ok === true,
        reachable: true,
        failure_layer: [401, 403].includes(response.status) ? 'remote_authentication' : null,
        error_code: [401, 403].includes(response.status) ? 'hashi_connection_authentication_failed' : null,
        authenticated: response.ok,
        status: response.status,
        latency_ms: Date.now() - started,
        instance: body?.instance || null,
        // Older Remotes did not expose this field. Preserve that unknown state
        // so compatibility does not turn into a false offline report.
        workbench_online: typeof body?.workbench_online === 'boolean'
          ? body.workbench_online
          : null,
        hashi_status: typeof body?.hashi_status === 'string'
          ? body.hashi_status
          : (typeof body?.instance?.hashi_status === 'string' ? body.instance.hashi_status : null),
        can_start_hashi: typeof body?.can_start_hashi === 'boolean'
          ? body.can_start_hashi
          : (typeof body?.instance?.can_start_hashi === 'boolean' ? body.instance.can_start_hashi : null),
        error: [401, 403].includes(response.status)
          ? `Remote ${connection.id} is reachable; authentication failed. Check its connection credential and system clock.`
          : response.ok ? null : String(body?.detail || body?.error || `HTTP ${response.status}`),
      };
      // A successful probe is the same evidence as an answered request: a saved
      // instance that answers must never age out just because it is not selected.
      if (result.reachable && typeof this.registry.touchSeen === 'function') {
        this.registry.touchSeen(connection.id);
      }
      return result;
    } catch (error) {
      // A missing credential aborts before any request is issued, and a relay
      // refusal is the Remote saying "not you". Reporting either as an
      // unreachable instance would blame the network for a credential answer,
      // so the status, code and failure layer are kept as they were given.
      const rejection = credentialRejection(error);
      const credentialMissing = error?.code === 'hashi_shared_token_missing';
      return {
        id: connection.id,
        online: false,
        authenticated: false,
        status: rejection ? rejection.status : 0,
        reachable: false,
        requested: !credentialMissing,
        failure_layer: rejection ? rejection.layer : 'transport',
        error_code: rejection ? rejection.code : 'hashi_connection_unreachable',
        latency_ms: Date.now() - started,
        instance: null,
        workbench_online: false,
        error: String(error?.message || error),
      };
    }
  }

  async verifiedInstanceId(connectionId, { force = false } = {}) {
    const connection = this.registry.get(connectionId);
    const key = JSON.stringify([connection.id, connection.remote_url, fingerprintText(this.registry.sharedToken())]);
    const cached = this.identityReads.get(key);
    const now = Date.now();
    if (cached && (cached.settled === false || (!force && cached.expires > now))) {
      return cached.promise;
    }
    const promise = (async () => {
      const result = await this.probe(connectionId);
      const instanceId = String(result.instance?.instance_id || '').trim().toLowerCase();
      if (!result.online || !result.authenticated || !CONNECTION_ID.test(instanceId)) {
        throw new HashiConnectionError('hashi_instance_identity_unavailable', 'HASHI instance identity could not be verified.', 503);
      }
      const current = this.registry.get(connectionId);
      if (current.remote_url !== connection.remote_url || !current.enabled
          || JSON.stringify([current.id, current.remote_url, fingerprintText(this.registry.sharedToken())]) !== key) {
        throw new HashiConnectionError('hashi_connection_changed', 'HASHI connection changed; try again.', 409);
      }
      return instanceId;
    })();
    if (!cached && this.identityReads.size >= MAX_HASHI_CONNECTIONS) {
      let oldestKey = '';
      let oldestTouched = Infinity;
      for (const [candidateKey, record] of this.identityReads) {
        if (record?.settled === false) continue;
        const touched = Number(record?.touched || 0);
        if (touched < oldestTouched) {
          oldestKey = candidateKey;
          oldestTouched = touched;
        }
      }
      if (oldestKey) this.identityReads.delete(oldestKey);
    }
    // Runtime summary polling is observational. Retain the last authenticated
    // identity during revalidation so a temporary blank cannot masquerade as
    // an instance change and invalidate warm transcript caches.
    this.identityReads.set(key, {
      promise,
      expires: now + 30_000,
      instanceId: cached?.instanceId || '',
      touched: now,
      settled: false,
    });
    try {
      const instanceId=await promise;
      const record=this.identityReads.get(key);
      if (record?.promise === promise) {
        record.instanceId=instanceId;
        record.touched=Date.now();
        record.settled=true;
      }
      return instanceId;
    }
    catch (error) {
      const record=this.identityReads.get(key);
      if (record?.promise === promise) {
        record.settled=true;
        if (record.instanceId) record.expires=0;
        else this.identityReads.delete(key);
      }
      throw error;
    }
  }

  observedInstanceId(connectionId) {
    const connection=this.registry.get(connectionId);
    const key=JSON.stringify([connection.id,connection.remote_url,fingerprintText(this.registry.sharedToken())]);
    return this.identityReads.get(key)?.instanceId || '';
  }
}
