import { isCommandInput, messagePreviewText, normalizeMessages } from '../chat-panel/messagePolicy.js';
import { normalizeInstant } from '../chat-panel/messageTimePolicy.js';
import { retainChatMessages } from './chatRetentionPolicy.js';
import { emitDebugUiEvent } from '../../uiObservability.js';
import { operationFailureDetails } from '../../../shared/operation_failure_contract.js';

export const TRANSCRIPT_FAILURE_WARNING_THRESHOLD = 3;
export const TRANSCRIPT_FOCUSED_POLL_MS = 1_000;
export const TRANSCRIPT_BACKGROUND_POLL_MS = 5_000;

function transcriptDiagnostic(event, details = {}) {
  try { emitDebugUiEvent(`transcript.${event}`, details); }
  catch { /* transcript correctness never depends on telemetry */ }
}

function messageIdentity(message = {}) {
  return {
    message_ref: message.messageRef || null,
    request_id: message.requestId || message.activityRequestId || null,
    logical_id: message.logicalId || message.logicalAnswerId || null,
    role: message.role || null,
    channel: message.channel || message.activityChannel || null,
    revision: Number.isFinite(message.revision) ? message.revision : null,
  };
}

export function transcriptOffset(value, fallback = 0) {
  const offset = Number(value);
  return value !== null && value !== undefined && value !== ''
    && Number.isSafeInteger(offset) && offset >= 0 ? offset : fallback;
}

export function transcriptSnapshotFingerprint(result = {}) {
  const payload = result.payload || {};
  const offset = transcriptOffset(result.offset ?? payload.offset, null);
  const rawMessageCursor = payload.message_cursor;
  const messageCursor = Number(rawMessageCursor);
  // Modern projections advance message_cursor for command/presentation changes
  // even when the transcript byte offset is unchanged. Older projections do
  // not provide that guarantee and therefore never take this fast path.
  if (offset === null || rawMessageCursor === null || rawMessageCursor === undefined || rawMessageCursor === ''
      || !Number.isSafeInteger(messageCursor) || messageCursor < 0) return null;
  return JSON.stringify([
    result.sessionId || payload.session_id || null,
    result.contextGeneration ?? payload.context_generation ?? null,
    result.transcriptGeneration || payload.transcript_generation || null,
    offset,
    messageCursor,
    payload.history_complete ?? null,
    payload.request_discovery_complete ?? null,
    payload.activity_replay_durable ?? null,
  ]);
}

export function transcriptDeltaNeedsSnapshot(response, state, offset, messageCursor) {
  return response.cursor_reset === true || transcriptOffset(response.offset, offset) < offset
    || (Number.isSafeInteger(messageCursor) && Number.isSafeInteger(response.message_cursor)
      && response.message_cursor < messageCursor)
    || (response.session_id && response.session_id !== state.sessionId)
    || (response.context_generation != null && response.context_generation !== state.contextGeneration)
    || Boolean(offset > 0 && state.transcriptGeneration && response.transcript_generation
      && response.transcript_generation !== state.transcriptGeneration);
}

// Preserve the legacy direct-call cadence for callers that have not adopted
// the selectable runtime mode yet. The controller always passes its mode.
export function transcriptPollInterval({ focused = false, working = false, mode = 'high' } = {}) {
  if (mode === 'power') return focused || working ? 4_000 : 45_000;
  if (mode === 'high') return focused || working ? TRANSCRIPT_FOCUSED_POLL_MS : TRANSCRIPT_BACKGROUND_POLL_MS;
  return focused || working ? 1_500 : 15_000;
}

export function resolveTranscriptRefreshTarget({
  agentId,
  pinnedScope = null,
  activeConnectionId = '',
  currentState = {},
  conversationStates = [],
} = {}) {
  const id = String(agentId || '').trim();
  if (!id) return null;
  if (!pinnedScope) return { agentId: id, state: currentState || {} };
  const connectionId = String(pinnedScope.connection_id || '').trim();
  const sessionId = String(pinnedScope.session_id || '').trim();
  const contextGeneration = Number(pinnedScope.context_generation);
  if (connectionId !== activeConnectionId || String(pinnedScope.agent_id || '').trim() !== id
      || !sessionId || !Number.isSafeInteger(contextGeneration) || contextGeneration < 1) return null;
  const match = conversationStates.find(([candidateId, candidate]) => candidateId === id
    && candidate?.sessionId === sessionId && candidate?.contextGeneration === contextGeneration);
  return match ? { agentId: id, state: match[1] } : null;
}

export function shouldDeferNonSelectedTranscript({
  sessionId = '',
  selectedSessionId = '',
  working = false,
  snapshotRequired = false,
} = {}) {
  return Boolean(sessionId && selectedSessionId && sessionId !== selectedSessionId
    && !working && !snapshotRequired);
}

export function shouldExposeTranscriptFailure(failureCount) {
  return Number(failureCount) >= TRANSCRIPT_FAILURE_WARNING_THRESHOLD;
}

export function decodeTranscript(payload) {
  if (!payload || payload.ok === false || !Array.isArray(payload.messages)) {
    transcriptDiagnostic('decode_rejected', {
      error_code: 'transcript_payload_invalid',
      ok: payload?.ok === true,
      message_count: Array.isArray(payload?.messages) ? payload.messages.length : -1,
    });
    throw new Error('transcript_payload_invalid');
  }
  const normalized = normalizeMessages(payload.messages);
  transcriptDiagnostic('decoded', {
    source_message_count: payload.messages.length,
    normalized_message_count: normalized.length,
  });
  return normalized;
}

function compatibleScope(a, b) {
  return !(a.sessionId && b.sessionId && a.sessionId !== b.sessionId)
    && !(a.contextGeneration != null && b.contextGeneration != null && a.contextGeneration !== b.contextGeneration);
}

function sameMessage(a, b) {
  if (!compatibleScope(a, b)) return false;
  if (a.logicalId && b.logicalId && a.logicalId === b.logicalId) return true;
  const references = [a.messageRef, a.canonicalMessageRef, ...(a.identityAliases || [])].filter(Boolean);
  const other = new Set([b.messageRef, b.canonicalMessageRef, ...(b.identityAliases || [])].filter(Boolean));
  return references.some(reference => other.has(reference));
}

function normalizeText(text) {
  return typeof text === 'string' ? text.replace(/\r\n/g, '\n').trim() : '';
}

function presentationComparableText(message) {
  return normalizeText(messagePreviewText(message))
    .replace(/^\s*(?:💬|💭)\s*/u, '')
    .replace(/(\*\*|__|~~)([^\n]+?)\1/gu, '$2')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/(^|\W)\*([^*\n]+)\*(?=\W|$)/gu, '$1$2')
    .replace(/(^|\W)_([^_\n]+)_(?=\W|$)/gu, '$1$2')
    .replace(/(^|\s)[>~]+|[>~]+(?=\s|$)/gu, '$1')
    .replace(/\s+/gu, ' ');
}

const PRESENTATION_ACTIVITY_CHANNELS = new Set(['commentary', 'thinking', 'control', 'meter', 'verbose']);

function presentationEchoParts(a, b) {
  if (!a || !b || a.presentationEchoMatched || b.presentationEchoMatched || !compatibleScope(a, b)) return null;
  const recorded = a.canonical && a.presentationOnly && a.messageRef && !a.commandUI ? a
    : b.canonical && b.presentationOnly && b.messageRef && !b.commandUI ? b : null;
  const live = recorded === a ? b : a;
  const channel = live.activityChannel || live.channel;
  if (!recorded || !live.activityTransient || !live.activityRequestId || !live.messageRef
      || !PRESENTATION_ACTIVITY_CHANNELS.has(channel)
      || (live.role !== 'assistant' && live.role !== 'thinking')
      || (recorded.role !== 'assistant' && recorded.role !== 'thinking')
      || (recorded.requestId && live.requestId && recorded.requestId !== live.requestId)) return null;
  const recordedChannel = recorded.activityChannel || recorded.channel;
  if (recorded.streamPresentationEcho ? recordedChannel !== channel
    : recordedChannel !== channel && !(['status', 'command'].includes(recordedChannel) && channel === 'control')) return null;
  const recordedTime = Date.parse(recorded.createdAt || recorded.timestamp || '');
  const liveTime = Date.parse(live.createdAt || live.timestamp || '');
  if (!Number.isFinite(recordedTime) || !Number.isFinite(liveTime)
      || Math.abs(recordedTime - liveTime) > 120_000) return null;
  const text = presentationComparableText(live);
  return text && text === presentationComparableText(recorded) ? { recorded, live } : null;
}

function mergePresentationEcho(previous, next) {
  const { recorded, live } = presentationEchoParts(previous, next);
  return {
    ...recorded,
    ...live,
    content: live.content,
    contentFormat: live.contentFormat,
    plainContent: live.plainContent,
    channel: live.activityChannel || live.channel,
    activityChannel: live.activityChannel || live.channel,
    activityTransient: true,
    canonical: true,
    presentationOnly: true,
    presentationEchoMatched: true,
    messageRef: previous.messageRef || next.messageRef,
    canonicalMessageRef: recorded.messageRef,
    identityAliases: [recorded.messageRef, live.messageRef, ...(live.identityAliases || [])].filter(Boolean),
  };
}

function updateMatchedPresentation(previous, next) {
  if (next.presentationEchoMatched) return next;
  if (previous.presentationEchoMatched && next.presentationOnly) return previous;
  if (previous.presentationEchoMatched && next.activityTransient) {
    return { ...previous, content: next.content, plainContent: next.plainContent,
      updatedAt: next.updatedAt || previous.updatedAt,
      revision: Math.max(previous.revision || 0, next.revision || 0),
      activityEventIds: next.activityEventIds || previous.activityEventIds };
  }
  return next;
}

function isFrontendFeedFinal(message) {
  return message?.source === 'frontend-feed:final'
    && message.role === 'assistant'
    && Boolean(message.runId)
    && (message.kind === 'final' || message.channel === 'final');
}

function isFrontendFeedHistoricalRecord(message) {
  return isFrontendFeedFinal(message)
    || (message?.source === 'frontend-feed:error' && message.kind === 'error'
      && message.activityTransient === false);
}

function isTranscriptRunFinal(message) {
  return (message?.canonical === true
      || (message?.source === 'session-api' && message.kind === 'final'))
    && message.role === 'assistant'
    && Boolean(message.runId)
    && message.messageRef === `run:${message.runId}:assistant`
    && !message.activityTransient
    && !message.presentationOnly;
}

function runFinalParts(a, b) {
  if (!a || !b || !compatibleScope(a, b)) return null;
  const feed = isFrontendFeedFinal(a) ? a : isFrontendFeedFinal(b) ? b : null;
  const recorded = isTranscriptRunFinal(a) ? a : isTranscriptRunFinal(b) ? b : null;
  if (!feed || !recorded || feed === recorded || feed.runId !== recorded.runId) return null;
  if (feed.requestId && recorded.requestId && feed.requestId !== recorded.requestId) return null;
  return { feed, recorded };
}

function mergeRunFinal(previous, next) {
  const { feed, recorded } = runFinalParts(previous, next);
  const requestId = recorded.requestId || feed.requestId || null;
  return {
    ...feed,
    ...recorded,
    content: recorded.content,
    messageRef: recorded.messageRef,
    canonicalMessageRef: recorded.messageRef,
    identityAliases: [...new Set([
      feed.messageRef,
      recorded.messageRef,
      ...(feed.identityAliases || []),
      ...(recorded.identityAliases || []),
    ].filter(Boolean))],
    requestId,
    sessionId: recorded.sessionId || feed.sessionId || null,
    runId: recorded.runId,
    contextGeneration: recorded.contextGeneration ?? feed.contextGeneration ?? null,
    kind: 'final',
    channel: 'final',
    logicalId: recorded.logicalId || feed.logicalId
      || (requestId ? `answer:${requestId}` : `answer-run:${recorded.runId}`),
    revision: recorded.revision ?? recorded.sourceSequence ?? feed.revision ?? null,
    canonical: true,
    activityTransient: false,
    presentationOnly: false,
  };
}

/** Reconcile activity that arrives after the transcript, without replaying other message classes. */
export function reconcilePresentationEchoes(messages = []) {
  const result = [];
  let changed = false;
  for (const message of messages) {
    const echoIndex = result.findIndex(candidate => presentationEchoParts(candidate, message));
    if (echoIndex >= 0) {
      result[echoIndex] = mergePresentationEcho(result[echoIndex], message);
      changed = true;
      continue;
    }
    const sameIndex = result.findIndex(candidate => (candidate.presentationEchoMatched || message.presentationEchoMatched)
      && sameMessage(candidate, message));
    if (sameIndex >= 0) {
      result[sameIndex] = updateMatchedPresentation(result[sameIndex], message);
      changed = true;
      continue;
    }
    result.push(message);
  }
  return changed ? result : messages;
}

function optimisticAcknowledgement(a, b) {
  return compatibleScope(a, b) && a.role === b.role
    && normalizeText(a.content) === normalizeText(b.content)
    && Boolean(a.optimistic) !== Boolean(b.optimistic);
}

function isCommandReceipt(m) {
  return Boolean(m && m.activityTransient && m.channel === 'command');
}

function isAuthoritativeCommandMessage(m) {
  return Boolean(m && !m.activityTransient && (m.channel === 'command'
    || m.presentationChannel === 'command'
    || m.source === 'command'));
}

function isCommandMatch(a, b) {
  if (!compatibleScope(a, b)) return false;
  const aReceipt = isCommandReceipt(a);
  const bReceipt = isCommandReceipt(b);
  if (aReceipt === bReceipt) return false;
  const aAuth = isAuthoritativeCommandMessage(a);
  const bAuth = isAuthoritativeCommandMessage(b);
  if (!aAuth && !bAuth) return false;
  return normalizeText(a.content) === normalizeText(b.content);
}

function commandPresentation(previous, next) {
  if (!previous?.commandUI || next?.commandDeleted) return next;
  const priorRevision = Number(previous.commandUI.revision) || 0;
  const nextRevision = Number(next?.commandUI?.revision) || 0;
  if (next?.commandUI && nextRevision >= priorRevision
      && !(previous.commandUI.closed && !next.commandUI.closed && nextRevision === priorRevision)) {
    transcriptDiagnostic('command_menu_replaced', {
      ...messageIdentity(next), prior_revision: priorRevision, next_revision: nextRevision,
    });
    return next;
  }
  transcriptDiagnostic('command_menu_retained', {
    ...messageIdentity(next), prior_revision: priorRevision, next_revision: nextRevision,
    reason: next?.commandUI ? 'older_or_reopened_revision' : 'v1_receipt_without_menu',
  });
  return { ...next, commandUI: previous.commandUI, commandDeleted: previous.commandDeleted, activityTransient: true };
}

function commentaryCoveredByFinal(candidate, finalMessage) {
  if (!candidate || !finalMessage || !compatibleScope(candidate, finalMessage)) return false;
  const isCandidateCommentary = candidate.role === 'assistant'
    && (candidate.channel === 'commentary' || candidate.activityChannel === 'commentary');
  const isFinal = (finalMessage.kind === 'final' || finalMessage.channel === 'final') && Boolean(finalMessage.requestId);
  if (!isCandidateCommentary || !isFinal) return false;
  const candRequestId = candidate.requestId || candidate.activityRequestId;
  if (!candRequestId || candRequestId !== finalMessage.requestId) return false;
  const candNorm = normalizeText(candidate.content);
  const finalNorm = normalizeText(finalMessage.content);
  if (!candNorm || !finalNorm) return false;
  if (candNorm === finalNorm) return true;
  return finalNorm.startsWith(candNorm) && candNorm.length >= 8;
}

// A compatibility transcript can arrive after the final and carry its
// write time rather than the input time. Preserve the Run's causal order.
function orderRunInputs(messages) {
  let result = messages;
  for (const input of messages) {
    if (input.role !== 'user' || !input.runId || !input.requestId) continue;
    const inputIndex = result.indexOf(input);
    const outputIndex = result.findIndex(message => message !== input
      && message.runId === input.runId && message.requestId === input.requestId
      && compatibleScope(message, input)
      && (message.role === 'assistant' || message.activityTransient));
    if (outputIndex >= 0 && inputIndex > outputIndex) {
      if (result === messages) result = [...messages];
      result.splice(inputIndex, 1);
      result.splice(outputIndex, 0, input);
    }
  }
  return result;
}

/** Deduplicate overlap/replay without collapsing distinct repeated messages. */
export function mergeTranscriptMessages(existing = [], incoming = [], { historyPage = false } = {}) {
  if (!incoming.length) return orderRunInputs(historyPage ? orderTranscriptHistory(existing) : existing);
  const mergeStarted = globalThis.performance?.now?.() ?? Date.now();
  const messages = [...existing];
  const startedLength = messages.length;
  for (const incomingMessage of incoming) {
    const message = incomingMessage.logicalAnswerId && incomingMessage.requestId
      ? { ...incomingMessage, logicalId: `answer:${incomingMessage.requestId}:${incomingMessage.logicalAnswerId}` } : incomingMessage;
    const provisionalIndex = message.kind === 'final' && message.requestId ? messages.findIndex(candidate =>
      candidate.kind === 'provisional' && candidate.requestId === message.requestId
      && (!candidate.sessionId || candidate.sessionId === message.sessionId)
      && (candidate.messageRef === message.replacesId || (candidate.logicalAnswerId && candidate.logicalAnswerId === message.logicalAnswerId))) : -1;
    if (provisionalIndex >= 0) {
      const prior = messages[provisionalIndex];
      messages[provisionalIndex] = { ...message, messageRef: prior.messageRef,
        canonicalMessageRef: message.messageRef, identityAliases: [message.messageRef],
        revision: prior.content === message.content ? prior.revision : (prior.revision || 0) + 1 };
      transcriptDiagnostic('merge_decision', {
        decision: 'provisional_upgraded_to_final', index: provisionalIndex,
        ...messageIdentity(message), prior_message_ref: prior.messageRef || null,
      });
      continue;
    }

    const presentationEchoIndex = messages.findIndex(candidate => presentationEchoParts(candidate, message));
    if (presentationEchoIndex >= 0) {
      messages[presentationEchoIndex] = mergePresentationEcho(messages[presentationEchoIndex], message);
      transcriptDiagnostic('merge_decision', {
        decision: 'presentation_echo_merged', index: presentationEchoIndex,
        ...messageIdentity(message),
      });
      continue;
    }

    const runFinalIndex = messages.findIndex(candidate => runFinalParts(candidate, message));
    if (runFinalIndex >= 0) {
      messages[runFinalIndex] = mergeRunFinal(messages[runFinalIndex], message);
      transcriptDiagnostic('merge_decision', {
        decision: 'frontend_final_reconciled_with_canonical_run', index: runFinalIndex,
        ...messageIdentity(message),
      });
      continue;
    }

    if (message.kind === 'final' && message.requestId) {
      const commentaryIndex = messages.findIndex(candidate => commentaryCoveredByFinal(candidate, message));
      if (commentaryIndex >= 0) {
        const prior = messages[commentaryIndex];
        messages[commentaryIndex] = {
          ...message,
          messageRef: prior.messageRef,
          canonicalMessageRef: message.messageRef,
          identityAliases: [message.messageRef, prior.messageRef].filter(Boolean),
          revision: prior.content === message.content ? prior.revision : (prior.revision || 0) + 1,
        };
        transcriptDiagnostic('merge_decision', {
          decision: 'commentary_promoted_to_final', index: commentaryIndex,
          ...messageIdentity(message), prior_message_ref: prior.messageRef || null,
        });
        continue;
      }
    } else if (message.role === 'assistant' && (message.channel === 'commentary' || message.activityChannel === 'commentary')) {
      const finalIndex = messages.findIndex(candidate => commentaryCoveredByFinal(message, candidate));
      if (finalIndex >= 0) {
        transcriptDiagnostic('merge_decision', {
          decision: 'late_commentary_suppressed', matched_index: finalIndex,
          ...messageIdentity(message), matched_message_ref: messages[finalIndex]?.messageRef || null,
        });
        continue;
      }
    }

    if (isAuthoritativeCommandMessage(message)) {
      const receiptIndex = messages.findIndex(candidate => isCommandMatch(candidate, message));
      if (receiptIndex >= 0) {
        messages[receiptIndex] = commandPresentation(messages[receiptIndex], message);
        transcriptDiagnostic('merge_decision', {
          decision: 'authoritative_command_replaced_receipt', index: receiptIndex,
          ...messageIdentity(message),
        });
        continue;
      }
    } else if (isCommandReceipt(message)) {
      const authIndex = messages.findIndex(candidate => isCommandMatch(message, candidate));
      if (authIndex >= 0) {
        transcriptDiagnostic('merge_decision', {
          decision: 'late_command_receipt_suppressed', matched_index: authIndex,
          ...messageIdentity(message),
        });
        continue;
      }
    }

    let index = messages.findIndex((candidate) => sameMessage(candidate, message));
    if (index < 0) {
      index = messages.findIndex((candidate) => optimisticAcknowledgement(candidate, message));
      if (index >= 0 && message.optimistic) {
        transcriptDiagnostic('merge_decision', {
          decision: 'late_optimistic_echo_suppressed', matched_index: index,
          ...messageIdentity(message),
        });
        continue;
      }
    }
    if (index >= 0) {
      const previous = messages[index];
      if (previous.canonical && !message.canonical
          && (isTranscriptRunFinal(previous) && isTranscriptRunFinal(message)
            || previous.role === 'user' && message.role === 'user')
          && Boolean(previous.runId)
          && previous.runId === message.runId
          && !(previous.requestId && message.requestId && previous.requestId !== message.requestId)) {
        // The compatibility projection is not a newer canonical revision.
        // Its user timestamp may describe completion rather than admission.
        // Retain durable time, managed attachments and identity aliases.
        continue;
      }
      if (previous.presentationEchoMatched || message.presentationEchoMatched) {
        messages[index] = updateMatchedPresentation(previous, message);
        continue;
      }
      if (previous.kind === 'final' && message.kind === 'provisional') {
        transcriptDiagnostic('merge_decision', { decision: 'provisional_after_final_suppressed', index, ...messageIdentity(message) });
        continue;
      }
      if (Number.isFinite(previous.revision) && Number.isFinite(message.revision) && message.revision < previous.revision) {
        transcriptDiagnostic('merge_decision', {
          decision: 'stale_revision_suppressed', index,
          previous_revision: previous.revision, next_revision: message.revision,
          ...messageIdentity(message),
        });
        continue;
      }
      messages[index] = commandPresentation(previous, message);
      transcriptDiagnostic('merge_decision', {
        decision: optimisticAcknowledgement(previous, message) ? 'optimistic_acknowledged' : 'message_replaced',
        index, ...messageIdentity(message), prior_message_ref: previous.messageRef || null,
      });
    } else {
      messages.push(message);
      transcriptDiagnostic('merge_decision', {
        decision: 'message_appended', index: messages.length - 1, ...messageIdentity(message),
      });
    }
  }
  // Both transcript deltas and delayed durable FC records belong in history order.
  // FC finals and errors have an original time but no transcript ordinal: the existing
  // history merge places them by time while preserving each source's order.
  const canonicalDelta = incoming.some(message => isFrontendFeedHistoricalRecord(message)
    || (message.canonical && Number.isSafeInteger(message.sourceSequence) && message.sourceSequence >= 0));
  const ordered = historyPage || canonicalDelta ? orderTranscriptHistory(messages) : messages;
  const retained = retainChatMessages(orderRunInputs(ordered));
  transcriptDiagnostic('merge_completed', {
    existing_count: startedLength,
    incoming_count: incoming.length,
    merged_count: messages.length,
    retained_count: retained.length,
    duration_ms: Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - mergeStarted),
  });
  return retained;
}

function snapshotAnchor(messages, message) {
  return messages.findIndex(candidate => candidate === message
    || sameMessage(candidate, message) || sameMessage(message, candidate)
    || runFinalParts(candidate, message)
    || optimisticAcknowledgement(candidate, message)
    || isCommandMatch(candidate, message)
    || presentationEchoParts(candidate, message)
    || commentaryCoveredByFinal(candidate, message)
    || commentaryCoveredByFinal(message, candidate));
}

const instant = message => normalizeInstant(message.createdAt) || normalizeInstant(message.timestamp);

/** History pages may be newer than a compatibility snapshot. Order before
 * retention; byte offsets and canonical ordinals must never share a domain.
 * Undated local events stay attached to their next dated message, preserving
 * their surrounding passage without inventing a browser-local timestamp.
 */
function orderTranscriptHistory(messages) {
  const blocks = [];
  let prefix = [];
  for (const message of messages) {
    const at = instant(message);
    if (!at) { prefix.push(message); continue; }
    blocks.push({ message, prefix, at, index: blocks.length });
    prefix = [];
  }
  // Preserve source order even if a source clock rolled back. Canonical
  // ordinals and the byte offsets of each JSONL generation form separate lanes.
  const lanes = new Map();
  for (const block of blocks) {
    const message = block.message;
    const sequenced = Number.isSafeInteger(message.sourceSequence) && message.sourceSequence >= 0;
    const lane = sequenced && message.canonical
      ? JSON.stringify(['canonical', message.sessionId, message.contextGeneration])
      : sequenced && message.messageRef?.startsWith('transcript:')
        ? message.messageRef.slice(0, message.messageRef.lastIndexOf(':'))
        : block;
    if (!lanes.has(lane)) lanes.set(lane, []);
    lanes.get(lane).push(block);
  }
  for (const lane of lanes.values()) {
    lane.sort((a, b) => a.message.sourceSequence - b.message.sourceSequence || a.index - b.index);
  }
  const ordered = [];
  while (lanes.size) {
    let selected;
    for (const [key, lane] of lanes) {
      const head = lane[0];
      if (!selected || Date.parse(head.at) < Date.parse(selected.block.at)
          || (head.at === selected.block.at && head.index < selected.block.index)) {
        selected = { key, block: head };
      }
    }
    const lane = lanes.get(selected.key);
    const block = lane.shift();
    ordered.push(...block.prefix, block.message);
    if (!lane.length) lanes.delete(selected.key);
  }
  ordered.push(...prefix);
  return ordered.every((message, index) => message === messages[index]) ? messages : ordered;
}

function weaveSnapshotLocals(merged, snapshot, previous, concurrent) {
  const retained = new Set();
  const locals = concurrent.flatMap(message => {
    // A durable FC record is already ordered by the merge. Reusing its previous
    // local anchor can put a replayed old result back after newer messages.
    if (isFrontendFeedHistoricalRecord(message)
        || (message.canonical && Number.isSafeInteger(message.sourceSequence))) return [];
    const index = snapshotAnchor(merged, message);
    if (index < 0 || snapshotAnchor(snapshot, message) >= 0
        || snapshotAnchor(snapshot, merged[index]) >= 0 || retained.has(merged[index])) return [];
    retained.add(merged[index]);
    return [{ message: merged[index], previousIndex: previous.indexOf(message) }];
  });
  if (!locals.length) return merged;
  const source = merged.filter(message => !retained.has(message));
  const anchors = previous.map(message => snapshotAnchor(source, message));
  const sourceTimes = source.map(instant).map(value => value === null ? null : Date.parse(value));
  const orderedTimes = sourceTimes.every((time, index) => time !== null
    && (index === 0 || time >= sourceTimes[index - 1]));
  for (const item of locals) {
    const after = anchors.slice(item.previousIndex + 1).find(index => index >= 0);
    const before = anchors.slice(0, item.previousIndex).findLast(index => index >= 0);
    const requestId = item.message.activityRequestId;
    const final = requestId ? source.findIndex(message => message.kind === 'final'
      && message.requestId === requestId && compatibleScope(message, item.message)) : -1;
    const command = item.message.channel === 'command' || item.message.commandUI
      || (item.message.optimistic && item.message.role === 'user' && isCommandInput(item.message.content));
    const time = command && orderedTimes ? instant(item.message) : null;
    let reason = 'tail_fallback';
    if (after !== undefined) { item.slot = after; reason = 'following_source_anchor'; }
    else if (final >= 0) { item.slot = final; reason = 'request_final_anchor'; }
    else if (time) {
      const later = sourceTimes.findIndex(value => value > Date.parse(time));
      item.slot = later >= 0 ? later : source.length;
      reason = 'source_chronology';
    } else if (before !== undefined) { item.slot = before + 1; reason = 'preceding_source_anchor'; }
    transcriptDiagnostic('snapshot_local_placement', {
      reason,
      proposed_slot: item.slot ?? source.length,
      previous_index: item.previousIndex,
      source_count: source.length,
      ordered_source_times: orderedTimes,
      ...messageIdentity(item.message),
    });
  }
  let following;
  for (const item of [...locals].reverse()) {
    if (item.slot !== undefined) following = item.slot;
    else if (following !== undefined) item.slot = following;
  }
  const slots = Array.from({ length: source.length + 1 }, () => []);
  let previousSlot = 0;
  for (const item of locals) {
    const slot = Math.max(previousSlot, item.slot ?? source.length);
    slots[slot].push(item.message);
    if (slot !== item.slot) transcriptDiagnostic('snapshot_local_slot_adjusted', {
      reason: 'monotonic_local_order', proposed_slot: item.slot ?? source.length, final_slot: slot,
      ...messageIdentity(item.message),
    });
    previousSlot = slot;
  }
  return source.flatMap((message, index) => [...slots[index], message]).concat(slots[source.length]);
}

function retainedHistoricalDisplay(messages = []) {
  return messages.flatMap((message) => {
    if (!message || message.optimistic || message.activityTransient
        || (!message.isHistorical && !message.canonical)) return [];
    // A historical command card may describe an earlier decision, but its
    // buttons must never remain actionable after the Session that issued it
    // is no longer current.
    const { commandUI: _commandUI, commandDeleted: _commandDeleted, ...historical } = message;
    if (!historical.content && !(historical.attachments?.length)) return [];
    return [{ ...historical, isHistorical: true }];
  });
}

export function applyTranscriptSnapshot(current = {}, result, startedMessages = []) {
  if (result.status !== 'ready') {
    transcriptDiagnostic('snapshot_rejected', {
      status: result.status,
      current_message_count: current.messages?.length || 0,
      supplemental_message_count: result.messages?.length || 0,
    });
    return { ...(result.status === 'error' ? transcriptLoadError(current, { failureDetail: result.failureDetail }) : current),
      messages: mergeTranscriptMessages(current.messages || [], result.messages || []), historyStatus: result.status };
  }
  const snapshotFingerprint = transcriptSnapshotFingerprint(result);
  if (snapshotFingerprint && current.hasTranscriptSnapshot && !current.warmReconciliationPending
      && current.transcriptSnapshotFingerprint === snapshotFingerprint
      && current.messages === startedMessages && current.historyStatus === 'ready' && !current.historyFailure) {
    transcriptDiagnostic('snapshot_unchanged', {
      message_count: current.messages?.length || 0,
      history_offset: transcriptOffset(result.offset, null),
      context_generation: result.contextGeneration ?? current.contextGeneration ?? null,
    });
    return current;
  }
  const started = new Set([...startedMessages, ...(current.warmBaselineMessages || [])]);
  const changedSession = result.sessionId && current.sessionId
    && (result.sessionId !== current.sessionId || result.contextGeneration !== current.contextGeneration);
  const rotated = current.historyOffset > 0 && current.transcriptGeneration && result.transcriptGeneration
    && current.transcriptGeneration !== result.transcriptGeneration;
  const preservedHistory = changedSession ? retainedHistoricalDisplay(current.messages || []) : [];
  const concurrent = (changedSession ? [] : current.messages || []).filter((message) => message.optimistic
    || message.commandUI
    || (message.source === 'frontend-feed:error' && message.kind === 'error'
      && message.sessionId === (result.sessionId || current.sessionId)
      && message.contextGeneration === (result.contextGeneration ?? current.contextGeneration))
    || !started.has(message)
    || message.activityTransient
    || message.isHistorical);
  const snapshot = result.messages || [];
  const liveMessages = orderRunInputs(weaveSnapshotLocals(
    mergeTranscriptMessages(snapshot, concurrent), snapshot,
    changedSession ? [] : current.messages || [], concurrent));
  const messages = changedSession
    ? mergeTranscriptMessages(preservedHistory, liveMessages)
    : liveMessages;
  transcriptDiagnostic('snapshot_applied', {
    changed_session: Boolean(changedSession),
    transcript_rotated: Boolean(rotated),
    snapshot_message_count: snapshot.length,
    concurrent_local_count: concurrent.length,
    retained_historical_count: preservedHistory.length,
    result_message_count: messages.length,
    history_offset: transcriptOffset(result.offset, null),
    context_generation: result.contextGeneration ?? current.contextGeneration ?? null,
  });
  return { ...(changedSession ? {} : current), messages, historyStatus: 'ready', hasTranscriptSnapshot: true,
    ...(current.historyFailure ? { historyFailure: null } : {}),
    warmReconciliationPending: false,
    warmBaselineMessages: null,
    unreadBaselineMessages: !current.hasTranscriptSnapshot || changedSession ? result.messages || [] : current.unreadBaselineMessages,
    historyOffset: transcriptOffset(result.offset, null),
    transcriptGeneration: result.transcriptGeneration || current.transcriptGeneration || null,
    previewHistoryComplete: result.payload?.history_complete === true,
    transcriptSnapshotFingerprint: snapshotFingerprint,
    unreadReplayGap: changedSession ? null : current.unreadReplayGap || (rotated ? 'transcript_rotated' : null),
    sessionId: result.sessionId || current.sessionId || null,
    contextGeneration: result.contextGeneration ?? current.contextGeneration ?? null,
    olderHistoryCursor: changedSession ? null : (current.olderHistoryCursor ?? null),
    olderHistoryComplete: changedSession ? false : (current.olderHistoryComplete ?? false),
    olderHistoryStatus: changedSession ? 'idle' : (current.olderHistoryStatus ?? 'idle'),
    historyBootstrapPending: changedSession || !current.hasTranscriptSnapshot
      ? true
      : current.historyBootstrapPending === true };
}

export function transcriptLoadError(current = {}, error) {
  transcriptDiagnostic('load_error_exposed', {
    message_count: current.messages?.length || 0,
    had_snapshot: Boolean(current.hasTranscriptSnapshot),
  });
  const detail = operationFailureDetails(error?.failureDetail);
  return { ...current, messages: current.messages || [], historyStatus: 'error',
    ...(detail.message || current.historyFailure ? { historyFailure: detail.message ? detail : null } : {}) };
}
