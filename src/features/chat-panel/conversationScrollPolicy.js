import { captureRosterAnchor, restoreRosterAnchor } from '../roster/rosterScrollPolicy.js';
import { refreshReadingMenus } from '../command-menu/commandMenuPolicy.js';

export const CHAT_WINDOW_SIZE = 80;
export const LATEST_TOLERANCE = 80;
export const LATEST_EDGE_TOLERANCE = 2;
export const OLDER_HISTORY_BATCH_SIZE = 80;
export const MAX_HISTORY_MESSAGES = 2000;

/** The live transcript remains bounded until the reader explicitly loads older history. */
export function latestConversationWindow(messages = []) {
  return Array.isArray(messages) ? messages.slice(-CHAT_WINDOW_SIZE) : [];
}

function readingRefs(message) {
  return [message?.messageRef, message?.canonicalMessageRef, ...(message?.identityAliases || [])]
    .filter(Boolean);
}

function sameReadingScope(left, right) {
  return left.role === right.role
    && !(left.sessionId && right.sessionId && left.sessionId !== right.sessionId)
    && !(left.contextGeneration != null && right.contextGeneration != null
      && left.contextGeneration !== right.contextGeneration)
    && !(left.runId && right.runId && left.runId !== right.runId)
    && !(left.requestId && right.requestId && left.requestId !== right.requestId);
}

/** Update and reorder existing frozen rows without adding new live messages. */
export function reconcileReadingMessages(reading = [], live = []) {
  const byRef = new Map();
  live.forEach((message, index) => {
    for (const ref of readingRefs(message)) {
      if (!byRef.has(ref)) byRef.set(ref, []);
      byRef.get(ref).push({ message, index });
    }
  });
  const entries = reading.map(message => {
    const candidate = readingRefs(message).flatMap(ref => byRef.get(ref) || [])
      .find(item => sameReadingScope(message, item.message));
    if (!candidate) return { message, index: null };
    const authoritative = candidate.message.canonical && !candidate.message.activityTransient
      && !candidate.message.presentationOnly;
    const correction = authoritative && (!message.canonical
      || message.source === 'frontend-feed:final'
      || message.timestamp !== candidate.message.timestamp
      || message.sourceSequence !== candidate.message.sourceSequence
      || message.content !== candidate.message.content);
    return { message: correction ? candidate.message : message, index: candidate.index };
  });
  // Only rows already in the frozen window may move; unmatched rows stay in
  // their original slots, and newly arrived live rows are not inserted.
  const ordered = entries.filter(item => item.index !== null).sort((a, b) => a.index - b.index);
  let cursor = 0;
  const result = entries.map(item => item.index === null ? item.message : ordered[cursor++].message);
  return result.every((message, index) => message === reading[index]) ? reading : result;
}

/** Add at most one older page ahead of a frozen reading window. */
export function prependConversationWindow(messages = [], currentWindow = []) {
  if (!Array.isArray(messages) || !Array.isArray(currentWindow) || !currentWindow.length) {
    return Array.isArray(currentWindow) ? currentWindow : [];
  }
  const first = currentWindow[0];
  const splitIndex = messages.findIndex((message) => (
    message === first || (message?.messageRef && message.messageRef === first?.messageRef)
  ));
  if (splitIndex <= 0) return currentWindow;
  const prepended = messages.slice(Math.max(0, splitIndex - OLDER_HISTORY_BATCH_SIZE), splitIndex);
  return prepended.length ? [...prepended, ...currentWindow] : currentWindow;
}

/**
 * A "load older" request must always reveal something. Readers who are still
 * following have no frozen window yet, so freeze one from the live window
 * before prepending an older page; otherwise the request is a silent no-op and
 * the control appears dead.
 */
export function expandReadingWindowForOlderHistory({
  readingWindow = null, liveWindow = [], messages = [], contentVersion = null,
  latestKey = null, latestTime = null,
} = {}) {
  const base = readingWindow || {
    messages: liveWindow,
    contentVersion,
    latestKey,
    latestTime,
  };
  const next = refreshReadingMenus(prependConversationWindow(messages, base.messages), messages);
  const changed = next.length !== base.messages.length
    || next.some((message, index) => message !== base.messages[index]);
  if (!changed) return readingWindow;
  return { ...base, messages: next };
}

export function distanceFromLatest(element) {
  return Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop);
}

export function captureListAnchor(element) {
  if (element?.querySelector?.('[data-roster-item-id]')) return captureRosterAnchor(element);
  if (!element || element.clientHeight <= 0) return null;
  if (element.scrollTop <= 1) return { top: true };
  const top = element.getBoundingClientRect().top;
  const rows = Array.from(element.querySelectorAll('[data-agent-id]'));
  const row = rows.find((item) => item.getBoundingClientRect().bottom > top + 1);
  return row ? {
    id: row.dataset.agentId,
    offset: row.getBoundingClientRect().top - top,
    scrollTop: element.scrollTop,
  } : { scrollTop: element.scrollTop };
}

export function restoreListAnchor(element, anchor) {
  if (anchor?.roster === true) { restoreRosterAnchor(element, anchor); return; }
  if (!element || !anchor || element.clientHeight <= 0) return;
  if (anchor.top) { element.scrollTop = 0; return; }
  const row = Array.from(element.querySelectorAll('[data-agent-id]'))
    .find((item) => item.dataset.agentId === anchor.id);
  if (row) {
    element.scrollTop += row.getBoundingClientRect().top
      - element.getBoundingClientRect().top - anchor.offset;
  } else {
    element.scrollTop = anchor.scrollTop || 0;
  }
}

export function captureConversationAnchor(element) {
  if (!element || element.clientHeight <= 0) return null;
  const top = element.getBoundingClientRect().top;
  const rows = Array.from(element.querySelectorAll('[data-message-key]'));
  const row = rows.find((item) => item.getBoundingClientRect().bottom > top + 1);
  return row ? {
    key: row.dataset.messageKey,
    offset: row.getBoundingClientRect().top - top,
    scrollHeight: element.scrollHeight,
    scrollTop: element.scrollTop,
  } : { scrollHeight: element.scrollHeight, scrollTop: element.scrollTop };
}

export function restoreConversationAnchor(element, anchor) {
  if (!element || !anchor || element.clientHeight <= 0) return;
  if (anchor.key) {
    const row = Array.from(element.querySelectorAll('[data-message-key]'))
      .find((item) => item.dataset.messageKey === anchor.key);
    if (row) {
      const top = element.getBoundingClientRect().top;
      element.scrollTop += (row.getBoundingClientRect().top - top) - anchor.offset;
      return;
    }
  }
  if (anchor.scrollHeight && element.scrollHeight > anchor.scrollHeight) {
    element.scrollTop = (anchor.scrollTop || 0) + (element.scrollHeight - anchor.scrollHeight);
  } else if (anchor.scrollTop !== undefined) {
    element.scrollTop = anchor.scrollTop;
  }
}

/** How long after a wheel/touch/key gesture a scroll still counts as user intent. */
export const SCROLL_GESTURE_GRACE_MS = 450;

/** Keys that scroll a focused transcript. Typing in inputs is excluded by callers. */
export const SCROLL_USER_KEYS = new Set([
  'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ',
]);

/**
 * Decide what a scroll event means for follow mode.
 *
 * ``stick`` keeps a following reader pinned to the latest edge when the layout
 * itself grew (images, Markdown, tool cards, composer settling). ``pause`` is
 * reserved for a real user gesture. Any return to the latest edge resumes,
 * including scrollbar drags and keyboard navigation.
 */
export function conversationFollowAction({ distance, following, userInitiated, tolerance = LATEST_TOLERANCE }) {
  const gap = Number(distance);
  // Keep the wider tolerance for passive layout changes. A real scroll away
  // pauses at the physical edge so small wheel and touch deltas can accumulate.
  if (!following || userInitiated) {
    if (gap <= LATEST_EDGE_TOLERANCE) return following ? 'none' : 'resume';
    return following ? 'pause' : 'hold';
  }
  return gap <= tolerance ? 'none' : 'stick';
}
