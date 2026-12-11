import { openSharedIdbDatabase } from '../workbench-runtime/idbConnectionManager.js';

export const MEDIA_CACHE_DB = 'workbench-conversation-media-v1';
export const MEDIA_CACHE_MAX_BYTES = 128 * 1024 * 1024;
export const MEDIA_CACHE_MAX_ENTRIES = 512;
export const MEDIA_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
let persistenceEpoch = 0;
export const mediaPersistenceEpoch = () => persistenceEpoch;

export function createConversationMediaStorage(environment = globalThis, {
  maxBytes = MEDIA_CACHE_MAX_BYTES, maxEntries = MEDIA_CACHE_MAX_ENTRIES,
  maxAge = MEDIA_CACHE_MAX_AGE_MS, now = Date.now,
} = {}) {
  async function transaction(action) {
    if (!environment.indexedDB) throw new Error('media_cache_unavailable');
    const db = await openSharedIdbDatabase(environment, MEDIA_CACHE_DB, 2, (database, request) => {
      if (!database.objectStoreNames.contains('media')) database.createObjectStore('media', { keyPath: 'key' });
      const index = database.createObjectStore('entries', { keyPath: 'key' });
      // Upgrade earlier Blob rows without decoding/copying their payloads.
      const cursor = request.transaction.objectStore('media').openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row) return;
        index.put({ key: row.primaryKey, bytes: row.value.blob?.size || 0,
          createdAt: row.value.createdAt, accessedAt: row.value.accessedAt });
        row.continue();
      };
    });
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['media', 'entries'], 'readwrite');
      let value = null;
      tx.oncomplete = () => resolve(value);
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('media_cache_transaction_failed'));
      try {
        action(tx.objectStore('media'), tx.objectStore('entries'), result => { value = result; });
      } catch (error) {
        try { tx.abort(); } catch { /* The transaction is already closed. */ }
        reject(error);
      }
    });
  }
  return {
    get(key) {
      return transaction((store, index, result) => {
        const request = store.get(key);
        request.onsuccess = () => {
          const row = request.result;
          if (!row) return;
          const BlobType = environment.Blob || globalThis.Blob;
          const blob = row.blob || (row.data?.byteLength
            ? new BlobType([row.data], { type: row.mediaType || '' }) : null);
          if (!Number.isFinite(row.createdAt) || now() - row.createdAt > maxAge || !blob?.size
              || blob.size > maxBytes || !String(blob.type).startsWith('image/')) {
            store.delete(key); index.delete(key);
            return;
          }
          index.put({ key, bytes: blob.size, createdAt: row.createdAt, accessedAt: now() });
          result(blob);
        };
      });
    },
    async put(key, blob, epoch = mediaPersistenceEpoch()) {
      if (!blob?.size || blob.size > maxBytes) return false;
      // WebKit ports can reject Blob structured clones in IndexedDB. Bytes
      // round-trip in both engines; a separate tiny index avoids cloning every
      // cached image while pruning or updating LRU metadata.
      const data = await blob.arrayBuffer();
      return transaction((store, index, result) => {
        if (epoch !== mediaPersistenceEpoch()) { result(false); return; }
        const createdAt = now();
        store.put({ key, data, mediaType: blob.type, createdAt });
        index.put({ key, bytes: data.byteLength, createdAt, accessedAt: createdAt });
        const survivors = [];
        const request = index.openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor) {
            const row = cursor.value;
            if (!Number.isFinite(row.createdAt) || now() - row.createdAt > maxAge) {
              cursor.delete(); store.delete(cursor.primaryKey);
            } else survivors.push(row);
            cursor.continue();
            return;
          }
          survivors.sort((a, b) => b.accessedAt - a.accessedAt);
          let bytes = 0;
          let retained = true;
          survivors.forEach((row, position) => {
            bytes += row.bytes;
            if (position >= maxEntries || bytes > maxBytes) {
              store.delete(row.key); index.delete(row.key);
              if (row.key === key) retained = false;
            }
          });
          result(retained);
        };
      });
    },
    clear() { return transaction((store, index) => { store.clear(); index.clear(); }); },
  };
}

export async function clearConversationMediaStorage(storage = createConversationMediaStorage()) {
  persistenceEpoch += 1;
  await storage.clear();
}
