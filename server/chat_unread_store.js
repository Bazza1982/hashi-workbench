import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import debugLogging from '../debug_log.cjs';
import { cloudflareRayId, responseMediaType } from '../shared/http_response_facts.js';
import { shouldPersistUiTelemetryEvent } from './log_diet.js';

import {
  CHAT_UNREAD_SCHEMA_VERSION,
  MAX_CHAT_UNREAD_COMPATIBILITY_VERSIONS,
  canonicalUnreadScopeToken,
  emptyUnreadLedger,
  mergeUnreadLedgers,
  validateUnreadLedger,
  validateUnreadScopeToken,
} from '../shared/chat_unread_contract.js';

export const MAX_CHAT_UNREAD_SCOPES = 2048;
// Scopes per HTTP request. Transmission size, not a limit on what a user action
// may change: a larger action is staged over several requests and published as
// one logical commit (see `beginCommit`).
export const MAX_CHAT_UNREAD_SYNC_SCOPES = 128;
// Scopes one logical commit may change. It equals the state bound, so every
// group the roster can hold still commits as a single unit.
export const MAX_CHAT_UNREAD_COMMIT_SCOPES = MAX_CHAT_UNREAD_SCOPES;
const MAX_OPEN_COMMITS = 8;
const COMMIT_TTL_MS = 60_000;
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKBENCH_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
const SCOPE_RECORD_SCHEMA = 'hashi_chat_unread_scope/v1';
const SCOPE_FILE_NAME = /^[a-f0-9]{64}\.json$/u;

export class ChatUnreadStoreError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ChatUnreadStoreError';
    this.code = code;
    this.status = status;
  }
}

function fail(code, message, status = 400) {
  throw new ChatUnreadStoreError(code, message, status);
}

function emptyState() {
  return { schema_version: CHAT_UNREAD_SCHEMA_VERSION, revision: 0, scopes: {} };
}

function safeJson(pathname) {
  try { return JSON.parse(fs.readFileSync(pathname, 'utf8')); }
  catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new ChatUnreadStoreError('chat_unread_state_unreadable', 'Workbench unread state is unreadable.', 500);
  }
}

function atomicJsonWrite(pathname, payload) {
  atomicTextWrite(pathname, `${JSON.stringify(payload)}\n`);
}

function readScopeText(pathname) {
  try { return fs.readFileSync(pathname, 'utf8'); }
  catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function atomicTextWrite(pathname, text) {
  fs.mkdirSync(path.dirname(pathname), { recursive: true, mode: 0o700 });
  const temporary = `${pathname}.tmp-${process.pid}-${Date.now()}`;
  let handle = null;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, text, 'utf8');
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = null;
    fs.renameSync(temporary, pathname);
    try { fs.chmodSync(pathname, 0o600); } catch { /* Windows permissions differ. */ }
  } finally {
    if (handle !== null) try { fs.closeSync(handle); } catch { /* Best effort after a failed write. */ }
    try { fs.rmSync(temporary, { force: true }); } catch { /* Atomic rename removed it. */ }
  }
}

function discardFile(pathname) {
  try { fs.rmSync(pathname, { force: true }); } catch { /* Best effort cleanup of a staging file. */ }
}

function scopeRecordName(scopeToken) {
  return `${createHash('sha256').update(scopeToken).digest('hex')}.json`;
}

function readPendingCommit(pathname) {
  try {
    const text = readScopeText(pathname);
    if (text === null) return null;
    const { id, files } = JSON.parse(text);
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/u.test(id)
      || !Array.isArray(files) || files.length === 0 || files.length > MAX_CHAT_UNREAD_COMMIT_SCOPES) {
      throw new Error('Invalid unread commit journal.');
    }
    const savedFiles = new Map();
    for (const { name, existed } of files) {
      if (typeof name !== 'string' || !SCOPE_FILE_NAME.test(name)
        || typeof existed !== 'boolean' || savedFiles.has(name)) {
        throw new Error('Invalid unread commit entry.');
      }
      const target = path.join(path.dirname(pathname), name);
      savedFiles.set(name, existed ? target + '.prev-' + id : null);
    }
    return { id, savedFiles };
  } catch {
    fail('chat_unread_store_unavailable', 'Workbench unread commit journal is unavailable.', 503);
  }
}

function loadScopeRecords(directory, savedFiles = new Map()) {
  let files;
  try {
    files = new Map(fs.readdirSync(directory).filter((name) => SCOPE_FILE_NAME.test(name))
      .map((name) => [name, path.join(directory, name)]));
  } catch (error) {
    if (error?.code === 'ENOENT' && !savedFiles.size) return { records: [], corruptFiles: new Set() };
    throw new ChatUnreadStoreError('chat_unread_state_unreadable', 'Workbench unread state is unreadable.', 500);
  }
  for (const [name, backup] of savedFiles) {
    if (backup) files.set(name, backup);
    else files.delete(name);
  }
  if (files.size > MAX_CHAT_UNREAD_SCOPES) {
    fail('chat_unread_state_corrupt', 'Workbench unread state is corrupt.', 500);
  }
  const records = [];
  const corruptFiles = new Set();
  for (const [name, pathname] of files) {
    try {
      const payload = safeJson(pathname);
      if (!payload || payload.schema !== SCOPE_RECORD_SCHEMA) {
        fail('chat_unread_state_corrupt', 'Workbench unread state is corrupt.', 500);
      }
      let scopeToken;
      try { scopeToken = validateUnreadScopeToken(payload.scope); }
      catch { fail('chat_unread_state_corrupt', 'Workbench unread state contains an invalid scope.', 500); }
      if (scopeRecordName(scopeToken) !== name) {
        fail('chat_unread_state_corrupt', 'Workbench unread state contains an invalid scope.', 500);
      }
      const record = payload.record;
      if (!record || typeof record !== 'object' || Array.isArray(record)
        || !Number.isSafeInteger(record.revision) || record.revision < 0
        || typeof record.updated_at !== 'string'
        || record.updated_at.length < 1 || record.updated_at.length > 80) {
        fail('chat_unread_state_corrupt', 'Workbench unread state contains an invalid revision.', 500);
      }
      let ledger;
      try { ledger = validateUnreadLedger(record.ledger); }
      catch { fail('chat_unread_state_corrupt', 'Workbench unread state contains invalid metadata.', 500); }
      records.push({ scopeToken, record: { ...record, ledger } });
    } catch {
      if (savedFiles.has(name)) {
        fail('chat_unread_store_unavailable', 'Workbench unread commit backup is unavailable.', 503);
      }
      corruptFiles.add(name);
    }
  }
  return { records, corruptFiles };
}

function archiveLegacyState(pathname) {
  const archivePath = `${pathname}.legacy-v2`;
  try {
    fs.copyFileSync(pathname, archivePath, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    if (error?.code !== 'EEXIST') {
      throw new ChatUnreadStoreError(
        'chat_unread_state_archive_failed',
        'Workbench unread legacy state could not be archived.',
        500,
      );
    }
  }
}

// Keep the source until a new archive is written or its records are already
// recoverable from the shards and the existing archive.
function retireLegacyState(pathname, snapshotScopes, shardScopes, loadedAt) {
  const archivePath = `${pathname}.legacy-v2`;
  try {
    if (!fs.existsSync(archivePath)) {
      fs.copyFileSync(pathname, archivePath, fs.constants.COPYFILE_EXCL);
    } else if (!copyScopesCovered(snapshotScopes, shardScopes)) {
      const archive = safeJson(archivePath);
      if (archive === null) return;
      const { state } = normalizeState(archive, loadedAt);
      if (!copyScopesCovered(snapshotScopes, shardScopes, state.scopes)) return;
    }
    fs.rmSync(pathname, { force: true });
  } catch {
    // Keep the source if archiving or verifying its replacement fails.
  }
}

// Live reads must still have every scope after retiring the snapshot.
function legacyScopesMigrated(legacyScopes, shardScopes) {
  return Object.entries(legacyScopes).every(([scopeToken, record]) => (
    (shardScopes[scopeToken]?.revision ?? -1) >= record.revision
  ));
}

// A scope revision can be reused when a shard is rebuilt. Compare the actual
// unread ledger as well as the revision before treating a copy as redundant.
function copyScopesCovered(copyScopes, ...durableSources) {
  return Object.entries(copyScopes).every(([scopeToken, record]) => durableSources.some((scopes) => {
    const live = scopes[scopeToken];
    return live && live.revision >= record.revision && isDeepStrictEqual(live.ledger, record.ledger);
  }));
}

// Reclaim expired duplicate migration snapshots. Keep any copy whose contents
// cannot be read, validated or matched against durable live state.
export const MIGRATION_COPY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function reapMigrationCopies(pathname, durableScopes) {
  const now = Date.now();
  const directory = path.dirname(pathname);
  const base = path.basename(pathname);
  let names;
  try {
    names = fs.readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    const archive = name === `${base}.legacy-v2`;
    const identity = name.startsWith(`${base}.pre-instance-identity-`) && name.endsWith('.json');
    if (!archive && !identity) continue;
    const target = path.join(directory, name);
    try {
      const stat = fs.statSync(target);
      if (!stat.isFile() || now - stat.mtimeMs < MIGRATION_COPY_MAX_AGE_MS) continue;
      const copy = safeJson(target);
      if (copy === null) continue;
      const { state } = normalizeState(copy, new Date(stat.mtimeMs).toISOString());
      if (copyScopesCovered(state.scopes, durableScopes)) fs.rmSync(target, { force: true });
    } catch {
      // Keep the copy when reading, validating or removing it fails.
    }
  }
}

function hasScopeRecords(directory) {
  try {
    return fs.readdirSync(directory).some((name) => SCOPE_FILE_NAME.test(name));
  } catch {
    return false;
  }
}

function safeRevision(value, field, { required = true } = {}) {
  if (!required && value === undefined) return 0;
  if (!Number.isSafeInteger(value) || value < 0) fail('chat_unread_request_invalid', `${field} is invalid.`);
  return value;
}

function migratedVisibleVersionState(entry, { baselineAccepted }) {
  const marker = entry.fingerprints[entry.fingerprint];
  const received = entry.receivedRevision;
  return {
    read: Boolean(marker?.read || (received > 0 && entry.readRevision >= received)),
    baseline: Boolean(baselineAccepted && (
      marker?.baseline || (received > 0 && entry.baselineRevision >= received)
    )),
  };
}

function retainMigratedVisibleVersion(entry, source, state, gaps) {
  const fingerprint = source.fingerprint;
  const previous = entry.fingerprints[fingerprint];
  if (!previous
    && Object.keys(entry.fingerprints).length >= MAX_CHAT_UNREAD_COMPATIBILITY_VERSIONS) {
    gaps.compatibility_capacity = true;
    return;
  }
  entry.fingerprints[fingerprint] = {
    read: Boolean(previous?.read || state.read),
    baseline: Boolean(previous?.baseline || state.baseline),
  };
}

/**
 * Scope-v2 aliases can contain byte offsets and source ordinals for the same
 * conversation. The later durable scope record owns the active numeric domain;
 * exact visible versions carry read/baseline credit across domains.
 */
function mergeMigratedUnreadLedgers(previous, incoming) {
  const merged = mergeUnreadLedgers(previous, incoming);
  const next = {
    ...merged,
    entries: { ...merged.entries },
    gaps: { ...merged.gaps },
  };
  for (const id of Object.keys(incoming.entries)) {
    if (!Object.hasOwn(previous.entries, id)) continue;
    const earlier = previous.entries[id];
    const current = incoming.entries[id];
    const earlierState = migratedVisibleVersionState(earlier, {
      baselineAccepted: previous.baselineId === next.baselineId,
    });
    const currentState = migratedVisibleVersionState(current, {
      baselineAccepted: incoming.baselineId === next.baselineId,
    });
    const entry = {
      ...next.entries[id],
      channel: current.channel,
      receivedRevision: current.receivedRevision,
      readRevision: current.readRevision,
      baselineRevision: incoming.baselineId === next.baselineId
        ? current.baselineRevision : 0,
      fingerprint: current.fingerprint,
      fingerprints: { ...next.entries[id].fingerprints },
    };

    if (earlier.fingerprint === current.fingerprint) {
      if (earlierState.read || currentState.read) {
        entry.readRevision = entry.receivedRevision;
      }
      if (earlierState.baseline || currentState.baseline) {
        entry.baselineRevision = entry.receivedRevision;
      }
    } else {
      next.gaps.version_order_unknown = true;
    }
    retainMigratedVisibleVersion(entry, earlier, earlierState, next.gaps);
    retainMigratedVisibleVersion(entry, current, currentState, next.gaps);
    next.entries[id] = entry;
  }
  return next;
}

function normalizeState(value, migratedAt) {
  if (!value) return { state: emptyState(), migrated: false, changedScopeCount: 0 };
  if (value.schema_version !== CHAT_UNREAD_SCHEMA_VERSION
    || !value.scopes || typeof value.scopes !== 'object' || Array.isArray(value.scopes)
    || Object.keys(value.scopes).length > MAX_CHAT_UNREAD_SCOPES) {
    fail('chat_unread_state_corrupt', 'Workbench unread state is corrupt.', 500);
  }
  const state = emptyState();
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) {
    fail('chat_unread_state_corrupt', 'Workbench unread state contains an invalid revision.', 500);
  }
  state.revision = value.revision;
  const migratedScopes = new Set();
  const records = Object.entries(value.scopes)
    .sort(([, left], [, right]) => Number(left?.revision || 0) - Number(right?.revision || 0));
  for (const [rawScope, rawRecord] of records) {
    let scopeToken;
    try { scopeToken = canonicalUnreadScopeToken(rawScope); }
    catch { fail('chat_unread_state_corrupt', 'Workbench unread state contains an invalid scope.', 500); }
    if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) {
      fail('chat_unread_state_corrupt', 'Workbench unread state contains an invalid record.', 500);
    }
    let ledger;
    try { ledger = validateUnreadLedger(rawRecord.ledger); }
    catch { fail('chat_unread_state_corrupt', 'Workbench unread state contains invalid metadata.', 500); }
    const revision = rawRecord.revision;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision > state.revision
      || typeof rawRecord.updated_at !== 'string'
      || rawRecord.updated_at.length < 1 || rawRecord.updated_at.length > 80) {
      fail('chat_unread_state_corrupt', 'Workbench unread state contains an invalid revision.', 500);
    }
    const previous = state.scopes[scopeToken];
    if (previous) {
      const latest = revision >= previous.revision ? rawRecord : previous;
      state.scopes[scopeToken] = {
        revision: Math.max(previous.revision, revision),
        updated_at: latest.updated_at,
        ledger: mergeMigratedUnreadLedgers(previous.ledger, ledger),
      };
    } else {
      state.scopes[scopeToken] = { revision, updated_at: rawRecord.updated_at, ledger };
    }
    if (scopeToken !== rawScope || previous) migratedScopes.add(scopeToken);
  }
  for (const scopeToken of migratedScopes) {
    state.revision += 1;
    state.scopes[scopeToken] = {
      ...state.scopes[scopeToken],
      revision: state.revision,
      updated_at: migratedAt,
    };
  }
  const metadataMigrated = value.legacy_adoptions !== undefined;
  if (metadataMigrated) {
    state.revision += 1;
  }
  return {
    state,
    migrated: migratedScopes.size > 0 || metadataMigrated,
    changedScopeCount: migratedScopes.size,
  };
}

function normalizeRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.schema_version !== CHAT_UNREAD_SCHEMA_VERSION || !Array.isArray(value.scopes)
    || value.scopes.length > MAX_CHAT_UNREAD_SYNC_SCOPES) {
    fail('chat_unread_request_invalid', 'Unread sync request is invalid.');
  }
  const seen = new Set();
  return value.scopes.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('chat_unread_request_invalid', 'Unread sync scope is invalid.');
    let requestedScopeToken;
    let scopeToken;
    try {
      requestedScopeToken = validateUnreadScopeToken(raw.scope_token);
      scopeToken = requestedScopeToken;
    }
    catch { fail('chat_unread_scope_invalid', 'Unread sync scope is invalid.'); }
    if (seen.has(scopeToken)) fail('chat_unread_request_invalid', 'Unread sync contains a duplicate scope.');
    seen.add(scopeToken);
    let ledger;
    if (raw.ledger !== undefined) {
      try { ledger = validateUnreadLedger(raw.ledger); }
      catch { fail('chat_unread_ledger_invalid', 'Unread sync metadata is invalid.'); }
    }
    return {
      scopeToken,
      requestedScopeToken,
      knownRevision: safeRevision(raw.known_revision, 'known revision', { required: false }),
      ledger,
    };
  });
}

export class ChatUnreadStore {
  constructor({
    env = process.env,
    stateDir,
    filePath,
    scopeDir,
    now,
    onChange,
    writeState,
    writeScope,
    readScopeFile,
    writeScopeFile,
    renameFile,
  } = {}) {
    const root = path.resolve(stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_WORKBENCH_STATE_DIR);
    this.filePath = path.resolve(filePath || path.join(root, 'chat-unread-state.json'));
    this.scopeDir = path.resolve(scopeDir || `${this.filePath}.d`);
    this.pendingCommitFile = path.join(this.scopeDir, '.pending-commit.json');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.writeState = typeof writeState === 'function' ? writeState : atomicJsonWrite;
    this.writeScope = typeof writeScope === 'function'
      ? writeScope
      : (...args) => this.writeState(...args);
    this.readScopeFile = typeof readScopeFile === 'function' ? readScopeFile : readScopeText;
    this.writeScopeFile = typeof writeScopeFile === 'function' ? writeScopeFile : atomicTextWrite;
    this.renameFile = typeof renameFile === 'function' ? renameFile : (from, to) => fs.renameSync(from, to);
    this.state = null;
    // Open logical commits: one user action that outgrows a single request is
    // staged here and only becomes durable when it is published as a whole.
    this.commits = new Map();
  }

  sweepCommits(now = Date.now()) {
    for (const [id, session] of this.commits) {
      if (now - session.startedAt > COMMIT_TTL_MS) this.commits.delete(id);
    }
  }

  commitSession(id) {
    this.sweepCommits();
    const session = typeof id === 'string' ? this.commits.get(id) : null;
    if (!session) fail('chat_unread_commit_unknown', 'Unread commit is not open.', 409);
    return session;
  }

  /**
   * Open a logical commit. Nothing is written until `publishCommit`, so a user
   * action that spans several requests still lands as one atomic group: either
   * every scope it covers is committed, or none is.
   */
  beginCommit() {
    this.sweepCommits();
    if (this.commits.size >= MAX_OPEN_COMMITS) {
      fail('chat_unread_commit_limit', 'Too many unread commits are open.', 429);
    }
    const current = this.load();
    const id = randomUUID();
    this.commits.set(id, {
      state: { ...current, scopes: { ...current.scopes } },
      bases: new Map(),
      tokens: new Map(),
      changed: [],
      errors: new Map(),
      corrupted: new Set(),
      stagedCount: 0,
      startedAt: Date.now(),
    });
    return {
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      logical_commit: { id, max_scopes: MAX_CHAT_UNREAD_COMMIT_SCOPES },
    };
  }

  /** Stage one request's worth of scopes into an open commit. Writes nothing. */
  stageCommit(id, request) {
    const session = this.commitSession(id);
    const scopes = normalizeRequest(request);
    if (session.stagedCount + scopes.length > MAX_CHAT_UNREAD_COMMIT_SCOPES) {
      fail('chat_unread_commit_scope_limit', 'Unread commit covers too many scopes.', 413);
    }
    for (const item of scopes) {
      const recorded = session.tokens.get(item.scopeToken);
      if (recorded === undefined) session.tokens.set(item.scopeToken, item.requestedScopeToken);
      if (this.corruptScopeFiles?.has(scopeRecordName(item.scopeToken))) {
        session.corrupted.add(item.scopeToken);
        continue;
      }
      if (!item.ledger) continue;
      if (!session.bases.has(item.scopeToken)) {
        session.bases.set(item.scopeToken, session.state.scopes[item.scopeToken]?.revision ?? 0);
      }
      const previous = session.state.scopes[item.scopeToken];
      const merged = mergeUnreadLedgers(previous?.ledger || emptyUnreadLedger(), item.ledger);
      if (previous && previous.ledger === merged) continue;
      if (!previous && Object.keys(session.state.scopes).length >= MAX_CHAT_UNREAD_SCOPES) {
        fail('chat_unread_scope_limit', 'Workbench unread scope limit reached.', 409);
      }
      session.state.revision += 1;
      session.state.scopes[item.scopeToken] = {
        revision: session.state.revision,
        updated_at: this.now(),
        ledger: merged,
      };
      if (!session.changed.includes(item.scopeToken)) session.changed.push(item.scopeToken);
    }
    session.stagedCount += scopes.length;
    return {
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      committed: false,
      staged: true,
      logical_commit: { id, staged_scopes: session.stagedCount },
    };
  }

  /** Publish every staged scope as one group, or nothing at all. */
  publishCommit(id) {
    const session = this.commitSession(id);
    const current = this.load();
    for (const scope of session.changed) {
      const base = session.bases.get(scope) ?? 0;
      const committedRevision = current.scopes[scope]?.revision ?? 0;
      if (committedRevision !== base) {
        // Another writer changed a scope this commit is based on. Publishing
        // would merge onto a state the user never saw, so refuse the whole
        // group and keep everything as it was.
        this.commits.delete(id);
        fail('chat_unread_commit_conflict', 'Unread commit conflicts with a newer change.', 409);
      }
    }
    let state = current;
    const published = [];
    for (const scope of session.changed) {
      if (state === current) state = { ...current, scopes: { ...current.scopes } };
      state.revision += 1;
      const staged = session.state.scopes[scope];
      state.scopes[scope] = { revision: state.revision, updated_at: this.now(), ledger: staged.ledger };
      published.push(scope);
    }
    if (published.length) {
      try {
        this.commitScopeRecords(published.map((scopeToken) => ({
          pathname: path.join(this.scopeDir, scopeRecordName(scopeToken)),
          payload: {
            schema: SCOPE_RECORD_SCHEMA,
            scope: scopeToken,
            record: state.scopes[scopeToken],
          },
        })));
      } catch (error) {
        this.state = null;
        this.commits.delete(id);
        throw error;
      }
    }
    this.state = state;
    this.commits.delete(id);
    if (published.length) {
      try { this.onChange?.({ revision: state.revision, changed_scope_count: published.length }); }
      catch { /* Invalidation is advisory; durable state already committed. */ }
    }
    const responseScopes = [];
    for (const [scopeToken, requestedScopeToken] of session.tokens) {
      if (session.corrupted.has(scopeToken)) {
        responseScopes.push({
          scope_token: requestedScopeToken,
          revision: 0,
          ledger: null,
          error_code: 'chat_unread_state_corrupt',
        });
        continue;
      }
      const record = state.scopes[scopeToken];
      if (!record) {
        responseScopes.push({ scope_token: requestedScopeToken, revision: 0, ledger: null });
        continue;
      }
      responseScopes.push({ scope_token: requestedScopeToken, revision: record.revision, ledger: record.ledger });
    }
    return {
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      revision: state.revision,
      committed: true,
      scopes: responseScopes,
    };
  }

  abortCommit(id) {
    if (typeof id === 'string') this.commits.delete(id);
    return { schema_version: CHAT_UNREAD_SCHEMA_VERSION, committed: false, aborted: true };
  }

  /** One entry point for the sync route: a plain exchange or a commit phase. */
  handleSync(body) {
    const logical = body?.logical_commit;
    if (logical === undefined || logical === null) return this.sync(body);
    if (typeof logical !== 'object' || Array.isArray(logical)) {
      fail('chat_unread_request_invalid', 'Unread commit request is invalid.');
    }
    const phase = logical.phase;
    if (phase === 'begin') return this.beginCommit();
    if (phase === 'stage') return this.stageCommit(logical.id, body);
    if (phase === 'publish') return this.publishCommit(logical.id);
    if (phase === 'abort') return this.abortCommit(logical.id);
    return fail('chat_unread_request_invalid', 'Unread commit phase is invalid.');
  }

  restorePendingCommit({ id, savedFiles }) {
    for (const [name, backup] of savedFiles) {
      const pathname = path.join(this.scopeDir, name);
      if (!backup) {
        fs.rmSync(pathname, { force: true });
        continue;
      }
      const previous = this.readScopeFile(backup);
      if (previous == null) throw new Error('Unread commit backup is missing.');
      if (this.readScopeFile(pathname) === previous) continue;
      const temporary = pathname + '.restore-' + id;
      try {
        this.writeScopeFile(temporary, previous);
        this.renameFile(temporary, pathname);
      } finally {
        discardFile(temporary);
      }
    }
    fs.unlinkSync(this.pendingCommitFile);
    for (const [name, backup] of savedFiles) {
      const pathname = path.join(this.scopeDir, name);
      discardFile(pathname + '.tmp-' + id);
      discardFile(pathname + '.restore-' + id);
      if (backup) discardFile(backup);
    }
  }

  /**
   * While the journal exists, readers see the saved records. Removing it is
   * the commit point. A failed rollback keeps the backups and the old view
   * available across restarts. The next write retries that rollback first.
   */
  commitScopeRecords(records) {
    const pending = readPendingCommit(this.pendingCommitFile);
    if (pending) {
      try { this.restorePendingCommit(pending); }
      catch { fail('chat_unread_store_unavailable', 'Workbench unread commit recovery must be retried.', 503); }
    }

    const id = randomUUID();
    const savedFiles = new Map();
    const staged = [];
    let journalWritten = false;
    try {
      for (const { pathname, payload } of records) {
        const temporary = pathname + '.tmp-' + id;
        staged.push({ pathname, temporary });
        this.writeScope(temporary, payload);
        const previous = this.readScopeFile(pathname);
        const backup = previous == null ? null : pathname + '.prev-' + id;
        savedFiles.set(path.basename(pathname), backup);
        if (backup) this.writeScopeFile(backup, previous);
      }

      atomicJsonWrite(this.pendingCommitFile, {
        id,
        files: Array.from(savedFiles, ([name, backup]) => ({ name, existed: Boolean(backup) })),
      });
      journalWritten = true;
      for (const item of staged) this.renameFile(item.temporary, item.pathname);
      fs.unlinkSync(this.pendingCommitFile);
      journalWritten = false;
    } catch (error) {
      if (journalWritten) {
        try { this.restorePendingCommit({ id, savedFiles }); }
        catch { /* The saved records remain readable until another write retries recovery. */ }
      }
      throw error;
    } finally {
      for (const { temporary } of staged) discardFile(temporary);
      if (!journalWritten) {
        for (const backup of savedFiles.values()) {
          if (backup) discardFile(backup);
        }
      }
    }
  }

  load() {
    if (this.state) return this.state;
    const scoped = hasScopeRecords(this.scopeDir);
    // A shard only supersedes the pre-scope record it was written for, so the
    // snapshot is still read while any scope in it has no shard at the same or
    // a later revision. Retiring it as soon as one shard appeared dropped every
    // scope that was never written again (see legacyScopesMigrated).
    const source = safeJson(this.filePath);
    const loadedAt = this.now();
    const normalized = normalizeState(source, loadedAt);
    if (!scoped && normalized.migrated) {
      if (source) archiveLegacyState(this.filePath);
      this.writeState(this.filePath, normalized.state);
    }
    const pending = readPendingCommit(this.pendingCommitFile);
    const { records: scopeRecords, corruptFiles } = loadScopeRecords(this.scopeDir, pending?.savedFiles);
    this.corruptScopeFiles = corruptFiles;
    let state = normalized.state;
    if (scopeRecords.length) state = { ...state, scopes: { ...state.scopes } };
    for (const { scopeToken, record } of scopeRecords) {
      const previous = state.scopes[scopeToken];
      if (!previous || record.revision >= previous.revision) state.scopes[scopeToken] = record;
      state.revision = Math.max(state.revision, record.revision);
    }
    if (Object.keys(state.scopes).length > MAX_CHAT_UNREAD_SCOPES) {
      fail('chat_unread_state_corrupt', 'Workbench unread state is corrupt.', 500);
    }
    if (!pending && corruptFiles.size === 0) {
      const shardScopes = Object.fromEntries(scopeRecords.map(({ scopeToken, record }) => [scopeToken, record]));
      if (scoped && source !== null && legacyScopesMigrated(normalized.state.scopes, shardScopes)) {
        retireLegacyState(this.filePath, normalized.state.scopes, shardScopes, loadedAt);
      }
      // A retired snapshot cannot supply records on the next restart.
      const hasSnapshot = fs.existsSync(this.filePath);
      if (hasSnapshot || scopeRecords.length > 0) {
        reapMigrationCopies(this.filePath, hasSnapshot ? state.scopes : shardScopes);
      }
    }
    this.state = state;
    if (!scoped && normalized.migrated) {
      try {
        this.onChange?.({
          revision: this.state.revision,
          changed_scope_count: normalized.changedScopeCount,
        });
      } catch { /* Invalidation is advisory; durable state already migrated. */ }
    }
    return this.state;
  }

  sync(request) {
    const scopes = normalizeRequest(request);
    const current = this.load();
    const corruptRequested = new Set();
    for (const item of scopes) {
      if (this.corruptScopeFiles?.has(scopeRecordName(item.scopeToken))) {
        corruptRequested.add(item.scopeToken);
      }
    }
    let state = current;
    const newScopes = scopes.filter((item) => (
      !corruptRequested.has(item.scopeToken) && item.ledger && !current.scopes[item.scopeToken]
    ));
    if (Object.keys(current.scopes).length + newScopes.length > MAX_CHAT_UNREAD_SCOPES) {
      fail('chat_unread_scope_limit', 'Workbench unread scope limit reached.', 409);
    }
    const changedScopes = [];
    for (const item of scopes) {
      if (corruptRequested.has(item.scopeToken)) continue;
      const previous = state.scopes[item.scopeToken];
      if (!item.ledger) continue;
      const merged = mergeUnreadLedgers(
        previous?.ledger || emptyUnreadLedger(),
        item.ledger,
      );
      if (previous && previous.ledger === merged) continue;
      if (!previous && Object.keys(state.scopes).length >= MAX_CHAT_UNREAD_SCOPES) {
        fail('chat_unread_scope_limit', 'Workbench unread scope limit reached.', 409);
      }
      if (state === current) state = { ...current, scopes: { ...current.scopes } };
      state.revision += 1;
      state.scopes[item.scopeToken] = { revision: state.revision, updated_at: this.now(), ledger: merged };
      changedScopes.push(item.scopeToken);
    }
    if (changedScopes.length) {
      try {
        this.commitScopeRecords(changedScopes.map((scopeToken) => ({
          pathname: path.join(this.scopeDir, scopeRecordName(scopeToken)),
          payload: {
            schema: SCOPE_RECORD_SCHEMA,
            scope: scopeToken,
            record: state.scopes[scopeToken],
          },
        })));
      } catch (error) {
        // Rebuild from the committed view on the next request.
        this.state = null;
        throw error;
      }
      this.state = state;
      try { this.onChange?.({ revision: state.revision, changed_scope_count: changedScopes.length }); }
      catch { /* Invalidation is advisory; durable state already committed. */ }
    }
    const responseScopes = [];
    for (const item of scopes) {
      if (corruptRequested.has(item.scopeToken)) {
        responseScopes.push({
          scope_token: item.requestedScopeToken,
          revision: 0,
          ledger: null,
          error_code: 'chat_unread_state_corrupt',
        });
        continue;
      }
      const record = state.scopes[item.scopeToken];
      if (!record) {
        if (item.knownRevision !== 0) {
          responseScopes.push({
            scope_token: item.requestedScopeToken,
            revision: 0,
            ledger: null,
          });
        }
        continue;
      }
      if (item.ledger || item.knownRevision !== record.revision) {
        responseScopes.push({
          scope_token: item.requestedScopeToken,
          revision: record.revision,
          ledger: record.ledger,
        });
      }
    }
    return {
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      revision: state.revision,
      committed: true,
      scopes: responseScopes,
    };
  }
}

function telemetryEventName(value) {
  const name = String(value || '').slice(0, 120);
  return /^[a-z][a-z0-9_.-]{0,119}$/i.test(name) ? name : null;
}

const TELEMETRY_DIAGNOSTIC_FIELDS = new Set([
  'poller', 'poller_id', 'hidden', 'page_hidden', 'frozen', 'in_flight', 'resumed',
  'immediate', 'receive_in_background', 'scheduled_delay_ms', 'duration_ms', 'reason',
  'trigger', 'distance_from_latest', 'scroll_height', 'client_height', 'scroll_top',
  'user_scrolling', 'composer_protected', 'reading_window_frozen', 'reconnected',
  'ready_state', 'failure_count', 'events_hub_open', 'hashi_sse_connected',
  'sse_connected', 'hidden_duration_ms', 'cancelled_requests', 'refetch', 'final_state',
  'event_type', 'agent_id', 'connection_id', 'status', 'path', 'priority',
  'visibility_state', 'online', 'persisted', 'silent_ms', 'hidden_ms', 'keepalive_ok',
  'heartbeat_count', 'delivered_count', 'reason_code',
  // Input-latency segmentation and long-task attribution. Only identifiers and
  // timings: the front end never sends text, drafts or clipboard content here.
  'input_type', 'value_length', 'test_id', 'composing', 'probe_phase',
  'queue_wait_ms', 'handling_ms', 'presentation_wait_ms', 'total_ms', 'frame_wait_ms',
  'keydown_to_input_ms', 'timing_source', 'presentation_source', 'unknown_segment_count',
  'detail_suppressed_count', 'dropped_measurement_count', 'recent_event_names',
  'attribution_status', 'attribution_count', 'attribution_names',
  'blocking_duration_ms', 'pre_render_ms', 'render_delay_ms', 'style_layout_paint_ms',
  'render_phase_status', 'unknown_render_phase_count',
  'script_count', 'script_sources', 'script_functions', 'script_invoker_types',
  'forced_style_layout_ms',
]);

function telemetryDiagnosticValue(value) {
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return value.slice(0, 160);
  if (Array.isArray(value)) return value.slice(0, 8).map((item) => String(item).slice(0, 80));
  return undefined;
}

function telemetryDetails(logger, body) {
  const diagnostics = {};
  for (const key of TELEMETRY_DIAGNOSTIC_FIELDS) {
    const value = telemetryDiagnosticValue(body[key]);
    if (value !== undefined) diagnostics[key] = value;
  }
  return {
    page: String(body.page || '').slice(0, 200),
    tag: String(body.tag || '').slice(0, 40),
    element_id: String(body.element_id || '').slice(0, 120),
    class_name: String(body.class_name || '').slice(0, 240),
    accessible_label: String(body.accessible_label || body.label || '').slice(0, 500),
    cf_ray: cloudflareRayId(body.cf_ray),
    response_content_type: responseMediaType(body.response_content_type),
    ...diagnostics,
    ...(logger.diagnosticMetadata?.(body) || {}),
  };
}

export function createChatUnreadRouter({ store, debugLog = null } = {}) {
  if (!store || typeof store.sync !== 'function') throw new TypeError('createChatUnreadRouter requires a ChatUnreadStore');
  const router = express.Router();
  const telemetryLog = debugLog || debugLogging.createWorkbenchDebugLogger('workbench-ui-telemetry');
  const applySync = typeof store.handleSync === 'function'
    ? (body) => store.handleSync(body)
    : (body) => store.sync(body);

  router.post('/sync', (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      return res.json(applySync(req.body));
    } catch (error) {
      const known = error instanceof ChatUnreadStoreError;
      const status = known ? error.status : 500;
      // Preserve compatibility with stores that report partial outcomes.
      const durable = Array.isArray(error?.durableScopes) ? error.durableScopes : null;
      const unverified = Array.isArray(error?.unverifiedScopes) && error.unverifiedScopes.length
        ? error.unverifiedScopes : null;
      return res.status(status).json({
        ok: false,
        error_code: known ? error.code : 'chat_unread_sync_failed',
        error: known ? error.message : 'Workbench unread sync failed.',
        ...(durable ? { durable_scopes: durable } : {}),
        // Records whose fate the service could not establish. The page must not
        // present these as unchanged, so they travel instead of being guessed.
        ...(unverified ? { unverified_scopes: unverified } : {}),
      });
    }
  });

  router.post('/telemetry', async (req, res) => {
    const envelope = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const events = Array.isArray(envelope.events) ? envelope.events : [];
    if (!events.length || events.length > 100) {
      return res.status(400).json({ ok: false, persisted: false, error_code: 'ui_telemetry_batch_invalid' });
    }
    const normalized = [];
    for (const body of events) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ ok: false, persisted: false, error_code: 'ui_telemetry_event_invalid' });
      }
      const name = telemetryEventName(body.event);
      if (!name) return res.status(400).json({ ok: false, persisted: false, error_code: 'ui_telemetry_event_name_invalid' });
      normalized.push({ body, name });
    }
    // Log diet: routine info events (scroll, poll summaries, draft sync) stay out
    // of workbench-ui-telemetry.jsonl unless verbose logging is on. They are
    // still accepted, so the renderer's batch is acknowledged rather than retried.
    // The event body travels with the decision: an `info` row that carries an
    // HTTP failure (status 503 / ok:false) or a slow duration is fault
    // evidence and must reach the journal.
    const persisted = normalized.filter(({ body, name }) => shouldPersistUiTelemetryEvent(name, body.severity, { body }));
    const filteredCount = normalized.length - persisted.length;
    try {
      // Settle every event on its own: the writer resolves a record only once its
      // bytes are confirmed, so the count reported back is the count on disk and a
      // partly written batch cannot be answered with a plain 200.
      const settled = await Promise.allSettled(persisted.map(({ body, name }) => telemetryLog.recordAsync(`ui.${name}`, telemetryDetails(telemetryLog, body), {
        eventId: body.event_id,
        severity: ['info', 'warning', 'error', 'critical'].includes(body.severity) ? body.severity : undefined,
        correlationId: String(body.correlation_id || body.trace_id || req.hashiCorrelationId || '').slice(0, 160),
        traceId: String(body.trace_id || '').slice(0, 160),
        spanId: String(body.span_id || '').slice(0, 160),
        interactionId: String(body.interaction_id || '').slice(0, 160),
        content: body,
      })));
      const persistedCount = settled.filter((result) => result.status === 'fulfilled').length;
      if (persistedCount === settled.length) {
        res.set('Cache-Control', 'no-store');
        return res.json({
          ok: true,
          persisted: true,
          accepted_count: normalized.length,
          persisted_count: persistedCount,
          filtered_count: filteredCount,
          renderer_session_id: String(envelope.renderer_session_id || '').slice(0, 160) || null,
          writer: telemetryLog.health?.() || null,
        });
      }
      const error = settled.find((result) => result.status === 'rejected')?.reason;
      // The summary goes to an outlet that cannot be blocked by the same lock:
      // a durable record in the failing file used to fail too and hide the cause.
      const writer = typeof telemetryLog.reportWriteFailure === 'function'
        ? telemetryLog.reportWriteFailure({
          accepted_count: normalized.length,
          persisted_count: persistedCount,
          exception_type: error?.constructor?.name || 'Error',
        })
        : (telemetryLog.health?.() || null);
      return res.status(503).json({
        ok: false,
        persisted: false,
        error_code: 'ui_telemetry_persist_failed',
        accepted_count: normalized.length,
        persisted_count: persistedCount,
        filtered_count: filteredCount,
        writer,
      });
    } catch (error) {
      const writer = typeof telemetryLog.reportWriteFailure === 'function'
        ? telemetryLog.reportWriteFailure({
          accepted_count: normalized.length,
          persisted_count: 0,
          exception_type: error?.constructor?.name || 'Error',
        })
        : (telemetryLog.health?.() || null);
      return res.status(503).json({
        ok: false,
        persisted: false,
        error_code: 'ui_telemetry_persist_failed',
        accepted_count: normalized.length,
        persisted_count: 0,
        filtered_count: filteredCount,
        writer,
      });
    }
  });

  return router;
}
