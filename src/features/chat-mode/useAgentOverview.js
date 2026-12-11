import { useEffect, useRef, useState } from 'react';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { startVisibleTaskPolling } from '../workbench-runtime/visiblePolling.js';
import { refreshModeInsightsPollInterval } from '../workbench-runtime/refreshModePolicy.js';
import { retainEqualJson } from '../workbench-runtime/stableValuePolicy.js';

const FIELDS = Object.freeze({
  core: ['agent', 'workzone', 'usage', 'system_prompts', 'parked_topics', 'refreshed_at'],
  status: ['hashi_status'],
  jobs: ['jobs'],
});

// Cache lifetime belongs to this mounted panel, never to another login or page.
// A connection change clears it; Agent switches retain at most 24 read snapshots.
export function useAgentOverview({ agentId, connectionId, connectionScope, refreshMode, refreshSignal, refreshVersion }) {
  const connection = JSON.stringify([connectionId || '', connectionScope || '']);
  const scope = JSON.stringify([connection, agentId]);
  const cacheRef = useRef({ connection, agents: new Map() });
  if (cacheRef.current.connection !== connection) cacheRef.current = { connection, agents: new Map() };
  const currentInputs = useRef(null);
  currentInputs.current = { connection, scope, refreshMode, refreshSignal, refreshVersion };
  const [snapshot, setSnapshot] = useState({ scope: '', insight: null, failed: false });
  const cached = cacheRef.current.agents.get(agentId) || null;

  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    const cache = cacheRef.current;
    const failures = new Set();
    let coreDenied = false;
    const relevant = () => active && currentInputs.current.scope === scope && cacheRef.current === cache;
    const dropSection = (section) => {
      const previous = cache.agents.get(agentId);
      if (!previous) return;
      const visible = { ...previous };
      FIELDS[section].forEach(key => delete visible[key]);
      cache.agents.set(agentId, visible);
    };
    const publish = (section, payload) => {
      if (!relevant()) return;
      if (coreDenied && section !== 'core') return;
      if (section === 'core') coreDenied = false;
      failures.delete(section);
      const previous = cache.agents.get(agentId) || null;
      const patch = Object.fromEntries(FIELDS[section].filter(key => Object.hasOwn(payload, key)).map(key => [key, payload[key]]));
      const insight = retainEqualJson(previous, { ...previous, ...patch });
      cache.agents.delete(agentId);
      cache.agents.set(agentId, insight);
      while (cache.agents.size > 24) cache.agents.delete(cache.agents.keys().next().value);
      setSnapshot({ scope, insight, failed: failures.size > 0 });
    };
    const load = section => async () => {
      try {
        const response = await fetch(
          `/api/agents/${encodeURIComponent(agentId)}/overview?section=${section}`,
          { cache: 'no-store', signal: abort.signal,
            ...(connectionId && connectionScope ? { headers: {
              'X-Workbench-Connection-Id': connectionId,
              'X-Workbench-Connection-Scope': fingerprintText(String(connectionScope).trim()),
            } } : {}) },
        );
        if (!response.ok) {
          if (relevant() && [401, 403].includes(response.status)) {
            if (response.status === 401) {
              cache.agents.clear();
              coreDenied = true;
            } else {
              // 403 on any section only drops that section; status/jobs stay independent of core.
              dropSection(section);
            }
          } else if (relevant() && section === 'status') {
            // A failed status read must not keep a stale healthy/idle result
            // that could be mistaken for current status.
            dropSection('status');
          }
          throw new Error(`agent overview ${response.status}`);
        }
        const payload = await response.json();
        if (!payload?.overview || typeof payload.overview !== 'object'
            || (section === 'status' && !payload.overview.hashi_status)
            || (section === 'jobs' && !payload.overview.jobs)) throw new Error('Agent overview section missing');
        publish(section, payload.overview);
      } catch {
        if (relevant()) {
          // fetch rejection, invalid JSON and invalid payloads all land here;
          // a failed status read must drop the stale healthy/idle snapshot the
          // same way the HTTP-failure path does.
          if (section === 'status') dropSection('status');
          failures.add(section);
          setSnapshot({ scope, insight: cache.agents.get(agentId) || null, failed: true });
        }
      }
    };
    const stops = Object.keys(FIELDS).map(section => startVisibleTaskPolling(
      load(section), refreshModeInsightsPollInterval(refreshMode),
    ));
    return () => {
      active = false;
      const next = currentInputs.current;
      const reason = next.connection !== connection ? 'connection_changed'
        : next.scope !== scope ? 'agent_changed'
          : next.refreshMode !== refreshMode ? 'refresh_mode_changed'
            : next.refreshVersion !== refreshVersion ? 'manual_refresh'
              : next.refreshSignal !== refreshSignal ? 'transcript_changed' : 'panel_closed';
      abort.abort(Object.assign(new Error('agent_overview_cancelled'), { name: 'AbortError', overviewReason: reason }));
      stops.forEach(stop => stop());
    };
  }, [agentId, connection, connectionId, connectionScope, refreshMode, refreshSignal, refreshVersion, scope]);

  return snapshot.scope === scope
    ? { insight: snapshot.insight, failed: snapshot.failed }
    : { insight: cached, failed: false };
}
