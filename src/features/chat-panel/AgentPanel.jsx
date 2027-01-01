import { useVoiceRecorder } from './useVoiceRecorder.js';
import { useHeightFold } from '../workbench-shell/useHeightFold.js';
import AttachmentTray from './AttachmentTray.jsx';
import AttachmentLightbox from './AttachmentLightbox.jsx';
import {
  assistantKeySequence, hasNewAssistantReply, transcriptSequenceMark,
} from './agentReplyBaseline.js';
import { operationFailureMessage } from '../../../shared/operation_failure_contract.js';
import { getVoiceText } from './voiceText.js';
import { attachmentTargetText } from './attachmentTargetText.js';
import { VoiceRecorderButton, VoiceRecorderStatus } from './VoiceRecorder.jsx';
import { useComposerNotice } from './useComposerNotice.js';
import PendingVoiceConfirmation, { pendingVoiceRequest } from './PendingVoiceConfirmation.jsx';
import { saveVoiceTranscriptDraft, clearVoiceTranscriptDraftMarker } from './voiceDraft.js';
import { useRunQuestions } from './RunQuestionCards.jsx';
import PermissionPrompt from './PermissionPrompt.jsx';
import DeferredAudioPlayer from './DeferredAudioPlayer.jsx';
import {
  IngressConfirmationNotice,
  IngressConfirmationPendingCount,
  isActiveIngressConfirmation,
} from './IngressConfirmationCards.jsx';
import { presentationNotice, presentationRequestId } from '../workbench-runtime/requestPresentationPolicy.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';
import CallEntryButtons from '../call/CallEntryButtons.jsx';
import CallEntryNote from '../call/CallEntryNote.jsx';
import { serviceSetupText } from '../call/serviceSetupText.js';
import { getCallText } from '../call/callText.js';
import { liveCallText } from '../live-call/liveCallText.js';
import { translateText } from '../translate/translateText.js';
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import CommandMenu from '../command-menu/CommandMenu.jsx';
import CommandPicker from '../command-menu/CommandPicker.jsx';
import CommandPanel from '../command-menu/CommandPanel.jsx';
import { getCommandPanelText } from '../command-menu/commandPanelText.js';
import { useCommandMenuContext } from '../command-menu/CommandMenuContext.jsx';
import { commandPickerVisibleFor, selectCommandText, slashMenuQuery } from '../command-menu/commandMenuPolicy.js';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useConversationScroll } from './useConversationScroll.js';
import { captureConversationAnchor, restoreConversationAnchor } from './conversationScrollPolicy.js';
import { isShadowAgentAwaitingReply } from '../chat-mode/conversationPolicy.js';
import chatResourcePolicy from '../../../electron/chat_resource_policy.mjs';
import EditableAgentIdentity from '../agent-registry/EditableAgentIdentity.jsx';
import { agentStatusTone, agentRegistryStatus, agentRequiresInternet } from '../agent-registry/agentRegistryPolicy.js';
import { getAgentRegistryText } from '../agent-registry/agentRegistryText.js';
import PinnedMessageBar from './PinnedMessageBar.jsx';
import ComposerIcon from './ComposerIcon.jsx';
import { useComposerIme, composerFocusGraceRemaining } from './useComposerIme.js';
import { useAutoDraftReply } from './useAutoDraftReply.js';
import AutoDraftSuggestions from './AutoDraftSuggestions.jsx';
import { getAutoDraftReplyText } from '../workbench-shell/autoDraftReplyText.js';
import {
  panelHandlerDispatchers, retainPanelInputs, stabilizePanelInputs,
} from './agentPanelIsolation.js';
import {
  composerImeIsIosLike, recordComposerImeDiagnostic as diagnoseIme,
} from './composerImeDiagnostics.js';
import AttachmentMenu from './AttachmentMenu.jsx';
import {
  HER_SINGLE_MODEL_SENTINEL,
  backendCatalogueForAgent,
  backendCommandFor,
  backendOptionsForAgent,
  decodeModelChoice,
  encodeModelChoice,
  effortOptionsForModel,
  findMatchingProviderModelChoice,
  isFixedRoleConfiguredBackend,
  isHerSingleModelSentinel,
  isHerV3Backend,
  modelChoicesForAgent,
  providerModelChoicesForBackend,
  preferredModelForBackend,
} from './modelCataloguePolicy.js';
import { runtimeConfigurationFromAgent } from '../workbench-runtime/runtimeSelectionPolicy.js';
import { activeChatRequestId } from './chatRequestPolicy.js';
import {
  hchatReplyAuthorLabel,
  isCommandInput,
  isVoiceTransportOnlyMessage,
  messageActionCapabilities,
  normalizeContentFormat,
  requestAwaitsVoiceConfirmation,
  requestAwaitsVoiceTranscript,
  shouldDispatchCommandMenu,
  visibleMessageAttachments,
  isConfirmedVoiceRecording,
} from './messagePolicy.js';
import { parseTelegramHtml, telegramNodesText } from './telegramHtmlPolicy.js';
import { CodeBlock } from './CodeBlock.jsx';
import { dayKey, daySeparatorLabel, deviceTimeZone, messageTimePresentation } from './messageTimePolicy.js';
import { playAudioFeedback, unlockAudioFeedback } from '../ui-experience/audioFeedback.js';
import { requestActivityDigestPresentation } from './requestActivityDigest.js';
import { thinkingDisplay } from './requestActivityPresentation.js';
import {
  ChatSendError,
  chatSendErrorSnapshot,
  commandDraftRestore,
  admissionSendErrorText,
  commandSendErrorText,
  compatibilitySendErrorText,
  noInternetSendErrorText,
  transferSendErrorText,
} from './chatSendError.js';
import { AttachmentViewer } from './AttachmentViewer.jsx';
import { attachmentDownloadUrl, attachmentPreviewKind, attachmentSourceUrl } from './attachmentViewerPolicy.js';
import { ConversationImage, ConversationMediaScope } from './ConversationMedia.jsx';
import { writeMessageClipboard, writePlainClipboard } from './messageClipboardPolicy.js';
import { MessageResourceScope, ResourceCopy } from './MessageResource.jsx';
import { applyCopiedResourcePaste, beginClipboardWrite } from './resourceClipboardPolicy.js';
import { copyableResource, resourceTextParts, preserveMessageResources } from './messageResourcePolicy.js';
import { linkifyBareBlackboardPaths } from './blackboardAutolink.js';
import { blackboardTargetFromHref } from '../blackboard/blackboardPolicy.js';
import {
  chatMessageGroupClass,
  chatMessageGroupPosition,
} from './chatVisualPresentation.js';
import { AgentAvatarFace } from '../agent-avatar/AgentAvatar.jsx';
import { useAgentAvatar } from '../agent-avatar/useAgentAvatar.js';
import { UserAvatarFace } from '../user-profile/UserProfile.jsx';
import { profileDisplayName } from '../user-profile/userProfilePolicy.js';
import {
  composerDraftKey,
  readComposerDraft,
  writeComposerDraft,
  clearComposerDraft,
  readComposerDraftAttachments,
  writeComposerDraftAttachments,
} from './composerDraftPolicy.js';
import {
  beginComposerDraftSend,
  captureDraftSendContext,
  capturePathSnapshots,
  clearDraftAfterSend,
  draftAttachmentIds,
  draftAttachmentsFromDescriptors,
  draftHasNewerDeviceEdit,
  getComposerDraftScope,
  pullDraftFromServer,
  readDraftAttachmentBlob,
  readRecoverableComposerDraftAttachments,
  recordComposerDraftLocalEdit,
  persistComposerDraftSnapshot,
  resolveDraftConflict,
  restoreDraftOnSendFailed,
  stageDraftAttachments,
  subscribeScopeDraft,
  syncDraftToServer,
} from './composerDraftSync.js';
import { getChatRuntimeText } from './chatRuntimeText.js';
import { readDraftJournal } from './composerDraftDevice.js';
import { emitDebugUiEvent, isUiObservabilityInstalled } from '../../uiObservability.js';
import { SearchIcon } from '../chat-search/SearchPanel.jsx';
import QuotedReplyCard from './QuotedReplyCard.jsx';
import {
  formatSpeechFailure,
  formatSpeechFallback,
} from './speechPresentation.js';
import { deleteReading, readExistingMessage, requestSavedSpeech as requestWorkbenchSpeech } from './readingPlayback.js';
import { voiceOwners, isInlineReading } from './voiceReplyOwner.js';
import { ReadingCard, savedReadingsLoadErrorVisible, useSavedReadings } from './ReadingCards.jsx';
import { readingText } from './readingText.js';
import { NoticeDismiss } from '../shared/NoticeDismiss.jsx';
import { createPortal } from 'react-dom';
import {
  copyableQuotedReplyText,
  encodeQuotedReply,
  normalizeQuotedReply,
  parseQuotedReply,
} from '../../../shared/quoted_reply.js';
import {
  MAX_CHAT_DRAFT_ATTACHMENTS,
  MAX_CHAT_DRAFT_ATTACHMENT_BYTES,
  MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES,
  fingerprintText,
} from '../../../shared/chat_draft_contract.js';

const EMPTY_QUOTE_UI = Object.freeze({});
const EMPTY_INGRESS_CONFIRMATIONS = Object.freeze([]);

// Matches the header's busy hint so both entrances read the same, and long
// enough to be read after the menu that launched it has closed.
const CALL_ENTRY_NOTE_MS = 4000;

function composerSubmissionText(value) {
  const raw = String(value ?? '');
  return /^\s*\/sys(?:@\S+)?(?:\s|$)/iu.test(raw) ? raw : raw.trim();
}

function reportRuntimeEvent(event, details = {}) {
  try {
    emitDebugUiEvent(`runtime.${event}`, details);
  } catch {}
}

function reportDraftEvent(event, details = {}) {
  if (!isUiObservabilityInstalled()) return;
  try {
    emitDebugUiEvent(`draft.${event}`, details);
  } catch {}
}

function uiNow() {
  return globalThis.performance?.now?.() ?? Date.now();
}

function formatSendError(error, ui = {}) {
  if (!error) return null;
  if (error === 'empty') return ui.sendFailedEmpty || '请输入消息或选择附件后再发送。';
  const operationText = operationFailureMessage(error?.details?.failureDetail || error?.failureDetail);
  if (operationText) return operationText;
  const noInternetText = noInternetSendErrorText(error, ui);
  if (noInternetText) return noInternetText;
  const admissionText = admissionSendErrorText(error, ui);
  if (admissionText) return admissionText;
  const commandText = commandSendErrorText(error, ui);
  if (commandText) return commandText;
  const compatibilityText = compatibilitySendErrorText(error, ui);
  if (compatibilityText) return compatibilityText;
  const transferText = transferSendErrorText(error, ui);
  if (transferText) return transferText;
  const errStr = String(error?.message || error || '');
  if (errStr.includes('413') || errStr.includes('too_large') || errStr.includes('attachments_too_large')) {
    return ui.attachmentTooLarge || '附件超出允许的大小限制。';
  }
  return ui.sendFailedGeneric || '未能确认消息发送结果，请先检查会话记录，再决定是否重试。';
}

function useMessageCalendar(visible) {
  const [calendar, setCalendar] = useState(() => ({ now: new Date().toISOString(), timeZone: deviceTimeZone() }));
  useEffect(() => {
    if (!visible) return undefined;
    const update = () => {
      if (document.visibilityState === 'hidden') return;
      const next = { now: new Date().toISOString(), timeZone: deviceTimeZone() };
      setCalendar((previous) => previous.timeZone === next.timeZone
        && dayKey(previous.now, previous.timeZone) === dayKey(next.now, next.timeZone) ? previous : next);
    };
    update();
    const timer = setInterval(update, 60000);
    document.addEventListener('visibilitychange', update);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, [visible]);
  return calendar;
}
async function copyPlainText(value) { return writePlainClipboard(value); }

function safeMessageUrl(value, key, node) {
  return chatResourcePolicy.normalizeResourceRef(node?.properties?.['data-message-copy-target'] ?? value)?.target || '';
}

function MessageLink({ href, copyTarget = href, copyOnly = false, children, ui, ...props }) {
  // A blackboard deep link is an in-app route rather than a file to copy or open:
  // it stays a plain anchor so the document-level interception opens the board on
  // every viewport, phones included.
  const blackboard = useMemo(
    () => blackboardTargetFromHref(copyTarget || href),
    [copyTarget, href],
  );
  const [failed, setFailed] = useState(false);
  // Every hook runs on every render: the board condition decides the output, never
  // which hooks run. A message updated from a plain link to a board link otherwise
  // unmounts the transcript with "Rendered fewer hooks than expected".
  const resource = useMemo(
    () => chatResourcePolicy.normalizeResourceRef(copyTarget),
    [copyTarget],
  );
  if (blackboard) return <a {...props} href={blackboard.href} data-blackboard-link="">{children}</a>;
  if (!resource) return <span>{children}</span>;
  if (copyOnly || !chatResourcePolicy.isLocalResource(resource)) {
    const desktop = copyOnly ? <span>{children}</span>
      : <a {...props} href={resource.target} target="_blank" rel="noreferrer">{children}</a>;
    return <ResourceCopy target={copyTarget} ui={ui} desktop={desktop}>{children}</ResourceCopy>;
  }

  const openResource = async (event) => {
    event.preventDefault();
    setFailed(false);
    try {
      const result = await window.hashiWorkbench?.openChatResource({ target: resource.target });
      if (!result?.ok) setFailed(true);
    } catch (error) {
      console.debug('[workbench.ui] local resource open unavailable', {
        exception_type: error?.constructor?.name || 'Error',
      });
      setFailed(true);
    }
  };

  return <ResourceCopy target={copyTarget} ui={ui} desktop={
    <span className="msg-resource-action">
      <a {...props} href={resource.target} onClick={openResource}>{children}</a>
      {failed ? <span className="msg-resource-error" role="status">{ui.resourceOpenFailed}</span> : null}
    </span>
  }>{children}</ResourceCopy>;
}

function InlineResourceCode({ children, ui, ...props }) {
  const code = <code {...props}>{children}</code>;
  const target = copyableResource(typeof children === 'string' ? children : '');
  return target ? <ResourceCopy target={target} ui={ui} desktop={code}>{code}</ResourceCopy> : code;
}

function ResourceText({ value, ui }) {
  return resourceTextParts(value).map((part, index) => typeof part === 'string' ? part
    : <MessageLink key={index} href={part.target} copyOnly ui={ui}>{part.target}</MessageLink>);
}

function preserveMarkdownLineBreaks() {
  return (tree) => {
    const visit = (node) => {
      if (!Array.isArray(node.children)) return;
      const children = [];
      for (const child of node.children) {
        if (child?.type === 'text' && /\r?\n/u.test(child.value || '')) {
          const lines = String(child.value).split(/\r?\n/u);
          lines.forEach((line, index) => {
            if (line) children.push({ ...child, value: line });
            if (index < lines.length - 1) {
              children.push({ type: 'break', position: child.position });
            }
          });
          continue;
        }
        visit(child);
        children.push(child);
      }
      node.children = children;
    };
    visit(tree);
  };
}

function MarkdownMessage({ content, ui }) {
  const components = useMemo(() => ({
    a: ({ node, 'data-message-copy-target': raw, 'data-message-copy-only': copyOnly, ...props }) => <MessageLink {...props}
      copyTarget={raw ?? node.properties?.['data-message-copy-target'] ?? props.href}
      copyOnly={Boolean(copyOnly ?? node.properties?.['data-message-copy-only'])} ui={ui} />,
    // react-markdown v10 identifies blocks through the pre AST renderer;
    // code no longer receives an inline flag. Copy its text node directly.
    pre: ({ node }) => {
      const code = node.children.find((child) => child.tagName === 'code');
      const languageClass = code?.properties?.className?.find((name) => name.startsWith('language-'));
      return <CodeBlock code={(code?.children || []).map((child) => child.value || '').join('')}
        language={languageClass?.slice('language-'.length) || ''} ui={ui} />;
    },
    code: ({ node, className, children, ...props }) => (
      <InlineResourceCode className={`md-inline-code ${className || ''}`.trim()} {...props} ui={ui}>{children}</InlineResourceCode>
    ),
  }), [ui]);
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, preserveMessageResources, preserveMarkdownLineBreaks, linkifyBareBlackboardPaths]}
      urlTransform={safeMessageUrl}
      components={components}
    >
      {content || ''}
    </ReactMarkdown>
  );
}

function renderTelegramNode(node, key, ui, inResource = false) {
  if (node.type === 'text') return inResource ? node.value : <ResourceText key={key} value={node.value} ui={ui} />;
  if (node.type === 'break') return <br key={key} />;
  if (node.type === 'pre') {
    const language = node.language || node.children?.find((child) => child.type === 'code')?.language || '';
    return (
      <CodeBlock key={key} code={telegramNodesText(node.children || [])} language={language} ui={ui} />
    );
  }
  const children = (node.children || []).map(
    (child, index) => renderTelegramNode(child, `${key}-${index}`, ui, inResource || ['link', 'code'].includes(node.type)),
  );
  switch (node.type) {
    case 'strong': return <strong key={key}>{children}</strong>;
    case 'emphasis': return <em key={key}>{children}</em>;
    case 'underline': return <span className="telegram-html-underline" key={key}>{children}</span>;
    case 'delete': return <del key={key}>{children}</del>;
    case 'code': return <InlineResourceCode className="md-inline-code" key={key} ui={ui}>{telegramNodesText(node.children || [])}</InlineResourceCode>;
    case 'blockquote': return <blockquote key={key}>{children}</blockquote>;
    case 'link': return <MessageLink href={node.href} key={key} ui={ui}>{children}</MessageLink>;
    case 'spoiler': return <span key={key}>{children}</span>;
    default: return children;
  }
}

function TelegramHtmlMessage({ content, ui }) {
  const nodes = useMemo(() => parseTelegramHtml(content), [content]);
  return (
    <div className="telegram-html-message">
      {nodes.map((node, index) => renderTelegramNode(node, `telegram-html-${index}`, ui))}
    </div>
  );
}

function messageChannelPrefix(message = {}) {
  const channel = String(message.activityChannel || message.channel || '').toLowerCase();
  const role = String(message.role || '').toLowerCase();
  if (channel === 'commentary') return '💬';
  if (channel === 'thinking' || channel === 'reasoning' || role === 'thinking' || role === 'reasoning') return '💭';
  return '';
}

function withChannelPrefix(content, prefix) {
  const body = String(content || '');
  if (!prefix || body.trimStart().startsWith(prefix)) return body;
  return `${prefix} ${body}`;
}

// Keep unchanged message bodies out of status, pin, and transcript updates.
const FormattedMessage = memo(function FormattedMessage({ content, contentFormat, ui, quoteUi = EMPTY_QUOTE_UI, channelPrefix = '' }) {
  const quoted = parseQuotedReply(content);
  const body = withChannelPrefix(quoted.body, channelPrefix);
  const normalizedFormat = normalizeContentFormat(contentFormat);
  let rendered;
  if (normalizedFormat === 'telegram-html') {
    rendered = <TelegramHtmlMessage content={body} ui={ui} />;
  } else if (normalizedFormat === 'plain-text') {
    rendered = <div className="plain-text-message">{body}</div>;
  } else {
    rendered = <MarkdownMessage content={body} ui={ui} />;
  }
  return <>
    {quoted.quote ? <QuotedReplyCard quote={quoted.quote} labels={quoteUi} locale={ui.chatMessageLocale} compact /> : null}
    {rendered}
  </>;
});

const UserMessageContent = memo(function UserMessageContent({
  content, contentFormat, ui, quoteUi = EMPTY_QUOTE_UI, replyReference = null,
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [canCollapse, setCanCollapse] = useState(false);
  const bodyRef = useRef(null);
  const structuredQuote = useMemo(
    () => normalizeQuotedReply(replyReference || {}),
    [replyReference],
  );
  const visibleContent = structuredQuote ? parseQuotedReply(content).body : content;

  useLayoutEffect(() => {
    const element = bodyRef.current;
    if (!element) return undefined;

    const measure = () => {
      if (isExpanded) return;
      const isOverflowing = element.scrollHeight > element.clientHeight + 4;
      setCanCollapse(isOverflowing);
    };

    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [content, isExpanded]);

  return (
    <div className="user-message-container">
      <div
        ref={bodyRef}
        data-message-copy-content="true"
        className={`user-message-body${!isExpanded ? ' is-clamped' : ' is-expanded'}${canCollapse && !isExpanded ? ' has-fade' : ''}`}
      >
        {structuredQuote ? <QuotedReplyCard quote={structuredQuote} labels={quoteUi}
          locale={ui.chatMessageLocale} compact /> : null}
        <FormattedMessage content={visibleContent} contentFormat={contentFormat} ui={ui} quoteUi={quoteUi} />
      </div>
      {canCollapse ? (
        <button
          type="button"
          className="user-message-toggle"
          data-ui-variant="quiet"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded((prev) => !prev)}
        >
          {isExpanded ? (ui.collapseMessage || 'Collapse ▴') : (ui.expandMessage || 'Expand ▾')}
        </button>
      ) : null}
    </div>
  );
});

const MessageAttachments = memo(function MessageAttachments({ agentId, attachments = [], onOpenAttachment, ui, visible, voiceTranscript, voiceTime }) {
  const presentedAttachments = visibleMessageAttachments(attachments, { confirmedVoice: Boolean(voiceTranscript) });
  if (!presentedAttachments.length) return null;
  return (
    <div className="msg-attachment-list">
      {presentedAttachments.map((attachment, index) => {
        const kind = attachment.modality || attachment.kind || 'file';
        const name = attachment.filename || attachment.caption || kind;
        const stream = attachment.localAudioStream;
        const recorded = (attachment.semantic_role || attachment.semanticRole) === 'voice_message';
        // Recordings can exceed the inline attachment limit. The download route
        // serves the same authorized bytes to the media element.
        const sourceUrl = stream?.cache.get(0)?.url || (recorded
          ? attachmentDownloadUrl(agentId, attachment) : attachmentSourceUrl(agentId, attachment));
        const previewUrl = attachmentPreviewKind(attachment) === 'image' ? sourceUrl : null;
        const canOpen = Boolean(sourceUrl);
        const voice = recorded || attachmentPreviewKind(attachment) === 'audio';
        const key = `${kind}:${attachment.attachment_id || name}:${index}`;
        if (voice) return <div className="voice-bubble-attachment" key={key}>
          <DeferredAudioPlayer sourceUrl={sourceUrl} stream={stream} voice ui={ui} name={ui.speechReply}
            visible={visible} timestamp={voiceTime} sizeBytes={recorded ? attachment.size_bytes : undefined}
            durationMs={attachment.duration_ms} autoPlay={Boolean(stream)}
            onDetails={!recorded && !stream && canOpen ? () => onOpenAttachment?.(presentedAttachments, index) : undefined}
            transcript={recorded ? voiceTranscript : attachment.caption !== attachment.filename ? attachment.caption : null} />
        </div>;
        return (
          <div className="msg-attachment" key={key}>
            {previewUrl ? (
              <button
                type="button"
                className="msg-attachment-open"
                aria-label={attachment.caption || attachment.filename || kind}
                onClick={() => onOpenAttachment?.(presentedAttachments, index)}
              >
                <ConversationImage
                  agentId={agentId} attachment={attachment}
                  className="msg-attachment-preview"
                  alt={attachment.caption || attachment.filename || kind}
                  loading="lazy"
                />
              </button>
            ) : null}
            <span className="msg-attachment-kind">{kind}</span>
            {previewUrl || !canOpen || stream ? (
              <span className="msg-attachment-name">{name}</span>
            ) : (
              <button type="button"
                className="msg-attachment-name msg-attachment-link"
                onClick={() => onOpenAttachment?.(presentedAttachments, index)}
              >
                {name}
              </button>
            )}
            {attachment.caption && attachment.caption !== name
              ? <span className="msg-attachment-caption">{attachment.caption}</span> : null}
          </div>
        );
      })}
    </div>
  );
});

const RequestActivityDigest = memo(function RequestActivityDigest({ presentation }) {
  return (
    <div className="request-activity-digest">
      {presentation.lines.map((line) => (
        <div className="request-activity-digest-line" key={line}>{line}</div>
      ))}
    </div>
  );
});

function optimisticMessageIsSending(message) {
  return Boolean(message?.optimistic && ['sending', 'queued'].includes(message?.deliveryState));
}

function optimisticMessageFailed(message) {
  return Boolean(message?.optimistic && message?.deliveryState === 'failed');
}

function quotedReplyForMessage(message, {
  agentId, sessionId, contextGeneration, assistantName, userName, systemName = 'System', fallbackText = '',
}) {
  const parsed = parseQuotedReply(message?.content || '');
  const text = String(message?.plainContent || parsed.body || fallbackText || '').trim();
  if (!text) return null;
  const role = message?.role === 'user' || message?.role === 'assistant' ? message.role : '';
  return {
    agentId,
    sessionId: message.sessionId || sessionId,
    contextGeneration: message.contextGeneration ?? contextGeneration,
    messageRef: message.messageRef || '',
    author: message?.role === 'user' ? userName : message?.role === 'assistant' ? assistantName : systemName,
    role,
    timestamp: message.timestamp || message.createdAt || '',
    text,
  };
}


function MessageActionMenu({
  menu, labels, onClose, onReply, onRead, onDeleteVoice, onCopy, onSelectText, onPinTop, onPinCanvas, onParkTopic,
}) {
  const menuRef = useRef(null);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });

  useLayoutEffect(() => {
    const node = menuRef.current;
    if (!node) return;
    const margin = 8;
    const bounds = node.getBoundingClientRect();
    const width = node.offsetWidth || bounds.width;
    const height = node.offsetHeight || bounds.height;
    const viewport = window.visualViewport;
    const viewportLeft = viewport?.offsetLeft || 0;
    const viewportTop = viewport?.offsetTop || 0;
    const viewportWidth = viewport?.width || window.innerWidth;
    const viewportHeight = viewport?.height || window.innerHeight;
    setPosition({
      left: Math.max(viewportLeft + margin,
        Math.min(menu.x, viewportLeft + viewportWidth - width - margin)),
      top: Math.max(viewportTop + margin,
        Math.min(menu.y, viewportTop + viewportHeight - height - margin)),
    });
    node.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [menu]);

  useEffect(() => {
    const closeFromOutside = (event) => {
      if (!menuRef.current?.contains(event.target)) onClose();
    };
    const closeFromKeyboard = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    };
    const closeFromViewport = () => onClose();
    document.addEventListener('pointerdown', closeFromOutside, true);
    document.addEventListener('keydown', closeFromKeyboard, true);
    window.addEventListener('resize', closeFromViewport);
    window.addEventListener('scroll', closeFromViewport, true);
    return () => {
      document.removeEventListener('pointerdown', closeFromOutside, true);
      document.removeEventListener('keydown', closeFromKeyboard, true);
      window.removeEventListener('resize', closeFromViewport);
      window.removeEventListener('scroll', closeFromViewport, true);
    };
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  const portalHost = menu.element?.closest?.('.simple-mode, .app') || document.body;
  return createPortal(
    <div ref={menuRef} className="msg-context-menu" role="menu"
      aria-label={labels.messageActions || 'Message actions'}
      style={{ left: position.left, top: position.top }}>
      {menu.replyEligible ? <button type="button" role="menuitem" onClick={onReply}>
        {labels.replyToMessage || 'Reply'}
      </button> : null}
      {menu.readEligible ? <button type="button" role="menuitem" disabled={menu.readPending} onClick={onRead}>
        {menu.readPending ? (labels.messageReadAloudPreparing || 'Preparing audio…')
          : (labels.messageReadAloud || 'Read aloud')}
      </button> : null}
      {menu.copyEligible ? <button type="button" role="menuitem" onClick={onCopy}>
        {labels.copyMessage || 'Copy message'}
      </button> : null}
      {menu.textSelectionEligible ? <button type="button" role="menuitem" onClick={onSelectText}>
        {labels.selectMessageText || 'Select text'}
      </button> : null}
      {menu.pinTopEligible ? <button type="button" role="menuitem" disabled={menu.pinnedToTop} onClick={onPinTop}>
        {menu.pinnedToTop ? labels.pinnedMessageToTop : labels.pinMessageToTop}
      </button> : null}
      {menu.pinCanvasEligible ? <button type="button" role="menuitem" onClick={onPinCanvas}>
        {labels.pinToCanvas}
      </button> : null}
      {menu.parkEligible ? <button type="button" role="menuitem" onClick={onParkTopic}>
        {labels.parkChatTopic || 'Park topic'}
      </button> : null}
      {menu.voice ? <button type="button" role="menuitem" onClick={onDeleteVoice}>
        {menu.deleteVoiceLabel}
      </button> : null}
    </div>,
    portalHost,
  );
}

// Draft input stays in AgentPanel. This boundary prevents each keystroke from
// traversing the transcript and reparsing Markdown. Pass existing references,
// not a freshly sliced message array or per-render wrapper callbacks.
export const ChatTranscript = memo(function ChatTranscript({
  agent,
  agentId,
  connectionId,
  connectionScope = '',
  sessionId,
  contextGeneration,
  displayName,
  backend,
  messages,
  isTyping,
  pinnedMessage,
  onPinMessage,
  onPinToTop,
  onReplyMessage,
  onParkTopic,
  ui,
  userProfile = null,
  quoteUi,
  historyNavigation = null,
  visible = true,
  scrollRequest = 0,
  captureRendered, onAcknowledgeRendered,
  onLoadOlder = null,
  olderHistoryStatus = 'idle',
  olderHistoryComplete = false,
  hasTranscriptSnapshot = false,
  readOnly = false,
  questionWorking = false,
  refreshMode = 'normal',
  localMenu = null,
  language = 'en',
  ingressConfirmations = EMPTY_INGRESS_CONFIRMATIONS,
  onIngressConfirmationDecision = null,
  confirmationUi = null,
  textSelectionTimeoutMs = 60_000,
}) {
  const questions = useRunQuestions({
    agentId, connectionId, connectionScope, sessionId, contextGeneration,
    locale: ui.chatMessageLocale || language, visible: visible && !readOnly && !historyNavigation,
    working: questionWorking, refreshMode,
  });
  const avatarAgent = useMemo(() => agent || { id: agentId, displayName }, [agent, agentId, displayName]);
  const userDisplayName = profileDisplayName(userProfile, ui.you);
  const { record: agentAvatar } = useAgentAvatar({
    agent: avatarAgent,
    connectionId,
    connectionScope,
    readOnly,
  });
  const showAssistantAvatar = agentAvatar?.mode !== 'none';
  const [historyWindowRequest, setHistoryWindowRequest] = useState(0);
  const presentationMessages = useMemo(
    () => messages.filter((message) => !isVoiceTransportOnlyMessage(message)),
    [messages],
  );
  const {
    chatRef, contentRef, visibleMessages, onScroll, jumpToLatest,
    showJump, hasNewMessages, following,
  } = useConversationScroll(presentationMessages, isTyping, visible, scrollRequest, !historyNavigation, historyWindowRequest);
  const olderHistoryAnchorRef = useRef(null);
  const retainedOlder = Boolean(visibleMessages[0] && presentationMessages.findIndex(message =>
    message === visibleMessages[0] || (message.messageRef && message.messageRef === visibleMessages[0].messageRef)) > 0);

  const handleLoadOlder = useCallback(async () => {
    if (historyNavigation || olderHistoryStatus === 'loading'
        || (!retainedOlder && (!onLoadOlder || olderHistoryComplete))) return;
    if (chatRef.current && !olderHistoryAnchorRef.current) {
      olderHistoryAnchorRef.current = captureConversationAnchor(chatRef.current);
    }
    if (!retainedOlder) await onLoadOlder(agentId);
    setHistoryWindowRequest(request => request + 1);
  }, [agentId, onLoadOlder, olderHistoryComplete, olderHistoryStatus, historyNavigation, retainedOlder, chatRef]);

  useEffect(() => {
    const element = chatRef.current;
    if (!visible || !element || (!retainedOlder && (!onLoadOlder || olderHistoryComplete)) || olderHistoryStatus === 'loading') return undefined;
    const checkScrollTop = () => {
      if (element.scrollTop <= 40 && !historyNavigation) {
        if (!olderHistoryAnchorRef.current) {
          olderHistoryAnchorRef.current = captureConversationAnchor(element);
        }
        void handleLoadOlder();
      }
    };
    element.addEventListener('scroll', checkScrollTop, { passive: true });
    return () => element.removeEventListener('scroll', checkScrollTop);
  }, [agentId, onLoadOlder, olderHistoryComplete, olderHistoryStatus, historyNavigation, retainedOlder, handleLoadOlder, chatRef, visible]);

  useLayoutEffect(() => {
    if (olderHistoryAnchorRef.current && chatRef.current) {
      restoreConversationAnchor(chatRef.current, olderHistoryAnchorRef.current);
      olderHistoryAnchorRef.current = null;
    }
  }, [visibleMessages]);

  useEffect(() => {
    if (olderHistoryStatus === 'error' || olderHistoryStatus === 'unavailable' || olderHistoryComplete) {
      olderHistoryAnchorRef.current = null;
    }
  }, [olderHistoryStatus, olderHistoryComplete]);
  const readSnapshot = captureRendered?.(agentId);
  useEffect(() => {
    if (!readSnapshot || !onAcknowledgeRendered) return undefined;
    let frame;
    const acknowledge = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const element = chatRef.current;
        if (visible && following && document.visibilityState === 'visible' && element?.clientHeight > 0
            && element.getClientRects().length && element.scrollHeight - element.scrollTop - element.clientHeight <= 32) {
          onAcknowledgeRendered(readSnapshot);
        }
      });
    };
    acknowledge();
    document.addEventListener('visibilitychange', acknowledge);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', acknowledge); };
  }, [readSnapshot, onAcknowledgeRendered, visible, following, chatRef]);
  const targetMessageRef = historyNavigation?.targetMessageRef || '';
  const locatedTarget = useRef('');
  const [historyActionNotice, setHistoryActionNotice] = useState('');
  const [pinState, setPinState] = useState({ key: null, status: null });
  const [copyState, setCopyState] = useState({ key: null, status: null });
  const copyAttemptRef = useRef(0);
  const copyTimerRef = useRef(null);
  const [actionMenu, setActionMenu] = useState(null);
  const longPressRef = useRef(null);
  const [textSelectionMode, setTextSelectionMode] = useState(false);
  const textSelectionTimerRef = useRef(null);
  const savedReadings = useSavedReadings(agentId, { readOnly });
  const activeReading = savedReadings.state.active;
  const readings = savedReadings.records.filter(record => !isInlineReading(record)
    || record.source?.context_generation == null || record.source.context_generation === ''
    || String(record.source.context_generation) === String(contextGeneration));
  if (activeReading && isInlineReading(activeReading) && activeReading.agent === agentId
      && activeReading.connectionId === connectionId
      && (!activeReading.source?.session_id || activeReading.source.session_id === sessionId)
      && (activeReading.source?.context_generation == null || activeReading.source.context_generation === ''
        || String(activeReading.source.context_generation) === String(contextGeneration))
      && !readings.some(record => record.id === activeReading.id)) {
    readings.push({ id: activeReading.id, reason: activeReading.reason, state: 'running',
      source: activeReading.source || {} });
  }
  const voiceByMessage = voiceOwners(presentationMessages, readings, sessionId, {
    visibleMessages: following ? presentationMessages : visibleMessages,
    activeId: activeReading?.asset
      && !['failed', 'stopped', 'ended'].includes(savedReadings.state.phase) ? activeReading.id : null,
  });

  const readingUi = readingText(language);
  const [deleteFailure, setDeleteFailure] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [readError, setReadError] = useState(null);
  const [viewer, setViewer] = useState(null);
  const endTextSelectionMode = useCallback(() => {
    clearTimeout(textSelectionTimerRef.current);
    textSelectionTimerRef.current = null;
    setTextSelectionMode(false);
  }, []);
  const startTextSelectionMode = useCallback(() => {
    clearTimeout(longPressRef.current?.timer);
    longPressRef.current = null;
    setActionMenu(null);
    clearTimeout(textSelectionTimerRef.current);
    setTextSelectionMode(true);
    textSelectionTimerRef.current = setTimeout(
      endTextSelectionMode,
      Number.isFinite(textSelectionTimeoutMs) ? Math.max(0, textSelectionTimeoutMs) : 60_000,
    );
  }, [endTextSelectionMode, textSelectionTimeoutMs]);
  useEffect(() => {
    setViewer(null);
    setActionMenu(null);
    endTextSelectionMode();
    setDeleteFailure(null);
    setReadError(null);
  }, [agentId, endTextSelectionMode, visible]);
  useEffect(() => {
    if (!textSelectionMode) return undefined;
    const finishAfterCopy = (event) => {
      const selection = window.getSelection?.();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const selectedText = range && chatRef.current?.contains(range.commonAncestorContainer)
        ? selection.toString()
        : '';
      if (!selectedText) return;
      try {
        if (event.clipboardData?.setData) {
          beginClipboardWrite(globalThis.document);
          event.clipboardData.setData('text/plain', selectedText);
          event.preventDefault();
        }
      } catch {
        // Keep the native copy path intact when WebKit refuses scripted clipboard data.
      }
      clearTimeout(textSelectionTimerRef.current);
      textSelectionTimerRef.current = setTimeout(endTextSelectionMode, 0);
    };
    document.addEventListener('copy', finishAfterCopy, true);
    return () => document.removeEventListener('copy', finishAfterCopy, true);
  }, [textSelectionMode, endTextSelectionMode, chatRef]);
  useEffect(() => {
    if (!visible || historyNavigation) endTextSelectionMode();
  }, [visible, historyNavigation, endTextSelectionMode]);
  useEffect(() => {
    copyAttemptRef.current += 1;
    clearTimeout(copyTimerRef.current);
    setCopyState({ key: null, status: null });
    return () => {
      copyAttemptRef.current += 1;
      clearTimeout(copyTimerRef.current);
      clearTimeout(longPressRef.current?.timer);
      clearTimeout(textSelectionTimerRef.current);
    };
  }, [agentId]);
  const openAttachmentViewer = useCallback((attachments, attachmentIndex) => {
    setViewer({ attachments, index: attachmentIndex });
  }, []);
  const calendar = useMessageCalendar(visible);
  const messageTimes = useMemo(() => visibleMessages.map((message) => messageTimePresentation(message, {
    timeZone: calendar.timeZone, locale: ui.chatMessageLocale, labels: ui,
  })), [visibleMessages, calendar.timeZone, ui]);
  const messageDayKeys = useMemo(() => messageTimes.map((messageTime) => messageTime.day), [messageTimes]);
  const [hiddenIngressConfirmationIds, setHiddenIngressConfirmationIds] = useState(() => new Set());
  const [expandedArchivedReceiptKeys, setExpandedArchivedReceiptKeys] = useState(() => new Set());
  const confirmationText = confirmationUi || ui;
  const ingressConfirmationById = useMemo(() => new Map(
    ingressConfirmations.map(item => [item.id, item]),
  ), [ingressConfirmations]);
  const visibleConfirmationIds = useMemo(() => new Set(
    visibleMessages.map(message => message.confirmationId).filter(Boolean),
  ), [visibleMessages]);
  const unmatchedPendingConfirmations = useMemo(() => ingressConfirmations.filter(item => (
    isActiveIngressConfirmation(item)
    && !visibleConfirmationIds.has(item.id)
    && !hiddenIngressConfirmationIds.has(item.id)
  )), [ingressConfirmations, visibleConfirmationIds, hiddenIngressConfirmationIds]);
  const hiddenPendingCount = useMemo(() => ingressConfirmations.filter(item => (
    isActiveIngressConfirmation(item) && hiddenIngressConfirmationIds.has(item.id)
  )).length, [ingressConfirmations, hiddenIngressConfirmationIds]);
  const hideIngressConfirmation = useCallback((confirmationId) => {
    setHiddenIngressConfirmationIds(current => {
      const next = new Set(current);
      next.add(confirmationId);
      return next;
    });
  }, []);
  const revealIngressConfirmations = useCallback(() => {
    setHiddenIngressConfirmationIds(new Set());
  }, []);
  const toggleArchivedReceipt = useCallback((messageKey) => {
    setExpandedArchivedReceiptKeys(current => {
      const next = new Set(current);
      if (next.has(messageKey)) next.delete(messageKey); else next.add(messageKey);
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    if (!targetMessageRef) { locatedTarget.current = ''; return; }
    if (!visible || !chatRef.current || !contentRef.current) return;
    const locationKey = historyNavigation?.key || `${agentId}:${targetMessageRef}`;
    if (locatedTarget.current === locationKey) return;
    const target = [...contentRef.current.querySelectorAll('[data-message-key]')]
      .find(node => node.dataset.messageKey === targetMessageRef);
    if (!target) return;
    const root = chatRef.current;
    root.scrollTop += target.getBoundingClientRect().top - root.getBoundingClientRect().top
      - Math.max(0, (root.clientHeight - target.clientHeight) / 2);
    target.focus({ preventScroll: true });
    locatedTarget.current = locationKey;
    reportRuntimeEvent('search_original_located', { agent_id: agentId, message_ref_scoped: true });
  }, [visible, targetMessageRef, historyNavigation?.key, visibleMessages, agentId, chatRef, contentRef]);

  const copyHistoricalMessage = async (message) => {
    try {
      const copied = await copyPlainText(copyableQuotedReplyText(message.content || ''));
      setHistoryActionNotice(copied ? quoteUi.copied : quoteUi.copyFailed);
    } catch { setHistoryActionNotice(quoteUi.copyFailed); }
  };

  const pinMessage = async (message, key) => {
    if (!onPinMessage || pinState.status === 'pending') return;
    setPinState({ key, status: 'pending' });
    try {
      await onPinMessage(message);
      setPinState({ key, status: 'accepted' });
    } catch (error) {
      console.debug('[workbench.ui] canvas pin unavailable', {
        exception_type: error?.constructor?.name || 'Error',
      });
      setPinState({ key, status: 'failed' });
    }
  };

  const copyMessage = async (message, key, source, fallbackText = '') => {
    const attempt = ++copyAttemptRef.current;
    clearTimeout(copyTimerRef.current);
    setCopyState({ key, status: 'pending' });
    const messageElement = source?.classList?.contains('msg') ? source : source?.closest?.('.msg');
    const content = messageElement?.querySelector('[data-message-copy-content]');
    const messageToCopy = message?.content ? message : { ...message, content: fallbackText };
    try {
      // A shortened live view must never become a shortened rich clipboard copy.
      const result = await writeMessageClipboard(messageToCopy, thinkingDisplay(messageToCopy).limited ? null : content);
      if (copyAttemptRef.current !== attempt) return;
      setCopyState({ key, status: result.ok ? 'copied' : 'failed' });
    } catch {
      if (copyAttemptRef.current !== attempt) return;
      setCopyState({ key, status: 'failed' });
    }
    copyTimerRef.current = setTimeout(() => {
      if (copyAttemptRef.current === attempt) setCopyState({ key: null, status: null });
    }, 1800);
  };

  const closeActionMenu = useCallback(() => setActionMenu(null), []);
  const cancelLongPress = () => {
    clearTimeout(longPressRef.current?.timer);
    longPressRef.current = null;
  };
  const cancelLongPressForPointer = (event) => {
    const press = longPressRef.current;
    if (!press || event?.pointerType === 'mouse') return;
    if (press.pointerId != null && event?.pointerId != null && press.pointerId !== event.pointerId) return;
    cancelLongPress();
  };
  const openMessageMenu = (event, details) => {
    if (textSelectionMode) {
      cancelLongPress();
      return;
    }
    event.preventDefault();
    const touchContext = event.pointerType === 'touch'
      || Boolean(event.sourceCapabilities?.firesTouchEvents)
      || Boolean(longPressRef.current);
    cancelLongPress();
    setActionMenu({
      ...details,
      x: event.clientX,
      y: event.clientY,
      element: event.currentTarget,
      textSelectionEligible: touchContext && details.copyEligible,
    });
  };
  const openMessageMenuFromKeyboard = (event, details) => {
    if (!((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu')) return;
    if (textSelectionMode) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    setActionMenu({
      ...details,
      x: bounds.left + Math.min(bounds.width, 32),
      y: bounds.top + Math.min(bounds.height, 32),
      element: event.currentTarget,
      textSelectionEligible: false,
    });
  };
  const beginLongPress = (event, details) => {
    if (event.pointerType === 'mouse' || textSelectionMode) return;
    cancelLongPress();
    const start = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    const element = event.currentTarget;
    const timer = setTimeout(() => {
      longPressRef.current = null;
      setActionMenu({ ...details, x: start.x, y: start.y, element, textSelectionEligible: details.copyEligible });
    }, 550);
    longPressRef.current = { timer, ...start };
  };
  const moveLongPress = (event) => {
    const press = longPressRef.current;
    if (!press || event.pointerType === 'mouse') return;
    if (press.pointerId != null && event.pointerId != null && press.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelLongPress();
  };
  const removeVoice = async () => {
    const voice = actionMenu.voice;
    closeActionMenu();
    if (!voice || readOnly || deletingId || voice.connection_id !== connectionId
        || voice.agent !== agentId || !readings.some(r => r.id === voice.id && isInlineReading(r))
        || !window.confirm(readingUi.confirmVoiceDelete)) return;
    setDeletingId(voice.id);
    setDeleteFailure(null);
    try { await deleteReading(voice); }
    catch { setDeleteFailure(voice.id); }
    finally { setDeletingId(null); }
  };
  const readMessage = async (message, key, readText = '') => {
    closeActionMenu();
    const text = String(readText || message?.plainContent || parseQuotedReply(message?.content || '').body || '').trim();
    if (!text) return;
    setReadError(null);
    try {
      const saved = voiceByMessage.get(message);
      if (saved?.parts?.length && saved.connection_id === connectionId && saved.agent === agentId) {
        await readExistingMessage(saved);
        return;
      }
      await requestWorkbenchSpeech(agentId, text, 'message_read_aloud', language, fetch, {
        connectionId, source: { session_id:message.sessionId || sessionId || '',
          message_key:key, context_generation:message.contextGeneration ?? contextGeneration ?? '' },
      });
    } catch (error) {
      if(error?.name!=='AbortError')setReadError({key,error});
    }
  };

  return (
    <MessageResourceScope><div className={'chat-transcript' + (textSelectionMode ? ' is-text-selection-mode' : '')}>
    {textSelectionMode ? <div className="chat-text-selection-banner" role="status">
      <span>{ui.textSelectionModeActive || 'Text selection is active for 60 seconds.'}</span>
      <button type="button" data-ui-variant="quiet" onClick={endTextSelectionMode}>
        {ui.exitTextSelectionMode || 'Exit'}
      </button>
    </div> : null}
    <div className="chat" data-question-pending={questions.waiting || undefined} data-voice-transcript={visible && !historyNavigation ? 'active' : 'inactive'} ref={chatRef} onScroll={onScroll} tabIndex={0} aria-label={ui.chatTranscriptLabel}>
      <div ref={contentRef}>
      {!historyNavigation && (visibleMessages.length > 0 || olderHistoryStatus === 'incomplete') && (olderHistoryComplete || olderHistoryStatus === 'incomplete' || olderHistoryStatus === 'loading' || olderHistoryStatus === 'error' || olderHistoryStatus === 'unavailable' || (Boolean(onLoadOlder) && hasTranscriptSnapshot)) ? (
        <div className="chat-history-header">
          {olderHistoryComplete && !retainedOlder ? (
            <div className="chat-history-status chat-history-complete" role="status">
              <span>{ui.chatOlderMessagesComplete || '已到顶部，没有更早的消息了'}</span>
            </div>
          ) : olderHistoryStatus === 'incomplete' && !retainedOlder ? (
            <div className="chat-history-status chat-history-unavailable" role="status">
              <span>{ui.chatOfflineEarlierUnavailable || 'Earlier messages may be unavailable offline. Reconnect to view the full history.'}</span>
            </div>
          ) : olderHistoryStatus === 'loading' ? (
            <div className="chat-history-status chat-history-loading" role="status">
              <span className="chat-history-spinner" aria-hidden="true" />
              <span>{ui.chatLoadingOlderMessages || '正在加载历史记录…'}</span>
            </div>
          ) : olderHistoryStatus === 'error' ? (
            <div className="chat-history-status chat-history-error">
              <button type="button" className="chat-history-retry-btn" data-ui-variant="quiet" onClick={handleLoadOlder}>
                {ui.chatLoadOlderFailed || '加载历史记录失败，点击重试'}
              </button>
            </div>
          ) : olderHistoryStatus === 'unavailable' ? (
            <div className="chat-history-status chat-history-unavailable">
              <button type="button" className="chat-history-unavailable-btn" data-ui-variant="quiet" onClick={handleLoadOlder}>
                {ui.chatHistoryUnavailable || '此连接暂不支持读取旧会话记录，点击重试'}
              </button>
            </div>
          ) : (
            <button type="button" className="chat-history-load-btn" data-ui-variant="quiet" onClick={handleLoadOlder}>
              {ui.chatLoadOlderMessages || '加载更早消息'}
            </button>
          )}
        </div>
      ) : null}
      {questions.interleave(visibleMessages, visibleMessages.map((message, idx) => {
        const messageKey = message.messageRef || message.optimisticId || `${message.role}-${message.timestamp || idx}`;
        const time = messageTimes[idx];
        const reply = voiceByMessage.get(message);
        // Replacing the row unmounts its media slot and pauses playback. Only the
        // React key follows the recording. Search, quotes and actions use messageKey.
        const rowKey = reply ? JSON.stringify(['voice', agentId, sessionId, contextGeneration, reply.id]) : messageKey;
        const voiceTime = time.iso ? <time dateTime={time.iso} title={time.full}>{time.time}</time> : null;
        const dateLabel = time.day && time.day !== messageTimes[idx - 1]?.day
          ? daySeparatorLabel(time.iso, { ...calendar, locale: ui.chatMessageLocale, labels: ui }) : null;
        const previousMessage = visibleMessages[idx - 1];
        const sessionBoundary = idx > 0 && message.sessionId && previousMessage?.sessionId
          && message.sessionId !== previousMessage.sessionId;
        const activityPresentation = message.activityDigest
          ? requestActivityDigestPresentation(message.activityDigest, ui) : null;
        const displayedThinking = thinkingDisplay(message);
        const deliveryFailed = optimisticMessageFailed(message);
        const deliveryErrorText = deliveryFailed
          ? formatSendError(message.deliveryError || 'send_failed', ui)
          : '';
        const baseCapabilities = messageActionCapabilities(message, {
          readOnly,
          hasReplyHandler: Boolean(onReplyMessage),
          hasPinTopHandler: Boolean(onPinToTop),
          hasPinCanvasHandler: Boolean(onPinMessage),
          hasParkHandler: Boolean(onParkTopic),
          hasReplyQuote: false,
          activityLines: activityPresentation?.lines,
          deliveryErrorText,
        });
        const replyQuote = !baseCapabilities.internalRecord ? quotedReplyForMessage(message, {
          agentId, sessionId, contextGeneration, assistantName: displayName, userName: userDisplayName,
          systemName: ui.system || 'System', fallbackText: baseCapabilities.copyText,
        }) : null;
        const capabilities = messageActionCapabilities(message, {
          readOnly,
          hasReplyHandler: Boolean(onReplyMessage),
          hasPinTopHandler: Boolean(onPinToTop),
          hasPinCanvasHandler: Boolean(onPinMessage),
          hasParkHandler: Boolean(onParkTopic),
          hasReplyQuote: Boolean(replyQuote),
          activityLines: activityPresentation?.lines,
          deliveryErrorText,
        });
        const { copyEligible, pinEligible } = capabilities;
        const voice = !readOnly && reply?.parts?.length && reply.connection_id === connectionId
          && reply.agent === agentId && !deletingId ? reply : null;
        const menuEligible = capabilities.menuEligible || Boolean(voice);
        const actionDetails = {
          voice, deleteVoiceLabel: readingUi.deleteVoice,
          message,
          key: messageKey,
          copyText: capabilities.copyText,
          readText: capabilities.readText,
          copyEligible,
          replyEligible: capabilities.replyEligible,
          readEligible: capabilities.readEligible,
          pinTopEligible: capabilities.pinTopEligible,
          pinCanvasEligible: capabilities.pinCanvasEligible,
          parkEligible: capabilities.parkEligible,
          pinnedToTop: false,
          quote: replyQuote,
        };
        const pinnedToTop = Boolean(
          pinnedMessage
          && pinnedMessage.sourceAgentId === agentId
          && pinnedMessage.messageKey === messageKey,
        );
        actionDetails.pinnedToTop = pinnedToTop;
        const channelPrefix = messageChannelPrefix(message);
        const archivedReceiptAuthor = message.channel === 'hchat-reply'
          ? hchatReplyAuthorLabel(message.hchatReplyFrom) : '';
        const archivedReceiptCollapsed = message.channel === 'hchat-reply'
          && !expandedArchivedReceiptKeys.has(messageKey);
        const groupPosition = chatMessageGroupPosition(
          visibleMessages,
          idx,
          messageDayKeys,
        );
        const visualRole = message.role === 'user' || message.role === 'assistant' ? message.role : '';
        const ingressConfirmation = message.confirmationId
          ? ingressConfirmationById.get(message.confirmationId)
          : null;
        const showIngressConfirmation = Boolean(
          ingressConfirmation
          && ingressConfirmation.state !== 'confirmed'
          && !hiddenIngressConfirmationIds.has(ingressConfirmation.id),
        );
        const voiceTranscript = isConfirmedVoiceRecording(message,
          Boolean(ingressConfirmation && ingressConfirmation.state !== 'confirmed')) ? (
            <UserMessageContent content={message.content} contentFormat={message.contentFormat}
              ui={ui} quoteUi={quoteUi} replyReference={message.replyReference} />
          ) : null;
        const formattedBody = message.content && message.role !== 'user' ? (
          <div className="message-copy-content" data-message-copy-content="true">
            <FormattedMessage content={message.content} contentFormat={message.contentFormat} ui={ui}
              quoteUi={quoteUi} channelPrefix={channelPrefix} />
          </div>
        ) : null;
        const compactVoice = (reply || voiceTranscript) && !activityPresentation && !displayedThinking.limited
          && !message.commandUI && !message.bodyTruncated
          && !archivedReceiptCollapsed && !deliveryFailed && !showIngressConfirmation
          && (message.attachments?.length || 0) === (voiceTranscript ? 1 : 0);
        return (
        <Fragment key={rowKey}>
        {dateLabel ? <div className="chat-day-separator" role="separator" aria-label={dateLabel}>
          <span aria-hidden="true">{dateLabel}</span>
        </div> : null}
        {sessionBoundary ? <div className="chat-session-boundary" role="separator">
          <span>{ui.chatSessionBoundary || 'New conversation'}</span>
        </div> : null}
        <div tabIndex={messageKey === targetMessageRef ? -1 : (menuEligible ? 0 : undefined)}
          className={`msg ${message.role}${message.channel === 'error' ? ' error' : ''}${message.channel === 'meter' && message.role !== 'meter' ? ' meter' : ''}${activityPresentation ? ' activity-digest' : ''}${message.commandDeleted ? " command-deleted" : ""}${messageKey === targetMessageRef ? ' is-search-target' : ''}${deliveryFailed ? ' has-delivery-error' : ''}${showIngressConfirmation ? ' has-ingress-confirmation' : ''}${chatMessageGroupClass(groupPosition)}`}
          data-voice-message={compactVoice ? 'true' : undefined}
          data-message-key={messageKey}
          onContextMenu={menuEligible ? (event) => openMessageMenu(event, actionDetails) : undefined}
          onKeyDown={menuEligible ? (event) => openMessageMenuFromKeyboard(event, actionDetails) : undefined}
          onPointerDown={menuEligible ? (event) => beginLongPress(event, actionDetails) : undefined}
          onPointerMove={menuEligible ? moveLongPress : undefined}
          onPointerUp={menuEligible ? cancelLongPressForPointer : undefined}
          onPointerCancel={menuEligible ? cancelLongPressForPointer : undefined}>
          {visualRole && (message.role === 'user' ? userProfile?.avatar?.mode !== 'none' : showAssistantAvatar) ? <span className="msg-avatar" aria-hidden="true">
            {message.role === 'user'
              ? <UserAvatarFace profile={userProfile} fallbackLabel={ui.you} />
              : <AgentAvatarFace agent={avatarAgent} record={agentAvatar} connectionId={connectionId} connectionScope={connectionScope} fallbackLabel={displayName} fallbackWhenUnavailable />}
          </span> : null}
          <div className="msg-header">
            {message.channel === 'hchat-reply' ? (
              <button type="button" className="chat-archived-receipt" data-hchat-reply-archived="true"
                aria-expanded={!archivedReceiptCollapsed}
                onClick={() => toggleArchivedReceipt(messageKey)}>
                <span className="chat-archived-receipt-caret" aria-hidden="true">{archivedReceiptCollapsed ? '▸' : '▾'}</span>
                <span className="chat-archived-receipt-label">{archivedReceiptAuthor ? `${archivedReceiptAuthor} · ` : ''}{ui.chatHchatReplyArchived || 'Archived receipt · no action needed'}</span>
                {archivedReceiptCollapsed ? <span className="chat-archived-receipt-time">{time.iso
                  ? <time dateTime={time.iso} title={time.full}>{time.time}</time>
                  : ui.chatTimeUnknown}</span> : null}
              </button>
            ) : (
            <b>{activityPresentation
              ? `${displayName} · ${activityPresentation.phase}${activityPresentation.duration ? ` | ${activityPresentation.duration}` : ''}`
              : message.role === 'user'
              ? userDisplayName
              : message.role === 'activity'
                  ? `${displayName} ⚙`
                  : message.role === 'meter' || message.channel === 'meter'
                    ? `${displayName} 📊`
                    : displayName}:</b>
            )}
          </div>
          <div className="msg-content" hidden={archivedReceiptCollapsed}>
            {displayedThinking.limited ? (
              <div className="message-copy-content" data-message-copy-content="true">
                <p className="chat-runtime-notice">{ui.chatThinkingPreview}</p>
                {message.bodyTruncated ? <p className="chat-runtime-notice">{ui.chatActivityTruncated}</p> : null}
                <div className="chat-truncated-body">{withChannelPrefix(displayedThinking.text, channelPrefix)}</div>
                <button type="button" data-ui-variant="quiet" data-copy-exclude
                  onClick={(event) => void copyMessage(message, messageKey, event.currentTarget)}>
                  {ui.chatCopyAvailableText}
                </button>
              </div>
            ) : message.bodyTruncated ? (
              <div className="message-copy-content" data-message-copy-content="true">
                <p className="chat-runtime-notice">{message.source === 'frontend-feed:answer-preview'
                  ? ui.chatAnswerPreviewTruncated : ui.chatActivityTruncated}</p>
                <div className="chat-truncated-body">{activityPresentation
                  ? <RequestActivityDigest presentation={activityPresentation} />
                  : withChannelPrefix(message.content, channelPrefix)}</div>
              </div>
            ) : activityPresentation
              ? (
                <div className="message-copy-content" data-message-copy-content="true">
                  <RequestActivityDigest presentation={activityPresentation} />
                </div>
              )
              : message.content && !voiceTranscript && !compactVoice
                ? (message.role === 'user' ? (
                    <UserMessageContent content={message.content} contentFormat={message.contentFormat}
                      ui={ui} quoteUi={quoteUi} replyReference={message.replyReference} />
                  ) : formattedBody)
                : null}
            {message.offlineContentTruncated ? <p className="chat-runtime-notice" role="status">
              {ui.chatOfflineMessageTruncated || 'This offline copy is shortened. Reconnect to view the full message.'}
            </p> : null}
            <MessageAttachments key={JSON.stringify([connectionId, agentId, sessionId, contextGeneration])}
              agentId={agentId} attachments={message.attachments} voiceTranscript={voiceTranscript} voiceTime={compactVoice ? voiceTime : null}
              visible={visible && !viewer && !historyNavigation && !archivedReceiptCollapsed}
              onOpenAttachment={openAttachmentViewer} ui={ui} />
            {reply && deleteFailure === reply.id ? <span role="alert">{readingUi.voiceDeleteFailed}</span> : null}
            {reply ? <ReadingCard key={reply.id} reading={reply} language={language} timestamp={voiceTime}
              portalActions={menuEligible ? {
                contextmenu: event => openMessageMenu(event, actionDetails),
                keydown: event => openMessageMenuFromKeyboard(event, actionDetails),
                pointerdown: event => beginLongPress(event, actionDetails),
                pointermove: moveLongPress, pointerup: cancelLongPressForPointer, pointercancel: cancelLongPressForPointer,
              } : null}
              transcript={compactVoice && !voiceTranscript ? (message.role === 'user'
                ? <UserMessageContent content={message.content} contentFormat={message.contentFormat}
                    ui={ui} quoteUi={quoteUi} replyReference={message.replyReference} />
                : formattedBody) : null} /> : null}
            {readError?.key === messageKey ? <span className="msg-read-aloud-status is-failed" role="status">
              {formatSpeechFailure(readError.error, ui)}
            </span> : null}
            <CommandMenu agentId={agentId} menu={message.commandUI} ui={ui} />
          </div>
          {showIngressConfirmation ? <IngressConfirmationNotice
            item={ingressConfirmation}
            onDecision={onIngressConfirmationDecision}
            onHide={hideIngressConfirmation}
            ui={confirmationText}
            locale={language}
          /> : null}
          {copyEligible ? (
            <span className="msg-action-status" data-message-action="copy"
              role="status" aria-live="polite" aria-atomic="true">
              {copyState.key === messageKey && copyState.status === 'copied'
                ? (ui.messageCopied || 'Copied')
                : copyState.key === messageKey && copyState.status === 'failed'
                  ? (ui.messageCopyFailed || 'Copy failed')
                  : ''}
            </span>
          ) : null}
          {pinEligible && onPinMessage ? (
            <span className="msg-action-status" data-message-action="pin-canvas"
              role="status" aria-live="polite" aria-atomic="true">
              {pinState.key === messageKey && pinState.status === 'accepted'
                ? ui.pinnedToCanvas
                : pinState.key === messageKey && pinState.status === 'failed'
                  ? ui.pinFailed
                  : ''}
            </span>
          ) : null}
          {archivedReceiptCollapsed || (compactVoice && voiceTime) ? null : <div className="msg-footer">
            {optimisticMessageIsSending(message) ? (
              <span className="msg-delivery-status" role="status" aria-live="polite">
                {ui.chatMessageSending || 'Sending…'}
              </span>
            ) : null}
            {deliveryFailed ? (
              <span className="msg-delivery-status failed" role="status" aria-live="polite">
                {formatSendError(message.deliveryError || 'send_failed', ui)}
              </span>
            ) : null}
            {time.iso ? <time className="msg-time" dateTime={time.iso} aria-label={time.full} title={time.full}>
              {time.time}
            </time> : <span className="msg-time msg-time-unknown">{ui.chatTimeUnknown}</span>}
          </div>}
          {historyNavigation && messageKey === targetMessageRef ? <nav className="chat-original-message-actions" aria-label={quoteUi.actions}>
            <button type="button" data-ui-variant="quiet" onClick={() => void copyHistoricalMessage(message)}>{quoteUi.copy}</button>
            <button type="button" data-ui-variant="quiet" onClick={() => historyNavigation.onQuote?.(message)}>{quoteUi.quoteReply}</button>
            <span role="status" aria-live="polite">{historyActionNotice}</span>
          </nav> : null}
        </div>
        </Fragment>
        );
      }))}
      <div className="reading-history" data-reading-history={agentId}>
        {readings.filter(record => !isInlineReading(record) && (!record.source.session_id || record.source.session_id === (sessionId || ''))
          ).slice().reverse().map(record => (
          <ReadingCard key={record.id} reading={record} language={language} />
        ))}
        {!readOnly && savedReadings.next ? <button type="button" data-ui-variant="quiet"
          onClick={()=>void savedReadings.more()}>{readingUi.more}</button> : null}
        {savedReadingsLoadErrorVisible({ readOnly, loadError: savedReadings.loadError,
          hasMore: Boolean(savedReadings.next) }) ? <span role="status">{readingUi.loadFailed}</span> : null}
      </div>
      {unmatchedPendingConfirmations.map(item => (
        <div key={item.id} className="ingress-confirmation-unmatched">
          <IngressConfirmationNotice item={item}
            onDecision={onIngressConfirmationDecision}
            onHide={hideIngressConfirmation}
            ui={confirmationText}
            locale={language} />
        </div>
      ))}
      <IngressConfirmationPendingCount count={hiddenPendingCount}
        onReveal={revealIngressConfirmations} ui={confirmationText} />
      {actionMenu ? <MessageActionMenu
        menu={{
          ...actionMenu,
          readPending: savedReadings.state.phase === 'preparing' && readings.some(record =>
            record.id === savedReadings.state.active?.id && record.source.message_key === actionMenu.key),
        }}
        labels={ui}
        onClose={closeActionMenu} onDeleteVoice={removeVoice}
        onReply={() => {
          if (actionMenu.quote) onReplyMessage?.(actionMenu.quote);
          closeActionMenu();
        }}
        onRead={() => void readMessage(actionMenu.message, actionMenu.key, actionMenu.readText)}
        onCopy={() => {
          const current = actionMenu;
          closeActionMenu();
          void copyMessage(current.message, current.key, current.element, current.copyText);
        }}
        onSelectText={startTextSelectionMode}
        onPinTop={() => {
          const current = actionMenu;
          closeActionMenu();
          onPinToTop?.(current.message, current.key);
        }}
        onPinCanvas={() => {
          const current = actionMenu;
          closeActionMenu();
          void pinMessage(current.message, current.key);
        }}
        onParkTopic={() => {
          closeActionMenu();
          void onParkTopic?.();
        }}
      /> : null}
      {localMenu}
      {isTyping && !questions.waiting && (
        <div className="msg assistant typing-indicator">
          {showAssistantAvatar ? <span className="msg-avatar" aria-hidden="true">
            <AgentAvatarFace agent={avatarAgent} record={agentAvatar} connectionId={connectionId} connectionScope={connectionScope} fallbackLabel={displayName} fallbackWhenUnavailable />
          </span> : null}
          <div className="msg-header"><b>{displayName}:</b></div>
          <div className="msg-content"><span className="typing-dots"><span /><span /><span /></span></div>
        </div>
      )}
      </div>
    </div>
    {showJump ? (
      <button type="button" className="chat-jump-to-latest" data-ui-variant="secondary"
        onClick={jumpToLatest} aria-label={hasNewMessages ? ui.chatNewMessagesBelow : ui.chatJumpLatest}
        title={hasNewMessages ? ui.chatNewMessagesBelow : ui.chatJumpLatest}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M12 5v14m-6-6 6 6 6-6" />
        </svg>
        {hasNewMessages ? <span>{ui.chatNewMessagesBelow}</span> : null}
      </button>
    ) : null}
    {viewer ? (
      <AttachmentViewer
        agentId={agentId}
        attachments={viewer.attachments}
        initialIndex={viewer.index}
        labels={ui}
        onClose={() => setViewer(null)}
      />
    ) : null}
    </div></MessageResourceScope>
  );
});

function filePreview(file) {
  if (!file.type.startsWith('image/')) return null;
  return URL.createObjectURL(file);
}

function attachmentName(attachment) {
  return attachment?.type === 'upload'
    ? attachment.file?.name || ''
    : attachment?.attachment?.name || '';
}

function revokeAttachmentPreview(attachment) {
  if (!attachment?.previewUrl || attachment.type === 'path') return;
  try { URL.revokeObjectURL(attachment.previewUrl); } catch {}
}

function pathAttachmentIds(attachments) {
  return attachments
    .filter((attachment) => attachment.type === 'path')
    .map((attachment) => attachment.attachment.attachment_id);
}

// Composer attachments already carry a stable id (upload id, draft-/path- plus
// the attachment_id). Comparing those ids keeps an unchanged list comparable
// across re-renders, which a fresh array identity does not.
function composerAttachmentIds(attachments) {
  return (Array.isArray(attachments) ? attachments : [])
    .map((attachment) => attachment?.id || attachment?.attachment?.attachment_id || '');
}

function sameComposerAttachmentIds(left, right) {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

async function releaseChatPaths(attachments) {
  const ids = pathAttachmentIds(attachments);
  if (!ids.length) return;
  try {
    await window.hashiWorkbench?.releaseChatPaths(ids);
  } catch (error) {
    console.debug('[workbench.ui] local path release unavailable', {
      exception_type: error?.constructor?.name || 'Error',
    });
  }
}

function AgentPanelCore({
  agent,
  backendCatalogue,
  session,
  state,
  onSend,
  onSendStarted,
  onSendFailed,
  onCancel,
  onPinMessage,
  onSaveIdentity,
  onRunCommand,
  onSearch, searchLabel = '',
  commands,
  ui,
  pinnedMessage = null,
  onClearPinnedMessage,
  onPinToTop,
  mobileComposer = false,
  composerPlaceholder = '',
  transcriptVisible = true,
  conversationOpenRequest = 0,
  quotedReply = null,
  onClearQuotedReply,
  onQuotedReplyChange,
  quoteUi = EMPTY_QUOTE_UI,
  historyNavigation = null,
  connectionId, connectionScope = '', language = 'en', onSendVoice, onIngressConfirmationDecision, captureRendered, onAcknowledgeRendered,
  telegramMirror,
  onAgentMenuRequest,
  onLoadOlder = null,
  readOnly = false,
  variant = 'standard',
  simpleText = null,
  conversationId = '',
  userProfile = null,
  liveCall = null,
  call = null,
  refreshMode = 'normal',
  hubManaged = false, internetReachable = true,
}) {
  const displayName = agent.displayName || agent.name;
  const agentStatus = agentRegistryStatus(agent, { internetReachable });
  const agentStatusText = getAgentRegistryText(language);
  const historyReadOnly = Boolean(historyNavigation?.readOnly || readOnly);
  // Drafts are owned by Workbench and remain editable while the chat backend
  // is unavailable. Archived history remains genuinely read-only.
  const draftReadOnly = Boolean(historyNavigation?.readOnly);
  const offlineReadOnlyRef = useRef(readOnly);
  offlineReadOnlyRef.current = readOnly;
  const transcriptMessages = historyNavigation?.messages || state.messages;
  const transcriptIngressConfirmations = historyNavigation
    ? EMPTY_INGRESS_CONFIRMATIONS
    : (state.ingressConfirmations || EMPTY_INGRESS_CONFIRMATIONS);
  const renderTimingStarted = uiNow();
  const renderTimingKey = `${transcriptMessages?.length || 0}:${transcriptMessages?.at(-1)?.messageRef || ''}`;
  const simpleMode = variant === 'simple';
  const hasSimpleConversation = Array.isArray(transcriptMessages)
    && transcriptMessages.some((message) => ['user', 'assistant'].includes(message.role) && !message.activityTransient);
  const draftKey = composerDraftKey(connectionId, agent.id, connectionScope, conversationId);
  const draftScope = useMemo(
    () => getComposerDraftScope(connectionId, agent.id, connectionScope, '', conversationId),
    [connectionId, agent.id, connectionScope, conversationId],
  );
  const draftText = useMemo(() => getChatRuntimeText(language), [language]);
  const decideIngressConfirmation = useCallback((confirmation, decision) => (
    onIngressConfirmationDecision?.(agent, confirmation, decision)
  ), [agent, onIngressConfirmationDecision]);
  const [input, setInput] = useState(() => readComposerDraft(draftKey));
  const [clearedDraft, setClearedDraft] = useState(null);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [scrollToLatestRequest, setScrollToLatestRequest] = useState(0);
  const { guard: composerIme, epoch: compositionEpoch } = useComposerIme(draftScope, draftKey);
  // Auto draft reply: offered only after a turn settles into an empty field.
  // It writes the draft and nothing else — it can never send or overwrite.
  const autoDraftText = getAutoDraftReplyText(language);
  const autoDraft = useAutoDraftReply({
    agentId: agent.id,
    messages: transcriptMessages,
    generating: state.isTyping === true || agent.is_generating === true,
    input,
    disabled: draftReadOnly || historyReadOnly || offlineReadOnlyRef.current,
  });
  // 组合中或键盘刚抬起的宽限期内的重渲染可能写布局并打断原生输入会话；
  // 只记两个长度数字，事故快照的 renders 计数说明渲染是否在此期间发生。
  const composerRenderNode = composerIme.ref.current;
  const composerRenderValue = composerRenderNode && typeof composerRenderNode.value === 'string'
    ? composerRenderNode.value.length : undefined;
  const composerRenderConfirmed = typeof composerIme.confirmedText === 'string'
    ? composerIme.confirmedText.length : undefined;
  // 组合中、键盘升起宽限期内，以及 iOS 上输入框仍持有焦点时的每一次重渲染
  // 都要留痕：丢候选词栏就发生在这段盲区里；桌面普通打字的渲染不记。
  const composerRenderFocused = Boolean(composerRenderNode
    && composerRenderNode.ownerDocument?.activeElement === composerRenderNode);
  if (composerIme.active
    || (composerRenderNode && composerFocusGraceRemaining(composerRenderNode) > 0)
    || (composerRenderFocused && composerImeIsIosLike())) {
    diagnoseIme(composerRenderNode, 'composer_render', 'observed', {
      value_length: composerRenderValue,
      confirmed_length: composerRenderConfirmed,
    });
  }
  const placeDraftCaretRef = useRef(false);
  // Only application edits (restore, clear, send) need a DOM write. The IME
  // owns both value and selection for the entire native composition.
  useLayoutEffect(() => {
    const node = composerIme.ref.current;
    if (node && !composerIme.active && !composerIme.unconfirmed && node.value !== input) {
      // 记录“是我们改写了输入框”，出事时能与用户的真实输入区分开。
      diagnoseIme(node, 'field_write', 'applied', composerIme.describe(node));
      node.value = input;
    }
    if (placeDraftCaretRef.current && node) {
      placeDraftCaretRef.current = false;
      if (!mobileComposer || node.ownerDocument.activeElement === node) {
        if (node.selectionStart !== input.length || node.selectionEnd !== input.length) {
          node.setSelectionRange(input.length, input.length);
        }
        if (!mobileComposer) node.focus({ preventScroll: true });
      }
    }
  }, [input, composerIme, compositionEpoch, mobileComposer]);
  const composerRef = composerIme.ref;
  // Keep a running mobile keyboard session through explicit draft actions.
  // When the field has already lost focus, the action must leave it that way.
  const keepMobileComposerFocus = (event) => {
    const node = composerRef.current;
    if (mobileComposer && event.button === 0 && node?.ownerDocument.activeElement === node
        && !composerIme.active && !composerIme.unconfirmed) event.preventDefault();
  };
  const [localQuotedReply, setLocalQuotedReply] = useState(null);
  const activeQuotedReply = quotedReply || localQuotedReply;
  const selectQuotedReply = useCallback((quote) => {
    if (onQuotedReplyChange) onQuotedReplyChange(quote);
    else setLocalQuotedReply(quote);
    composerRef.current?.focus({ preventScroll: true });
  }, [onQuotedReplyChange, composerRef]);
  const clearSelectedQuotedReply = useCallback(() => {
    setLocalQuotedReply(null);
    onClearQuotedReply?.();
  }, [onClearQuotedReply]);
  useEffect(() => { setLocalQuotedReply(null); }, [connectionId, connectionScope, agent.id, conversationId]);
  const commandPickerRef = useRef(null);
  const [commandPickerOpen, setCommandPickerOpen] = useState(false);
  const [commandPanelOpen, setCommandPanelOpen] = useState(false);
  const commandPanelContext = useCommandMenuContext();
  const commandPanelText = getCommandPanelText(ui.chatMessageLocale);
  const [dismissedCommandInput, setDismissedCommandInput] = useState(null);
  const slashQuery = slashMenuQuery(input);
  const [attachments, setAttachments] = useState(() => readRecoverableComposerDraftAttachments(draftKey));
  // Files and slash commands do not travel together: an attachment takes back
  // any manual picker open state. Left behind, it would surface once the files
  // leave with the send and take the next message's Enter.
  useEffect(() => { if (attachments.length > 0) setCommandPickerOpen(false); }, [attachments.length]);
  const commandPickerVisible = commandPickerVisibleFor(input, attachments.length, {
    open: commandPickerOpen, dismissed: dismissedCommandInput,
  });
  // Phones keep a fixed single-line field (the mobile stylesheet stops field-sizing from
  // resizing it), so the expand control sits inline where it is always reachable.
  const cornerExpand = !simpleMode && !mobileComposer && globalThis.CSS?.supports?.('field-sizing: content');
  const canUndoClear = clearedDraft?.draftKey === draftKey && !input;
  const [draftSyncState, setDraftSyncState] = useState({ syncStatus: 'idle', conflict: null });
  const [draftPersistenceError, setDraftPersistenceError] = useState(false);
  useEffect(() => setDraftPersistenceError(false), [draftKey]);
  const [simpleDraftAvailable, setSimpleDraftAvailable] = useState(null);
  const [sendSuccess, setSendSuccess] = useState(false);
  const [sendError, setSendError] = useState(null);
  // The unknown-outcome banner describes one moment (the send left, its receipt
  // did not come back), not a lasting state. `commandReplyBaselineRef` holds the
  // transcript as it stood when the line left; a reply that was not in it is the
  // receipt the banner says is missing, so the banner goes (or is never shown).
  // `transcriptRef` is read from the send path, which settles long after the
  // render that started it.
  const commandReplyBaselineRef = useRef(null);
  // How far the transcript had got at send time. When the command clears its own
  // temporary row and no earlier reply survives, the key list is empty and this
  // server sequence is what still tells the receipt apart from an older line.
  const commandReplyMarkRef = useRef(null);
  const transcriptRef = useRef(transcriptMessages);
  transcriptRef.current = transcriptMessages;
  useEffect(() => {
    if (sendError?.code !== 'command_outcome_unknown') return;
    if (hasNewAssistantReply(
      commandReplyBaselineRef.current, transcriptMessages, commandReplyMarkRef.current,
    )) {
      commandReplyBaselineRef.current = null;
      commandReplyMarkRef.current = null;
      setSendError(null);
    }
  }, [sendError, transcriptMessages]);
  const [parkError, setParkError] = useState(false);
  const parkPendingRef = useRef(false);
  const [attachmentError, setAttachmentError] = useState(false);
  const [attachmentPending, setAttachmentPending] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const fileInputRef = useRef(null);
  const attachmentsRef = useRef(attachments);
  const inputRef = useRef(input);
  const draftFlushRef = useRef({ draftKey, input, attachments });
  const suppressDraftSyncRef = useRef(false);
  // A draft that arrives while the field owns the native input session is held
  // here instead of being written under the caret: touching the value there is
  // what drops the iOS candidate bar. It lands when focus leaves.
  const pendingRemoteDraftRef = useRef(null);
  // A Send press blurs the field before its click lands, and that blur is where
  // a held draft would be written — the person would then submit text they never
  // saw. The press therefore holds every draft back, including one that answers
  // after the field has already given up the keyboard, until the message is
  // gone. A press released off the button never sends, so it lets go and the
  // held draft lands the way an ordinary blur would have landed it.
  const sendPressRef = useRef(false);
  const pendingImeSendRef = useRef(null);
  // Closing the saved-draft suggestion only hides it. An untouched, empty
  // composer must still stay off the wire: publishing it would delete the very
  // draft the suggestion is offering. Typing resumes ordinary autosave.
  const simpleOfferHeldRef = useRef(false);
  const attachmentPendingRef = useRef(false);
  const draftPreviewLoadingRef = useRef(new Set());
  const mountedRef = useRef(true);
  const dragDepthRef = useRef(0);
  const sendSuccessTimerRef = useRef(null);
  const sendSequenceRef = useRef(0);
  const lastCommandPickTimeRef = useRef(0);
  const lastCompositionEndTimeRef = useRef(0);
  const commitComposerSnapshot = useCallback((nextText, nextAttachments, {
    localEdit = false,
    persist = false,
  } = {}) => {
    // A held draft belongs to the moment it arrived. Once the person edits the
    // field is theirs, even if they delete back to the same text, so evict the
    // held draft here instead of letting the blur bring stale text back.
    if (localEdit && pendingRemoteDraftRef.current) pendingRemoteDraftRef.current.edited = true;
    // Typing resumes the person's ownership: a press that never became a click
    // must not keep holding drafts back.
    if (localEdit) sendPressRef.current = false;
    const safeText = typeof nextText === 'string' ? nextText : '';
    // Text actions such as Clear/Undo confirm an edit. An asynchronous
    // attachment-only update must not promote the still-tentative native text.
    if (localEdit && safeText !== inputRef.current) composerIme.confirmEdit();
    const journalText = composerIme.unconfirmed ? composerIme.confirmedText : safeText;
    const safeAttachments = Array.isArray(nextAttachments) ? nextAttachments : [];
    inputRef.current = safeText;
    attachmentsRef.current = safeAttachments;
    draftFlushRef.current = {
      draftKey,
      input: safeText,
      attachments: safeAttachments,
    };
    if (localEdit) recordComposerDraftLocalEdit(draftScope, draftKey, journalText, draftAttachmentIds(safeAttachments), safeAttachments);
    const saved = (localEdit || persist) && draftKey
      ? persistComposerDraftSnapshot(draftScope, draftKey, journalText, safeAttachments, {
        onStorageFailure: () => setDraftPersistenceError(true),
      }) : !(localEdit || persist);
    setInput(safeText);
    setAttachments(safeAttachments);
    return saved;
  }, [draftKey, draftScope, composerIme]);
  // Accepting a draft writes it into the field and stops there: the person
  // still owns Send, and anything already typed wins (the ghost is only ever
  // offered while the field is empty).
  const acceptAutoDraft = useCallback((text) => {
    const suggestion = typeof text === 'string' ? text : '';
    if (!suggestion || draftReadOnly || inputRef.current) return;
    commitComposerSnapshot(suggestion, attachmentsRef.current, { localEdit: true, persist: true });
    autoDraft.dismiss();
  }, [autoDraft, commitComposerSnapshot, draftReadOnly]);
  // Whoever the caret belongs to owns the input session: the caret and the IME
  // candidate bar live in the DOM field, so a draft written there lands
  // mid-word and drops the candidates. A focused field therefore holds every
  // incoming draft — empty or already holding text — and the draft lands when
  // focus leaves, provided the person has not typed in the meantime.
  const composerHoldsInputSession = useCallback(() => {
    const node = composerRef.current;
    const doc = globalThis.document;
    return Boolean(node && doc && doc.activeElement === node);
  }, [composerRef]);
  // Safe moment for a held draft: the field no longer owns the input session.
  // Anything the person typed meanwhile is theirs — including typing that ends
  // back at the text the field held when the draft arrived — so the held draft
  // is dropped rather than resurrecting text they have moved past.
  const applyPendingRemoteDraft = useCallback(() => {
    const pending = pendingRemoteDraftRef.current;
    if (!pending || composerIme.active || composerIme.unconfirmed) return;
    pendingRemoteDraftRef.current = null;
    if (pending.edited || inputRef.current !== pending.baseline) return;
    diagnoseIme(composerRef.current, 'remote_adoption', 'applied');
    simpleOfferHeldRef.current = false;
    setSimpleDraftAvailable(null);
    commitComposerSnapshot(pending.text, attachmentsRef.current);
  }, [commitComposerSnapshot, composerIme]);
  // The press owns the send gesture from pointerdown until it ends: a draft that
  // answers between the press and the click must not become the message, and a
  // press released anywhere but the button sent nothing, so it releases the
  // held draft instead of leaving it stranded until the next focus cycle.
  const beginSendPress = useCallback(() => {
    sendPressRef.current = true;
    const doc = globalThis.document;
    const settle = () => {
      doc?.removeEventListener('pointerup', settle, true);
      doc?.removeEventListener('pointercancel', settle, true);
      // A click that completes the press clears the fence in send() before this
      // timer runs; what is left here is a press that never became a click.
      setTimeout(() => {
        if (!sendPressRef.current || !mountedRef.current) return;
        sendPressRef.current = false;
        applyPendingRemoteDraft();
      }, 0);
    };
    doc?.addEventListener('pointerup', settle, true);
    doc?.addEventListener('pointercancel', settle, true);
  }, [applyPendingRemoteDraft]);
  composerIme.readCommittedText = () => inputRef.current;
  composerIme.commit = (node, confirmNative = true) => {
    if (node) {
      // 提交时带上闸门状态，用来判断“是否把未选字的拼音当成正式文本”。
      diagnoseIme(node, 'draft_commit', confirmNative ? 'applied' : 'deferred', {
        ...composerIme.describe(node),
        confirm: confirmNative,
      });
      commitComposerSnapshot(node.value, attachmentsRef.current, {
        localEdit: confirmNative, persist: confirmNative,
      });
    }
  };
  useLayoutEffect(() => {
    diagnoseIme(composerRef.current, 'readonly');
  }, [historyReadOnly]);
  const [isApplying, setIsApplying] = useState(false);
  const runtimeApplyingRef = useRef(false);
  const [runtimeApplyError, setRuntimeApplyError] = useState(null);
  const runtimeScope = JSON.stringify([connectionId, connectionScope, agent.id, conversationId]);
  const runtimeScopeRef = useRef(runtimeScope);
  runtimeScopeRef.current = runtimeScope;
  const parkScope = JSON.stringify([runtimeScope, state.sessionId, state.contextGeneration]);
  const parkScopeRef = useRef(parkScope);
  parkScopeRef.current = parkScope;
  const parkTopic = useCallback(async () => {
    if (parkPendingRef.current || !onRunCommand || !state.sessionId
        || !Number.isSafeInteger(state.contextGeneration)) return;
    const scope = parkScopeRef.current;
    parkPendingRef.current = true;
    setParkError(false);
    try {
      await onRunCommand(agent.id, '/park chat', {
        sessionTarget: { sessionId: state.sessionId, contextGeneration: state.contextGeneration },
      });
    } catch {
      if (parkScopeRef.current === scope) setParkError(true);
    } finally {
      parkPendingRef.current = false;
    }
  }, [onRunCommand, agent.id, state.sessionId, state.contextGeneration]);
  useEffect(() => { setParkError(false); }, [parkScope]);
  const effectiveConfiguration = runtimeConfigurationFromAgent(agent, session, true);
  const initialBackend = agent.activeBackend || session?.engine || agent.engine || '';
  const initialModel = isFixedRoleConfiguredBackend(initialBackend, agent.model || session?.model, backendCatalogue)
    ? HER_SINGLE_MODEL_SENTINEL
    : (agent.model || session?.model || 'default');
  const [selectedBackend, setSelectedBackend] = useState(initialBackend);
  const [selectedModel, setSelectedModel] = useState(initialModel);
  const [selectedEffort, setSelectedEffort] = useState(effectiveConfiguration.effort);
  const [selectedProvider, setSelectedProvider] = useState(effectiveConfiguration.provider);
  const [selectedProviderId, setSelectedProviderId] = useState(effectiveConfiguration.provider_id);

  useLayoutEffect(() => {
    const commitDuration = Math.max(0, uiNow() - renderTimingStarted);
    const afterPaint = () => reportRuntimeEvent('transcript_render_painted', {
      agent_id: agent.id,
      message_count: transcriptMessages?.length || 0,
      commit_duration_ms: commitDuration,
      paint_duration_ms: Math.max(0, uiNow() - renderTimingStarted),
    });
    if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(afterPaint);
    else globalThis.setTimeout?.(afterPaint, 0);
  }, [renderTimingKey]);
  const activeRequestId = activeChatRequestId(state);
  const queueTextKey = {session_order:'queueSessionOrder',agent_capacity:'queueAgentCapacity',
    instance_capacity:'queueInstanceCapacity',engine_capacity:'queueEngineCapacity'}[agent.execution_queue_reasons?.[activeRequestId]];
  const sessionScope = JSON.stringify([
    runtimeScope,
    state.sessionId || '',
    state.contextGeneration ?? '',
  ]);
  const queueNoticeKey = (!historyReadOnly && activeRequestId && queueTextKey)
    ? JSON.stringify([sessionScope, activeRequestId, queueTextKey])
    : '';
  const queueNotice = useComposerNotice(queueNoticeKey, true);
  const requestCancelling = Boolean(state.cancellingRequest);
  const commandSubmissionBlocked = requestCancelling;
  // A running request is not a reason to block voice input: the chat endpoint
  // queues another turn while the Agent works, exactly like the text composer.
  // Only an in-flight cancel still makes a new capture unsafe to submit.
  // One action on the right, never two: while a reply is in flight the stop
  // button is the only action, so the microphone and the send arrow retreat.
  const replyInFlight = Boolean(activeRequestId || state.isTyping);
  // A reply in flight must never take the recorder away: cutting capture, dropping
  // a retained take or blocking its retry would lose the person's own speech.
  // Only a request that is being cancelled stops voice input.
  const voiceInputBlocked = Boolean(requestCancelling);
  const pathPolicyKey = `${connectionId || ''}:${connectionScope || ''}`;
  const [pathPolicy, setPathPolicy] = useState(null);
  const [pathPolicyRetryTick, setPathPolicyRetryTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (!connectionId || typeof window.hashiWorkbench?.selectChatPaths !== 'function') return undefined;
    void fetch('/api/chat/attachment-policy', { cache:'no-store', headers:{
      'x-workbench-connection-id':connectionId,
      'x-workbench-connection-scope':fingerprintText(connectionScope || ''),
    } }).then(async response => {
      if (!response.ok) return { ok: false, allowed: false };
      const policy = await response.json().catch(() => null);
      return { ok: Boolean(policy), allowed: policy?.local_path_references === true };
    }).then(result => {
      if (!cancelled) setPathPolicy({ key: pathPolicyKey, allowed: result.allowed, transientError: !result.ok });
    }).catch(() => {
      if (!cancelled) setPathPolicy({ key: pathPolicyKey, allowed: false, transientError: true });
    });
    return () => { cancelled = true; };
  }, [pathPolicyKey, pathPolicyRetryTick]);
  const retryPathPolicyIfTransient = useCallback(() => {
    if (pathPolicy?.key === pathPolicyKey && pathPolicy.transientError) {
      setPathPolicyRetryTick((tick) => tick + 1);
    }
  }, [pathPolicy?.key, pathPolicy?.transientError, pathPolicyKey]);
  useEffect(() => {
    if (pathPolicy?.key === pathPolicyKey && pathPolicy.transientError && !readOnly) {
      setPathPolicyRetryTick((tick) => tick + 1);
    }
  }, [pathPolicy?.key, pathPolicy?.transientError, pathPolicyKey, readOnly, agent.online]);
  useEffect(() => {
    if (!(pathPolicy?.key === pathPolicyKey && pathPolicy.transientError)) return undefined;
    const onRecover = () => retryPathPolicyIfTransient();
    const unsubReset = subscribeWorkbenchEvent('canvas.events.reset', onRecover);
    window.addEventListener?.('focus', onRecover);
    return () => {
      unsubReset();
      window.removeEventListener?.('focus', onRecover);
    };
  }, [pathPolicy?.key, pathPolicy?.transientError, pathPolicyKey, retryPathPolicyIfTransient]);
  const nativePaths = pathPolicy?.key === pathPolicyKey && pathPolicy.allowed === true
    && typeof window.hashiWorkbench?.selectChatPaths === 'function';
  const attachmentTargetLabels = attachmentTargetText(language);
  const voiceScope = JSON.stringify([connectionId || '', connectionScope, agent.id, state.sessionId || '', state.contextGeneration ?? '']);
  const voiceScopeRef = useRef(voiceScope);
  voiceScopeRef.current = voiceScope;
  const sendVoiceWithDraft = async (recording) => {
    let markerKey;
    if (recording.voiceDecision === 'keep') {
      const confirmation = recording.voiceConfirmation;
      if (recording.scopeKey !== voiceScopeRef.current || confirmation?.session_id !== state.sessionId
          || confirmation?.context_generation !== state.contextGeneration || composerIme.active || composerIme.unconfirmed) {
        throw Object.assign(new Error('voice_draft_unavailable'), { code: 'voice_draft_unavailable' });
      }
      markerKey = saveVoiceTranscriptDraft({
        draftKey, scopeKey: voiceScope, pendingId: confirmation.pending_id,
        transcript: confirmation.transcript, currentText: inputRef.current,
        persist: text => commitComposerSnapshot(text, attachmentsRef.current, { localEdit: true, persist: true }),
      });
      setDraftPersistenceError(false);
    }
    if (recording.voiceDecision && !voiceConfirmationEnabled) {
      throw Object.assign(new Error('voice_confirmation_offline'), { code: 'voice_confirmation_offline' });
    }
    const result = await onSendVoice(recording);
    if (markerKey) {
      clearVoiceTranscriptDraftMarker(markerKey);
      composerRef.current?.focus({ preventScroll: true });
    }
    return result;
  };
  const isLiveCallActive = Boolean(liveCall?.activeCall || call?.active);
  const voiceEnabled = Boolean(onSendVoice && !historyNavigation && agent.online && transcriptVisible && !voiceInputBlocked
    && !attachmentPending && !isLiveCallActive);
  const voiceConfirmationEnabled = Boolean(onSendVoice && !readOnly && !historyNavigation && agent.online && transcriptVisible && !requestCancelling);
  const pendingVoice = pendingVoiceRequest(state);
  // The gate belongs to the Run the conversation is presenting, by the same rule the
  // notice uses: once a newer turn is accepted (a typed message through the same
  // composer) that turn owns the conversation, so an older unconfirmed voice Run must
  // not hide it — and after that turn settles, the newest accepted Run is still the
  // one whose notice is shown, so the gate keeps looking at it instead of rescanning
  // the whole conversation.
  const voiceGateRequestId = presentationRequestId(state);
  // Safe Voice uploads the transcript-only row before the person confirms it, so
  // the Agent has received nothing yet: the conversation shows no thinking and
  // no "generation stopped" line until that row carries the confirmed text.
  const voiceAwaitingConfirmation = (Boolean(pendingVoice)
    && (!voiceGateRequestId || pendingVoice.requestId === voiceGateRequestId)
    && requestAwaitsVoiceConfirmation(state.messages, pendingVoice.requestId))
    // A slow transcription answers before its message row exists, so the row check
    // cannot see it yet: the Run itself reports it is still transcribing.
    || requestAwaitsVoiceTranscript(state, state.messages, voiceGateRequestId);
  const voice = useVoiceRecorder({ hubManaged, scopeKey: voiceScope, agentId: agent.id, sessionId: state.sessionId,
    contextGeneration: state.contextGeneration, connectionId, enabled: voiceEnabled,
    confirmationEnabled: voiceConfirmationEnabled, onSend: sendVoiceWithDraft });
  const voiceBusy = ['permission_pending', 'recording', 'stopping', 'uploading', 'confirming', 'discarding'].includes(voice.state.phase);
  // A typed turn (or attachment) queues while the Agent works; a take in progress
  // keeps its own control; only when there is nothing else to send does the stop
  // button take the single action slot.
  const draftProblem = (draftPersistenceError || draftSyncState.syncStatus === 'offline')
    ? (draftPersistenceError ? draftText.draftSaveFailed : draftText.draftOffline) : '';
  const composerHasTurn = Boolean(input.trim()) || attachments.length > 0;
  const composerVoiceReady = Boolean(!historyReadOnly && onSendVoice && !voiceInputBlocked);
  // The microphone stays the entry point even while the Agent works; the stop
  // button only takes the row when there is no typed turn to queue and no take
  // to finish, so it never replaces the voice entry point.
  const composerVoiceSlot = !composerHasTurn && composerVoiceReady;
  const composerSendSlot = composerHasTurn || (!composerVoiceReady && !replyInFlight);
  const composerStopSlot = Boolean(replyInFlight && !composerHasTurn && !voiceBusy);
  // The action slots stay mounted and only swap their hidden state. Typing the
  // first character used to unmount the microphone and mount the send arrow
  // inside the same row, and that node churn (18ms into the first keystroke)
  // is what interrupted an active iOS input session. Mount/hide is now decided
  // per slot so the row keeps the same nodes for the whole session.
  const composerVoiceHidden = !composerExpanded && !composerVoiceSlot;
  const composerStopMounted = composerExpanded ? replyInFlight : (replyInFlight || composerStopSlot);
  const composerStopHidden = !composerExpanded && !composerStopSlot;
  const composerSendMounted = composerExpanded || composerSendSlot || composerVoiceReady;
  const composerSendHidden = !composerExpanded && !composerSendSlot;
  // Simple mode keeps a single composer row, so a typed turn still queues through the
  // send button beside it: the stop entry has to stay while that draft exists.
  const composerSimpleStopSlot = Boolean(replyInFlight && !voiceBusy);
  // The attachment menu closes before a call entry answers, so a busy refusal is
  // kept here, on the composer, instead of inside the menu that just went away.
  const [callEntryNote, setCallEntryNote] = useState('');
  useEffect(() => {
    if (!callEntryNote) return undefined;
    const timer = setTimeout(() => setCallEntryNote(''), CALL_ENTRY_NOTE_MS);
    return () => clearTimeout(timer);
  }, [callEntryNote]);
  const openCallEntry = (entrypoint, fallback) => {
    const result = liveCall?.openEntry
      ? liveCall.openEntry(entrypoint, agent.id, { blocked: voiceBusy })
      : fallback?.(agent.id);
    setCallEntryNote(result?.ok === false && result.reason === 'media_busy'
      ? serviceSetupText(language).entryBusy : '');
    return result;
  };
  // Keep pending transcription visible independently of completed recorder actions.
  const pendingVoiceLine = Boolean(!draftReadOnly && transcriptVisible && onSendVoice && pendingVoice && !voice.state.confirmation);
  const phoneCallText = liveCallText(language);
  const directCallText = getCallText(language);
  const notice = voiceAwaitingConfirmation ? '' : presentationNotice(state, agent);
  const requestFeedback = useComposerNotice(notice && JSON.stringify([sessionScope, voiceGateRequestId, notice]),
    notice === 'chatRequestCancelled');
  const requestError = ['chatProviderAuthenticationFailed', 'chatRequestFailed'].includes(notice);
  const historyError = operationFailureMessage(state.historyFailure);
  const historyFeedback = useComposerNotice(historyError && JSON.stringify([sessionScope, historyError]));
  // A reboot answers before its Remote catches up. That is instance-level state,
  // so App renders it once in the bottom status bar and the conversation stays
  // free of it.
  const composerExpansionLabel = composerExpanded
    ? (ui.collapseComposer || 'Collapse editor')
    : (ui.expandComposer || 'Expand editor');

  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  useEffect(() => { setClearedDraft(null); }, [draftKey]);
  useEffect(() => {
    if (input) setClearedDraft(null);
  }, [input]);

  useLayoutEffect(() => {
    if (draftReadOnly || !transcriptVisible || !draftKey) return undefined;
    if (composerIme.active || composerIme.unconfirmed) {
      diagnoseIme(composerRef.current, 'draft_restore', 'deferred');
      return undefined;
    }
    // Chat stays mounted behind other layouts. Hand the draft to the visible
    // editor before its first paint; the hidden editor must not keep writing.
    const text = readComposerDraft(draftKey);
    const files = readRecoverableComposerDraftAttachments(draftKey);
    inputRef.current = text;
    attachmentsRef.current = files;
    draftFlushRef.current = { draftKey, input: text, attachments: files };
    setInput(text);
    setAttachments(files);
    return () => {
      const latest = draftFlushRef.current;
      // Real edits are persisted at input time. On offline handoff an older
      // mounted panel must not recreate a draft cleared by another owner.
      if (latest.draftKey !== draftKey || composerIme.unconfirmed || offlineReadOnlyRef.current) return;
      persistComposerDraftSnapshot(draftScope, draftKey, latest.input, latest.attachments);
    };
  }, [draftKey, draftScope, draftReadOnly, transcriptVisible, composerIme, compositionEpoch]);

  useEffect(() => {
    setDraftSyncState({ syncStatus: 'idle', conflict: null });
    setSimpleDraftAvailable(null);
    simpleOfferHeldRef.current = false;
    pendingRemoteDraftRef.current = null;
    if (draftReadOnly || !transcriptVisible || !draftScope || !draftKey) return undefined;
    const unsubscribe = subscribeScopeDraft(draftScope, (next) => {
      const applyingRemoteDraft = typeof next.adoptedText === 'string'
        || Array.isArray(next.adoptedAttachments);
      const applyStarted = applyingRemoteDraft ? uiNow() : null;
      if (applyingRemoteDraft) {
        const deferredAdoption = composerIme.unconfirmed
          || (typeof next.adoptedText === 'string'
            && (composerHoldsInputSession() || sendPressRef.current));
        diagnoseIme(composerRef.current, 'remote_adoption', deferredAdoption ? 'deferred' : 'applied');
      }
      setDraftSyncState({
        syncStatus: next.syncStatus || 'idle',
        conflict: next.conflict || null,
      });
      if (next.simpleAvailable) {
        simpleOfferHeldRef.current = true;
        setSimpleDraftAvailable(next.simpleAvailable);
      }
      let adoptedText = inputRef.current;
      let adoptedAttachments = attachmentsRef.current;
      if (typeof next.adoptedText === 'string' && !composerIme.unconfirmed) {
        if (composerHoldsInputSession() || sendPressRef.current) {
          // Writing the value here would land mid-word between the caret and the
          // candidate bar, or — during a Send press — replace the text the person
          // is about to submit. Hold it; the blur applies it if the field is
          // still untouched, and drops it if the person has typed.
          // The edit mark belongs to the version it was made for: a version
          // that arrives after the person's edit is newer than it and lands.
          const held = pendingRemoteDraftRef.current;
          if (!held || held.text !== next.adoptedText) {
            pendingRemoteDraftRef.current = { text: next.adoptedText, baseline: inputRef.current, edited: false };
          }
        } else {
          simpleOfferHeldRef.current = false;
          setSimpleDraftAvailable(null);
          adoptedText = next.adoptedText;
        }
      }
      if (Array.isArray(next.adoptedAttachments)) {
        const existing = attachmentsRef.current;
        const existingById = new Map(existing.map((attachment) => [attachment.id, attachment]));
        adoptedAttachments = next.adoptedAttachments.map((attachment) => {
          const current = existingById.get(attachment.id);
          return current?.previewUrl && !suppressDraftSyncRef.current
            ? { ...attachment, previewUrl: current.previewUrl }
            : attachment;
        });
        const adoptedIds = new Set(adoptedAttachments.map((attachment) => attachment.id));
        existing
          .filter((attachment) => !adoptedIds.has(attachment.id))
          .forEach(revokeAttachmentPreview);
      }
      if (
        typeof next.adoptedText === 'string'
        || Array.isArray(next.adoptedAttachments)
      ) {
        commitComposerSnapshot(adoptedText, adoptedAttachments);
      }
      if (applyStarted !== null) {
        const afterPaint = () => reportDraftEvent('ui_apply.completed', {
          operation: 'remote_adopt',
          duration_ms: Math.max(0, uiNow() - applyStarted),
          text_characters: typeof next.adoptedText === 'string' ? next.adoptedText.length : 0,
          attachment_count: Array.isArray(next.adoptedAttachments)
            ? next.adoptedAttachments.length : 0,
          visibility_state: globalThis.document?.visibilityState || 'unknown',
        });
        if (typeof globalThis.requestAnimationFrame === 'function') {
          globalThis.requestAnimationFrame(afterPaint);
        } else {
          globalThis.setTimeout?.(afterPaint, 0);
        }
      }
    }, {
      key: draftKey,
      // A visibility-only interruption is not a committed edit. Replies may
      // resume against the last confirmed text without replacing marked text.
      getCurrentText: () => composerIme.unconfirmed ? composerIme.confirmedText : inputRef.current,
      getCurrentAttachmentIds: () => draftAttachmentIds(attachmentsRef.current),
      isSimpleMode: () => simpleMode,
    });
    void pullDraftFromServer(draftScope, draftKey, inputRef.current, {
      attachmentIds: draftAttachmentIds(attachmentsRef.current),
      isSimpleMode: simpleMode,
    });
    return unsubscribe;
  }, [commitComposerSnapshot, draftKey, draftScope, draftReadOnly, simpleMode, transcriptVisible]);

  useEffect(() => {
    if (draftReadOnly || !transcriptVisible || !draftKey) return undefined;
    const timer = setTimeout(() => {
      if (composerIme.active) {
        diagnoseIme(composerRef.current, 'autosave', 'deferred');
        return;
      }
      // Resume a confirmed edit that was queued before suspension, without
      // manufacturing an empty edit or saving the tentative native suffix.
      if (composerIme.unconfirmed && !readDraftJournal(draftKey)?.pending) return;
      const savedText = composerIme.unconfirmed ? composerIme.confirmedText : input;
      if (suppressDraftSyncRef.current) {
        if (!savedText && attachments.length === 0) return;
        suppressDraftSyncRef.current = false;
      }
      const persistStarted = uiNow();
      if (!persistComposerDraftSnapshot(draftScope, draftKey, savedText, attachments, {
        onStorageFailure: () => setDraftPersistenceError(true),
      })) return;
      setDraftPersistenceError(false);
      // A held offer keeps the composer off the wire whether or not it has
      // content of its own: closing the banner means "keep the saved draft", so
      // autosave resumes only once the user replaces or restores it.
      const syncScheduled = Boolean(draftScope && !(simpleMode
        && (simpleDraftAvailable || simpleOfferHeldRef.current)));
      reportDraftEvent('local_persist.completed', {
        operation: 'composer_autosave',
        duration_ms: Math.max(0, uiNow() - persistStarted),
        text_characters: savedText.length,
        attachment_count: attachments.length,
        sync_scheduled: syncScheduled,
        visibility_state: globalThis.document?.visibilityState || 'unknown',
      });
      if (syncScheduled) {
        void syncDraftToServer(draftScope, draftKey, savedText, {
          attachmentIds: draftAttachmentIds(attachments),
        });
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [input, attachments, draftKey, draftScope, draftReadOnly, simpleMode, simpleDraftAvailable, transcriptVisible, composerIme, compositionEpoch]);

  useEffect(() => {
    // Typing away a generic failure is right, but a refusal that names its own
    // fix (the over-long sys body states the maximum) has to stay readable
    // while the line it refers to is back in the composer.
    if (sendError && (input || attachments.length) && !sendError.publicMessage) {
      setSendError(null);
    }
  }, [input, attachments.length, sendError]);

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(() => {
    if (draftReadOnly || !draftScope) return;
    for (const attachment of attachments) {
      const descriptor = attachment?.attachment;
      if (
        attachment.type !== 'draft'
        || attachment.previewUrl
        || !descriptor?.media_type?.startsWith('image/')
        || draftPreviewLoadingRef.current.has(descriptor.attachment_id)
      ) continue;
      draftPreviewLoadingRef.current.add(descriptor.attachment_id);
      void readDraftAttachmentBlob(draftScope, descriptor.attachment_id)
        .then((blob) => {
          const previewUrl = URL.createObjectURL(blob);
          if (!mountedRef.current) {
            URL.revokeObjectURL(previewUrl);
            return;
          }
          const current = attachmentsRef.current;
          const exists = current.some((item) => (
              item.type === 'draft'
              && item.attachment?.attachment_id === descriptor.attachment_id
          ));
          if (!exists) {
            URL.revokeObjectURL(previewUrl);
            return;
          }
          const previewed = current.map((item) => (
            item.type === 'draft' && item.attachment?.attachment_id === descriptor.attachment_id
              ? { ...item, previewUrl }
              : item
          ));
          commitComposerSnapshot(inputRef.current, previewed);
        })
        .catch(() => {});
    }
  }, [attachments, commitComposerSnapshot, draftScope, draftReadOnly]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (sendSuccessTimerRef.current !== null) {
        clearTimeout(sendSuccessTimerRef.current);
      }
    };
  }, []);

  const updateAttachments = async (files) => {
    if (!files.length || attachmentPendingRef.current) return;
    setSendError(null);
    const available = Math.max(
      0,
      MAX_CHAT_DRAFT_ATTACHMENTS - draftAttachmentIds(attachmentsRef.current).length,
    );
    const acceptedFiles = files.slice(0, available);
    if (!acceptedFiles.length) {
      setAttachmentError(true);
      return;
    }
    attachmentPendingRef.current = true;
    setAttachmentPending(true);
    setAttachmentError(acceptedFiles.length !== files.length);
    const localUploads = acceptedFiles.map((file) => ({
      id: `${file.name}-${file.lastModified}-${Math.random().toString(36).slice(2, 8)}`,
      type: 'upload',
      file,
      previewUrl: filePreview(file),
    }));
    let next = localUploads;
    try {
      if (draftScope) {
        let remainingBytes = MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES
          - attachmentsRef.current.reduce((total, attachment) => (
            attachment.type === 'draft'
              ? total + Math.max(0, Number(attachment.attachment?.size) || 0)
              : total
          ), 0);
        const syncable = [];
        acceptedFiles.forEach((file, index) => {
          const size = Number(file.size);
          if (
            Number.isFinite(size)
            && size >= 0
            && size <= MAX_CHAT_DRAFT_ATTACHMENT_BYTES
            && size <= remainingBytes
          ) {
            syncable.push({ file, index });
            remainingBytes -= size;
          }
        });
        if (syncable.length) {
          const staged = await stageDraftAttachments(
            draftScope,
            syncable.map(({ file }) => file),
          );
          next = [...localUploads];
          syncable.forEach(({ index }, stagedIndex) => {
            next[index] = {
              ...staged[stagedIndex],
              previewUrl: localUploads[index]?.previewUrl || null,
            };
          });
        }
      }
    } catch (error) {
      console.debug('[workbench.ui] synchronized draft attachment staging unavailable', {
        exception_type: error?.constructor?.name || 'Error',
      });
      // Preserve the pre-existing local upload path as an offline-compatible
      // fallback. It remains sendable but is clearly labelled as local-only.
      next = localUploads;
    } finally {
      if (mountedRef.current) {
        const updated = [...attachmentsRef.current, ...next];
        commitComposerSnapshot(inputRef.current, updated, { localEdit: true, persist: true });
        attachmentPendingRef.current = false;
        setAttachmentPending(false);
      } else {
        next.forEach(revokeAttachmentPreview);
      }
    }
  };

  const [draftPreviewIndex, setDraftPreviewIndex] = useState(null);
  // The element that opened the preview: WebKit does not report it through
  // document.activeElement once the dialog has taken focus.
  const [draftPreviewOpener, setDraftPreviewOpener] = useState(null);
  // Short windows earn their space back: the runtime row starts folded and the
  // gear in the heading row opens it on demand.
  const [compactControlsOpen, setCompactControlsOpen, isShortWindow] = useHeightFold();
  const removeAttachment = (id) => {
    setSendError(null);
    const current = attachmentsRef.current;
    const removed = current.find((attachment) => attachment.id === id);
    if (!removed) return;
    revokeAttachmentPreview(removed);
    if (removed.type === 'path') void releaseChatPaths([removed]);
    const updated = current.filter((attachment) => attachment.id !== id);
    commitComposerSnapshot(inputRef.current, updated, { localEdit: true, persist: true });
  };

  const receivePathAttachments = async (select) => {
    if (requestCancelling || attachmentPendingRef.current) return;
    setSendError(null);
    attachmentPendingRef.current = true;
    setAttachmentPending(true);
    setAttachmentError(false);
    try {
      const result = await select();
      if (!mountedRef.current) {
        await window.hashiWorkbench?.releaseChatPaths(
          (result?.attachments || []).map((attachment) => attachment.attachment_id),
        );
        return;
      }
      if (!result?.ok) {
        if (result?.error_code !== 'user_cancelled') setAttachmentError(true);
        return;
      }
      const existingIds = new Set(pathAttachmentIds(attachmentsRef.current));
      const existingPaths = new Set(attachmentsRef.current
        .filter((attachment) => attachment.type === 'path')
        .map((attachment) => attachment.attachment.local_path));
      const available = Math.max(0, Number(result.limits?.max_attachments || 16) - existingIds.size);
      const selected = result.attachments || [];

      // A fixed copy is captured from the native selection, then stored exactly
      // like an upload. The native grant is released afterwards; the copy — not
      // the path — is what the draft keeps.
      const snapshotRecords = selected.filter((attachment) => attachment.reference_mode === 'snapshot');
      const captured = [];
      if (snapshotRecords.length) {
        const draftRoom = Math.max(0, MAX_CHAT_DRAFT_ATTACHMENTS - draftAttachmentIds(attachmentsRef.current).length);
        const capturable = snapshotRecords.slice(0, draftRoom);
        const surplusIds = snapshotRecords.slice(draftRoom).map((attachment) => attachment.attachment_id);
        if (surplusIds.length) setAttachmentError(true);
        if (capturable.length && draftScope) {
          try {
            captured.push(...await capturePathSnapshots(draftScope, capturable));
          } catch (error) {
            console.debug('[workbench.ui] fixed copy capture unavailable', {
              exception_type: error?.constructor?.name || 'Error',
            });
            if (mountedRef.current) setAttachmentError(true);
            await window.hashiWorkbench?.releaseChatPaths(
              capturable.map((attachment) => attachment.attachment_id),
            );
            return;
          }
          void window.hashiWorkbench?.releaseChatPaths(
            capturable.map((attachment) => attachment.attachment_id),
          );
        } else {
          // No draft scope, or no room left for another synchronized copy.
          setAttachmentError(true);
          const unreleased = snapshotRecords.map((attachment) => attachment.attachment_id);
          if (unreleased.length) await window.hashiWorkbench?.releaseChatPaths(unreleased);
        }
      }

      const accepted = [];
      const rejectedIds = [];
      for (const attachment of selected) {
        if (attachment.reference_mode === 'snapshot') continue;
        if (existingIds.has(attachment.attachment_id)) continue;
        if (existingPaths.has(attachment.local_path) || accepted.length >= available) {
          rejectedIds.push(attachment.attachment_id);
          if (!existingPaths.has(attachment.local_path)) setAttachmentError(true);
          continue;
        }
        existingPaths.add(attachment.local_path);
        accepted.push({
          id: `path-${attachment.attachment_id}`,
          type: 'path',
          attachment,
          previewUrl: attachment.thumbnail_data_url || null,
        });
      }
      if (accepted.length || captured.length) {
        const updated = [...attachmentsRef.current, ...captured, ...accepted];
        commitComposerSnapshot(inputRef.current, updated, { localEdit: true, persist: true });
      }
      if (rejectedIds.length) {
        await window.hashiWorkbench?.releaseChatPaths(rejectedIds);
      }
    } catch (error) {
      console.debug('[workbench.ui] local path selection unavailable', {
        exception_type: error?.constructor?.name || 'Error',
      });
      if (mountedRef.current) setAttachmentError(true);
    } finally {
      attachmentPendingRef.current = false;
      if (mountedRef.current) setAttachmentPending(false);
    }
  };

  const selectAttachments = (kind) => {
    setSendError(null);
    if (kind === 'upload' || kind === 'image') {
      setAttachmentError(false);
      const picker = fileInputRef.current;
      if (!picker) return;
      picker.accept = kind === 'image' ? 'image/*' : '';
      picker.click();
      return;
    }
    if (!nativePaths) {
      setAttachmentError(false);
      setAttachmentError('folder');
      return;
    }
    void receivePathAttachments(() => window.hashiWorkbench.selectChatPaths({
      kind,
      title: kind === 'folder' ? ui.attachFolder : kind === 'snapshot' ? ui.attachSnapshot : ui.attachFiles,
      buttonLabel: kind === 'snapshot' ? ui.attachSnapshotAction : ui.attachAction,
      ...(kind === 'snapshot' ? { referenceMode: 'snapshot', usageScope: draftScope || '' } : {}),
    }));
  };

  const isFileDrag = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
  const onDragEnter = (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (requestCancelling || attachmentPendingRef.current) return;
    dragDepthRef.current += 1;
    setDraggingFiles(true);
  };
  const onDragOver = (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = requestCancelling || attachmentPendingRef.current ? 'none' : 'copy';
  };
  const onDragLeave = (event) => {
    if (!isFileDrag(event)) return;
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (!dragDepthRef.current) setDraggingFiles(false);
  };
  const onDrop = (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    if (requestCancelling || attachmentPendingRef.current) return;
    const files = Array.from(event.dataTransfer.files || []);
    if (!files.length) return;
    const hasFolder = Array.from(event.dataTransfer.items || [])
      .some((item) => item.webkitGetAsEntry?.()?.isDirectory);
    setAttachmentError(hasFolder ? 'folder' : false);
    if (!hasFolder) void updateAttachments(files);
  };

  const send = async () => {
    if (!onSend || historyReadOnly) return;
    // The Send click can arrive before WebKit's final input. Keep one send
    // intent through the existing settling task, scoped to this composer.
    if (composerIme.ending && (composerIme.active || composerIme.unconfirmed)) {
      if (pendingImeSendRef.current === composerIme) return;
      pendingImeSendRef.current = composerIme;
      const field = composerRef.current;
      await new Promise(resolve => setTimeout(resolve, 0));
      if (pendingImeSendRef.current !== composerIme) return;
      pendingImeSendRef.current = null;
      if (!mountedRef.current || runtimeScopeRef.current !== runtimeScope
          || composerRef.current !== field || field?.readOnly || offlineReadOnlyRef.current) return;
    }
    if (composerIme.active || composerIme.unconfirmed) return;
    sendPressRef.current = false;
    const text = composerSubmissionText(inputRef.current);
    if (!text && !attachments.length) {
      setSendError('empty');
      reportRuntimeEvent('chat_send_rejected_empty', { agent_id: agent.id });
    }
    if (!text && !attachments.length) return;
    if (requestCancelling || attachmentPendingRef.current) return;
    if (!nativePaths && pathAttachmentIds(attachments).length) {
      setAttachmentError('reselect');
      return;
    }
    if (internetReachable === false && agentRequiresInternet(agent) && !isCommandInput(text)) {
      setSendError(new ChatSendError('agent_no_internet', 503));
      return;
    }
    setSendError(null);
    // Resume/create the shared context while this direct user gesture is still
    // active. The accepted-send cue can then play reliably after async I/O.
    // `mixable` keeps that priming from pausing the user's background audio.
    void unlockAudioFeedback({ mixable: true });

    if (historyNavigation && !historyReadOnly) historyNavigation.onCurrent?.();
    setScrollToLatestRequest((value) => value + 1);
    const currentText = text;
    const currentQuote = activeQuotedReply;
    const outboundText = currentQuote ? encodeQuotedReply(currentQuote, currentText) : currentText;
    const currentAttachments = attachments;
    const sendSequence = ++sendSequenceRef.current;
    // What the conversation already said when this line left. A reply that is
    // not in here is the receipt the unknown-outcome banner would claim is
    // missing, whether it arrived before or after the timeout.
    commandReplyBaselineRef.current = assistantKeySequence(transcriptMessages);
    commandReplyMarkRef.current = transcriptSequenceMark(transcriptMessages);
    let optimisticMessage = null;
    let draftSendContext = captureDraftSendContext(draftScope, draftKey);
    const sentDraftContext = draftSendContext;
    const finishDraftSend = beginComposerDraftSend(draftScope, draftKey);
    let draftClearScheduled = false;
    let draftSyncPromise = Promise.resolve(null);
    const canRestoreFailedDraft = () => sendSequenceRef.current === sendSequence
      && !inputRef.current.trim() && attachmentsRef.current.length === 0
      && !draftHasNewerDeviceEdit(draftKey, sentDraftContext);
    // Clearing after a send must only ever drop the message that send took.
    // The raw text the user had is what the composer still shows, so compare
    // that rather than the trimmed submission text; trailing spaces or a
    // newline must not keep an already sent message in the box. Attachments
    // compare by their stable ids for the same reason.
    const sentComposerText = String(inputRef.current ?? '');
    // Recovery has to judge the send the way the send path did. The controller
    // only routes a line through the command menu when it carries no
    // attachment, so a "/" message with a file went out as ordinary chat and
    // its text stays retryable.
    const sentUploadCount = currentAttachments.filter((attachment) => attachment.type === 'upload').length
      + draftAttachmentIds(currentAttachments).length;
    const sentPathCount = pathAttachmentIds(currentAttachments).length;
    const sentAsCommand = shouldDispatchCommandMenu(outboundText, sentUploadCount, sentPathCount);
    const sentComposerAttachmentIds = composerAttachmentIds(currentAttachments);
    const canClearSentComposer = () => sendSequenceRef.current === sendSequence
      // Never overwrite text the user is composing right now.
      && !composerIme.active
      && String(inputRef.current ?? '') === sentComposerText
      && sameComposerAttachmentIds(
        composerAttachmentIds(attachmentsRef.current), sentComposerAttachmentIds)
      && !draftHasNewerDeviceEdit(draftKey, sentDraftContext);

    try {
      // The caller may establish an exact Session generation before creating
      // the optimistic message. Draft and attachment work remains asynchronous.
      optimisticMessage = await onSendStarted?.(agent, currentText) || null;
      if (draftScope) {
        // Keep draft durability in its serialized queue, but do not make the
        // visible send state wait for it.
        draftSyncPromise = Promise.resolve(syncDraftToServer(draftScope, draftKey, currentText, {
          immediate: true,
          attachmentIds: draftAttachmentIds(currentAttachments),
        })).catch((error) => {
          reportRuntimeEvent('chat_draft_sync_before_send_failed', {
            agent_id: agent.id,
            exception_type: error?.constructor?.name || 'Error',
          });
          return { ok: false, offline: true };
        });
        void draftSyncPromise.then(() => {
          draftSendContext = captureDraftSendContext(draftScope, draftKey);
        });
      }
      // Keep a fallback for failure recovery. On success the context is
      // recaptured after the background sync settles, with its latest revision.
      draftSendContext = captureDraftSendContext(draftScope, draftKey);
      suppressDraftSyncRef.current = true;
      // Emptying the visible composer while send is pending is transient.
      // Only a confirmed send creates an ordered deletion on the server.
      if (canClearSentComposer()) {
        commitComposerSnapshot('', []);
        clearComposerDraft(draftKey);
      }
      if (currentQuote) clearSelectedQuotedReply();

      const uploadFiles = currentAttachments
        .filter((attachment) => attachment.type === 'upload')
        .map((attachment) => attachment.file);
      const currentPathIds = pathAttachmentIds(currentAttachments);
      let resolvedPathAttachments = [];
      if (currentPathIds.length) {
        const resolved = await window.hashiWorkbench?.resolveChatPaths(currentPathIds);
        if (!resolved?.ok) throw new Error(resolved?.error_code || 'attachment_validation_failed');
        resolvedPathAttachments = resolved.attachments || [];
      }
      const synchronizedAttachmentIds = draftAttachmentIds(currentAttachments);
      await onSend(agent, outboundText, uploadFiles, resolvedPathAttachments, {
        displayText: currentText,
        draftScope,
        draftAttachmentIds: synchronizedAttachmentIds,
        optimisticMessage,
      });
      const canClearDraft = () => sendSequenceRef.current === sendSequence
        && !inputRef.current.trim() && attachmentsRef.current.length === 0
        && !draftHasNewerDeviceEdit(draftKey, sentDraftContext);
      draftClearScheduled = true;
      void draftSyncPromise.then(() => {
        if (!canClearDraft()) return;
        return clearDraftAfterSend(
          draftScope,
          draftKey,
          captureDraftSendContext(draftScope, draftKey),
          { shouldClear: canClearDraft },
        );
      }).finally(finishDraftSend).catch((error) => {
        reportRuntimeEvent('chat_draft_clear_after_send_failed', {
          agent_id: agent.id,
          exception_type: error?.constructor?.name || 'Error',
        });
      });
      void releaseChatPaths(currentAttachments);
      if (canRestoreFailedDraft()) setComposerExpanded(false);
      setSendSuccess(true);
      void playAudioFeedback('send');
      if (sendSuccessTimerRef.current !== null) clearTimeout(sendSuccessTimerRef.current);
      sendSuccessTimerRef.current = setTimeout(() => {
        sendSuccessTimerRef.current = null;
        setSendSuccess(false);
      }, 150);
      currentAttachments.forEach((attachment) => {
        revokeAttachmentPreview(attachment);
      });
    } catch (error) {
      try { onSendFailed?.(agent, optimisticMessage, error); } catch {}
      console.error('[workbench.ui] send failed', {
        exception_type: error?.constructor?.name || 'Error',
      });
      // A dispatched command whose receipt was lost may already have run, so
      // only a failure that proves it never left puts the line back.
      const typedSendError = chatSendErrorSnapshot(error);
      const restoreDraft = commandDraftRestore(error, sentAsCommand);
      if (restoreDraft && canRestoreFailedDraft()) {
        commitComposerSnapshot(currentText, currentAttachments, { localEdit: true });
        suppressDraftSyncRef.current = false;
        if (draftKey) {
          restoreDraftOnSendFailed(
            draftScope,
            draftKey,
            draftSendContext,
            currentText,
            currentAttachments,
          );
          writeComposerDraftAttachments(draftKey, currentAttachments);
        }
      }
      void playAudioFeedback('failed');
      const errCode = typedSendError?.code || error?.message || 'send_failed';
      if (!restoreDraft) {
        reportRuntimeEvent('chat_send_restore_withheld', {
          agent_id: agent.id,
          command: typedSendError?.command || null,
        });
        // Say what happened instead: sent, result unconfirmed -- unless the
        // command already answered. A command streams its progress into this
        // transcript while the wait runs, so by the time the timeout lands the
        // chat is often already showing what happened; announcing a missing
        // receipt there would contradict the screen and would never retire.
        if (hasNewAssistantReply(
          commandReplyBaselineRef.current, transcriptRef.current, commandReplyMarkRef.current,
        )) {
          commandReplyBaselineRef.current = null;
          commandReplyMarkRef.current = null;
          setSendError(null);
        } else {
          setSendError({
            code: 'command_outcome_unknown',
            status: 400,
            // The copy names the command, so fall back to the line this send
            // actually carried when the failure carried no command of its own.
            command: typedSendError?.command || currentText.trim().split(/\s+/u)[0] || '',
          });
        }
        // The stored draft this send emptied has to go too, or a remount pulls
        // the line back and invites the second run. A newer edit still wins.
        draftClearScheduled = true;
        void draftSyncPromise.then(() => {
          if (!canRestoreFailedDraft()) return undefined;
          return clearDraftAfterSend(
            draftScope,
            draftKey,
            captureDraftSendContext(draftScope, draftKey),
            { shouldClear: canRestoreFailedDraft },
          );
        }).catch((error) => {
          reportRuntimeEvent('chat_draft_clear_after_unconfirmed_command_failed', {
            agent_id: agent.id,
            exception_type: error?.constructor?.name || 'Error',
          });
        }).finally(finishDraftSend);
      } else {
        // A restored line is normally explained by the command panel in chat,
        // but a refusal that carries its own wording (the over-long sys body
        // names the maximum) has to say it here or the operator never sees why
        // the line came back.
        setSendError(typedSendError && optimisticMessage && !typedSendError.publicMessage
          ? null
          : (typedSendError || errCode));
      }
      reportRuntimeEvent('chat_send_failed', {
        agent_id: agent.id,
        error: errCode,
        exception_type: error?.constructor?.name || 'Error',
      });
    } finally {
      if (!draftClearScheduled) finishDraftSend();
    }
  };

  const chooseDraftConflict = async (choice) => {
    const chosen = await resolveDraftConflict(
      draftScope,
      draftKey,
      choice,
      inputRef.current,
      draftAttachmentIds(attachmentsRef.current),
    );
    if (choice === 'other') {
      commitComposerSnapshot(chosen, readComposerDraftAttachments(draftKey));
    }
  };

  const restoreSimpleDraft = () => {
    const text = simpleDraftAvailable?.remoteText || '';
    const synchronized = draftAttachmentsFromDescriptors(simpleDraftAvailable?.remoteAttachments);
    const localOnly = attachmentsRef.current.filter((attachment) => attachment.type !== 'draft');
    const restoredAttachments = [...synchronized, ...localOnly];
    recordComposerDraftLocalEdit(draftScope, draftKey, text, draftAttachmentIds(restoredAttachments), restoredAttachments);
    persistComposerDraftSnapshot(draftScope, draftKey, text, restoredAttachments);
    commitComposerSnapshot(text, restoredAttachments);
    simpleOfferHeldRef.current = false;
    setSimpleDraftAvailable(null);
  };

  const replaceSimpleDraft = async () => {
    const text = inputRef.current;
    simpleOfferHeldRef.current = false;
    setSimpleDraftAvailable(null);
    await syncDraftToServer(draftScope, draftKey, text, {
      immediate: true,
      attachmentIds: draftAttachmentIds(attachmentsRef.current),
    });
  };

  const onKeyDown = (e) => {
    if (composerIme.active || composerIme.unconfirmed || e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) return;
    // Tab takes the ghost draft only into an empty field; a person who has
    // started typing keeps their own text and their own Tab.
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey
      && autoDraft.ghost && !inputRef.current) {
      e.preventDefault();
      acceptAutoDraft(autoDraft.ghost);
      return;
    }
    if (commandPickerRef.current?.handleKeyDown(e)) return;
    if (e.key === 'Escape' && composerExpanded) {
      e.preventDefault();
      setComposerExpanded(false);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !historyReadOnly) {
      if (commandPickerVisible) {
        e.preventDefault();
        return;
      }
      if (Date.now() - lastCommandPickTimeRef.current < 300) {
        e.preventDefault();
        return;
      }
      if (Date.now() - lastCompositionEndTimeRef.current < 150) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      send();
    }
  };

  const onPaste = (e) => {
    const items = e.clipboardData?.items || [];
    const files = [];
    for (const item of items) {
      const file = item.getAsFile?.();
      if (file) files.push(file);
    }
    if (files.length) {
      e.preventDefault();
      if (!requestCancelling && !attachmentPendingRef.current) void updateAttachments(files);
      return;
    }
    const restored = applyCopiedResourcePaste(e);
    if (restored !== null) commitComposerSnapshot(restored, attachmentsRef.current, { localEdit: true });
  };

  const stop = async () => {
    if (historyReadOnly || state.cancellingRequest) return;
    try {
      if (onCancel) {
        await onCancel(agent, activeRequestId);
      }
    } catch (error) {
      console.error('[workbench.ui] request cancel failed', {
        exception_type: error?.constructor?.name || 'Error',
      });
    }
  };

  useEffect(() => {
    const currentBackend = agent.activeBackend || session?.engine || agent.engine || '';
    if (runtimeApplyingRef.current) return;
    const currentModel = agent.model || session?.model || 'default';
    setSelectedBackend(currentBackend);
    if (isFixedRoleConfiguredBackend(currentBackend, currentModel, backendCatalogue)) {
      setSelectedModel(HER_SINGLE_MODEL_SENTINEL);
    } else {
      setSelectedModel(currentModel);
    }
    setSelectedEffort(effectiveConfiguration.effort);
    setSelectedProvider(effectiveConfiguration.provider);
    setSelectedProviderId(effectiveConfiguration.provider_id);
  }, [session?.engine, session?.model, session?.effort, agent.activeBackend, agent.engine, agent.model,
    effectiveConfiguration.effort, effectiveConfiguration.provider, effectiveConfiguration.provider_id, backendCatalogue]);

  const availableCommands = commands || [];
  const effectiveBackend = agent.activeBackend || session?.engine || agent.engine || '';
  const effectiveModel = isFixedRoleConfiguredBackend(effectiveBackend, agent.model || session?.model, backendCatalogue)
    ? HER_SINGLE_MODEL_SENTINEL
    : (agent.model || session?.model || 'default');
  const backendOptions = backendOptionsForAgent(agent.allowedBackends, effectiveBackend);
  const agentBackendCatalogue = useMemo(
    () => backendCatalogueForAgent(backendCatalogue, agent.allowedBackends),
    [backendCatalogue, agent.allowedBackends],
  );
  const supportsBackend = availableCommands.includes('backend');
  const showBackend = backendOptions.length > 0 || Boolean(agent.activeBackend || agent.engine);
  const supportsModel = availableCommands.includes('model') || agent.type === 'flex';

  const activeBackendKey = selectedBackend || effectiveBackend;
  const isHerV3Selection = isHerV3Backend(activeBackendKey);
  const isHerSelection = !isHerV3Selection && isFixedRoleConfiguredBackend(activeBackendKey, selectedModel, backendCatalogue);
  const modelChoices = useMemo(
    () => (isHerSelection
      ? []
      : isHerV3Selection ? providerModelChoicesForBackend(agentBackendCatalogue, activeBackendKey, hubManaged) : modelChoicesForAgent(
          backendCatalogue,
          supportsBackend
            ? agent.allowedBackends
            : [{ engine: activeBackendKey, model: selectedModel }],
          activeBackendKey,
          selectedModel,
        )),
    [activeBackendKey, agent.allowedBackends, agentBackendCatalogue, backendCatalogue, hubManaged, isHerSelection, isHerV3Selection, selectedModel, supportsBackend],
  );
  const configuredProviderIds = useMemo(
    () => Object.keys(agentBackendCatalogue['her-v3']?.providers || {}),
    [agentBackendCatalogue],
  );
  const currentProvider = selectedProviderId || selectedProvider;
  const matchedHerV3Choice = useMemo(
    () => (isHerV3Selection ? findMatchingProviderModelChoice(modelChoices, currentProvider, selectedModel, {
      exact: Boolean(selectedProviderId), providerIds: configuredProviderIds,
    }) : null),
    [configuredProviderIds, currentProvider, isHerV3Selection, modelChoices, selectedModel, selectedProviderId],
  );
  const resolvedHerV3Provider = matchedHerV3Choice?.provider || currentProvider;
  const resolvedHerV3Model = matchedHerV3Choice?.model || selectedModel;
  const selectedHerV3Value = encodeModelChoice('her-v3', resolvedHerV3Model, resolvedHerV3Provider);
  const effortOptions = isHerV3Selection && selectedProviderId && !matchedHerV3Choice ? [] : effortOptionsForModel(
    agentBackendCatalogue,
    activeBackendKey,
    isHerV3Selection ? resolvedHerV3Model : selectedModel,
    {},
    isHerV3Selection ? resolvedHerV3Provider : (agent.allowedBackends || []).find((backend) => (
      backend.engine === activeBackendKey && backend.model === selectedModel
    ))?.provider || '',
  );
  const supportsEffort = (availableCommands.includes('effort') || agent.type === 'flex') && effortOptions.length > 0;

  const runCommand = async (cmd) => {
    if (!onRunCommand) return false;
    setIsApplying(true);
    try {
      await onRunCommand(agent.id, cmd);
      return true;
    } finally {
      setIsApplying(false);
    }
  };

  const onEffortChange = async (effort) => {
    if (isHerV3Selection) {
      await runRuntimeSelection(`/effort ${effort}`, {
        engine: 'her-v3', provider: resolvedHerV3Provider, model: resolvedHerV3Model, effort,
      });
      return;
    }
    const applied = await runCommand(`/effort ${effort}`);
    if (applied) setSelectedEffort(effort);
  };

  const onBackendChange = async (value) => {
    if (isHerV3Backend(value)) {
      if (supportsBackend && value !== effectiveBackend) {
        await runRuntimeSelection('/backend her-v3', { engine: 'her-v3' });
      }
      return;
    }
    setSelectedBackend(value);
    const isHer = isFixedRoleConfiguredBackend(value, '', backendCatalogue);
    const preferred = (agent.allowedBackends || []).find((b) => b.engine === value)?.model;
    const nextModel = isHer
      ? HER_SINGLE_MODEL_SENTINEL
      : preferredModelForBackend(
          agentBackendCatalogue,
          value,
          preferred,
        );
    if (nextModel) setSelectedModel(nextModel);
    if (!supportsBackend || !value || value === effectiveBackend || !nextModel) return;
    try {
      await runCommand(backendCommandFor(value, nextModel));
    } catch (_error) {
      setSelectedBackend(effectiveBackend);
      setSelectedModel(effectiveModel);
    }
  };

  const onModelChange = async (value) => {
    const choice = decodeModelChoice(value);
    if (!choice || !supportsModel) return;
    if (isHerV3Backend(choice.engine)) {
      const matchedChoice = findMatchingProviderModelChoice(modelChoices, choice.provider, choice.model, { exact: true });
      if (!choice.provider || !matchedChoice) return;
      await runRuntimeSelection(`/model ${matchedChoice.model}`, {
        engine: matchedChoice.engine,
        provider: matchedChoice.provider,
        model: matchedChoice.model,
      });
      return;
    }
    if (isFixedRoleConfiguredBackend(choice.engine, choice.model, backendCatalogue)) return;
    setSelectedBackend(choice.engine);
    setSelectedModel(choice.model);
    if (choice.engine === effectiveBackend && choice.model === effectiveModel) return;
    try {
      if (supportsBackend && choice.engine !== effectiveBackend) {
        await runCommand(backendCommandFor(choice.engine, choice.model));
        return;
      }
      await runCommand(`/model ${choice.model}`);
    } catch (_error) {
      setSelectedBackend(effectiveBackend);
      setSelectedModel(effectiveModel);
    }
  };

  const applyConfirmedConfiguration = (configuration) => {
    setSelectedBackend(configuration.engine);
    setSelectedProvider(configuration.provider);
    setSelectedProviderId(configuration.provider_id);
    setSelectedModel(configuration.model);
    setSelectedEffort(configuration.effort);
  };
  const runRuntimeSelection = async (command, selection) => {
    if (!onRunCommand || runtimeApplyingRef.current) return;
    const scope = runtimeScopeRef.current;
    runtimeApplyingRef.current = true;
    setIsApplying(true);
    setRuntimeApplyError(null);
    try {
      const result = await onRunCommand(agent.id, command, {
        runtimeSelection: { ...selection, providers: configuredProviderIds },
      });
      if (!mountedRef.current || runtimeScopeRef.current !== scope) return;
      if (!result?.runtimeConfiguration) throw new Error('runtime_configuration_unverified');
      applyConfirmedConfiguration(result.runtimeConfiguration);
    } catch (error) {
      if (!mountedRef.current || runtimeScopeRef.current !== scope) return;
      if (error.runtimeConfiguration) applyConfirmedConfiguration(error.runtimeConfiguration);
      setRuntimeApplyError({ unconfirmed: !error.runtimeConfiguration });
    } finally {
      runtimeApplyingRef.current = false;
      if (mountedRef.current && runtimeScopeRef.current === scope) setIsApplying(false);
    }
  };

  const expandButton = (
    <button
      type="button"
      className="composer-expand-toggle"
      data-ui-variant="quiet"
      aria-label={composerExpansionLabel}
      title={composerExpansionLabel}
      aria-pressed={composerExpanded}
      hidden={composerExpanded}
      disabled={draftReadOnly}
      onClick={() => {
        if (draftReadOnly) return;
        diagnoseIme(composerRef.current, 'expand_toggle', 'applied', composerIme.describe(composerRef.current));
        setComposerExpanded((expanded) => !expanded);
        composerRef.current?.focus({ preventScroll: true });
      }}
    >
      <ComposerIcon name={composerExpanded ? 'collapse' : 'expand'} />
    </button>
  );

  return (
    <section data-chat-agent-id={agent.id} className={`panel${simpleMode ? ` simple-panel${hasSimpleConversation ? '' : ' simple-empty'}` : ''}${composerExpanded && !draftReadOnly ? ' composer-expanded' : ''}`} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {draggingFiles ? (
        <div className="chat-file-drop-hint" role="status">
          {nativePaths ? ui.dropPathsHere : ui.dropFilesHere}
        </div>
      ) : null}
      {!simpleMode ? <div className="panel-header">
        <div className="panel-heading-row" data-controls={compactControlsOpen ? 'open' : 'closed'}>
          {isShortWindow && !historyReadOnly && (showBackend || supportsModel || supportsEffort) ? (
            <button
              type="button"
              className="panel-controls-toggle"
              data-testid="runtime-controls-toggle"
              data-ui-variant="quiet"
              aria-expanded={compactControlsOpen}
              aria-label={compactControlsOpen ? ui.collapseMessage : ui.expandMessage}
              title={compactControlsOpen ? ui.collapseMessage : ui.expandMessage}
              onClick={() => setCompactControlsOpen((open) => !open)}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="panel-controls-toggle-icon">
                <path d="M2.5 5h11M2.5 11h11" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                <circle cx="6" cy="5" r="1.6" fill="currentColor" />
                <circle cx="10.5" cy="11" r="1.6" fill="currentColor" />
              </svg>
            </button>
          ) : null}
          <div className="title">
            <span
              className={`status-dot ${agentStatusTone(agent, agentStatus)}`}
              title={agentStatusText[agentStatus]}
              aria-label={agentStatusText[agentStatus]}
            />
            <div className="chat-agent-identity">
              <EditableAgentIdentity agent={agent} onSave={readOnly ? undefined : onSaveIdentity} ui={ui} connectionId={connectionId} connectionScope={connectionScope} />
              <span className="agent-id" dir="ltr"><code>{agent.id}</code></span>
            </div>
          </div>
          {telegramMirror ? <span className={`telegram-mirror-badge ${telegramMirror === 'on' ? 'is-on' : 'is-off'}`} title={ui.telegramMirrorDescription} role="status">
            {telegramMirror === 'on' ? ui.telegramMirrorBadgeOn : ui.telegramMirrorBadgeOff}
          </span> : null}
          {onSearch ? <button type="button" className="chat-search-button" data-ui-variant="quiet"
            onClick={onSearch} aria-label={searchLabel} title={searchLabel}><SearchIcon /></button> : null}
          {liveCall && !readOnly && !historyNavigation ? (
            <CallEntryButtons liveCall={liveCall} language={language} agentId={agent.id} disabled={voiceBusy}/>
          ) : null}
          {onAgentMenuRequest && !historyNavigation && !readOnly ? (
            <button type="button" className="chat-agent-more-button" data-ui-variant="quiet"
              onClick={(event) => onAgentMenuRequest(agent, event.currentTarget)}
              aria-label={ui.agentMenuMore} title={ui.agentMenuMore}>{'\u22ef'}</button>
          ) : null}
        </div>

        {!historyReadOnly && (showBackend || supportsModel || supportsEffort) && (
          <div className="runtime-controls">
            {showBackend && (
              <div className="runtime-control">
                <label>{ui.backend}</label>
                <select
                  value={selectedBackend}
                  disabled={isApplying || !supportsBackend}
                  onChange={(e) => onBackendChange(e.target.value)}
                >
                  {backendOptions.map((engine) => (
                    <option key={engine} value={engine}>{engine}</option>
                  ))}
                </select>
              </div>
            )}

            {supportsModel && (
              <div className="runtime-control">
                <label>{ui.model}</label>
                {isHerV3Selection ? (
                  <select
                    value={selectedHerV3Value}
                    disabled={isApplying || modelChoices.length === 0}
                    aria-label={ui.model}
                    onChange={(event) => void onModelChange(event.target.value)}
                  >
                    {!matchedHerV3Choice ? (
                      <option value={selectedHerV3Value} disabled>
                        {currentProvider ? `${currentProvider} · ${selectedModel}` : ui.unknownModel}
                      </option>
                    ) : null}
                    {modelChoices.map(choice => (
                      <option key={`${choice.provider}:${choice.model}`}
                        value={encodeModelChoice('her-v3', choice.model, choice.provider)}>{choice.label}</option>
                    ))}
                  </select>
                ) : isHerSelection ? (
                  <select
                    value={encodeModelChoice(activeBackendKey, HER_SINGLE_MODEL_SENTINEL)}
                    disabled
                    aria-label={ui.model}
                  >
                    <option value={encodeModelChoice(activeBackendKey, HER_SINGLE_MODEL_SENTINEL)}>
                      {HER_SINGLE_MODEL_SENTINEL}
                    </option>
                  </select>
                ) : (
                  <select
                    value={modelChoices.length ? encodeModelChoice(selectedBackend, selectedModel) : ''}
                    disabled={isApplying || modelChoices.length === 0}
                    onChange={(e) => onModelChange(e.target.value)}
                  >
                    {modelChoices.length === 0 ? <option value="">{ui.unknownModel}</option> : null}
                    {backendOptions.map((engine) => {
                      if (isHerV3Backend(engine) || isFixedRoleConfiguredBackend(engine, '', backendCatalogue)) return null;
                      const choices = modelChoices.filter((choice) => choice.engine === engine);
                      if (!choices.length) return null;
                      return (
                        <optgroup key={engine} label={engine}>
                          {choices.map((choice) => (
                            <option
                              key={`${choice.engine}:${choice.model}`}
                              value={encodeModelChoice(choice.engine, choice.model)}
                            >
                              {choice.model}
                            </option>
                          ))}
                        </optgroup>
                      );
                    })}
                  </select>
                )}
              </div>
            )}

            {supportsEffort && (
              <div className="runtime-control effort-control">
                <label htmlFor={`effort-${agent.id}`}>{ui.effort}</label>
                <select
                  id={`effort-${agent.id}`}
                  className="effort-select"
                  value={selectedEffort}
                  disabled={isApplying}
                  onChange={(event) => void onEffortChange(event.target.value)}
                >
                  {selectedEffort && !effortOptions.includes(selectedEffort) ? (
                    <option value={selectedEffort}>{selectedEffort}</option>
                  ) : null}
                  {effortOptions.map((effort) => (
                    <option key={effort} value={effort}>{effort}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}
        {isApplying && runtimeApplyingRef.current ? (
          <div className="runtime-apply-status" role="status">{draftText.runtimeApplying}</div>
        ) : null}
        {runtimeApplyError ? (
          <div className="runtime-apply-error" role="alert">
            <span>{runtimeApplyError.unconfirmed ? draftText.runtimeApplyUnconfirmed : draftText.runtimeApplyFailed}</span>
            <NoticeDismiss label={draftText.dismissNotice} onDismiss={() => setRuntimeApplyError(null)} />
          </div>
        ) : null}
      </div> : null}

      {historyNavigation ? <nav className="chat-original-navigation" aria-label={quoteUi.actions}>
        <button type="button" className="chat-original-back" data-ui-variant="secondary" onClick={historyNavigation.onBack}>{quoteUi.back}</button>
        <span className="chat-original-state">{historyReadOnly ? quoteUi.readOnly : quoteUi.located}</span>
        <span className="chat-original-position" aria-live="polite">{historyNavigation.position}</span>
        <button type="button" data-ui-variant="secondary" disabled={!historyNavigation.canPrevious}
          onClick={historyNavigation.onPrevious} aria-label={quoteUi.previous} title={quoteUi.previous}>↑</button>
        <button type="button" data-ui-variant="secondary" disabled={!historyNavigation.canNext}
          onClick={historyNavigation.onNext} aria-label={quoteUi.next} title={quoteUi.next}>↓</button>
        <button type="button" className="chat-original-current" data-ui-variant="quiet" onClick={historyNavigation.onCurrent}>{quoteUi.current}</button>
      </nav> : null}

      {simpleMode && !hasSimpleConversation ? (
        <div className="simple-empty-state" role="status">
          <h1>{simpleText?.greeting || 'How can I help you today?'}</h1>
          <p>{simpleText?.subtitle || 'Ask a question, get ideas, find answers, or get work done.'}</p>
        </div>
      ) : null}

      <div className="chat-notice-stack">
        {!simpleMode && !historyNavigation && pinnedMessage && onClearPinnedMessage ? (
          <PinnedMessageBar
            message={pinnedMessage}
            onClear={onClearPinnedMessage}
            ui={ui}
          />
        ) : null}
      </div>
      <ConversationMediaScope agentId={agent.id} sessionId={state.sessionId}
        contextGeneration={state.contextGeneration} visible={transcriptVisible}>
      <ChatTranscript
        key={`transcript:${agent.id}:${connectionId}:${connectionScope}:${state.sessionId}:${state.contextGeneration}`}
        visible={transcriptVisible}
        scrollRequest={`${scrollToLatestRequest}:${conversationOpenRequest}`}
        captureRendered={historyNavigation || readOnly || state.cachedPresentation ? null : captureRendered}
        onAcknowledgeRendered={historyNavigation || readOnly || state.cachedPresentation ? null : onAcknowledgeRendered}
        agent={agent}
        agentId={agent.id}
        connectionId={connectionId}
        connectionScope={connectionScope}
        sessionId={state.sessionId}
        contextGeneration={state.contextGeneration}
        displayName={displayName}
        userProfile={userProfile}
        backend={agent.activeBackend || session?.engine || agent.engine || ''}
        messages={transcriptMessages}
        questionWorking={state.isTyping || agent.is_generating === true}
        refreshMode={refreshMode}
        isTyping={historyNavigation ? false
          : !voiceAwaitingConfirmation && (state.isTyping || isShadowAgentAwaitingReply(agent, state))}
        pinnedMessage={pinnedMessage}
        onPinMessage={onPinMessage}
        onPinToTop={onPinToTop}
        onReplyMessage={historyReadOnly ? null : selectQuotedReply}
        onParkTopic={!historyReadOnly && !historyNavigation && onRunCommand && state.sessionId
          && Number.isSafeInteger(state.contextGeneration) ? parkTopic : null}
        ui={ui}
        language={language}
        ingressConfirmations={transcriptIngressConfirmations}
        onIngressConfirmationDecision={onIngressConfirmationDecision ? decideIngressConfirmation : null}
        confirmationUi={draftText}
        quoteUi={quoteUi}
        historyNavigation={historyNavigation}
         onLoadOlder={historyNavigation ? null : onLoadOlder}
         olderHistoryStatus={state.olderHistoryStatus}
         olderHistoryComplete={state.olderHistoryComplete}
         hasTranscriptSnapshot={state.hasTranscriptSnapshot}
         readOnly={readOnly}
       />
      </ConversationMediaScope>

      {!historyReadOnly ? <div className="chat-decision-dock">
      <PermissionPrompt variant={variant}
        agentId={agent.id} sessionId={state.sessionId} contextGeneration={state.contextGeneration}
        connectionId={connectionId} connectionScope={connectionScope}
        locale={ui.chatMessageLocale} visible={transcriptVisible}
        working={state.isTyping || agent.is_generating === true}
        refreshMode={refreshMode} />
      </div> : null}
      {!historyNavigation && historyFeedback.visible ? <p className="chat-runtime-notice" role="status">
        <span>{historyError}</span><NoticeDismiss label={draftText.dismissNotice} onDismiss={historyFeedback.dismiss} />
      </p> : null}
      {!historyNavigation && requestFeedback.visible ? <p className="chat-runtime-notice" role="status">
        {ui[notice]}
        {requestError ? <NoticeDismiss label={draftText.dismissNotice} onDismiss={requestFeedback.dismiss} /> : null}
      </p> : null}
      {!historyNavigation && parkError ? <p className="chat-runtime-notice" role="alert"><span>{ui.parkChatFailed || 'Could not park this topic.'}</span><NoticeDismiss label={draftText.dismissNotice} onDismiss={() => setParkError(false)} /></p> : null}
      {/* One status area owns one grid row: the recorder's own line and the pending
          transcription line stack inside it instead of competing for the same row. */}
      {!draftReadOnly ? <div className="voice-status-stack">
        <VoiceRecorderStatus voice={voice} locale={ui.chatMessageLocale} />
        {pendingVoiceLine
          ? <PendingVoiceConfirmation key={voiceScope} request={pendingVoice}
            scope={{ scopeKey: voiceScope, agentId: agent.id, sessionId: state.sessionId,
              contextGeneration: state.contextGeneration, connectionId }} enabled={voiceConfirmationEnabled}
            onSend={sendVoiceWithDraft} locale={ui.chatMessageLocale} /> : null}
      </div> : null}

      {!draftReadOnly && draftSyncState.conflict ? (
        <div className="composer-draft-banner composer-draft-conflict" role="status">
          <span className="composer-draft-banner-text">{draftText.draftConflict}</span>
          <span className="composer-draft-banner-actions">
            <button type="button" data-ui-variant="quiet" onClick={() => void chooseDraftConflict('this')}>
              {draftText.draftConflictUseThis}
            </button>
            <button type="button" data-ui-variant="quiet" onClick={() => void chooseDraftConflict('other')}>
              {draftText.draftConflictUseOther}
            </button>
            {/* Closing the banner keeps this draft, which is the same
                convergence as choosing it: one click, no unread nag. */}
            <NoticeDismiss label={draftText.dismissNotice} onDismiss={() => void chooseDraftConflict('this')} />
          </span>
        </div>
      ) : null}

      {!draftReadOnly && simpleMode && simpleDraftAvailable && !draftSyncState.conflict ? (
        <div className="composer-draft-banner composer-draft-available" role="status">
          <span className="composer-draft-banner-text">{draftText.draftAvailableNotice}</span>
          <span className="composer-draft-banner-actions">
            <button type="button" data-ui-variant="quiet" onClick={restoreSimpleDraft}>
              {draftText.draftRestore}
            </button>
            <button type="button" data-ui-variant="quiet" onClick={() => void replaceSimpleDraft()}>
              {draftText.draftReplace}
            </button>
            {/* Keeping the local text is the safe default: closing the banner
                hides it, keeps what was typed, and leaves the offer held so the
                autosave cannot overwrite the draft the banner describes. */}
            <NoticeDismiss label={draftText.dismissNotice} onDismiss={() => setSimpleDraftAvailable(null)} />
          </span>
        </div>
      ) : null}

      {queueNotice.visible ? <div className="runtime-apply-status chat-queue-notice" role="status">
        {draftText[queueTextKey]}
      </div> : null}
      {transcriptVisible && !draftReadOnly && draftPreviewIndex !== null && attachments[draftPreviewIndex] ? (
        <AttachmentLightbox
          draftScope={draftScope}
          locale={language}
          attachments={attachments}
          index={draftPreviewIndex}
          opener={draftPreviewOpener}
          ui={ui}
          closeLabel={draftText.dismissNotice}
          onClose={() => setDraftPreviewIndex(null)}
          onIndex={(next) => setDraftPreviewIndex(next)}
          onRemove={(id) => {
            const remaining = attachments.length - 1;
            removeAttachment(id);
            if (remaining <= 0) {
              setDraftPreviewIndex(null);
            } else {
              setDraftPreviewIndex((current) => Math.min(current ?? 0, remaining - 1));
            }
          }}
        />
      ) : null}
      {!draftReadOnly && attachmentError ? (
        <p className="attachment-error" role="alert"><span>{attachmentError === 'folder' ? attachmentTargetLabels.folder
          : attachmentError === 'reselect' ? attachmentTargetLabels.reselect : ui.attachmentSelectionFailed}</span><NoticeDismiss label={draftText.dismissNotice} onDismiss={() => setAttachmentError(false)} /></p>
      ) : null}
      {!historyReadOnly && sendError ? (
        <p className="attachment-error send-error" role="alert"><span>{formatSendError(sendError, ui)}</span><NoticeDismiss label={draftText.dismissNotice} onDismiss={() => setSendError(null)} /></p>
      ) : null}

      {!historyReadOnly && activeQuotedReply ? <QuotedReplyCard quote={activeQuotedReply} labels={quoteUi}
        locale={ui.chatMessageLocale} onClear={clearSelectedQuotedReply}
        className="composer-quoted-reply" /> : null}

      {!draftReadOnly && !composerExpanded && (input || attachments.length) && draftProblem ? (
        <span
          className="composer-draft-status"
          role={draftPersistenceError ? 'alert' : 'status'}
        >
          {draftProblem}
        </span>
      ) : null}

      {!historyReadOnly ? <CommandPicker ref={commandPickerRef} agentId={agent.id} open={commandPickerVisible}
        query={slashQuery || ''} ui={ui} mirrorState={telegramMirror}
        blocked={commandSubmissionBlocked || selectCommandText(input, 'help', attachments.length) === null}
        blockedReason={commandSubmissionBlocked ? 'busy' : 'draft'}
        onClose={() => { setCommandPickerOpen(false); setDismissedCommandInput(input); }}
        onOptionMouseDown={keepMobileComposerFocus}
        onPick={(name) => {
          lastCommandPickTimeRef.current = Date.now();
          const text = selectCommandText(input, name, attachments.length);
          if (text === null) return;
          placeDraftCaretRef.current = true;
          commitComposerSnapshot(text, attachmentsRef.current, { localEdit: true });
          setCommandPickerOpen(false); setDismissedCommandInput(text);
        }}
      /> : null}

      {!historyReadOnly ? <CommandPanel
        open={commandPanelOpen}
        panel="agent"
        agentId={agent.id}
        connectionId={connectionId || ''}
        language={ui.chatMessageLocale}
        scopeLabel={commandPanelText.commandPanelScopeAgent}
        onClose={() => setCommandPanelOpen(false)}
        onRun={async (command) => {
          if (!commandPanelContext?.onAction) {
            throw Object.assign(new Error('command_panel_unavailable'), { code: 'command_panel_unavailable' });
          }
          if (commandSubmissionBlocked) {
            throw Object.assign(new Error('command_panel_busy'), { code: 'command_panel_busy' });
          }
          // The per-Agent panel declares its own scope, so the backend can
          // refuse an instance-wide variant of a dual-scope command here.
          const result = await commandPanelContext.onAction(agent.id, {
            op: 'open', command, panelScope: 'agent',
          });
          if (result && result.ok === false) {
            throw Object.assign(new Error(String(result.error_code || 'command_failed')), {
              code: result.error_code,
            });
          }
          return result;
        }}
      /> : null}

      <div hidden={draftReadOnly} className={simpleMode ? 'simple-composer-layout' : 'composer-layout'}>
        {composerExpanded ? (
          <div className="composer-expanded-head">
            <strong className="composer-expanded-title">{ui.editMessage}</strong>
            {composerHasTurn && (draftProblem || draftSyncState.syncStatus === 'saved') && (
              <span
                className={`composer-expanded-saved${draftProblem ? ' composer-draft-status' : ''}`}
                role={draftPersistenceError ? 'alert' : 'status'}
              >
                {!draftProblem && <ComposerIcon name="check" />}
                {draftProblem || draftText.draftSaved}
              </span>
            )}
            <button
              type="button"
              className="composer-expanded-collapse"
              data-ui-variant="quiet"
              aria-label={ui.collapseComposer || '收起'}
              title={ui.collapseComposer || '收起'}
              onClick={() => {
                if (draftReadOnly) return;
                setComposerExpanded(false);
              }}
            >
              <ComposerIcon name="collapse" />
            </button>
          </div>
        ) : null}
        <div className="composer-well">
          {!draftReadOnly && !simpleMode ? (
            <AutoDraftSuggestions
              capsules={autoDraft.capsules}
              ghost={autoDraft.ghost}
              label={autoDraftText.suggestionsLabel}
              hint={autoDraftText.ghostHint}
              onAccept={acceptAutoDraft}
            />
          ) : null}
          {!draftReadOnly && !!attachments.length && (
            <AttachmentTray
              attachments={attachments}
              details={!simpleMode}
              ui={ui}
              hint={attachments.some((attachment) => attachment.type === 'path' || attachment.type === 'local')
                ? draftText.draftAttachmentsLocal
                : ''}
              onRemove={removeAttachment}
              onOpen={(index, opener) => {
                setDraftPreviewOpener(opener || null);
                setDraftPreviewIndex(index);
              }}
            />
          )}
          <div hidden={draftReadOnly} className={`composer-field${cornerExpand ? '' : ' has-expand-toggle'}`}>
            <CallEntryNote text={callEntryNote} />
            {!cornerExpand && expandButton}
            <textarea
              data-testid="composer-input"
              ref={composerIme.attach}
              rows={1}
              enterKeyHint={mobileComposer ? 'enter' : undefined}
              autoCorrect="on"
              autoCapitalize="sentences"
              spellCheck={true}
              aria-label={composerPlaceholder || ui.messageShort || ui.messagePlaceholder}
              readOnly={draftReadOnly}
              onChange={(e) => {
                // A released composition's trailing input is left unsupervised: it
                // must not confirm or journal the unselected Pinyin it carries.
                if (composerIme.change(e) || composerIme.active) return;
                const native = e.nativeEvent;
                const inputType = String(native?.inputType || '');
                if (inputType === 'insertText' && typeof native.data === 'string' && native.data.length) {
                  diagnoseIme(e.target, 'plain_insert', 'observed', { ...composerIme.describe(e.target), chars: native.data.length });
                } else if (inputType.startsWith('delete')) {
                  // iOS keeps the keyboard — and the focus — when a short run of
                  // input is backspaced away, so no blur ever reports the wipe.
                  // Every non-composing delete counts towards that burst, not
                  // only the one that empties the field. Length only: the typed
                  // text itself is never read.
                  diagnoseIme(e.target, 'plain_delete', 'observed', composerIme.describe(e.target));
                }
                commitComposerSnapshot(e.target.value, attachmentsRef.current, { localEdit: true });
              }}
              onKeyDown={onKeyDown}
              onCompositionStart={composerIme.start}
              onCompositionUpdate={composerIme.update}
              onCompositionEnd={(event) => {
                lastCompositionEndTimeRef.current = Date.now();
                composerIme.end(event);
              }}
              onFocus={(event) => {
                // A press that never became a click must not keep holding drafts back.
                sendPressRef.current = false;
                composerIme.focus(event);
              }}
              onBlur={(event) => {
                composerIme.blur(event);
                // The field no longer owns the keyboard: a held draft may land now.
                // A press heading for Send is the exception: it must submit the text
                // the person is looking at, so the draft waits for the send.
                if (!sendPressRef.current) applyPendingRemoteDraft();
              }}
              onPaste={onPaste}
              aria-busy={requestCancelling || undefined}
              data-auto-draft-ghost={autoDraft.ghost ? 'true' : undefined}
              placeholder={autoDraft.ghost || composerPlaceholder || ui.messageShort || ui.messagePlaceholder || 'Message…'}
            />
          </div>
        </div>
        {!draftReadOnly ? <div className="controls-row">
          {cornerExpand && <span className="composer-expand-corner" hidden={composerExpanded}>{expandButton}</span>}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (sendError) setSendError(null);
              void updateAttachments(Array.from(e.target.files || []));
              e.target.value = '';
            }}
          />
          <AttachmentMenu
            disabled={draftReadOnly || requestCancelling || attachmentPending}
            nativePaths={nativePaths}
            onOpen={retryPathPolicyIfTransient}
            onCommands={!historyReadOnly && attachments.length === 0 ? () => setCommandPickerOpen(true) : null}
            onCommandPanel={!historyReadOnly ? () => setCommandPanelOpen(true) : null}
            commandPanelLabel={commandPanelText.commandPanelOpen}
            onStartRecording={!historyReadOnly && onSendVoice ? voice.start : null}
            recordingAvailable={voiceEnabled && voice.supported && !historyReadOnly && !voiceBusy}
            recordingLabel={getVoiceText(ui.chatMessageLocale).startRecording}
            onSelect={selectAttachments}
            onStartLiveCall={!historyReadOnly && liveCall ? ()=>openCallEntry('phone',liveCall.startCall) : null}
            liveCallAvailable={Boolean(!historyReadOnly && (liveCall?.phoneActive || (liveCall?.canStart && !voiceBusy)))}
            liveCallLabel={liveCall?.phoneActive ? phoneCallText.returnCall : phoneCallText.startVoice}
            onStartTranslation={!historyReadOnly && liveCall ? ()=>openCallEntry('translate',liveCall.openTranslation) : null}
            translationAvailable={Boolean(!historyReadOnly && (liveCall?.translationActive || (liveCall?.canStartTranslation && !voiceBusy)))}
            translationLabel={liveCall?.translationActive ? translateText(ui.chatMessageLocale).returnCall : translateText(ui.chatMessageLocale).start}
            onStartVideoCall={!historyReadOnly && liveCall ? ()=>openCallEntry('call',liveCall.startDirectCall) : null}
            videoCallAvailable={Boolean(!historyReadOnly && (liveCall?.directActive || (liveCall?.canStartDirect && !voiceBusy)))}
            videoCallLabel={liveCall?.directActive ? directCallText.restore : directCallText.startVideo}
            ui={ui}
            mobileComposer={mobileComposer}
            simple={simpleMode}
            expanded={composerExpanded}
          />
          {simpleMode ? <>
            {composerSimpleStopSlot ? (
              <button
                type="button"
                className="stop-chat-request"
                data-ui-variant="danger"
                onClick={() => void stop()}
                disabled={Boolean(state.cancellingRequest)}
                aria-label={mobileComposer ? (state.cancellingRequest ? ui.stoppingRequest : ui.stopRequest) : undefined}
                title={mobileComposer ? (state.cancellingRequest ? ui.stoppingRequest : ui.stopRequest) : undefined}
              >
                {mobileComposer ? <ComposerIcon name="stop" /> : (state.cancellingRequest ? ui.stoppingRequest : ui.stopRequest)}
              </button>
            ) : !historyReadOnly && onSendVoice ? <VoiceRecorderButton voice={voice} locale={ui.chatMessageLocale} disabled={!voiceEnabled} /> : null}
            <button
              className={`send simple-send ${sendSuccess ? 'success' : ''}`}
              data-ui-variant="primary"
              onPointerDown={beginSendPress}
              onClick={send}
              disabled={historyReadOnly || requestCancelling || attachmentPending || voiceBusy || !agent.online || (!input.trim() && !attachments.length)}
              aria-label={ui.send}
              title={ui.send}
            >
              <ComposerIcon name="send" />
            </button>
          </> : (
            <>
              {composerExpanded && (
                <button type="button" className="composer-image" data-ui-variant="quiet"
                  aria-label={ui.addComposerImage} title={ui.addComposerImage}
                  disabled={requestCancelling || attachmentPending}
                  onClick={() => selectAttachments('image')}>
                  <ComposerIcon name="image" />
                </button>
              )}
              {composerVoiceReady && (
                <VoiceRecorderButton voice={voice} locale={ui.chatMessageLocale} disabled={!voiceEnabled}
                  hidden={composerVoiceHidden} />
              )}
              {composerExpanded && (
                <>
                  {input ? (
                    <button
                      type="button" className="composer-clear-toggle" data-ui-variant="quiet"
                      disabled={draftReadOnly || requestCancelling}
                      aria-label={draftText.draftClear} title={draftText.draftClear}
                      onMouseDown={keepMobileComposerFocus}
                      onClick={() => {
                        if (draftReadOnly) return;
                        if (!inputRef.current) return;
                        const text = composerIme.unconfirmed ? composerIme.confirmedText : inputRef.current;
                        const node = composerRef.current;
                        if (node) node.value = '';
                        if (composerIme.active || composerIme.unconfirmed) {
                          composerIme.finish(true, false, false);
                          composerIme.confirmEdit();
                        }
                        setClearedDraft(text ? { draftKey, text } : null);
                        diagnoseIme(composerRef.current, 'explicit_clear_or_send', 'applied', composerIme.describe(composerRef.current));
                        placeDraftCaretRef.current = true;
                        commitComposerSnapshot('', attachmentsRef.current, { localEdit: true, persist: true });
                      }}
                    ><ComposerIcon name="trash" /></button>
                  ) : canUndoClear ? (
                    <button
                      type="button" className="composer-clear-toggle" data-ui-variant="quiet"
                      disabled={draftReadOnly || requestCancelling}
                      aria-label={draftText.draftUndo} title={draftText.draftUndo}
                      onMouseDown={keepMobileComposerFocus}
                      onClick={() => {
                        if (draftReadOnly || inputRef.current || clearedDraft?.draftKey !== draftKey) return;
                        diagnoseIme(composerRef.current, 'explicit_clear_or_send', 'applied', composerIme.describe(composerRef.current));
                        placeDraftCaretRef.current = true;
                        commitComposerSnapshot(clearedDraft.text, attachmentsRef.current, { localEdit: true, persist: true });
                        setClearedDraft(null);
                      }}
                    ><ComposerIcon name="undo" /></button>
                  ) : null}
                  <span className="composer-expanded-meta">{`${input.length} ${ui.charactersShort}`}</span>
                </>
              )}
              {composerStopMounted && (
                <button
                  type="button" className="stop-chat-request" data-ui-variant="danger" hidden={composerStopHidden}
                  onClick={() => void stop()} disabled={Boolean(state.cancellingRequest)}
                  aria-label={state.cancellingRequest ? ui.stoppingRequest : ui.stopRequest}
                  title={state.cancellingRequest ? ui.stoppingRequest : ui.stopRequest}
                >
                  <ComposerIcon name="stop" />
                </button>
              )}
              {composerSendMounted && (
                <button
                  className={`send ${sendSuccess ? 'success' : ''}`} data-ui-variant="primary" hidden={composerSendHidden}
                  onPointerDown={beginSendPress} onClick={send}
                  disabled={historyReadOnly || requestCancelling || attachmentPending || !agent.online}
                  aria-label={ui.send} title={ui.send}
                >
                  {composerExpanded && !mobileComposer && <span>{ui.send?.replace(/\s*➤$/, '')}</span>}
                  <ComposerIcon name="send" />
                </button>
              )}
            </>
          )}
        </div> : null}
      </div>
      {draftReadOnly ? <div className="chat-original-readonly-note" role="status">{quoteUi.contextNote}</div> : null}
    </section>
  );
}

// Render isolation boundary. App re-renders on every conversation commit, so a
// background Agent's stateMap update used to re-render this panel (and its
// composer) even though nothing it draws from changed. The wrapper itself is
// inert: it swaps handler props for stable dispatchers that always call the
// newest closure, and keeps unchanged data props, so the panel below only
// re-renders when an input really changed. See agentPanelIsolation.js.
const AgentPanelIsolated = memo(AgentPanelCore);

export function AgentPanel(props) {
  const latest = useRef(props);
  const [dispatch] = useState(() => panelHandlerDispatchers(latest));
  const held = useRef(null);
  const retained = retainPanelInputs(held.current, stabilizePanelInputs(props, dispatch));
  // A render can still be thrown away (a Suspense fallback, an interrupted
  // concurrent update). Committing in a layout effect keeps a discarded render
  // from ever reaching the handlers the panel is showing.
  useLayoutEffect(() => {
    latest.current = props;
    held.current = retained;
  });
  return <AgentPanelIsolated {...retained} />;
}
