/**
 * Language handed to Workbench by whichever surface opened it.
 *
 * Hub v2 switches its own language first and then opens Workbench with
 * `?lang=...`; that is a choice the person already made, so it overrides the
 * saved preference and the browser languages every time it is present.
 */
import { WORKBENCH_LANGUAGE_IDS, decodeStoredLanguage } from './runtimePolicy.js';

export const LANGUAGE_STORAGE_KEY = 'workbench-lang';

/** Resolves `?lang=` to a supported id; anything unsupported resolves to null. */
export function languageFromLaunchQuery(search) {
  let raw;
  try {
    raw = new URLSearchParams(String(search || '')).get('lang');
  } catch {
    return null;
  }
  const text = String(raw || '').trim().replaceAll('_', '-');
  if (!text) return null;
  for (const candidate of [text, text.split('-')[0]]) {
    try {
      const language = decodeStoredLanguage(candidate);
      if (WORKBENCH_LANGUAGE_IDS.includes(language)) return language;
    } catch {
      // Not a supported spelling; a shorter tag may still be one.
    }
  }
  return null;
}

/** The same address without `lang`; every other parameter and the hash stay. */
export function withoutLanguageParam(href) {
  try {
    const url = new URL(String(href));
    url.searchParams.delete('lang');
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

/**
 * Applies the launch language and returns it. Saving the preference and tidying
 * the address bar are the only side effects.
 */
export function applyLaunchLanguage({ search, href, history, storage } = {}) {
  const language = languageFromLaunchQuery(search);
  if (!language) return null;
  try {
    storage?.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // private mode / storage blocked - the language still applies this time
  }
  const cleaned = withoutLanguageParam(href);
  try {
    if (cleaned && typeof history?.replaceState === 'function') {
      history.replaceState(history.state ?? null, '', cleaned);
    }
  } catch {
    // a blocked history call must not stop the boot
  }
  return language;
}
