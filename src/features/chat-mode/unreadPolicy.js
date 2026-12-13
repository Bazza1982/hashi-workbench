import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { messagePreviewText } from '../chat-panel/messagePolicy.js';
import {
  CHAT_UNREAD_CHANNELS,
  MAX_CHAT_UNREAD_COMPATIBILITY_VERSIONS,
  MAX_CHAT_UNREAD_ITEMS,
  createUnreadScopeToken,
  emptyUnreadLedger,
  validChatUnreadId,
  chatUnreadRevision,
} from '../../../shared/chat_unread_contract.js';

export {
  acknowledgeUnreadSnapshot,
  captureUnreadSnapshot,
  emptyUnreadLedger,
  mergeUnreadLedgers,
  unreadSummary,
  validateUnreadLedger,
} from '../../../shared/chat_unread_contract.js';

/**
 * Undo only what one click raised. The watermark and the fingerprint marks that
 * click introduced go back to what they were, while an entry or a revision
 * observed afterwards keeps counting: restoring a whole snapshot would also
 * erase unread that arrived while the commit was travelling.
 *
 * `confirmed` is the read this scope holds on its own evidence — the person
 * rendered the conversation, or the service took the watermark. That read is not
 * the click's to take back. It is also the only read that stands: a watermark the
 * page merely let follow a repeated message to its newer revision is display
 * state, so it comes back here instead of being written to the service.
 */
export function withdrawUnreadRead(raised, before, current, confirmed = null) {
  if (!current?.entries) return current;
  const claimed = raised?.entries || {};
  const beforeEntries = before?.entries || {};
  const confirmedEntries = confirmed?.entries || {};
  const next = { ...current, entries: { ...current.entries }, gaps: { ...current.gaps } };
  let changed = false;
  for (const [id, entry] of Object.entries(current.entries)) {
    const claim = Object.hasOwn(claimed, id) ? claimed[id] : null;
    if (!claim) continue;
    const previous = Object.hasOwn(beforeEntries, id) ? beforeEntries[id] : null;
    const settled = Object.hasOwn(confirmedEntries, id) ? confirmedEntries[id] : null;
    const currentRead = Number(entry.readRevision) || 0;
    const previousRead = Number(previous?.readRevision) || 0;
    const keptRead = Math.min(
      currentRead,
      Math.max(previousRead, Number(settled?.readRevision) || 0),
    );
    let readRevision = currentRead;
    let entryChanged = false;
    // A source with a stable id but no revision number never moves the
    // watermark: the fingerprints below are the whole of the click then, so a
    // missing watermark step must not skip them.
    if (keptRead < currentRead) {
      readRevision = keptRead;
      entryChanged = true;
    }
    let fingerprints = entry.fingerprints;
    for (const [fingerprint, marker] of Object.entries(entry.fingerprints || {})) {
      if (!marker?.read) continue;
      if (!claim.fingerprints?.[fingerprint]?.read) continue;
      if (previous?.fingerprints?.[fingerprint]?.read) continue;
      if (settled?.fingerprints?.[fingerprint]?.read) continue;
      if (fingerprints === entry.fingerprints) fingerprints = { ...entry.fingerprints };
      fingerprints[fingerprint] = { ...marker, read: false };
      entryChanged = true;
    }
    if (!entryChanged) continue;
    changed = true;
    next.entries[id] = { ...entry, readRevision, fingerprints };
  }
  return changed ? next : current;
}

/**
 * The read one render is entitled to: only the versions its snapshot covered.
 * The page may already show a group click's read for a message that arrived
 * after that capture, and that read is the click's to lose — recording it here
 * would carry a refused click to the service.
 */
export function confirmedUnreadReads(snapshot = null) {
  const entries = {};
  const cover = (id, revision) => {
    if (!id) return null;
    const value = chatUnreadRevision(revision);
    if (!Object.hasOwn(entries, id)) entries[id] = { readRevision: value, fingerprints: {} };
    else if (value > entries[id].readRevision) entries[id].readRevision = value;
    return entries[id];
  };
  for (const item of snapshot?.coverage || []) cover(item.id, item.revision);
  for (const item of snapshot?.items || []) {
    const entry = cover(item.id, item.revision);
    const fingerprints = Array.isArray(item.fingerprints)
      ? item.fingerprints : item.fingerprint ? [item.fingerprint] : [];
    for (const fingerprint of fingerprints) {
      if (entry && fingerprint) entry.fingerprints[fingerprint] = { read: true };
    }
  }
  return { entries };
}

function readWatermarks(ledger) {
  const watermarks = {};
  for (const [id, entry] of Object.entries(ledger?.entries || {})) {
    watermarks[id] = Math.max(
      Number(entry?.readRevision) || 0,
      Number(entry?.baselineRevision) || 0,
    );
  }
  return watermarks;
}

/**
 * True when a confirmed ledger already carries every read marker its candidate
 * asked for. A newer click on the same scope moves the watermark forward, so a
 * confirmation of that newer candidate settles the older click too; a ledger
 * that is merely different never does.
 */
export function ledgerCovers(confirmed, requested) {
  if (!confirmed || !requested) return false;
  for (const key of Object.keys(confirmed.gaps || {})) {
    if (!Object.hasOwn(requested.gaps || {}, key)) return false;
  }
  const have = readWatermarks(confirmed);
  for (const [id, value] of Object.entries(readWatermarks(requested))) {
    if (!(have[id] >= value)) return false;
  }
  return true;
}

/** Workbench-only read metadata. This module never stores or transports bodies. */
const CHANNELS = new Set(CHAT_UNREAD_CHANNELS);
const PASSIVE_KINDS = new Set(['typing', 'heartbeat', 'transport', 'connection']);

export function conversationUnreadScope(context, agentId, state = {}) {
  if (context?.ready !== true || !validChatUnreadId(state.sessionId)) return null;
  try {
    return createUnreadScopeToken({
      sessionId: state.sessionId,
      contextGeneration: state.contextGeneration ?? null,
    });
  } catch { return null; }
}

// A digest is a compatibility VERSION for an already stable source identity.
// It must never replace message identity or be used to claim replay completeness.
function contentFingerprint(message) {
  const rows = message.commandUI?.rows?.map((row) => row.map((button) => [button.text, button.disabled, button.reason, button.url]));
  const text = JSON.stringify([message.content || message.text || '', message.contentFormat || '',
    rows || null, message.commandUI?.closed || false]);
  return fingerprintText(text);
}

function sameStructuredValue(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!sameStructuredValue(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !sameStructuredValue(a[key], b[key])) return false;
  }
  return true;
}
// Model-history eligibility is not a read receipt. The activity publisher
// mirrors exactly one durable final per execution, with an idempotent message
// identity; other presentation-only traffic remains excluded.
function isFormalBackgroundReport(message) {
  return message?.source === 'agent_activity.result'
    && message.role === 'assistant' && message.kind === 'final'
    && (message.channel || message.activityChannel) === 'final';
}

function historyExcludedFromUnread(message) {
  return !isFormalBackgroundReport(message) && (
    message.presentationOnly === true || message.presentation_only === true
    || message.historyEligible === false || message.history_eligible === false
  );
}

function explicitlyExcludedFromUnread(message) {
  return Boolean(message && (
    message.commandDeleted
    || message.presentation_enabled === false
    || message.presentationEnabled === false
    || message.admittedToWorkbench === false
    || message.hasVisibleContent === false
    || message.delivery_class === 'internal'
    || message.deliveryClass === 'internal'
    || message.channel === 'hchat-reply'
    || PASSIVE_KINDS.has(message.kind)
    || message.kind === 'provisional'
    || (message.source === 'agent_activity.result' && !isFormalBackgroundReport(message))
    || historyExcludedFromUnread(message)
  ));
}

function hasAuthoritativeUnreadExclusion(message) {
  return Boolean(message && (
    message.commandDeleted
    || message.presentation_enabled === false
    || message.presentationEnabled === false
    || message.admittedToWorkbench === false
    || message.hasVisibleContent === false
    || message.delivery_class === 'internal'
    || message.deliveryClass === 'internal'
    || (!isFormalBackgroundReport(message)
      && (message.historyEligible === false || message.history_eligible === false))
  ));
}

function messageMatchesUnreadScope(message, scope = {}) {
  if (message.sessionId && scope.sessionId && message.sessionId !== scope.sessionId) return false;
  if (message.contextGeneration != null && scope.contextGeneration != null
    && message.contextGeneration !== scope.contextGeneration) return false;
  return true;
}

function unreadSourceId(message) {
  const sourceId = message?.logicalId || message?.replacesId || message?.messageRef
    || message?.messageId || message?.id;
  return validChatUnreadId(sourceId) ? sourceId : null;
}

export function unreadItem(message, scope = {}) {
  if (!message || message.role === 'user' || message.optimistic || message.direction === 'outbound'
    || explicitlyExcludedFromUnread(message)) return null;
  if (!messageMatchesUnreadScope(message, scope)) return null;
  if (!messagePreviewText(message).trim() && !message.commandUI) return null;
  let channel = message.channel || message.activityChannel;
  if (!channel) {
    if (message.commandUI || (message.role === 'assistant' && message.source === 'system')) channel = 'command';
    else if (message.role === 'thinking' || message.role === 'reasoning') channel = message.role;
    else if (message.role === 'activity') channel = 'verbose';
    else if (message.role === 'assistant') channel = 'answer';
  }
  if (!CHANNELS.has(channel)) return null;
  // activityEventIds alone are not an absolute block identity. The activity
  // adapter supplies messageRef at the verified first event of each block.
  return {
    id: unreadSourceId(message),
    channel,
    // A transcript byte offset or canonical source ordinal locates an item;
    // it is not a content version, and the two position domains can differ.
    revision: chatUnreadRevision(message.revision) || chatUnreadRevision(message.activitySequence)
      || chatUnreadRevision(message.commandUI?.revision),
    fingerprint: contentFingerprint(message),
    bodyTruncated: message.bodyTruncated === true,
  };
}

function cloneLedger(ledger) {
  return { ...ledger, entries: { ...ledger.entries }, gaps: { ...ledger.gaps } };
}

function suppressPersistedUnread(next, message, scope, eligibleIds) {
  if (!explicitlyExcludedFromUnread(message) || !messageMatchesUnreadScope(message, scope)) return;
  const id = unreadSourceId(message);
  if (!id || eligibleIds.has(id) || !Object.hasOwn(next.entries, id)) return;
  const old = next.entries[id];
  const revision = chatUnreadRevision(message.revision)
    || chatUnreadRevision(message.activitySequence)
    || chatUnreadRevision(message.commandUI?.revision);
  const fingerprint = contentFingerprint(message);
  const authoritativeExclusion = hasAuthoritativeUnreadExclusion(message);
  let readRevision = old.readRevision;
  // A lower excluded revision proves only that older version. At the current
  // high-water, matching provisional text is still only a presentation
  // projection. Clearing a formal reply there requires authoritative lifecycle
  // evidence from the source, not just the same revision and fingerprint.
  if (revision && revision < old.receivedRevision) {
    readRevision = Math.max(readRevision, revision);
  } else if (authoritativeExclusion && revision && revision === old.receivedRevision
      && fingerprint === old.fingerprint) {
    readRevision = Math.max(readRevision, revision);
  }
  let fingerprints = old.fingerprints;
  const marker = fingerprints[fingerprint];
  if (authoritativeExclusion && marker && !marker.read && !marker.baseline) {
    fingerprints = { ...fingerprints, [fingerprint]: { ...marker, read: true } };
  }
  if (readRevision === old.readRevision && fingerprints === old.fingerprints) return;
  Object.defineProperty(next.entries, id, {
    value: {
      ...old,
      readRevision,
      fingerprints,
    },
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function reconcileExplicitlyExcludedMessages(next, messages, scope, skippedIds = new Set()) {
  const eligibleIds = new Set(messages
    .map(message => unreadItem(message, scope)?.id)
    .filter(Boolean));
  for (const message of messages) {
    const id = unreadSourceId(message);
    if (id && skippedIds.has(id)) continue;
    suppressPersistedUnread(next, message, scope, eligibleIds);
  }
}

function historyLane(message) {
  if (!Number.isSafeInteger(message?.sourceSequence) || message.sourceSequence < 0) return null;
  if (message.canonical === true) return 'canonical';
  const ref = message.messageRef;
  return typeof ref === 'string' && ref.startsWith('transcript:') && ref.lastIndexOf(':') > 10
    ? ref.slice(0, ref.lastIndexOf(':')) : null;
}

function baselineHistory(messages, options) {
  const boundaries = new Map();
  for (const message of messages) {
    if (!unreadItem(message, options)) continue;
    const lane = historyLane(message);
    if (!lane) continue;
    boundaries.set(lane, Math.min(boundaries.get(lane) ?? Infinity, message.sourceSequence));
  }
  return [...boundaries].slice(0, 8).map(([lane, beforeSequence]) => ({ lane, beforeSequence }));
}

function record(next, descriptor, establishBaseline = false) {
  if (!descriptor) return;
  if (descriptor.bodyTruncated) next.gaps.body_truncated = true;
  if (!descriptor.id) { next.gaps.identity_missing = true; return; }
  const old = Object.hasOwn(next.entries, descriptor.id) ? next.entries[descriptor.id] : null;
  if (!old && Object.keys(next.entries).length >= MAX_CHAT_UNREAD_ITEMS) { next.gaps.marker_capacity = true; return; }
  const entry = old ? { ...old, fingerprints: { ...old.fingerprints } } : {
    channel: descriptor.channel, receivedRevision: 0, readRevision: 0, baselineRevision: 0,
    fingerprint: descriptor.fingerprint, fingerprints: {},
  };
  if (descriptor.revision) {
    if (descriptor.revision < entry.receivedRevision) return;
    const sameFingerprint = old && entry.fingerprint === descriptor.fingerprint;
    const sameVisibleContent = sameFingerprint && !descriptor.bodyTruncated;
    if (old && descriptor.revision === entry.receivedRevision && !sameFingerprint) {
      // A source that changes text without advancing its revision cannot offer
      // a total version order. Preserve known content markers and disclose it.
      next.gaps.version_order_unknown = true;
      if (!Object.hasOwn(entry.fingerprints, descriptor.fingerprint)) {
        if (Object.keys(entry.fingerprints).length >= MAX_CHAT_UNREAD_COMPATIBILITY_VERSIONS) next.gaps.compatibility_capacity = true;
        else entry.fingerprints[descriptor.fingerprint] = { read: false, baseline: false };
      }
    }
    const effectiveRead = Math.max(entry.readRevision, entry.baselineRevision);
    if (sameVisibleContent && effectiveRead >= entry.receivedRevision && !establishBaseline) {
      // A source status confirmation with identical visible content is not a
      // second unread answer. Text/menu changes still create a newer version.
      if (entry.readRevision >= entry.receivedRevision && entry.receivedRevision > 0) {
        entry.readRevision = Math.max(entry.readRevision, descriptor.revision);
      } else if (entry.baselineRevision >= entry.receivedRevision) {
        entry.baselineRevision = Math.max(entry.baselineRevision, descriptor.revision);
      }
    }
    entry.receivedRevision = Math.max(entry.receivedRevision, descriptor.revision);
    if (establishBaseline && !old) entry.baselineRevision = descriptor.revision;
    entry.fingerprint = descriptor.fingerprint;
  } else if (!old || entry.fingerprint !== descriptor.fingerprint || !entry.receivedRevision) {
    const seen = Object.hasOwn(entry.fingerprints, descriptor.fingerprint);
    if (!seen && Object.keys(entry.fingerprints).length >= MAX_CHAT_UNREAD_COMPATIBILITY_VERSIONS) {
      next.gaps.compatibility_capacity = true;
    } else if (!seen) {
      if (old && entry.fingerprint !== descriptor.fingerprint) next.gaps.version_order_unknown = true;
      entry.fingerprints[descriptor.fingerprint] = { read: false, baseline: establishBaseline && !old };
    }
    entry.fingerprint = descriptor.fingerprint;
  }
  Object.defineProperty(next.entries, descriptor.id, { value: entry, enumerable: true, configurable: true, writable: true });
}

/** baselineMessages must be the successful raw snapshot, before activity merge.
 * Markers already observed during that load are never retroactively baseline.
 */
export function observeUnreadMessages(previous = emptyUnreadLedger(), messages = [], options = {}) {
  const next = cloneLedger(previous);
  const baselineMessages = Array.isArray(options.baselineMessages) ? options.baselineMessages : [];
  const currentIds = new Set(messages
    .filter(message => messageMatchesUnreadScope(message, options))
    .map(unreadSourceId)
    .filter(Boolean));
  // The current projection wins over the accepted baseline for the same
  // source identity. This lets a deleted/presentation-only current item repair
  // an older eligible baseline without letting an old baseline suppress a
  // newly eligible final version.
  reconcileExplicitlyExcludedMessages(next, messages, options);
  reconcileExplicitlyExcludedMessages(next, baselineMessages, options, currentIds);
  if (options.snapshotReady && !next.initialized && Array.isArray(options.baselineMessages)) {
    next.initialized = true;
    next.baselineId = options.baselineId || 'initial';
    const history = baselineHistory(baselineMessages, options);
    if (history.length) next.baselineHistory = history;
    for (const message of baselineMessages) record(next, unreadItem(message, options), true);
  }
  for (const message of messages) {
    // Only a page proven to precede the original accepted snapshot is history.
    // A later snapshot or a generic isHistorical flag cannot erase offline arrivals.
    const lane = historyLane(message);
    const earlier = message?.isHistorical === true && lane && next.baselineHistory?.some(
      boundary => boundary.lane === lane && message.sourceSequence < boundary.beforeSequence,
    );
    record(next, unreadItem(message, options), Boolean(earlier));
  }
  if (options.replayComplete === false || options.replayGap) next.gaps.replay_incomplete = true;
  return sameStructuredValue(previous, next) ? previous : next;
}
