import { openSharedIdbDatabase } from './idbConnectionManager.js';

export const CONVERSATION_WARM_DB = 'workbench-conversation-warm-v1';
export const CONVERSATION_WARM_STORE = 'views';
export const CONVERSATION_WARM_MAX_MESSAGES = 60;
export const CONVERSATION_WARM_MAX_ROWS = 256;
export const CONVERSATION_WARM_MAX_BYTES = 40 * 1024 * 1024;
export const CONVERSATION_WARM_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function openDb(environment = globalThis) {
  return openSharedIdbDatabase(environment, CONVERSATION_WARM_DB, 1, (database) => {
    if (!database.objectStoreNames.contains(CONVERSATION_WARM_STORE)) {
      const store = database.createObjectStore(CONVERSATION_WARM_STORE, { keyPath: 'key' });
      store.createIndex('namespace', 'namespace', { unique: false });
    }
  });
}

const STRIP_KEYS = new Set(['commandUI', 'audioBlob', 'blob', 'file', 'objectUrl']);

function stripWarmValue(value) {
  const root = Array.isArray(value) ? [] : {};
  const active = new WeakSet([value]);
  const frameFor = (source, target) => ({
    source, target, index: 0, keys: Array.isArray(source) ? null : Object.keys(source),
  });
  const frames = [frameFor(value, root)];
  while (frames.length) {
    const frame = frames[frames.length - 1];
    const isArray = frame.keys === null;
    if (frame.index >= (isArray ? frame.source.length : frame.keys.length)) {
      active.delete(frame.source);
      frames.pop();
      continue;
    }
    const key = isArray ? frame.index : frame.keys[frame.index];
    frame.index += 1;
    if (!isArray && STRIP_KEYS.has(key)) continue;
    let child = frame.source[key];
    if (child && typeof child === 'object' && typeof child.toJSON === 'function') {
      child = child.toJSON(String(key));
    }
    const kind = typeof child;
    if (kind === 'bigint') throw new TypeError('warm_cache_non_json_value');
    if (child === undefined || kind === 'function' || kind === 'symbol') {
      if (isArray) frame.target[key] = null;
      continue;
    }
    let cleaned = child;
    if (kind === 'number' && !Number.isFinite(child)) cleaned = null;
    if (child !== null && kind === 'object') {
      if (active.has(child)) throw new TypeError('warm_cache_circular_value');
      cleaned = Array.isArray(child) ? [] : {};
    }
    if (!isArray && key === '__proto__') {
      Object.defineProperty(frame.target, key, { value: cleaned, enumerable: true, configurable: true, writable: true });
    } else {
      frame.target[key] = cleaned;
    }
    if (child !== null && kind === 'object') {
      active.add(child);
      frames.push(frameFor(child, cleaned));
    }
  }
  return root;
}

function estimateWarmBytes(value) {
  let bytes = 256;
  const pending = [value];
  const seen = new WeakSet();
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string') {
      bytes += item.length * 2;
    } else if (item && typeof item === 'object') {
      if (seen.has(item)) continue;
      seen.add(item);
      bytes += 64;
      for (const key of Object.keys(item)) {
        bytes += key.length * 2 + 16;
        pending.push(item[key]);
      }
    } else {
      bytes += 8;
    }
  }
  return bytes;
}

export function conversationWarmRecord(namespace, agentId, state, updatedAt = Date.now()) {
  const scope = String(namespace || '');
  const id = String(agentId || '');
  const sessionId = String(state?.sessionId || '');
  if (!scope || !id || !sessionId || state?.hasTranscriptSnapshot !== true) return null;
  let messages;
  try {
    messages = stripWarmValue((state.messages || [])
      .filter((message) => message && !message.optimistic && !message.activityTransient)
      .slice(-CONVERSATION_WARM_MAX_MESSAGES));
  } catch {
    return null;
  }
  const snapshot = {
    messages,
    historyStatus: 'ready',
    hasTranscriptSnapshot: true,
    unreadBaselineMessages: messages,
    unreadReplayComplete: state.unreadReplayComplete === true,
    historyOffset: Number.isSafeInteger(state.historyOffset) ? state.historyOffset : null,
    transcriptGeneration: state.transcriptGeneration || null,
    transcriptSnapshotFingerprint: state.transcriptSnapshotFingerprint || null,
    sessionId,
    contextGeneration: state.contextGeneration ?? null,
    olderHistoryCursor: null,
    olderHistoryComplete: false,
    olderHistoryStatus: 'idle',
    historyBootstrapPending: false,
    isTyping: false,
  };
  return {
    schemaVersion: 1,
    key: JSON.stringify([scope, id]),
    namespace: scope,
    agentId: id,
    sessionId,
    contextGeneration: snapshot.contextGeneration,
    state: snapshot,
    updatedAt: Number(updatedAt) || Date.now(),
    lastAccessedAt: Date.now(),
    byteEstimate: estimateWarmBytes(snapshot)
      + (scope.length + id.length + sessionId.length) * 2,
  };
}

export function compatibleWarmStates(rows = [], agents = []) {
  const expected = new Map((agents || []).map((agent) => [
    String(agent?.id || ''),
    String(agent?.frontend_session_id || agent?.conversation_session_id || ''),
  ]));
  const result = {};
  for (const row of rows || []) {
    if (row?.schemaVersion !== 1 || !row.agentId || !row.state?.hasTranscriptSnapshot) continue;
    if (!expected.has(String(row.agentId))) continue;
    const expectedSession = expected.get(String(row.agentId));
    if (expectedSession && String(row.sessionId || '') !== expectedSession) continue;
    result[row.agentId] = {
      ...row.state,
      messages: Array.isArray(row.state.messages) ? row.state.messages : [],
      unreadBaselineMessages: Array.isArray(row.state.messages) ? row.state.messages : [],
      historyStatus: 'ready',
      hasTranscriptSnapshot: true,
      warmReconciliationPending: true,
      warmBaselineMessages: row.state.messages,
      isTyping: false,
    };
  }
  return result;
}

function validWarmRow(row, scope = row?.namespace) {
  return row?.schemaVersion === 1 && typeof row.namespace === 'string' && row.namespace === scope
    && typeof row.agentId === 'string' && !!row.agentId && typeof row.sessionId === 'string' && !!row.sessionId
    && row.key === JSON.stringify([row.namespace, row.agentId])
    && row.state?.hasTranscriptSnapshot === true && row.state.sessionId === row.sessionId
    && Array.isArray(row.state.messages) && Number.isFinite(row.updatedAt);
}

function putRow(store, row) {
  // Earlier caches may use out-of-line keys. Keep valid rows readable there too.
  return store.keyPath === null ? store.put(row, row.key) : store.put(row);
}

function pruneStore(store, now = Date.now()) {
  return new Promise((resolve, reject) => {
    const survivors = [];
    let bytes = 0;
    const request = store.openCursor();
    request.onerror = () => reject(request.error || new Error('conversation_warm_prune_failed'));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        const row = cursor.value;
        if (!validWarmRow(row) || now - row.updatedAt > CONVERSATION_WARM_MAX_AGE_MS) cursor.delete();
        else {
          const size = Math.max(0, Number(row.byteEstimate) || 0);
          bytes += size;
          survivors.push({
            key: cursor.primaryKey,
            size,
            accessed: Number(row.lastAccessedAt || row.updatedAt || 0),
          });
        }
        cursor.continue();
        return;
      }
      survivors.sort((left, right) => left.accessed - right.accessed);
      while (survivors.length > CONVERSATION_WARM_MAX_ROWS || bytes > CONVERSATION_WARM_MAX_BYTES) {
        const oldest = survivors.shift();
        if (!oldest) break;
        store.delete(oldest.key);
        bytes -= oldest.size;
      }
      resolve(new Set(survivors.map(item => item.key)));
    };
  });
}

export function createConversationWarmStorage(environment = globalThis) {
  async function transaction(mode, action) {
    const database = await openDb(environment);
    const tx = database.transaction([CONVERSATION_WARM_STORE], mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('conversation_warm_tx_aborted'));
      tx.onerror = () => reject(tx.error || new Error('conversation_warm_tx_failed'));
    });
    // Observe abort immediately, even if an IDB callback never resolves action.
    try {
      const [value] = await Promise.all([
        Promise.resolve().then(() => action(tx.objectStore(CONVERSATION_WARM_STORE))), done,
      ]);
      return value;
    } catch (error) {
      try { tx.abort(); } catch { /* already completed/aborted */ }
      throw error;
    }
  }

  async function putMany(rows = []) {
    const valid = rows.filter(row => validWarmRow(row));
    if (!valid.length) return [];
    const fits = row => Number.isFinite(row.byteEstimate)
      && row.byteEstimate >= 0 && row.byteEstimate <= CONVERSATION_WARM_MAX_BYTES;
    // The last snapshot for a key is authoritative within a batch. Only
    // report rows that survived the size/age eviction after the transaction.
    const latest = [...new Map(valid.map(row => [row.key, row])).values()];
    const retained = await transaction('readwrite', async (store) => {
      for (const row of latest) {
        if (!fits(row)) store.delete(row.key);
        else putRow(store, row);
      }
      return pruneStore(store);
    });
    return latest.filter(row => fits(row) && retained.has(row.key));
  }

  async function loadNamespace(namespace) {
    const scope = String(namespace || '');
    if (!scope) return [];
    return transaction('readwrite', (store) => new Promise((resolve, reject) => {
      const request = store.index('namespace').getAll(scope);
      request.onerror = () => reject(request.error || new Error('conversation_warm_load_failed'));
      request.onsuccess = () => {
        try {
          const rows = (request.result || []).filter(row => validWarmRow(row, scope));
          const now = Date.now();
          for (const row of rows) {
            row.lastAccessedAt = now;
            putRow(store, row);
          }
          resolve(rows);
        } catch (error) { reject(error); }
      };
    }));
  }

  function clear() {
    return transaction('readwrite', (store) => {
      store.clear();
    });
  }

  return { putMany, loadNamespace, clear };
}
