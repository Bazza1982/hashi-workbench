export const EXPERIENCE_PREFERENCES_KEY = 'hashi-workbench-experience-v1';
export const EXPERIENCE_PREFERENCES_EVENT = 'hashi:experience-preferences';

export const DEFAULT_EXPERIENCE_PREFERENCES = Object.freeze({
  sound: false,
  banners: true,
  systemNotifications: false,
  appBadge: true,
  shareLink: true,
});

export function normalizeExperiencePreferences(value = {}) {
  return {
    sound: value.sound === true,
    banners: value.banners !== false,
    systemNotifications: value.systemNotifications === true,
    appBadge: value.appBadge !== false,
    shareLink: value.shareLink !== false,
  };
}

function defaultStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function readExperiencePreferences(storage = defaultStorage()) {
  if (!storage) return { ...DEFAULT_EXPERIENCE_PREFERENCES };
  try {
    const stored = JSON.parse(storage.getItem(EXPERIENCE_PREFERENCES_KEY) || '{}');
    return normalizeExperiencePreferences(stored);
  } catch {
    return { ...DEFAULT_EXPERIENCE_PREFERENCES };
  }
}

export function writeExperiencePreferences(patch, storage = defaultStorage()) {
  const next = normalizeExperiencePreferences({ ...readExperiencePreferences(storage), ...patch });
  try {
    storage?.setItem(EXPERIENCE_PREFERENCES_KEY, JSON.stringify(next));
  } catch {
    // A private/locked-down browser can still use this preference in-memory.
  }
  try {
    globalThis.dispatchEvent?.(new CustomEvent(EXPERIENCE_PREFERENCES_EVENT, { detail: next }));
  } catch {
    // CustomEvent is absent in policy tests and some embedded shells.
  }
  return next;
}
