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
export function createPreloadErrorGuard({
  sessionStorage,
  buildKey,
  guardPrefix = PRELOAD_ERROR_GUARD_PREFIX,
} = {}) {
  const storageKey = `${guardPrefix}${buildKey || 'default'}`;

  function shouldReload(errorLike) {
    if (!isChunkLoadError(errorLike)) return false;
    try {
      if (sessionStorage?.getItem(storageKey)) return false;
    } catch {
      // Storage blocked: still reload once, the in-memory fallback below
      // keeps us from looping inside this page instance.
    }
    return true;
  }

  function markReloaded() {
    try {
      sessionStorage?.setItem(storageKey, '1');
    } catch {
      // ignore — in-memory guard still applies for this page instance.
    }
  }

  return { shouldReload, markReloaded, storageKey };
}

// Wire the window 'vite:preloadError' listener. Returns a dispose function.
// Extracted from main.jsx so it can be unit-tested with fake window/storage.
export function installPreloadErrorRecovery({
  window,
  sessionStorage,
  buildKey,
  reload = () => window?.location?.reload?.(),
} = {}) {
  const win = window || globalThis.window;
  const storage = sessionStorage !== undefined ? sessionStorage : globalThis.sessionStorage;
  const assetUrl = String(buildKey
    || win?.document?.currentScript?.src
    || win?.location?.href
    || 'default');
  const guard = createPreloadErrorGuard({ sessionStorage: storage, buildKey: assetUrl });
  const handler = (event) => {
    if (!guard.shouldReload(event?.payload?.error)) return;
    // Prevent Vite's default handling so we control the single reload.
    if (typeof event?.preventDefault === 'function') event.preventDefault();
    guard.markReloaded();
    reload();
  };
  win.addEventListener('vite:preloadError', handler);
  return () => win.removeEventListener('vite:preloadError', handler);
}
