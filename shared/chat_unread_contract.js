/**
 * Workbench unread metadata contract shared by the renderer and the
 * Workbench service. It contains conversation identities and version watermarks only;
 * transcript bodies, credentials, and external-channel receipts are forbidden.
 */
export const CHAT_UNREAD_SCHEMA_VERSION = 1;
export const CHAT_UNREAD_SCOPE_SCHEMA = 'workbench-chat-unread-scope/v3';
const LEGACY_CHAT_UNREAD_SCOPE_SCHEMA = 'workbench-chat-unread-scope/v2';
export const CHAT_UNREAD_CHANNELS = Object.freeze([
  'thinking', 'reasoning', 'commentary', 'answer', 'final', 'verbose', 'control', 'command',
]);
export const MAX_CHAT_UNREAD_ITEMS = 20_000;
export const MAX_CHAT_UNREAD_COMPATIBILITY_VERSIONS = 64;

const CHANNELS = new Set(CHAT_UNREAD_CHANNELS);
const FINGERPRINT = /^[a-f0-9]{16}$/u;

export function validChatUnreadId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 2048;
}

export function chatUnreadRevision(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function emptyUnreadLedger() {
  return { version: CHAT_UNREAD_SCHEMA_VERSION, initialized: false, baselineId: null, entries: {}, gaps: {} };
}

function cloneLedger(ledger) {
  return { ...ledger, entries: { ...ledger.entries }, gaps: { ...ledger.gaps } };
}

/** Capture every unread version received by this conversation at one instant. */
export function captureUnreadSnapshot(ledger, scopeToken) {
  const items = [];
  if (scopeToken) for (const [id, entry] of Object.entries(ledger.entries)) {
    const fingerprints = Object.entries(entry.fingerprints)
      .filter(([, marker]) => !marker.read && !marker.baseline)
      .map(([fingerprint]) => fingerprint);
    if (entry.receivedRevision <= Math.max(entry.readRevision, entry.baselineRevision)
      && fingerprints.length === 0) continue;
    items.push({ id, revision: entry.receivedRevision, fingerprints });
  }
  return { scopeToken, items };
}

/** Apply only the captured high-water. Later versions remain unread. */
export function acknowledgeUnreadSnapshot(previous, snapshot, scopeToken) {
  if (!scopeToken || snapshot?.scopeToken !== scopeToken) return previous;
  const next = cloneLedger(previous);
  for (const item of snapshot.items || []) {
    const old = Object.hasOwn(next.entries, item.id) ? next.entries[item.id] : null;
    if (!old) continue;
    const entry = {
      ...old,
      fingerprints: { ...old.fingerprints },
      readRevision: Math.max(
        old.readRevision,
        Math.min(chatUnreadRevision(item.revision), old.receivedRevision),
      ),
    };
    const fingerprints = Array.isArray(item.fingerprints)
      ? item.fingerprints : item.fingerprint ? [item.fingerprint] : [];
    for (const fingerprint of fingerprints) {
      if (!Object.hasOwn(entry.fingerprints, fingerprint)) continue;
      entry.fingerprints[fingerprint] = { ...entry.fingerprints[fingerprint], read: true };
    }
    Object.defineProperty(next.entries, item.id, {
      value: entry, enumerable: true, configurable: true, writable: true,
    });
  }
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

/**
 * Merge is monotonic for received and read versions. The first argument owns
 * the accepted baseline, so the Workbench service always passes persisted
 * state first and clients always pass the service response first.
 */
export function mergeUnreadLedgers(persisted = emptyUnreadLedger(), incoming = emptyUnreadLedger()) {
  const baselineId = persisted.baselineId || incoming.baselineId;
  const next = {
    version: CHAT_UNREAD_SCHEMA_VERSION,
    initialized: Boolean(baselineId),
    baselineId,
    entries: {},
    gaps: { ...persisted.gaps, ...incoming.gaps },
  };
  const history = persisted.baselineId === baselineId && persisted.baselineHistory
    || incoming.baselineId === baselineId && incoming.baselineHistory;
  if (history?.length) next.baselineHistory = history;
  let entryCount = 0;
  for (const id of new Set([...Object.keys(persisted.entries), ...Object.keys(incoming.entries)])) {
    if (entryCount >= MAX_CHAT_UNREAD_ITEMS) { next.gaps.marker_capacity = true; continue; }
    entryCount += 1;
    const a = Object.hasOwn(persisted.entries, id) ? persisted.entries[id] : null;
    const b = Object.hasOwn(incoming.entries, id) ? incoming.entries[id] : null;
    const chosen = !a ? b : !b ? a : b.receivedRevision > a.receivedRevision ? b : a;
    const entry = {
      ...chosen,
      fingerprints: {},
      receivedRevision: Math.max(a?.receivedRevision || 0, b?.receivedRevision || 0),
      readRevision: Math.max(a?.readRevision || 0, b?.readRevision || 0),
      baselineRevision: Math.max(
        persisted.baselineId === baselineId ? a?.baselineRevision || 0 : 0,
        incoming.baselineId === baselineId ? b?.baselineRevision || 0 : 0,
      ),
    };
    for (const hash of new Set([
      ...Object.keys(a?.fingerprints || {}), ...Object.keys(b?.fingerprints || {}),
    ])) {
      if (Object.keys(entry.fingerprints).length >= MAX_CHAT_UNREAD_COMPATIBILITY_VERSIONS) {
        next.gaps.compatibility_capacity = true;
        continue;
      }
      entry.fingerprints[hash] = {
        read: Boolean(a?.fingerprints[hash]?.read || b?.fingerprints[hash]?.read),
        baseline: Boolean(
          (persisted.baselineId === baselineId && a?.fingerprints[hash]?.baseline)
          || (incoming.baselineId === baselineId && b?.fingerprints[hash]?.baseline)
        ),
      };
    }
    Object.defineProperty(next.entries, id, {
      value: entry, enumerable: true, configurable: true, writable: true,
    });
  }
  return JSON.stringify(persisted) === JSON.stringify(next) ? persisted : next;
}

export function unreadSummary(ledger = emptyUnreadLedger(), { incomplete: unavailable = false } = {}) {
  const count = Object.values(ledger.entries).filter((entry) => (
    entry.receivedRevision > Math.max(entry.readRevision, entry.baselineRevision)
    || Object.values(entry.fingerprints).some((version) => !version.read && !version.baseline)
  )).length;
  const incomplete = unavailable || Object.values(ledger.gaps).some(Boolean);
  return { count, incomplete, badge: count > 99 ? '99+' : count ? String(count) : '' };
}

/** Strict metadata boundary. Corruption is an error, never an empty baseline. */
export function validateUnreadLedger(value) {
  const invalid = () => { throw new Error('unread_storage_corrupt'); };
  if (!value || value.version !== CHAT_UNREAD_SCHEMA_VERSION || typeof value.initialized !== 'boolean'
    || !(value.baselineId === null || validChatUnreadId(value.baselineId))
    || value.initialized !== Boolean(value.baselineId) || !value.entries || !value.gaps
    || typeof value.entries !== 'object' || Array.isArray(value.entries)
    || Object.keys(value.entries).length > MAX_CHAT_UNREAD_ITEMS) return invalid();
  const next = emptyUnreadLedger();
  next.initialized = value.initialized;
  next.baselineId = value.baselineId;
  if (value.baselineHistory !== undefined) {
    if (!value.initialized || !Array.isArray(value.baselineHistory) || value.baselineHistory.length > 8) return invalid();
    const seen = new Set();
    for (const boundary of value.baselineHistory) {
      if (!boundary || !validChatUnreadId(boundary.lane)
        || !(boundary.lane === 'canonical' || boundary.lane.startsWith('transcript:'))
        || seen.has(boundary.lane) || !Number.isSafeInteger(boundary.beforeSequence)
        || boundary.beforeSequence < 0) return invalid();
      seen.add(boundary.lane);
    }
    if (value.baselineHistory.length) next.baselineHistory = value.baselineHistory.map(({ lane, beforeSequence }) => ({ lane, beforeSequence }));
  }
  for (const [key, flag] of Object.entries(value.gaps)) {
    if (!/^[a-z_]{1,64}$/u.test(key) || typeof flag !== 'boolean') return invalid();
    if (flag) next.gaps[key] = true;
  }
  for (const [id, entry] of Object.entries(value.entries)) {
    if (!validChatUnreadId(id) || !entry || !CHANNELS.has(entry.channel)
      || !FINGERPRINT.test(entry.fingerprint) || !entry.fingerprints
      || Array.isArray(entry.fingerprints)
      || Object.keys(entry.fingerprints).length > MAX_CHAT_UNREAD_COMPATIBILITY_VERSIONS
      || !['receivedRevision', 'readRevision', 'baselineRevision']
        .every((key) => Number.isSafeInteger(entry[key]) && entry[key] >= 0)
      || entry.readRevision > entry.receivedRevision
      || entry.baselineRevision > entry.receivedRevision) return invalid();
    const clean = {
      channel: entry.channel,
      receivedRevision: entry.receivedRevision,
      readRevision: entry.readRevision,
      baselineRevision: entry.baselineRevision,
      fingerprint: entry.fingerprint,
      fingerprints: {},
    };
    for (const [hash, marker] of Object.entries(entry.fingerprints)) {
      if (!FINGERPRINT.test(hash) || typeof marker?.read !== 'boolean'
        || typeof marker?.baseline !== 'boolean') return invalid();
      clean.fingerprints[hash] = { read: marker.read, baseline: marker.baseline };
    }
    Object.defineProperty(next.entries, id, {
      value: clean, enumerable: true, configurable: true, writable: true,
    });
  }
  return next;
}

function scopeError() {
  const error = new Error('unread_scope_invalid');
  error.code = 'unread_scope_invalid';
  return error;
}

/** Create a scope owned only by the durable HASHI conversation identity. */
export function createUnreadScopeToken({
  sessionId,
  contextGeneration = null,
} = {}) {
  if (!validChatUnreadId(sessionId)
    || !(contextGeneration === null
      || (Number.isSafeInteger(contextGeneration) && contextGeneration >= 0))) throw scopeError();
  return JSON.stringify([
    CHAT_UNREAD_SCOPE_SCHEMA,
    sessionId,
    contextGeneration,
  ]);
}

export function validateUnreadScopeToken(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 8192) throw scopeError();
  let parts;
  try { parts = JSON.parse(value); } catch { throw scopeError(); }
  if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== CHAT_UNREAD_SCOPE_SCHEMA) {
    throw scopeError();
  }
  const canonical = createUnreadScopeToken({
    sessionId: parts[1],
    contextGeneration: parts[2],
  });
  if (canonical !== value) throw scopeError();
  return canonical;
}

/** Collapse a persisted route/account/Agent-bound scope onto its conversation. */
export function canonicalUnreadScopeToken(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 8192) throw scopeError();
  let parts;
  try { parts = JSON.parse(value); } catch { throw scopeError(); }
  if (!Array.isArray(parts)) throw scopeError();
  if (parts.length === 3 && parts[0] === CHAT_UNREAD_SCOPE_SCHEMA) {
    return validateUnreadScopeToken(value);
  }
  if (parts.length === 7 && parts[0] === LEGACY_CHAT_UNREAD_SCOPE_SCHEMA) {
    return createUnreadScopeToken({
      sessionId: parts[5],
      contextGeneration: parts[6],
    });
  }
  throw scopeError();
}
