export const AGENT_REGISTRY_PAGE_SIZE = 12;

const STATUS_RANK = Object.freeze({
  active: 0,
  starting: 1,
  degraded: 2,
  stopped: 3,
  inactive: 4,
});

// "Not usable yet" is not "broken". HASHI reports status "starting" while a
// newly created Agent boots (1-2 minutes in the normal case) and only turns to
// "failed" with a reason once that wait is genuinely over, so the registry must
// keep those two apart instead of folding both into "needs attention".
const STARTING_STATUSES = new Set(['starting', 'booting', 'activating']);

export function agentRegistryStatus(agent) {
  if (!agent?.isActive) return 'inactive';
  const status = String(agent.status || '').trim().toLowerCase();
  if (status === 'stopped') return 'stopped';
  if (STARTING_STATUSES.has(status)) return 'starting';
  if (status === 'failed') return 'degraded';
  return agent.online ? 'active' : 'degraded';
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
  { query = '', status = 'all', selected = [], expanded = false } = {},
) {
  const normalizedQuery = normalizeAgentRegistryQuery(query);
  const selectedIds = new Set(selected);
  const matching = [...(agents || [])]
    .filter((agent) => {
      const agentStatus = agentRegistryStatus(agent);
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
      const statusDelta = STATUS_RANK[agentRegistryStatus(left)] - STATUS_RANK[agentRegistryStatus(right)];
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
