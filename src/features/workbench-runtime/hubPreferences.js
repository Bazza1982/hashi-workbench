/**
 * Mirrors the operator's theme/language choice back to Hashi Hub so the portal
 * and Workbench agree. A standalone Workbench has no Hub endpoint and answers
 * 404 once; the reporter then stays quiet for the rest of the session instead
 * of retrying, and a missing Hub never surfaces as an error.
 */
export const HUB_PREFERENCES_PATH = '/__hub/preferences';

export function createHubPreferencesReporter({
  fetchImpl = globalThis.fetch,
  path = HUB_PREFERENCES_PATH,
} = {}) {
  let stopped = false;
  return {
    get stopped() {
      return stopped;
    },
    async report({ theme, lang } = {}) {
      if (stopped) return Object.freeze({ sent: false, reason: 'stopped' });
      if (typeof fetchImpl !== 'function') return Object.freeze({ sent: false, reason: 'no-fetch' });
      let response;
      try {
        response = await fetchImpl(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ theme: theme ?? null, lang: lang ?? null }),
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
      return Object.freeze({ sent: true, status: response?.status ?? 0 });
    },
  };
}
