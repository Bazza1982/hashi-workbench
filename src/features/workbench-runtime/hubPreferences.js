/**
 * Mirrors the operator's theme/language choice back to Hashi Hub so the portal
 * and Workbench agree.
 *
 * Two rules keep one field from costing the other:
 *  - only the keys that actually changed are posted, so Hub never re-persists a
 *    value it already had (a rejected lang used to take the theme down with it);
 *  - lang is folded to the pair Hub persists (`zh`, `en`); any other language is
 *    left out instead of being sent and refused.
 *
 * Posts go out one at a time: a change that arrives while a request is in flight
 * is merged into the pending payload and delivered once the current one settles,
 * so the portal never sees two racing writes and always ends on the latest value.
 *
 * A standalone Workbench has no Hub endpoint and answers 404 once; the reporter
 * then stays quiet for the rest of the session instead of retrying, and a missing
 * Hub never surfaces as an error.
 */
export const HUB_PREFERENCES_PATH = '/__hub/preferences';
export const HUB_PORTAL_URL_STORAGE_KEY = 'hashi-hub-portal-url';

/** Accepts only valid http: or https: URLs; rejects javascript:, data:, or malformed strings. */
export function sanitizeHubPortalUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** Resolves the safe Hub Portal return URL when hubManaged is true; always null in standalone mode. */
export function resolveHubPortalUrl({
  hubManaged = false,
  serverUrl = null,
  storage = globalThis.localStorage,
} = {}) {
  if (!hubManaged) return null;
  const fromServer = sanitizeHubPortalUrl(serverUrl);
  if (fromServer) return fromServer;
  try {
    return sanitizeHubPortalUrl(storage?.getItem?.(HUB_PORTAL_URL_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Folds a Workbench language id to the one Hub persists, or null when Hub has no such column. */
export function hubLanguageOf(language) {
  if (typeof language !== 'string') return null;
  const base = language.trim().toLowerCase();
  if (base.startsWith('zh')) return 'zh';
  if (base.startsWith('en')) return 'en';
  return null;
}

/** Selects the fields that actually moved, so an unchanged value is never re-sent. */
export function hubPreferenceChange(previous, next) {
  const change = {};
  if (previous?.theme !== next?.theme) change.theme = next?.theme;
  if (previous?.language !== next?.language) change.lang = next?.language;
  return change;
}

/** Turns a change descriptor into the body Hub understands; empty when nothing survives. */
export function hubPreferencePayload({ theme, lang } = {}) {
  const payload = {};
  if (typeof theme === 'string' && theme.trim()) payload.theme = theme.trim();
  const folded = hubLanguageOf(lang);
  if (folded) payload.lang = folded;
  return payload;
}

export function createHubPreferencesReporter({
  fetchImpl = globalThis.fetch,
  path = HUB_PREFERENCES_PATH,
} = {}) {
  let stopped = false;
  let busy = false;
  const pending = {};

  function clearPending() {
    for (const key of Object.keys(pending)) delete pending[key];
  }

  function hasPending() {
    return Object.keys(pending).length > 0;
  }

  async function deliver() {
    const payload = { ...pending };
    clearPending();
    let response;
    try {
      response = await fetchImpl(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'same-origin',
        keepalive: true,
      });
    } catch {
      // Offline portal or blocked request: silent, and the next change retries.
      return Object.freeze({ sent: false, reason: 'unreachable' });
    }
    if (response?.status === 404) {
      stopped = true;
      clearPending();
      return Object.freeze({ sent: false, reason: 'not-a-hub' });
    }
    return Object.freeze({ sent: true, status: response?.status ?? 0 });
  }

  return {
    get stopped() {
      return stopped;
    },
    async report(change = {}) {
      if (stopped) return Object.freeze({ sent: false, reason: 'stopped' });
      if (typeof fetchImpl !== 'function') return Object.freeze({ sent: false, reason: 'no-fetch' });
      const payload = hubPreferencePayload(change);
      if (!Object.keys(payload).length) return Object.freeze({ sent: false, reason: 'nothing-to-send' });
      Object.assign(pending, payload);
      if (busy) return Object.freeze({ sent: false, reason: 'queued' });
      busy = true;
      let last = Object.freeze({ sent: false, reason: 'queued' });
      try {
        while (!stopped && hasPending()) last = await deliver();
      } finally {
        busy = false;
      }
      return last;
    },
  };
}