function cleanPath(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function insightAgentDisplayName(agent = {}, overviewAgent = {}) {
  return cleanText(agent.displayName)
    || cleanText(agent.display_name)
    || cleanText(overviewAgent.displayName)
    || cleanText(overviewAgent.display_name)
    || cleanText(agent.name)
    || cleanText(agent.id)
    || cleanText(overviewAgent.name)
    || cleanText(overviewAgent.id);
}

function numericRevision(value) {
  const revision = Number(value);
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
}

function stateSlots(value) {
  return Array.isArray(value?.slots) ? value.slots : null;
}

/** Prefer the newest revision supplied by HASHI, then the legacy overview.
 * Both are HASHI facts already supplied to Workbench; this does not inspect
 * the filesystem or create a second workspace owner.
 *
 * Returns every configured, non-empty workzone as an ordered list. The main
 * slot is promoted first while the remaining slots keep their instance order.
 */
export function resolveAgentWorkzone(agent = {}, overviewWorkzone = null) {
  const registryState = agent?.workzone_state;
  const registrySlots = stateSlots(registryState);
  const overviewSlots = stateSlots(overviewWorkzone);
  const useOverview = overviewSlots !== null && (
    registrySlots === null
    || numericRevision(overviewWorkzone?.revision) > numericRevision(registryState?.revision)
  );
  const selectedSlots = useOverview ? overviewSlots : registrySlots;
  if (selectedSlots !== null) {
    const slots = selectedSlots.filter(slot => cleanPath(slot?.path));
    const ordered = [
      ...slots.filter(slot => (slot?.slot_id || slot?.slot) === 'main'),
      ...slots.filter(slot => (slot?.slot_id || slot?.slot) !== 'main'),
    ];
    return ordered.map((slot) => {
      const slotId = slot.slot_id || slot.slot || '';
      return {
        slot_id: slotId,
        path: cleanPath(slot.path),
        explicit: true,
        isMain: slotId === 'main',
        ...(slot.enabled === false ? { enabled: false } : {}),
        ...(slot.available === false ? { available: false } : {}),
        pathKind: slot.path_kind || null,
        executionPlatform: slot.execution_platform || null,
      };
    });
  }

  const overviewPath = cleanPath(overviewWorkzone?.path);
  if (!overviewPath) return [];
  return [{
    slot_id: 'main',
    path: overviewPath,
    explicit: overviewWorkzone?.mode === 'explicit' || overviewWorkzone?.active === true,
    isMain: true,
    pathKind: overviewWorkzone?.path_kind || null,
    executionPlatform: overviewWorkzone?.execution_platform || null,
  }];
}

export function insightsTranscriptRevision(state = {}) {
  const current = state && typeof state === 'object' ? state : {};
  const messages = Array.isArray(current.messages) ? current.messages : [];
  const committed = messages.filter(message => message
    && message.activityTransient !== true && message.optimistic !== true);
  const latest = committed[committed.length - 1] || {};
  const identity = cleanText(latest.messageRef)
    || cleanText(latest.message_ref)
    || cleanText(latest.requestId)
    || cleanText(latest.request_id)
    || cleanText(latest.timestamp);
  return [
    cleanText(current.sessionId) || cleanText(current.session_id),
    String(current.contextGeneration ?? current.context_generation ?? ''),
    String(committed.length),
    identity,
  ].join(':');
}

export function insightMissingText(insight, failed, ui = {}) {
  if (failed || insight) return ui.insightsUnavailableValue;
  return ui.insightsLoading;
}
