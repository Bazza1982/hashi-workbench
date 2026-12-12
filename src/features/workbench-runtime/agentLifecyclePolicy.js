export const AGENT_LIFECYCLE_RECONCILE_TIMEOUT_MS = 330_000;
export const AGENT_LIFECYCLE_RECONCILE_INTERVAL_MS = 1_500;

function configuredActive(agent) {
  return (agent?.isActive ?? agent?.is_active ?? true) !== false;
}

function runtimeOnline(agent) {
  if (agent?.online === true) return true;
  const status = String(agent?.status || agent?.worker_phase || '').trim().toLowerCase();
  return ['online', 'running', 'ready', 'idle', 'busy'].includes(status);
}

export function agentLifecycleReached(agent, targetActive) {
  if (!agent || typeof agent !== 'object') return false;
  const active = configuredActive(agent);
  const online = runtimeOnline(agent);
  return targetActive ? active && online : !active && !online;
}

export function agentLifecycleResponseOutcome(response, payload = {}) {
  const lifecycleStatus = String(
    payload?.lifecycle?.status || payload?.lifecycle_status || payload?.status || '',
  ).trim().toLowerCase();
  const pending = response?.status === 202
    || payload?.pending === true
    || ['accepted', 'pending', 'queued', 'starting', 'stopping'].includes(lifecycleStatus)
    || payload?.outcome === 'unknown'
    || payload?.error_code === 'agent_lifecycle_outcome_unknown';
  if (pending) return 'pending';
  if (response?.ok && payload?.ok !== false) return 'succeeded';
  return 'failed';
}

function agentLifecycleFailure(agent) {
  const status = String(agent?.status || agent?.lifecycle?.status || '').trim().toLowerCase();
  if (!['failed', 'error'].includes(status)) return null;
  const reason = String(agent?.status_reason || agent?.lifecycle?.reason || status).trim();
  return Object.assign(new Error(reason || 'agent_lifecycle_failed'), {
    code: 'agent_lifecycle_failed',
  });
}

export function agentLifecycleFor(lifecycle, agentId) {
  if (!agentId) return null;
  if (lifecycle instanceof Map) return lifecycle.get(agentId) || null;
  // Back-compat for any caller still passing a single-entry object.
  if (lifecycle && lifecycle.agentId === agentId) return lifecycle;
  return null;
}

export function agentLifecyclePendingText(lifecycle, text = {}) {
  if (!lifecycle?.pending) return '';
  if (lifecycle.targetActive === true) return text.lifecycleStarting || text.lifecycleChanging || '';
  if (lifecycle.targetActive === false) return text.lifecycleStopping || text.lifecycleChanging || '';
  return text.lifecycleChanging || '';
}

export async function reconcileAgentLifecycle({
  agentId,
  targetActive,
  fetchConfig,
  isCurrent = () => true,
  wait = (duration) => new Promise((resolve) => setTimeout(resolve, duration)),
  now = () => Date.now(),
  timeoutMs = AGENT_LIFECYCLE_RECONCILE_TIMEOUT_MS,
  intervalMs = AGENT_LIFECYCLE_RECONCILE_INTERVAL_MS,
}) {
  const startedAt = now();
  let attempts = 0;
  let lastError = null;

  while (now() - startedAt <= timeoutMs) {
    if (!isCurrent()) return { status: 'cancelled', attempts, agent: null, lastError };
    try {
      const config = await fetchConfig();
      attempts += 1;
      if (!isCurrent()) return { status: 'cancelled', attempts, agent: null, lastError };
      const agent = (config?.agents || []).find((candidate) => candidate.id === agentId);
      if (agentLifecycleReached(agent, targetActive)) {
        return { status: 'succeeded', attempts, agent, config, lastError: null };
      }
      const failure = agentLifecycleFailure(agent);
      if (failure) {
        return { status: 'failed', attempts, agent, config, lastError: failure };
      }
    } catch (error) {
      attempts += 1;
      lastError = error;
    }

    const remaining = timeoutMs - (now() - startedAt);
    if (remaining <= 0) break;
    await wait(Math.min(intervalMs, remaining));
  }

  return { status: 'unknown', attempts, agent: null, lastError };
}
