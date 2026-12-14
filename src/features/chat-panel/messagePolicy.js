import { telegramHtmlText } from './telegramHtmlPolicy.js';
import { normalizeQuotedReply, parseQuotedReply } from '../../../shared/quoted_reply.js';
import { normalizeCommandMenu } from '../command-menu/commandMenuPolicy.js';
import { commandMessageTimes, transcriptMessageTimes } from './messageTimePolicy.js';
import { createBrowserUuid } from '../../browserId.js';

const CONTENT_FORMATS = new Set(['markdown', 'plain-text', 'telegram-html']);
const ATTACHMENT_FIELDS = [
  'attachment_id', 'message_id',
  'modality', 'kind', 'mime_type', 'filename', 'caption',
  'size_bytes', 'duration_ms', 'semantic_role',
];

function normalizeTranscriptAttachments(value) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((attachment) => {
    if (!attachment || typeof attachment !== 'object' || Array.isArray(attachment)) return [];
    const normalized = Object.fromEntries(ATTACHMENT_FIELDS
      .filter((field) => attachment[field] !== null && attachment[field] !== undefined
        && attachment[field] !== '')
      .map((field) => [field, attachment[field]]));
    return Object.keys(normalized).length ? [normalized] : [];
  });
}

function isVoiceTransportAttachment(attachment = {}) {
  return (attachment.semantic_role || attachment.semanticRole) === 'voice_message';
}

export function visibleMessageAttachments(attachments = [], { confirmedVoice = false } = {}) {
  if (!Array.isArray(attachments)) return [];
  return attachments.filter(attachment => !isVoiceTransportAttachment(attachment)
    || (confirmedVoice && Boolean(attachment.attachment_id && attachment.message_id)));
}

export function isConfirmedVoiceRecording(message, pendingConfirmation) {
  return message.role === 'user' && Boolean(String(message.content || '').trim())
    && !pendingConfirmation && !message.optimistic && !message.bodyTruncated
    && (message.attachments || []).some(attachment =>
      isVoiceTransportAttachment(attachment) && Boolean(attachment.attachment_id && attachment.message_id));
}

export function isVoiceTransportOnlyMessage(message = {}) {
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  return !message.content
    && !message.commandUI
    && attachments.length > 0
    && attachments.every(isVoiceTransportAttachment);
}

// Safe Voice writes the transport-only row before the person confirms the
// transcript. Until that row carries text the Agent has received nothing, so the
// conversation must show neither its thinking nor a "generation stopped" notice.
export function requestAwaitsVoiceConfirmation(messages, requestId) {
  if (!requestId || !Array.isArray(messages)) return false;
  return messages.some((message) => message.requestId === requestId
    && isVoiceTransportOnlyMessage(message));
}

// A slow transcription answers 202 `transcription_pending: true` and the Run is
// registered straight away, while its message row is still being written. That
// Run is not part of the conversation either: the Agent has nothing to work on
// until the transcript lands or the person confirms it (which clears the flag).
// Confirming on another device publishes this Run's user row with its text, and
// the transcript sync delivers it here. That row proves the message was sent even
// though this page never saw the confirmation response, so the pending flag must
// stop hiding the Agent at that moment instead of waiting for a local receipt.
export function voiceTranscriptSent(messages, requestId) {
  if (!requestId || !Array.isArray(messages)) return false;
  return messages.some((message) => message.requestId === requestId
    && message.role === 'user'
    && Boolean(String(message.content || '').trim()));
}

const VOICE_ENDED_PHASES = new Set(['complete', 'failed', 'cancelled']);
// Only the Run the conversation is actually waiting on may hold the Agent quiet.
// A pending voice Run that a newer turn has superseded (the person typed and sent
// through the same composer while the first recording was still transcribing) is
// no longer what the Agent is about to work on, so it must not hide that turn.
export function requestAwaitsVoiceTranscript(state = {}, messages = [], requestId = null) {
  const records = requestId
    ? [[requestId, (state.requestPresentations || {})[requestId]]]
    : Object.entries(state.requestPresentations || {});
  return records.some(([id, record]) => record?.voiceTranscriptionPending === true
    && !record.executionTerminal
    && !VOICE_ENDED_PHASES.has(record.phase)
    && !voiceTranscriptSent(messages, id));
}

export function normalizeContentFormat(value, fallback = 'markdown') {
  const normalized = String(value || '').trim().toLowerCase();
  return CONTENT_FORMATS.has(normalized) ? normalized : fallback;
}

// HASHI labels its own rendered receipts (`api.restart.*`, port probes) with
// `kind: system-receipt`. That label is the only reliable difference from a
// relayed answer: both arrive on the `notification` channel, from the same
// source, in the same format (Bazza1982/HASHI#344).
const SYSTEM_RECEIPT_KINDS = new Set(['system-receipt', 'system_receipt']);
export function isHashiSystemReceipt(message = {}) {
  return SYSTEM_RECEIPT_KINDS.has(String(message?.kind || '').trim().toLowerCase());
}

// A `shadow` agent relays the question to an external inbox and answers later
// through `/api/admin/notify`; HASHI never publishes a Message for that Run.
const SHADOW_BACKEND = 'shadow';
export function isShadowBackend(agent = {}) {
  return String(agent?.active_backend || agent?.activeBackend
    || agent?.backend || agent?.engine || '').trim().toLowerCase() === SHADOW_BACKEND;
}

export function commandContentFormat(message = {}) {
  const parseMode = String(
    message?.meta?.parse_mode
      || message?.meta?.parseMode
      || message?.parse_mode
      || message?.parseMode
      || '',
  ).trim().toLowerCase();
  if (parseMode === 'html') return 'telegram-html';
  if (parseMode === 'markdown' || parseMode === 'markdownv2') return 'markdown';
  return 'plain-text';
}

const PRIVATE_VISIBILITY_MARKERS = new Set(['hidden', 'internal', 'private']);
const INTERNAL_PRESENTATION_MARKERS = new Set([
  'thinking', 'reasoning', 'control', 'internal', 'hidden', 'tool', 'verbose', 'meter', 'private',
]);

function normalizePresentationMarker(value) {
  return String(value || '').trim().toLowerCase();
}

function isInternalMessageRecord(message = {}) {
  if ([message.presentationEnabled, message.presentation_enabled,
    message.admittedToWorkbench, message.admitted_to_workbench,
    message.hasVisibleContent, message.has_visible_content].includes(false)) {
    return true;
  }
  if ([message.hidden, message.isHidden, message.is_hidden].includes(true)) {
    return true;
  }
  if (PRIVATE_VISIBILITY_MARKERS.has(normalizePresentationMarker(message.visibility))) {
    return true;
  }
  const sourceChannel = String(message.source || '').startsWith('request-activity:')
    ? String(message.source).split(':')[1]
    : '';
  return [
    message.role,
    message.channel,
    message.activityChannel,
    message.presentationChannel,
    message.presentation_channel,
    message.kind,
    message.deliveryClass,
    message.delivery_class,
    sourceChannel,
  ].some((value) => INTERNAL_PRESENTATION_MARKERS.has(normalizePresentationMarker(value)));
}

function presentationFlags(message) {
  const flags = {};
  for (const [target, alias] of [['presentationEnabled', 'presentation_enabled'],
    ['admittedToWorkbench', 'admitted_to_workbench'], ['hasVisibleContent', 'has_visible_content']]) {
    const values = [message[target], message[alias]];
    if (values.includes(false)) flags[target] = false;
    else if (values.includes(true)) flags[target] = true;
  }
  if ([message.hidden, message.isHidden, message.is_hidden].includes(true)
      || PRIVATE_VISIBILITY_MARKERS.has(normalizePresentationMarker(message.visibility))) {
    flags.hidden = true;
  }
  const classes = [message.delivery_class, message.deliveryClass].filter(Boolean);
  const excluded = new Set(['internal', 'hidden', 'control', 'thinking', 'reasoning', 'private']);
  const deliveryClass = classes.find(value => excluded.has(normalizePresentationMarker(value))) || classes[0];
  if (deliveryClass) flags.deliveryClass = deliveryClass;
  return flags;
}

/** Normalize transcript and project-log messages at the UI boundary. */
export function normalizeMessages(messages = []) {
  return messages
    .map((message) => {
      const attachments = normalizeTranscriptAttachments(message.attachments);
      const menu = normalizeCommandMenu(message.command_ui || message.commandUI);
      const source = message.source || '';
      const contentFormat = normalizeContentFormat(message.content_format || message.contentFormat);
      const messageId = message.message_id || message.messageId;
      const messageRef = message.message_ref || message.messageRef || message.message_id || message.id || null;
      const rawContent = String(message.content || message.text || '');
      const visibleContent = contentFormat === 'telegram-html' ? telegramHtmlText(rawContent) : rawContent;
      const presentationOnly = message.history_eligible === false || message.historyEligible === false
        || message.presentation_only === true || message.presentationOnly === true;
      const declaredChannel = declaredMessageChannel(message);
      const streamMarker = !menu && message.role === 'assistant' && presentationOnly
        && ['status', 'command', 'commentary', 'thinking'].includes(declaredChannel)
        ? /^\s*(💬|💭)(?:\s|&nbsp;|\u00a0)/u.exec(visibleContent)?.[1] : null;
      const streamChannel = streamMarker === '💬' ? 'commentary'
        : streamMarker === '💭' ? 'thinking' : null;
      const content = streamChannel
        ? rawContent.replace(/^\s*(?:💬|💭)(?:\s|&nbsp;|\u00a0)*/u, '')
        : rawContent;
      return {
        role: streamChannel === 'thinking' ? 'thinking' : message.role,
        content,
        contentFormat,
        plainContent: streamChannel
          ? visibleContent.replace(/^\s*(?:💬|💭)\s*/u, '')
          : undefined,
        source,
        ...transcriptMessageTimes(message),
        messageRef,
        // Saved voice replies may still point to the original feed ID.
        ...(messageId && messageId !== messageRef ? { messageId } : {}),
        sessionId: message.session_id || message.sessionId || null,
        requestId: message.request_id || message.requestId || null,
        runId: message.run_id || message.runId || null,
        contextGeneration: message.context_generation ?? message.contextGeneration ?? null,
        channel: streamChannel || declaredChannel || (message.role === 'thinking' ? 'thinking' : null),
        kind: message.kind || null,
        revision: message.revision ?? message.sourceSequence ?? null,
        replacesId: message.replaces_id || message.replacesId || null,
        logicalAnswerId: message.logical_answer_id || message.logicalAnswerId || null,
        logicalId: message.logical_id || message.logicalId || (message.logical_answer_id && message.request_id ? `answer:${message.request_id}:${message.logical_answer_id}` : null),
        sourceSequence: message.source_sequence ?? null,
        canonical: message.canonical === true,
        presentationOnly,
        ...presentationFlags(message),
        ...(declaredChannel ? { presentationChannel: message.presentation_channel || message.presentationChannel || declaredChannel } : {}),
        ...(message.hchat_from_agent ? {
          hchatReplyFrom: {
            agent: String(message.hchat_from_agent).trim().toLowerCase(),
            instance: String(message.hchat_from_instance || '').trim().toUpperCase(),
          },
        } : {}),
        ...(message.activityChannel ? { activityChannel: message.activityChannel } : {}),
        ...(message.activityTransient === true ? { activityTransient: true } : {}),
        ...(streamChannel ? {
          activityChannel: message.activityChannel || streamChannel,
          activityTransient: true,
          streamPresentationEcho: true,
        } : {}),
        attachments,
        ...(message.path_directions === true || message.pathDirections === true
          ? { pathDirections: true } : {}),
        replyReference: normalizeQuotedReply(message.reply_reference || message.replyReference || {}),
        ...(menu ? { commandUI: menu, commandDeleted: message.op === 'delete' } : {}),
      };
    })
    .filter((message) => message.content || message.attachments.length || message.commandUI);
}

/** The archived HChat reply belongs to the peer, not to this Agent. */
export function hchatReplyAuthorLabel(from) {
  const agent = String(from?.agent || '').trim();
  if (!agent) return '';
  const instance = String(from?.instance || '').trim();
  // A sender reads once as `agent@instance`; a separator the sender already carries never doubles.
  return (instance ? `${agent}@${instance}` : agent).replace(/:+$/, '');
}

/** The channel a row declares: the app writes `channel`, a raw transcript keeps `presentation_channel`. */
export function declaredMessageChannel(message) {
  return message?.channel || message?.presentation_channel || message?.presentationChannel || null;
}

/** The peer that archived the reply: the UI names it `hchatReplyFrom`, a raw transcript `hchat_from_*`. */
export function hchatReplyOriginOf(message) {
  if (message?.hchatReplyFrom) return message.hchatReplyFrom;
  const agent = String(message?.hchat_from_agent || '').trim();
  if (!agent) return null;
  return {
    agent: agent.toLowerCase(),
    instance: String(message?.hchat_from_instance || '').trim().toUpperCase(),
  };
}

/** The archived HChat reply bubble and the list preview answer to one rule. */
export function isArchivedHchatReceipt(message) {
  return declaredMessageChannel(message) === 'hchat-reply';
}

/** A preview is one line of plain text: strip the markers a reader should never see. */
export function stripPreviewMarkup(text) {
  return String(text || '')
    .replace(/(\*\*|__|~~)([^\n]+?)\1/g, '$2')
    .replace(/`([^`\n]+)`/g, '$1');
}

export function makeOptimisticMessage(text) {
  return {
    role: 'user',
    content: text,
    source: 'ui',
    timestamp: new Date().toISOString(),
    optimistic: true,
    deliveryState: 'sending',
    optimisticId: `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  };
}

export function isCommandInput(text) {
  return /^\/\S/.test(parseQuotedReply(text).body.trim());
}

export function shouldDispatchCommandMenu(text, fileCount = 0, pathAttachmentCount = 0) {
  return isCommandInput(text) && fileCount === 0 && pathAttachmentCount === 0;
}

export function commandResultNotice(result = {}) {
  for (const candidate of [result?.message, result?.result?.message, result?.raw]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return '';
}

let commandReceiptSequence = 0;
function newCommandReceiptId() {
  // A local delivery identity is generated once at ingress, never from message
  // text or render time. The counter also keeps fallback IDs distinct locally.
  const nonce = createBrowserUuid();
  commandReceiptSequence += 1;
  return `${nonce}:${commandReceiptSequence}`;
}

export function normalizeCommandMessages(messages = [], receivedAt = new Date().toISOString()) {
  const deliveryReceiptId = newCommandReceiptId();
  return (Array.isArray(messages) ? messages : [])
    .map((message, index) => {
      if (!message?.text && message?.op !== 'delete') return null;
      const contentFormat = commandContentFormat(message);
      const content = String(message.text || '');
      const menu = normalizeCommandMenu(message.command_ui);
      return {
        role: 'assistant',
        content,
        contentFormat,
        plainContent: contentFormat === 'telegram-html' ? telegramHtmlText(content) : content,
        source: message.channel || 'system',
        ...commandMessageTimes(message, receivedAt),
        channel: 'command',
        activityTransient: true,
        deliveryReceiptId,
        messageRef: menu ? `command-ui:${menu.menu_id}`
          : message.message_ref || message.messageRef || message.message_id || message.id
            || `command-receipt:${deliveryReceiptId}:${index}`,
        ...(menu ? { commandUI: menu, commandDeleted: message.op === 'delete' } : {}),
      };
    })
    .filter(Boolean);
}

export function messagePreviewText(message = {}) {
  if (message.plainContent) return String(message.plainContent);
  if (normalizeContentFormat(message.contentFormat) === 'telegram-html') {
    return telegramHtmlText(message.content || '');
  }
  return String(message.content || message.text
    || message.attachments?.map((attachment) => attachment.caption || attachment.filename || attachment.kind)
      .filter(Boolean).join(', ')
    || '');
}

function normalizeMessageText(text) {
  return typeof text === 'string' ? text.replace(/\r\n/g, '\n').trim() : '';
}

/** Replace matching optimistic echoes before appending authoritative messages. */
export function reconcileMessages(existing = [], incoming = []) {
  if (!incoming.length) return existing;

  const remaining = [...existing];
  for (const message of incoming) {
    const optimisticIndex = remaining.findIndex(
      (candidate) => (
        candidate.optimistic
        && candidate.role === message.role
        && normalizeMessageText(candidate.content) === normalizeMessageText(message.content)
      ),
    );
    if (optimisticIndex >= 0) remaining.splice(optimisticIndex, 1);
  }

  return [...remaining, ...incoming];
}

/** Determine copy text and per-action menu eligibility for any rendered transcript message. */
export function messageActionCapabilities(message = {}, {
  readOnly = false,
  hasReplyHandler = false,
  hasPinTopHandler = false,
  hasPinCanvasHandler = false,
  hasParkHandler = false,
  hasReplyQuote = false,
  activityLines = null,
  deliveryErrorText = '',
} = {}) {
  const role = normalizePresentationMarker(message.role);
  const channel = normalizePresentationMarker(
    message.channel || message.activityChannel || message.presentationChannel || message.presentation_channel,
  );
  const commentary = role === 'assistant' && channel === 'commentary';
  const internalRecord = isInternalMessageRecord(message);
  const attachmentSummary = visibleMessageAttachments(message.attachments)
    .map((attachment) => attachment.caption || attachment.filename || attachment.modality || attachment.kind)
    .filter(Boolean)
    .join(', ');
  const activityText = Array.isArray(activityLines) && activityLines.length
    ? activityLines.join('\n')
    : '';
  const rawCopyText = message.content
    ? String(message.content)
    : message.plainContent
      ? String(message.plainContent)
      : activityText
        ? String(activityText)
        : deliveryErrorText
          ? String(deliveryErrorText)
          : attachmentSummary;
  const copyEligible = Boolean(String(rawCopyText || '').trim());
  const readText = String(message.plainContent || parseQuotedReply(message.content || '').body || '').trim();
  const pinEligible = !internalRecord
    && !message.optimistic
    && (!message.activityTransient || (commentary && Boolean(message.messageRef)));
  const replyEligible = Boolean(!internalRecord && !readOnly && hasReplyHandler && hasReplyQuote);
  const readEligible = Boolean(
    readText
    && !internalRecord
    && !['command', 'system', 'verbose', 'meter', 'speech'].includes(channel)
    && role !== 'meter'
    && !(role === 'activity' && channel !== 'error'),
  );
  const pinTopEligible = Boolean(hasPinTopHandler && pinEligible);
  const pinCanvasEligible = Boolean(hasPinCanvasHandler && pinEligible);
  const parkEligible = Boolean(hasParkHandler && !readOnly && !internalRecord);
  const menuEligible = Boolean(
    copyEligible
    || replyEligible
    || readEligible
    || pinTopEligible
    || pinCanvasEligible
    || parkEligible,
  );
  return {
    commentary,
    internalRecord,
    copyText: rawCopyText,
    readText,
    copyEligible,
    pinEligible,
    replyEligible,
    readEligible,
    pinTopEligible,
    pinCanvasEligible,
    parkEligible,
    menuEligible,
  };
}
