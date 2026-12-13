/**
 * Mirrors the operator's theme/language choice back to Hashi Hub so the portal
 * and Workbench agree. A standalone Workbench has no Hub endpoint and answers
 * 404 once; the reporter then stays quiet for the rest of the session instead
 * of retrying, and a missing Hub never surfaces as an error.
 *
 * Two rules keep a second device from being clobbered:
 *  - the patch carries only the fields the operator actually changed, so a
 *    theme change in an English tab never rewrites the portal's Chinese; and
 *  - the language is translated into the Hub's own value domain (`zh` | `en`).
 *    A Workbench language the Hub cannot express stays out of the patch rather
 *    than being sent as an invalid value (the Hub rejects the whole request
 *    with 400 when it sees one), so the theme still lands.
 */
export const HUB_PREFERENCES_PATH = '/__hub/preferences';

/** Workbench language id -> Hub language id. Anything else has no Hub value. */
export const HUB_LANGUAGE_BY_WORKBENCH_LANGUAGE = Object.freeze({
  en: 'en',
  'zh-CN': 'zh',
  'zh-TW': 'zh',
});

/** Returns the Hub value for a Workbench language, or null when it has none. */
export function hubLanguageFor(workbenchLanguage) {
  const id = String(workbenchLanguage || '').trim();
  if (!id) return null;
  return HUB_LANGUAGE_BY_WORKBENCH_LANGUAGE[id] || null;
}

/**
 * Builds the body for one report: only the fields that changed between the
 * previous and the next preference pair, with the language mapped into the Hub
 * domain. Returns null when nothing worth sending changed, so a no-op never
 * writes and never overwrites the other device.
 */
export function hubPreferencePatchFrom(
  previous,
  next,
  { mapLanguage = hubLanguageFor } = {},
) {
  const before = previous || {};
  const after = next || {};
  const patch = {};
  if (after.theme !== undefined && after.theme !== before.theme) {
    patch.theme = after.theme;
  }
  if (after.language !== undefined && after.language !== before.language) {
    const lang = mapLanguage(after.language);
    if (lang) patch.lang = lang;
  }
  return Object.keys(patch).length ? patch : null;
}

export function createHubPreferencesReporter({
  fetchImpl = globalThis.fetch,
  path = HUB_PREFERENCES_PATH,
} = {}) {
  let stopped = false;
  return {
    get stopped() {
      return stopped;
    },
    async report(patch = {}) {
      if (stopped) return Object.freeze({ sent: false, reason: 'stopped' });
      if (typeof fetchImpl !== 'function') return Object.freeze({ sent: false, reason: 'no-fetch' });
      const body = {};
      if (patch?.theme !== undefined && patch.theme !== null) body.theme = patch.theme;
      if (patch?.lang !== undefined && patch.lang !== null) body.lang = patch.lang;
      if (!Object.keys(body).length) return Object.freeze({ sent: false, reason: 'no-change' });
      let response;
      try {
        response = await fetchImpl(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          credentials: 'same-origin',
          keepalive: true,
        });
      } catch {
        // Offline portal or blocked request: silent, and the next change retries.
        return Object.freeze({ sent: false, reason: 'unreachable' });
      }
      if (response?.status === 404) {
        stopped = true;
        return Object.freeze({ sent: false, reason: 'not-a-hub' });
      }
      return Object.freeze({ sent: true, status: response?.status ?? 0, body });
    },
  };
}
