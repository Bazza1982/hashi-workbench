// Pure rules for Auto Draft Reply: which badge an entry shows, what a preset
// fills in, what a save sends and what a suggestion list may contain. No React
// and no network here, so the same rules can be asserted directly.

export const AUTO_DRAFT_PRESETS = [
  {
    id: 'hashi_compute',
    base_url: 'http://127.0.0.1:8080/v1',
    model: 'hashi-compute',
  },
  {
    id: 'deepseek',
    base_url: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'custom',
    base_url: '',
    model: '',
  },
];

export const MAX_CLIENT_SUGGESTIONS = 3;
export const SUGGESTION_MAX_CHARS = 60;
export const DRAFT_TURN_LIMIT = 3;
export const DRAFT_TURN_MAX_CHARS = 500;

/**
 * The same normalisation the server applies, so both ends agree on whether two
 * addresses are the same one.
 */
export function normalizeDraftBaseUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/u, '')}`;
  } catch {
    return null;
  }
}

/**
 * Whether the key already saved on the server belongs to the address in the
 * form. Only then may a mask be shown next to the key field: a key typed for
 * one endpoint must never be presented as valid for another.
 */
export function savedKeyApplies(baseUrl, settings) {
  if (!settings || settings.api_key_configured !== true) return false;
  const saved = normalizeDraftBaseUrl(settings.base_url);
  if (!saved) return false;
  return normalizeDraftBaseUrl(baseUrl) === saved;
}

/**
 * The recent turns, and only their text — nothing else leaves the browser.
 *
 * The server decides whether drafting is on, but it must not be handed the
 * whole conversation to find that out: the last few plain-text turns are
 * enough to draft a reply, and metadata and activity streams never are.
 */
export function draftTranscriptMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const turns = [];
  for (const message of list) {
    if (!message || message.activityTransient) continue;
    const role = message.role === 'user' ? 'user' : (message.role === 'assistant' ? 'assistant' : '');
    if (!role) continue;
    const raw = typeof message.text === 'string'
      ? message.text
      : (typeof message.content === 'string' ? message.content : '');
    const text = raw.trim().slice(0, DRAFT_TURN_MAX_CHARS);
    if (!text) continue;
    turns.push({ role, text });
    if (turns.length > DRAFT_TURN_LIMIT) turns.shift();
  }
  return turns;
}

export function presetById(id) {
  return AUTO_DRAFT_PRESETS.find((preset) => preset.id === id) || null;
}

/**
 * The one badge the system settings row shows: "On", "Off" or "Not set up".
 * Settings that never arrived count as not set up — the row must not claim a
 * state the server did not answer.
 */
export function autoDraftBadge(settings) {
  if (!settings || settings.available === false) return 'unconfigured';
  if (settings.status === 'on') return 'on';
  if (settings.status === 'off') return 'off';
  if (settings.configured === true && settings.enabled === true) return 'on';
  if (settings.configured === true && settings.enabled === false) return 'off';
  return 'unconfigured';
}

export function autoDraftBadgeKey(badge) {
  if (badge === 'on') return 'badgeOn';
  if (badge === 'off') return 'badgeOff';
  return 'badgeUnconfigured';
}

/** What the panel edits. The API key is always typed fresh, never read back. */
export function settingsForm(settings) {
  return {
    enabled: settings?.enabled === true,
    base_url: typeof settings?.base_url === 'string' ? settings.base_url : '',
    model: typeof settings?.model === 'string' ? settings.model : '',
    api_key: '',
  };
}

export function applyPresetToForm(form, presetId) {
  const preset = presetById(presetId);
  if (!preset) return form;
  if (preset.id === 'custom') return { ...form };
  const next = { ...form, base_url: preset.base_url, model: preset.model };
  // Picking a preset may move the endpoint: a key typed for the previous
  // address is dropped instead of travelling to the preset's server. Whether
  // the saved mask still applies is derived from the address (savedKeyApplies).
  if (normalizeDraftBaseUrl(next.base_url) !== normalizeDraftBaseUrl(form.base_url)) next.api_key = '';
  return next;
}

/**
 * Only what changed: an empty key field keeps the saved key, but only while
 * the address is still the one that key was saved for. Any other address sends
 * an explicit empty key, so the stored key is cleared instead of reused.
 */
export function settingsPatch(form, settings) {
  const patch = {
    enabled: form.enabled === true,
    base_url: String(form.base_url || '').trim(),
    model: String(form.model || '').trim(),
  };
  const apiKey = String(form.api_key || '').trim();
  if (apiKey) patch.api_key = apiKey;
  else if (!savedKeyApplies(patch.base_url, settings)) patch.api_key = '';
  return patch;
}

export function normalizeSuggestions(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const value = typeof raw === 'string'
      ? raw.trim().replace(/^["'\u300c\u300e]+|["'\u300d\u300f]+$/g, '').trim()
      : '';
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value.slice(0, SUGGESTION_MAX_CHARS));
    if (out.length >= MAX_CLIENT_SUGGESTIONS) break;
  }
  return out;
}

/**
 * The ghost line is the first suggestion, and it is offered only while the
 * field is empty: a draft must never sit on top of what someone is typing.
 */
export function ghostSuggestion(suggestions, input) {
  if (String(input || '').length) return '';
  return normalizeSuggestions(suggestions)[0] || '';
}

/** Pills are offered only while the field is empty, for the same reason. */
export function suggestionCapsules(suggestions, input) {
  if (String(input || '').length) return [];
  return normalizeSuggestions(suggestions);
}

/**
 * A turn just settled when generating went from true to false. Anything else
 * (first render, a request still running) is not an invitation to draft.
 */
export function turnJustSettled(wasGenerating, generating) {
  return wasGenerating === true && generating !== true;
}
