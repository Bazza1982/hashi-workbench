import { OFFLINE_READ_DB, OFFLINE_READ_META_STORE, OFFLINE_READ_STORE, OFFLINE_READ_MAX_AGE_MS, OFFLINE_READ_MAX_BYTES } from './offlineReadPolicy.js';
import { openSharedIdbDatabase } from '../workbench-runtime/idbConnectionManager.js';

function openDb(environment = globalThis) {
  return openSharedIdbDatabase(environment, OFFLINE_READ_DB, 1, (db) => {
    if (!db.objectStoreNames.contains(OFFLINE_READ_STORE)) db.createObjectStore(OFFLINE_READ_STORE, { keyPath: 'scope' });
    if (!db.objectStoreNames.contains(OFFLINE_READ_META_STORE)) db.createObjectStore(OFFLINE_READ_META_STORE);
  });
}

function requestResult(req, fallback) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result ?? fallback);
    req.onerror = () => reject(req.error || new Error('offline_read_request_failed'));
  });
}

// Keep expiry decisions and deletion in one transaction: a second tab cannot
// refresh a snapshot between them. Retain only metadata while scanning, not
// another cache-sized array of message bodies.
function pruneStore(store, now) {
  return new Promise((resolve, reject) => {
    const survivors = [];
    const removedScopes = new Set();
    let bytes = 0;
    const req = store.openCursor();
    req.onerror = () => reject(req.error || new Error('offline_read_prune_failed'));
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const row = cursor.value;
        if (now - Number(row.refreshedAt || 0) > OFFLINE_READ_MAX_AGE_MS) {
          removedScopes.add(cursor.primaryKey);
          cursor.delete();
        }
        else {
          const size = Math.max(0, Number(row.byteEstimate) || 0);
          bytes += size;
          survivors.push({ key: cursor.primaryKey, size, accessed: Number(row.lastAccessedAt || row.refreshedAt || 0) });
        }
        cursor.continue();
        return;
      }
      survivors.sort((a, b) => a.accessed - b.accessed);
      for (const row of survivors) {
        if (bytes <= OFFLINE_READ_MAX_BYTES) break;
        store.delete(row.key);
        removedScopes.add(row.key);
        bytes -= row.size;
      }
      resolve([...removedScopes]);
    };
  });
}

export function createOfflineReadStorage(environment = globalThis) {
  async function transaction(stores, mode, action) {
    const db = await openDb(environment);
    const tx = db.transaction(stores, mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('offline_read_tx_aborted'));
      tx.onerror = () => reject(tx.error || new Error('offline_read_tx_failed'));
    });
    try {
      const [value] = await Promise.all([action(tx), done]);
      return value;
    } catch (error) {
      try { tx.abort(); } catch {}
      await done.catch(() => {});
      throw error;
    }
  }

  async function putMany(snapshots, { returnChanges = false } = {}) {
    if (!snapshots.length) return returnChanges ? { committed: [], removedScopes: [] } : snapshots;
    const removedScopes = await transaction([OFFLINE_READ_STORE], 'readwrite', (tx) => {
      const store = tx.objectStore(OFFLINE_READ_STORE);
      for (const snapshot of snapshots) store.put(snapshot);
      return pruneStore(store, Date.now());
    });
    if (!returnChanges) return snapshots;
    const removed = new Set(removedScopes);
    const committedByScope = new Map(snapshots.map((snapshot) => [snapshot.scope, snapshot]));
    return {
      committed: [...committedByScope.values()].filter((snapshot) => !removed.has(snapshot.scope)),
      removedScopes,
    };
  }

  async function put(snapshot) {
    await putMany([snapshot]);
    return snapshot;
  }

  function load(scope) {
    return transaction([OFFLINE_READ_STORE], 'readwrite', (tx) => {
      const store = tx.objectStore(OFFLINE_READ_STORE);
      const req = store.get(scope);
      return new Promise((resolve, reject) => {
        req.onerror = () => reject(req.error || new Error('offline_read_load_failed'));
        req.onsuccess = () => {
          const value = req.result || null;
          if (value) { value.lastAccessedAt = Date.now(); store.put(value); }
          resolve(value);
        };
      });
    });
  }

  function list() {
    return transaction([OFFLINE_READ_STORE], 'readonly', (tx) =>
      requestResult(tx.objectStore(OFFLINE_READ_STORE).getAll(), []));
  }

  function clear() {
    return transaction([OFFLINE_READ_STORE, OFFLINE_READ_META_STORE], 'readwrite', (tx) => {
      tx.objectStore(OFFLINE_READ_STORE).clear();
      tx.objectStore(OFFLINE_READ_META_STORE).clear();
    });
  }

  function prune(now = Date.now()) {
    return transaction([OFFLINE_READ_STORE], 'readwrite', (tx) => pruneStore(tx.objectStore(OFFLINE_READ_STORE), now));
  }

  // Rewrite stored rows inside the same readwrite transaction that reads
  // them, so a concurrent snapshot commit is ordered either before or after
  // this repair and never replaced by a copy this scan read earlier.
  function patchRows(update) {
    return transaction([OFFLINE_READ_STORE], 'readwrite', (tx) => {
      const store = tx.objectStore(OFFLINE_READ_STORE);
      return new Promise((resolve, reject) => {
        const patched = [];
        const req = store.openCursor();
        req.onerror = () => reject(req.error || new Error('offline_read_patch_failed'));
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) { resolve(patched); return; }
          const next = update(cursor.value);
          if (next) { cursor.update(next); patched.push(next); }
          cursor.continue();
        };
      });
    });
  }

  return { put, putMany, load, list, clear, prune, patchRows };
}
