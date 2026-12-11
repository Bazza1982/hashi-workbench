const PENDING_LIFECYCLE_STATUSES = new Set([
  'accepted',
  'pending',
  'queued',
  'starting',
  'stopping',
]);

export function agentLifecycleStatus(payload) {
  return String(
    payload?.lifecycle?.status
      || payload?.lifecycle_status
      || payload?.status
      || '',
  ).trim().toLowerCase();
}

export function agentLifecycleResponsePending(httpStatus, payload) {
  return Number(httpStatus) === 202
    || payload?.pending === true
    || PENDING_LIFECYCLE_STATUSES.has(agentLifecycleStatus(payload));
}

export function agentLifecycleReached(agent, targetActive) {
  if (!agent || typeof agent !== 'object') return false;
  const configuredActive = (agent.isActive ?? agent.is_active ?? true) !== false;
  const status = String(agent.status || agent.worker_phase || '').trim().toLowerCase();
  const online = agent.online === true
    || ['online', 'running', 'ready', 'idle', 'busy'].includes(status);
  return targetActive ? configuredActive && online : !configuredActive && !online;
}
