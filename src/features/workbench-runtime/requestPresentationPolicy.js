import { appendRequestActivityEvents, latestRequestActivitySequence, requestActivityCaughtUp } from '../chat-panel/requestActivityPresentation.js';
import { isHashiSystemReceipt, requestAwaitsVoiceConfirmation } from '../chat-panel/messagePolicy.js';
import { normalizeChatRequestId } from '../chat-panel/chatRequestPolicy.js';
import { reconcilePresentationEchoes } from './transcriptStatePolicy.js';

const ENDED = new Set(['complete', 'failed', 'cancelled']);
const RUN_TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'stopped', 'superseded']);
const HISTORICAL_ACTIVITY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_REQUEST_ACTIVITY_REPLAYS = 6;
export const REQUEST_ACTIVITY_FAILURE_WARNING_THRESHOLD = 4;

export function requestActivityRetryDelay(failureCount) {
  const exponent = Math.max(0, Math.min(3, Math.floor(Number(failureCount) || 1) - 1));
  return Math.min(5_000, 750 * (2 ** exponent));
}
const ACTIVITY_ABANDONED_RETRY_MS = 24 * 60 * 60 * 1000;
/** How one failed activity read should change the poller's plan. A 404 is not
 *  a flaky read: the server does not know this request id, so every retry is
 *  guaranteed to fail — the observed phone kept asking a dead request every few
 *  seconds forever. Such a record is set aside (never asked again, and never
 *  claimed as ended) instead of backing off for the life of the view. */
export function activityFailurePlan(status = 0, previousMisses = 0) {
  if (status === 404) {
    return { misses: REQUEST_ACTIVITY_FAILURE_WARNING_THRESHOLD,
      retryAfterMs: ACTIVITY_ABANDONED_RETRY_MS, warn: true, unavailable: true };
  }
  const misses = Math.max(0, Math.floor(Number(previousMisses) || 0)) + 1;
  return { misses, retryAfterMs: requestActivityRetryDelay(misses),
    warn: misses >= REQUEST_ACTIVITY_FAILURE_WARNING_THRESHOLD,
    unavailable: [501, 403].includes(status) };
}
const OUT_OF_BAND_REPLY_CHANNELS = new Set(['notification', 'hchat-reply']);

function channelNames(message = {}) {
  return [message.activityChannel, message.channel, message.presentationChannel,
    message.presentation_channel]
    .map(value => String(value || '').trim().toLowerCase()).filter(Boolean);
}
/** HASHI promises another message only when it published one: the Run discovery
 *  row carries that final Message (`final_message_id`) and the store fallback
 *  sends `expects_final`. Reading `expects_final` alone missed every transcript
 *  row, so a Run that ends silently — Shadow inbox delivery, out-of-band reply —
 *  waited for a final that was never going to exist. */
export function expectsFinal(identity = {}) {
  if (identity.expects_final === true || identity.expects_final === false) return identity.expects_final;
  return Object.prototype.hasOwnProperty.call(identity, 'final_message_id')
    ? Boolean(identity.final_message_id) : null;
}
// Request activity renders public progress with `role: 'assistant'` too
// (`kind: 'stream'`): it reports work, it is not the answer.
function isProgressLine(message = {}) {
  return message.kind === 'stream' || message.activityTransient === true
    || Boolean(message.activityRequestId);
}
/** Only a real visible answer ends a wait. HASHI's own receipts
 *  (`kind: system-receipt`) are not answers; another request's message — a late
 *  final included — answers that request, not this one; and an unattributed
 *  message may answer only through the relay channels, which is how a Shadow or
 *  notified reply arrives (no request scope at all). A later question owns
 *  whatever follows it. */
function isAnswerFor(message = {}, requestId) {
  if (isHashiSystemReceipt(message) || isProgressLine(message)) return false;
  if (message.hidden === true || message.presentationEnabled === false) return false;
  const owner = String(message.requestId || '').trim();
  const relayed = channelNames(message).some(channel => OUT_OF_BAND_REPLY_CHANNELS.has(channel));
  if (!owner) return relayed;
  return owner === requestId && (message.role === 'assistant' || relayed);
}
export function requestAnsweredOutOfBand(messages = [], requestId) {
  const asked = messages.findLastIndex(message => message?.requestId === requestId
    && message.role === 'user');
  if (asked < 0) return false;
  for (const message of messages.slice(asked + 1)) {
    if (message?.role === 'user') break;
    if (isAnswerFor(message, requestId)) return true;
  }
  return false;
}
export function finalForRequest(message, requestId) {
  return message.requestId === requestId && (message.kind === 'final' || message.channel === 'final');
}
/** One merge settles a Run for both entries that hear about its end — the
 *  activity poll and the session snapshot — because they arrive in either order
 *  and describe the same Run. A promise HASHI states later lifts a settlement
 *  made only for want of evidence; a rendered final or a relayed reply is
 *  evidence of its own and settles the Run for good. A failed or cancelled Run
 *  stays failed or cancelled however the promise reads. */
function settledTerminalPhase(current, requestId, messages, finalExpected) {
  if (current === 'failed' || current === 'cancelled') return current;
  const visible = Array.isArray(messages) ? messages : [];
  if (visible.some(message => finalForRequest(message, requestId))
      || requestAnsweredOutOfBand(visible, requestId)) return 'complete';
  return finalExpected === true ? 'awaiting_final' : 'complete';
}
export function transcriptScope(payload = {}) {
  return { sessionId: typeof payload.session_id === 'string' ? payload.session_id : null,
    contextGeneration: Number.isSafeInteger(payload.context_generation) ? payload.context_generation : null,
    transcriptGeneration: payload.transcript_generation || null };
}

export function requestSnapshotFingerprint(payload = {}) {
  if (!Array.isArray(payload.requests)) return null;
  const runs = payload.requests.map(run => [
    run.request_id, run.run_id, run.state, run.session_id, run.context_generation,
    run.started_at, run.completed_at, run.expects_final,
  ]);
  runs.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return JSON.stringify([
    payload.session_id, payload.context_generation, payload.request_discovery_complete,
    payload.activity_replay_durable, payload.history_complete, runs,
  ]);
}

function requestTimestamp(value) {
  const numeric = typeof value === 'number' ? value : NaN;
  const timestamp = Number.isFinite(numeric)
    ? (numeric < 100_000_000_000 ? numeric * 1000 : numeric)
    : typeof value === 'string' && value.trim() ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) && timestamp >= 0 ? timestamp : null;
}
export function registerRequest(state = {}, identity = {}, { accepted = false, liveDiscovery = false } = {}) {
  const requestId = normalizeChatRequestId(identity.request_id || identity.requestId);
  if (!requestId || (state.sessionId && identity.session_id && state.sessionId !== identity.session_id)
      || (state.contextGeneration != null && identity.context_generation != null && state.contextGeneration !== identity.context_generation)) return state;
  const alreadyKnown = Boolean(state.requestPresentations?.[requestId]);
  const previous = state.requestPresentations?.[requestId] || {};
  const hasFinal = (state.messages || []).some(m => finalForRequest(m, requestId));
  // The promise HASHI made is sticky: once a row states it, no later row that
  // omits the hint may take it back.
  const finalExpected = expectsFinal(identity) ?? previous.finalExpected ?? null;
  let phase = previous.phase || 'running';
  if (hasFinal) phase = 'complete';
  else if (['failed', 'cancelled', 'interrupted', 'stopped', 'superseded'].includes(identity.state)) phase = identity.state === 'failed' ? 'failed' : 'cancelled';
  else if (identity.state === 'completed') phase = settledTerminalPhase(phase, requestId, state.messages, finalExpected);
  const record = { ...previous, requestId, sessionId: identity.session_id || previous.sessionId || state.sessionId,
    contextGeneration: identity.context_generation ?? previous.contextGeneration ?? state.contextGeneration,
    runId: identity.run_id || previous.runId, phase, sequence: previous.sequence || 0,
    startedAt: requestTimestamp(identity.started_at ?? identity.created_at) ?? previous.startedAt ?? null,
    completedAt: requestTimestamp(identity.completed_at) ?? previous.completedAt ?? null,
    finalExpected,
    activityComplete: previous.activityComplete || ['stopped', 'superseded'].includes(identity.state),
    executionTerminal: previous.executionTerminal || RUN_TERMINAL.has(identity.state),
    terminalObservedAt: previous.terminalObservedAt || (RUN_TERMINAL.has(identity.state) ? Date.now() : null),
    feedbackEligible: previous.feedbackEligible === true || accepted
      || (liveDiscovery && !alreadyKnown && !RUN_TERMINAL.has(identity.state)) };
  // The upload's 202 registers the Run before the transcript row syncs. Keep that
  // window on the record so the conversation stays quiet until the row lands or the
  // person confirms; an unrelated registration leaves the flag untouched.
  if (identity.voice_transcription_pending === false) delete record.voiceTranscriptionPending;
  else if (identity.voice_transcription_pending === true) record.voiceTranscriptionPending = true;
  const next = { ...state, requestIdentityUnavailable: false, requestPresentations: { ...state.requestPresentations, [requestId]: record } };
  if (accepted || !state.latestRequestId || (!state.requestPresentations?.[requestId] && !record.executionTerminal)) next.latestRequestId = requestId;
  if (!ENDED.has(phase) && !record.executionTerminal && (accepted || !state.activeRequestId)) {
    next.activeRequestId = requestId; next.isTyping = true; next.cancellingRequest = false;
  }
  return next;
}
export function reconcileTranscriptRequests(state, payload = {}, { liveDiscovery = false } = {}) {
  let next = state;
  const scope = transcriptScope(payload);
  if (scope.sessionId) next = { ...next, ...scope };
  // Discovery is usable only with the canonical Session returned by this read.
  if (scope.sessionId && Array.isArray(payload.requests)) {
    for (const run of payload.requests) {
      if (run.session_id !== scope.sessionId || run.context_generation !== scope.contextGeneration) continue;
      next = registerRequest(next, run, { liveDiscovery });
    }
  }
  const records = { ...next.requestPresentations };
  for (const [id, record] of Object.entries(records)) {
    if (next.messages.some(m => finalForRequest(m, id))) records[id] = { ...record, phase: 'complete' };
    // A reply already rendered out of band ends the wait; nothing else will.
    else if (record.phase === 'awaiting_final' && requestAnsweredOutOfBand(next.messages, id)) {
      records[id] = { ...record, phase: 'complete' };
    }
  }
  next = { ...next, requestPresentations: records,
    requestSnapshotFingerprint: Array.isArray(payload.requests)
      ? requestSnapshotFingerprint(payload) : next.requestSnapshotFingerprint ?? null,
    unreadReplayGap: next.unreadReplayGap || (payload.request_discovery_complete === false ? 'request_discovery_limit' : null),
    // Even a full transcript cannot prove durable replay of provider activity.
    unreadReplayComplete: payload.activity_replay_durable === true && payload.history_complete !== false ? true : undefined };
  const active = records[next.activeRequestId];
  if (active && (active.executionTerminal || ENDED.has(active.phase))) next = { ...next, activeRequestId: null, isTyping: false, cancellingRequest: false };
  return next;
}
/** A Run this conversation is still waiting on: the only thing whose activity
 *  can change while the user is idle. */
export function requestInFlight(state = {}) {
  if (state.isTyping === true) return true;
  return Object.values(state.requestPresentations || {})
    .some(record => record && !record.executionTerminal && !ENDED.has(record.phase));
}
/** Whether the `request_activity` scheduler has live work to wake up for.
 *  Activity polling watches a Run that is still running. With the SSE stream
 *  connected a finished Run's answer arrives on its own, so an idle phone was
 *  being woken every few seconds to read nothing — the scheduler stays off
 *  until a Run is in flight again, or until SSE is down and polling is the
 *  only path left. */
export function activitySchedulerNeeded(rows = [], { generating = false, sseConnected = false } = {}) {
  const live = generating === true || rows.some(({ state }) => requestInFlight(state));
  if (sseConnected && !live) return false;
  return rows.some(({ state, includeHistorical = true }) =>
    requestsToPoll(state, { includeHistorical }).length > 0);
}
export function requestsToPoll(state = {}, { includeHistorical = true } = {}) {
  const records = Object.values(state.requestPresentations || {});
  if (!records.some(record => !record.activityComplete && !record.activityUnavailable)) return [];
  const now = Date.now();
  const finals = new Map((state.messages || [])
    .filter(message => (message.kind === 'final' || message.channel === 'final') && message.requestId)
    .map(message => [message.requestId, message]));
  const priorityIds = new Set([state.activeRequestId, state.latestRequestId].filter(Boolean));
  const eligible = (record) => {
    const final = finals.get(record.requestId);
    const time = record.completedAt ?? requestTimestamp(final?.createdAt || final?.timestamp)
      ?? record.startedAt ?? null;
    if (record.executionTerminal || final) {
      if (!includeHistorical) return false;
      if (time !== null && (time > now + 5 * 60_000 || now - time > HISTORICAL_ACTIVITY_MAX_AGE_MS)) {
        return false;
      }
      // Missing source time is not permission to replay arbitrary retained
      // history forever. Only the current request may finish a cursor that the
      // user actually observed in this view.
      if (time === null && !priorityIds.has(record.requestId)) return false;
      return Boolean(final || record.feedbackEligible || record.sequence > 0)
        && (time !== null || (priorityIds.has(record.requestId)
          && (record.feedbackEligible === true || record.sequence > 0)));
    }
    return true;
  };
  const prioritized = [state.activeRequestId, state.latestRequestId]
    .filter((id, index, ids) => id && ids.indexOf(id) === index)
    .map(id => records.find(record => record.requestId === id))
    .filter(Boolean);
  const replayCandidates = [
    ...prioritized,
    ...records.filter(record => !priorityIds.has(record.requestId) && (
      !record.executionTerminal
      // Transcript-backed finals give terminal activity a stable insertion
      // point. Replaying these records restores public commentary after a
      // reload without appending stale progress at the live edge.
      || (includeHistorical && finals.has(record.requestId))
    )),
  ];
  // Terminal requests without a transcript final remain excluded: they have no
  // safe historical insertion point and would otherwise displace current output.
  return replayCandidates
    .filter(record => !record.activityComplete && !record.activityUnavailable && eligible(record))
    .slice(0, MAX_REQUEST_ACTIVITY_REPLAYS);
}
export function applyActivityPayload(state, requestId, payload, now = Date.now()) {
  const record = state.requestPresentations?.[requestId];
  if (!record || payload?.ok !== true || normalizeChatRequestId(payload.request_id) !== requestId) return state;
  if ((state.sessionId && payload.session_id && state.sessionId !== payload.session_id)
      || (record.sessionId && payload.session_id && record.sessionId !== payload.session_id)
      || (record.contextGeneration != null && payload.context_generation != null && record.contextGeneration !== payload.context_generation)) return state;
  const events = (Array.isArray(payload.events) ? payload.events : []).filter(e => !Number.isSafeInteger(e.sequence) || e.sequence > record.sequence);
  const sequence = latestRequestActivitySequence(events, record.sequence);
  const caught = requestActivityCaughtUp(payload, sequence);
  const messages = reconcilePresentationEchoes(appendRequestActivityEvents(state.messages || [], requestId, events, {
    ...payload,
    activity_observed_at: new Date(now).toISOString(),
  }));
  // The same promise the snapshot learns, so the two entries cannot disagree
  // about one Run whichever arrives first.
  const finalExpected = expectsFinal(payload) ?? record.finalExpected ?? null;
  let phase = record.phase;
  if (messages.some(m => finalForRequest(m, requestId))) phase = 'complete';
  else if (caught) {
    const terminal = payload.state === 'failed' ? 'failed'
      : ['cancelled', 'interrupted', 'stopped', 'superseded'].includes(payload.state) ? 'cancelled' : null;
    phase = terminal ?? settledTerminalPhase(phase, requestId, messages, finalExpected);
  }
  if (phase === 'awaiting_final' && requestAnsweredOutOfBand(messages, requestId)) phase = 'complete';
  const gap = payload.replay_complete === false || messages.some(m => m.bodyTruncated)
    || (events.length && Number(events[0].sequence) > record.sequence + 1);
  if (!events.length && !caught && !gap && payload.presentation_available !== false) return state;
  const projected = events.some(e => typeof e.presentation_enabled === 'boolean');
  const nextRecord = { ...record, phase, sequence, activityComplete: caught, finalExpected,
    executionTerminal: record.executionTerminal || caught,
    terminalObservedAt: record.terminalObservedAt || (caught ? now : null),
    publicContentReceived: record.publicContentReceived || messages.length > (state.messages || []).length,
    projectionUnavailable: payload.presentation_available === false || (payload.presentation_available !== true
      && (record.projectionUnavailable || (events.length > 0 && !projected))),
    replayGap: record.replayGap || Boolean(gap) };
  const next = { ...state, messages, requestPresentations: { ...state.requestPresentations, [requestId]: nextRecord },
    unreadReplayGap: state.unreadReplayGap || (gap ? 'activity_retention' : null) };
  if (state.activeRequestId === requestId && (caught || ENDED.has(phase))) {
    next.activeRequestId = null; next.isTyping = false; next.cancellingRequest = false;
  }
  return next;
}
export function activityRequiresTranscriptSnapshot(before = {}, after = {}, requestId = '') {
  const previous = before.requestPresentations?.[requestId];
  const current = after.requestPresentations?.[requestId];
  return Boolean(current?.activityComplete && !previous?.activityComplete
    && !(after.messages || []).some(message => finalForRequest(message, requestId)));
}
// The Run the conversation is presenting: the one being worked on, else the newest
// one accepted. Anything that decides per-conversation presentation from a request
// identity (the notice below, the Safe Voice gate) must read this one rule, so a
// notice about the newest turn can never be judged against another Run.
export function presentationRequestId(state = {}) {
  return state.activeRequestId || state.latestRequestId || null;
}

function requestOrderTime(record = {}) {
  const times = [
    requestTimestamp(record.completedAt ?? record.completed_at),
    requestTimestamp(record.startedAt ?? record.started_at ?? record.createdAt ?? record.created_at),
  ].filter(t => t !== null);
  return times.length ? Math.max(...times) : null;
}

function messageOrderTime(message = {}) {
  return requestTimestamp(message.createdAt ?? message.created_at ?? message.timestamp ?? message.ts);
}

function isVisibleConversationMessage(message = {}) {
  if (!message || (message.role !== 'user' && message.role !== 'assistant')) return false;
  if (isHashiSystemReceipt(message) || isProgressLine(message)) return false;
  if (message.hidden === true || message.presentationEnabled === false) return false;
  return true;
}

function isCancelledRequestSuperseded(state = {}, record = {}) {
  const recordTime = requestOrderTime(record);
  const allRecords = Object.values(state.requestPresentations || {});
  if (recordTime !== null && allRecords.some((other) => {
    if (!other || other.requestId === record.requestId || other.voiceTranscriptionPending === true) return false;
    const otherTime = requestOrderTime(other);
    return otherTime !== null && otherTime > recordTime;
  })) return true;

  const messages = Array.isArray(state.messages) ? state.messages : [];
  const lastRecordMessageIndex = messages.findLastIndex(
    m => m && (m.requestId === record.requestId || m.activityRequestId === record.requestId),
  );
  if (lastRecordMessageIndex >= 0) {
    return messages.slice(lastRecordMessageIndex + 1).some(
      m => isVisibleConversationMessage(m) && m.requestId !== record.requestId,
    );
  }
  if (recordTime !== null) {
    return messages.some((m) => {
      if (!isVisibleConversationMessage(m) || m.requestId === record.requestId) return false;
      const msgTime = messageOrderTime(m);
      return msgTime !== null && msgTime > recordTime;
    });
  }
  return false;
}

export function presentationNotice(state = {}, agent = {}, now = Date.now()) {
  const relevant = presentationRequestId(state);
  const requests = relevant ? [state.requestPresentations?.[relevant]].filter(Boolean) : Object.values(state.requestPresentations || {}).slice(0, 1);
  if (state.requestIdentityUnavailable) return '';
  // The phase already settles this: `awaiting_final` means HASHI promised a
  // final that has not rendered (see settledTerminalPhase), so a Run with no
  // final to publish — Shadow relay, out-of-band reply — never reaches here.
  // Reading the current backend instead would resurrect a settled request as
  // soon as the Agent's backend changed.
  const waitsForFinal = record => record.phase === 'awaiting_final';
  if (requests.some(r => waitsForFinal(r) && now - r.terminalObservedAt >= 10000)) return 'chatFinalSyncWarning';
  if (requests.some(r => r.activityUnavailable || r.projectionUnavailable)) return '';
  if (requests.some(waitsForFinal)) return 'chatAwaitingFinal';
  if (requests.some(r => r.phase === 'failed' && r.publicFailureReceived)) return '';
  if (requests.some(r => r.phase === 'failed'
      && r.failureCode === 'PROVIDER_AUTHENTICATION_FAILED')) {
    return 'chatProviderAuthenticationFailed';
  }
  if (requests.some(r => r.phase === 'failed')) return 'chatRequestFailed';
  // A transcript-pending Safe Voice Run is cancelled when the person keeps the
  // transcript as a draft. They never sent it, so "generation stopped" is noise.
  // Likewise, a stale cancelled Run superseded by a newer request or message
  // must not keep "generation stopped" stuck above the composer.
  if (requests.some(r => r.phase === 'cancelled'
      && !requestAwaitsVoiceConfirmation(state.messages, r.requestId)
      && !isCancelledRequestSuperseded(state, r))) return 'chatRequestCancelled';
  if (agent.is_generating && !state.activeRequestId) return '';
  if (state.isTyping && !requests.some(r => r.publicContentReceived)) {
    if (agent.presentation_status?.think === false && agent.presentation_status?.commentary === false) return 'chatProgressDisabled';
    return 'chatNoPublicProgress';
  }
  return '';
}
