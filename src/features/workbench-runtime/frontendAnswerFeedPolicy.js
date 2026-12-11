import { mergeTranscriptMessages } from './transcriptStatePolicy.js';
import { retainEqualEntries } from './stableValuePolicy.js';

const FC_EVENT_TYPE = 'hashi.frontend-event';
const FC_EVENT_VERSION = 2;
const FC_CONNECTOR_ID = 'backend_api';
const MAX_ANSWER_CHARACTERS = 512 * 1024;
const MAX_FEEDS_PER_POLL = 12;

function nonNegativeInteger(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function requestRecord(state, requestId) {
  return state?.requestPresentations?.[requestId] || null;
}

function answerLogicalId(requestId) {
  return `answer:${requestId}`;
}

function isFinal(message, requestId) {
  return message?.requestId === requestId
    && (message.kind === 'final' || message.channel === 'final');
}

function isPreview(message, requestId) {
  return message?.frontendAnswerRequestId === requestId
    && message.kind === 'provisional';
}

function textContent(event) {
  return (Array.isArray(event?.content_blocks) ? event.content_blocks : [])
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n');
}

function contentFormat(event, fallback = 'markdown') {
  const format = (Array.isArray(event?.content_blocks) ? event.content_blocks : [])
    .find(block => block?.type === 'text')?.format;
  if (format === 'telegram-html') return 'telegram-html';
  if (format === 'plain') return 'plain-text';
  return format === 'markdown' ? 'markdown' : fallback;
}

function validFeed(payload, sessionId) {
  return payload?.ok === true
    && payload.connector_id === FC_CONNECTOR_ID
    && /^ep_[a-f0-9]{24}$/.test(String(payload.endpoint_id || ''))
    && payload.session_id === sessionId
    && Array.isArray(payload.durable_events)
    && Array.isArray(payload.ephemeral_events);
}

function scopedEvent(event, identity, durability) {
  return event?.type === FC_EVENT_TYPE
    && event.version === FC_EVENT_VERSION
    && event.durability === durability
    && event.session_id === identity.sessionId
    && event.request_id === identity.requestId
    && event.run_id === identity.runId
    && event.audience === 'user';
}

function typedFailureCode(event) {
  const code = typeof event?.error_code === 'string' ? event.error_code : '';
  return /^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? code : null;
}

function failureMessage(identity, event) {
  const timestamp = event.created_at || new Date().toISOString();
  return { role:'activity', channel:'error', kind:'error', content:textContent(event),
    contentFormat:contentFormat(event, 'plain-text'), source:'frontend-feed:error',
    messageRef:`frontend-error:${event.event_id}`, logicalId:`error:${event.event_id}`,
    requestId:identity.requestId, sessionId:identity.sessionId, runId:identity.runId,
    contextGeneration:identity.contextGeneration, timestamp, createdAt:timestamp,
    revision:nonNegativeInteger(event.sequence, 1), activityTransient:false,
    publicFailure:event.public_failure?.type === 'hashi.public-failure' && event.public_failure.version === 1
      ? event.public_failure : null };
}

function withoutPreview(messages, requestId) {
  return messages.some(message => isPreview(message, requestId))
    ? messages.filter(message => !isPreview(message, requestId)) : messages;
}

function placeAnswer(messages, requestId, answer) {
  if (answer.kind === 'final') {
    return mergeTranscriptMessages(withoutPreview(messages, requestId), [answer]);
  }
  const matching = [];
  messages.forEach((message, index) => {
    if (isPreview(message, requestId) || isFinal(message, requestId)) matching.push(index);
  });
  if (!matching.length) return [...messages, answer];
  const insertion = matching[0];
  return messages.flatMap((message, index) => {
    if (index === insertion) return [answer];
    return matching.includes(index) ? [] : [message];
  });
}

function previewMessage(identity, event, content, previous = null, truncated = false) {
  const timestamp = previous?.timestamp || event.created_at || new Date().toISOString();
  return {
    role: 'assistant',
    content,
    bodyTruncated: Boolean(previous?.bodyTruncated || truncated),
    contentFormat: 'markdown',
    source: 'frontend-feed:answer-preview',
    timestamp,
    createdAt: timestamp,
    updatedAt: event.created_at || timestamp,
    messageRef: `frontend-answer:${identity.requestId}`,
    requestId: identity.requestId,
    sessionId: identity.sessionId,
    runId: identity.runId,
    contextGeneration: identity.contextGeneration,
    channel: 'answer',
    kind: 'provisional',
    logicalId: answerLogicalId(identity.requestId),
    revision: nonNegativeInteger(event.ephemeral_sequence, previous?.revision || 0),
    activityTransient: true,
    presentationOnly: true,
    frontendAnswerRequestId: identity.requestId,
  };
}

function finalMessage(identity, event) {
  const timestamp = event.created_at || new Date().toISOString();
  return {
    role: 'assistant',
    content: textContent(event),
    contentFormat: contentFormat(event),
    source: 'frontend-feed:final',
    timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
    messageRef: event.message_id,
    requestId: identity.requestId,
    sessionId: identity.sessionId,
    runId: identity.runId,
    contextGeneration: identity.contextGeneration,
    channel: 'final',
    kind: 'final',
    logicalId: answerLogicalId(identity.requestId),
    revision: nonNegativeInteger(event.sequence, 1),
    canonical: true,
    activityTransient: false,
  };
}

export function frontendAnswerFeedCursor(state = {}, requestId = '') {
  const record = state.frontendAnswerFeeds?.[requestId] || {};
  return {
    durableSequence: nonNegativeInteger(record.durableSequence),
    ephemeralSequence: nonNegativeInteger(record.ephemeralSequence),
    ephemeralEpoch: Number.isSafeInteger(record.ephemeralEpoch)
      ? record.ephemeralEpoch : null,
  };
}

export function applyFrontendAnswerFeed(state = {}, requestId = '', payload = {}) {
  const request = requestRecord(state, requestId);
  const identity = {
    requestId,
    sessionId: request?.sessionId || state.sessionId || null,
    runId: request?.runId || null,
    contextGeneration: request?.contextGeneration ?? state.contextGeneration ?? null,
  };
  if (!request || !identity.sessionId || !identity.runId || !validFeed(payload, identity.sessionId)) {
    return state;
  }

  const prior = state.frontendAnswerFeeds?.[requestId] || {};
  const payloadEpoch = nonNegativeInteger(payload.ephemeral_epoch, 0);
  const epochChanged = Number.isSafeInteger(prior.ephemeralEpoch)
    && prior.ephemeralEpoch !== payloadEpoch;
  const reset = payload.ephemeral_reset === true || epochChanged;
  const gap = payload.ephemeral_gap === true
    || payload.ephemeral_replay_complete === false;
  let messages = reset || gap
    ? withoutPreview(state.messages || [], requestId)
    : state.messages || [];
  let ephemeralSequence = reset ? 0 : nonNegativeInteger(prior.ephemeralSequence);
  let preview = messages.find(message => isPreview(message, requestId)) || null;

  if (!prior.complete && !gap && (prior.gap !== true || reset)
      && !messages.some(message => isFinal(message, requestId))) {
    const previews = payload.ephemeral_events
      .filter(event => scopedEvent(event, identity, 'ephemeral')
        && event.visibility === 'ephemeral_preview'
        && event.semantic_kind === 'answer_preview'
        && event.presentation_channel === 'answer')
      .sort((left, right) => nonNegativeInteger(left.ephemeral_sequence)
        - nonNegativeInteger(right.ephemeral_sequence));
    for (const event of previews) {
      const sequence = nonNegativeInteger(event.ephemeral_sequence);
      if (sequence <= ephemeralSequence) continue;
      ephemeralSequence = sequence;
      const delta = textContent(event);
      if (!delta) continue;
      const previousContent = preview?.content || '';
      const available = MAX_ANSWER_CHARACTERS - previousContent.length;
      if (available <= 0) {
        if (preview && !preview.bodyTruncated) {
          preview = previewMessage(identity, event, previousContent, preview, true);
          messages = placeAnswer(messages, requestId, preview);
        }
        continue;
      }
      preview = previewMessage(
        identity,
        event,
        previousContent + delta.slice(0, available),
        preview,
        delta.length > available,
      );
      messages = placeAnswer(messages, requestId, preview);
    }
  }

  const finals = payload.durable_events
    .filter(event => scopedEvent(event, identity, 'durable')
      && nonNegativeInteger(event.sequence) > nonNegativeInteger(prior.durableSequence)
      && event.visibility === 'public'
      && event.interface_kind === 'message'
      && event.semantic_kind === 'final'
      && event.presentation_channel === 'final'
      && typeof event.message_id === 'string'
      && event.message_id.length > 0
      && textContent(event).length > 0)
    .sort((left, right) => nonNegativeInteger(left.sequence)
      - nonNegativeInteger(right.sequence));
  const finalEvent = finals.at(-1) || null;
  const errorEvents = payload.durable_events
    .filter(event => scopedEvent(event, identity, 'durable')
      && nonNegativeInteger(event.sequence) > nonNegativeInteger(prior.durableSequence)
      && event.visibility === 'public'
      && event.interface_kind === 'display'
      && event.semantic_kind === 'error'
      && event.presentation_channel === 'error'
      && textContent(event).length > 0)
    .sort((left, right) => nonNegativeInteger(left.sequence)
      - nonNegativeInteger(right.sequence));
  const errorEvent = errorEvents.at(-1) || null;
  const failureCode = typedFailureCode(errorEvent);
  const complete = Boolean(finalEvent) || Boolean(prior.complete);
  const terminalObserved = Boolean(finalEvent)
    || Boolean(request.executionTerminal)
    || ['complete', 'failed', 'cancelled'].includes(request.phase)
    || (state.messages || []).some(message => isFinal(message, requestId));
  if (finalEvent) messages = placeAnswer(messages, requestId, finalMessage(identity, finalEvent));
  if (errorEvent && !finalEvent) {
    messages = mergeTranscriptMessages(withoutPreview(messages, requestId), errorEvents.map(event => failureMessage(identity, event)));
  }

  const nextRecord = {
    ...prior,
    requestId,
    sessionId: identity.sessionId,
    runId: identity.runId,
    durableSequence: Math.max(
      nonNegativeInteger(prior.durableSequence),
      nonNegativeInteger(payload.durable_watermark),
    ),
    ephemeralSequence: Math.max(
      ephemeralSequence,
      nonNegativeInteger(payload.ephemeral_watermark),
    ),
    ephemeralEpoch: payloadEpoch,
    gap: gap || (prior.gap === true && !reset),
    complete,
    terminalSynced: Boolean(prior.terminalSynced)
      || ((terminalObserved || Boolean(errorEvent)) && payload.has_more === false),
  };
  const requestPresentations = finalEvent || errorEvent ? {
    ...state.requestPresentations,
    [requestId]: {
      ...request,
      ...(finalEvent ? {
        phase: 'complete',
        executionTerminal: true,
        terminalObservedAt: request.terminalObservedAt || Date.now(),
        publicContentReceived: true,
      } : {}),
      ...(failureCode ? { failureCode } : {}),
      ...(errorEvent && !finalEvent ? { phase:'failed', executionTerminal:true, publicFailureReceived:true,
        terminalObservedAt:request.terminalObservedAt || Date.now() } : {}),
    },
  } : state.requestPresentations;
  const retainedRecord = retainEqualEntries(prior, nextRecord);
  if (messages === state.messages && requestPresentations === state.requestPresentations
      && retainedRecord === prior) return state;
  return {
    ...state,
    messages,
    requestPresentations,
    ...((finalEvent || errorEvent) && state.activeRequestId === requestId ? {
      activeRequestId: null,
      isTyping: false,
      cancellingRequest: false,
    } : {}),
    frontendAnswerFeeds: {
      ...state.frontendAnswerFeeds,
      [requestId]: retainedRecord,
    },
  };
}

export function reconcileFrontendAnswerFinals(state = {}) {
  const messages = state.messages || [];
  const finals = new Map();
  for (const message of messages) {
    if (message?.requestId && (message.kind === 'final' || message.channel === 'final')) {
      finals.set(message.requestId, message);
    }
  }
  if (!finals.size) return state;
  let changed = false;
  const reconciled = messages.flatMap((message) => {
    if (isPreview(message, message.frontendAnswerRequestId)
        && finals.has(message.frontendAnswerRequestId)) {
      changed = true;
      return [];
    }
    if (!message?.requestId || finals.get(message.requestId) !== message) return [message];
    const logicalId = answerLogicalId(message.requestId);
    if (message.logicalId === logicalId) return [message];
    changed = true;
    return [{ ...message, logicalId }];
  });
  const feeds = { ...state.frontendAnswerFeeds };
  for (const requestId of finals.keys()) {
    const previous = feeds[requestId];
    if (!previous?.complete) {
      feeds[requestId] = { ...previous, requestId, complete: true };
      changed = true;
    }
  }
  return changed ? { ...state, messages: reconciled, frontendAnswerFeeds: feeds } : state;
}

export function frontendAnswerFeedsToPoll(state = {}) {
  const records = Object.values(state.requestPresentations || {});
  const priority = new Map([
    [state.activeRequestId, 2],
    [state.latestRequestId, 1],
  ]);
  const priorityIds = new Set(
    [state.activeRequestId, state.latestRequestId].filter(Boolean),
  );
  return records
    .filter(record => record?.requestId && record?.runId && record?.sessionId
      // A bounded transcript can describe many old completed Runs whose final
      // message is outside the visible window. Replaying every one of those
      // feeds appends stale answers after the current conversation. The
      // active/latest request still needs a feed catch-up after its transcript
      // final, so the frozen FC endpoint receives its pending receipts.
      && ((!record.executionTerminal && !['complete', 'failed', 'cancelled'].includes(record.phase))
        || priorityIds.has(record.requestId))
      && state.frontendAnswerFeeds?.[record.requestId]?.terminalSynced !== true)
    .sort((left, right) => (priority.get(right.requestId) || 0)
      - (priority.get(left.requestId) || 0))
    .slice(0, MAX_FEEDS_PER_POLL);
}
