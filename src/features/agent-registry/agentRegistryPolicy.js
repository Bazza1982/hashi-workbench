export const AGENT_REGISTRY_PAGE_SIZE = 12;

const STATUS_RANK = Object.freeze({
  active: 0,
  starting: 1,
  no_internet: 2,
  degraded: 3,
  stopped: 4,
  inactive: 5,
});

// "Not usable yet" is not "broken". HASHI reports status "starting" while a
// newly created Agent boots (1-2 minutes in the normal case) and only turns to
// "failed" with a reason once that wait is genuinely over, so the registry must
// keep those two apart instead of folding both into "needs attention".
const STARTING_STATUSES = new Set(['starting', 'booting', 'activating']);

const LOCAL_INFERENCE_ENGINES = new Set([
  'ollama-api',
  'ollama',
  'hli-api',
  'hli',
  'shadow',
]);

const HER_ENGINES = new Set(['her-v3', 'her-v2']);
const LOCAL_HER_PROVIDERS = new Set(['ollama', 'ollama-api', 'hli', 'hli-api']);

function normalizeLower(value) {
  return String(value || '').trim().toLowerCase();
}

function currentHerProvider(agent, backend) {
  const direct = normalizeLower(
    agent?.active_provider || agent?.activeProvider || agent?.provider,
  );
  if (direct) return direct;
  const allowed = agent?.allowedBackends || agent?.allowed_backends;
  if (!Array.isArray(allowed)) return '';
  const match = allowed.find((entry) => normalizeLower(entry?.engine) === backend);
  if (!match) return '';
  return normalizeLower(match.active_provider || match.activeProvider || match.provider);
}

export function agentRequiresInternet(agent) {
  const backend = normalizeLower(
    agent?.activeBackend || agent?.active_backend || agent?.engine,
  );
  if (LOCAL_INFERENCE_ENGINES.has(backend)) return false;
  if (HER_ENGINES.has(backend)) {
    const provider = currentHerProvider(agent, backend);
    return !LOCAL_HER_PROVIDERS.has(provider);
  }
  return true;
}

export function agentRegistryStatus(agent, { internetReachable = true } = {}) {
  if (!agent?.isActive) return 'inactive';
  const status = String(agent.status || '').trim().toLowerCase();
  if (status === 'stopped') return 'stopped';
  if (STARTING_STATUSES.has(status)) return 'starting';
  if (status === 'failed') return 'degraded';
  if (!agent.online) return 'degraded';
  if (internetReachable === false && agentRequiresInternet(agent)) return 'no_internet';
  return 'active';
}

export function agentStatusTone(agent, state = agentRegistryStatus(agent)) {
  if (state === 'active') return 'green';
  if (state === 'starting' || state === 'no_internet') return 'yellow';
  if (state === 'degraded' && normalizeLower(agent?.status) !== 'failed') return 'yellow';
  return 'red';
}

export function normalizeAgentRegistryQuery(value) {
  return String(value || '').trim().toLocaleLowerCase();
}

export function supportsAgentDeletion(payload) {
  const capabilities = payload && typeof payload === 'object'
    ? (payload.capabilities && typeof payload.capabilities === 'object'
      ? payload.capabilities
      : payload)
    : null;
  return capabilities?.agent_deletion?.supported === true;
}

export function agentCreationLifecycleStatus(result) {
  const status = String(result?.status || '').trim().toLowerCase();
  if (result === true || ['succeeded', 'online', 'active'].includes(status)) return 'succeeded';
  if (['pending', 'starting', 'accepted'].includes(status)) return 'pending';
  return 'failed';
}

function searchableAgentText(agent) {
  return [
    agent?.displayName,
    agent?.name,
    agent?.id,
    agent?.role,
    agent?.activeBackend,
    agent?.engine,
    agent?.model,
  ]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase();
}

export function selectRegistryAgents(
  agents,
  { query = '', status = 'all', selected = [], expanded = false, internetReachable = true } = {},
) {
  const normalizedQuery = normalizeAgentRegistryQuery(query);
  const selectedIds = new Set(selected);
  const statusOptions = { internetReachable };
  const matching = [...(agents || [])]
    .filter((agent) => {
      const agentStatus = agentRegistryStatus(agent, statusOptions);
      const matchesStatus = status === 'all'
        || (status === 'active' && agent.isActive && agentStatus !== 'stopped')
        || (status === 'inactive' && agentStatus === 'stopped')
        || status === agentStatus;
      const matchesQuery = !normalizedQuery
        || searchableAgentText(agent).includes(normalizedQuery);
      return matchesStatus && matchesQuery;
    })
    .sort((left, right) => {
      const selectedDelta = Number(selectedIds.has(right.id)) - Number(selectedIds.has(left.id));
      if (selectedDelta) return selectedDelta;
      const statusDelta = STATUS_RANK[agentRegistryStatus(left, statusOptions)]
        - STATUS_RANK[agentRegistryStatus(right, statusOptions)];
      if (statusDelta) return statusDelta;
      const leftName = left.displayName || left.name || left.id || '';
      const rightName = right.displayName || right.name || right.id || '';
      return leftName.localeCompare(rightName);
    });

  return {
    visible: expanded ? matching : matching.slice(0, AGENT_REGISTRY_PAGE_SIZE),
    total: matching.length,
    hasMore: matching.length > AGENT_REGISTRY_PAGE_SIZE,
  };
}

/**
 * Create-agent "other allowed backends".
 *
 * Nothing extra picked leaves the field out entirely: an older HASHI instance
 * never receives an unknown field and the default backend still implies its own
 * models. Extras picked put the default backend first, so switching the default
 * backend can never drop it from the list the agent is allowed to use.
 */
export function extraAllowedBackendsFor(defaultBackend, selected, backends) {
  const picked = Array.isArray(selected) ? selected : [];
  const catalogue = Array.isArray(backends) ? backends : [];
  return picked.filter(
    (item) => typeof item === 'string' && item !== defaultBackend && catalogue.includes(item),
  );
}

export function allowedBackendsForSubmit(defaultBackend, selected, backends) {
  const extras = extraAllowedBackendsFor(defaultBackend, selected, backends);
  if (!defaultBackend || !extras.length) return [];
  return [defaultBackend, ...extras];
}
