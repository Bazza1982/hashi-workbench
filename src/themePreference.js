import { WORKBENCH_THEME_IDS } from './themeCatalog.js';

export { WORKBENCH_THEME_IDS } from './themeCatalog.js';
export const WORKBENCH_DEFAULT_THEME = 'dark';
export const WORKBENCH_THEME_STORAGE_KEY = 'workbench-theme';

const THEME_ALIASES = Object.freeze({
  light: 'bright',
  apple: 'apple2',
  appleii: 'apple2',
  retro: 'cli',
  famicom: 'nintendo',
  fc: 'nintendo',
  win: 'win32',
  windows: 'win32',
});

/**
 * Palette handed over for this boot only. A `?theme=` launch writes it before
 * React mounts, so a blocked localStorage (private mode, quota, managed policy)
 * still starts in the requested palette instead of the fallback default.
 */
let runtimeThemeOverride = null;

/** Readable alias kept for the launch handover and its callers. */
export const resolveWorkbenchThemeId = resolveWorkbenchTheme;

export function setRuntimeThemeOverride(value) {
  runtimeThemeOverride = resolveWorkbenchTheme(value);
  return runtimeThemeOverride;
}

export function clearRuntimeThemeOverride() {
  runtimeThemeOverride = null;
}

export function resolveWorkbenchTheme(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return null;
  const resolved = THEME_ALIASES[normalized] || normalized;
  return WORKBENCH_THEME_IDS.includes(resolved) ? resolved : null;
}

export function normalizeWorkbenchTheme(value) {
  return resolveWorkbenchTheme(value) || WORKBENCH_DEFAULT_THEME;
}

/**
 * Honors an explicit `?theme=` handoff query parameter (e.g. from HASHI Hub
 * portal) by immediately updating `workbench-theme` in storage before React
 * mounts and stripping the one-shot query parameter from the URL.
 */
export function applyUrlThemeOverride({
  search = globalThis.location?.search ?? '',
  storage = globalThis.localStorage,
  history = globalThis.history,
  location = globalThis.location,
  storageKey = WORKBENCH_THEME_STORAGE_KEY,
} = {}) {
  try {
    const params = new URLSearchParams(String(search || ''));
    const raw = params.get('theme');
    if (!raw || !raw.trim()) return null;
    const theme = resolveWorkbenchTheme(raw);
    if (!theme) return null;
    setRuntimeThemeOverride(theme);
    try {
      storage?.setItem?.(storageKey, theme);
    } catch {
      // private mode / storage blocked — URL handoff must not block boot
    }
    if (history?.replaceState && location?.pathname) {
      params.delete('theme');
      const nextSearch = params.toString();
      const nextUrl = `${location.pathname}${nextSearch ? `?${nextSearch}` : ''}${location.hash || ''}`;
      history.replaceState(null, '', nextUrl);
    }
    return theme;
  } catch {
    return null;
  }
}

function resolveStorage(storage) {
  return storage === undefined ? globalThis.localStorage : storage;
}

export function readWorkbenchTheme(storage, logger = console) {
  // A palette handed over in the URL belongs to this launch: it outranks a value
  // an earlier visit left in storage, even when writing the new one failed
  // (private mode, quota). Choosing a palette in the app clears it again.
  if (runtimeThemeOverride) return runtimeThemeOverride;
  try {
  if (runtimeThemeOverride) return runtimeThemeOverride;
    const stored = resolveStorage(storage)?.getItem(WORKBENCH_THEME_STORAGE_KEY) || '';
    const theme = normalizeWorkbenchTheme(stored);
    if (stored && stored !== theme) {
      logger.warn('[hashi.workbench.theme] unsupported stored theme; using Dark', {
        stored_theme_length: String(stored).length,
        fallback_theme: theme,
      });
    }
    return theme;
  } catch (error) {
    logger.error('[hashi.workbench.theme] preference read failed; using Dark', error);
    return WORKBENCH_DEFAULT_THEME;    logger.error('[hashi.workbench.theme] preference read failed; using Dark', error);
    return runtimeThemeOverride || WORKBENCH_DEFAULT_THEME;
  }
}

export function persistWorkbenchTheme(
  value,
  { storage, logger = console, source = 'unknown' } = {},
) {
  const theme = normalizeWorkbenchTheme(value);
  // A choice that differs from the launch handover ends its precedence. Persisting
  // the handover's own value must not: the controller echoes the starting theme
  // once on mount, and a blocked write there must not drop the override.
  if (theme !== runtimeThemeOverride) clearRuntimeThemeOverride();
  // A choice that differs from the launch handover ends its precedence. Persisting
  // the handover's own value must not: the controller echoes the starting theme
  // once on mount, and a blocked write there must not drop the override.
  if (theme !== runtimeThemeOverride) clearRuntimeThemeOverride();
  try {
    resolveStorage(storage)?.setItem(WORKBENCH_THEME_STORAGE_KEY, theme);
    logger.info('[hashi.workbench.theme] applied', {
      theme,
      source,
      persisted: true,
    });
    return Object.freeze({ theme, persisted: true });
  } catch (error) {
    logger.error('[hashi.workbench.theme] preference persist failed', error);
    return Object.freeze({ theme, persisted: false });
  }
}
