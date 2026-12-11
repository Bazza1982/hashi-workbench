import { normalizeInstant, requestActivityInstant } from './messageTimePolicy.js';
import {
  createRequestActivityDigest,
  finishRequestActivityDigest,
  reduceRequestActivityDigest,
  requestActivityDigestPreview,
} from './requestActivityDigest.js';

const PRESENTABLE_CHANNELS = new Set(['commentary', 'thinking', 'verbose', 'control', 'meter']);
export const MAX_ACTIVITY_BLOCK_CHARACTERS = 8 * 1024 * 1024;
// Keep the available stream for copying while limiting the live DOM work.
export const MAX_RENDERED_THINKING_CHARACTERS = 16 * 1024;

export function thinkingDisplay(message = {}) {
  const text = typeof message.content === 'string' ? message.content : '';
  const limited = message.activityRawThinking === true && text.length > MAX_RENDERED_THINKING_CHARACTERS;
  return { text: limited ? text.slice(0, MAX_RENDERED_THINKING_CHARACTERS) : text, limited };
}

function identityInstant(identity, key) {
  const value = identity?.[key];
  return requestActivityInstant(value) || normalizeInstant(value);
}

function activityIdentity(requestId, event) {
  const eventId = String(event?.event_id || '').trim();
  if (eventId) return eventId;
  const sequence = Number(event?.sequence);
  return Number.isSafeInteger(sequence) && sequence > 0 ? `${requestId}:sequence:${sequence}` : null;
}

/** Only the explicit public projection is admitted; transport/liveness is not prose. */
export function appendRequestActivityEvents(existing = [], requestIdValue, events = [], identity = {}) {
  const requestId = String(requestIdValue || '').trim();
  if (!requestId) return existing;
  const authoritativeStartedAt = identityInstant(identity, 'started_at')
    || identityInstant(identity, 'created_at');
  const messages = [...existing];
  const highWater = Math.max(0, ...messages.filter(m => m.activityRequestId === requestId).map(m => m.activityLastSequence || 0));
  const seen = new Set(messages.filter(m => m.activityRequestId === requestId).flatMap(m => m.activityEventIds || []));
  for (const event of [...(Array.isArray(events) ? events : [])].sort((a, b) => (a.sequence || 0) - (b.sequence || 0))) {
    const channel = event?.presentation_channel === 'reasoning' ? 'thinking' : String(event?.presentation_channel || '');
    if (event?.presentation_enabled !== true || !PRESENTABLE_CHANNELS.has(channel)) continue;
    if (['internal', 'final'].includes(String(event?.delivery_class || ''))) continue;
    const eventId = activityIdentity(requestId, event);
    if (!eventId || seen.has(eventId) || (Number.isSafeInteger(event.sequence) && event.sequence <= highWater)) continue;
    const timestamp = requestActivityInstant(event.timestamp);
    if (channel === 'verbose') {
      seen.add(eventId);
      const digestIndex = messages.findIndex(message => message.activityRequestId === requestId
        && message.activityChannel === 'verbose' && message.activityDigest);
      const previous = messages[digestIndex];
      const digest = reduceRequestActivityDigest(
        previous?.activityDigest || createRequestActivityDigest(authoritativeStartedAt || timestamp), event, timestamp,
      );
      if (authoritativeStartedAt) digest.startedAt = authoritativeStartedAt;
      const revision = Number(event.sequence) || digest.version;
      if (previous) {
        messages[digestIndex] = {
          ...previous,
          content: requestActivityDigestPreview(digest),
          plainContent: requestActivityDigestPreview(digest),
          bodyTruncated: previous.bodyTruncated || event.body_truncated === true,
          updatedAt: timestamp || previous.updatedAt,
          revision: Math.max(previous.revision || 0, revision),
          activityLastSequence: Number(event.sequence) || previous.activityLastSequence || 0,
          activityEventIds: [...previous.activityEventIds, eventId].slice(-256),
          activityDigest: digest,
        };
        continue;
      }
      const message = {
        role: 'activity', content: requestActivityDigestPreview(digest), plainContent: requestActivityDigestPreview(digest),
        contentFormat: 'plain-text', source: 'request-activity:verbose',
        bodyTruncated: event.body_truncated === true,
        timestamp, createdAt: timestamp, updatedAt: timestamp,
        messageRef: `request-activity:${requestId}:verbose-digest`,
        requestId, sessionId: identity.session_id || identity.sessionId || null,
        runId: identity.run_id || identity.runId || null,
        contextGeneration: identity.context_generation ?? identity.contextGeneration ?? null,
        channel: 'verbose', kind: 'stream', revision,
        activityChannel: 'verbose', activityEventIds: [eventId], activityBlockId: 'verbose-digest',
        activityLastSequence: Number(event.sequence) || 0,
        activityRawThinking: false, activityRequestId: requestId, activityTransient: true,
        activityDigest: digest,
      };
      const finalAt = messages.findIndex(item => item.requestId === requestId && item.kind === 'final');
      if (finalAt >= 0) messages.splice(finalAt, 0, message);
      else messages.push(message);
      continue;
    }
    const raw = channel === 'thinking' && typeof event.raw_delta === 'string' && event.raw_delta.length > 0;
    const content = raw ? event.raw_delta : String(event.summary || event.detail || '');
    if (!content.length || (!raw && !content.trim())) continue;
    seen.add(eventId);
    const blockId = event.block_id ?? null;
    const previousIndex = raw && blockId !== null
      ? messages.findIndex(m => m.activityRequestId === requestId && m.activityBlockId === blockId && m.activityChannel === channel)
      : messages.length - 1;
    const previous = messages[previousIndex];
    if (raw && previous?.activityRequestId === requestId && previous.activityChannel === channel
        && previous.activityRawThinking && (blockId === null || previous.activityBlockId === blockId)) {
      const available = Math.max(0, MAX_ACTIVITY_BLOCK_CHARACTERS - previous.content.length);
      messages[previousIndex] = { ...previous, content: previous.content + content.slice(0, available),
        bodyTruncated: previous.bodyTruncated || event.body_truncated === true || content.length > available,
        updatedAt: timestamp, revision: Math.max(previous.revision || 0, Number(event.sequence) || 0),
        activityLastSequence: Number(event.sequence) || previous.activityLastSequence || 0,
        activityEventIds: [...previous.activityEventIds, eventId].slice(-256) };
      continue;
    }
    const message = {
      role: channel === 'thinking' ? 'thinking' : channel === 'verbose' ? 'activity' : 'assistant',
      content: content.slice(0, MAX_ACTIVITY_BLOCK_CHARACTERS), contentFormat: 'markdown', source: `request-activity:${channel}`,
      bodyTruncated: event.body_truncated === true || content.length > MAX_ACTIVITY_BLOCK_CHARACTERS,
      timestamp, createdAt: timestamp, updatedAt: timestamp,
      messageRef: `request-activity:${requestId}:${blockId !== null && raw ? `block:${blockId}` : eventId}`,
      requestId, sessionId: identity.session_id || identity.sessionId || null,
      runId: identity.run_id || identity.runId || null,
      contextGeneration: identity.context_generation ?? identity.contextGeneration ?? null,
      presentationEnabled: true, admittedToWorkbench: true,
      deliveryClass: event.delivery_class || null,
      hidden: event.hidden === true || event.is_hidden === true,
      channel, kind: 'stream', revision: Number(event.sequence) || 1,
      activityChannel: channel, activityEventIds: [eventId], activityBlockId: blockId,
      activityLastSequence: Number(event.sequence) || 0,
      activityRawThinking: raw, activityRequestId: requestId, activityTransient: true,
    };
    const finalAt = messages.findIndex(item => item.requestId === requestId && item.kind === 'final');
    if (finalAt >= 0) messages.splice(finalAt, 0, message);
    else messages.push(message);
  }
  if (identity?.terminal === true) {
    const digestIndex = messages.findIndex(message => message.activityRequestId === requestId
      && message.activityChannel === 'verbose' && message.activityDigest);
    const previous = messages[digestIndex];
    if (previous) {
      const digest = finishRequestActivityDigest(
        previous.activityDigest,
        String(identity.state || 'completed').toLowerCase(),
        identityInstant(identity, 'completed_at') || previous.activityDigest.updatedAt || previous.updatedAt,
      );
      if (digest !== previous.activityDigest) {
        const content = requestActivityDigestPreview(digest);
        messages[digestIndex] = {
          ...previous,
          content,
          plainContent: content,
          updatedAt: digest.updatedAt || previous.updatedAt,
          revision: Math.max(previous.revision || 0, Number(identity.latest_sequence) || 0) + 1,
          activityDigest: digest,
        };
      }
    }
  }
  return messages;
}

export function latestRequestActivitySequence(events = [], fallback = 0) {
  return (Array.isArray(events) ? events : []).reduce((latest, event) => {
    const sequence = Number(event?.sequence || 0);
    return Number.isSafeInteger(sequence) && sequence > latest ? sequence : latest;
  }, Math.max(0, Number(fallback) || 0));
}

export function requestActivityCaughtUp(payload = {}, cursor = 0) {
  if (payload?.terminal !== true) return false;
  const latest = Number(payload?.latest_sequence || 0);
  return !Number.isSafeInteger(latest) || latest <= Math.max(0, Number(cursor) || 0);
}
