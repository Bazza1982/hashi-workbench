const factoryCache = new WeakMap();
const blockedOpens = new WeakMap();
const OPEN_TIMEOUT_MS = 30_000;

function getCache(factory) {
  let cache = factoryCache.get(factory);
  if (!cache) {
    cache = new Map();
    factoryCache.set(factory, cache);
  }
  return cache;
}

/**
 * Reuse one open IDBDatabase per (factory, name, version). A blocked upgrade
 * fails promptly; an eventual late upgrade is aborted instead of opening an
 * unobserved connection or changing a database after reporting failure.
 */
export function openSharedIdbDatabase(environment, dbName, version, onUpgrade) {
  const factory = environment?.indexedDB;
  if (!factory) return Promise.reject(new Error(`${dbName}_unavailable`));
  const cache = getCache(factory);
  let blocked = blockedOpens.get(factory);
  if (!blocked) { blocked = new Map(); blockedOpens.set(factory, blocked); }
  if (blocked.has(dbName)) return Promise.reject(new Error(`${dbName}_upgrade_blocked`));
  const key = `${dbName}:${version}`;
  let openFn;
  try { openFn = factory.open; } catch (error) { return Promise.reject(error); }
  const existing = cache.get(key);
  if (existing && existing.openFn === openFn) return existing.promise;

  let resolveOpen, rejectOpen;
  const promise = new Promise((resolve, reject) => { resolveOpen = resolve; rejectOpen = reject; });
  const entry = { openFn, promise };
  cache.set(key, entry);
  let settled = false, timer = null;
  const evict = () => { if (cache.get(key) === entry) cache.delete(key); };
  const clearTimer = environment?.clearTimeout?.bind(environment) || globalThis.clearTimeout;
  const clearBlocked = () => { if (blocked.get(dbName) === entry) blocked.delete(dbName); };
  const fail = error => {
    if (settled) return;
    settled = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
    evict();
    rejectOpen(error);
  };

  let request;
  try { request = openFn.call(factory, dbName, version); }
  catch (error) { fail(error); return promise; }

  const setTimer = environment?.setTimeout?.bind(environment) || globalThis.setTimeout;
  timer = setTimer(() => {
    blocked.set(dbName, entry);
    fail(new Error(`${dbName}_open_timed_out`));
    try { request.transaction?.abort(); } catch (error) {
      console.warn('[workbench] could not abort a timed-out IndexedDB upgrade', error);
    }
  }, OPEN_TIMEOUT_MS);
  timer?.unref?.();
  request.onblocked = () => {
    blocked.set(dbName, entry);
    fail(new Error(`${dbName}_upgrade_blocked`));
  };
  request.onerror = () => {
    clearBlocked();
    fail(request.error || new Error(`${dbName}_open_failed`));
  };
  request.onupgradeneeded = () => {
    if (settled) {
      // IndexedDB has no cancel-open method. Once the blocker leaves, abort
      // this obsolete upgrade; a fresh explicit request may then proceed.
      try { request.transaction.abort(); } catch (error) {
        console.warn('[workbench] could not abort an obsolete IndexedDB upgrade', error);
      }
      return;
    }
    try {
      onUpgrade?.(request.result, request);
    } catch (error) {
      try { request.transaction.abort(); }
      catch (abortError) {
        fail(new AggregateError([error, abortError], `${dbName}_upgrade_outcome_unknown`));
        return;
      }
      fail(error);
    }
  };
  request.onsuccess = () => {
    clearBlocked();
    const db = request.result;
    if (settled) {
      try { db.close(); } catch (error) {
        console.warn('[workbench] could not close an obsolete IndexedDB connection', error);
      }
      return;
    }
    try {
      // A deliberate close() does not fire the browser's abnormal close event.
      // Evict before closing, including when the native close itself fails.
      const nativeClose = db.close;
      Object.defineProperty(db, 'close', { configurable: true, writable: true,
        value: (...args) => { evict(); return nativeClose.apply(db, args); } });
      db.onversionchange = () => {
        try { db.close(); } catch (error) {
          console.warn('[workbench] could not close IndexedDB for a version change', error);
        }
      };
      db.onclose = evict;
    } catch (error) {
      evict();
      try { db.close(); } catch (closeError) {
        console.warn('[workbench] could not close an unusable IndexedDB connection', closeError);
      }
      fail(error);
      return;
    }
    settled = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
    resolveOpen(db);
  };
  return promise;
}
