import { hchatReplyAuthorLabel, hchatReplyOriginOf, isArchivedHchatReceipt, isCommandInput, isHashiSystemReceipt, isShadowBackend, messagePreviewText, normalizeContentFormat, stripPreviewMarkup, visibleMessageAttachments } from '../chat-panel/messagePolicy.js';
import { isAgentActive } from '../workbench-runtime/runtimePolicy.js';

/** Missing times stay missing: loading old history must never make it "now". */
export function conversationTime(value) {
  if (value === null || value === undefined || value === '') return null;
  const time = typeof value === 'number'
    ? (value < 1e12 ? value * 1000 : value)
    : Date.parse(String(value));
  return Number.isFinite(time) && time >= 0 && time <= 8.64e15 ? time : null;
}

const PRIVATE_PRESENTATIONS = new Set(['thinking', 'reasoning', 'control', 'internal', 'hidden',
  'tool', 'verbose', 'meter', 'private']);
const presentationName = value => String(value || '').trim().toLowerCase();
const messageChannels = message => [message.activityChannel, message.channel,
  message.presentationChannel, message.presentation_channel].map(presentationName).filter(Boolean);

function excludedPresentation(message) {
  return !message || [message.presentationEnabled, message.presentation_enabled,
    message.admittedToWorkbench, message.admitted_to_workbench,
    message.hasVisibleContent, message.has_visible_content].includes(false)
    || [message.hidden, message.isHidden, message.is_hidden].includes(true)
    || ['hidden', 'internal', 'private'].includes(presentationName(message.visibility))
    || [...messageChannels(message), message.kind, message.deliveryClass, message.delivery_class,
      String(message.source || '').startsWith('request-activity:') ? message.source.split(':')[1] : null]
      .some(value => PRIVATE_PRESENTATIONS.has(presentationName(value)));
}

function isPublicCommentary(message) {
  return !excludedPresentation(message) && message.role === 'assistant'
    && messageChannels(message).includes('commentary')
    && [message.presentationEnabled, message.presentation_enabled,
      message.admittedToWorkbench, message.admitted_to_workbench].includes(true);
}

export function isConversationMessage(message) {
  if (excludedPresentation(message)) return false;
  if (messageChannels(message).includes('commentary')) return isPublicCommentary(message);
  // Commands and system notices are already rendered public conversation items.
  // Their model-history/transient flags do not make their visible receipts private.
  // An archived HChat reply is a real conversation item: its own bubble, no turn.
  // `/api/admin/notify` publishes workbench-only notices on the `notification`
  // channel; they are the newest visible bubble, so they must move the preview.
  return Boolean(['user', 'assistant'].includes(message.role)
    && messageChannels(message).every(channel => ['final', 'message', 'deliverable', 'command', 'hchat-reply', 'notification'].includes(channel))
    && (!message.activityTransient || messageChannels(message).includes('command'))
    && !String(message.source || '').startsWith('request-activity:'));
}

function conversationMessageTime(message) {
  const created = conversationTime(message.timestamp);
  const updated = isPublicCommentary(message) ? conversationTime(message.updatedAt) : null;
  return updated === null ? created : created === null ? updated : Math.max(created, updated);
}

/** HASHI's explicit-media notices carry their copy in attachments[], not in a body. */
function attachmentPreviewText(message) {
  return messagePreviewText({ attachments: visibleMessageAttachments(message.attachments) });
}

/** A small, bounded text projection, not a second HTML/Markdown renderer. */
export function conversationPreview(message) {
  const bounded = { ...message, content: String(message.content || message.text || '').slice(0, 4096),
    plainContent: message.plainContent ? String(message.plainContent).slice(0, 4096) : undefined };
  // The bubble shows the attachment's own caption, so the preview reads the same
  // copy instead of demanding a top-level body it never gets.
  let text = (String(bounded.content || '').trim() || bounded.plainContent)
    ? messagePreviewText(bounded)
    : attachmentPreviewText(message);
  if (normalizeContentFormat(message.contentFormat) === 'markdown' && !message.plainContent) {
    text = text
      .replace(/^\s*(`{3,}|~{3,})[^\n]*$/gm, '')
      .replace(/!?\[([^\]\n]+)\]\([^\n]*?\)/g, '$1')
      .replace(/(^|\n)\s{0,3}(?:#{1,6}\s+|>\s*|[-+*]\s+)/g, '$1')
      .replace(/(\*\*|__|~~)([^\n]+?)\1/g, '$2')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/(^|\W)\*([^*\n]+)\*(?=\W|$)/g, '$1$2')
      .replace(/(^|\W)_([^_\n]+)_(?=\W|$)/g, '$1$2');
  }
  // An explicit plain-text message promised its markers are literal; everything
  // else is a reading preview and must not show them.
  const literal = normalizeContentFormat(message.contentFormat) === 'plain-text';
  const flat = text.replace(/\s+/g, ' ').trim();
  return (literal ? flat : stripPreviewMarkup(flat)).slice(0, 280);
}

function compatibleRequestScope(left, right) {
  return !(left.sessionId && right.sessionId && left.sessionId !== right.sessionId)
    && !(left.runId && right.runId && left.runId !== right.runId)
    && !(left.contextGeneration != null && right.contextGeneration != null
      && left.contextGeneration !== right.contextGeneration);
}

// An answer is causally after its own input/public progress even when the browser's clock is
// ahead of HASHI or a source timestamp is missing. Use the input only to rank
// that completed request; never relabel the answer with the input's time.
export function conversationSummary(messages = []) {
  // A media notice has no body: its copy is the attachment caption, exactly what
  // the bubble renders.
  const candidates = messages.filter(message => isConversationMessage(message)
    && (String(message.content || message.text || message.plainContent || '').trim()
      || attachmentPreviewText(message)));
  // A peer's archived HChat receipt is not a turn of this conversation: the list
  // reads past it to the newest real exchange, exactly as the bubble does.
  const dialogue = candidates.filter(message => !isArchivedHchatReceipt(message));
  const receipts = candidates.filter(message => isArchivedHchatReceipt(message));
  const inputs = new Map();
  for (const message of dialogue) {
    if ((message.role !== 'user' && !isPublicCommentary(message)) || !message.requestId) continue;
    if (!inputs.has(message.requestId)) inputs.set(message.requestId, []);
    inputs.get(message.requestId).push(message);
  }
  const answeredInputs = new Set();
  const answerOrderTimes = new Map();
  for (const message of dialogue) {
    if (message.role !== 'assistant' || message.presentationOnly
      || (message.kind !== 'final' && message.channel !== 'final')) continue;
    let time = conversationTime(message.timestamp);
    for (const input of inputs.get(message.requestId) || []) {
      if (!compatibleRequestScope(input, message)) continue;
      answeredInputs.add(input);
      const inputTime = conversationMessageTime(input);
      if (inputTime !== null) time = time === null ? inputTime : Math.max(time, inputTime);
    }
    answerOrderTimes.set(message, time);
  }
  let latest = null;
  let latestOrderTime = null;
  for (const message of dialogue) {
    if (answeredInputs.has(message)) continue;
    const time = answerOrderTimes.has(message)
      ? answerOrderTimes.get(message) : conversationMessageTime(message);
    if (!latest || (time !== null && (latestOrderTime === null || time >= latestOrderTime))
      || (time === null && latestOrderTime === null)) {
      latest = message;
      latestOrderTime = time;
    }
  }
  // Nothing but receipts: name the receipt and its sender, never its body.
  const receiptLatest = latest || receipts.reduce((newest, message) => {
    if (!newest) return message;
    const left = conversationMessageTime(message);
    const right = conversationMessageTime(newest);
    return left !== null && (right === null || left >= right) ? message : newest;
  }, null);
  const receiptOnly = !latest && Boolean(receiptLatest);
  const shown = latest || receiptLatest;
  const latestTime = shown ? conversationMessageTime(shown) : null;
  return {
    message: shown,
    receiptOnly,
    receiptSender: receiptOnly ? hchatReplyAuthorLabel(hchatReplyOriginOf(receiptLatest)) : '',
    time: latestTime,
    timestamp: latestTime === null ? '' : new Date(latestTime).toISOString(),
    preview: latest ? conversationPreview(latest) : '',
  };
}

export function draftPreviewText(draft, options = {}) {
  const text = typeof draft === 'string' ? draft : (draft?.text || '');
  const attachments = Array.isArray(draft?.attachments) ? draft.attachments : [];
  const baseText = typeof text === 'string' && text.trim() ? conversationPreview({ role: 'user', content: text }) : '';
  if (!attachments.length) return baseText;
  const hasImage = attachments.some((a) => (
    a?.type === 'upload' && (a.file?.type?.startsWith('image/') || a.previewUrl)
  ) || (
    a?.type === 'path' && (a.attachment?.thumbnail_data_url || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(a.attachment?.name || ''))
  ));
  const prefix = hasImage
    ? (options.imagePrefix || '[图片]')
    : (options.attachmentPrefix || '[附件]');
  return baseText ? `${prefix} ${baseText}` : prefix;
}

export function conversationRows(agents = [], stateMap = {}, recency = {}, drafts = {}) {
  return agents.map((agent, index) => {
    const state = stateMap[agent.id] || {};
    const liveSummary = conversationSummary(state.messages || []);
    const indexedSummary = state.previewSummary;
    const indexedMatches = indexedSummary?.indexed === true
      && (!state.sessionId || indexedSummary.sessionId === state.sessionId)
      && (state.contextGeneration == null || indexedSummary.contextGeneration === state.contextGeneration)
      && (!state.transcriptGeneration || indexedSummary.transcriptGeneration === state.transcriptGeneration);
    // The older-message pager only exhausts canonical history. The transcript
    // may still contain legacy dialogue that the matching sidebar index found.
    const unverifiedReceipt = liveSummary.receiptOnly && state.previewHistoryComplete !== true;
    const useIndexed = indexedMatches && (unverifiedReceipt || (!liveSummary.message && !state.hasTranscriptSnapshot));
    const summary = useIndexed
      ? { message: null, preview: indexedSummary.receiptOnly ? '' : indexedSummary.preview,
        receiptOnly: indexedSummary.receiptOnly === true,
        receiptSender: indexedSummary.receiptOnly ? (indexedSummary.receiptSender || '') : '',
        timestamp: indexedSummary.timestamp || '', time: conversationTime(indexedSummary.time) }
      : unverifiedReceipt ? conversationSummary() : liveSummary;
    const cached = Object.hasOwn(recency, agent.id) ? recency[agent.id]?.at : null;
    const knownTime = Number.isSafeInteger(cached) && cached >= 0 && cached <= 8.64e15 ? cached : null;
    // Cache affects ordering only, never the preview's displayed message time.
    const sortTime = knownTime === null ? summary.time : Math.max(summary.time ?? 0, knownTime);
    const rawDraft = drafts?.[agent.id] || '';
    const draftText = draftPreviewText(rawDraft);
    const hasDraft = Boolean(draftText);
    const draftActivityTime = hasDraft ? conversationTime(rawDraft?.activityAt) : null;
    const activityTime = draftActivityTime === null ? sortTime : Math.max(sortTime ?? 0, draftActivityTime);
    return { agent, index, ...summary, sortTime, activityTime, hasDraft, draftText };
  }).sort((a, b) => {
    if (a.activityTime === null && b.activityTime !== null) return 1;
    if (a.activityTime !== null && b.activityTime === null) return -1;
    return (b.activityTime ?? 0) - (a.activityTime ?? 0) || a.index - b.index;
  });
}

export function visibleConversationRows(rows = [], showInactiveAgents = true) {
  return showInactiveAgents ? rows : rows.filter((row) => isAgentActive(row.agent));
}

const TERMINAL_REQUEST_PHASES = new Set(['complete', 'failed', 'cancelled']);

function runtimeRequestIdentity(agent = {}) {
  const meta = agent.current_request_meta ?? agent.currentRequestMeta;
  if (typeof meta === 'string') {
    const requestId = meta.trim();
    return requestId ? { requestId, sessionId: '', contextGeneration: null } : null;
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const requestId = String(meta.request_id || meta.requestId || '').trim();
  if (!requestId) return null;
  return {
    requestId,
    sessionId: String(meta.hashi_session_id || meta.session_id || meta.sessionId || '').trim(),
    contextGeneration: meta.context_generation ?? meta.contextGeneration ?? null,
  };
}

function compatibleRuntimeRequestScope(identity, state, candidate = {}) {
  const sessionId = String(candidate.sessionId || state?.sessionId || '').trim();
  if (identity.sessionId && sessionId && identity.sessionId !== sessionId) return false;
  const contextGeneration = candidate.contextGeneration ?? state?.contextGeneration ?? null;
  return identity.contextGeneration == null || contextGeneration == null
    || String(identity.contextGeneration) === String(contextGeneration);
}

function terminalRequestPresentation(state, identity) {
  const record = state?.requestPresentations?.[identity.requestId];
  return record && compatibleRuntimeRequestScope(identity, state, record)
    && TERMINAL_REQUEST_PHASES.has(record.phase) ? record : null;
}

function terminalRuntimeRequestKnown(state, identity) {
  if (terminalRequestPresentation(state, identity)) return true;
  return (state?.messages || []).some(message => message?.requestId === identity.requestId
    && (message.kind === 'final' || message.channel === 'final')
    && compatibleRuntimeRequestScope(identity, state, message));
}

const SHADOW_REPLY_WINDOW_MS = 15 * 60 * 1000;
// The shadow relay answers out of band through `/api/admin/notify`; that notice
// is the only visible evidence that the real work has come back.
const OUT_OF_BAND_REPLY_CHANNELS = new Set(['notification', 'hchat-reply']);
// A rejected send never reached the inbox: its question is not in flight.
const UNDELIVERED_DELIVERY_STATES = new Set(['failed']);
// A slash command runs inside HASHI Core and is never handed to the shadow
// inbox: it can neither open a relay wait nor answer one. A row only counts as a
// command while nothing on it records that the same line went out as chat:
// - the controller stamps an accepted/queued send with the Run it opened
//   (markPreparedMessageAccepted, queuedMessage); a command keeps neither, so a
//   "/version" the user sent with a file still waits while its row is pending;
// - the compat transcript parser drops the path-directions envelope from the
//   visible text but keeps `pathDirections`, so an old path turn keeps its send
//   fact after the conversion;
// - an attachment is ordinary chat by the sender's own rule
//   (shouldDispatchCommandMenu).
// A line HASHI itself labelled `command` stays a command either way.
const CHAT_QUEUE_DELIVERY_STATES = new Set(['queued']);
function wentOutAsChat(message) {
  return (Array.isArray(message.attachments) && message.attachments.length > 0)
    || Boolean(String(message.requestId || message.request_id || '').trim())
    || Boolean(message.pathDirections || message.path_directions)
    || CHAT_QUEUE_DELIVERY_STATES.has(presentationName(message.deliveryState));
}

const isShadowCommand = message => message.role === 'user'
  && isCommandInput(messagePreviewText(message))
  && (messageChannels(message).includes('command') || !wentOutAsChat(message));

/** A `shadow` agent hands the question to an external inbox and goes quiet: the
 *  real answer arrives later on the `notification` channel. Until then the user's
 *  last question is open, so the existing typing indicator stays on — bounded in
 *  time so an old conversation cannot spin forever. */
export function isShadowAgentAwaitingReply(agent, state, now = Date.now()) {
  if (!isShadowBackend(agent)) return false;
  const messages = (state?.messages || []).filter(isConversationMessage);
  const asked = messages.findLastIndex(message => message.role === 'user' && !isShadowCommand(message));
  if (asked < 0) return false;
  const question = messages[asked];
  // A rejected send is already visibly failed; nothing is waiting on the relay.
  if (UNDELIVERED_DELIVERY_STATES.has(presentationName(question.deliveryState))) return false;
  const askedAt = conversationMessageTime(question);
  if (askedAt === null || now - askedAt > SHADOW_REPLY_WINDOW_MS) return false;
  return !messages.slice(asked + 1).some(message => !isHashiSystemReceipt(message)
    && messageChannels(message).some(channel => OUT_OF_BAND_REPLY_CHANNELS.has(channel)));
}

export function isConversationAgentWorking(agent, state) {
  const runtimeRequest = runtimeRequestIdentity(agent);
  const activeRequestId = String(state?.activeRequestId || '').trim();
  // A cleared/older registry identity cannot keep a known-ended local request busy.
  // Require the authoritative execution receipt and the exact conversation scope;
  // a rendered answer alone does not establish that execution has terminated.
  const localTerminal = activeRequestId && state?.sessionId && state.contextGeneration != null
    ? terminalRequestPresentation(state, { requestId: activeRequestId,
      sessionId: state.sessionId, contextGeneration: state.contextGeneration }) : null;
  const localExecutionEnded = localTerminal?.executionTerminal === true
    && localTerminal.sessionId === state.sessionId
    && localTerminal.contextGeneration != null
    && String(localTerminal.contextGeneration) === String(state.contextGeneration);
  const localTyping = state?.isTyping && !localExecutionEnded;
  // A newly accepted local request wins over an older runtime snapshot.
  if (localTyping && activeRequestId
      && runtimeRequest?.requestId !== activeRequestId) return true;
  // Final delivery and the list preview now converge on the same request
  // lifecycle. A delayed runtime poll cannot revive an exact finished request.
  if (runtimeRequest && terminalRuntimeRequestKnown(state, runtimeRequest)) return false;
  // A shadow relay has no live Run to report; its own reply is only the
  // inbox acknowledgement, so the open question keeps the indicator on.
  return Boolean(localTyping || agent?.is_generating || isShadowAgentAwaitingReply(agent, state));
}

export function conversationLoadLabel(state, ui, hasPreview = false) {
  const indexed = state?.previewSummary?.indexed === true;
  if (state?.historyStatus === 'inactive') return hasPreview ? '' : indexed ? ui.chatHistoryEmpty : ui.chatHistoryInactive;
  if (state?.historyStatus === 'deferred') return hasPreview ? '' : indexed ? ui.chatHistoryEmpty : ui.chatHistoryDeferred;
  if (state?.historyStatus === 'error') return hasPreview || indexed ? ui.chatHistoryStale : ui.chatHistoryFailed;
  if (hasPreview) return '';
  if (!state?.hasTranscriptSnapshot || state?.historyStatus === 'loading') {
    return indexed ? ui.chatHistoryEmpty : ui.chatHistoryLoading;
  }
  return ui.chatHistoryEmpty;
}

export function conversationMessageKey(message) {
  if (!message) return '';
  return message.messageRef || message.optimisticId
    || JSON.stringify([message.sessionId || '', message.role, message.timestamp || '', message.content || '']);
}
