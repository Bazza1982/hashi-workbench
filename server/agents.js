import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeDurableFile } from './state_file_durability.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_AGENTS_JSON = path.resolve(__dirname, '..', 'state', 'workbench', 'agents.json');

export const AGENTS_JSON = process.env.HASHI_WORKBENCH_AGENTS_JSON
  || process.env.BRIDGE_U_AGENTS_JSON
  || DEFAULT_AGENTS_JSON;
const BRIDGE_U_ROOT = path.dirname(AGENTS_JSON);
let liveAgentsSnapshot = [];

function firstNonEmptyText(...values) {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const text = value.trim();
    if (text) return text;
  }
  return '';
}

export function normalizeWorkbenchAgentIdentity(agent) {
  if (!agent || typeof agent !== 'object' || Array.isArray(agent)) return agent;
  const id = firstNonEmptyText(agent.id, agent.name);
  const name = firstNonEmptyText(agent.name, agent.id);
  return {
    ...agent,
    id,
    name,
    displayName: firstNonEmptyText(
      agent.display_name,
      agent.displayName,
      name,
      id,
    ),
  };
}

export function normalizeAgentMetadataPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !payload.agent) {
    return payload;
  }
  return {
    ...payload,
    agent: normalizeWorkbenchAgentIdentity(payload.agent),
  };
}

function configuredPath(value) {
  const configured = String(value || '').trim();
  if (configured === '@home') return { value: BRIDGE_U_ROOT, kind: 'portable_home', local: true };
  if (/^@home[\\/]/u.test(configured)) {
    return {
      value: path.join(BRIDGE_U_ROOT, configured.slice('@home'.length + 1)),
      kind: 'portable_home',
      local: true,
    };
  }
  if (/^[A-Za-z]:[\\/]/u.test(configured)) {
    return { value: configured, kind: 'windows_drive', local: process.platform === 'win32' };
  }
  if (/^(?:\\\\|\/\/)(?:wsl\$|wsl\.localhost)[\\/]/iu.test(configured)) {
    return { value: configured, kind: 'wsl_unc', local: process.platform === 'win32' };
  }
  if (/^(?:\\\\|\/\/)/u.test(configured)) {
    return { value: configured, kind: 'windows_unc', local: process.platform === 'win32' };
  }
  if (configured.startsWith('/')) {
    return { value: configured, kind: 'posix', local: process.platform !== 'win32' };
  }
  return { value: path.join(BRIDGE_U_ROOT, configured), kind: 'relative', local: true };
}

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(AGENTS_JSON, 'utf-8'));
  } catch (error) {
    // Workbench can open before a HASHI connection or local agent registry has
    // been provisioned. Render an empty/offline workspace instead
    // of crashing the local UI; malformed existing configuration still fails.
    if (error && error.code === 'ENOENT') return { global: {}, agents: [] };
    throw error;
  }
}

function escapeJsonUnicode(value) {
  return value.replace(/[^\u0020-\u007e]/g, (char) => {
    let escaped = '';
    for (let i = 0; i < char.length; i += 1) {
      escaped += `\\u${char.charCodeAt(i).toString(16).padStart(4, '0')}`;
    }
    return escaped;
  });
}

function saveConfig(data) {
  const json = JSON.stringify(data, null, 2);
  const escaped = json.replace(/"(?:\\.|[^"\\])*"/g, (match) => escapeJsonUnicode(match));
  const temporary = `${AGENTS_JSON}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeDurableFile(temporary, `${escaped}\n`);
    fs.renameSync(temporary, AGENTS_JSON);
  } finally {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      // A successful atomic replace removes the temporary file already.
    }
  }
}

function normalizeEmojiInput(value) {
  const raw = String(value || '').trim();
  if (!raw) return '🤖';

  const directCodePoint = raw.match(/^U\+([0-9A-F]{4,6})$/i);
  if (directCodePoint) {
    const parsed = Number.parseInt(directCodePoint[1], 16);
    if (Number.isFinite(parsed)) return String.fromCodePoint(parsed);
  }

  const slashUCodePoint = raw.match(/^\\u\{([0-9A-F]{4,6})\}$/i);
  if (slashUCodePoint) {
    const parsed = Number.parseInt(slashUCodePoint[1], 16);
    if (Number.isFinite(parsed)) return String.fromCodePoint(parsed);
  }

  return raw;
}

function modelForAgent(agent) {
  if (agent.model) return agent.model;
  if (agent.type === 'flex') {
    const active = agent.active_backend;
    const match = (agent.allowed_backends || []).find((backend) => backend.engine === active);
    return match?.model || 'unknown';
  }
  return 'unknown';
}

function transcriptPathForAgent(agent) {
  const transcriptName = agent.type === 'flex' ? 'transcript.jsonl' : 'conversation_log.jsonl';
  const workspace = configuredPath(agent.workspace_dir);
  return workspace.local ? path.join(workspace.value, transcriptName) : null;
}

function activeBackendForAgent(agent) {
  return agent.active_backend || agent.activeBackend || agent.engine || 'unknown';
}

function effortForAgent(agent) {
  if (agent.effort) return agent.effort;
  const active = activeBackendForAgent(agent);
  const match = (agent.allowed_backends || agent.allowedBackends || [])
    .find((backend) => backend.engine === active);
  return match?.effort || '';
}

function allowedBackendsForAgent(agent) {
  return (agent.allowed_backends || agent.allowedBackends || []).map((backend) => ({ ...backend }));
}

function configuredPrimaryAgentId(data) {
  const globalConfig = data?.global || {};
  return String(
    globalConfig.primary_agent
      || globalConfig.primaryAgent
      || globalConfig.default_agent
      || globalConfig.defaultAgent
      || '',
  ).trim();
}

function isPrimaryAgent(agent, configuredPrimaryId = '') {
  return agent?.primary === true
    || agent?.is_primary === true
    || agent?.isPrimary === true
    || agent?.role === 'primary'
    || agent?.kind === 'primary'
    || (configuredPrimaryId && agent?.name === configuredPrimaryId);
}

export function getAgents() {
  return getConfiguredAgents().filter((agent) => agent.isActive);
}

export function getConfiguredAgents() {
  const data = loadConfig();
  const primaryAgentId = configuredPrimaryAgentId(data);
  return (data.agents || []).map((agent) => {
    const workspace = configuredPath(agent.workspace_dir);
    return ({
      id: agent.name,
      name: agent.name,
      displayName: agent.display_name || agent.name,
      emoji: agent.emoji || '🤖',
      engine: agent.engine || agent.active_backend || 'unknown',
      activeBackend: activeBackendForAgent(agent),
      model: modelForAgent(agent),
      effort: effortForAgent(agent),
      type: agent.type || 'fixed',
      allowedBackends: allowedBackendsForAgent(agent),
      primary: isPrimaryAgent(agent, primaryAgentId),
      isActive: agent.is_active !== false,
      online: false,
      status: agent.is_active === false ? 'inactive' : 'offline',
      workspaceDir: workspace.value,
      workspacePathKind: workspace.kind,
      transcriptPath: transcriptPathForAgent(agent),
    });
  });
}

export function mergeAgentRegistries(configuredAgents, liveAgents) {
  const liveById = new Map((liveAgents || []).map((agent) => [agent.id || agent.name, agent]));
  const merged = (configuredAgents || []).map((configured) => {
    const live = liveById.get(configured.id);
    liveById.delete(configured.id);
    const online = configured.isActive ? Boolean(live?.online) : false;
    const activeBackend = live?.activeBackend
      || live?.active_backend
      || live?.engine
      || configured.activeBackend
      || configured.engine
      || 'unknown';
    return {
      ...configured,
      ...(live || {}),
      id: configured.id,
      name: configured.name,
      engine: activeBackend,
      activeBackend,
      model: live?.model || configured.model || 'unknown',
      effort: live?.effort || configured.effort || '',
      allowedBackends: live?.allowedBackends
        || live?.allowed_backends
        || configured.allowedBackends
        || [],
      isActive: configured.isActive,
      online,
      status: configured.isActive ? (live?.status || (online ? 'online' : 'offline')) : 'inactive',
      status_reason: configured.isActive ? (live?.status_reason || live?.statusReason || '') : '',
    };
  });
  for (const live of liveById.values()) {
    const activeBackend = live.activeBackend || live.active_backend || live.engine || 'unknown';
    const isActive = live.isActive ?? live.is_active ?? true;
    merged.push({
      ...live,
      id: live.id || live.name,
      name: live.name || live.id,
      engine: activeBackend,
      activeBackend,
      effort: effortForAgent(live),
      allowedBackends: live.allowedBackends || live.allowed_backends || [],
      isActive,
      online: isActive ? Boolean(live.online) : false,
      status: isActive ? (live.status || (live.online ? 'online' : 'offline')) : 'inactive',
      status_reason: isActive ? (live.status_reason || live.statusReason || '') : '',
    });
  }
  return merged.map(normalizeWorkbenchAgentIdentity);
}

export function replaceLiveAgentSnapshot(liveAgents = []) {
  liveAgentsSnapshot = Array.isArray(liveAgents)
    ? liveAgents.map((agent) => ({ ...agent }))
    : [];
}

export function markLiveAgentsUnavailable() {
  liveAgentsSnapshot = liveAgentsSnapshot.map((agent) => ({
    ...agent,
    online: false,
    // An Agent that is still booting is not offline: HASHI has not reported a
    // failure, and a transient bridge error must not turn "starting" into
    // "needs attention" for every Agent on screen.
    status: agent.isActive === false || agent.is_active === false
      ? 'inactive'
      : (String(agent.status || '').toLowerCase() === 'starting' ? 'starting' : 'offline'),
  }));
}

export function getEffectiveAgents({ authoritativeLive = false } = {}) {
  return authoritativeLive
    ? mergeAgentRegistries([], liveAgentsSnapshot)
    : mergeAgentRegistries(getConfiguredAgents(), liveAgentsSnapshot);
}

export function runtimeAgentSummary(agent) {
  const source = normalizeWorkbenchAgentIdentity(agent || {});
  const summary = {
    id: source.id,
    name: source.name,
    displayName: source.displayName,
    display_name: source.display_name,
    emoji: source.emoji,
    isActive: source.isActive,
    is_active: source.is_active,
    online: source.online,
    status: source.status,
    // Kept so a failed Agent can say why it failed instead of only showing
    // "needs attention"; a starting Agent simply has no reason yet.
    status_reason: source.status_reason,
    statusReason: source.statusReason || source.status_reason,
    is_generating: source.is_generating,
    session_id: source.session_id,
    context_generation: source.context_generation,
    transcript_generation: source.transcript_generation,
    current_request_meta: source.current_request_meta,
    engine: source.engine,
    activeBackend: source.activeBackend,
    active_backend: source.active_backend,
    provider: source.provider,
    active_provider: source.active_provider,
    activeProvider: source.activeProvider,
    model: source.model,
    effort: source.effort,
    type: source.type,
    primary: source.primary,
    connection_degraded: source.connection_degraded,
  };
  return Object.fromEntries(Object.entries(summary).filter(([, value]) => value !== undefined));
}

export function getRuntimeAgentSummaries(options) {
  return getEffectiveAgents(options).map(runtimeAgentSummary);
}

function compactHerProviders(catalogue) {
  const her = catalogue?.ok === true ? catalogue.backends?.['her-v3'] : null;
  if (!her || her.available !== true || !her.providers
    || typeof her.providers !== 'object' || Array.isArray(her.providers)) return {};
  const strings = (values) => [...new Set((Array.isArray(values) ? values : [])
    .filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean))];
  return Object.fromEntries(Object.entries(her.providers)
    .filter(([id, provider]) => id && provider && typeof provider === 'object' && !Array.isArray(provider))
    .map(([id, provider]) => {
      const models = strings(provider.models);
      return [id, {
        // Provider ids route requests. The engine identifies a legacy runtime
        // selection only when it resolves to one configured provider.
        engine: typeof provider.engine === 'string' && provider.engine.trim() ? provider.engine.trim() : id,
        label: typeof provider.label === 'string' ? provider.label : id,
        available: provider.available === true,
        status: typeof provider.status === 'string' ? provider.status : '',
        models,
        default_model: models.includes(provider.default_model) ? provider.default_model : '',
        efforts: strings(provider.efforts),
        model_efforts: Object.fromEntries(models
          .filter(model => Array.isArray(provider.model_efforts?.[model]))
          .map(model => [model, strings(provider.model_efforts[model])])),
      }];
    }));
}

export function workbenchConfigAgent(agent) {
  const source = normalizeWorkbenchAgentIdentity(agent || {});
  const { backend_catalogue: backendCatalogue, allowed_backends: legacyAllowedBackends, ...rest } = source;
  const allowedBackends = rest.allowedBackends || legacyAllowedBackends || [];
  const hasCanonicalHer = allowedBackends.some(row => row?.engine === 'her-v3');
  const hasEffectiveHer = backendCatalogue?.ok === true && Boolean(backendCatalogue.backends?.['her-v3']);
  const projectsLegacyHer = !hasCanonicalHer && (hasEffectiveHer || activeBackendForAgent(source) === 'her-v3');
  return {
    ...rest,
    // The full catalogue is intentionally absent from roster payloads. HERV3
    // Workers may still use her-v2 for the declared HERV3 grant.
    allowedBackends: allowedBackends.map(row => (
      row?.engine === 'her-v3' || (projectsLegacyHer && row?.engine === 'her-v2')
        ? { ...row, engine: 'her-v3', providers: compactHerProviders(backendCatalogue) }
        : row
    )),
  };
}

export function getWorkbenchConfigAgents(options) {
  return getEffectiveAgents(options).map(workbenchConfigAgent);
}

export function getAgentMap(options) {
  return new Map(
    getEffectiveAgents(options)
      .filter((agent) => agent.isActive)
      .map((agent) => [agent.id, agent]),
  );
}

export function updateAgentMetadata(agentId, updates = {}) {
  const data = loadConfig();
  const agents = data.agents || [];
  const agent = agents.find((item) => item.name === agentId);
  if (!agent) return null;
  const primaryAgentId = configuredPrimaryAgentId(data);

  if (Object.hasOwn(updates, 'display_name')) {
    const value = String(updates.display_name || '').trim();
    agent.display_name = value || agent.name;
  }

  if (Object.hasOwn(updates, 'emoji')) {
    agent.emoji = normalizeEmojiInput(updates.emoji);
  }

  saveConfig(data);

  const workspace = configuredPath(agent.workspace_dir);
  return {
    id: agent.name,
    name: agent.name,
    displayName: agent.display_name || agent.name,
    emoji: agent.emoji || '🤖',
    engine: agent.engine || agent.active_backend || 'unknown',
    activeBackend: activeBackendForAgent(agent),
    model: modelForAgent(agent),
    effort: effortForAgent(agent),
    type: agent.type || 'fixed',
    allowedBackends: allowedBackendsForAgent(agent),
    primary: isPrimaryAgent(agent, primaryAgentId),
    isActive: agent.is_active !== false,
    workspaceDir: workspace.value,
    workspacePathKind: workspace.kind,
    transcriptPath: transcriptPathForAgent(agent),
  };
}

export function updateAgentActive(agentId, isActive) {
  if (typeof isActive !== 'boolean') throw new TypeError('is_active must be boolean');
  const data = loadConfig();
  const agent = (data.agents || []).find((item) => item.name === agentId);
  if (!agent) return null;
  agent.is_active = isActive;
  saveConfig(data);
  return getConfiguredAgents().find((item) => item.id === agentId) || null;
}
