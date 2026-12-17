// Shared stale-chunk recovery helpers (PIT-11).
//
// After a Workbench auto-update the server serves a fresh index.html that
// points at new hashed chunks, while an already-open tab may still try to
// dynamically import chunks that no longer exist. Both failures look alike
// on the client and both are cured by exactly one reload: the reload re-fetches
// the new index.html, which references chunks that now exist.

const PRELOAD_ERROR_GUARD_PREFIX = 'workbench:preload-reload:';

// Chunk-load failures surface with slightly different messages per engine
// (Chrome: "Failed to fetch dynamically imported module", Firefox:
// "error loading dynamically imported module", bundlers: ChunkLoadError).
export function isChunkLoadError(errorLike) {
  if (!errorLike) return false;
  if (errorLike.name === 'ChunkLoadError') return true;
  const message = String(errorLike.message ?? errorLike).toLowerCase();
  return message.includes('failed to fetch dynamically imported module')
    || message.includes('importing a module script failed')
    || message.includes('error loading dynamically imported module')
    || message.includes('chunkloaderror')
    || message.includes('unable to preload css')
    || message.includes('error loading css chunk');
}

// Vite emits `vite:preloadError` on window when a dynamic import fails.
// Decide whether this error deserves the one-shot automatic reload:
//   - only for chunk-load failures (never swallow ordinary app errors), and
//   - at most once per session build key (the current asset URL), so a
//   persistently failing chunk can never cause an infinite reload loop.
//
// Fail-closed on storage (PIT-10): if sessionStorage is missing, or reading
// or writing the guard marker throws (restricted browsers, private mode,
// sandboxed frames), we must NOT auto-reload — without a durable marker we
// cannot prove we haven't already reloaded this session, so manual recovery
// is left to the UI instead of risking a reload loop.
export function createPreloadErrorGuard({
  sessionStorage,
  buildKey,
  guardPrefix = PRELOAD_ERROR_GUARD_PREFIX,
} = {}) {
  const storageKey = `${guardPrefix}${buildKey || 'default'}`;

  function shouldReload(errorLike) {
    if (!isChunkLoadError(errorLike)) return false;
    if (!sessionStorage) return false; // no durable guard -> refuse auto-reload
    try {
      if (sessionStorage.getItem(storageKey)) return false;
    } catch {
      return false; // unreadable guard -> refuse auto-reload (no loop risk)
    }
    return true;
  }

  // Returns true only when the marker write actually persisted, so the
  // caller can refuse to reload when the guard cannot be durable.
  function markReloaded() {
    if (!sessionStorage) return false;
    try {
      sessionStorage.setItem(storageKey, '1');
      return true;
    } catch {
      return false; // unwritable guard -> caller must not reload
    }
  }

  return { shouldReload, markReloaded, storageKey };
}

// Wire the window 'vite:preloadError' listener. Returns a dispose function.
// Extracted from main.jsx so it can be unit-tested with fake window/storage/fetch.
// `buildKey` identifies the current build entry (main.jsx passes import.meta.url).
//
// Transient module failures (e.g. a 503 on a secondary asset) also emit
// `vite:preloadError`, so we NEVER reload blindly or call preventDefault()
// upfront. Instead we issue one `HEAD` probe with `cache: 'no-store'` against
// `buildKey`: only a confirmed `404` proves a background update replaced this
// build's assets, at which point we re-check the once-per-build guard, persist
// the marker, and trigger `reload()`.
export function installPreloadErrorRecovery({
  window,
  sessionStorage,
  buildKey,
  fetchImpl,
  reload = () => window?.location?.reload?.(),
} = {}) {
  const win = window || globalThis.window;
  let storage = sessionStorage;
  if (storage === undefined) {
    try {
      storage = globalThis.sessionStorage;
    } catch {
      storage = undefined; // even reading globalThis.sessionStorage can throw
    }
  }
  const probeUrl = String(buildKey || win?.document?.currentScript?.src || '');
  const assetUrl = probeUrl || String(win?.location?.href || 'default');
  const fetcher = fetchImpl === undefined ? globalThis.fetch : fetchImpl;
  const guard = createPreloadErrorGuard({ sessionStorage: storage, buildKey: assetUrl });
  let inFlight = false;

  const handler = (event) => {
    // Real Vite sets event.payload directly to the caught Error object.
    const error = event?.payload;
    if (!guard.shouldReload(error)) return;
    if (inFlight || !probeUrl || typeof fetcher !== 'function') return;
    inFlight = true;
    // Do NOT call event.preventDefault() before confirming 404: transient
    // failures (200/503/network error) must keep the original error boundary
    // handling intact and must not consume the once-per-build guard.
    Promise.resolve()
      .then(() => fetcher(probeUrl, { method: 'HEAD', cache: 'no-store' }))
      .then((response) => {
        if (response?.status !== 404) return;
        if (!guard.shouldReload(error)) return;
        if (!guard.markReloaded()) return; // guard not durable -> no auto-reload
        reload();
      })
      .catch(() => {
        // Network failure during HEAD probe -> leave guard and error boundary untouched.
      })
      .finally(() => {
        inFlight = false;
      });
  };
  win.addEventListener('vite:preloadError', handler);
  return () => win.removeEventListener('vite:preloadError', handler);
}
