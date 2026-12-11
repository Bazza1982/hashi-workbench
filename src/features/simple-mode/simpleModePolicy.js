export const SIMPLE_THEME_IDS = Object.freeze(['bright', 'dark', 'cli']);
export const SIMPLE_DEFAULT_THEME = 'bright';
export const SIMPLE_THEME_STORAGE_KEY = 'workbench-simple-theme';
export const SIMPLE_AGENT_STORAGE_KEY = 'workbench-simple-agent';

export function normalizeSimpleTheme(value) {
  const theme = String(value || '').trim().toLowerCase();
  return SIMPLE_THEME_IDS.includes(theme) ? theme : SIMPLE_DEFAULT_THEME;
}

export function readSimpleTheme(storage = globalThis.localStorage) {
  try {
    return normalizeSimpleTheme(storage?.getItem(SIMPLE_THEME_STORAGE_KEY));
  } catch {
    return SIMPLE_DEFAULT_THEME;
  }
}

export function persistSimpleTheme(value, storage = globalThis.localStorage) {
  const theme = normalizeSimpleTheme(value);
  try { storage?.setItem(SIMPLE_THEME_STORAGE_KEY, theme); } catch {}
  return theme;
}

export function readSimpleAgentPreference(storage = globalThis.localStorage) {
  try { return String(storage?.getItem(SIMPLE_AGENT_STORAGE_KEY) || '').trim(); } catch { return ''; }
}

export function persistSimpleAgentPreference(agentId, storage = globalThis.localStorage) {
  const value = String(agentId || '').trim();
  try {
    if (value) storage?.setItem(SIMPLE_AGENT_STORAGE_KEY, value);
    else storage?.removeItem(SIMPLE_AGENT_STORAGE_KEY);
  } catch {}
  return value;
}

function active(agent) {
  return Boolean(agent) && (agent.isActive ?? agent.is_active ?? true) !== false;
}

function primary(agent) {
  return agent?.primary === true
    || agent?.isPrimary === true
    || agent?.is_primary === true
    || agent?.role === 'primary'
    || agent?.kind === 'primary';
}

export function chooseSimpleAgent(agents, preferredAgentId = '') {
  const available = (agents || []).filter(active);
  if (!available.length) return null;
  const preferred = available.find((agent) => agent.id === preferredAgentId);
  if (preferred) return preferred;
  return available.find(primary)
    || available.find((agent) => agent.online)
    || available[0];
}

export function simplePanelStateClass(engaged) {
  return `simple-panel ${engaged ? 'simple-engaged' : 'simple-empty'}`;
}
