import { ANNOUNCEMENT_MAX_CHARACTERS, ANNOUNCEMENT_MAX_ITEMS } from '../../../shared/announcement_contract.js';

// A Hub page serves this on its own origin; a standalone Workbench answers 404.
export const HUB_ANNOUNCEMENTS_PATH = '/__hub/announcements';
export const DEFAULT_HUB_REFRESH_SECONDS = 60;
const MIN_REFRESH_SECONDS = 5;
const MAX_REFRESH_SECONDS = 3600;

// The wire contract is `messages[].text`; unknown extensions (a future `action`)
// are ignored rather than guessed at.
function itemText(item) {
  if (typeof item === 'string') return item.trim();
  if (item && typeof item === 'object' && typeof item.text === 'string') return item.text.trim();
  return '';
}

export function parseHubAnnouncements(payload) {
  const raw = Array.isArray(payload?.messages) ? payload.messages : null;
  const requested = Number(payload?.refresh_seconds);
  const refreshSeconds = Number.isFinite(requested)
    && requested >= MIN_REFRESH_SECONDS && requested <= MAX_REFRESH_SECONDS
    ? requested
    : DEFAULT_HUB_REFRESH_SECONDS;
  if (!raw) return { messages: [], refreshSeconds };
  const messages = [];
  for (const item of raw.slice(0, ANNOUNCEMENT_MAX_ITEMS)) {
    const value = itemText(item);
    if (!value || [...value].length > ANNOUNCEMENT_MAX_CHARACTERS) continue;
    if (/[\u0000-\u001f\u007f]/u.test(value)) continue;
    messages.push(value);
  }
  return { messages, refreshSeconds };
}

export function hubAnnouncementsUrl(language) {
  const lang = typeof language === 'string' ? language.trim() : '';
  if (!lang) return HUB_ANNOUNCEMENTS_PATH;
  return HUB_ANNOUNCEMENTS_PATH + '?lang=' + encodeURIComponent(lang);
}

/** Resolves to the Hub's messages, or null when this page is not served by a Hub. */
export async function fetchHubAnnouncements({ language, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') return null;
  let response;
  try {
    response = await fetchImpl(hubAnnouncementsUrl(language), {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
  } catch {
    return null;
  }
  if (!response || response.ok !== true) return null;
  let payload;
  try {
    payload = await response.json();
  } catch {
    return null;
  }
  return parseHubAnnouncements(payload);
}