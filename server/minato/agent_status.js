// Minato's local manifest must never wait for HASHI Agent presence.
export function createMinatoAgentStatus({
  source, getAgents, refresh, onChange = () => {}, onError = () => {},
  now = Date.now, refreshInterval = 15000,
}) {
  let current = null;

  function complete(record, success, error) {
    // A late result from a previously selected backend cannot change the
    // status of the new one or trigger a refresh for the wrong source.
    if (current !== record || String(source() || '') !== record.key) return;
    record.pending = false;
    record.healthy = success;
    if (error) {
      try { onError(error); } catch { /* Diagnostics are advisory. */ }
    }
    try { onChange(); } catch { /* Local manifest availability is independent. */ }
  }

  function read() {
    const key = String(source() || '');
    if (!current || current.key !== key) {
      current = { key, pending: false, healthy: false, lastAttempt: -Infinity };
    }
    const record = current;
    if (key && !record.pending && now() - record.lastAttempt >= refreshInterval) {
      record.lastAttempt = now();
      record.pending = true;
      Promise.resolve().then(refresh).then(
        () => complete(record, true, null),
        error => complete(record, false, error),
      );
    }
    // A refresh already in flight keeps the last settled result. Treating the
    // re-read window as unavailable flipped every verified Agent offline (and
    // raised the degraded warning) once per refresh interval.
    const unavailable = !key || !record.healthy;
    // No configured source is a normal standalone setup, not a failed service.
    const degraded = Boolean(key) && unavailable;
    const snapshot = getAgents();
    const agents = (Array.isArray(snapshot) ? snapshot : []).map(agent => unavailable
      ? { ...agent, online: false, status: agent.isActive === false || agent.is_active === false ? 'inactive' : 'offline' }
      : agent);
    return { agents, degraded };
  }

  return { read };
}
