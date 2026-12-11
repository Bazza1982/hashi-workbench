import { createConversationMediaStorage, mediaPersistenceEpoch } from './conversationMediaStorage.js';

export const MEDIA_MEMORY_MAX_BYTES = 64 * 1024 * 1024;

export function conversationMediaKey(namespace, agentId, sessionId, contextGeneration, source, digest = '') {
  if (!namespace || !agentId || !sessionId || !source) return '';
  return JSON.stringify([namespace, agentId, sessionId, contextGeneration ?? null, source, digest]);
}

// This cache owns Blob URLs, not HTTP cache directives. An authenticated fetch
// happens once; callers share the result even when React remounts an image.
export function createConversationMediaCache({
  storage = createConversationMediaStorage(), fetcher = (...args) => fetch(...args),
  createUrl = blob => URL.createObjectURL(blob), revokeUrl = url => URL.revokeObjectURL(url),
  maxBytes = MEDIA_MEMORY_MAX_BYTES, maxEntries = 256, persistent: initialPersistent = false,
  onStorageError = () => {},
} = {}) {
  const entries = new Map();
  const pending = new Map();
  const failedWrites = new Map();
  const failedReads = new Map();
  const clearStaleFailures = epoch => {
    for (const failures of [failedWrites, failedReads]) {
      for (const [key, failureEpoch] of failures) if (failureEpoch !== epoch) failures.delete(key);
    }
  };
  let disposed = false;
  let persistent = initialPersistent;
  let bytes = 0;
  const remove = (key, entry) => {
    entries.delete(key);
    bytes -= entry.bytes;
    revokeUrl(entry.src);
  };
  const prune = () => {
    for (const [key, entry] of entries) {
      if (bytes <= maxBytes && entries.size <= maxEntries) break;
      // Currently displayed images stay valid. Reusable, unreferenced entries
      // are bounded by LRU; a hidden panel releases its references.
      if (!entry.references) remove(key, entry);
    }
  };
  const touch = (key, entry) => { entries.delete(key); entries.set(key, entry); };
  const persist = (key, entry) => {
    const epoch = mediaPersistenceEpoch();
    clearStaleFailures(epoch);
    if (!persistent || disposed || entry.persistedEpoch === epoch) return;
    entry.persistedEpoch = epoch;
    void storage.put(key, entry.blob, epoch).then(stored => {
      if (epoch !== mediaPersistenceEpoch() || disposed || !persistent) return;
      if (stored === false) throw new Error('media_cache_not_retained');
      if (failedWrites.delete(key) && !failedWrites.size) onStorageError('media_write', null);
    }).catch(error => {
      entry.persistedEpoch = null;
      if (epoch !== mediaPersistenceEpoch() || disposed || !persistent) return;
      failedWrites.set(key, epoch);
      onStorageError('media_write', error);
    });
  };
  return {
    setPersistent(value) {
      persistent = Boolean(value);
      if (persistent) for (const [key, entry] of entries) persist(key, entry);
    },
    peek(key) { return disposed ? '' : entries.get(key)?.src || ''; },
    async acquire(key, source, { offline = false } = {}) {
      if (disposed || !key) return null;
      let entry = entries.get(key);
      let reserved = false;
      if (!entry) {
        let task = pending.get(key);
        if (!task) {
          const controller = new AbortController();
          const epoch = mediaPersistenceEpoch();
          task = { controller, promise: null, waiters: 0 };
          task.promise = (async () => {
            let blob = null;
            clearStaleFailures(epoch);
            if (persistent) {
              try {
                blob = await storage.get(key);
                if (epoch === mediaPersistenceEpoch() && !disposed && persistent
                    && failedReads.delete(key) && !failedReads.size) onStorageError('media_read', null);
              } catch (error) {
                if (epoch === mediaPersistenceEpoch() && !disposed && persistent) {
                  failedReads.set(key, epoch);
                  onStorageError('media_read', error);
                }
              }
            }
            if (epoch !== mediaPersistenceEpoch()) blob = null;
            if (disposed) return null;
            if (!blob && !offline) {
              const response = await fetcher(source, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
              if (!response.ok) throw new Error(`media_HTTP_${response.status}`);
              blob = await response.blob();
            }
            if (disposed || !blob?.size || !String(blob.type).startsWith('image/')) return null;
            const value = { blob, src: createUrl(blob), bytes: blob.size, references: task.waiters, persistedEpoch: null };
            entries.set(key, value);
            bytes += value.bytes;
            if (epoch === mediaPersistenceEpoch()) persist(key, value);
            return value;
          })().finally(() => pending.delete(key));
          pending.set(key, task);
        }
        task.waiters += 1;
        entry = await task.promise;
        reserved = true;
      }
      if (!entry) return null;
      if (disposed) {
        if (reserved) entry.references -= 1;
        if (!entry.references && entries.has(key)) remove(key, entry);
        return null;
      }
      touch(key, entry);
      if (failedWrites.get(key) === mediaPersistenceEpoch()) persist(key, entry);
      if (!reserved) entry.references += 1;
      prune();
      let released = false;
      return { src: entry.src, release() {
        if (released) return;
        released = true;
        entry.references -= 1;
        if (disposed) {
          if (!entry.references && entries.has(key)) remove(key, entry);
        } else prune();
      } };
    },
    dispose() {
      disposed = true;
      for (const task of pending.values()) task.controller.abort();
      for (const [key, entry] of entries) if (!entry.references) remove(key, entry);
    },
  };
}
