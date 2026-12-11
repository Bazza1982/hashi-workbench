import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_REFRESH_MODE,
  REFRESH_MODE_HIGH,
  REFRESH_MODE_NORMAL,
  REFRESH_MODE_POWER,
  normalizeRefreshMode,
  refreshModeActivityDelay,
  refreshModeActivitySchedulerInterval,
  refreshModeAnswerEmptyDelay,
  refreshModeAnswerSchedulerInterval,
  refreshModeBackgroundTranscriptEnabled,
  refreshModeCallAvailabilityInterval,
  refreshModeCallRouteUnavailableInterval,
  refreshModeConversationPreviewInterval,
  refreshModeConversationPreviewPendingInterval,
  refreshModeDirtyUnreadMergeDelay,
  refreshModeIngressConfirmationInterval,
  refreshModeIdleTranscriptInterval,
  refreshModeInsightsPollInterval,
  refreshModeQuestionIdleInterval,
  refreshModeQuestionPollInterval,
  refreshModeRebootDiscoveryInterval,
  refreshModeRosterPollInterval,
  refreshModeRuntimePollInterval,
  refreshModeTelemetrySummaryInterval,
  refreshModeTranscriptSchedulerInterval,
  refreshModeUnreadPollInterval,
} from './refreshModePolicy.js';

test('refresh mode preferences normalize safely and default to normal', () => {
  assert.equal(DEFAULT_REFRESH_MODE, REFRESH_MODE_NORMAL);
  assert.equal(normalizeRefreshMode('power'), REFRESH_MODE_POWER);
  assert.equal(normalizeRefreshMode('HIGH'), REFRESH_MODE_HIGH);
  assert.equal(normalizeRefreshMode('unknown'), REFRESH_MODE_NORMAL);
});

test('mode coordination stays separate from focused message reception', () => {
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeRuntimePollInterval),
    [15_000, 60_000, 180_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeUnreadPollInterval),
    [30_000, 120_000, 240_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeRosterPollInterval),
    [60_000, 300_000, 300_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map((mode) => refreshModeIdleTranscriptInterval(mode, { focused: true })),
    [1_000, 2_000, 5_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeCallAvailabilityInterval),
    [30_000, 120_000, 300_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeQuestionIdleInterval),
    [30_000, 60_000, 120_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeInsightsPollInterval),
    [30_000, 120_000, 180_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeRebootDiscoveryInterval),
    [30_000, 120_000, 180_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeConversationPreviewInterval),
    [5_000, 5_000, 15_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map(refreshModeConversationPreviewPendingInterval),
    [1_000, 1_000, 3_000],
  );
});

test('final-answer confirmation remains responsive while duplicate activity work follows mode', () => {
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeAnswerSchedulerInterval),
    [350, 350, 1_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeActivitySchedulerInterval),
    [500, 1_500, 5_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeTranscriptSchedulerInterval),
    [1_000, 2_000, 5_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER].map(refreshModeDirtyUnreadMergeDelay),
    [250, 1_000, 3_000],
  );
  assert.equal(refreshModeBackgroundTranscriptEnabled(REFRESH_MODE_POWER), false);
  assert.equal(refreshModeBackgroundTranscriptEnabled(REFRESH_MODE_NORMAL), true);
});

test('empty fallbacks back off without changing active message correctness', () => {
  assert.equal(refreshModeActivityDelay(1, REFRESH_MODE_HIGH, { focused: true }), 1_000);
  assert.equal(refreshModeActivityDelay(1, REFRESH_MODE_NORMAL, { focused: true }), 3_000);
  assert.equal(refreshModeActivityDelay(1, REFRESH_MODE_POWER, { focused: true }), 10_000);
  assert.equal(refreshModeAnswerEmptyDelay(100, REFRESH_MODE_NORMAL), 4_000);
  assert.equal(refreshModeAnswerEmptyDelay(100, REFRESH_MODE_POWER), 8_000);
});

test('idle coordination backs off while pending user decisions stay responsive', () => {
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map(mode => refreshModeIngressConfirmationInterval(mode, { pending: false })),
    [30_000, 60_000, 120_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map(mode => refreshModeIngressConfirmationInterval(mode, { pending: true })),
    [2_000, 5_000, 15_000],
  );
  assert.equal(refreshModeQuestionPollInterval(REFRESH_MODE_HIGH, {
    working: true, pending: false, emptyCount: 1,
  }), 2_000);
  assert.equal(refreshModeQuestionPollInterval(REFRESH_MODE_HIGH, {
    working: true, pending: false, emptyCount: 20,
  }), 8_000);
  assert.equal(refreshModeQuestionPollInterval(REFRESH_MODE_HIGH, {
    working: true, pending: true, emptyCount: 20,
  }), 2_000);
  assert.equal(refreshModeQuestionPollInterval(REFRESH_MODE_NORMAL, {
    working: false, pending: false, emptyCount: 0,
  }), 60_000);
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map(refreshModeCallRouteUnavailableInterval),
    [60_000, 120_000, 300_000],
  );
});

test('display coordination budgets stay bounded independently of focused message reception', () => {
  const requestRate = (mode) => (
    3 * 60_000 / refreshModeRuntimePollInterval(mode)
    + 60_000 / refreshModeUnreadPollInterval(mode)
    + 60_000 / refreshModeRosterPollInterval(mode)
    + 60_000 / refreshModeCallAvailabilityInterval(mode)
    + 60_000 / refreshModeQuestionIdleInterval(mode)
    + 60_000 / refreshModeInsightsPollInterval(mode)
    + 60_000 / refreshModeRebootDiscoveryInterval(mode)
    + 60_000 / refreshModeTelemetrySummaryInterval(mode)
  );
  // One displayed conversation gets bounded reception even after many empty reads.
  for (const emptyCount of [0, 1, 2, 100]) {
    assert.equal(refreshModeIdleTranscriptInterval(REFRESH_MODE_HIGH,{focused:true,emptyCount}),1000);
    assert.equal(refreshModeIdleTranscriptInterval(REFRESH_MODE_NORMAL,{focused:true,emptyCount}),2000);
  }
  assert.equal(refreshModeIdleTranscriptInterval(REFRESH_MODE_POWER,{focused:true,emptyCount:100}),15000);
  assert.equal(refreshModeIdleTranscriptInterval(REFRESH_MODE_NORMAL,{focused:false,emptyCount:100}),300000);
  assert.ok(requestRate(REFRESH_MODE_HIGH) <= 30);
  assert.ok(requestRate(REFRESH_MODE_NORMAL) <= 12);
  assert.ok(requestRate(REFRESH_MODE_POWER) <= 4);
});

test('SSE push mode relaxes safety-net polling across all modes and fixes power pending-question spin', () => {
  // Without SSE, power mode no longer hardcodes a 2s pending-question spin.
  assert.equal(
    refreshModeQuestionPollInterval(REFRESH_MODE_POWER, { working: true, pending: true, emptyCount: 0 }),
    10_000,
  );
  // With SSE push connected, blind polling backs off cleanly to safety-net intervals.
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map((mode) => refreshModeIdleTranscriptInterval(mode, { focused: true, sseConnected: true })),
    [10_000, 30_000, 120_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map((mode) => refreshModeConversationPreviewInterval(mode, { sseConnected: true })),
    [15_000, 30_000, 120_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map((mode) => refreshModeQuestionPollInterval(mode, { working: true, pending: true, sseConnected: true })),
    [8_000, 15_000, 45_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map((mode) => refreshModeActivitySchedulerInterval(mode, { sseConnected: true })),
    [2_000, 5_000, 15_000],
  );
  assert.deepEqual(
    [REFRESH_MODE_HIGH, REFRESH_MODE_NORMAL, REFRESH_MODE_POWER]
      .map((mode) => refreshModeAnswerSchedulerInterval(mode, { sseConnected: true })),
    [1_000, 2_000, 5_000],
  );
});
