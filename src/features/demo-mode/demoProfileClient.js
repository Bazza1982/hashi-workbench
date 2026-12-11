import { DEFAULT_DEMO_PROFILE, normalizeDemoProfile } from './demoText.js';

/** Profiles are presentation-only and are always fetched from the same isolated Demo origin. */
export async function loadDemoProfile(fetchImpl = globalThis.fetch) {
  try {
    if (typeof fetchImpl !== 'function') return DEFAULT_DEMO_PROFILE;
    const response = await fetchImpl('/profile.json', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return DEFAULT_DEMO_PROFILE;
    return normalizeDemoProfile(await response.json());
  } catch {
    return DEFAULT_DEMO_PROFILE;
  }
}
