export function prioritizeAgentHydration(agents = [], preferredId = '') {
  return [...agents].sort((left, right) => {
    const leftPreferred = left?.id === preferredId ? 1 : 0;
    const rightPreferred = right?.id === preferredId ? 1 : 0;
    if (leftPreferred !== rightPreferred) return rightPreferred - leftPreferred;
    const leftActive = left?.is_active === true || left?.isActive === true ? 1 : 0;
    const rightActive = right?.is_active === true || right?.isActive === true ? 1 : 0;
    return rightActive - leftActive;
  });
}

export function layoutPresentsConversations(layout) {
  return layout === 'simple' || layout === 'telegram';
}

export function selectForegroundHydrationAgents(
  agents = [],
  { preferredId = '', presentedIds = [], selectedIds = [], layout = 'chat' } = {},
) {
  const active = (agents || []).filter((agent) => {
    if (!agent || agent.is_active === false || agent.isActive === false) return false;
    const status = String(agent.status || '').trim().toLowerCase();
    return !['inactive', 'stopped', 'deleted'].includes(status);
  });
  const activeIds = new Set(active.map((agent) => agent.id));
  const wanted = new Set();
  if (activeIds.has(preferredId)) wanted.add(preferredId);
  for (const id of presentedIds || []) {
    if (activeIds.has(id)) wanted.add(id);
  }
  if (layout === 'console') {
    for (const id of selectedIds || []) {
      if (activeIds.has(id)) wanted.add(id);
    }
  }
  if (!wanted.size) {
    const fallback = active.find((agent) => agent.online === true) || active[0];
    if (fallback?.id) wanted.add(fallback.id);
  }
  // Foreground the conversations the user is actually looking at so a manual
  // refresh applies their latest scope (context_generation) first; the stored
  // preferred agent follows, then the rest. The sort is stable, preserving the
  // preferred-first order produced by prioritizeAgentHydration.
  const presented = new Set(presentedIds || []);
  return prioritizeAgentHydration(active, preferredId)
    .filter((agent) => wanted.has(agent.id))
    .sort((left, right) => {
      const leftPresented = presented.has(left.id) ? 1 : 0;
      const rightPresented = presented.has(right.id) ? 1 : 0;
      return rightPresented - leftPresented;
    });
}

export async function mapWithConcurrency(items = [], concurrency = 1, task) {
  const values = [...items];
  if (!values.length) return [];
  const width = Math.max(1, Math.min(values.length, Math.floor(Number(concurrency)) || 1));
  const results = new Array(values.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (cursor < values.length) {
      const index = cursor++;
      results[index] = await task(values[index], index);
    }
  }));
  return results;
}
