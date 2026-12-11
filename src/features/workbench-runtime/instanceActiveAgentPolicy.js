import { isAgentActive } from './runtimePolicy.js';

export const INSTANCE_ACTIVE_AGENT_STORAGE_PREFIX = 'workbench-chat-active-v2:';

function validAgentId(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 160;
}

function validActivityTime(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

export function instanceActiveAgentStorageKey(connectionId) {
  if (typeof connectionId !== 'string' || !connectionId.trim() || connectionId.length > 512) return null;
  try { return `${INSTANCE_ACTIVE_AGENT_STORAGE_PREFIX}${encodeURIComponent(connectionId.trim())}`; }
  catch { return null; }
}

export function readInstanceActiveAgent(connectionId, storage = globalThis.localStorage) {
  const key = instanceActiveAgentStorageKey(connectionId);
  if (!key || !storage) return null;
  try {
    const value = storage.getItem(key);
    return validAgentId(value) ? value.trim() : null;
  } catch { return null; }
}

export function writeInstanceActiveAgent(connectionId, agentId, storage = globalThis.localStorage) {
  const key = instanceActiveAgentStorageKey(connectionId);
  if (!key || !validAgentId(agentId) || !storage) return false;
  try {
    storage.setItem(key, agentId.trim());
    return true;
  } catch { return false; }
}

export function resolveDisplayedActiveAgentId(
  agents = [],
  {
    connectionId = '',
    presentedAgentId = null,
    offline = false,
    storage = globalThis.localStorage,
  } = {},
) {
  const available = (agents || []).filter((agent) => validAgentId(agent?.id));
  if (!available.length) return null;
  const preferred = offline
    ? readInstanceActiveAgent(connectionId, storage)
    : presentedAgentId;
  return available.find((agent) => agent.id === preferred)?.id || available[0].id;
}

export function selectInstanceActiveAgent(
  agents = [],
  { storedAgentId = null, recency = {}, previews = {} } = {},
) {
  const available = (agents || []).filter((agent) => validAgentId(agent?.id));
  if (!available.length) return '';

  const stored = available.find((agent) => agent.id === storedAgentId);
  if (stored) return stored.id;

  let recent = null;
  let recentTime = null;
  for (const agent of available) {
    const cachedTime = recency?.[agent.id]?.at;
    const previewTime = previews?.[agent.id]?.time;
    const times = [cachedTime, previewTime].filter(validActivityTime);
    if (!times.length) continue;
    const time = Math.max(...times);
    if (recent === null || time > recentTime) {
      recent = agent;
      recentTime = time;
    }
  }
  if (recent) return recent.id;

  return available.find((agent) => isAgentActive(agent) && agent.online === true)?.id
    || available.find(isAgentActive)?.id
    || available[0].id;
}
