import {
  resolveWorkbenchThemeId,
  setRuntimeThemeOverride,
  WORKBENCH_THEME_STORAGE_KEY,
} from '../../themePreference.js';

export const WORKBENCH_LANGUAGE_IDS = Object.freeze([
  'ar',
  'de',
  'en',
  'fr',
  'ja',
  'ko',
  'ru',
  'zh-CN',
  'zh-TW',
]);

const LEGACY_LANGUAGE_ALIASES = Object.freeze({
  'en-au': 'en',
  zh: 'zh-CN',
  'zh-cn': 'zh-CN',
  'zh-tw': 'zh-TW',
});

export function readStoredPreference(storage, key, fallback, decode = (value) => value) {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return { value: fallback, recovered: false, error: null };
    return { value: decode(raw), recovered: false, error: null };
  } catch (error) {
    return { value: fallback, recovered: true, error };
  }
}

export function decodeStoredAgentIds(raw, limit = Infinity) {
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new TypeError('stored agent selection must be an array');
  const unique = [];
  for (const candidate of parsed) {
    if (typeof candidate !== 'string') continue;
    const id = candidate.trim();
    if (!id || id.length > 160 || unique.includes(id)) continue;
    unique.push(id);
    if (unique.length >= limit) break;
  }
  return unique;
}

export function decodeStoredBoolean(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new TypeError('stored boolean preference is invalid');
}

export function decodeStoredLanguage(raw) {
  const stored = String(raw || '').trim();
  const language = LEGACY_LANGUAGE_ALIASES[stored.toLowerCase()] || stored.toLowerCase();
  if (!WORKBENCH_LANGUAGE_IDS.includes(language)) {
    throw new TypeError('stored Workbench language is unsupported');
  }
  return language;
}

/**
 * Honors an explicit `?lang=` or `?language=` handoff query parameter (e.g.
 * from HASHI Hub portal) by immediately updating `workbench-lang` in storage
 * before React mounts and stripping the one-shot query parameter from the URL.
 */
export function applyUrlLanguageOverride({
  search = globalThis.location?.search ?? '',
  storage = globalThis.localStorage,
  history = globalThis.history,
  location = globalThis.location,
  storageKey = 'workbench-lang',
} = {}) {
  try {
    const params = new URLSearchParams(String(search || ''));
    const raw = params.get('lang') ?? params.get('language');
    if (!raw || !raw.trim()) return null;
    const language = decodeStoredLanguage(raw);
    try {
      storage?.setItem?.(storageKey, language);
    } catch {
      // private mode / storage blocked — URL handoff must not block boot
    }
    if (history?.replaceState && location?.pathname) {
      params.delete('lang');
      params.delete('language');
      const nextSearch = params.toString();
      const nextUrl = `${location.pathname}${nextSearch ? `?${nextSearch}` : ''}${location.hash || ''}`;
      history.replaceState(null, '', nextUrl);
    }
    return language;
  } catch {
    return null;
  }
}

/**
 * Honors an explicit `?theme=` handoff parameter (e.g. from Hashi Hub) by
 * persisting the requested theme before React mounts and stripping the
 * one-shot parameter. Unknown ids are ignored without touching the URL.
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
    const theme = resolveWorkbenchThemeId(raw);
    if (!theme) return null;
    // Keep the palette in memory as well: a blocked storage write must not
    // drop a theme the URL explicitly asked for.
    setRuntimeThemeOverride(theme);
    try {
      storage?.setItem?.(storageKey, theme);
    } catch {
      // private mode / storage blocked — the in-memory override still applies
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

/** Only used when no valid saved language exists; later OS changes do not reset it. */
export function detectWorkbenchLanguage({
  systemLanguages = globalThis.hashiWorkbench?.systemLanguages,
  browserLanguages = globalThis.navigator?.languages,
  browserLanguage = globalThis.navigator?.language,
} = {}) {
  // Electron supplies the native OS preference list. In a browser, its language
  // preferences are the closest available indication of the system language.
  const candidates = Array.isArray(systemLanguages) && systemLanguages.length
    ? systemLanguages
    : [...(Array.isArray(browserLanguages) ? browserLanguages : []), browserLanguage];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    try {
      const locale = new Intl.Locale(candidate.trim().replaceAll('_', '-'));
      if (locale.language === 'zh') {
        const traditional = locale.script === 'Hant'
          || (!locale.script && ['TW', 'HK', 'MO'].includes(locale.region));
        return traditional ? 'zh-TW' : 'zh-CN';
      }
      if (WORKBENCH_LANGUAGE_IDS.includes(locale.language)) return locale.language;
    } catch {
      // Malformed or unsupported candidates must not prevent startup.
    }
  }
  return 'en';
}

export function decodeStoredAgentId(raw) {
  const agentId = String(raw || '').trim();
  if (!agentId || agentId.length > 160) {
    throw new TypeError('stored agent id is invalid');
  }
  return agentId;
}

export function isAgentActive(agent) {
  return Boolean(agent) && (agent.isActive ?? agent.is_active ?? true) !== false
    && agent.status !== 'stopped';
}

const SYSTEM_RESTART_PLANS = Object.freeze({
  hot: Object.freeze({ action: 'hot', command: '/reboot max', commandName: 'reboot' }),
  cold: Object.freeze({ action: 'cold', command: '/restart', commandName: 'restart' }),
});

export function systemRestartPlan(action) {
  const plan = SYSTEM_RESTART_PLANS[String(action || '').trim().toLowerCase()];
  return plan ? { ...plan } : null;
}

function commandCatalogueName(entry) {
  const value = typeof entry === 'string'
    ? entry
    : entry?.name ?? entry?.command ?? entry?.id ?? '';
  return String(value || '').trim().replace(/^\/+/, '').split(/\s+/u)[0].toLowerCase();
}

export function agentSupportsSystemRestart(agent, commandMap, action) {
  const plan = systemRestartPlan(action);
  if (!plan || !isAgentActive(agent)) return false;
  const commands = commandMap?.[agent.id];
  if (!Array.isArray(commands)) return false;
  return commands.some((entry) => (
    commandCatalogueName(entry) === plan.commandName && entry?.enabled !== false
  ));
}

// Order eligible restart dispatchers so recovery prefers the most available
// Agent. Offline-but-active Agents stay eligible, but an online Agent wins.
export function orderSystemRestartAgents(agents, { activeId = null, selectedIds = [] } = {}) {
  const selected = new Set(selectedIds);
  const rank = (agent) => {
    const online = agent?.online === true ? 0 : 1;
    const active = agent?.id === activeId ? 0 : 1;
    const chosen = selected.has(agent?.id) ? 0 : 1;
    return `${online}${active}${chosen}`;
  };
  return [...agents].sort((a, b) => rank(a).localeCompare(rank(b)));
}

function firstNonEmptyText(...values) {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const text = value.trim();
    if (text) return text;
  }
  return '';
}

export function normalizeWorkbenchAgent(agent) {
  const source = agent && typeof agent === 'object' && !Array.isArray(agent) ? agent : {};
  return {
    ...source,
    displayName: firstNonEmptyText(
      source.display_name,
      source.displayName,
      source.name,
      source.id,
    ),
    activeBackend: source.active_backend || source.activeBackend || source.engine || '',
    allowedBackends: source.allowedBackends || source.allowed_backends || [],
    emoji: source.emoji || '🤖',
    isActive: source.isActive ?? source.is_active ?? true,
  };
}

export function mergeRuntimeAgentSummary(agent, summary) {
  const current = agent && typeof agent === 'object' && !Array.isArray(agent) ? agent : {};
  const incoming = summary && typeof summary === 'object' && !Array.isArray(summary) ? summary : {};
  if (current.id && incoming.id && current.id !== incoming.id) return current;
  return normalizeWorkbenchAgent({
    ...current,
    ...incoming,
  });
}

export function mergeAgentMetadataUpdate(agent, updated) {
  const current = agent && typeof agent === 'object' && !Array.isArray(agent) ? agent : {};
  const incoming = updated && typeof updated === 'object' && !Array.isArray(updated) ? updated : {};
  const id = firstNonEmptyText(current.id, current.name, incoming.id, incoming.name);
  const name = firstNonEmptyText(current.name, incoming.name, id);
  return {
    ...current,
    ...incoming,
    id,
    name,
    displayName: firstNonEmptyText(
      incoming.display_name,
      incoming.displayName,
      current.display_name,
      current.displayName,
      name,
      id,
    ),
    emoji: incoming.emoji || current.emoji || '🤖',
  };
}

export function selectAgentRecords(agents, selectedIds, panelOrder = [], limit = Infinity) {
  const agentMap = new Map((agents || []).map((agent) => [agent.id, agent]));
  const selected = Array.isArray(selectedIds) ? selectedIds : [];
  const orderedIds = Array.isArray(panelOrder) && panelOrder.length > 0
    ? [...new Set([...panelOrder.filter((id) => selected.includes(id)), ...selected])]
    : [...new Set(selected)];
  return orderedIds
    .map((id) => agentMap.get(id))
    .filter(isAgentActive)
    .slice(0, limit);
}
