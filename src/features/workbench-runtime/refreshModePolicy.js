export const REFRESH_MODE_NORMAL = 'normal';
export const REFRESH_MODE_POWER = 'power';
export const REFRESH_MODE_HIGH = 'high';

export const REFRESH_MODE_IDS = Object.freeze([
  REFRESH_MODE_NORMAL,
  REFRESH_MODE_POWER,
  REFRESH_MODE_HIGH,
]);

export const DEFAULT_REFRESH_MODE = REFRESH_MODE_NORMAL;

const MODE_TIMINGS = Object.freeze({
  [REFRESH_MODE_NORMAL]: Object.freeze({
    runtimePollMs: 60_000,
    unreadRemotePollMs: 120_000,
    rosterPollMs: 300_000,
    transcriptSchedulerMs: 2_000,
    transcriptFocusedMs: 2_000,
    transcriptBackgroundMs: 300_000,
    conversationPreviewPollMs: 5_000,
    conversationPreviewPendingMs: 1_000,
    activitySchedulerMs: 1_500,
    answerSchedulerMs: 350,
    activityEmptyMs: 3_000,
    activityFocusedEmptyMs: 3_000,
    activityCapMs: 12_000,
    questionIdleMs: 60_000,
    insightsPollMs: 120_000,
    rebootDiscoveryMs: 120_000,
    telemetrySummaryMs: 120_000,
    telemetryFlushMs: 15_000,
  }),
  [REFRESH_MODE_POWER]: Object.freeze({
    runtimePollMs: 180_000,
    unreadRemotePollMs: 240_000,
    rosterPollMs: 300_000,
    transcriptSchedulerMs: 5_000,
    transcriptFocusedMs: 5_000,
    transcriptBackgroundMs: 120_000,
    conversationPreviewPollMs: 15_000,
    conversationPreviewPendingMs: 3_000,
    activitySchedulerMs: 5_000,
    answerSchedulerMs: 1_000,
    activityEmptyMs: 10_000,
    activityFocusedEmptyMs: 10_000,
    activityCapMs: 30_000,
    questionIdleMs: 120_000,
    insightsPollMs: 180_000,
    rebootDiscoveryMs: 180_000,
    telemetrySummaryMs: 180_000,
    telemetryFlushMs: 30_000,
  }),
  [REFRESH_MODE_HIGH]: Object.freeze({
    runtimePollMs: 15_000,
    unreadRemotePollMs: 30_000,
    rosterPollMs: 60_000,
    transcriptSchedulerMs: 1_000,
    transcriptFocusedMs: 1_000,
    transcriptBackgroundMs: 60_000,
    conversationPreviewPollMs: 5_000,
    conversationPreviewPendingMs: 1_000,
    activitySchedulerMs: 500,
    answerSchedulerMs: 350,
    activityEmptyMs: 1_000,
    activityFocusedEmptyMs: 1_000,
    activityCapMs: 4_000,
    questionIdleMs: 30_000,
    insightsPollMs: 30_000,
    rebootDiscoveryMs: 30_000,
    telemetrySummaryMs: 30_000,
    telemetryFlushMs: 5_000,
  }),
});

const SSE_MODE_TIMINGS = Object.freeze({
  [REFRESH_MODE_NORMAL]: Object.freeze({
    transcriptSchedulerMs: 5_000,
    transcriptFocusedMs: 30_000,
    conversationPreviewPollMs: 30_000,
    conversationPreviewPendingMs: 3_000,
    activitySchedulerMs: 5_000,
    answerSchedulerMs: 2_000,
    questionIdleMs: 120_000,
    questionPendingMs: 15_000,
    questionWorkingCapMs: 30_000,
  }),
  [REFRESH_MODE_POWER]: Object.freeze({
    transcriptSchedulerMs: 15_000,
    transcriptFocusedMs: 120_000,
    conversationPreviewPollMs: 120_000,
    conversationPreviewPendingMs: 10_000,
    activitySchedulerMs: 15_000,
    answerSchedulerMs: 5_000,
    questionIdleMs: 300_000,
    questionPendingMs: 45_000,
    questionWorkingCapMs: 60_000,
  }),
  [REFRESH_MODE_HIGH]: Object.freeze({
    transcriptSchedulerMs: 3_000,
    transcriptFocusedMs: 10_000,
    conversationPreviewPollMs: 15_000,
    conversationPreviewPendingMs: 2_000,
    activitySchedulerMs: 2_000,
    answerSchedulerMs: 1_000,
    questionIdleMs: 60_000,
    questionPendingMs: 8_000,
    questionWorkingCapMs: 15_000,
  }),
});

export function normalizeRefreshMode(value) {
  const candidate = String(value || '').trim().toLowerCase();
  return REFRESH_MODE_IDS.includes(candidate) ? candidate : DEFAULT_REFRESH_MODE;
}

export function refreshModeTiming(mode) {
  return MODE_TIMINGS[normalizeRefreshMode(mode)];
}

export function refreshModeSseTiming(mode) {
  return SSE_MODE_TIMINGS[normalizeRefreshMode(mode)];
}

export function refreshModeRuntimePollInterval(mode) {
  return refreshModeTiming(mode).runtimePollMs;
}

export function refreshModeUnreadPollInterval(mode) {
  return refreshModeTiming(mode).unreadRemotePollMs;
}

export function refreshModeDirtyUnreadMergeDelay(mode) {
  if (normalizeRefreshMode(mode) === REFRESH_MODE_POWER) return 3_000;
  return normalizeRefreshMode(mode) === REFRESH_MODE_HIGH ? 250 : 1_000;
}

export function refreshModeRosterPollInterval(mode) {
  return refreshModeTiming(mode).rosterPollMs;
}

export function refreshModeTranscriptSchedulerInterval(mode, { sseConnected = false } = {}) {
  return sseConnected
    ? refreshModeSseTiming(mode).transcriptSchedulerMs
    : refreshModeTiming(mode).transcriptSchedulerMs;
}

export function refreshModeConversationPreviewInterval(mode, { sseConnected = false } = {}) {
  return sseConnected
    ? refreshModeSseTiming(mode).conversationPreviewPollMs
    : refreshModeTiming(mode).conversationPreviewPollMs;
}

export function refreshModeConversationPreviewPendingInterval(mode, { sseConnected = false } = {}) {
  return sseConnected
    ? refreshModeSseTiming(mode).conversationPreviewPendingMs
    : refreshModeTiming(mode).conversationPreviewPendingMs;
}

export function refreshModeActivitySchedulerInterval(mode, { sseConnected = false } = {}) {
  return sseConnected
    ? refreshModeSseTiming(mode).activitySchedulerMs
    : refreshModeTiming(mode).activitySchedulerMs;
}

export function refreshModeAnswerSchedulerInterval(mode, { sseConnected = false } = {}) {
  return sseConnected
    ? refreshModeSseTiming(mode).answerSchedulerMs
    : refreshModeTiming(mode).answerSchedulerMs;
}

export function refreshModeAnswerEmptyDelay(emptyCount, mode) {
  const cap = normalizeRefreshMode(mode) === REFRESH_MODE_POWER ? 8_000 : 4_000;
  return Math.min(cap, refreshModeActivityDelay(emptyCount, mode, { focused: true }));
}

export function refreshModeIdleTranscriptInterval(
  mode,
  { focused = false, emptyCount = 0, sseConnected = false } = {},
) {
  const timing = refreshModeTiming(mode);
  if (!focused) return timing.transcriptBackgroundMs;
  if (sseConnected) {
    // Push-driven updates arrive via /api/workbench/events (`hashi.session_change`);
    // this interval is purely a calm safety-net catch-up.
    return refreshModeSseTiming(mode).transcriptFocusedMs;
  }
  // Unknown new Runs need discovery too: quiet history cannot slow reception.
  // Coordination/display budgets remain separate; power mode retains its tradeoff.
  if (normalizeRefreshMode(mode) !== REFRESH_MODE_POWER) return timing.transcriptFocusedMs;
  const count = Math.max(0, Math.min(2, Number(emptyCount) || 0));
  return Math.min(timing.transcriptFocusedMs * 3, timing.transcriptFocusedMs * (2 ** count));
}

export function refreshModeBackgroundTranscriptEnabled(mode) {
  return normalizeRefreshMode(mode) !== REFRESH_MODE_POWER;
}

export function refreshModeQuestionIdleInterval(mode, { sseConnected = false } = {}) {
  return sseConnected
    ? refreshModeSseTiming(mode).questionIdleMs
    : refreshModeTiming(mode).questionIdleMs;
}

export function refreshModeQuestionPollInterval(
  mode,
  { working = false, pending = false, emptyCount = 0, sseConnected = false } = {},
) {
  const normalized = normalizeRefreshMode(mode);
  if (sseConnected) {
    const sse = refreshModeSseTiming(normalized);
    if (pending) return sse.questionPendingMs;
    if (!working) return sse.questionIdleMs;
    const count = Math.max(1, Math.min(4, Math.floor(Number(emptyCount) || 1)));
    return Math.min(sse.questionWorkingCapMs, 5_000 * (2 ** (count - 1)));
  }
  if (pending) return normalized === REFRESH_MODE_POWER ? 10_000 : 2_000;
  if (!working) return refreshModeQuestionIdleInterval(normalized);
  const count = Math.max(1, Math.min(4, Math.floor(Number(emptyCount) || 1)));
  const cap = normalized === REFRESH_MODE_HIGH
    ? 8_000
    : normalized === REFRESH_MODE_POWER ? 30_000 : 15_000;
  return Math.min(cap, 2_000 * (2 ** (count - 1)));
}

export function refreshModeIngressConfirmationInterval(mode, { pending = false } = {}) {
  if (!pending) return refreshModeQuestionIdleInterval(mode);
  if (normalizeRefreshMode(mode) === REFRESH_MODE_POWER) return 15_000;
  return normalizeRefreshMode(mode) === REFRESH_MODE_HIGH ? 2_000 : 5_000;
}

export function refreshModeInsightsPollInterval(mode) {
  return refreshModeTiming(mode).insightsPollMs;
}

export function refreshModeRebootDiscoveryInterval(mode) {
  return refreshModeTiming(mode).rebootDiscoveryMs;
}

export function refreshModeTelemetrySummaryInterval(mode) {
  return refreshModeTiming(mode).telemetrySummaryMs;
}

export function refreshModeTelemetryFlushDelay(mode) {
  return refreshModeTiming(mode).telemetryFlushMs;
}

export function refreshModeCallAvailabilityInterval(mode) {
  if (normalizeRefreshMode(mode) === REFRESH_MODE_POWER) return 300_000;
  return normalizeRefreshMode(mode) === REFRESH_MODE_HIGH ? 30_000 : 120_000;
}

export function refreshModeCallRouteInterval(mode) {
  if (normalizeRefreshMode(mode) === REFRESH_MODE_POWER) return 45_000;
  return normalizeRefreshMode(mode) === REFRESH_MODE_HIGH ? 2_500 : 5_000;
}

export function refreshModeCallRouteUnavailableInterval(mode) {
  return Math.max(60_000, refreshModeCallAvailabilityInterval(mode));
}

export function refreshModeActivityDelay(
  emptyCount,
  mode,
  { focused = false, working = false } = {},
) {
  const timing = refreshModeTiming(mode);
  const count = Math.max(1, Math.floor(Number(emptyCount) || 1));
  const base = focused || working ? timing.activityFocusedEmptyMs : timing.activityEmptyMs;
  const exponent = Math.max(0, Math.min(4, count - 1));
  return Math.min(timing.activityCapMs, base * (2 ** exponent));
}
