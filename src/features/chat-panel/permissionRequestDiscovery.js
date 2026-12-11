/**
 * Discover pending permission requests for one session by following the
 * server `before` cursor. A first-page failure propagates so the caller can
 * keep its previously loaded requests; a later page error or the pagination
 * bound stops the walk and returns the requests already read.
 */
export async function readPendingRequests(agentId, sessionId, contextGeneration, headers, signal) {
  const requests = new Map();
  const seen = new Set();
  let before = null;
  let partial = false;
  let firstPage = true;
  do {
    let result;
    try {
      const query = new URLSearchParams({ agent_id: agentId, context_generation: String(contextGeneration),
        ...(before ? { before } : {}) });
      const response = await fetch('/api/permission-requests/' + encodeURIComponent(sessionId) + '?' + query,
        { headers, signal, cache: 'no-store' });
      result = await response.json();
      if (!response.ok || result.ok !== true || !Array.isArray(result.requests)) throw new Error('unavailable');
    } catch (error) {
      if (error.name === 'AbortError' || signal?.aborted) throw error;
      if (firstPage) throw error;
      partial = true;
      break;
    }
    firstPage = false;
    if (result.session_id !== undefined && (result.session_id !== sessionId
        || result.agent_id !== agentId || result.context_generation !== contextGeneration)) throw new Error('stale');
    for (const item of result.requests) {
      if (!item || !/^[a-f0-9]{32}$/.test(item.request_id)
          || !Number.isSafeInteger(item.revision) || item.revision < 1
          || !Number.isFinite(item.expires_at) || item.expires_at * 1000 <= Date.now()) continue;
      const previous = requests.get(item.request_id);
      if (previous && previous.revision !== item.revision) throw new Error('stale');
      requests.set(item.request_id, item);
    }
    before = result.next_before;
    if (before !== null && before !== undefined) {
      if (typeof before !== 'string' || !before || seen.has(before) || seen.size >= 25) {
        partial = true;
        break;
      }
      seen.add(before);
    }
  } while (before);
  return { requests: [...requests.values()], partial };
}
