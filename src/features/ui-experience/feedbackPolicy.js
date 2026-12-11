const FEEDBACK_PHASES = new Set(['complete', 'failed']);
const COALESCED_FEEDBACK_TYPES = new Set(['answer_complete']);

export function requestPhaseSnapshot(stateMap = {}) {
  const snapshot = {};
  for (const [agentId, state] of Object.entries(stateMap || {})) {
    for (const [requestId, record] of Object.entries(state?.requestPresentations || {})) {
      snapshot[`${agentId}:${requestId}`] = {
        agentId,
        requestId,
        phase: record?.phase || 'running',
        feedbackEligible: record?.feedbackEligible === true,
      };
    }
  }
  return snapshot;
}

export function requestFeedbackEvents(previous, current) {
  if (!previous) return [];
  const events = [];
  for (const [key, record] of Object.entries(current || {})) {
    const prior = previous[key];
    // A terminal record discovered during transcript hydration is history, not
    // a new foreground event. Notify only after observing that request live.
    if (!prior || !prior.feedbackEligible || !record.feedbackEligible
        || !FEEDBACK_PHASES.has(record.phase) || FEEDBACK_PHASES.has(prior.phase)
        || prior.phase === record.phase) continue;
    events.push({
      id: `${key}:${record.phase}`,
      type: record.phase === 'failed' ? 'request_failed' : 'answer_complete',
      agentId: record.agentId,
      requestId: record.requestId,
    });
  }
  return events;
}

export function mergeFeedbackBanner(current = [], banner, limit = 3) {
  if (!banner?.id) return current;
  const coalesceAgent = banner.agentId && COALESCED_FEEDBACK_TYPES.has(banner.type);
  const next = current.filter((item) => item.id !== banner.id
    && !(coalesceAgent && item.agentId === banner.agentId && COALESCED_FEEDBACK_TYPES.has(item.type)));
  return [...next, banner].slice(-Math.max(1, Number(limit) || 3));
}

export function clearedUnreadAgentIds(previous = {}, current = {}) {
  if (!previous) return [];
  return Object.keys(previous).filter((agentId) => Number(previous[agentId]?.count) > 0
    && Number(current?.[agentId]?.count) <= 0);
}

export function feedbackPresentation(event, {
  visibility = 'visible',
  view = 'telegram',
  activeAgentId = null,
} = {}) {
  if (!event) return { sound: false, banner: false, system: false };
  if (visibility !== 'visible') return { sound: false, banner: false, system: visibility === 'hidden' };
  const currentConversation = view === 'telegram' && event.agentId === activeAgentId;
  return { sound: true, banner: !currentConversation, system: false };
}
