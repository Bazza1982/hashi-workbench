import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fingerprintText } from '../shared/chat_draft_contract.js';
import { isLocalWorkbenchRequest } from './local_workbench_request.js';
import {
  emptyRosterLayout,
  makeRosterMemberId,
  parseRosterMemberId,
  validateRosterLayout,
  rosterContentEqual,
  rosterWriteBody,
  ROSTER_LIMITS,
  RosterError,
} from '../shared/roster_layout_contract.js';
import { agentIdentityMaps, hashiToLayout, layoutToHashi } from './roster_group_bridge.js';

const SCOPE = /^roster-[a-f0-9]{64}$/u;
const DEFAULT_STATE_DIR = fileURLToPath(new URL('../state/workbench', import.meta.url));
const MAX_SCOPES = 256;
const MAX_RETIRED_MEMBERS = 16384;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
function scopeId(value) {
  if (typeof value !== 'string' || !SCOPE.test(value)) throw new RosterError('roster_scope_invalid', 'Invalid source scope.');
  return value;
}
export function rosterConnectionContext(connection) {
  if (!connection?.id || !connection.remote_url || connection.enabled === false) {
    throw new RosterError('roster_connection_unsupported', 'This connection does not support saved groups.', 503);
  }
  let endpoint;
  try {
    const parsed = new URL(connection.remote_url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search
        || parsed.hash || !['', '/'].includes(parsed.pathname)) throw new Error();
    endpoint = parsed.origin;
  } catch { throw new RosterError('roster_connection_unsupported', 'Source identity is unavailable.', 503); }
  const hashScope = parts => `roster-${crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex')}`;
  return {
    connectionId: connection.id,
    endpointFingerprint: fingerprintText(endpoint),
    // The configured connection id is the Workbench-owned identity. Its URL is
    // transport state and may be auto-reconciled between LAN and loopback.
    scopeId: hashScope(['hashi-remote-v2', connection.id]),
    legacyScopeId: hashScope(['hashi-remote-v1', connection.id, endpoint]),
  };
}

function rehomeLayout(layout, fromScope, toScope) {
  const member = value => {
    const parsed = parseRosterMemberId(value);
    if (parsed.adapterId !== 'hashi' || parsed.sourceId !== fromScope) {
      throw new RosterError('roster_member_scope_mismatch', 'Member belongs to another source.', 409);
    }
    return makeRosterMemberId(parsed.adapterId, toScope, parsed.subjectId);
  };
  return validateRosterLayout({
    schema_version: 1,
    scope_id: toScope,
    revision: layout.revision,
    groups: layout.groups.map(group => ({ ...group, member_ids: group.member_ids.map(member) })),
    ungrouped_member_ids: layout.ungrouped_member_ids.map(member),
  }, { sourceId: toScope });
}

/** One synchronous writer per state directory. Atomic rename is NOT a multi-process lock. */
export class RosterLayoutStore {
  constructor({ env = process.env, stateDir, filePath, io = fs, onChange = null } = {}) {
    this.io = io; this.onChange = onChange;
    // Scopes the last read had to skip; diagnostics only, never persisted.
    this.skippedScopes = [];
    // The raw records behind those scopes. They are written back untouched on
    // commit: a read cannot validate them, and a write of some other scope must
    // not delete data it merely failed to parse.
    this.skippedRaw = { layouts: Object.create(null), retired_members: Object.create(null), completed_departures: Object.create(null) };
    this.filePath = filePath || path.join(
      stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
      'roster-layouts.json',
    );
    // Last groups the instance answered with, kept beside the active layouts so
    // an offline instance does not take the grouped roster off screen. It is a
    // read-only fallback: nothing is ever written back from it.
    this.cachePath = path.join(path.dirname(this.filePath), 'roster-hashi-cache.json');
  }

  /** The cached instance groups for one scope, or null. Never throws. */
  readHashiCache(scope) {
    try {
      scopeId(scope);
      const raw = JSON.parse(this.io.readFileSync(this.cachePath, 'utf8'));
      const entry = raw?.entries?.[scope];
      if (!entry || typeof entry.cached_at !== 'string') return null;
      const layout = validateRosterLayout(entry.layout, { sourceId: scope });
      if (layout.scope_id !== scope) return null;
      return { layout, cached_at: entry.cached_at };
    } catch { return null; }
  }

  /** Remember one instance answer. Best effort: a cache must never fail a read. */
  cacheHashiLayout(scope, layout) {
    try {
      scopeId(scope);
      const valid = validateRosterLayout(layout, { sourceId: scope });
      let entries = {};
      try {
        const raw = JSON.parse(this.io.readFileSync(this.cachePath, 'utf8'));
        if (raw?.entries && typeof raw.entries === 'object' && !Array.isArray(raw.entries)) entries = raw.entries;
      } catch { /* no cache yet, or unreadable: start a new one */ }
      const keys = Object.keys(entries).filter(key => key !== scope).slice(-(MAX_SCOPES - 1));
      const next = { schema_version: 1, entries: {} };
      for (const key of [...keys, scope]) next.entries[key] = key === scope
        ? { cached_at: new Date().toISOString(), layout: valid }
        : entries[key];
      const serialized = `${JSON.stringify(next, null, 2)}\n`;
      if (Buffer.byteLength(serialized) > MAX_FILE_BYTES) return false;
      const temporary = `${this.cachePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
      let fd;
      try {
        this.io.mkdirSync(path.dirname(this.cachePath), { recursive: true, mode: 0o700 });
        fd = this.io.openSync(temporary, 'wx', 0o600);
        this.io.writeFileSync(fd, serialized, 'utf8');
        this.io.fsyncSync(fd); this.io.closeSync(fd); fd = undefined;
        this.io.renameSync(temporary, this.cachePath);
      } finally {
        if (fd !== undefined) { try { this.io.closeSync(fd); } catch {} }
        try { this.io.rmSync(temporary, { force: true }); } catch {}
      }
      return true;
    } catch { return false; }
  }
  load() {
    let raw;
    try {
      if (this.io.statSync(this.filePath).size > MAX_FILE_BYTES) throw new Error('state too large');
      raw = JSON.parse(this.io.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return { schema_version: 1, layouts: Object.create(null), retired_members: Object.create(null), completed_departures: Object.create(null) };
      throw new RosterError('roster_storage_unavailable', 'Roster state could not be read; it was not overwritten.', 503);
    }
    if (raw?.schema_version !== 1) throw new RosterError('roster_version_unsupported', 'Stored schema is unsupported; state is read-only.', 503);
    try {
      if (!raw.layouts || typeof raw.layouts !== 'object' || Array.isArray(raw.layouts)
          || Object.keys(raw.layouts).length > MAX_SCOPES) throw new Error();
      // Each scope is judged on its own. One stale, retired or corrupted scope
      // used to fail the whole file with a 503, which took every other source's
      // groups off screen; the skipped keys are reported instead.
      const skipped = [];
      const skippedRaw = { layouts: Object.create(null), retired_members: Object.create(null), completed_departures: Object.create(null) };
      const layouts = Object.create(null);
      for (const [key, value] of Object.entries(raw.layouts)) {
        try {
          const valid = validateRosterLayout(value, { sourceId: scopeId(key) });
          if (valid.scope_id !== key) throw new Error();
          layouts[key] = valid;
        } catch { skipped.push(key); skippedRaw.layouts[key] = value; }
      }
      const retired_members = Object.create(null);
      const retired = raw.retired_members ?? {};
      if (!retired || typeof retired !== 'object' || Array.isArray(retired)
          || Object.keys(retired).length > MAX_SCOPES) throw new Error();
      for (const [key, ids] of Object.entries(retired)) {
        try {
          scopeId(key);
          if (!Array.isArray(ids) || ids.length > MAX_RETIRED_MEMBERS) throw new Error();
          retired_members[key] = ids.map(id => {
            const member = parseRosterMemberId(id);
            if (member.adapterId !== 'hashi' || member.sourceId !== key) throw new Error();
            return id;
          });
        } catch { skipped.push(key); skippedRaw.retired_members[key] = ids; }
      }
      const completed_departures = Object.create(null);
      const completed = raw.completed_departures ?? {};
      if (!completed || typeof completed !== 'object' || Array.isArray(completed)
          || Object.keys(completed).length > MAX_SCOPES) throw new Error();
      for (const [key, ids] of Object.entries(completed)) {
        try {
          scopeId(key);
          if (!Array.isArray(ids) || ids.length > MAX_RETIRED_MEMBERS
              || ids.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(id))) throw new Error();
          completed_departures[key] = ids;
        } catch { skipped.push(key); skippedRaw.completed_departures[key] = ids; }
      }
      this.skippedScopes = skipped;
      this.skippedRaw = skippedRaw;
      return { schema_version: 1, layouts, retired_members, completed_departures };
    } catch { throw new RosterError('roster_storage_corrupt', 'Roster state is invalid; it was not overwritten.', 503); }
  }
  commit(state, assertCurrent = () => {}, failureMessage = 'Groups could not be saved.') {
    // Reading returns only the scopes it could validate, so serialising that
    // result wholesale used to delete every scope the read had to skip. The
    // records this read could not parse are carried through unchanged.
    const outgoing = { ...state, schema_version: state?.schema_version ?? 1 };
    for (const section of ['layouts', 'retired_members', 'completed_departures']) {
      const skippedHere = this.skippedRaw?.[section] || {};
      const merged = { ...(state?.[section] || {}) };
      for (const [key, value] of Object.entries(skippedHere)) if (!(key in merged)) merged[key] = value;
      // Capacity is judged on what will be written, not on the entries this
      // read could validate: a skipped record still owns its slot on disk, so
      // counting only the valid ones used to write a file the next read would
      // have to reject. Refusing here leaves the previous file untouched.
      if (Object.keys(merged).length > MAX_SCOPES) {
        throw new RosterError('roster_limit', 'Too many saved source scopes.', 413);
      }
      outgoing[section] = merged;
    }
    const serialized = `${JSON.stringify(outgoing, null, 2)}\n`;
    if (Buffer.byteLength(serialized) > MAX_FILE_BYTES) throw new RosterError('roster_limit', 'Saved layout store limit reached.', 413);
    const temporary = `${this.filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    let fd;
    try {
      this.io.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      fd = this.io.openSync(temporary, 'wx', 0o600);
      this.io.writeFileSync(fd, serialized, 'utf8');
      this.io.fsyncSync(fd); this.io.closeSync(fd); fd = undefined;
      assertCurrent(); // fence immediately before publishing this captured source
      this.io.renameSync(temporary, this.filePath);
    } catch (error) {
      if (error instanceof RosterError) throw error;
      throw new RosterError('roster_storage_unavailable', failureMessage, 503);
    } finally {
      if (fd !== undefined) { try { this.io.closeSync(fd); } catch {} }
      try { this.io.rmSync(temporary, { force: true }); } catch {}
    }
  }
  get(scope, { legacyScope = null, assertCurrent = () => {} } = {}) {
    scopeId(scope);
    const legacy = legacyScope ? scopeId(legacyScope) : null;
    const state = this.load();
    if (state.layouts[scope]) return state.layouts[scope];
    if (!legacy || legacy === scope || !state.layouts[legacy]) return emptyRosterLayout(scope);
    if (Object.keys(state.layouts).length >= MAX_SCOPES) throw new RosterError('roster_limit', 'Too many saved source scopes.', 413);
    assertCurrent();
    const migrated = rehomeLayout(state.layouts[legacy], legacy, scope);
    state.layouts[scope] = migrated;
    this.commit(state, assertCurrent, 'Saved groups could not be migrated.');
    try { this.onChange?.({ scope_id: scope, revision: migrated.revision, group_count: migrated.groups.length, migrated: true }); } catch {}
    return migrated;
  }
  /** Member ids whose Agent has left this source; read-only, no write path. */
  retiredMembers(scope) {
    scopeId(scope);
    const state = this.load();
    return [...(state.retired_members[scope] || [])];
  }
  retireMembers(scope, memberIds, { legacyScope = null, completionId = null, assertCurrent = () => {} } = {}) {
    scopeId(scope);
    this.get(scope, { legacyScope, assertCurrent });
    const state = this.load();
    const completions = new Set(state.completed_departures[scope] || []);
    if (completionId && completions.has(completionId)) return state.layouts[scope] || emptyRosterLayout(scope);
    if (completionId) {
      if (typeof completionId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(completionId)
          || completions.size >= MAX_RETIRED_MEMBERS) throw new RosterError('roster_limit', 'Departure receipt limit reached.', 413);
      completions.add(completionId);
    }
    const retired = new Set(state.retired_members[scope] || []);
    const previousSize = retired.size;
    for (const id of memberIds) {
      const member = parseRosterMemberId(id);
      if (member.adapterId !== 'hashi' || member.sourceId !== scope) {
        throw new RosterError('roster_member_scope_mismatch', 'Departure belongs to another source.', 409);
      }
      retired.add(id);
    }
    const current = state.layouts[scope] || emptyRosterLayout(scope);
    if (!completionId && retired.size === previousSize) return current;
    if (retired.size > MAX_RETIRED_MEMBERS || (!state.layouts[scope] && Object.keys(state.layouts).length >= MAX_SCOPES)) {
      throw new RosterError('roster_limit', 'Roster retirement limit reached.', 413);
    }
    if (current.revision === Number.MAX_SAFE_INTEGER) throw new RosterError('roster_revision_exhausted', 'Revision limit reached.', 503);
    const next = validateRosterLayout({ ...current, revision: current.revision + 1,
      groups: current.groups.map(group => ({ ...group, member_ids: group.member_ids.filter(id => !retired.has(id)) })),
      ungrouped_member_ids: current.ungrouped_member_ids.filter(id => !retired.has(id)),
    }, { sourceId: scope });
    state.retired_members[scope] = [...retired];
    if (completionId) state.completed_departures[scope] = [...completions];
    state.layouts[scope] = next;
    assertCurrent();
    this.commit(state, assertCurrent, 'Departed memberships could not be retired.');
    try { this.onChange?.({ scope_id: scope, revision: next.revision, group_count: next.groups.length }); } catch {}
    return next;
  }
  permitReturnedMember(scope, memberId, assertCurrent = () => {}) {
    scopeId(scope);
    const parsed = parseRosterMemberId(memberId);
    if (parsed.adapterId !== 'hashi' || parsed.sourceId !== scope) {
      throw new RosterError('roster_member_scope_mismatch', 'Return belongs to another source.', 409);
    }
    const state = this.load();
    const retired = state.retired_members[scope] || [];
    const current = state.layouts[scope] || emptyRosterLayout(scope);
    if (!retired.includes(memberId)) return current;
    if (current.revision === Number.MAX_SAFE_INTEGER) throw new RosterError('roster_revision_exhausted', 'Revision limit reached.', 503);
    state.retired_members[scope] = retired.filter(id => id !== memberId);
    const next = { ...current, revision: current.revision + 1 };
    state.layouts[scope] = next;
    this.commit(state, assertCurrent, 'Returned membership could not be qualified.');
    try { this.onChange?.({ scope_id: scope, revision: next.revision, group_count: next.groups.length }); } catch {}
    return next;
  }
  put(scope, body, assertCurrent = () => {}) {
    scopeId(scope);
    const desired = validateRosterLayout(body, { writable: true, sourceId: scope });
    if (desired.scope_id !== scope) throw new RosterError('roster_scope_mismatch', 'Source scope changed.', 409);
    // No await between load, compare-and-swap and durable commit.
    const state = this.load(); const current = state.layouts[scope] || emptyRosterLayout(scope);
    if (desired.expected_revision !== current.revision) throw new RosterError('roster_revision_conflict', 'Groups were changed by another client.', 409);
    assertCurrent();
    const retired = new Set(state.retired_members[scope] || []);
    if ([...desired.groups.flatMap(group => group.member_ids), ...desired.ungrouped_member_ids].some(id => retired.has(id))) {
      throw new RosterError('roster_revision_conflict', 'A departed membership cannot be restored; reload groups.', 409);
    }
    if (rosterContentEqual(current, desired)) return current;
    if (!state.layouts[scope] && Object.keys(state.layouts).length >= MAX_SCOPES) throw new RosterError('roster_limit', 'Too many saved source scopes.', 413);
    if (current.revision === Number.MAX_SAFE_INTEGER) throw new RosterError('roster_revision_exhausted', 'Revision limit reached.', 503);
    const next = validateRosterLayout({ schema_version: 1, scope_id: scope, revision: current.revision + 1,
      groups: desired.groups, ungrouped_member_ids: desired.ungrouped_member_ids });
    state.layouts[scope] = next;
    this.commit(state, assertCurrent);
    // Advisory diagnostics cannot turn a committed write into a reported failure.
    try { this.onChange?.({ scope_id: scope, revision: next.revision, group_count: next.groups.length }); } catch {}
    return next;
  }
}

/** Express-compatible local middleware; no HASHI/network calls and no new trust mechanism. */

async function forwardedAuthHeaders(req, adminToken = '') {
  const headers = {};
  for (const name of ['authorization', 'x-workbench-session']) {
    const value = typeof req.get === 'function' ? req.get(name) : req.headers?.[name];
    if (typeof value === 'string' && value.trim()) headers[name] = value;
  }
  // The instance decides who may change its shared groups; when this connection
  // has an administrator credential configured, present it so that decision can
  // actually be "yes". It is never the Workbench process token.
  if (typeof adminToken === 'string' && adminToken.trim()) headers['x-workbench-token'] = adminToken.trim();
  return headers;
}

async function readHashiGroups({
  bridgeRequest, req, context, adminToken = '', connectionId = '',
}) {
  let response;
  try {
    response = await bridgeRequest('/api/v1/roster/groups', {
      method: 'GET', headers: await forwardedAuthHeaders(req, adminToken), cache: 'no-store',
      ...(connectionId ? { connection_id: connectionId } : {}),
    });
  } catch {
    throw new RosterError('roster_source_unavailable', 'The instance cannot be reached for groups.', 503);
  }
  const status = Number(response?.status) || 0;
  if (!response?.ok) {
    // A connection that cannot answer must say so: an empty group list would
    // look like "this instance has no groups" and invite the user to overwrite
    // live groups with nothing.
    if (status === 404) throw new RosterError('roster_source_unsupported', 'This instance does not own groups yet.', 503);
    if (status === 401 || status === 403) throw new RosterError('roster_source_denied', 'The instance refused the groups request.', 502);
    throw new RosterError('roster_source_unavailable', 'The instance could not answer with groups.', 503);
  }
  let payload;
  try { payload = await response.json(); } catch {
    throw new RosterError('roster_source_invalid', 'The instance answered with no usable groups.', 502);
  }
  return {
    document: payload,
    layout: hashiToLayout(payload, context.scopeId),
  };
}

async function writeHashiGroups({
  bridgeRequest, req, context, mapped, expectedRevision, adminToken = '', connectionId = '',
  identities = null,
}) {
  const document = {
    expected_revision: expectedRevision,
    groups: mapped.groups,
    ungrouped_members: mapped.ungrouped_members,
  };
  if (identities || Object.keys(mapped.member_identities).length > 0) {
    document.member_identities = mapped.member_identities;
  }
  let response;
  try {
    response = await bridgeRequest('/api/v1/roster/groups', {
      method: 'PUT',
      headers: { ...await forwardedAuthHeaders(req, adminToken), 'content-type': 'application/json' },
      body: JSON.stringify(document),
      ...(connectionId ? { connection_id: connectionId } : {}),
    });
  } catch {
    throw new RosterError('roster_source_unavailable', 'The instance cannot be reached to save groups.', 503);
  }
  if (!response?.ok) {
    const status = Number(response?.status) || 0;
    if (status === 409) throw new RosterError('roster_revision_conflict', 'Groups changed on the instance.', 409);
    if (status === 403) {
      throw new RosterError(
        'roster_admin_required',
        'The instance requires an administrator credential to change its groups.',
        403,
      );
    }
    if (status === 400) {
      let payload = null;
      try { payload = await response.json(); } catch {}
      if (payload?.error_code === 'roster_unknown_member') {
        const error = new RosterError('roster_unknown_member', 'The instance does not know some members.', 409);
        error.unknown_members = payload.unknown_members || [];
        throw error;
      }
      throw new RosterError('roster_source_invalid', 'The instance refused the groups document.', 502);
    }
    throw new RosterError('roster_source_unavailable', 'The instance refused the change.', 503);
  }
  let payload;
  try { payload = await response.json(); } catch {
    throw new RosterError('roster_source_invalid', 'The instance answered with no usable groups.', 502);
  }
  return hashiToLayout(payload, context.scopeId);
}

function failureBody(error) {
  const known = error instanceof RosterError;
  const body = { ok: false, error_code: known ? error.code : 'roster_storage_unavailable' };
  if (known && Array.isArray(error.unknown_members)) body.unknown_members = error.unknown_members;
  return { status: known ? error.status : 503, body };
}

/**
 * Express-compatible roster middleware.
 *
 * With `sourceStore.source === 'workbench'` this is the historical local store:
 * no network call and no new trust mechanism. With `'hashi'`, the instance is
 * the single authority and its answer is used as-is, including its revision.
 */
export function createRosterLayoutRouter({
  store, getConnection, isAllowed = isLocalWorkbenchRequest, log = () => {},
  sourceStore = null, bridgeRequest = null, adminToken = null, isOperator = null,
  getAgents = null,
} = {}) {
  const operatorCheck = typeof isOperator === 'function'
    ? async (req) => {
      try { return (await isOperator(req)) === true; } catch { return false; }
    }
    : null;
  const adminTokenFor = (connectionId) => (typeof adminToken === 'function' ? adminToken(connectionId) : (adminToken || ''));
  // This connection's real Agents, so a lifecycle-qualified member can reach the
  // name HASHI stores. Without it the two sides cannot name the same Agent.
  const identitiesFor = async (context) => {
    if (typeof getAgents !== 'function') return null;
    let agents;
    try { agents = await getAgents(context.connectionId); } catch {
      throw new RosterError('roster_source_unavailable', 'The Agent list of this instance is unavailable.', 503);
    }
    if (!Array.isArray(agents)) {
      throw new RosterError('roster_source_unavailable', 'The Agent list of this instance is unavailable.', 503);
    }
    return agentIdentityMaps(agents, context.scopeId);
  };
  if (!store || typeof getConnection !== 'function') throw new TypeError('Roster store and connection resolver are required.');
  return async function rosterLayoutRoute(req, res, next) {
    if (!['', '/'].includes(req.path || '')) return next();
    res.set('Cache-Control', 'no-store');
    if (!isAllowed(req)) return res.status(403).json({ ok: false, error_code: 'roster_origin_denied' });
    if (!['GET', 'PUT'].includes(req.method)) return res.status(405).set('Allow', 'GET, PUT').json({ ok: false, error_code: 'roster_method_not_allowed' });
    const start = Date.now();
    try {
      if (req.method === 'PUT' && Buffer.byteLength(JSON.stringify(req.body ?? null)) > ROSTER_LIMITS.bytes) {
        throw new RosterError('roster_limit', 'Request is too large.', 413);
      }
      const context = rosterConnectionContext(getConnection());
      if (req.get('X-Workbench-Connection-Id') !== context.connectionId
          || req.get('X-Workbench-Connection-Scope') !== context.endpointFingerprint) {
        throw new RosterError('roster_connection_changed', 'Connection changed; reload groups.', 409);
      }
      const assertCurrent = () => {
        const current = rosterConnectionContext(getConnection());
        if (current.scopeId !== context.scopeId || current.endpointFingerprint !== context.endpointFingerprint) {
          throw new RosterError('roster_connection_changed', 'Connection changed; reload groups.', 409);
        }
      };
      // Fixed here, before any await: the credential and the target belong to
      // this connection, so a write cannot land on a different instance while
      // the request is waiting for its authorization to be decided.
      const boundToken = adminTokenFor(context.connectionId);
      const source = sourceStore ? sourceStore.read().source : 'workbench';
      // The editor sends the authority its draft was opened against. A draft
      // that was opened before the source moved belongs to the other side, and
      // the two sides keep independent revisions, so matching revision numbers
      // are not proof that it is the same groups. Refuse it and keep the draft
      // rather than writing one side's groups onto the other.
      //
      // Where the source can be switched, every write has to say which side it
      // is writing. A client that says nothing (an older editor, or a draft
      // stripped of its marker) may belong to either side, and matching
      // revisions across two independently numbered stores prove nothing, so a
      // silent write is refused exactly like a mismatched one.
      const declaredSource = String(req.get('X-Workbench-Group-Source') || '').trim();
      if (req.method === 'PUT' && sourceStore && declaredSource !== source) {
        throw new RosterError('roster_source_changed', 'The Agent group source changed; reload groups.', 409);
      }
      let layout;
      // A GET answered from the last groups the instance gave us instead of from
      // the instance itself. The reader is told so, and a cached answer is not
      // editable: saving still needs the live instance.
      let stale = false;
      const cachedGroups = () => (typeof store.readHashiCache === 'function' ? store.readHashiCache(context.scopeId) : null);
      if (source === 'hashi') {
        // Writing the instance's shared groups is an administrator write there,
        // so it is an administrator write here too: the saved instance
        // credential is forwarded only after the *actual requester* proves they
        // are the operator. Anything less would let any page on this machine
        // borrow the administrator's credential through the ordinary editor.
        if (typeof bridgeRequest === 'function' && req.method === 'PUT' && operatorCheck && !(await operatorCheck(req))) {
          throw new RosterError(
            'roster_admin_required',
            'Only an instance administrator may change the groups every Workbench shares.',
            403,
          );
        }
        // The authorization check awaited above: the selection could have moved
        // while it ran, so re-prove the target before anything is written.
        assertCurrent();
        const identities = req.method === 'PUT' ? await identitiesFor(context) : null;
        assertCurrent();
        const desired = req.method === 'PUT'
          ? validateRosterLayout(req.body, { writable: true, sourceId: context.scopeId })
          : null;
        const target = {
          bridgeRequest, req, context, adminToken: boundToken, connectionId: context.connectionId, identities,
        };
        let current = null;
        let unreachable = null;
        if (typeof bridgeRequest === 'function') {
          try {
            current = await readHashiGroups(target);
          } catch (error) {
            // Only an instance that cannot be reached falls back to the cache. A
            // refusal (401/403/404) is a real answer about authority, not an
            // outage, and is reported as one.
            if (req.method !== 'GET' || error?.code !== 'roster_source_unavailable') throw error;
            unreachable = error;
          }
        }
        if (current) {
          assertCurrent();
          layout = current.layout;
          if (typeof store.cacheHashiLayout === 'function') store.cacheHashiLayout(context.scopeId, layout);
        } else {
          const offline = req.method === 'GET' ? cachedGroups() : null;
          if (!offline) {
            throw unreachable || new RosterError('roster_source_unavailable', 'The HASHI groups source needs a connection.', 503);
          }
          layout = offline.layout;
          stale = true;
        }
        if (current && desired) {
          if (sourceStore.read().source !== source) {
            throw new RosterError('roster_source_changed', 'The Agent group source changed; reload groups.', 409);
          }
          if (desired.expected_revision !== layout.revision) {
            throw new RosterError('roster_revision_conflict', 'Groups changed on the instance.', 409);
          }
          const mapped = layoutToHashi(desired, context.scopeId, { identities, current: current.document });
          if (mapped.omitted.length) {
            const error = new RosterError('roster_unknown_member', 'Some members cannot be preserved on the instance.', 409);
            error.unknown_members = mapped.omitted;
            throw error;
          }
          layout = await writeHashiGroups({ ...target, mapped, expectedRevision: layout.revision });
        }
      } else {
        layout = req.method === 'GET'
          ? store.get(context.scopeId, { legacyScope: context.legacyScopeId, assertCurrent })
          : store.put(context.scopeId, req.body, assertCurrent);
      }
      assertCurrent();
      try {
        log(req.method === 'GET' ? 'roster.load_completed' : 'roster.save_completed', {
          scope_summary: context.scopeId.slice(0, 19), source,
          revision: layout.revision, group_count: layout.groups.length, duration_ms: Date.now() - start,
        });
      } catch {}
      res.set('X-Workbench-Group-Source', source);
      if (stale) res.set('X-Workbench-Group-Stale', '1');
      return res.json(layout);
    } catch (error) {
      const { status, body } = failureBody(error);
      try { log('roster.request_failed', { error_code: body.error_code, method: req.method, duration_ms: Date.now() - start }); } catch {}
      return res.status(status).json(body);
    }
  };
}

/**
 * POST /api/roster/v1/sync — copy the groups from one side onto the other.
 *
 * One request, one write. There is no preview to approve, nothing to send back
 * and no state to go stale: the operator picks a direction and the copy runs.
 * When a member cannot be carried across, the answer says how many were left
 * behind instead of reporting a clean success.
 */
export function createRosterSyncRouter({
  store, sourceStore, getConnection, isAllowed = isLocalWorkbenchRequest,
  bridgeRequest = null, log = () => {}, isOperator = async () => true, adminToken = null,
  getAgents = null,
} = {}) {
  if (!store || !sourceStore || typeof getConnection !== 'function') {
    throw new TypeError('Roster store, group source store and connection resolver are required.');
  }
  const adminTokenFor = connectionId => (typeof adminToken === 'function' ? adminToken(connectionId) : (adminToken || ''));
  // The instance stores names; the layout keys members by lifecycle id. One map
  // per request, built from this connection's real Agent list.
  const identitiesFor = async (context) => {
    if (typeof getAgents !== 'function') return null;
    let agents;
    try { agents = await getAgents(context.connectionId); } catch { agents = null; }
    if (!Array.isArray(agents)) {
      throw new RosterError('roster_source_unavailable', 'The Agent list of this instance is unavailable.', 503);
    }
    return agentIdentityMaps(agents, context.scopeId);
  };
  return async function rosterSyncRoute(req, res, next) {
    if (!['', '/'].includes(req.path || '')) return next();
    res.set('Cache-Control', 'no-store');
    if (!isAllowed(req)) return res.status(403).json({ ok: false, error_code: 'roster_origin_denied' });
    if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').json({ ok: false, error_code: 'roster_method_not_allowed' });
    try {
      const direction = req.body?.direction;
      if (!['workbench_to_hashi', 'hashi_to_workbench'].includes(direction)) {
        throw new RosterError('roster_sync_direction_invalid', 'Unknown sync direction.', 400);
      }
      // A page loaded before the preview step was removed still runs the old
      // two-step flow: a preview (`dry_run`), then an apply that sends back the
      // plan it approved (`expected`). Both are refused. The preview would copy
      // for real, and the apply would copy from a plan that no longer exists —
      // groups added since then are not in it, so writing it overwrites them.
      // Neither call writes or reads anything; the page reloads into the
      // one-click button instead.
      const body = req.body || {};
      const carriesOldPreviewProtocol = ['dry_run', 'expected']
        .some(key => Object.prototype.hasOwnProperty.call(body, key));
      if (carriesOldPreviewProtocol) {
        throw new RosterError(
          'roster_sync_preview_removed',
          'Sync no longer has a preview step; reload the page and use Sync now.',
          409,
        );
      }
      if (typeof bridgeRequest !== 'function') {
        throw new RosterError('roster_source_unavailable', 'Sync needs a HASHI connection.', 503);
      }
      const context = rosterConnectionContext(getConnection());
      if (req.get('X-Workbench-Connection-Id') !== context.connectionId
          || req.get('X-Workbench-Connection-Scope') !== context.endpointFingerprint) {
        throw new RosterError('roster_connection_changed', 'Connection changed; reload groups.', 409);
      }
      const assertCurrent = () => {
        const current = rosterConnectionContext(getConnection());
        if (current.scopeId !== context.scopeId || current.endpointFingerprint !== context.endpointFingerprint) {
          throw new RosterError('roster_connection_changed', 'Connection changed; reload groups.', 409);
        }
      };
      let mayApply = true;
      try { mayApply = (await isOperator(req)) === true; } catch { mayApply = false; }
      if (!mayApply) {
        throw new RosterError('roster_admin_required', 'Only an administrator may sync Agent groups.', 403);
      }
      assertCurrent();
      const toHashi = direction === 'workbench_to_hashi';
      const target = {
        bridgeRequest, req, context, adminToken: adminTokenFor(context.connectionId), connectionId: context.connectionId,
      };
      const remote = await readHashiGroups(target);
      assertCurrent();
      const local = store.get(context.scopeId, { legacyScope: context.legacyScopeId, assertCurrent });
      let written;
      let copied = { groups: [], ungrouped: [] };
      let skipped = [];
      if (toHashi) {
        const identities = await identitiesFor(context);
        assertCurrent();
        const mapped = layoutToHashi(local, context.scopeId, { identities, current: remote.document });
        skipped = mapped.omitted || [];
        written = await writeHashiGroups({
          ...target, identities, mapped, expectedRevision: remote.layout.revision,
        });
        // Count what was sent. The instance's echo is not a second opinion: what
        // the copy result says is what this request handed over.
        copied = { groups: mapped.groups, ungrouped: mapped.ungrouped_members };
      } else {
        written = store.put(context.scopeId, rosterWriteBody(remote.layout, local.revision), assertCurrent);
        copied = { groups: written.groups, ungrouped: written.ungrouped_member_ids };
      }
      assertCurrent();
      try {
        log('roster.sync_applied', { direction, skipped: skipped.length, revision: written.revision });
      } catch {}
      return res.json({
        ok: true,
        direction,
        revision: written.revision,
        groups: copied.groups.length,
        members: copied.groups.reduce((total, group) => total + (group.member_ids || group.members || []).length, 0)
          + copied.ungrouped.length,
        skipped,
      });
    } catch (error) {
      const { status, body } = failureBody(error);
      return res.status(status).json(body);
    }
  };
}
