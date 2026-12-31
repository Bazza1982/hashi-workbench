import { hasRestartReference, readRestartReference, saveRestartReference, clearRestartReference } from './restartObservationReference.js';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { requestCommandUI } from '../command-menu/commandMenuClient.js';
import {getfilePresentation,getfileRefreshScope,getfileRecoveryOperation} from '../command-menu/getfilePresentation.js';
import { parseQuotedReply } from '../../../shared/quoted_reply.js';
import { assertConversationScope, conversationPollKey } from './conversationScopePolicy.js';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { telegramMirrorState } from '../command-menu/telegramMirrorPolicy.js';
import { mergeCommandMenuMessages } from '../command-menu/commandMenuPolicy.js';
import { policyEligibleCatalogue } from '../command-menu/commandPanelDispatchPolicy.js';
import { getCommandMenuText } from '../command-menu/commandMenuText.js';
import { normalizeWorkbenchLayout, WORKBENCH_DEFAULT_LAYOUT } from '../../layoutPolicy.js';
import { persistWorkbenchTheme, readWorkbenchTheme } from '../../themePreference.js';
import { createHubPreferencesReporter, hubPreferenceChange } from './hubPreferences.js';
import { emitDebugUiEvent } from '../../uiObservability.js';
import { observeReceptionCommit, traceReceptionState } from './refreshDiagnostics.js';
import {
  createRebootOperationObserver,
  rebootObservationOwns,
  rebootOperationNeedsObservation,
  rebootReconnectPollInterval,
  staleColdRestart,
} from './rebootOperationObserver.js';
import { previewNeedsTranscriptSync } from './conversationSyncPolicy.js';
import { transcriptDeltaNeedsSnapshot } from './transcriptStatePolicy.js';
import { responseJson } from './responseJson.js';
import {
  normalizeBackendCatalogue,
  normalizeCreationBackendCatalogue,
} from '../chat-panel/modelCataloguePolicy.js';
import { applyRuntimeSelection, runtimeConfigurationFromAgent } from './runtimeSelectionPolicy.js';
import {
  chatCancelResponseDisposition,
  chatRequestIsTerminal,
  normalizeChatRequestId,
  requestIdFromChatDelivery,
  requestIdsFromChatDelivery,
} from '../chat-panel/chatRequestPolicy.js';
import {
  commandResultNotice,
  makeOptimisticMessage,
  normalizeCommandMessages,
  shouldDispatchCommandMenu,
} from '../chat-panel/messagePolicy.js';
import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../chat-mode/chatExperienceText.js';
import {
  activityFailurePlan, activityRequiresTranscriptSnapshot, activitySchedulerNeeded,
  applyActivityPayload, reconcileTranscriptRequests, registerRequest, requestActivityRetryDelay,
  requestSnapshotFingerprint, requestsToPoll, transcriptScope,
} from './requestPresentationPolicy.js';
import {
  captureRequestOperation,
  requestOperationIsCurrent,
  requestScopedUpdater,
  requestStateNoticeReducer,
} from './requestOperationScopePolicy.js';
import { useConversationUnread } from '../chat-mode/useConversationUnread.js';
import { SessionViews } from './sessionViews.js';
import { commandSessionAdoption } from './commandSessionAdoptionPolicy.js';
import {
  compatibleWarmStates,
  conversationWarmRecord,
  createConversationWarmStorage,
} from './conversationWarmStorage.js';
import { getChatRuntimeText } from '../chat-panel/chatRuntimeText.js';
import {
  ingressConfirmationReceipt,
  mergeIngressConfirmations,
  normalizeIngressConfirmation,
  selectIngressConfirmationPollTargets,
} from '../chat-panel/ingressConfirmationPolicy.js';
import {
  commandSendErrorFromFailure,
  chatSendErrorFromResponseBody,
  chatSendErrorSnapshot,
} from '../chat-panel/chatSendError.js';
import {
  makeVoiceDecision,
  makeVoiceForm,
  validateVoiceDecision,
  validateVoiceDelivery,
} from '../chat-panel/voiceMessagePolicy.js';
import {
  finalVoiceReply,
  isLocalSayCommand,
  lastSpeakableAssistantReply,
  makeLocalSpeechMessage,
  parseSaySelection,
  selectSayReplies, voiceReplyRef,
} from '../chat-panel/speechPresentation.js';
import { voiceOwners } from '../chat-panel/voiceReplyOwner.js';
import { readingSnapshot, readExistingMessage, requestSavedSpeech as requestWorkbenchSpeech } from '../chat-panel/readingPlayback.js';
import { getChatMessageText } from '../chat-panel/chatMessageText.js';
import { compactObservedChatState } from './chatRetentionPolicy.js';
import { agentHistoryRequestUrl, historyPageProgress } from './agentHistoryPolicy.js';
import { useConversationRecency } from '../chat-mode/useConversationRecency.js';
import {
  conversationRecencyKey,
  readConversationRecency,
} from '../chat-mode/conversationRecencyPolicy.js';
import {
  backgroundReceptionInterval, startMessagePolling, startVisiblePolling, startVisibleTaskPolling,
} from './visiblePolling.js';
import { subscribeWorkbenchEvent } from './workbenchEvents.js';
import { retainEqualJson } from './stableValuePolicy.js';
import {
  applyConversationPreviewIndex,
  normalizeConversationPreviewPayload,
} from './conversationPreviewIndexPolicy.js';
import {
  ConversationPreviewScopeCache,
  conversationPreviewScope,
  sameConversationPreviewScope,
} from './conversationPreviewScope.js';
import {
  agentLifecycleResponseOutcome,
  reconcileAgentLifecycle,
} from './agentLifecyclePolicy.js';
import {
  rebootDiscoveryCandidate,
  rebootDiscoveryDisposition,
  rebootOperationFromCommandResult,
  reconcileRebootOperation,
  rebootOperationSucceeded,
  rebootOperationTerminal,
} from './rebootOperationPolicy.js';
import {
  applyTranscriptSnapshot, decodeTranscript, mergeTranscriptMessages,
  resolveTranscriptRefreshTarget, shouldDeferNonSelectedTranscript,
  shouldExposeTranscriptFailure, transcriptLoadError, transcriptOffset,
  transcriptPollInterval,
} from './transcriptStatePolicy.js';
import {
  applyFrontendAnswerFeed,
  frontendAnswerFeedCursor,
  frontendAnswerFeedsToPoll,
  reconcileFrontendAnswerFinals,
} from './frontendAnswerFeedPolicy.js';
import {
  agentSupportsSystemRestart,
  decodeStoredAgentIds,
  decodeStoredBoolean,
  decodeStoredLanguage,
  detectWorkbenchLanguage,
  isAgentActive,
  mergeAgentMetadataUpdate,
  mergeRuntimeAgentSummary,
  normalizeWorkbenchAgent,
  orderSystemRestartAgents,
  readStoredPreference,
  selectAgentRecords,
  systemRestartPlan,
} from './runtimePolicy.js';
import {
  DEFAULT_REFRESH_MODE,
  refreshModeActivityDelay,
  refreshModeActivitySchedulerInterval,
  refreshModeAnswerSchedulerInterval,
  refreshModeAnswerEmptyDelay,
  refreshModeBackgroundTranscriptEnabled,
  refreshModeConversationPreviewInterval,
  refreshModeConversationPreviewPendingInterval,
  refreshModeIngressConfirmationInterval,
  refreshModeIdleTranscriptInterval,
  refreshModeRebootDiscoveryInterval,
  refreshModeRuntimePollInterval,
  refreshModeTranscriptSchedulerInterval,
  normalizeRefreshMode,
} from './refreshModePolicy.js';
import {
  layoutPresentsConversations,
  mapWithConcurrency,
  selectForegroundHydrationAgents,
} from './startupHydration.js';
import {
  readInstanceActiveAgent,
  selectInstanceActiveAgent,
  writeInstanceActiveAgent,
} from './instanceActiveAgentPolicy.js';
import { backgroundFetch, foregroundFetch } from './networkPriority.js';
import { createBackgroundReadBatch } from './backgroundRequestBudget.js';
import { selectPollBatch } from './pollBatchSelection.js';
import {
  catalogueResponseMatchesView,
  connectionIdentityChanged,
  connectionViewIdentity,
  stableViewNamespace,
} from './connectionIdentityPolicy.js';
import {
  INITIAL_TRANSCRIPT_LIMIT,
  OLDER_TRANSCRIPT_PAGE_LIMIT,
} from './transcriptLoadingPolicy.js';

const STORAGE_KEY_SELECTED = 'workbench-selected';
const STORAGE_KEY_ORDER = 'workbench-order';
const STORAGE_KEY_LANG = 'workbench-lang';
const STORAGE_KEY_LAYOUT = 'workbench-layout';
const STORAGE_KEY_REFRESH_MODE = 'workbench-refresh-mode';
const STORAGE_KEY_CHAT_SHOW_INACTIVE = 'workbench-chat-show-inactive';
const REQUEST_ACTIVITY_BATCH_SIZE = 12;
const BACKGROUND_POLL_CONCURRENCY = 2;const REQUEST_ACTIVITY_CATCH_UP_PAGES = 4;
const QUEUED_CHAT_RESULT_LIMIT = 256;
const QUEUED_CHAT_RESULT_TTL_MS = 10 * 60_000;

function normalizedQueuedChatScope(scope = {}) {
  const rawGeneration = scope.context_generation ?? scope.contextGeneration;
  const numericGeneration = rawGeneration === null || rawGeneration === undefined || rawGeneration === ''
    ? null
    : Number(rawGeneration);
  return {
    connectionId: String(scope.connection_id ?? scope.connectionId ?? ''),
    connectionScope: String(scope.connection_scope ?? scope.connectionScope ?? ''),
    agentId: String(scope.agent_id ?? scope.agentId ?? ''),
    sessionId: String(scope.session_id ?? scope.sessionId ?? ''),
    contextGeneration: Number.isSafeInteger(numericGeneration) ? numericGeneration : null,
    sourceMessageId: String(scope.source_message_id ?? scope.sourceMessageId ?? ''),
  };
}

function queuedChatResultKey(queueId, scope) {
  const id = String(queueId || '');
  const normalized = normalizedQueuedChatScope(scope);
  if (!id || !normalized.agentId || !normalized.sourceMessageId) return null;
  return JSON.stringify([
    id,
    normalized.connectionId,
    normalized.connectionScope,
    normalized.agentId,
    normalized.sessionId,
    normalized.contextGeneration,
    normalized.sourceMessageId,
  ]);
}

function pruneQueuedChatRegistry(registry, now = Date.now(), { expire = true } = {}) {
  for (const [key, value] of registry) {
    if (expire && Number.isFinite(value?.storedAt)
        && now - value.storedAt > QUEUED_CHAT_RESULT_TTL_MS) {
      registry.delete(key);
    }
  }
  while (registry.size > QUEUED_CHAT_RESULT_LIMIT) {
    registry.delete(registry.keys().next().value);
  }
}

function rememberQueuedChatRegistry(registry, key, value, options) {
  registry.delete(key);
  registry.set(key, value);
  pruneQueuedChatRegistry(registry, value.storedAt, options);
}

function exceptionType(error) {
  const candidate = error?.constructor?.name;
  return /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(String(candidate || ''))
    ? candidate
    : 'Error';
}

function httpStatus(error) {
  const match = /^HTTP_(\d{3})$/.exec(String(error?.message || ''));
  return match ? Number(match[1]) : null;
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  return responseJson(response);
}

async function fetchForegroundJson(url, options) {
  const response = await foregroundFetch(url, options);
  return responseJson(response);
}

async function fetchBackgroundJson(url, options) {
  const response = await backgroundFetch(url, options);
  return responseJson(response);
}

function afterWorkbenchPaint() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout?.(fallback);
      resolve();
    };
    const fallback = globalThis.setTimeout(finish, 100);
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(finish);
    } else finish();
  });
}

function reportRuntimeEvent(event, details = {}) {
  emitDebugUiEvent(`runtime.${event}`, details);
}

function cancelNoticeMessages(operation, text, outcome) {
  if (!text) return [];
  const messageRef = `request-cancel:${operation.requestId}:${operation.runId}:${outcome}`;
  return normalizeCommandMessages([{ text, channel: 'system', message_ref: messageRef }])
    .map((message) => ({
      ...message,
      kind: 'command',
      messageRef,
      sessionId: operation.sessionId,
      contextGeneration: operation.contextGeneration,
      requestId: operation.requestId,
      runId: operation.runId,
    }));
}

function persistPreference(key, value, preference) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    reportRuntimeEvent('preference_write_failed', {
      preference,
      exception_type: exceptionType(error),
    });
  }
}

function loadPreference(key, preference, fallback, decode) {
  const result = readStoredPreference(localStorage, key, fallback, decode);
  if (result.recovered) {
    reportRuntimeEvent('preference_recovered', {
      preference,
      exception_type: exceptionType(result.error),
    });
  }
  return result.value;
}

export function coldRestartAdmission(commandResult) {
  const admission = commandResult?.result ?? commandResult;
  const accepted = admission?.action === 'restart' && admission?.kind === 'cold'
    && admission?.accepted === true && admission?.status === 'accepted';
  return {
    accepted,
    reason: accepted ? null : String(admission?.reason || 'system_restart_not_accepted'),
  };
}

function documentIsHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export function useWorkbenchController() {
  const [agents, setAgents] = useState([]);
  const [selected, setSelected] = useState(() => loadPreference(
    STORAGE_KEY_SELECTED,
    'selected_agents',
    [],
    decodeStoredAgentIds,
  ));
  const [panelOrder, setPanelOrder] = useState(() => loadPreference(
    STORAGE_KEY_ORDER,
    'panel_order',
    [],
    decodeStoredAgentIds,
  ));
  const [language, setLanguage] = useState(() => loadPreference(
    STORAGE_KEY_LANG,
    'language',
    detectWorkbenchLanguage(),
    decodeStoredLanguage,
  ));
  const [theme, setTheme] = useState(() => readWorkbenchTheme());
  const [layout, setLayout] = useState(() => loadPreference(
    STORAGE_KEY_LAYOUT,
    'layout',
    WORKBENCH_DEFAULT_LAYOUT,
    normalizeWorkbenchLayout,
  ));
  const [refreshMode, setRefreshMode] = useState(() => loadPreference(
    STORAGE_KEY_REFRESH_MODE,
    'refresh_mode',
    DEFAULT_REFRESH_MODE,
    normalizeRefreshMode,
  ));
  const [showInactiveAgents, setShowInactiveAgents] = useState(() => loadPreference(
    STORAGE_KEY_CHAT_SHOW_INACTIVE,
    'chat_show_inactive_agents',
    true,
    decodeStoredBoolean,
  ));
  const [sessions, setSessions] = useState({});
  const [system, setSystem] = useState(null);
  const [hubManaged, setHubManaged] = useState(false);
  const [hubPortalUrl, setHubPortalUrl] = useState(null);
  const [internetReachable, setInternetReachable] = useState(true);
  const [hashi, setHashi] = useState({
    mode: 'offline',
    active_connection: null,
    shared_token_configured: false,
    sse_state: 'disconnected',
    connections: [],
  });
  const [hashiSseConnected, setHashiSseConnected] = useState(false);
  // Browser EventSource transport health: only trust the reduced SSE cadence
  // while the event hub is actually open. When the browser EventSource dies,
  // every poller falls back to normal cadence instead of waiting for events
  // that can never arrive.
  const [eventsHubOpen, setEventsHubOpen] = useState(false);
  const sseConnected = hashiSseConnected && eventsHubOpen;
  const effectiveSseStateRef = useRef(null);
  // Reception pollers share one rule: a hidden page polls at the slow
  // background cadence while the SSE stream carries the conversation, and
  // keeps its active cadence when SSE is down because polling is then the
  // only way a message arrives.
  const receptionCadence = (interval) => () => backgroundReceptionInterval(
    interval, effectiveSseStateRef.current?.sse_connected === true,
  );
  useEffect(() => {
    const next = {
      events_hub_open: Boolean(eventsHubOpen),
      hashi_sse_connected: Boolean(hashiSseConnected),
      sse_connected: Boolean(sseConnected),
    };
    const previous = effectiveSseStateRef.current;
    if (previous
      && previous.events_hub_open === next.events_hub_open
      && previous.hashi_sse_connected === next.hashi_sse_connected
      && previous.sse_connected === next.sse_connected) return;
    effectiveSseStateRef.current = next;
    emitDebugUiEvent('sse.client.effective_state_changed', next);
  }, [eventsHubOpen, hashiSseConnected, sseConnected]);
  const activeConnectionIdRef = useRef('');
  useEffect(() => {
    activeConnectionIdRef.current = String(hashi.active_connection || '').toLowerCase();
  }, [hashi.active_connection]);
  const activeHashiConnectionObj = useMemo(
    () => (hashi.connections || []).find((item) => item.id === hashi.active_connection) || null,
    [hashi.connections, hashi.active_connection],
  );
  const activeHashiInactive = Boolean(
    activeHashiConnectionObj
    && (
      activeHashiConnectionObj.discovery_status?.workbench_online === false
      || activeHashiConnectionObj.discovery_status?.hashi_status === 'inactive'
    ),
  );
  const [connectionTransition, setConnectionTransition] = useState(null);
  const hashiSelecting = connectionTransition?.status === 'switching';
  const [stateMap, setVisibleStateMap] = useState({});
  const recentConversationTimes = useConversationRecency(hashiSelecting ? null : hashi.active_connection, agents, stateMap);
  const unreadContext = useMemo(() => ({
    ready: !hashiSelecting && Boolean(hashi.active_connection),
  }), [hashiSelecting, hashi.active_connection]);
  const [commandMap, setCommandMap] = useState({});
  const [fileRetrieval, setFileRetrieval] = useState(null);
  const [telegramMirrors, setTelegramMirrors] = useState({});
  const [backendCatalogue, setBackendCatalogue] = useState({});
  const [creationBackendCatalogue, setCreationBackendCatalogue] = useState({});
  // Per-Agent lifecycle UI state. Each entry is keyed by Agent id and carries
  // the captured connection identity + operation id so a completion or a
  // connection switch can only ever affect its own Agent and generation.
  const [agentLifecycle, setAgentLifecycle] = useState(() => new Map());

  function setLifecycleEntry(agentId, entry) {
    setAgentLifecycle((prev) => {
      const next = new Map(prev);
      next.set(agentId, entry);
      return next;
    });
  }

  function clearLifecycleEntry(agentId, scopeKey) {
    setAgentLifecycle((prev) => {
      const current = prev.get(agentId);
      if (!current || current.scopeKey !== scopeKey) return prev;
      const next = new Map(prev);
      next.delete(agentId);
      return next;
    });
  }
  const [refreshing, setRefreshing] = useState(false);
  const [restartAction, setRestartAction] = useState(null);
  const [restartProgress, setRestartProgress] = useState(null);
  // The discovery poll runs in its own effect scope; it still has to know which
  // operation the panel is showing so an older receipt cannot displace it.
  const restartProgressRef = useRef(null);
  // An operator retry has to be able to re-open reading on an operation whose
  // receipt already looks settled; this counter re-runs the reader effect.
  const [restartObservationEpoch, setRestartObservationEpoch] = useState(0);
  const restartObservationForceRef = useRef(false);
  const [pendingRestartReference, setPendingRestartReference] = useState(hasRestartReference);
  const [verifiedRouteGeneration, setVerifiedRouteGeneration] = useState(-1);
  const [telegramActiveId, setTelegramActiveId] = useState(null);
  const pollOffsets = useRef({});
  const messageCursors = useRef({});
  const transcriptFailureCounts = useRef({});
  const lastMissingAgentRefresh = useRef(0);
  const transcriptNextPollAt = useRef({});
  const transcriptEmptyCounts = useRef({});
  const transcriptSnapshotRequired = useRef({});
  const transcriptDiscoveryPending = useRef({});
  const activityMissingCounts = useRef({});
  const stateMapRef = useRef({});
  const agentsRef = useRef([]);
  // Only a server-confirmed selection can establish ownership beyond the
  // primary Session reported by the Agent.
  const confirmedSelectionRef = useRef({});
  const telegramActiveIdRef = useRef(null);
  const presentedAgentIdsRef = useRef(null);
  const conversationPollingPausedRef = useRef(layout === 'remote-desktop');
  const resumeConversationRef = useRef(null);
  const persistTelegramActiveIdRef = useRef(true);
  const runtimeGeneration = useRef(0);
  const refreshSequence = useRef(0);
  const refreshInFlight = useRef(false);
  const refreshRuntimeNowRef = useRef(null);
  const wakeAllNowRef = useRef(null);
  const wakePresentedNowRef = useRef(null);
  // The stagger step must follow the mode the user is on now, while the events
  // subscription that wakes the roster is mounted once.
  const refreshModeRef = useRef(refreshMode);
  const foregroundHydrationReadyRef = useRef(false);
  const commandLoadInFlight = useRef(new Map());
  const commandLoaded = useRef(new Set());
  // Last catalogue read per Agent, so a panel that dispatches before any chat
  // was opened can judge eligibility without waiting for React state to settle.
  const commandCatalogues = useRef(new Map());
  // HASHI's policy-evaluated list per Agent, read with the catalogue. The
  // registry list says which handlers exist; this says which of them that
  // Agent may actually run right now, which is what choosing a carrier needs.
  const commandAvailability = useRef(new Map());
  const foregroundTranscriptLoads = useRef(new Map());
  const transcriptPollNowRef = useRef(null);
  const conversationPreviewPollNowRef = useRef(null);
  const startupPreviewRequestRef = useRef(null);
  const conversationPreviewCacheRef = useRef(new ConversationPreviewScopeCache());
  const conversationPreviewNavigationEpoch = useRef(0);
  const activityPollNowRef = useRef(null);
  const answerPollNowRef = useRef(null);
  const queuedChatResultInboxRef = useRef(new Map());
  const queuedChatResultOwnersRef = useRef(new Map());
  const consumedQueuedChatResultsRef = useRef(new Map());
  const connectionSelectingRef = useRef(false);
  const connectionTransitionRef = useRef(null);
  const connectionSnapshotRef = useRef(null);
  const connectionTransitionAttempt = useRef(0);
  const activeConnectionRef = useRef(null);
  const activeEndpointRef = useRef(null);
  const ingressScopeResyncGenerationRef = useRef(-1);
  const sessionViewsRef = useRef(new SessionViews());
  const warmStorageRef = useRef(createConversationWarmStorage());
  const pendingWarmWritesRef = useRef(new Map());
  const warmWriteTimerRef = useRef(null);
  const warmWritePromiseRef = useRef(Promise.resolve());
  const viewRevision=useSyncExternalStore(sessionViewsRef.current.subscribe,sessionViewsRef.current.snapshot);
  const sessionSelectionSequence = useRef({});
  const viewIdentityRef = useRef({});
  function viewNamespace() {
    return stableViewNamespace(
      activeConnectionRef.current,
      activeEndpointRef.current,
      viewIdentityRef.current,
    );
  }
  function previewScopeFor(agent, state, navigationEpoch = conversationPreviewNavigationEpoch.current) {
    if (!agent?.id) return null;
    try {
      return conversationPreviewScope({
        connectionId: activeConnectionRef.current || '',
        instanceId: viewIdentityRef.current.instance || '',
        agentId: agent.id,
        sessionId: selectedSession(agent.id) || state?.sessionId
          || agent.frontend_session_id || agent.frontendSessionId
          || agent.session_id || agent.sessionId || '',
        contextGeneration: state?.contextGeneration
          ?? agent.frontend_context_generation ?? agent.frontendContextGeneration
          ?? agent.context_generation ?? agent.contextGeneration ?? null,
        navigationEpoch,
      });
    } catch {
      return null;
    }
  }
  function captureConversationPreviewRequest(agentRows = agentsRef.current) {
    const navigationEpoch = conversationPreviewNavigationEpoch.current;
    const namespace = viewNamespace();
    const targets = new Map();
    for (const agent of agentRows || []) {
      const state = stateMapRef.current[agent.id] || {};
      const scope = previewScopeFor(agent, state, navigationEpoch);
      if (scope) targets.set(agent.id, { scope, state, namespace });
    }
    return Object.freeze({ navigationEpoch, namespace, targets });
  }
  function commitConversationPreviewPayload(snapshot, payload, { updateVisible = true } = {}) {
    const previews = normalizeConversationPreviewPayload(payload);
    let wakeTranscripts = false;
    for (const [agentId, target] of snapshot.targets) {
      const preview = previews[agentId] || null;
      const mismatchedSession = preview?.sessionId && target.scope.sessionId
        && preview.sessionId !== target.scope.sessionId;
      const mismatchedGeneration = preview?.contextGeneration != null
        && target.scope.contextGeneration !== null
        && preview.contextGeneration !== target.scope.contextGeneration;
      if (mismatchedSession || mismatchedGeneration) continue;
      if (updateVisible && snapshot.namespace === viewNamespace()
          && snapshot.navigationEpoch === conversationPreviewNavigationEpoch.current
          && previewNeedsTranscriptSync(stateMapRef.current[agentId], preview)) {
        const state = stateMapRef.current[agentId] || {};
        transcriptDiscoveryPending.current[conversationPollKey(agentId, state)] = true;
        wakeTranscriptPolling(agentId);
        if (!state.hasTranscriptSnapshot) transcriptSnapshotRequired.current[conversationPollKey(agentId, state)] = true;
        wakeTranscripts = true;
      }
      conversationPreviewCacheRef.current.write(target.scope, preview);
      const stored = target.scope.sessionId
        ? sessionViewsRef.current.get(
          target.namespace,
          agentId,
          target.scope.sessionId,
          target.scope.contextGeneration,
        )
        : null;
      if (stored && preview) {
        sessionViewsRef.current.remember(target.namespace, agentId, {
          ...stored,
          previewSummary: preview,
        });
      }
    }
    if (!updateVisible) return previews;
    setStateMap((previous) => {
      const visible = {};
      const visibleIds = [];
      for (const [agentId, target] of snapshot.targets) {
        let currentScope = null;
        try {
          const currentState = previous[agentId] || {};
          currentScope = conversationPreviewScope({
            connectionId: activeConnectionRef.current || '',
            instanceId: viewIdentityRef.current.instance || '',
            agentId,
            sessionId: selectedSession(agentId) || currentState.sessionId
              || target.scope.sessionId,
            contextGeneration: currentState.contextGeneration
              ?? target.scope.contextGeneration,
            navigationEpoch: conversationPreviewNavigationEpoch.current,
          });
        } catch { /* An unverified current view cannot receive a preview. */ }
        if (!currentScope || !sameConversationPreviewScope(target.scope, currentScope)) continue;
        visibleIds.push(agentId);
        const cached = conversationPreviewCacheRef.current.read(target.scope);
        if (cached) visible[agentId] = cached;
      }
      return visibleIds.length
        ? applyConversationPreviewIndex(previous, visible, visibleIds)
        : previous;
    });
    if (wakeTranscripts) Promise.resolve().then(() => transcriptPollNowRef.current?.());
    return previews;
  }
  function selectedSession(agentId) {
    return sessionViewsRef.current.selected(viewNamespace(),agentId);
  }
  function selectedSessionQuery(agentId) {
    const sessionId=selectedSession(agentId);
    return sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : '';
  }
  function allConversationStates() {
    return sessionViewsRef.current.all(viewNamespace(),stateMapRef.current);
  }
  function wakeTranscriptPolling(agentId) {
    for (const [id, state] of allConversationStates()) {
      if (id !== agentId) continue;
      const key = conversationPollKey(id, state);
      delete transcriptNextPollAt.current[key];
      delete transcriptEmptyCounts.current[key];
    }
  }
  // A wake has to redraw the conversation on screen now, but the phone holds
  // two sockets: making every due time current fanned the whole roster out in
  // the same tick and spent both before the focused conversation was read. Only
  // the presented/selected conversations come due here; the background sessions
  // keep the schedule they earned and come due on their own later refreshes.
  function wakePresentedTranscriptPolling() {
    const presented = presentedAgentIdsRef.current;
    for (const [id, state] of allConversationStates()) {
      if (!(presented?.has(id) || id === telegramActiveIdRef.current)) continue;
      const key = conversationPollKey(id, state);
      delete transcriptNextPollAt.current[key];
      delete transcriptEmptyCounts.current[key];
    }
    staggerOverdueBackgroundTranscripts();
  }
  // A phone that slept wakes with every background conversation already past
  // its due time, so the recovery sweep would spend both sockets on the roster
  // before the conversation on screen is drawn. Each overdue background
  // conversation takes its own slot on the cadence it already runs at; a reset
  // that really needs the full compensation still uses the wake-all path.
  function staggerOverdueBackgroundTranscripts(now = Date.now()) {
    const presented = presentedAgentIdsRef.current;
    const spacing = transcriptPollInterval({ mode: refreshModeRef.current });
    let slot = 0;
    for (const [id, state] of allConversationStates()) {
      if (presented?.has(id) || id === telegramActiveIdRef.current) continue;
      const key = conversationPollKey(id, state);
      const due = transcriptNextPollAt.current[key];
      if (typeof due !== 'number' || due > now) continue;
      transcriptNextPollAt.current[key] = now + (slot += 1) * spacing;
    }
  }
  function markForegroundHydrationReady() {
    if (foregroundHydrationReadyRef.current) return;
    foregroundHydrationReadyRef.current = true;
    Promise.resolve().then(() => activityPollNowRef.current?.());
  }
  function flushWarmWrites() {
    if (warmWriteTimerRef.current !== null) {
      globalThis.clearTimeout?.(warmWriteTimerRef.current);
      warmWriteTimerRef.current = null;
    }
    const entries = [...pendingWarmWritesRef.current.values()];
    pendingWarmWritesRef.current.clear();
    if (!entries.length) return warmWritePromiseRef.current;
    const rows = entries
      .map(({ namespace, agentId, state }) => conversationWarmRecord(namespace, agentId, state))
      .filter(Boolean);
    if (!rows.length) return warmWritePromiseRef.current;
    const write = warmWritePromiseRef.current.catch(() => {})
      .then(() => warmStorageRef.current.putMany(rows))
      .catch((error) => {
        reportRuntimeEvent('conversation_warm_write_failed', {
          exception_type: exceptionType(error),
          error_code: String(error?.name || error?.code || 'unknown').slice(0, 80),
        });
      });
    warmWritePromiseRef.current = write;
    return write;
  }
  function queueWarmStates(namespace, states) {
    let queued = false;
    for (const [agentId, state] of Object.entries(states || {})) {
      if (!namespace || !agentId || !state?.sessionId || state?.hasTranscriptSnapshot !== true) continue;
      pendingWarmWritesRef.current.set(`${namespace}\u0000${agentId}`, { namespace, agentId, state });
      queued = true;
    }
    if (!queued || warmWriteTimerRef.current !== null) return;
    warmWriteTimerRef.current = globalThis.setTimeout?.(() => {
      warmWriteTimerRef.current = null;
      void flushWarmWrites();
    }, 350);
  }
  function setStateMap(update) {
    const namespace=viewNamespace();
    setVisibleStateMap(previous => {
      const next=typeof update === 'function' ? update(previous) : update;
      if (next === previous) return previous;
      const result={ ...next };
      for (const [agentId,rawState] of Object.entries(next)) {
        let state=rawState;
        const agent=agentsRef.current.find(candidate => candidate.id === agentId)
          || { id:agentId,session_id:state?.sessionId,context_generation:state?.contextGeneration };
        const previewScope=previewScopeFor(agent,state);
        const cachedPreview=previewScope
          ? conversationPreviewCacheRef.current.read(previewScope)
          : null;
        if (cachedPreview
            && JSON.stringify(state?.previewSummary || null) !== JSON.stringify(cachedPreview)) {
          state={ ...state,previewSummary:cachedPreview };
          result[agentId]=state;
        }
        sessionViewsRef.current.remember(namespace,agentId,state);
        const selected=sessionViewsRef.current.selected(namespace,agentId);
        if (selected && state.sessionId && selected !== state.sessionId) {
          result[agentId]=sessionViewsRef.current.get(namespace,agentId,selected)
            || (previous[agentId]?.sessionId === selected ? previous[agentId] : {sessionId:selected,messages:[],historyStatus:'loading'});
        }
      }
      stateMapRef.current=result;
      queueWarmStates(namespace, result);
      return result;
    });
  }
  useEffect(() => {
    const flush = () => { void flushWarmWrites(); };
    globalThis.addEventListener?.('pagehide', flush);
    return () => {
      globalThis.removeEventListener?.('pagehide', flush);
      flush();
    };
  }, []);
  function setConversationState(agentId,sessionId,update,namespace=viewNamespace()) {
    setVisibleStateMap(previous => {
      const current=previous[agentId]?.sessionId === sessionId && namespace === viewNamespace()
        ? previous[agentId] : sessionViewsRef.current.get(namespace,agentId,sessionId);
      if (!current) return previous;
      const next=update({ ...previous,[agentId]:current });
      if(next[agentId]===current) return previous;
      sessionViewsRef.current.remember(namespace,agentId,next[agentId]);
      const visible=namespace === viewNamespace() && previous[agentId]?.sessionId === sessionId;
      if (!visible) return previous;
      stateMapRef.current=next;
      queueWarmStates(namespace, next);
      return next;
    });
  }
  const unreadRows=useMemo(() => allConversationStates(),[stateMap,viewRevision,hashi.active_connection]);
  useEffect(() => {
    const cancelPaints = [];
    for (const [agentId, state] of allConversationStates()) {
      const cancel = observeReceptionCommit(state, agentId === telegramActiveId && state === stateMap[agentId], globalThis,
        () => telegramActiveIdRef.current === agentId && stateMapRef.current[agentId] === state);
      if (cancel) cancelPaints.push(cancel);
    }
    return () => { for (const cancel of cancelPaints) cancel(); };
  }, [stateMap, viewRevision, telegramActiveId]);
  const { unreadByAgent, captureRendered, acknowledgeRendered, markAgentsRead } = useConversationUnread(unreadContext, agents, stateMap, refreshMode,unreadRows);
  const previousUnreadRef = useRef({});
  useEffect(() => {
    let changed = false;
    for (const [agentId, unread] of Object.entries(unreadByAgent)) {
      if (!(unread.count > 0) || unread.count === previousUnreadRef.current[agentId]?.count) continue;
      const state = stateMapRef.current[agentId] || {};
      if (state.historyStatus === 'inactive' || !agentsRef.current.some(agent => agent.id === agentId)) continue;
      wakeTranscriptPolling(agentId);
      if (!state.hasTranscriptSnapshot) transcriptSnapshotRequired.current[conversationPollKey(agentId, state)] = true;
      changed = true;
    }
    previousUnreadRef.current = unreadByAgent;
    if (changed && !connectionSelectingRef.current) transcriptPollNowRef.current?.();
  }, [unreadByAgent]);
  // In-flight lifecycle operations keyed by the full invocation scope
  // (connection + endpoint + authorization + instance + generation + Agent id).
  // This lets Alice and Bob run concurrently without one invalidating the other.
  const agentLifecycleInFlight = useRef(new Map());
  const agentLifecycleSequence = useRef(0);
  useEffect(() => () => {
    agentLifecycleInFlight.current.clear();
  }, []);
  const systemRestartInFlight = useRef(false);
  const restartTarget = useRef(null);
  const restartReceiptObserver = useRef(null);
  const discoveredReboots = useRef(new Map());
  const presentationAcksInFlight = useRef(new Set());
  const pendingVoiceSpeech = useRef(new Map());
  const olderHistoryLoadingRef = useRef({});
  const currentConnectionId = hashi.active_connection || activeConnectionRef.current || 'default';
  const currentConnectionEndpoint = hashi.connections?.find(
    item => item.id === hashi.active_connection,
  )?.remote_url || '';
  const telegramMirror = telegramMirrors[currentConnectionId] || null;

  useEffect(() => {
    const connectionId = hashi.active_connection || 'default';
    const endpoint = hashi.connections?.find(
      (item) => item.id === hashi.active_connection,
    )?.remote_url || '';
    const identity = connectionViewIdentity(hashi, viewIdentityRef.current);
    const belongsToCurrent = (entry) => entry.connectionId === connectionId
      && entry.endpoint === endpoint
      && entry.authorization === identity.authorization
      && entry.instance === identity.instance;
    for (const [scopeKey, operation] of agentLifecycleInFlight.current) {
      if (!belongsToCurrent(operation)) agentLifecycleInFlight.current.delete(scopeKey);
    }
    setAgentLifecycle((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Map(prev);
      for (const [agentId, entry] of prev) {
        if (!belongsToCurrent(entry)) {
          next.delete(agentId);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [
    hashi.active_connection,
    hashi.authenticated_instance_id,
    hashi.authorization_namespace,
    hashi.connections,
  ]);

  const publishConnectionTransition = useCallback((next) => {
    connectionTransitionRef.current = next;
    setConnectionTransition(next);
  }, []);

  const setTransientTelegramActiveId = useCallback((agentId) => {
    if (agentId === telegramActiveIdRef.current) return;
    persistTelegramActiveIdRef.current = false;
    setTelegramActiveId(agentId);
  }, []);

  const ui = useMemo(() => ({
    ...(WORKBENCH_UI_TEXT[language] || WORKBENCH_UI_TEXT.en),
    ...getChatExperienceText(language),
    ...getCommandMenuText(language),
    ...getChatMessageText(language),
    ...getChatRuntimeText(language),
  }), [language]);

  useEffect(() => {
    stateMapRef.current = stateMap;
  }, [stateMap]);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  useEffect(() => {
    telegramActiveIdRef.current = telegramActiveId;
    if (telegramActiveId) wakeTranscriptPolling(telegramActiveId);
  }, [telegramActiveId]);

  useEffect(() => {
    for (const [key, target] of pendingVoiceSpeech.current) {
      const state = stateMap[target.agentId];
      const stale = target.generation !== runtimeGeneration.current
        || target.connectionId !== activeConnectionRef.current
        || (target.sessionId && state?.sessionId !== target.sessionId)
        || (target.contextGeneration != null
          && state?.contextGeneration !== target.contextGeneration);
      if (stale) {
        pendingVoiceSpeech.current.delete(key);
        continue;
      }
      const record = state?.requestPresentations?.[target.requestId];
      if (['failed', 'cancelled'].includes(record?.phase)) {
        pendingVoiceSpeech.current.delete(key);
        continue;
      }
      let reply = finalVoiceReply(
        state?.messages || [],
        target.requestId,
        target.runId || record?.runId,
      );
      if (!reply && record?.activityComplete) {
        reply = lastSpeakableAssistantReply((state?.messages || []).filter(
          message => !message.messageRef || !target.baselineMessageRefs.has(message.messageRef),
        ));
      }
      if (!reply || target.inFlight) continue;
      target.inFlight = true;
      void requestWorkbenchSpeech(target.agentId, reply.text, 'voice_reply', language, fetch, {
        connectionId: target.connectionId,
        source: { session_id: target.sessionId || '', context_generation: target.contextGeneration ?? '',
          message_key: reply.messageRef || ('request:' + target.requestId) },
      })
        .then((asset) => {
          if (pendingVoiceSpeech.current.get(key) !== target) {
            asset?.stream?.dispose(); return;
          }
          pendingVoiceSpeech.current.delete(key);
          if (!asset || target.generation !== runtimeGeneration.current
              || target.connectionId !== activeConnectionRef.current) { asset?.stream?.dispose(); return; }
          reportRuntimeEvent('voice_reply_presented', { request_scoped: true });
        })
        .catch((error) => {
          if (pendingVoiceSpeech.current.get(key) !== target) return;
          pendingVoiceSpeech.current.delete(key);
          if(error?.name==='AbortError')return;
          appendSystemMessage(target.agentId, ui.speechFailed, 'transport');
          reportRuntimeEvent('voice_reply_presentation_failed', {
            exception_type: exceptionType(error),
          });
        });
    }
  }, [stateMap, ui.speechFailed, ui.speechReply, language]);

  useEffect(() => {
    // Only invoke setStateMap when a conversation actually exceeds retention
    // limits; avoid an extra post-render state cycle on normal/streaming updates.
    const candidates = Object.entries(stateMap).filter(([, observed]) => {
      if (!observed || !Array.isArray(observed.messages)) return false;
      return compactObservedChatState(observed, observed) !== observed;
    });
    if (!candidates.length) return;
    setStateMap(previous => {
      let next = previous;
      for (const [id, observed] of candidates) {
        const compacted = compactObservedChatState(previous[id], observed);
        if (compacted === previous[id]) continue;
        if (next === previous) next = { ...previous };
        next[id] = compacted;
      }
      return next;
    });
  }, [stateMap]);

  const updateAgentSelection = (agentId, checked) => {
    setSelected((current) => {
      if (checked) return [...new Set([...current, agentId])];
      return current.filter((id) => id !== agentId);
    });
  };

  const hydrateAgents = (incomingAgents) => {
    setAgents(previous => {
      const byId = new Map(previous.map(agent => [agent.id, agent]));
      const next = (incomingAgents || []).map(raw => {
        const incoming = normalizeWorkbenchAgent(raw);
        const old = byId.get(incoming.id);
        if (old && (old.is_generating !== incoming.is_generating
            || old.session_id !== incoming.session_id
            || old.current_request_meta?.request_id !== incoming.current_request_meta?.request_id)) {
          wakeTranscriptPolling(incoming.id);
        }
        return retainEqualJson(old, incoming);
      });
      return retainEqualJson(previous, next);
    });
  };

  const hydrateRuntimeAgents = (incomingAgents) => {
    const byId = new Map((incomingAgents || []).map((agent) => [agent.id, agent]));
    setAgents((previous) => {
      const next = previous.map((old) => {
        const summary = byId.get(old.id);
        if (!summary) return old;
        const incoming = mergeRuntimeAgentSummary(old, summary);
        if (old.is_generating !== incoming.is_generating
            || old.session_id !== incoming.session_id
            || old.current_request_meta?.request_id !== incoming.current_request_meta?.request_id) {
          wakeTranscriptPolling(incoming.id);
        }
        return retainEqualJson(old, incoming);
      });
      return retainEqualJson(previous, next);
    });
  };

  function loadCommandsForAgent(
    agentId,
    expectedGeneration = runtimeGeneration.current,
    { background = false } = {},
  ) {
    const key = `${expectedGeneration}:${agentId}`;
    if (commandLoaded.current.has(key)) return Promise.resolve(true);
    const existing = commandLoadInFlight.current.get(key);
    if (existing) return existing;
    const request = (background ? fetchBackgroundJson : fetchJson)(
      `/api/agents/${encodeURIComponent(agentId)}/commands`,
    )
      .then((payload) => {
        if (expectedGeneration !== runtimeGeneration.current) return false;
        commandLoaded.current.add(key);
        commandCatalogues.current.set(key, Array.isArray(payload.commands) ? payload.commands : []);
        // An instance that cannot evaluate policy omits the list; keep null so
        // the registry list is used unchanged instead of reading silence as a
        // refusal of every command.
        commandAvailability.current.set(key, Array.isArray(payload.available) ? payload.available : null);
        setCommandMap((previous) => ({ ...previous, [agentId]: payload.commands || [] }));
        return true;
      })
      .catch(() => {
        if (expectedGeneration === runtimeGeneration.current) {
          commandCatalogues.current.set(key, []);
          commandAvailability.current.set(key, null);
          setCommandMap((previous) => ({ ...previous, [agentId]: [] }));
        }
        return false;
      })
      .finally(() => {
        if (commandLoadInFlight.current.get(key) === request) commandLoadInFlight.current.delete(key);
      });
    commandLoadInFlight.current.set(key, request);
    return request;
  }

  /**
   * Read the command catalogues the instance panels need, loading any that have
   * not been read yet.
   *
   * The control panel can be the first thing a user opens, and it must still be
   * able to run an instance command: requiring a chat visit first meant the
   * global panel could not dispatch at all on a cold start.
   */
  async function ensureCommandCatalogue(agentIds) {
    const generation = runtimeGeneration.current;
    const ids = [...new Set((Array.isArray(agentIds) ? agentIds : [])
      .map((value) => String(value || '').trim()).filter(Boolean))];
    if (!ids.length) return {};
    await Promise.all(ids.map((agentId) => loadCommandsForAgent(
      agentId, generation, { background: true },
    ).catch(() => false)));
    const catalogue = {};
    for (const agentId of ids) {
      const key = `${generation}:${agentId}`;
      const cached = commandCatalogues.current.get(key);
      if (!Array.isArray(cached)) continue;
      // Narrow to what that Agent's own policy permits before the caller picks
      // a carrier, so a policy-refused command is never handed to it.
      catalogue[agentId] = policyEligibleCatalogue(cached, commandAvailability.current.get(key));
    }
    return catalogue;
  }

  function loadForegroundTranscript(
    agentId,
    { allowDuringConnectionSelection = false, refreshCached = false } = {},
  ) {
    const initial = stateMapRef.current[agentId] || { messages: [] };
    if (initial.hasTranscriptSnapshot && !refreshCached && !initial.warmReconciliationPending) return Promise.resolve(initial);
    const generation = runtimeGeneration.current;
    const namespace = viewNamespace();
    const sessionId = selectedSession(agentId) || initial.sessionId || '';
    const key = JSON.stringify([namespace, agentId, sessionId]);
    const existing = foregroundTranscriptLoads.current.get(key);
    if (existing) return existing;
    const isCurrent = () => generation === runtimeGeneration.current
      && namespace === viewNamespace()
      && (allowDuringConnectionSelection || !connectionSelectingRef.current);
    const acceptsState = state => (!sessionId || !state?.sessionId || state.sessionId === sessionId)
      && (initial.contextGeneration == null || state?.contextGeneration == null
        || state.contextGeneration === initial.contextGeneration);
    const request = (async () => {
      const initialKey = conversationPollKey(agentId, initial);
      const offset = transcriptOffset(pollOffsets.current[initialKey]);
      const messageCursor = messageCursors.current[initialKey];
      let snapshot = initial.warmReconciliationPending || !initial.hasTranscriptSnapshot || !Object.hasOwn(pollOffsets.current, initialKey)
        || transcriptSnapshotRequired.current[initialKey] === true || sessionId !== initial.sessionId;
      const snapshotUrl = `/api/transcript/${encodeURIComponent(agentId)}?limit=${INITIAL_TRANSCRIPT_LIMIT}`
        + (sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : '');
      let response = await fetchForegroundJson(snapshot ? snapshotUrl
        : `/api/transcript/${encodeURIComponent(agentId)}/poll?offset=${offset}`
          + (sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : '')
          + (Number.isSafeInteger(messageCursor) ? `&message_cursor=${messageCursor}` : ''));
      if (!isCurrent()) return null;
      if (!snapshot && (response?.history_complete === false
        || transcriptDeltaNeedsSnapshot(response, initial, offset, messageCursor))) {
        response = await fetchForegroundJson(snapshotUrl);
        snapshot = true;
      }
      if (!isCurrent()) return null;
      const current = stateMapRef.current[agentId] || { messages: [] };
      if (!acceptsState(current)) return null;
      const responseScope = transcriptScope(response);
      if (sessionId && responseScope.sessionId && responseScope.sessionId !== sessionId) return null;
      const reconcile = current => reconcileFrontendAnswerFinals(reconcileTranscriptRequests(
        snapshot ? applyTranscriptSnapshot(current, {
          status: 'ready',
          messages: decodeTranscript(response),
          offset: transcriptOffset(response.offset, null),
          ...responseScope,
          payload: response,
        }, initial.messages || []) : { ...current,
          messages: mergeTranscriptMessages(current.messages || [], decodeTranscript(response)),
          historyStatus: 'ready', hasTranscriptSnapshot: true,
          ...(current.historyFailure ? { historyFailure: null } : {}),
          historyOffset: Math.max(transcriptOffset(response.offset), transcriptOffset(current.historyOffset)),
        },
        response,
      ));
      const next = reconcile(current);
      const pollKey = conversationPollKey(agentId, next);
      pollOffsets.current[pollKey] = snapshot ? transcriptOffset(response.offset)
        : Math.max(transcriptOffset(response.offset), transcriptOffset(pollOffsets.current[pollKey]));
      if (Number.isSafeInteger(response.message_cursor) && response.message_cursor >= 0) {
        messageCursors.current[pollKey] = snapshot ? response.message_cursor
          : Math.max(response.message_cursor, messageCursors.current[pollKey] || 0);
      } else if (snapshot) {
        delete messageCursors.current[pollKey];
      }
      delete transcriptSnapshotRequired.current[pollKey];
      delete transcriptFailureCounts.current[pollKey];
      delete transcriptNextPollAt.current[pollKey];
      setStateMap((previous) => isCurrent() && acceptsState(previous[agentId])
        ? { ...previous, [agentId]: reconcile(previous[agentId] || current) }
        : previous);
      return next;
    })().catch((error) => {
      if (isCurrent() && !initial.hasTranscriptSnapshot) {
        setStateMap((previous) => ({
          ...previous,
          [agentId]: transcriptLoadError(previous[agentId] || initial, error),
        }));
      }
      throw error;
    }).finally(() => {
      if (foregroundTranscriptLoads.current.get(key) === request) {
        foregroundTranscriptLoads.current.delete(key);
      }
    });
    foregroundTranscriptLoads.current.set(key, request);
    return request;
  }

  const setPresentedAgentIds = useCallback((ids, { pauseConversationPolling = false } = {}) => {
    const paused = !conversationPollingPausedRef.current && pauseConversationPolling;
    const resumed = conversationPollingPausedRef.current && !pauseConversationPolling;
    conversationPollingPausedRef.current = pauseConversationPolling;
    const next = new Set(ids || []);
    // Offline-read presentation can name a conversation before the live
    // connection identity and its durable warm state have been restored.
    // Remember the intended foreground, but let the initial authoritative
    // load hydrate it; otherwise startup fires a needless cold snapshot first.
    if (activeConnectionRef.current === null) {
      presentedAgentIdsRef.current = next;
      return;
    }
    let shouldWake = false;
    const loadingIds = [];
    for (const id of next) {
      if (presentedAgentIdsRef.current?.has(id)) continue;
      wakeTranscriptPolling(id);
      const state = stateMapRef.current[id] || { messages: [] };
      if (!state.hasTranscriptSnapshot) {
        transcriptSnapshotRequired.current[conversationPollKey(id, state)] = true;
        if (!pauseConversationPolling && state.historyStatus !== 'inactive') loadingIds.push(id);
      }
      if (!pauseConversationPolling && state.historyStatus !== 'inactive') {
        void loadForegroundTranscript(id)
          .catch(() => {})
          .finally(() => transcriptPollNowRef.current?.());
      }
      void loadCommandsForAgent(id);
      shouldWake = true;
    }
    presentedAgentIdsRef.current = next;
    if (loadingIds.length) {
      setStateMap((previous) => {
        let updated = previous;
        for (const id of loadingIds) {
          const current = previous[id] || { messages: [] };
          if (current.hasTranscriptSnapshot
              || current.historyStatus === 'inactive'
              || current.historyStatus === 'loading') continue;
          if (updated === previous) updated = { ...previous };
          updated[id] = { ...current, historyStatus: 'loading' };
        }
        return updated;
      });
    }
    if (paused || shouldWake || resumed) {
      Promise.resolve().then(() => conversationPreviewPollNowRef.current?.());
    }
    if (resumed) {
      wakePresentedTranscriptPolling();
      void resumeConversationRef.current?.(false).catch(error => {
        reportRuntimeEvent('conversation_projection_resume_rejected', { exception_type: exceptionType(error) });
      });
    }
  }, []);

  const loadAgents = async (isInitial = false, options = {}) => {
    const allowDuringConnectionSelection = options.allowDuringConnectionSelection === true;
    const expectedConnection = String(options.expectedConnection || '');
    const resetSelection = options.resetSelection === true;
    const generation = runtimeGeneration.current;
    const sequence = ++refreshSequence.current;
    let startedState = stateMapRef.current;
    const isCurrent = () => generation === runtimeGeneration.current
      && sequence === refreshSequence.current
      && (allowDuringConnectionSelection || !connectionSelectingRef.current);
    refreshInFlight.current = true;
    foregroundHydrationReadyRef.current = false;
    setRefreshing(true);
    reportRuntimeEvent('refresh_started', { source: isInitial ? 'initial' : 'manual' });
    try {
      const catalogueRequest = fetchJson('/api/backends/catalogue')
        .then((catalogue) => ({ catalogue, error: null }))
        .catch((error) => ({ catalogue: null, error }));
      // `/api/config` is the authoritative connection snapshot. System and
      // sessions are secondary workspace hydration: they hydrate independently
      // after the connection is published, and must never delay selection or
      // the first transcript paint.
      const cfg = await fetchJson('/api/config');
      const hydrateSystem = () => {
        fetchJson('/api/system').then((sys) => {
          if (isCurrent()) setSystem(sys);
        }).catch((error) => {
          if (!isCurrent()) return;
          reportRuntimeEvent('system_read_unavailable', { exception_type: exceptionType(error) });
          setSystem(null);
        });
      };
      const hydrateSessions = () => {
        fetchJson('/api/sessions').then((sess) => {
          if (isCurrent()) setSessions(sess.sessions || {});
        }).catch((error) => {
          if (!isCurrent()) return;
          reportRuntimeEvent('sessions_read_unavailable', { exception_type: exceptionType(error) });
          setSessions({});
        });
      };
      // The model catalogue is not required to display a conversation. Never
      // keep an instance transition or first transcript paint behind it. Its
      // result is applied only after this connection snapshot is established.
      if (!isCurrent()) return;
      const incomingConnection = cfg.hashi?.active_connection || 'default';
      const incomingEndpoint = cfg.hashi?.connections?.find(item => item.id === incomingConnection)?.remote_url || '';
      const sameRoute = activeConnectionRef.current === incomingConnection
        && (activeEndpointRef.current === null || activeEndpointRef.current === incomingEndpoint);
      const incomingIdentity=connectionViewIdentity(
        cfg.hashi,
        sameRoute ? viewIdentityRef.current : null,
      );
      if (expectedConnection && incomingConnection !== expectedConnection) {
        throw Object.assign(new Error('hashi_connection_snapshot_mismatch'), {
          code: 'hashi_connection_snapshot_mismatch',
        });
      }
      if (activeConnectionRef.current !== null && (activeConnectionRef.current !== incomingConnection
          || (activeEndpointRef.current !== null && activeEndpointRef.current !== incomingEndpoint)
          || connectionIdentityChanged(viewIdentityRef.current,incomingIdentity))) {
        runtimeGeneration.current += 1;
        conversationPreviewNavigationEpoch.current += 1;
        refreshSequence.current += 1;
        refreshInFlight.current = false;
        pollOffsets.current = {};
        messageCursors.current = {};
        transcriptFailureCounts.current = {};
        transcriptNextPollAt.current = {};
        transcriptSnapshotRequired.current = {};
        transcriptDiscoveryPending.current = {};
        activityMissingCounts.current = {};
        pendingVoiceSpeech.current.clear();
        commandLoadInFlight.current.clear();
        commandLoaded.current.clear();
        commandCatalogues.current.clear();
        commandAvailability.current.clear();
        stateMapRef.current = {};
        setStateMap({});
        setCommandMap({});
        setSystem(null);
        setSessions({});
        activeConnectionRef.current = incomingConnection;
        activeEndpointRef.current = incomingEndpoint;
        viewIdentityRef.current=incomingIdentity;
        return await loadAgents(isInitial, options);
      }
      activeConnectionRef.current = incomingConnection;
      activeEndpointRef.current = incomingEndpoint;
      viewIdentityRef.current=incomingIdentity;
      setVerifiedRouteGeneration(runtimeGeneration.current);
      void catalogueRequest.then(({ catalogue, error }) => {
        if (!isCurrent()) return;
        if (error) {
          reportRuntimeEvent('backend_catalogue_unavailable', {
            exception_type: exceptionType(error),
          });
          return;
        }
        if (!catalogueResponseMatchesView(catalogue, cfg)) {
          reportRuntimeEvent('backend_catalogue_scope_rejected');
          return;
        }
        setBackendCatalogue(normalizeBackendCatalogue(catalogue));
        setCreationBackendCatalogue(normalizeCreationBackendCatalogue(catalogue));
      });

      const incomingAgents = cfg.agents || [];
      const startupPreviewScope = isInitial
        ? captureConversationPreviewRequest(incomingAgents)
        : null;
      const previewRequest = isInitial
        ? fetchBackgroundJson('/api/conversation-previews?mode=power').catch((error) => {
          reportRuntimeEvent('conversation_preview_startup_unavailable', {
            exception_type: exceptionType(error),
          });
          return null;
        })
        : Promise.resolve(null);
      if (isInitial) startupPreviewRequestRef.current = incomingConnection;

      const warmRestoreTargets = new Map(incomingAgents.map((agent) => {
        const current = stateMapRef.current[agent.id];
        const agentSessionId = agent.frontend_session_id || agent.conversation_session_id || '';
        const sessionId = selectedSession(agent.id) || current?.sessionId || agentSessionId;
        return [agent.id, {
          sessionId,
          contextGeneration: (current?.sessionId === sessionId ? current?.contextGeneration : null)
            ?? (agentSessionId === sessionId
              ? (agent.frontend_context_generation ?? agent.frontendContextGeneration
                ?? agent.context_generation ?? agent.contextGeneration ?? null)
              : null),
          selectionEpoch: sessionSelectionSequence.current[agent.id] || 0,
        }];
      }));
      const restoreWarm = (restored) => {
        if (!isCurrent()) return;
        const next = { ...stateMapRef.current };
        let changed = false;
        for (const [agentId, state] of Object.entries(restored)) {
          const target = warmRestoreTargets.get(agentId);
          const current = next[agentId];
          const selectedSessionId = selectedSession(agentId);
          // An empty, still-loading selected Session is already authoritative.
          // Capture the epoch too: selecting A again cannot revive A's old read.
          if (!target || target.selectionEpoch !== (sessionSelectionSequence.current[agentId] || 0)
              || (target.sessionId && target.sessionId !== state.sessionId)
              || (selectedSessionId && selectedSessionId !== state.sessionId)
              || (current?.sessionId && current.sessionId !== state.sessionId)
              || (target.contextGeneration != null && target.contextGeneration !== state.contextGeneration)
              || (current?.contextGeneration != null && current.contextGeneration !== state.contextGeneration)) continue;
          // A late optional cache must never replace a live snapshot or new messages.
          if (current?.hasTranscriptSnapshot || current?.messages?.length) continue;
          next[agentId] = state;
          changed = true;
          const offset = transcriptOffset(state.historyOffset, null);
          if (offset !== null) pollOffsets.current[conversationPollKey(agentId, state)] = offset;
        }
        if (changed) { stateMapRef.current = next; setStateMap(next); }
      };
      if (!Object.keys(stateMapRef.current).length) {
        const restored = sessionViewsRef.current.latest(
          viewNamespace(), incomingAgents.map((agent) => agent.id),
        );
        restoreWarm(restored);
        if (!Object.keys(restored).length) {
          // Cache restoration is optional; publish the verified online state now.
          void warmStorageRef.current.loadNamespace(viewNamespace()).then(rows => {
            restoreWarm(compatibleWarmStates(rows, incomingAgents));
          }).catch(error => {
            if (isCurrent()) reportRuntimeEvent('conversation_warm_restore_failed', {
              exception_type: exceptionType(error),
            });
          });
        }
      }
      startedState = stateMapRef.current;
      // Conversation previews are secondary list metadata. The visible
      // conversation must never wait for their cache or refresh policy.
      const initialPreviews = {};
      const connectionRecency = readConversationRecency(conversationRecencyKey(incomingConnection));
      const storedAgentId = isInitial
        ? readInstanceActiveAgent(incomingConnection)
        : telegramActiveIdRef.current;
      const preferredAgentId = selectInstanceActiveAgent(incomingAgents, {
        storedAgentId,
        recency: connectionRecency,
        previews: initialPreviews,
      });
      const nextActiveAgentId = preferredAgentId || null;
      if (isInitial) persistTelegramActiveIdRef.current = true;
      if (nextActiveAgentId !== telegramActiveIdRef.current) {
        telegramActiveIdRef.current = nextActiveAgentId;
        setTelegramActiveId(nextActiveAgentId);
      }
      const hasPresentedConversation = Boolean(presentedAgentIdsRef.current?.size);
      const hydrationEnabled = layoutPresentsConversations(layout) || hasPresentedConversation;
      const hydrationOrder = conversationPollingPausedRef.current || !hydrationEnabled
        ? [] : selectForegroundHydrationAgents(incomingAgents, {
        preferredId: preferredAgentId,
        presentedIds: presentedAgentIdsRef.current || [],
        selectedIds: selected,
        layout,
      });
      const hydratingIds = new Set(hydrationOrder
        .filter((agent) => !stateMapRef.current[agent.id]?.hasTranscriptSnapshot)
        .map((agent) => agent.id));
      setStateMap((previous) => {
        const next = { ...previous };
        for (const agent of incomingAgents) {
          const current = previous[agent.id] || { messages: [] };
          let historyStatus = 'inactive';
          if (isAgentActive(agent)) {
            if (hydratingIds.has(agent.id)) historyStatus = 'loading';
            else if (current.hasTranscriptSnapshot || current.historyStatus === 'ready') {
              historyStatus = current.historyStatus || 'ready';
            } else if (current.historyStatus === 'error') historyStatus = 'error';
            else historyStatus = 'deferred';
          }
          next[agent.id] = {
            ...current,
            historyStatus,
          };
        }
        return applyConversationPreviewIndex(
          next,
          initialPreviews,
          incomingAgents.filter(isAgentActive).map((agent) => agent.id),
        );
      });
      hydrateAgents(incomingAgents);
      if (typeof cfg.internet_reachable === 'boolean') {
        setInternetReachable(cfg.internet_reachable);
      }
      if (typeof cfg.hub_managed === 'boolean') {
        setHubManaged(cfg.hub_managed);
      }
      if ('hub_portal_url' in cfg) {
        setHubPortalUrl(cfg.hub_portal_url || null);
      } else if (cfg.hub_managed === false) {
        setHubPortalUrl(null);
      }
      void hydrateSystem();
      void hydrateSessions();
      setHashi(cfg.hashi || {
        mode: cfg.bridgeMode || 'offline',
        active_connection: null,
        shared_token_configured: false,
        connections: [],
      });

      if (isInitial) {
        void previewRequest.then((payload) => {
          if (!payload || !startupPreviewScope) return;
          const currentStartupView = isCurrent()
            && activeConnectionRef.current === incomingConnection;
          const previews = commitConversationPreviewPayload(startupPreviewScope, payload, {
            updateVisible: currentStartupView,
          });
          // On a first visit with no explicit per-instance choice, retain the
          // established most-recent-conversation selection. If the user has
          // clicked meanwhile, their foreground choice always wins.
          if (currentStartupView && !storedAgentId
              && telegramActiveIdRef.current === nextActiveAgentId) {
            const previewPreferred = selectInstanceActiveAgent(incomingAgents, {
              recency: connectionRecency,
              previews,
            });
            if (previewPreferred && previewPreferred !== telegramActiveIdRef.current) {
              telegramActiveIdRef.current = previewPreferred;
              setTelegramActiveId(previewPreferred);
            }
          }
        });
      }

      if (isInitial && (resetSelection || !selected.length)) {
        const onlineIds = incomingAgents.filter((agent) => isAgentActive(agent) && agent.online).map((agent) => agent.id);
        setSelected(onlineIds.length > 0
          ? onlineIds
          : incomingAgents.filter(isAgentActive).map((agent) => agent.id));
      }
      setCommandMap((previous) => Object.fromEntries(incomingAgents.map((agent) => [
        agent.id,
        previous[agent.id] || [],
      ])));

      // Hidden conversation projections can exhaust HTTP/1 browser sockets
      // and delay a desktop click past its frame/lease deadline. Retain their
      // state; hydrate from the normal owner when conversation views resume.
      if (conversationPollingPausedRef.current) return {
        config: cfg, system: null, sessions: {}, agentCount: incomingAgents.length,
        commandCatalogFailures: 0, transcriptSnapshotFailures: 0,
      };
      let commandCatalogFailures = 0;
      let transcriptSnapshotFailures = 0;

      // Only one Agent hydrates at a time (two requests), leaving browser
      // capacity for the already-rendered Call controls and avatar coordinator.
      const hydrateAgent = async (agent, { background = false } = {}) => {
        if (!isCurrent()) return;
        if (!isAgentActive(agent)) {
          setCommandMap((previous) => ({ ...previous, [agent.id]: [] }));
          return;
        }

        const loadCommands = async (deferred = background) => {
          if (!(await loadCommandsForAgent(agent.id, generation, { background: deferred }))) commandCatalogFailures += 1;
        };

        const loadTranscript = async () => {
          if (!background && isInitial) {
            try {
              await loadForegroundTranscript(agent.id, { allowDuringConnectionSelection });
            } catch {
              transcriptSnapshotFailures += 1;
            }
            return;
          }
          let transcriptMessages = [];
          let transcriptStatus = 'error';
          let snapshotOffset = null;
          let transcriptPayload = {};
          let failureDetail = null;
          try {
            const transcript = await (background ? fetchBackgroundJson : fetchForegroundJson)(
              `/api/transcript/${encodeURIComponent(agent.id)}?limit=${INITIAL_TRANSCRIPT_LIMIT}${selectedSessionQuery(agent.id)}`,
            );
            if (!isCurrent()) return;
            transcriptMessages = decodeTranscript(transcript);
            transcriptPayload = transcript;
            snapshotOffset = transcriptOffset(transcript.offset, null);
            const scope = transcriptScope(transcript);
            const pollKey = conversationPollKey(agent.id, {
              sessionId: scope.sessionId || startedState[agent.id]?.sessionId,
              contextGeneration: scope.contextGeneration ?? startedState[agent.id]?.contextGeneration,
            });
            pollOffsets.current[pollKey] = transcriptOffset(transcript.offset);
            delete transcriptFailureCounts.current[pollKey];
            delete transcriptEmptyCounts.current[pollKey];
            transcriptNextPollAt.current[pollKey] = Date.now() + (agent.is_generating === true ? transcriptPollInterval({
              focused: agent.id === telegramActiveIdRef.current,
              working: agent.is_generating === true,
              mode: refreshMode,
            }) : refreshModeIdleTranscriptInterval(refreshMode, {
              focused: agent.id === telegramActiveIdRef.current,
              sseConnected,
            }));
            if (Number.isSafeInteger(transcript.message_cursor) && transcript.message_cursor >= 0) {
              messageCursors.current[pollKey] = transcript.message_cursor;
            } else {
              delete messageCursors.current[pollKey];
            }
            transcriptStatus = 'ready';
          } catch (_error) {
            failureDetail = _error?.failureDetail;
            transcriptSnapshotFailures += 1;
          }
          if (!isCurrent()) return;
          const result = {
            status: transcriptStatus,
            failureDetail,
            messages: transcriptMessages,
            offset: snapshotOffset,
            ...transcriptScope(transcriptPayload),
            payload: transcriptPayload,
          };
          setStateMap((previous) => {
            if (!isCurrent()) return previous;
            return {
              ...previous,
              [agent.id]: traceReceptionState(reconcileFrontendAnswerFinals(reconcileTranscriptRequests(
                applyTranscriptSnapshot(
                  previous[agent.id], result, startedState[agent.id]?.messages || [],
                ),
                result.payload,
              )), transcriptPayload, 'transcript_snapshot'),
            };
          });
        };

        if (!background) {
          // A command menu is secondary UI. Queue it behind the transcript and
          // never make a warm conversation wait for this extra network hop.
          void loadCommands(true);
          await loadTranscript();
          return;
        }
        await Promise.all([loadCommands(true), loadTranscript()]);
      };
      if (hydrationOrder.length) {
        // Foreground transcript hydration is independent of connection
        // selection: publishing the connection must never wait for the
        // transcript network round-trip. The focused conversation mounts and
        // issues its Call/session preflights before background Agent
        // hydration occupies HTTP/1 slots.
        void hydrateAgent(hydrationOrder[0])
          .then(() => afterWorkbenchPaint())
          .then(() => {
            if (!isCurrent()) return;
            markForegroundHydrationReady();
            return mapWithConcurrency(
              hydrationOrder.slice(1),
              1,
              (agent) => hydrateAgent(agent, { background: true }),
            ).catch((error) => {
              reportRuntimeEvent('background_hydration_failed', {
                exception_type: exceptionType(error),
              });
            });
          })
          .catch((error) => {
            reportRuntimeEvent('foreground_hydration_failed', {
              exception_type: exceptionType(error),
            });
          });
      } else {
        markForegroundHydrationReady();
      }
      if (!isCurrent()) return;
      if (commandCatalogFailures > 0) {
        reportRuntimeEvent('command_catalog_partial', {
          failed_count: commandCatalogFailures,
          agent_count: incomingAgents.length,
        });
      }
      if (transcriptSnapshotFailures > 0) {
        reportRuntimeEvent('transcript_snapshot_partial', {
          failed_count: transcriptSnapshotFailures,
          agent_count: incomingAgents.length,
        });
      }
      reportRuntimeEvent('refresh_completed', {
        source: isInitial ? 'initial' : 'manual',
        agent_count: incomingAgents.length,
      });
      return {
        config: cfg,
        system: null,
        sessions: {},
        agentCount: incomingAgents.length,
        commandCatalogFailures,
        transcriptSnapshotFailures,
      };
    } catch (error) {
      if (!isCurrent()) return;
      setStateMap((previous) => Object.fromEntries(Object.entries(previous).map(([id, state]) => [
        id, state.historyStatus === 'loading' ? transcriptLoadError(state) : state,
      ])));
      reportRuntimeEvent('refresh_failed', {
        source: isInitial ? 'initial' : 'manual',
        exception_type: exceptionType(error),
      });
      throw error;
    } finally {
      if (generation === runtimeGeneration.current && sequence === refreshSequence.current) {
        markForegroundHydrationReady();
        refreshInFlight.current = false;
        setRefreshing(false);
        globalThis.setTimeout?.(() => transcriptPollNowRef.current?.(), 0);
      }
    }
  };

  useEffect(() => {
    persistPreference(
      STORAGE_KEY_SELECTED,
      JSON.stringify(selected),
      'selected_agents',
    );
  }, [selected]);

  useEffect(() => {
    persistPreference(STORAGE_KEY_ORDER, JSON.stringify(panelOrder), 'panel_order');
  }, [panelOrder]);

  useEffect(() => {
    persistPreference(STORAGE_KEY_LANG, language, 'language');
  }, [language]);

  useEffect(() => {
    persistWorkbenchTheme(theme, { source: 'state' });
  }, [theme]);

  // Mirror the operator's choice to Hashi Hub; a standalone build answers 404 once
  // and the reporter then stays quiet for the rest of the session.
  const hubPreferencesRef = useRef(null);
  const hubPreferencesBaseline = useRef(null);
  useEffect(() => {
    if (!hubPreferencesRef.current) hubPreferencesRef.current = createHubPreferencesReporter();
    const baseline = hubPreferencesBaseline.current;
    if (!baseline) {
      hubPreferencesBaseline.current = { theme, language };
      return;
    }
    if (baseline.theme === theme && baseline.language === language) return;
    // Post only what moved: re-sending an unchanged field can cost the changed one
    // when Hub refuses it.
    const change = hubPreferenceChange(baseline, { theme, language });
    baseline.theme = theme;
    baseline.language = language;
    void hubPreferencesRef.current.report(change);
  }, [theme, language]);

  useEffect(() => {
    persistPreference(STORAGE_KEY_LAYOUT, layout, 'layout');
  }, [layout]);

  useEffect(() => {
    if (hashi?.sse_state) {
      setHashiSseConnected(hashi.sse_state === 'connected');
    }
  }, [hashi?.sse_state]);

  useEffect(() => {
    let wakeTimer = null;
    const schedulePushWake = (agentId, { presentedOnly = false } = {}) => {
      const normalizedAgent = String(agentId || '').trim().toLowerCase();
      if (normalizedAgent) {
        for (const key of Object.keys(transcriptNextPollAt.current)) {
          if (key === normalizedAgent || key.startsWith(`${normalizedAgent}:`)) {
            delete transcriptNextPollAt.current[key];
            delete transcriptEmptyCounts.current[key];
          }
        }
      } else if (presentedOnly) {
        wakePresentedTranscriptPolling();
      } else {
        transcriptNextPollAt.current = {};
        transcriptEmptyCounts.current = {};
      }
      if (wakeTimer !== null) return;
      wakeTimer = setTimeout(() => {
        wakeTimer = null;
        transcriptPollNowRef.current?.();
        activityPollNowRef.current?.();
        answerPollNowRef.current?.();
        conversationPreviewPollNowRef.current?.();
      }, 60);
    };
    wakeAllNowRef.current = () => schedulePushWake('');
    wakePresentedNowRef.current = () => schedulePushWake('', { presentedOnly: true });
    const unsubscribe = subscribeWorkbenchEvent(
      ['hashi.session_change', 'hashi.sse_state', 'hashi.connection_status',
        'canvas.events.reset', 'workbench.conversation_preview.changed'],
      (event) => {
        let payload = null;
        try { payload = JSON.parse(String(event?.data || '{}')); } catch { return; }
        if (!payload || typeof payload !== 'object') return;
        if (payload.type === 'canvas.events.reset') {
          // The server replay buffer rotated past our Last-Event-ID. Drop the
          // stale cursor and reconcile everything instead of silently going
          // quiet until the next slow poll.
          emitDebugUiEvent('sse.client.reset_received', {
            connection_id: payload.connection_id || '',
          });
          void (async () => {
            // Runtime/session truth first; the pollers then catch up from the
            // already reconciled state instead of racing the runtime fetch.
            try { await refreshRuntimeNowRef.current?.(); } catch { /* keep waking */ }
            schedulePushWake('');
          })();
          return;
        }
        if (payload.type === 'workbench.conversation_preview.changed') {
          conversationPreviewPollNowRef.current?.();
          return;
        }
        if (payload.type === 'hashi.sse_state') {
          setHashiSseConnected(payload.state === 'connected');
          // Upstream reconnected after a gap: immediately refetch the current
          // conversation once so anything that happened while offline shows up
          // without waiting for the next poll round. It is the conversation on
          // screen, not the whole roster: a resume must not fan every
          // background Agent out over the phone's sockets.
          if (payload.resumed === true) schedulePushWake('', { presentedOnly: true });
          return;
        }
        if (payload.type === 'hashi.connection_status' && payload.connection_id
          && (payload.discovery_status || payload.transport_path)) {
          setHashi((previous) => {
            if (!Array.isArray(previous?.connections)) return previous;
            let changed = false;
            const nextConnections = previous.connections.map((conn) => {
              if (conn.id !== payload.connection_id) return conn;
              changed = true;
              return {
                ...conn,
                ...(payload.transport_path ? { transport_path: payload.transport_path } : {}),
                ...(payload.discovery_status
                  ? { discovery_status: { ...(conn.discovery_status || {}), ...payload.discovery_status } }
                  : {}),
              };
            });
            return changed ? { ...previous, connections: nextConnections } : previous;
          });
          return;
        }
        if (payload.type === 'hashi.session_change') {
          // Never apply events from a previous instance after an A/B switch:
          // the bridge guards by generation, and this is the client-side fence.
          const activeId = activeConnectionIdRef.current;
          if (payload.connection_id && activeId
            && String(payload.connection_id).toLowerCase() !== activeId) return;
          schedulePushWake(payload.agent_id);
        }
      },
      {
        onOpen: ({ reconnected }) => {
          setEventsHubOpen(true);
          // Same rule as the foreground wake: a reopened stream redraws the
          // conversation on screen and staggers the overdue background ones.
          if (reconnected) schedulePushWake('', { presentedOnly: true });
        },
        onClose: () => {
          setEventsHubOpen(false);
        },
      },
    );
    return () => {
      if (wakeTimer !== null) clearTimeout(wakeTimer);
      wakeAllNowRef.current = null;
      wakePresentedNowRef.current = null;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    refreshModeRef.current = refreshMode;
    persistPreference(STORAGE_KEY_REFRESH_MODE, normalizeRefreshMode(refreshMode), 'refresh_mode');
    reportRuntimeEvent('refresh_mode_effective', { refresh_mode: normalizeRefreshMode(refreshMode) });
  }, [refreshMode]);

  useEffect(() => {
    persistPreference(
      STORAGE_KEY_CHAT_SHOW_INACTIVE,
      String(showInactiveAgents),
      'chat_show_inactive_agents',
    );
  }, [showInactiveAgents]);

  useEffect(() => {
    if (!telegramActiveId) {
      persistTelegramActiveIdRef.current = true;
      return;
    }
    if (!persistTelegramActiveIdRef.current) {
      persistTelegramActiveIdRef.current = true;
      return;
    }
    if (!hashi.active_connection) return;
    if (!writeInstanceActiveAgent(hashi.active_connection, telegramActiveId)) {
      reportRuntimeEvent('preference_write_failed', {
        preference: 'chat_mode_active_agent',
        exception_type: 'StorageError',
      });
    }
  }, [hashi.active_connection, telegramActiveId]);

  useEffect(() => {
    let cancelled = false;
    fetchJson('/api/hashi/connections', { cache: 'no-store' }).then((payload) => {
      if (cancelled || !Array.isArray(payload?.connections)) return;
      const registry = { ...payload };
      delete registry.ok;
      delete registry.probes;
      setHashi((previous) => retainEqualJson(previous, {
        ...previous,
        ...registry,
        authorization_namespace: registry.authorization_namespace
          ?? previous.authorization_namespace,
        authenticated_instance_id: registry.authenticated_instance_id
          ?? previous.authenticated_instance_id,
      }));
    }).catch((error) => {
      reportRuntimeEvent('hashi_connection_registry_unavailable', {
        exception_type: exceptionType(error),
      });
    });
    loadAgents(true).catch((error) => {
      reportRuntimeEvent('initial_load_rejected', {
        exception_type: exceptionType(error),
      });
    });
    return () => { cancelled = true; };
  }, []);

  function queuedOwnerState(owner) {
    const namespace = owner.message.namespace || viewNamespace();
    const visible = namespace === viewNamespace() ? stateMapRef.current[owner.agentId] : null;
    if (visible?.sessionId === owner.message.sessionId
        && (owner.message.contextGeneration == null
          || visible.contextGeneration === owner.message.contextGeneration)) return visible;
    return sessionViewsRef.current.get(
      namespace,
      owner.agentId,
      owner.message.sessionId,
      owner.message.contextGeneration,
    );
  }

  function reconcileQueuedChatResult(key, owner, result) {
    pruneQueuedChatRegistry(consumedQueuedChatResultsRef.current);
    if (consumedQueuedChatResultsRef.current.has(key)) return true;
    if (!queuedOwnerState(owner)) return false;
    const storedAt = Date.now();
    rememberQueuedChatRegistry(consumedQueuedChatResultsRef.current, key, { storedAt });
    queuedChatResultInboxRef.current.delete(key);
    queuedChatResultOwnersRef.current.delete(key);
    const delivery = result.delivery;
    const confirmation = ingressConfirmationReceipt(delivery, owner.message.sessionId);
    if (confirmation) {
      markPreparedMessageWithIngressConfirmation(owner.agentId, owner.message, confirmation);
    } else if (result.ok && delivery?.ok === true) {
      markPreparedMessageAccepted(
        owner.agentId,
        owner.message,
        requestIdFromChatDelivery(delivery),
      );
      if (owner.message.namespace === viewNamespace()
          && stateMapRef.current[owner.agentId]?.sessionId === owner.message.sessionId) {
        transcriptPollNowRef.current?.();
      }
    } else {
      const rejection = delivery && typeof delivery === 'object'
        ? chatSendErrorFromResponseBody(JSON.stringify(delivery), result.status)
        : new Error('queued_chat_rejected');
      markPreparedMessageFailed(owner.agentId, owner.message, rejection);
    }
    return true;
  }

  function receiveQueuedChatResult(result) {
    const key = queuedChatResultKey(result?.queue_id, result?.scope);
    if (!key) return;
    pruneQueuedChatRegistry(consumedQueuedChatResultsRef.current);
    if (consumedQueuedChatResultsRef.current.has(key)) return;
    const owner = queuedChatResultOwnersRef.current.get(key);
    const pending = queuedChatResultInboxRef.current.get(key);
    if (owner && pending) {
      reconcileQueuedChatResult(key, owner, pending.result);
      return;
    }
    if (owner && reconcileQueuedChatResult(key, owner, result)) return;
    if (pending) return;
    rememberQueuedChatRegistry(queuedChatResultInboxRef.current, key, {
      result,
      storedAt: Date.now(),
    });
  }

  function registerQueuedChatResultOwner(queueId, agentId, message, scope) {
    const key = queuedChatResultKey(queueId, scope);
    if (!key) return;
    pruneQueuedChatRegistry(consumedQueuedChatResultsRef.current);
    if (consumedQueuedChatResultsRef.current.has(key)) return;
    const owner = { agentId, message, storedAt: Date.now() };
    rememberQueuedChatRegistry(queuedChatResultOwnersRef.current, key, owner, { expire:false });
    const pending = queuedChatResultInboxRef.current.get(key);
    if (pending) reconcileQueuedChatResult(key, owner, pending.result);
  }

  useEffect(() => {
    const handleQueuedChatResultEvent = (event) => {
      receiveQueuedChatResult(event?.detail);
    };
    globalThis.addEventListener?.('hashi:queued-chat-result', handleQueuedChatResultEvent);
    return () => globalThis.removeEventListener?.('hashi:queued-chat-result', handleQueuedChatResultEvent);
  }, []);

  resumeConversationRef.current = loadAgents;
  const refreshAgents = () => loadAgents(false).catch((error) => {
    reportRuntimeEvent('manual_refresh_rejected', {
      exception_type: exceptionType(error),
    });
  });

  const transcriptAgentIdsKey = agents
    .filter(isAgentActive)
    .map((agent) => agent.id)
    .join('\u0000');

  // Completion changes the work set, not its connection authority. With SSE
  // connected and nothing in flight there is no activity to watch: the
  // periodic scheduler stays idle instead of waking the phone every few
  // seconds. A cursor still owed a terminal read stays reachable by an SSE
  // notification, an online event or the return to the foreground, so the
  // last public commentary is never stranded behind a finished Run.
  const activitySourceRows = unreadRows.map(([id, state]) => ({
    state,
    includeHistorical: stateMap[id]?.sessionId === state.sessionId
      && stateMap[id]?.contextGeneration === state.contextGeneration,
  }));
  const activityPollingNeeded = activitySchedulerNeeded(activitySourceRows, {
    generating: agents.some(agent => agent.is_generating === true), sseConnected,
  });
  const activityCatchUpNeeded = activitySourceRows.some(({ state, includeHistorical }) =>
    requestsToPoll(state, { includeHistorical }).length > 0);
  const answerPollingNeeded = unreadRows.some(([, state]) => frontendAnswerFeedsToPoll(state).length > 0);
  const requestPollingScope = viewNamespace();
  const ingressConfirmationSessionKey = Object.entries(stateMap)
    .filter(([, state]) => state?.sessionId)
    .map(([id, state]) => `${id}:${state.sessionId}`)
    .join('\u0000');
  const ingressConfirmationPendingKey = Object.entries(stateMap)
    .filter(([, state]) => (state?.ingressConfirmations || [])
      .some(item => ['awaiting_confirmation', 'confirming'].includes(item?.state)))
    .map(([id, state]) => `${id}:${state.sessionId || ''}`)
    .join('\u0000');

  useEffect(() => {
    if (!ingressConfirmationSessionKey || !hashi.active_connection) return undefined;
    const generation = runtimeGeneration.current;
    let backgroundCursor = 0;
    let hasPendingConfirmation = Boolean(ingressConfirmationPendingKey);
    let halted = false;
    let stopPolling = () => {};
    const refresh = async () => {
      if (halted || generation !== runtimeGeneration.current
          || connectionSelectingRef.current || conversationPollingPausedRef.current) return;
      const candidates = ingressConfirmationSessionKey.split('\u0000').map(item => {
        const separator = item.indexOf(':');
        const agentId = item.slice(0, separator);
        const sessionId = item.slice(separator + 1);
        return {
          agentId,
          sessionId,
          pending: (stateMapRef.current[agentId]?.ingressConfirmations || [])
            .some(item => ['awaiting_confirmation', 'confirming'].includes(item?.state)),
        };
      });
      const selection = selectIngressConfirmationPollTargets(candidates, {
        foregroundAgentId: telegramActiveIdRef.current,
        cursor: backgroundCursor,
        limit: 2,
      });
      hasPendingConfirmation = candidates.some(candidate => candidate.pending);
      backgroundCursor = selection.nextCursor;
      let scopeMismatch = false;
      await Promise.all(selection.targets.map(({ agentId, sessionId }) => (
        refreshIngressConfirmations(agentId, sessionId, generation).catch((error) => {
          if (error?.status === 409) scopeMismatch = true;
        })
      )));
      if (!scopeMismatch) return;
      halted = true;
      stopPolling();
      if (generation !== runtimeGeneration.current
          || connectionSelectingRef.current
          || ingressScopeResyncGenerationRef.current === generation) return;
      ingressScopeResyncGenerationRef.current = generation;
      void loadAgents(false).catch(() => {});
    };
    const ingressInterval = () => refreshModeIngressConfirmationInterval(refreshMode, {
      pending: hasPendingConfirmation,
    });
    stopPolling = startMessagePolling(refresh, ingressInterval, {
      immediate: true, backgroundInterval: receptionCadence(ingressInterval),
    });
    if (halted) stopPolling();
    return () => {
      halted = true;
      stopPolling();
    };
  }, [
    ingressConfirmationSessionKey,
    ingressConfirmationPendingKey,
    hashi.active_connection,
    verifiedRouteGeneration,
    refreshMode,
    telegramActiveId,
  ]);

  useEffect(() => {
    // Agent state is populated just before the connection identity commits.
    // Starting the preview worker in that intermediate render duplicates the
    // one startup cache read and can compete with the first transcript paint.
    if (!transcriptAgentIdsKey || !hashi.active_connection || activeHashiInactive) return undefined;
    let inFlight = false;
    let cancelled = false;
    let pending = false;
    const generation = runtimeGeneration.current;
    const mode = normalizeRefreshMode(refreshMode);
    const syncConversationPreviews = async () => {
      if (inFlight || cancelled || connectionSelectingRef.current) return;
      inFlight = true;
      const requestScope = captureConversationPreviewRequest();
      try {
        const payload = await fetchBackgroundJson(`/api/conversation-previews?mode=${encodeURIComponent(mode)}`);
        const currentView = !cancelled && generation === runtimeGeneration.current
          && !connectionSelectingRef.current;
        commitConversationPreviewPayload(requestScope, payload, { updateVisible: currentView });
        if (currentView) {
          pending = Number(payload.refresh?.pending || 0) > 0
            || payload.refresh?.refreshing === true;
        }
      } catch (_error) {
        if (!cancelled && generation === runtimeGeneration.current) pending = false;
      } finally {
        inFlight = false;
      }
    };
    const wake = () => { void syncConversationPreviews(); };
    conversationPreviewPollNowRef.current = wake;
    const steadyInterval = refreshModeConversationPreviewInterval(mode, { sseConnected });
    const startupRequestAlreadyIssued = startupPreviewRequestRef.current === hashi.active_connection;
    if (startupRequestAlreadyIssued) startupPreviewRequestRef.current = null;
    if (steadyInterval === null) {
      if (conversationPollingPausedRef.current) {
        void backgroundFetch('/api/conversation-previews/cancel', { method: 'POST' })
          .then(response => response.arrayBuffer()).catch(() => {});
      } else if (!startupRequestAlreadyIssued) {
        wake();
      }
      return () => {
        cancelled = true;
        if (conversationPreviewPollNowRef.current === wake) conversationPreviewPollNowRef.current = null;
      };
    }
    const previewInterval = () => (
      pending
        ? refreshModeConversationPreviewPendingInterval(mode, { sseConnected })
        : steadyInterval
    );
    const stop = startMessagePolling(syncConversationPreviews, previewInterval, {
      immediate: !startupRequestAlreadyIssued, backgroundInterval: receptionCadence(previewInterval),
    });
    return () => {
      cancelled = true;
      if (conversationPreviewPollNowRef.current === wake) conversationPreviewPollNowRef.current = null;
      stop();
    };
  }, [refreshMode, transcriptAgentIdsKey, hashi.active_connection,
    hashi.authorization_namespace, hashi.authenticated_instance_id,
    activeHashiInactive, sseConnected]);

  useEffect(() => {
    let inFlight = false;
    let unavailable = false;
    let cancelled = false;
    const refreshRuntime = async () => {
      // Initial/explicit loads own the authoritative roster and warm-cache
      // restore. A faster status poll must not supersede that load and turn a
      // page refresh into a second cold transcript request.
      if (inFlight || refreshInFlight.current || conversationPollingPausedRef.current
          || connectionSelectingRef.current || documentIsHidden()) return;
      const generation = runtimeGeneration.current;
      inFlight = true;
      try {
        const [cfg, sys, sess] = await Promise.all([
          fetchBackgroundJson('/api/runtime-summary'),
          fetchBackgroundJson('/api/system'),
          fetchBackgroundJson('/api/sessions'),
        ]);
        if (cancelled || generation !== runtimeGeneration.current || connectionSelectingRef.current) return;
        const connection = cfg.hashi?.active_connection || 'default';
        const endpoint = cfg.hashi?.connections?.find(item => item.id === connection)?.remote_url || '';
        const sameRoute = activeConnectionRef.current === connection
          && (activeEndpointRef.current === null || activeEndpointRef.current === endpoint);
        const incomingIdentity=connectionViewIdentity(
          cfg.hashi,
          sameRoute ? viewIdentityRef.current : null,
        );
        if (activeConnectionRef.current !== null && (activeConnectionRef.current !== connection
            || (activeEndpointRef.current !== null && activeEndpointRef.current !== endpoint)
            || connectionIdentityChanged(viewIdentityRef.current,incomingIdentity))) {
          // Another Workbench window may have selected a different backend.
          runtimeGeneration.current += 1;
          conversationPreviewNavigationEpoch.current += 1;
          refreshSequence.current += 1;
          refreshInFlight.current = false;
          pollOffsets.current = {};
          messageCursors.current = {};
          transcriptFailureCounts.current = {};
          transcriptNextPollAt.current = {};
          transcriptSnapshotRequired.current = {};
          transcriptDiscoveryPending.current = {};
          activityMissingCounts.current = {};
          pendingVoiceSpeech.current.clear();
          commandLoadInFlight.current.clear();
          commandLoaded.current.clear();
          commandCatalogues.current.clear();
          commandAvailability.current.clear();
          stateMapRef.current = {};
          setStateMap({});
          activeConnectionRef.current = connection;
          activeEndpointRef.current = endpoint;
          viewIdentityRef.current=incomingIdentity;
          await loadAgents(false);
          return;
        }
        const summaries = cfg.agents || [];
        const currentIds = new Set(agentsRef.current.map((agent) => agent.id));
        if (summaries.length !== currentIds.size
            || summaries.some((agent) => !currentIds.has(agent.id))) {
          await loadAgents(false);
          return;
        }
        hydrateRuntimeAgents(summaries);
        if (typeof cfg.internet_reachable === 'boolean') {
          setInternetReachable(cfg.internet_reachable);
        }
        if (typeof cfg.hub_managed === 'boolean') {
          setHubManaged(cfg.hub_managed);
        }
        if ('hub_portal_url' in cfg) {
          setHubPortalUrl(cfg.hub_portal_url || null);
        } else if (cfg.hub_managed === false) {
          setHubPortalUrl(null);
        }
        setSystem(previous => retainEqualJson(previous, sys));
        setSessions(previous => retainEqualJson(previous, sess.sessions || {}));
        setHashi((previous) => {
          const next = cfg.hashi || {
            mode: cfg.bridgeMode || 'offline',
            active_connection: null,
            shared_token_configured: false,
            connections: [],
          };
          // The lightweight runtime summary may omit the verified identity
          // fields supplied by /api/config. Do not erase them: that would
          // restart instance-scoped workers and briefly weaken cache identity.
          return retainEqualJson(previous, {
            ...next,
            authorization_namespace: next.authorization_namespace
              ?? previous.authorization_namespace,
            authenticated_instance_id: next.authenticated_instance_id
              ?? previous.authenticated_instance_id,
          });
        });
        if (unavailable) reportRuntimeEvent('status_poll_recovered');
        unavailable = false;
      } catch (error) {
        if (!unavailable) {
          reportRuntimeEvent('status_poll_unavailable', {
            exception_type: exceptionType(error),
          });
        }
        unavailable = true;
      } finally {
        inFlight = false;
      }
    };
    refreshRuntimeNowRef.current = refreshRuntime;
    const stop = startVisiblePolling(refreshRuntime, refreshModeRuntimePollInterval(refreshMode));
    return () => {
      cancelled = true;
      refreshRuntimeNowRef.current = null;
      stop();
    };
  }, [refreshMode]);

  useEffect(() => {
    const doc = globalThis.document;
    if (!doc?.addEventListener) return undefined;
    let hiddenAt = doc.visibilityState === 'hidden' ? Date.now() : 0;
    const wake = (reason, extra = {}) => {
      const hiddenMs = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      emitDebugUiEvent('lifecycle.foreground_resume', {
        reason,
        hidden_duration_ms: hiddenMs,
        ...extra,
      });
      // One ordered reconciliation: runtime/session truth first, then the
      // existing transcript/activity/answer/preview pollers catch up from
      // their own cursors. In-flight/generation fences stay inside those
      // existing owners; this path adds no coordinator.
      void (async () => {
        try { await refreshRuntimeNowRef.current?.(); } catch { /* keep waking */ }
        // A foreground wake redraws the conversation on screen; it does not
        // sweep every background Agent before that read can happen.
        wakePresentedNowRef.current?.();
      })();
    };
    const onVisibility = () => {
      if (doc.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      if (!hiddenAt) return;
      wake('visibilitychange');
    };
    const onPageShow = (event) => {
      if (event?.persisted || hiddenAt) wake('pageshow', { persisted: event?.persisted === true });
    };
    const onOnline = () => wake('online');
    doc.addEventListener('visibilitychange', onVisibility);
    globalThis.addEventListener?.('pageshow', onPageShow);
    globalThis.addEventListener?.('online', onOnline);
    return () => {
      doc.removeEventListener('visibilitychange', onVisibility);
      globalThis.removeEventListener?.('pageshow', onPageShow);
      globalThis.removeEventListener?.('online', onOnline);
    };
  }, []);

  useEffect(() => {
    const transcriptAgentIds = transcriptAgentIdsKey
      ? transcriptAgentIdsKey.split('\u0000')
      : [];
    if (!transcriptAgentIds.length || activeHashiInactive) return undefined;
    let inFlight = false;
    const transcriptAbort = new AbortController();
    let unavailable = false;
    let cancelled = false;
    let rerunRequested = false;
    const retryAfter = {};
    const pollTranscripts = async () => {
      if (inFlight) {
        rerunRequested = true;
        return;
      }
      if (cancelled || refreshInFlight.current || connectionSelectingRef.current) return;
      rerunRequested = false;
      const generation = runtimeGeneration.current;
      const sequence = refreshSequence.current;
      const batch = createBackgroundReadBatch(transcriptAbort.signal);
      const scopeIsCurrent = () => !cancelled && generation === runtimeGeneration.current
        && sequence === refreshSequence.current && !refreshInFlight.current && !connectionSelectingRef.current;
      const isCurrent = () => scopeIsCurrent() && !batch.signal.aborted;
      inFlight = true;
      try {
        let failedCount = 0;
        const conversations = allConversationStates()
          .filter(([agentId]) => transcriptAgentIds.includes(agentId))
          // Waking up has to redraw the conversation on screen first: a phone
          // holds two sockets, and a background Agent's sweep can spend both
          // before the focused conversation is read.
          .sort(([leftId], [rightId]) => {
            const presented = presentedAgentIdsRef.current;
            const rank = id => Number(presented?.has(id)) + Number(id === telegramActiveIdRef.current);
            return rank(rightId) - rank(leftId);
          });
        await mapWithConcurrency(
          conversations,
          conversationPollingPausedRef.current ? 1 : BACKGROUND_POLL_CONCURRENCY,
          async ([agentId, initial]) => {
          if (!isCurrent()) return;
          const pollKey = conversationPollKey(agentId, initial);
          const now = Date.now();
          const snapshotRequired = transcriptSnapshotRequired.current[pollKey] === true;
          const discovered = transcriptDiscoveryPending.current[pollKey] === true;
          // Desktop presentation reserves sockets; only a changed preview may
          // request a bounded catch-up, never a quiet full-transcript sweep.
          if (conversationPollingPausedRef.current && !discovered) return;
          if (now < (retryAfter[pollKey] || 0)
              || (!snapshotRequired && !discovered && now < (transcriptNextPollAt.current[pollKey] || 0))) return;
          const agent = agentsRef.current.find(item => item.id === agentId);
          const focused = presentedAgentIdsRef.current
            ? presentedAgentIdsRef.current.has(agentId) : agentId === telegramActiveIdRef.current;
          const working = initial.isTyping === true || (!initial.sessionId && agent?.is_generating === true);
          if (!focused && !working && !snapshotRequired && !discovered
              && (!initial.hasTranscriptSnapshot || !refreshModeBackgroundTranscriptEnabled(refreshMode))) return;
          if (shouldDeferNonSelectedTranscript({
            sessionId: initial.sessionId,
            selectedSessionId: selectedSession(agentId),
            working,
            snapshotRequired: snapshotRequired || discovered,
          })) return;
          // Receipt and cursor advancement are independent of page visibility.
          const offset = transcriptOffset(pollOffsets.current[pollKey]);
          const messageCursor = messageCursors.current[pollKey];
          let snapshot = transcriptSnapshotRequired.current[pollKey] === true
            || initial.warmReconciliationPending || !initial.hasTranscriptSnapshot
            || !Object.hasOwn(pollOffsets.current, pollKey);
          try {
            let response = await fetchBackgroundJson(snapshot
              ? `/api/transcript/${encodeURIComponent(agentId)}?limit=${INITIAL_TRANSCRIPT_LIMIT}${initial.sessionId ? `&session_id=${encodeURIComponent(initial.sessionId)}` : ""}`
              : `/api/transcript/${encodeURIComponent(agentId)}/poll?offset=${offset}`
                + (initial.sessionId ? `&session_id=${encodeURIComponent(initial.sessionId)}` : '')
                + (Number.isSafeInteger(messageCursor) && messageCursor >= 0
                  ? `&message_cursor=${messageCursor}` : ''), { signal: batch.signal });
            if (!isCurrent()) return;
            let incomingMessages = decodeTranscript(response);
            let nextOffset = transcriptOffset(response.offset, offset);
            if (!snapshot && transcriptDeltaNeedsSnapshot(response, initial, offset, messageCursor)) {
              // A rotated/reset transcript needs an authoritative new snapshot,
              // not a mixture of messages from the previous cursor generation.
              response = await fetchBackgroundJson(`/api/transcript/${encodeURIComponent(agentId)}?limit=${INITIAL_TRANSCRIPT_LIMIT}${initial.sessionId ? `&session_id=${encodeURIComponent(initial.sessionId)}` : ""}`, { signal: batch.signal });
              if (!isCurrent()) return;
              incomingMessages = decodeTranscript(response);
              nextOffset = transcriptOffset(response.offset);
              snapshot = true;
            }
            const responseScope = transcriptScope(response);
            const receivedKey = conversationPollKey(agentId, {
              sessionId: responseScope.sessionId || initial.sessionId,
              contextGeneration: responseScope.contextGeneration ?? initial.contextGeneration,
            });
            if (receivedKey !== pollKey) {
              delete pollOffsets.current[pollKey];
              delete messageCursors.current[pollKey];
              delete transcriptNextPollAt.current[pollKey];
              delete transcriptEmptyCounts.current[pollKey];
            }
            pollOffsets.current[receivedKey] = nextOffset;
            if (Number.isSafeInteger(response.message_cursor) && response.message_cursor >= 0) {
              messageCursors.current[receivedKey] = response.message_cursor;
            } else if (snapshot) {
              delete messageCursors.current[receivedKey];
            }
            delete retryAfter[pollKey];
            delete transcriptFailureCounts.current[pollKey];
            delete transcriptDiscoveryPending.current[pollKey];
            delete transcriptDiscoveryPending.current[receivedKey];
            if (snapshot) {
              delete transcriptSnapshotRequired.current[pollKey];
              delete transcriptSnapshotRequired.current[receivedKey];
            }
            transcriptEmptyCounts.current[receivedKey] = working || incomingMessages.length || snapshot
              ? 0 : (transcriptEmptyCounts.current[receivedKey] || 0) + 1;
            transcriptNextPollAt.current[receivedKey] = Date.now() + (working || incomingMessages.length
              ? transcriptPollInterval({ focused, working, mode: refreshMode })
              : refreshModeIdleTranscriptInterval(refreshMode, {
                focused,
                emptyCount: transcriptEmptyCounts.current[receivedKey],
                sseConnected,
              }));

            (initial.sessionId ? update => setConversationState(agentId,initial.sessionId,update) : setStateMap)( (previous) => {
              if (!scopeIsCurrent()) return previous;
              const current = previous[agentId] || { messages: [] };
              const incomingRequestFingerprint = requestSnapshotFingerprint(response);
              if (!snapshot && !incomingMessages.length && current.hasTranscriptSnapshot
                  && current.historyStatus === 'ready' && !current.historyFailure
                  && nextOffset === current.historyOffset
                  && incomingRequestFingerprint !== null
                  && incomingRequestFingerprint === current.requestSnapshotFingerprint
                  && (!response.session_id || response.session_id === current.sessionId)
                  && (response.context_generation == null || response.context_generation === current.contextGeneration)
                  && (!response.transcript_generation || response.transcript_generation === current.transcriptGeneration)) {
                return previous;
              }
              const next = snapshot
                ? applyTranscriptSnapshot(current, { status: 'ready', messages: incomingMessages, offset: transcriptOffset(response.offset, null), ...transcriptScope(response), payload: response }, initial.messages)
                : { ...current, messages: mergeTranscriptMessages(current.messages || [], incomingMessages),
                  historyStatus: 'ready', hasTranscriptSnapshot: true,
                  ...(current.historyFailure ? { historyFailure: null } : {}), historyOffset: transcriptOffset(response.offset, current.historyOffset ?? null),
                  olderHistoryComplete: current.olderHistoryComplete ?? false, olderHistoryStatus: current.olderHistoryStatus ?? 'idle' };
              return {
                ...previous,
                [agentId]: traceReceptionState(reconcileFrontendAnswerFinals({
                  ...reconcileTranscriptRequests(next, response, { liveDiscovery: working }),
                }), response, 'transcript'),
              };
            });
          } catch (_error) {
            if (batch.cancelExpired(_error) || !isCurrent()) return;
            failedCount += 1;
            const missingAgent = httpStatus(_error) === 404;
            retryAfter[pollKey] = Date.now() + (missingAgent ? 60_000 : 5000);
            if (missingAgent && Date.now() - lastMissingAgentRefresh.current >= 30_000) {
              lastMissingAgentRefresh.current = Date.now();
              void loadAgents(false).catch(() => {});
            }
            const failureCount = (transcriptFailureCounts.current[pollKey] || 0) + 1;
            transcriptFailureCounts.current[pollKey] = failureCount;
            if (shouldExposeTranscriptFailure(failureCount)) {
              (initial.sessionId ? update => setConversationState(agentId,initial.sessionId,update) : setStateMap)( (previous) => isCurrent() ? {
                ...previous, [agentId]: transcriptLoadError(previous[agentId], _error),
              } : previous);
            }
          }
          },
        );
        if (!isCurrent()) return;
        if (failedCount > 0) {
          if (!unavailable) reportRuntimeEvent('transcript_poll_unavailable', {
            failed_count: failedCount, agent_count: transcriptAgentIds.length,
          });
          unavailable = true;
        } else if (!Object.keys(retryAfter).length) {
          if (unavailable) reportRuntimeEvent('transcript_poll_recovered');
          unavailable = false;
        }
      } finally {
        batch.close();
        inFlight = false;
        if (rerunRequested && !cancelled) {
          rerunRequested = false;
          Promise.resolve().then(() => pollTranscripts());
        }
      }
    };
    const wake = () => { void pollTranscripts(); };
    transcriptPollNowRef.current = wake;
    const transcriptInterval = refreshModeTranscriptSchedulerInterval(refreshMode, { sseConnected });
    const stop = startMessagePolling((resumed) => {
      if (resumed) wakePresentedTranscriptPolling();
      return pollTranscripts();
    }, transcriptInterval, { label: 'transcript', backgroundInterval: receptionCadence(transcriptInterval) });
    return () => {
      cancelled = true;
      transcriptAbort.abort();
      if (transcriptPollNowRef.current === wake) transcriptPollNowRef.current = null;
      stop();
    };
  }, [refreshMode, transcriptAgentIdsKey, activeHashiInactive, sseConnected]);

  useEffect(() => {
    if (!activityCatchUpNeeded || activeHashiInactive) return undefined;
    const activityAbort = new AbortController();
    let inFlight = false, cancelled = false, pendingWake = false;
    const retryAfter = {};
    const emptyPollCounts = {};
    const emptyNextPollAt = {};
    const pollRequestActivity = async () => {
      if (inFlight || cancelled || !foregroundHydrationReadyRef.current
          || conversationPollingPausedRef.current || connectionSelectingRef.current) return;
      const generation = runtimeGeneration.current;
      let batch = null;
      const scopeIsCurrent = () => !cancelled && generation === runtimeGeneration.current && !connectionSelectingRef.current;
      const isCurrent = () => scopeIsCurrent() && !batch?.signal.aborted;
      const focusedAgentId = telegramActiveIdRef.current;
      const requests = selectPollBatch(
        allConversationStates().flatMap(([agentId, state]) =>
          requestsToPoll(state, {
            includeHistorical: stateMapRef.current[agentId]?.sessionId === state.sessionId
              && stateMapRef.current[agentId]?.contextGeneration === state.contextGeneration,
          }).map(request => ({ agentId, state, request,
            priority: (agentId === focusedAgentId ? 4 : 0)
              + (request.requestId === state.activeRequestId ? 2 : 0)
              + (state.isTyping || agentsRef.current.find(agent => agent.id === agentId)?.is_generating ? 1 : 0),
          }))),
        {
          batchSize: REQUEST_ACTIVITY_BATCH_SIZE,
          // F87: skip backing-off/not-yet-due requests BEFORE the batch cap,
          // so the 12 slots always go to pollable work.
          isDue: ({ agentId, request }) => {
            const key = `${agentId}:${request.requestId}`;
            return Date.now() >= (retryAfter[key] || 0)
              && Date.now() >= (emptyNextPollAt[key] || 0);
          },
          priority: (item) => item.priority,
        },
      );
      if (!requests.length) return;
      batch = createBackgroundReadBatch(activityAbort.signal);
      inFlight = true;
      let continueImmediately = false;
      try {
        await mapWithConcurrency(requests, BACKGROUND_POLL_CONCURRENCY, async ({ agentId, state, request }) => {
          if (!isCurrent()) return;
          const requestId = request.requestId;
          const key = `${agentId}:${requestId}`;
          if (Date.now() < (retryAfter[key] || 0) || Date.now() < (emptyNextPollAt[key] || 0)) return;
          const focused = agentId === focusedAgentId;
          const working = stateMapRef.current[agentId]?.isTyping === true
            || agentsRef.current.find(agent => agent.id === agentId)?.is_generating === true;
          const recordFailure = (status = 0) => {
            if (!isCurrent()) return;
            // A 404 for this request id fails for good, so the plan stops
            // asking (see activityFailurePlan) instead of retrying it forever.
            const plan = activityFailurePlan(status, activityMissingCounts.current[key]);
            activityMissingCounts.current[key] = plan.misses;
            retryAfter[key] = Date.now() + plan.retryAfterMs;
            if (!plan.warn) return;
            setConversationState(agentId,state.sessionId,previous => {
              if (!isCurrent()) return previous;
              const state = previous[agentId];
              const record = state?.requestPresentations?.[requestId];
              if (!record) return previous;
              return { ...previous, [agentId]: { ...state, unreadReplayGap: 'activity_unavailable',
                requestPresentations: { ...state.requestPresentations, [requestId]: { ...record,
                  projectionUnavailable: true, activityUnavailable: plan.unavailable } } } };
            });
          };
          try {
            let afterSequence = Number(request.sequence) || 0;
            for (let page = 0; page < REQUEST_ACTIVITY_CATCH_UP_PAGES; page += 1) {
            if (!isCurrent()) return;
            const response = await backgroundFetch(`/api/agents/${encodeURIComponent(agentId)}/requests/${encodeURIComponent(requestId)}/activity?after_sequence=${afterSequence}&limit=256`, { cache: 'no-store', signal: batch.signal });
            if (!isCurrent()) return;
            // The proxy keeps the upstream status and content type, so a missing
            // request answers with an HTML body. Read the status first: a JSON
            // parse error here would swallow the 404 and retry it forever.
            if (!response.ok) {
              // Missing registration is not evidence that execution stopped.
              recordFailure(response.status);
              return;
            }
            const payload = await response.json();
            if (!isCurrent()) return;
            if (payload?.ok !== true) {
              recordFailure(response.status);
              return;
            }
            if (payload.agent_id && payload.agent_id !== agentId) return;
            delete activityMissingCounts.current[key];
            delete retryAfter[key];
            const hasEvents = Array.isArray(payload.events) && payload.events.length > 0;
            if (hasEvents || payload.terminal === true) {
              delete emptyPollCounts[key];
              delete emptyNextPollAt[key];
            } else {
              const emptyCount = (emptyPollCounts[key] || 0) + 1;
              emptyPollCounts[key] = emptyCount;
              emptyNextPollAt[key] = Date.now() + refreshModeActivityDelay(emptyCount, refreshMode, { focused, working });
            }
            setConversationState(agentId,state.sessionId,previous => {
              if (!scopeIsCurrent() || !previous[agentId]) return previous;
              const next = applyActivityPayload(previous[agentId], requestId, payload);
              if (activityRequiresTranscriptSnapshot(previous[agentId], next, requestId)) {
                const key = conversationPollKey(agentId, state);
                transcriptSnapshotRequired.current[key] = true;
                delete transcriptNextPollAt.current[key];
              }
              return next === previous[agentId] ? previous : {
                ...previous, [agentId]: traceReceptionState(next, payload, 'request_activity'),
              };
            });
            const lastSequence = hasEvents ? payload.events.reduce(
              (latest, event) => Math.max(latest, Number(event?.sequence) || 0),
              afterSequence,
            ) : afterSequence;
            const hasAnotherPage = payload.has_more === true
              || (payload.events?.length >= 256 && lastSequence > afterSequence);
            if (!hasAnotherPage) break;
            afterSequence = lastSequence;
            if (page === REQUEST_ACTIVITY_CATCH_UP_PAGES - 1) continueImmediately = true;
            }
          } catch (_error) {
            if (batch.cancelExpired(_error) || !isCurrent()) return;
            recordFailure();
          }
        });
      } finally {
        batch.close();
        inFlight = false;
        // A notification that arrived while this batch was in flight is
        // coalesced into one more read once the batch settles: the snapshot
        // this read returned may predate that event, so the wake is kept
        // instead of dropped.
        const wake = pendingWake && !cancelled && !activityAbort.signal.aborted;
        if (wake) {
          pendingWake = false;
          for (const key of Object.keys(emptyNextPollAt)) delete emptyNextPollAt[key];
        }
        if ((continueImmediately || wake) && !cancelled && !batch.signal.aborted) {
          setTimeout(() => { void pollRequestActivity(); }, 0);
        }
      }
    };
    activityPollNowRef.current = () => {
      if (cancelled) return;
      for (const key of Object.keys(emptyNextPollAt)) delete emptyNextPollAt[key];
      if (inFlight) { pendingWake = true; return; }
      void pollRequestActivity();
    };
    // A live Run arms the periodic scheduler. A finished Run that still owes
    // its last activity read is woken by the notification handler
    // (activityPollNowRef) instead, so an idle conversation schedules no timer
    // at all while the read itself stays reachable.
    const activityInterval = refreshModeActivitySchedulerInterval(refreshMode, { sseConnected });
    const stop = activityPollingNeeded
      ? startMessagePolling((resumed) => {
        if (resumed) for (const key of Object.keys(emptyNextPollAt)) delete emptyNextPollAt[key];
        return pollRequestActivity();
      }, activityInterval, {
        immediate: true, label: 'request_activity', backgroundInterval: receptionCadence(activityInterval),
      })
      : () => {};
    return () => {
      cancelled = true;
      activityAbort.abort();
      activityPollNowRef.current = null;
      stop();
    };
  }, [refreshMode, activityCatchUpNeeded, activityPollingNeeded, requestPollingScope, activeHashiInactive, sseConnected]);

  useEffect(() => {
    if (!answerPollingNeeded || activeHashiInactive) return undefined;
    const answerAbort = new AbortController();
    let inFlight = false;
    let cancelled = false;
    const retryAfter = {};
    const failureCounts = {};
    const emptyCounts = {};
    const nextPollAt = {};
    const requestPhases = {};
    const pollFrontendAnswers = async () => {
      if (inFlight || cancelled || !foregroundHydrationReadyRef.current
          || conversationPollingPausedRef.current || connectionSelectingRef.current) return;
      const generation = runtimeGeneration.current;
      let batch = null;
      const scopeIsCurrent = () => !cancelled
        && generation === runtimeGeneration.current
        && !connectionSelectingRef.current;
      const isCurrent = () => scopeIsCurrent() && !batch?.signal.aborted;
      const feeds = allConversationStates()
        .flatMap(([agentId, state]) => frontendAnswerFeedsToPoll(state)
          .map(request => ({ agentId, state, request })));
      // F87: the phase-change wake-up must run BEFORE eligibility filtering, so
      // a request whose phase changed is not filtered out for a cycle by a
      // stale delay from its previous phase. The retry backoff is untouched.
      for (const { agentId, request } of feeds) {
        const key = `${agentId}:${request.requestId}`;
        const phase = `${request.phase}:${Boolean(request.executionTerminal)}`;
        if (requestPhases[key] !== phase) {
          requestPhases[key] = phase;
          delete nextPollAt[key];
          delete emptyCounts[key];
        }
      }
      const requests = selectPollBatch(feeds, {
        batchSize: REQUEST_ACTIVITY_BATCH_SIZE,
        // F87 (answers stream): skip backing-off/not-yet-due requests BEFORE
        // the batch cap so slots are never wasted.
        isDue: ({ agentId, request }) => {
          const key = `${agentId}:${request.requestId}`;
          return Date.now() >= (retryAfter[key] || 0)
            && Date.now() >= (nextPollAt[key] || 0);
        },
      });
      if (!requests.length) return;
      batch = createBackgroundReadBatch(answerAbort.signal);
      inFlight = true;
      try {
        await mapWithConcurrency(requests, BACKGROUND_POLL_CONCURRENCY, async ({ agentId, state, request }) => {
          if (!isCurrent()) return;
          const key = `${agentId}:${request.requestId}`;
          const phase = `${request.phase}:${Boolean(request.executionTerminal)}`;
          if (requestPhases[key] !== phase) {
            requestPhases[key] = phase;
            delete nextPollAt[key];
            delete emptyCounts[key];
          }
          if (Date.now() < (retryAfter[key] || 0) || Date.now() < (nextPollAt[key] || 0)) return;
          const cursors = frontendAnswerFeedCursor(state, request.requestId);
          const query = new URLSearchParams({
            request_id: request.requestId,
            run_id: request.runId,
            after_durable_sequence: String(cursors.durableSequence),
            after_ephemeral_sequence: String(cursors.ephemeralSequence),
            limit: '128',
          });
          if (cursors.ephemeralEpoch !== null) {
            query.set('ephemeral_epoch', String(cursors.ephemeralEpoch));
          }
          try {
            if (!isCurrent()) return;
            const response = await backgroundFetch(
              `/api/frontend/sessions/${encodeURIComponent(request.sessionId)}/feed?${query}`,
              { cache: 'no-store', signal: batch.signal },
            );
            const payload = await response.json();
            if (!isCurrent()) return;
            if (!response.ok || payload?.ok !== true) throw new Error(`HTTP_${response.status}`);
            delete failureCounts[key];
            delete retryAfter[key];
            const progressed = payload.durable_events?.length > 0 || payload.ephemeral_events?.length > 0
              || Number(payload.durable_watermark) > cursors.durableSequence
              || Number(payload.ephemeral_watermark) > cursors.ephemeralSequence
              || payload.has_more === true;
            emptyCounts[key] = progressed ? 0 : (emptyCounts[key] || 0) + 1;
            nextPollAt[key] = progressed ? 0
              : Date.now() + refreshModeAnswerEmptyDelay(emptyCounts[key], refreshMode);
            setConversationState(agentId,state.sessionId,(previous) => {
              if (!scopeIsCurrent() || !previous[agentId]) return previous;
              const next = applyFrontendAnswerFeed(
                previous[agentId],
                request.requestId,
                payload,
              );
              return next === previous[agentId]
                ? previous : { ...previous, [agentId]: traceReceptionState(next, payload, 'frontend_answer') };
            });
          } catch (_error) {
            if (batch.cancelExpired(_error) || !isCurrent()) return;
            const failures = (failureCounts[key] || 0) + 1;
            failureCounts[key] = failures;
            retryAfter[key] = Date.now() + requestActivityRetryDelay(failures);
          }
        });
      } finally {
        batch.close();
        inFlight = false;
      }
    };
    const wakeAnswers = () => {
      for (const key of Object.keys(nextPollAt)) delete nextPollAt[key];
      for (const key of Object.keys(emptyCounts)) delete emptyCounts[key];
      void pollFrontendAnswers();
    };
    answerPollNowRef.current = wakeAnswers;
    const answerInterval = refreshModeAnswerSchedulerInterval(refreshMode, { sseConnected });
    const stop = startMessagePolling((resumed) => {
      if (resumed) {
        for (const key of Object.keys(nextPollAt)) delete nextPollAt[key];
        for (const key of Object.keys(emptyCounts)) delete emptyCounts[key];
      }
      return pollFrontendAnswers();
    }, answerInterval, {
      immediate: true, label: 'frontend_answer', backgroundInterval: receptionCadence(answerInterval),
    });
    return () => {
      cancelled = true;
      answerAbort.abort();
      if (answerPollNowRef.current === wakeAnswers) answerPollNowRef.current = null;
      stop();
    };
  }, [refreshMode, answerPollingNeeded, requestPollingScope, activeHashiInactive, sseConnected]);

  useEffect(() => {
    if (!agents.length) return;
    const activeIds = new Set(agents.filter(isAgentActive).map((agent) => agent.id));
    setSelected((current) => {
      const next = current.filter((id) => activeIds.has(id));
      return next.length === current.length ? current : next;
    });
  }, [agents]);

  useEffect(() => {
    const unavailableIds = agents.filter((agent) => !isAgentActive(agent)).map((agent) => agent.id);
    if (!unavailableIds.length) return;
    setStateMap((previous) => {
      let next = previous;
      for (const id of unavailableIds) {
        if (previous[id] && previous[id].historyStatus !== 'inactive') {
          if (next === previous) next = { ...previous };
          next[id] = { ...previous[id], historyStatus: 'inactive' };
        }
      }
      return next;
    });
  }, [agents]);

  useEffect(() => {
    setPanelOrder((currentOrder) => {
      const filtered = currentOrder.filter(id => selected.includes(id));
      const newIds = selected.filter(id => !filtered.includes(id));
      return [...filtered, ...newIds];
    });
  }, [selected]);

  const selectedAgents = useMemo(() => {
    return selectAgentRecords(agents, selected, panelOrder);
  }, [agents, selected, panelOrder]);

  function prepareOutgoingMessage(agent, displayText, pendingAttachments = []) {
    const agentId = typeof agent === 'string' ? agent : agent?.id;
    const text = typeof displayText === 'string' ? displayText : '';
    if (!agentId || (!text && !pendingAttachments.length) || isLocalSayCommand(text)) return null;
    const scope = stateMapRef.current[agentId] || {};
    const optimisticMessage = { ...makeOptimisticMessage(text),
      ...(pendingAttachments.length ? { attachments: pendingAttachments } : {}),
      sessionId: scope.sessionId || null, contextGeneration: scope.contextGeneration ?? null, namespace:viewNamespace() };
    // This timestamp and identity belong to the user's original Send action.
    // Retries and the connection-grace queue must reuse them unchanged.
    optimisticMessage.originatedAt = optimisticMessage.timestamp;
    optimisticMessage.sourceMessageId = optimisticMessage.optimisticId;
    setStateMap((previous) => {
      const current = previous[agentId] || { messages: [] };
      return {
        ...previous,
        [agentId]: {
          ...current,
          messages: [...(current.messages || []), optimisticMessage],
        },
      };
    });
    return optimisticMessage;
  }

  function discardPreparedMessage(agent, message) {
    const agentId = typeof agent === 'string' ? agent : agent?.id;
    const optimisticId = message?.optimisticId;
    if (!agentId || !optimisticId) return;
    setConversationState(agentId,message.sessionId,(previous) => {
      const current = previous[agentId];
      if (!current?.messages?.some((item) => item.optimisticId === optimisticId)) return previous;
      return {
        ...previous,
        [agentId]: {
          ...current,
          messages: current.messages.filter((item) => item.optimisticId !== optimisticId),
        },
      };
    }, message.namespace || viewNamespace());
  }

  function markPreparedMessageFailed(agent, message, error = null) {
    const agentId = typeof agent === 'string' ? agent : agent?.id;
    const optimisticId = message?.optimisticId;
    if (!agentId || !optimisticId) return;
    const deliveryError = chatSendErrorSnapshot(error);
    setConversationState(agentId,message.sessionId,(previous) => {
      const current = previous[agentId];
      if (!current?.messages?.some((item) => item.optimisticId === optimisticId)) return previous;
      return {
        ...previous,
        [agentId]: {
          ...current,
          messages: current.messages.map((item) => item.optimisticId === optimisticId
            ? {
              ...item,
              deliveryState: 'failed',
              ...(deliveryError ? { deliveryError } : {}),
            }
            : item),
        },
      };
    }, message.namespace || viewNamespace());
  }

  function markPreparedMessageAccepted(agent, message, requestId = null) {
    const agentId = typeof agent === 'string' ? agent : agent?.id;
    const optimisticId = message?.optimisticId;
    if (!agentId || !optimisticId) return;
    setConversationState(agentId,message.sessionId,(previous) => {
      const current = previous[agentId];
      if (!current?.messages?.some((item) => item.optimisticId === optimisticId)) return previous;
      return {
        ...previous,
        [agentId]: {
          ...current,
          messages: current.messages.map((item) => item.optimisticId === optimisticId
            ? { ...item, deliveryState: 'accepted', ...(requestId ? { requestId } : {}) }
            : item),
        },
      };
    }, message.namespace || viewNamespace());
  }

  function markPreparedMessageAwaitingConfirmation(agent, message, confirmation) {
    const agentId = typeof agent === 'string' ? agent : agent?.id;
    const optimisticId = message?.optimisticId;
    if (!agentId || !optimisticId || !confirmation?.id) return;
    setConversationState(agentId, message.sessionId, (previous) => {
      const current = previous[agentId];
      if (!current?.messages?.some(item => item.optimisticId === optimisticId)) return previous;
      return { ...previous, [agentId]: { ...current,
        messages:current.messages.map(item => item.optimisticId === optimisticId
          ? { ...item, deliveryState:'awaiting_confirmation', confirmationId:confirmation.id }
          : item),
        ingressConfirmations:mergeIngressConfirmations(current.ingressConfirmations, [confirmation]),
      } };
    }, message.namespace || viewNamespace());
  }

  function markPreparedMessageWithIngressConfirmation(agent, message, confirmation) {
    markPreparedMessageAwaitingConfirmation(agent, message, confirmation);
    if (confirmation?.state !== 'awaiting_confirmation') {
      const agentId = typeof agent === 'string' ? agent : agent?.id;
      const sessionId = message?.sessionId || confirmation?.sessionId;
      if (agentId && sessionId) {
        applyIngressConfirmations(agentId, sessionId, [confirmation], message?.namespace || viewNamespace());
      }
    }
  }

  useEffect(() => {
    if (!agents.length) {
      setTelegramActiveId(null);
      return;
    }
    if (!telegramActiveId || !agents.some((agent) => agent.id === telegramActiveId)) {
      const preferredAgent = selectedAgents[0] || agents[0];
      if (preferredAgent) {
        if (layout === 'simple') setTransientTelegramActiveId(preferredAgent.id);
        else setTelegramActiveId(preferredAgent.id);
      }
    }
  }, [agents, layout, selectedAgents, setTransientTelegramActiveId, telegramActiveId]);

  async function sendMessage(agent, text, files, pathAttachments = [], options = {}) {
    assertConversationScope(stateMapRef.current[agent.id], options.sessionTarget);
    const generation = runtimeGeneration.current;
    const displayText = typeof options?.displayText === 'string' ? options.displayText : text;
    const draftAttachmentIds = Array.isArray(options?.draftAttachmentIds)
      ? options.draftAttachmentIds
      : [];
    const draftScope = typeof options?.draftScope === 'string' ? options.draftScope : '';
    const uploadedAttachmentCount = files.length + draftAttachmentIds.length;
    const connectionId = activeConnectionRef.current;
    const connectionScope = fingerprintText(activeEndpointRef.current || '');
    const sessionId = stateMapRef.current[agent.id]?.sessionId;
    const contextGeneration = stateMapRef.current[agent.id]?.contextGeneration;
    const isCurrent = () => generation === runtimeGeneration.current && connectionId === activeConnectionRef.current
      && !connectionSelectingRef.current && sessionId === stateMapRef.current[agent.id]?.sessionId
      && contextGeneration === stateMapRef.current[agent.id]?.contextGeneration;
    if (text && !uploadedAttachmentCount && !pathAttachments.length && isLocalSayCommand(text)) {
      return runAgentCommand(agent.id, text);
    }
    const optimisticMessage = options?.optimisticMessage?.optimisticId
      ? options.optimisticMessage
      : prepareOutgoingMessage(agent, displayText, [
        ...files.map(file => ({ kind: 'file', filename: file.name, mime_type: file.type })),
        ...pathAttachments.map(item => ({ kind: 'file', filename: item.filename || item.name, mime_type: item.mime_type })),
        ...draftAttachmentIds.map(() => ({ kind: 'file' })),
      ]);

    const failOptimisticMessage = (error = null) => {
      markPreparedMessageFailed(agent, optimisticMessage, error);
    };

    if (shouldDispatchCommandMenu(text, uploadedAttachmentCount, pathAttachments.length)) {
      try {
        await runAgentCommand(agent.id, text);
        markPreparedMessageAccepted(agent, optimisticMessage);
        return;
      } catch (error) {
        failOptimisticMessage(error);
        throw error;
      }
    }

    const form = new FormData();
    form.append('agentId', agent.id);
    if (sessionId) form.append('session_id', sessionId);
    if (Number.isSafeInteger(contextGeneration)) {
      form.append('session_context_generation', String(contextGeneration));
    }
    // The optimistic row survives a failed/unknown send and owns the retry ID.
    optimisticMessage.idempotencyKey ||= `workbench:${agent.id}:${optimisticMessage.optimisticId}`;
    form.append('idempotency_key', optimisticMessage.idempotencyKey);
    form.append('originated_at', optimisticMessage.originatedAt);
    form.append('source_message_id', optimisticMessage.sourceMessageId);
    form.append('client_id', `hashi-workbench-v2:${connectionId || 'local'}`);
    if (text) {
      form.append('text', text);
      form.append('caption', text);
    }
    for (const file of files) {
      form.append('files', file, file.name);
    }
    if (pathAttachments.length) {
      form.append('path_attachments', JSON.stringify(pathAttachments));
    }
    if (draftAttachmentIds.length) {
      form.append('draft_attachment_ids', JSON.stringify(draftAttachmentIds));
      form.append('draft_scope_token', draftScope);
    }

    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'x-workbench-connection-id': connectionId || '', 'x-workbench-connection-scope': connectionScope },
      body: form,
    });
    if (!response.ok) {
      const body = await response.text();
      const error = chatSendErrorFromResponseBody(body, response.status);
      failOptimisticMessage(error);
      reportRuntimeEvent('message_dispatch_failed', {
        status: response.status,
        error_code: error?.code || null,
        attachment_count: uploadedAttachmentCount,
        synchronized_attachment_count: draftAttachmentIds.length,
        path_attachment_count: pathAttachments.length,
      });
      throw error;
    }

    let delivery = {};
    try {
      delivery = await response.clone().json();
      if (delivery.ok !== true) throw new Error('chat_acceptance_unconfirmed');
    } catch (error) {
      failOptimisticMessage();
      reportRuntimeEvent('message_dispatch_identity_unavailable', {
        status: response.status,
        exception_type: exceptionType(error),
      });
      throw new Error('chat_acceptance_unconfirmed');
    }
    const ingressConfirmation = ingressConfirmationReceipt(delivery, sessionId);
    if (ingressConfirmation) {
      markPreparedMessageWithIngressConfirmation(agent, optimisticMessage, ingressConfirmation);
      reportRuntimeEvent('message_ingress_confirmation', {
        state:ingressConfirmation.state,
        reason:ingressConfirmation.reason,
        attachment_count:uploadedAttachmentCount,
      });
      return delivery;
    }
    if (delivery.queued === true && delivery.queue_id) {
      const queuedMessage = { ...optimisticMessage, deliveryState:'queued', queueId:delivery.queue_id };
      setConversationState(agent.id, optimisticMessage.sessionId, (previous) => {
        const current = previous[agent.id] || { messages:[] };
        return { ...previous, [agent.id]:{ ...current,
          messages:(current.messages || []).map(item => item.optimisticId === optimisticMessage.optimisticId
            ? queuedMessage
            : item),
        } };
      }, optimisticMessage.namespace || viewNamespace());
      registerQueuedChatResultOwner(delivery.queue_id, agent.id, queuedMessage, {
        connectionId: connectionId || '',
        connectionScope,
        agentId: agent.id,
        sessionId: sessionId || '',
        contextGeneration,
        sourceMessageId: optimisticMessage.sourceMessageId,
      });
      return delivery;
    }
    const activeRequestId = requestIdFromChatDelivery(delivery);
    markPreparedMessageAccepted(agent, optimisticMessage, activeRequestId);
    if (!isCurrent()) return delivery;
    const telegramMirrorStateValue = telegramMirrorState(delivery);
    if (telegramMirrorStateValue) {
      const connId = hashi.active_connection || activeConnectionRef.current || 'default';
      setTelegramMirrors((previous) => ({
        ...previous,
        [connId]: telegramMirrorStateValue,
      }));
      appendSystemMessage(agent.id, telegramMirrorStateValue === 'on'
        ? ui.telegramMirrorStatusOn : ui.telegramMirrorStatusOff);
    }
    if (activeRequestId) {
      delete activityMissingCounts.current[`${agent.id}:${activeRequestId}`];
    }

    reportRuntimeEvent('message_dispatched', {
      has_text: Boolean(text),
      attachment_count: uploadedAttachmentCount,
      synchronized_attachment_count: draftAttachmentIds.length,
      path_attachment_count: pathAttachments.length,
      request_scoped: Boolean(activeRequestId),
    });

    if (uploadedAttachmentCount > 0) {
      appendSystemMessage(agent.id, `Media queued (${uploadedAttachmentCount} file${uploadedAttachmentCount > 1 ? 's' : ''}).`, 'transport');
    }
    if (pathAttachments.length > 0) {
      appendSystemMessage(
        agent.id,
        ui.pathDirectionsQueued.replace('{count}', String(pathAttachments.length)),
        'transport',
      );
    }

    setStateMap(previous => {
      if (!isCurrent()) return previous;
      let state = previous[agent.id] || { messages: [] };
      const requestIds = requestIdsFromChatDelivery(delivery);
      for (const requestId of requestIds) {
        state = registerRequest(state, { ...delivery, request_id: requestId }, { accepted: true });
      }
      if (!requestIds.length) state = { ...state, requestIdentityUnavailable: true };
      return { ...previous, [agent.id]: state };
    });
    return { requestId: activeRequestId };
  }

  async function sendVoiceMessage(recording) {
    const generation = runtimeGeneration.current;
    const isCurrent = () => generation === runtimeGeneration.current && !connectionSelectingRef.current
      && recording.connectionId === activeConnectionRef.current
      && recording.sessionId === stateMapRef.current[recording.agentId]?.sessionId
      && recording.contextGeneration === stateMapRef.current[recording.agentId]?.contextGeneration;
    if (!isCurrent()) throw Object.assign(new Error('voice_scope_changed'), { accepted: false });
    const deciding = ['confirm', 'discard', 'keep'].includes(recording.voiceDecision);
    const response = deciding
      ? await fetch('/api/chat/voice-decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-HASHI-Voice-Confirmation': '1' },
        body: JSON.stringify(makeVoiceDecision(recording)),
        signal: recording.signal,
      })
      : await fetch('/api/chat', { method: 'POST', body: makeVoiceForm(recording), signal: recording.signal });
    const delivery = deciding
      ? await validateVoiceDecision(response, recording.voiceDecision)
      : await validateVoiceDelivery(response);
    if (!isCurrent()) throw new Error('voice_scope_changed');
    if (delivery.voice_confirmation || ['discard', 'keep'].includes(recording.voiceDecision)) return delivery;
    const ingressConfirmation = ingressConfirmationReceipt(delivery, recording.sessionId);
    if (ingressConfirmation) {
      setConversationState(recording.agentId, recording.sessionId, (previous) => {
        const current = previous[recording.agentId] || { messages:[] };
        return { ...previous, [recording.agentId]: { ...current,
          ingressConfirmations:mergeIngressConfirmations(current.ingressConfirmations, [ingressConfirmation]),
        } };
      });
      return delivery;
    }
    const requestIds = requestIdsFromChatDelivery(delivery);
    const current = stateMapRef.current[recording.agentId] || { messages: [] };
    const runId = String(delivery.run_id || delivery.result?.run_id || '').trim() || null;
    for (const requestId of requestIds) {
      const key = [recording.connectionId, recording.agentId, requestId].join(':');
      pendingVoiceSpeech.current.set(key, {
        agentId: recording.agentId,
        requestId,
        runId,
        generation,
        connectionId: recording.connectionId,
        sessionId: recording.sessionId,
        contextGeneration: recording.contextGeneration,
        baselineMessageRefs: new Set(
          (current.messages || []).map(message => message.messageRef).filter(Boolean),
        ),
        inFlight: false,
      });
    }
    setStateMap(previous => {
      if (!isCurrent()) return previous;
      const state = registerRequest(previous[recording.agentId], { ...delivery,
        session_id: recording.sessionId, context_generation: recording.contextGeneration,
        // A slow transcript registers the Run before its row exists; confirming the
        // transcript ends that window and the Agent may show it is working again.
        voice_transcription_pending: recording.voiceDecision === 'confirm'
          ? false : delivery.transcription_pending === true }, { accepted: true });
      return { ...previous, [recording.agentId]: state };
    });
    if (recording.voiceDecision === 'confirm') {
      // Confirmation writes the accepted speech into the existing user message in place.
      // That update has no new message ordinal, so the incremental poll can never return it;
      // only a fresh snapshot shows the sent message in the conversation.
      requestTranscriptRefresh(recording.agentId, {
        agent_id: recording.agentId,
        connection_id: recording.connectionId,
        session_id: recording.sessionId,
        context_generation: recording.contextGeneration,
      }, 'safe_voice_confirm');
    }
    return delivery;
  }

  function ingressConfirmationHeaders(connectionId = activeConnectionRef.current) {
    return {
      'x-workbench-connection-id':connectionId || '',
      'x-workbench-connection-scope':fingerprintText(activeEndpointRef.current || ''),
    };
  }

  function applyIngressConfirmations(agentId, sessionId, incoming, namespace = viewNamespace()) {
    setConversationState(agentId, sessionId, (previous) => {
      const current = previous[agentId] || { messages:[] };
      const ingressConfirmations = mergeIngressConfirmations(current.ingressConfirmations, incoming);
      const states = new Map(ingressConfirmations.map(item => [item.id, item.state]));
      const messages = (current.messages || []).map(message => {
        const state = states.get(message.confirmationId);
        if (!state) return message;
        return { ...message, deliveryState:state === 'confirmed' ? 'accepted' : state };
      });
      return { ...previous, [agentId]:{ ...current, messages, ingressConfirmations } };
    }, namespace);
  }

  async function refreshIngressConfirmations(agentId, sessionId, generation = runtimeGeneration.current) {
    const connectionId = activeConnectionRef.current;
    const response = await fetch(`/api/chat/ingress-confirmations?session_id=${encodeURIComponent(sessionId)}`, {
      cache:'no-store', headers:ingressConfirmationHeaders(connectionId),
    });
    if (!response.ok) {
      throw Object.assign(new Error(`HTTP_${response.status}`), { status: response.status });
    }
    const payload = await response.json();
    if (payload?.ok !== true || payload.session_id !== sessionId || !Array.isArray(payload.confirmations)) {
      throw new Error('ingress_confirmation_response_invalid');
    }
    if (generation !== runtimeGeneration.current || connectionId !== activeConnectionRef.current
        || stateMapRef.current[agentId]?.sessionId !== sessionId) return payload;
    applyIngressConfirmations(agentId, sessionId, payload.confirmations);
    return payload;
  }

  async function decideIngressConfirmation(agent, confirmation, decision) {
    const agentId = typeof agent === 'string' ? agent : agent?.id;
    const sessionId = confirmation?.sessionId;
    if (!agentId || !sessionId || !confirmation?.id || !['confirm','discard'].includes(decision)) {
      throw new Error('confirmation_decision_invalid');
    }
    const currentScope = stateMapRef.current[agentId] || {};
    assertConversationScope(currentScope, { sessionId, contextGeneration:currentScope.contextGeneration });
    const generation = runtimeGeneration.current;
    applyIngressConfirmations(agentId, sessionId, [{ ...confirmation, state:'confirming' }]);
    try {
      const response = await fetch(
        `/api/chat/ingress-confirmations/${encodeURIComponent(confirmation.id)}/decision`,
        { method:'POST', headers:{ ...ingressConfirmationHeaders(), 'Content-Type':'application/json' },
          body:JSON.stringify({ session_id:sessionId, decision }) },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok !== true) throw new Error(payload?.error_code || `HTTP_${response.status}`);
      const normalized = normalizeIngressConfirmation({
        ...payload, confirmation_id:confirmation.id, session_id:sessionId,
      }, confirmation);
      if (normalized) applyIngressConfirmations(agentId, sessionId, [normalized]);
      await refreshIngressConfirmations(agentId, sessionId, generation).catch(() => {});
      if (decision === 'confirm' && ['confirmed','confirming'].includes(payload.state)) {
        transcriptSnapshotRequired.current[conversationPollKey(agentId, stateMapRef.current[agentId] || {})] = true;
        transcriptPollNowRef.current?.();
      }
      return payload;
    } catch (error) {
      await refreshIngressConfirmations(agentId, sessionId, generation).catch(() => {
        applyIngressConfirmations(agentId, sessionId, [{ ...confirmation,
          state:'awaiting_confirmation', error:String(error?.message || error) }]);
      });
      throw error;
    }
  }

  async function cancelMessage(agent, requestIdValue, options = {}) {
    const readEnvironment = () => ({
      namespace: viewNamespace(),
      selecting: connectionSelectingRef.current,
    });
    const initialEnvironment = readEnvironment();
    const initialState = stateMapRef.current[agent.id] || {};
    assertConversationScope(initialState, options.sessionTarget);
    const initialScope = Object.freeze({
      sessionId: initialState.sessionId,
      contextGeneration: initialState.contextGeneration,
      activeRequestId: initialState.activeRequestId || null,
    });
    const initialScopeIsCurrent = () => {
      const environment = readEnvironment();
      const current = stateMapRef.current[agent.id] || {};
      return environment.selecting !== true
        && environment.namespace === initialEnvironment.namespace
        && current.sessionId === initialScope.sessionId
        && current.contextGeneration === initialScope.contextGeneration
        && (current.activeRequestId || null) === initialScope.activeRequestId;
    };
    let requestId = normalizeChatRequestId(requestIdValue || initialState.activeRequestId);
    let operation = null;
    try {
      let current = initialState;
      let record = current.requestPresentations?.[requestId];
      let canonicalRecord = null;
      if (!requestId || !record?.sessionId || !record?.runId) {
        const snapshot = await fetchForegroundJson(
          `/api/transcript/${encodeURIComponent(agent.id)}?limit=${INITIAL_TRANSCRIPT_LIMIT}${selectedSessionQuery(agent.id)}`,
        );
        if (!initialScopeIsCurrent()) throw new Error('chat_cancel_scope_changed');
        current = stateMapRef.current[agent.id] || {};
        if (!current.sessionId || !Number.isSafeInteger(current.contextGeneration)
            || snapshot.session_id !== current.sessionId
            || snapshot.context_generation !== current.contextGeneration) {
          throw new Error('chat_cancel_session_changed');
        }
        const live = (snapshot.requests || []).filter((run) =>
          run.session_id === snapshot.session_id
          && run.context_generation === snapshot.context_generation
          && !['completed', 'failed', 'cancelled', 'interrupted', 'stopped', 'superseded'].includes(run.state)
          && (!requestId || run.request_id === requestId));
        const running = live.filter((run) => run.state === 'running');
        const selected = !requestId && running.length === 1 ? running : live;
        if (selected.length !== 1) throw new Error('chat_cancel_identity_unavailable');
        requestId = normalizeChatRequestId(selected[0].request_id);
        canonicalRecord = selected[0];
        current = registerRequest(current, canonicalRecord, { liveDiscovery: true });
        record = current.requestPresentations?.[requestId];
      }
      operation = captureRequestOperation(initialEnvironment, agent.id, current, requestId);
      const operationCurrent = () => requestOperationIsCurrent(
        operation,
        readEnvironment(),
        stateMapRef.current[operation.agentId],
      );
      const staleResult = () => ({
        requestId: operation.requestId,
        terminal: false,
        status: 'stale_view',
        staleView: true,
      });
      const commitOperation = (changes = {}, text = '', outcome = '') => {
        if (!operationCurrent()) return false;
        const notices = cancelNoticeMessages(operation, text, outcome);
        setStateMap(requestScopedUpdater(
          operation,
          readEnvironment,
          requestStateNoticeReducer(changes, notices),
        ));
        return true;
      };
      const startReducer = requestStateNoticeReducer({ cancellingRequest: true });
      if (canonicalRecord) {
        const refBefore = stateMapRef.current[operation.agentId];
        const refScoped = registerRequest(refBefore, canonicalRecord, { liveDiscovery: true });
        if (requestOperationIsCurrent(operation, readEnvironment(), refScoped)) {
          stateMapRef.current = { ...stateMapRef.current, [operation.agentId]: startReducer(refScoped) };
        }
      }
      setStateMap((previous) => {
        const before = previous[operation.agentId];
        const scoped = canonicalRecord
          ? registerRequest(before, canonicalRecord, { liveDiscovery: true })
          : before;
        if (!requestOperationIsCurrent(operation, readEnvironment(), scoped)) return previous;
        const next = startReducer(scoped);
        return next === before ? previous : { ...previous, [operation.agentId]: next };
      });
      const response = await fetch(
        `/api/agents/${encodeURIComponent(operation.agentId)}/requests/${encodeURIComponent(operation.requestId)}/cancel`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: operation.sessionId, run_id: operation.runId }) },
      );
      if (!operationCurrent()) return staleResult();
      let terminalPayload = await response.json().catch(() => ({}));
      if (!operationCurrent()) return staleResult();
      const cancelDisposition = chatCancelResponseDisposition(response, terminalPayload);
      if (cancelDisposition === 'failed') {
        const error = new Error(`HTTP_${response.status}`);
        error.code = terminalPayload?.error_code || null;
        throw error;
      }
      if (cancelDisposition === 'finalizing') {
        terminalPayload = { ...terminalPayload, request_id: operation.requestId, terminal: false };
        if (!commitOperation({}, ui.chatRequestFinalizing, 'finalizing')) return staleResult();
        reportRuntimeEvent('message_cancel_finalizing', { request_scoped: true });
      }
      if (terminalPayload.request_id !== operation.requestId) throw new Error('chat_cancel_identity_mismatch');
      for (let attempt = 0; !chatRequestIsTerminal(terminalPayload, operation.requestId) && attempt < 40; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (!operationCurrent()) return staleResult();
        try {
          const activityResponse = await fetch(
            `/api/agents/${encodeURIComponent(operation.agentId)}/requests/${encodeURIComponent(operation.requestId)}/activity`,
          );
          if (!operationCurrent()) return staleResult();
          if (activityResponse.ok) {
            const activityPayload = await activityResponse.json();
            if (!operationCurrent()) return staleResult();
            terminalPayload = activityPayload;
          }
        } catch (_error) {
          // Keep the request visibly stopping; transcript polling can still confirm terminal delivery.
          if (!operationCurrent()) return staleResult();
        }
      }
      if (!chatRequestIsTerminal(terminalPayload, operation.requestId)) {
        const text = cancelDisposition === 'finalizing' ? '' : ui.chatRequestCancelPending;
        if (!commitOperation({ cancellingRequest: false }, text, 'pending')) return staleResult();
        if (cancelDisposition !== 'finalizing') {
          reportRuntimeEvent('message_cancel_pending', { request_scoped: true });
        }
        return { requestId: operation.requestId, terminal: false, status: cancelDisposition };
      }
      const terminalState = terminalPayload.state || terminalPayload.status;
      if (!['stopped', 'cancelled', 'superseded'].includes(terminalState)) {
        const text = terminalState === 'completed'
          ? ui.chatRequestAlreadyFinished : ui.chatRequestCancelFailed;
        if (!commitOperation({ cancellingRequest: false }, text, `terminal-${terminalState || 'unknown'}`)) {
          return staleResult();
        }
        return { requestId: operation.requestId, terminal: true, status: terminalState };
      }
      if (!commitOperation({
        activeRequestId: null,
        cancellingRequest: false,
        isTyping: false,
      }, ui.chatRequestCancelled, 'cancelled')) return staleResult();
      reportRuntimeEvent('message_cancelled', { request_scoped: true });
      return { requestId: operation.requestId, terminal: true };
    } catch (error) {
      if (operation && !requestOperationIsCurrent(
        operation,
        readEnvironment(),
        stateMapRef.current[operation.agentId],
      )) {
        reportRuntimeEvent('message_cancel_stale', { request_scoped: true });
        return {
          requestId: operation.requestId,
          terminal: false,
          status: 'stale_view',
          staleView: true,
        };
      }
      if (operation) {
        const notices = cancelNoticeMessages(operation, ui.chatRequestCancelFailed, 'failed');
        setStateMap(requestScopedUpdater(
          operation,
          readEnvironment,
          requestStateNoticeReducer({ cancellingRequest: false }, notices),
        ));
      }
      reportRuntimeEvent('message_cancel_failed', {
        exception_type: exceptionType(error),
      });
      throw error;
    }
  }

  const loadOlderMessages = useCallback(async (agentId) => {
    if (!agentId || olderHistoryLoadingRef.current[agentId]?.pending) return;
    const current = stateMapRef.current[agentId];
    if (!current || current.olderHistoryComplete) return;

    const currentConnection = activeConnectionRef.current;
    const currentSessionId = current.sessionId;
    const currentContextGen = current.contextGeneration;
    const offset = transcriptOffset(pollOffsets.current[conversationPollKey(agentId, current)]);
    const historyCursor = current.olderHistoryCursor || null;
    const historySessionId = selectedSession(agentId);

    const request = { pending: true };
    const matchesScope = (ag) => activeConnectionRef.current === currentConnection
      && olderHistoryLoadingRef.current[agentId] === request && ag
      && ag.sessionId === currentSessionId && ag.contextGeneration === currentContextGen;
    olderHistoryLoadingRef.current[agentId] = request;
    setStateMap((prev) => {
      const ag = prev[agentId];
      return ag ? {
        ...prev,
        [agentId]: {
          ...ag,
          historyBootstrapPending: false,
          olderHistoryStatus: 'loading',
        },
      } : prev;
    });

    try {
      const limit = OLDER_TRANSCRIPT_PAGE_LIMIT;
      const url = agentHistoryRequestUrl(agentId, {
        cursor: historyCursor,
        sessionId: currentSessionId,
        messages: current.messages || [],
        limit,
        offset,
      });
      const response = await fetchForegroundJson(url);

      if (activeConnectionRef.current !== currentConnection) return;
      const latestState = stateMapRef.current[agentId];
      if (!latestState || (currentSessionId && latestState.sessionId !== currentSessionId)
          || (currentContextGen !== undefined && latestState.contextGeneration !== currentContextGen)) return;

      const rawMessages = Array.isArray(response.messages) ? response.messages : [];
      const decoded = decodeTranscript({ ok: true, messages: rawMessages }).map((m) => ({ ...m, isHistorical: true }));
      const progress = historyPageProgress(response, decoded, historyCursor);
      // Agent history can span Sessions; an explicitly selected Session cannot.
      const incoming = historySessionId ? decoded.filter(m => m.sessionId === historySessionId) : decoded;

      setStateMap((prev) => {
        const ag = prev[agentId];
        if (!matchesScope(ag)) return prev;
        const merged = mergeTranscriptMessages(incoming, ag.messages || [], { historyPage: true });
        return {
          ...prev,
          [agentId]: {
            ...ag,
            messages: merged,
            olderHistoryCursor: progress.nextCursor,
            olderHistoryStatus: progress.complete ? 'complete' : 'idle',
            olderHistoryComplete: progress.complete,
            historyBootstrapPending: false,
          },
        };
      });
    } catch (error) {
      if (activeConnectionRef.current !== currentConnection) return;
      const unavailable = [404, 501].includes(httpStatus(error));
      setStateMap((prev) => {
        const ag = prev[agentId];
        return matchesScope(ag) ? {
          ...prev,
          [agentId]: {
            ...ag,
            historyBootstrapPending: false,
            olderHistoryStatus: unavailable ? 'unavailable' : 'error',
          },
        } : prev;
      });
    } finally {
      // React may apply the queued completion after finally. Retain its identity
      // for that scope check, while allowing retries once the request settles.
      request.pending = false;
    }
  }, [fetchJson]);

  async function saveAgentIdentity(id, fields) {
    const response = await fetch(`/api/agents/${encodeURIComponent(id)}/metadata`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    });
    if (!response.ok) {
      const body = await response.text();
      reportRuntimeEvent('agent_identity_save_failed', { status: response.status });
      throw new Error(body || `HTTP ${response.status}`);
    }

    const payload = await response.json();
    const updated = payload.agent;
    if (!updated) return;

    setAgents((prev) => prev.map((agent) => (
      agent.id === id
        ? mergeAgentMetadataUpdate(agent, updated)
        : agent
    )));
    reportRuntimeEvent('agent_identity_saved');
  }

  function beginLifecycleOperation(id, targetActive) {
    const generation = runtimeGeneration.current;
    const connectionId = activeConnectionRef.current || 'default';
    const endpoint = activeEndpointRef.current || '';
    const identity = connectionViewIdentity(hashi, viewIdentityRef.current);
    const operationId = `agent-lifecycle-${Date.now()}-${++agentLifecycleSequence.current}`;
    const scopeKey = JSON.stringify([
      connectionId,
      endpoint,
      identity.authorization,
      identity.instance,
      generation,
      id,
    ]);
    if (agentLifecycleInFlight.current.has(scopeKey)) return null;
    const operation = {
      operationId,
      scopeKey,
      generation,
      connectionId,
      endpoint,
      authorization: identity.authorization,
      instance: identity.instance,
    };
    agentLifecycleInFlight.current.set(scopeKey, operation);
    const isCurrent = () => agentLifecycleInFlight.current.get(scopeKey)?.operationId === operationId
      && generation === runtimeGeneration.current
      && connectionId === (activeConnectionRef.current || 'default')
      && endpoint === (activeEndpointRef.current || '')
      && identity.authorization === viewIdentityRef.current.authorization
      && identity.instance === viewIdentityRef.current.instance
      && !connectionSelectingRef.current;
    const lifecycleEntry = (pending, error, nextTargetActive = targetActive) => ({
      agentId: id,
      pending,
      error,
      targetActive: nextTargetActive,
      operationId,
      scopeKey,
      generation,
      connectionId,
      endpoint,
      authorization: identity.authorization,
      instance: identity.instance,
    });
    const release = () => {
      if (agentLifecycleInFlight.current.get(scopeKey)?.operationId === operationId) {
        agentLifecycleInFlight.current.delete(scopeKey);
      }
    };
    setLifecycleEntry(id, lifecycleEntry(true, false));
    return {
      operationId,
      scopeKey,
      generation,
      connectionId,
      endpoint,
      identity,
      isCurrent,
      lifecycleEntry,
      release,
    };
  }

  function runLifecycleReconciliation(op, {
    id,
    targetActive,
    fetchConfig,
    hydrateOnFailure = false,
  }) {
    void reconcileAgentLifecycle({
      agentId: id,
      targetActive,
      fetchConfig,
      isCurrent: op.isCurrent,
    }).then(async (reconciled) => {
      if (!op.isCurrent()) return;
      if (reconciled.status === 'succeeded') {
        if (reconciled.config?.agents) hydrateAgents(reconciled.config.agents);
        try { await loadAgents(false); }
        catch (error) {
          reportRuntimeEvent('agent_lifecycle_refresh_failed', {
            exception_type: exceptionType(error),
          });
        }
        if (!targetActive) {
          setSelected((prev) => prev.filter((agentId) => agentId !== id));
        }
        clearLifecycleEntry(id, op.scopeKey);
        reportRuntimeEvent('agent_lifecycle_reconciled', {
          target_state: targetActive ? 'active' : 'inactive',
          attempts: reconciled.attempts,
        });
      } else if (reconciled.status === 'cancelled') {
        clearLifecycleEntry(id, op.scopeKey);
        reportRuntimeEvent('agent_lifecycle_reconciliation_cancelled', {
          target_state: targetActive ? 'active' : 'inactive',
        });
      } else {
        if (hydrateOnFailure && reconciled.config?.agents) {
          hydrateAgents(reconciled.config.agents);
        }
        setLifecycleEntry(id, op.lifecycleEntry(false, true));
        reportRuntimeEvent('agent_lifecycle_change_failed', {
          status: 0,
          target_state: targetActive ? 'active' : 'inactive',
          exception_type: reconciled.lastError ? exceptionType(reconciled.lastError) : 'OutcomeUnknown',
        });
      }
    }).catch((error) => {
      if (!op.isCurrent()) return;
      setLifecycleEntry(id, op.lifecycleEntry(false, true));
      reportRuntimeEvent('agent_lifecycle_change_failed', {
        status: 0,
        target_state: targetActive ? 'active' : 'inactive',
        exception_type: exceptionType(error),
      });
    }).finally(() => {
      op.release();
    });
  }

  function trackAgentLifecycle(id, targetActive = true) {
    if (!id) return { status: 'ignored' };
    const nextTargetActive = Boolean(targetActive);
    const op = beginLifecycleOperation(id, nextTargetActive);
    if (!op) return { status: 'busy' };
    runLifecycleReconciliation(op, {
      id,
      targetActive: nextTargetActive,
      fetchConfig: () => fetchJson('/api/config'),
      hydrateOnFailure: true,
    });
    return { status: 'pending' };
  }

  async function toggleAgentActive(id, isActive) {
    const op = beginLifecycleOperation(id, isActive);
    if (!op) return { status: 'busy' };
    const scopedRemote = Boolean(hashi.active_connection);
    const invocationScope = scopedRemote ? {
      connection_id: op.connectionId,
      endpoint_fingerprint: fingerprintText(op.endpoint),
      authorization_namespace: op.identity.authorization,
      authenticated_instance_id: op.identity.instance,
    } : null;
    const scopeComplete = !scopedRemote || (
      invocationScope.connection_id
      && op.endpoint
      && invocationScope.authorization_namespace
      && invocationScope.authenticated_instance_id
    );
    let reconciliationStarted = false;
    const lifecycleRequest = async () => {
      if (!scopeComplete) {
        const error = Object.assign(new Error('hashi_connection_identity_unverified'), {
          status: 409,
          code: 'hashi_connection_identity_unverified',
        });
        throw error;
      }
      const response = await fetch(`/api/agents/${encodeURIComponent(id)}/active`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(invocationScope ? {
            'x-workbench-connection-id': invocationScope.connection_id,
            'x-workbench-connection-scope': invocationScope.endpoint_fingerprint,
          } : {}),
        },
        body: JSON.stringify({
          is_active: isActive,
          ...(invocationScope ? { invocation_scope: invocationScope } : {}),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      return { response, payload, outcome: agentLifecycleResponseOutcome(response, payload) };
    };
    try {
      const { response, payload, outcome } = await lifecycleRequest();
      if (outcome === 'failed') {
        const error = new Error(`HTTP_${response.status}`);
        error.status = response.status;
        error.code = payload?.error_code || null;
        throw error;
      }
      if (outcome === 'pending') {
        reconciliationStarted = true;
        reportRuntimeEvent('agent_lifecycle_outcome_unknown', {
          target_state: isActive ? 'active' : 'inactive',
        });
        runLifecycleReconciliation(op, {
          id,
          targetActive: isActive,
          fetchConfig: async () => {
            const check = await lifecycleRequest();
            if (check.outcome === 'failed') {
              const error = Object.assign(new Error(`HTTP_${check.response.status}`), {
                status: check.response.status,
                code: check.payload?.error_code || null,
              });
              throw error;
            }
            return { agents: check.payload?.agent ? [check.payload.agent] : [] };
          },
        });
        return { status: 'pending' };
      }
      if (!op.isCurrent()) return { status: 'cancelled' };
      await loadAgents(false);
      if (!op.isCurrent()) return { status: 'cancelled' };
      if (!isActive) {
        setSelected((prev) => prev.filter((agentId) => agentId !== id));
      }
      clearLifecycleEntry(id, op.scopeKey);
      reportRuntimeEvent('agent_lifecycle_changed', {
        target_state: isActive ? 'active' : 'inactive',
      });
      return { status: 'succeeded' };
    } catch (error) {
      reportRuntimeEvent('agent_lifecycle_change_failed', {
        status: Number(error?.status) || 0,
        target_state: isActive ? 'active' : 'inactive',
        exception_type: exceptionType(error),
      });
      if (op.isCurrent()) {
        setLifecycleEntry(id, op.lifecycleEntry(false, true));
      }
      return { status: 'failed', error };
    } finally {
      if (!reconciliationStarted) op.release();
    }
  }

  async function handleAgentDeleted(id) {
    const deletedState = stateMapRef.current[id];
    conversationPreviewNavigationEpoch.current += 1;
    if (deletedState?.sessionId && viewIdentityRef.current.instance) {
      conversationPreviewCacheRef.current.removeSession({
        connectionId: activeConnectionRef.current || '',
        instanceId: viewIdentityRef.current.instance,
        agentId: id,
        sessionId: deletedState.sessionId,
      });
    }
    setSelected((prev) => prev.filter((agentId) => agentId !== id));
    setPanelOrder((prev) => prev.filter((agentId) => agentId !== id));
    setStateMap((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setSessions((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    wakeTranscriptPolling(id);
    setAgents((prev) => prev.filter((agent) => agent.id !== id));
    await loadAgents(false);
    reportRuntimeEvent('agent_deleted', { agent_id: id });
  }

  function appendSystemMessage(agentId, text, kind = 'command') {
    setStateMap((prev) => {
      const current = prev[agentId] || { messages: [] };
      const messages = [...(current.messages || [])];
      messages.push(...normalizeCommandMessages([{ text, channel: 'system' }]).map(message => ({ ...message, kind })));
      return { ...prev, [agentId]: { ...current, messages } };
    });
  }

  function appendSpeechMessage(agentId, asset, scope = {}) {
    // F39: the reading projection owns saved audio, and ReadingDock also owns the
    // negotiated temporary delivery (it shows the not-saved notice). A second chat
    // player here would autoplay and dispose the same stream.
    if (asset.readingId || asset.storageDegraded === true) return;
    setStateMap((previous) => {
      const current = previous[agentId] || { messages: [] };
      if ((scope.sessionId && current.sessionId !== scope.sessionId)
          || (scope.contextGeneration != null
            && current.contextGeneration !== scope.contextGeneration)) {
        asset.stream?.dispose(); return previous;
      }
      return {
        ...previous,
        [agentId]: {
          ...current,
          messages: [
            ...(current.messages || []),
            { ...makeLocalSpeechMessage(asset, ui.speechReply, scope.requestId || null),
              sessionId:scope.sessionId || current.sessionId || null,
              contextGeneration:scope.contextGeneration ?? current.contextGeneration ?? null },
          ],
        },
      };
    });
  }

  function projectCommandMessages(messages, scope) {
    return normalizeCommandMessages(messages).map(message => ({...message,
      sessionId:scope.sessionId || null, contextGeneration:scope.contextGeneration ?? null }));
  }

  function appendCommandMessages(agentId, messages = [], scope = stateMapRef.current[agentId] || {}) {
    const renderedMessages = projectCommandMessages(messages, scope);
    if (!renderedMessages.length) return false;

    (scope.sessionId ? update => setConversationState(agentId,scope.sessionId,update) : setStateMap)((prev) => {
      const current = prev[agentId] || { messages: [] };
      if(scope.contextGeneration != null && scope.contextGeneration !== current.contextGeneration) return prev;
      return {
        ...prev,
        [agentId]: {
          ...current,
          messages: mergeCommandMenuMessages(current.messages || [], renderedMessages),
        },
      };
    });
    return true;
  }

  async function runAgentCommand(agentId, command, {
    refreshAfter = true, trackRestart = true, preserveEnvelope = false,
    runtimeSelection = null, presentResult = true, sessionTarget = null,
    panelScope = null,
  } = {}) {
    assertConversationScope(stateMapRef.current[agentId], sessionTarget);
    const { quote: replyReference, body: commandBody } = parseQuotedReply(command);
    command = commandBody;
    const generation = runtimeGeneration.current;
    const connectionId = activeConnectionRef.current;
    const isCurrent = () => generation === runtimeGeneration.current
      && connectionId === activeConnectionRef.current && !connectionSelectingRef.current;
    if (runtimeSelection) {
      return applyRuntimeSelection({
        target: runtimeSelection, isCurrent,
        executeCommand: nextCommand => runAgentCommand(agentId, nextCommand, {
          refreshAfter: false, trackRestart: false,
        }),
        readConfiguration: async () => {
          const [cfg, sessionSnapshot] = await Promise.all([
            fetchJson('/api/config'), fetchJson('/api/sessions'),
          ]);
          if (!isCurrent() || (cfg.hashi?.active_connection || 'default') !== connectionId) {
            throw Object.assign(new Error('command_menu_connection_changed'), { code: 'command_menu_connection_changed' });
          }
          const current = cfg.agents?.find(item => item.id === agentId || item.name === agentId);
          if (!current || current.online !== true) throw new Error('runtime_configuration_unavailable');
          hydrateAgents(cfg.agents);
          setSessions(sessionSnapshot.sessions || {});
          return runtimeConfigurationFromAgent(current, sessionSnapshot.sessions?.[agentId]);
        },
      });
    }
    if (isLocalSayCommand(command)) {
      const selection = parseSaySelection(command);
      if (selection.invalid) {
        appendSystemMessage(agentId, ui.speechUsage);
        return;
      }
      const state = stateMapRef.current[agentId] || { messages: [] };
      const scopedMessages = (state.messages || []).filter(message => (
        (!message.sessionId || message.sessionId === state.sessionId)
        && (message.contextGeneration == null
          || message.contextGeneration === state.contextGeneration)
      ));
      const { replies, available } = selectSayReplies(scopedMessages, selection);
      const texts = replies.map(m => String(m.plainContent || m.content).trim());
      const sourceMessage = replies.length === 1 ? replies[0] : null;
      if (!texts.length) {
        appendSystemMessage(agentId, ui.speechNoRecent);
        reportRuntimeEvent('speech_unavailable', { reason: 'no_recent_reply' });
        return;
      }
      if (available < selection.end) {
        appendSystemMessage(agentId, ui.speechOnlyAvailable
          .replace('{count}', String(available)));
      }
      try {
        if (sourceMessage) {
          const playback = readingSnapshot();
          const records = playback.entries.filter(r => r.connection_id === connectionId && r.agent === agentId && r.parts?.length
            && (r.source?.context_generation == null || r.source.context_generation === ''
              || String(r.source.context_generation) === String(state.contextGeneration)));
          const existing = voiceOwners(scopedMessages, records, state.sessionId).get(sourceMessage);
          if (existing) {
            await readExistingMessage(existing);
            return;
          }
        }
        for (const text of [texts.join('\n\n')]) {
          if (!isCurrent()) throw new Error('speech_connection_changed');
          const asset = await requestWorkbenchSpeech(agentId, text, 'say', language, fetch, {
            connectionId,source:{session_id:state.sessionId||'',context_generation:state.contextGeneration??'',message_key:sourceMessage ? voiceReplyRef(sourceMessage) || '' : ''},
          });
          if (!isCurrent()) { asset?.stream?.dispose(); throw new Error('speech_connection_changed'); }
          if (asset) appendSpeechMessage(agentId, asset, {
            sessionId: state.sessionId,
            contextGeneration: state.contextGeneration,
          });
        }
        reportRuntimeEvent('speech_presented');
      } catch (error) {
        if(error?.name==='AbortError')return;
        if (isCurrent()) appendSystemMessage(agentId, ui.speechFailed, 'transport');
        reportRuntimeEvent('speech_failed', { exception_type: exceptionType(error) });
      }
      return;
    }
    let payload, ok, status;
    const commandView = stateMapRef.current[agentId] || {};
    const commandRequestContext = {
      connectionId: hashi.active_connection,
      language,
      sessionId: commandView.sessionId,
      contextGeneration: commandView.contextGeneration,
    };
    if (hashi.active_connection) {
      ({ payload, ok, status } = await requestCommandUI(
        agentId,
        {
          op: 'open', command,
          ...(replyReference ? { reply_reference: replyReference } : {}),
          // A panel declares which surface it speaks for. The backend judges
          // the command against that panel before anything runs; chat-typed
          // commands declare nothing and keep their existing behaviour.
          ...(panelScope ? { panelScope } : {}),
        },
        commandRequestContext,
      ));
    } else {
      if (replyReference) throw Object.assign(new Error('command_menu_remote_required'), { code: 'command_menu_remote_required' });
      const response = await fetch(`/api/agents/${encodeURIComponent(agentId)}/command`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, ...(panelScope ? { panel_scope: panelScope } : {}) }),
      });
      status = response.status;
      payload = await response.json();
      ok = response.ok && payload?.ok !== false;
    }
    if (!isCurrent()) throw Object.assign(new Error('command_menu_connection_changed'), { code: 'command_menu_connection_changed' });
    const result = preserveEnvelope ? (payload ?? {}) : (payload?.result ?? payload ?? {});
    const rendered = presentResult && appendCommandMessages(agentId, result.messages || result.result?.messages || [], commandView);
    if (!ok) {
      const code = payload?.error_code || payload?.error || `Command failed (${status})`;
      let commandCatalogue = commandLoaded.current.has(`${generation}:${agentId}`)
        ? (commandMap[agentId] || [])
        : null;
      if (hashi.active_connection
          && ['command_menu_forbidden', 'command_not_found'].includes(String(code))) {
        try {
          const catalogue = await requestCommandUI(
            agentId,
            { op: 'catalogue' },
            commandRequestContext,
          );
          if (catalogue.ok && Array.isArray(catalogue.payload?.commands)) {
            commandCatalogue = [
              ...catalogue.payload.commands,
              ...(Array.isArray(commandCatalogue) ? commandCatalogue : []),
            ];
          }
        } catch (error) {
          reportRuntimeEvent('command_refresh_failed', {
            exception_type: exceptionType(error),
          });
        }
        if (!isCurrent()) {
          throw Object.assign(new Error('command_menu_connection_changed'), {
            code: 'command_menu_connection_changed',
          });
        }
      }
      const error = commandSendErrorFromFailure(
        code, status, command, commandCatalogue, payload,
      );
      reportRuntimeEvent('command_failed', { status, error_code: String(code) });
      throw error;
    }
    const retrieval=getfilePresentation(payload,{agentId,connectionId:hashi.active_connection,view:commandView});
    if (retrieval) {
      setFileRetrieval(retrieval);
      requestTranscriptRefresh(agentId, getfileRefreshScope(retrieval), 'getfile');
    }
    const notice = commandResultNotice(result);
    if (presentResult && !rendered && notice) appendSystemMessage(agentId, notice);
    const operation = rebootOperationFromCommandResult(result);
    if (trackRestart && operation) {
      const completed = await trackSystemRestart(operation, agentId, isCurrent);
      if (rebootOperationNeedsObservation(completed)) {
        reportRuntimeEvent('system_restart_accepted', { operation_id: completed.operation_id });
        return result;
      }
      if (!rebootOperationSucceeded(completed)) {
        // The slash command was delivered successfully. A terminal reboot
        // rejection is its durable operational outcome, not a chat transport
        // failure; the lifecycle banner presents the actionable reason.
        reportRuntimeEvent('command_reboot_rejected', {
          operation_id: completed?.operation_id,
          reason: String(completed?.reason || 'system_restart_failed'),
        });
      }
    }
    // Preserve the established refresh after an explicitly submitted slash
    // command. Button navigation uses the lighter metadata-only path below.
    if (refreshAfter) {
      try { await loadAgents(false); }
      catch (error) { reportRuntimeEvent('command_refresh_failed', { exception_type: exceptionType(error) }); }
    }
    reportRuntimeEvent('command_completed');
    return result;
  }

  async function selectConversationSession(agentId, sessionId, continuation = null) {
    conversationPreviewNavigationEpoch.current += 1;
    const generation = runtimeGeneration.current;
    const connectionId = activeConnectionRef.current;
    const endpoint = activeEndpointRef.current;
    const namespace = viewNamespace();
    const isCurrent = () => generation === runtimeGeneration.current
      && connectionId === activeConnectionRef.current && endpoint === activeEndpointRef.current
      && namespace === viewNamespace()
      && !connectionSelectingRef.current;
    if (!isCurrent()) throw new Error('chat_connection_changed');
    const sequence=(sessionSelectionSequence.current[agentId] || 0)+1;
    sessionSelectionSequence.current[agentId]=sequence;
    delete confirmedSelectionRef.current[agentId];
    const readLifecycleId = () => {
      const id = agentsRef.current.find(candidate => candidate.id === agentId)?.agent_lifecycle_id;
      return typeof id === 'string' ? id.trim() : '';
    };
    const lifecycle = readLifecycleId();
    sessionViewsRef.current.remember(namespace,agentId,stateMapRef.current[agentId]);
    sessionViewsRef.current.select(namespace,agentId,sessionId);
    const cached = sessionViewsRef.current.get(namespace, agentId, sessionId);
    let initial = cached || { sessionId, messages: [], historyStatus: 'loading' };
    if (continuation && (!cached || cached.contextGeneration <= continuation.contextGeneration)) {
      const { contextGeneration, messages } = continuation;
      if (initial.contextGeneration !== contextGeneration) {
        initial = { sessionId, contextGeneration, messages: [], historyStatus: 'loading' };
      }
      // Carry the live card into the selected view while its transcript loads.
      // The original command Message stays in the Session that published it.
      initial = {
        ...initial,
        messages: mergeCommandMenuMessages(
          initial.messages || [], projectCommandMessages(messages, initial),
        ),
      };
    }
    stateMapRef.current={...stateMapRef.current,[agentId]:initial};
    setStateMap(previous => ({...previous,[agentId]:initial}));
    if (!isCurrent()) throw new Error('chat_connection_changed');
    // Fence outstanding Agent reads before adopting a confirmed canonical Session.
    const payload = await fetchForegroundJson(
      `/api/transcript/${encodeURIComponent(agentId)}?limit=${INITIAL_TRANSCRIPT_LIMIT}&session_id=${encodeURIComponent(sessionId)}`,
    );
    if (!isCurrent() || sequence !== sessionSelectionSequence.current[agentId]) throw new Error('chat_connection_changed');
    if (payload.session_id !== sessionId || !Number.isSafeInteger(payload.context_generation)
        || readLifecycleId() !== lifecycle) {
      throw new Error('chat_session_changed');
    }
    const current = stateMapRef.current[agentId] || { messages:[] };
    const next = reconcileFrontendAnswerFinals(reconcileTranscriptRequests(applyTranscriptSnapshot(current,
      { status:'ready', messages:decodeTranscript(payload), offset:transcriptOffset(payload.offset,null),
        ...transcriptScope(payload), payload }, current.messages), payload));
    const pollKey = conversationPollKey(agentId, next);
    pollOffsets.current[pollKey] = transcriptOffset(payload.offset);
    if (Number.isSafeInteger(payload.message_cursor)) messageCursors.current[pollKey] = payload.message_cursor;
    else delete messageCursors.current[pollKey];
    delete transcriptSnapshotRequired.current[pollKey];
    delete transcriptNextPollAt.current[pollKey];
    confirmedSelectionRef.current[agentId] = { namespace, sessionId, lifecycle };
    stateMapRef.current = { ...stateMapRef.current, [agentId]:next };
    setStateMap(previous => ({ ...previous, [agentId]:next }));
    return next;
  }

  async function refreshCommandMetadata() {
    const generation = runtimeGeneration.current;
    const connectionId = activeConnectionRef.current;
    const [config, sessionData] = await Promise.all([fetchJson('/api/config'), fetchJson('/api/sessions')]);
    if (generation !== runtimeGeneration.current || connectionSelectingRef.current
        || connectionId !== activeConnectionRef.current
        || (config.hashi?.active_connection || 'default') !== connectionId) return;
    // No transcript/project-log reload, draft reset, or command registry rebuild.
    // Reading these existing projections also catches cross-Agent actions such
    // as Start, which need not change the clicked Agent's own metadata.
    hydrateAgents(config.agents || []);
    setSessions(sessionData.sessions || {});
  }

  const runCommandInteraction = useCallback(async (agentId, operation) => {
    const generation = runtimeGeneration.current;
    const connectionId = hashi.active_connection;
    if (!connectionId || connectionSelectingRef.current) {
      throw Object.assign(new Error('command_menu_remote_required'), { code: 'command_menu_remote_required' });
    }
    const commandView=stateMapRef.current[agentId] || {};
    const { payload, ok } = await requestCommandUI(agentId, operation, { connectionId, language,
      sessionId:commandView.sessionId,contextGeneration:commandView.contextGeneration });
    if (generation !== runtimeGeneration.current || connectionId !== activeConnectionRef.current
        || connectionSelectingRef.current) {
      throw Object.assign(new Error('command_menu_connection_changed'), { code: 'command_menu_connection_changed' });
    }
    if (operation.op !== 'catalogue') {
      appendCommandMessages(agentId, payload.messages || [], commandView);
    }
    if (!ok) {
      const code = payload.error_code || 'command_menu_outcome_unknown';
      throw Object.assign(new Error(code), { code });
    }
    const retrieval=getfilePresentation(payload,{agentId,connectionId,view:commandView});
    if (retrieval) {
      setFileRetrieval(retrieval);
      requestTranscriptRefresh(agentId, getfileRefreshScope(retrieval), 'getfile');
    }
    const reboot = rebootOperationFromCommandResult(payload);
    if (reboot) {
      const completed = await trackSystemRestart(reboot, agentId, () =>
        generation === runtimeGeneration.current && connectionId === activeConnectionRef.current
        && !connectionSelectingRef.current);
      if (rebootOperationNeedsObservation(completed)) return payload;
      if (!rebootOperationSucceeded(completed)) {
        throw Object.assign(new Error(String(completed?.reason || 'system_restart_failed')), {
          code: 'system_restart_failed',
        });
      }
    }
    if (ok && operation.op === 'act') {
      // A Session command may have bound another Session on this channel. The
      // user's explicit choice here would otherwise keep pointing at the old
      // one, so the confirmation card, the next refresh and the next archive
      // would all act on a Session the user has left. Follow the server's own
      // record through the ordinary Session-selection flow.
      const adopted = commandSessionAdoption(payload, commandView);
      const currentView = stateMapRef.current[agentId] || {};
      if (adopted && currentView.sessionId === commandView.sessionId
          && currentView.contextGeneration === commandView.contextGeneration) {
        const messages = (payload.messages || []).filter(message =>
          message?.command_ui?.menu_id === operation.menu_id && message.op !== 'delete');
        try {
          await selectConversationSession(agentId, adopted.sessionId, { ...adopted, messages });
        }
        catch (error) {
          reportRuntimeEvent('command_session_adoption_failed', {
            exception_type: exceptionType(error),
          });
        }
      }
      try { await refreshCommandMetadata(); }
      catch (error) { reportRuntimeEvent('command_refresh_failed', { exception_type: exceptionType(error) }); }
    }
    return payload;
  }, [language, hashi.active_connection]);

  async function reopenFileRetrieval(result) {
    const operation = getfileRecoveryOperation(result, {
      connectionId: activeConnectionRef.current, view: stateMapRef.current[result?.agentId],
    });
    if (connectionSelectingRef.current || !operation) {
      throw Object.assign(new Error('command_menu_connection_changed'), { code: 'command_menu_connection_changed' });
    }
    return runCommandInteraction(result.agentId, operation);
  }

  function getBridgeCommandAgentId(action) {
    const usableAgents = agents.filter((agent) => (
      agentSupportsSystemRestart(agent, commandMap, action)
    ));
    // Prefer an online Agent over an offline one: recovery must not depend on
    // the health of the component being recovered, but should still dispatch
    // through the most available Agent. Offline-but-active Agents remain
    // eligible when nothing online can carry the command.
    const ordered = orderSystemRestartAgents(usableAgents, {
      activeId: telegramActiveId,
      selectedIds: selectedAgents.map((record) => record.id),
    });
    return ordered[0]?.id || null;
  }

  function trackSystemRestart(operation, sourceAgentId, isCurrent) {
    if (!isCurrent()) throw Object.assign(new Error('system_restart_connection_changed'),
      { code: 'system_restart_connection_changed' });
    restartTarget.current = { operationId: operation.operation_id, sourceAgentId,
      connectionId: activeConnectionRef.current, endpoint: activeEndpointRef.current || '',
      generation: runtimeGeneration.current };
    saveRestartReference({ connectionId: activeConnectionRef.current,
      endpoint: activeEndpointRef.current || '', namespace: hashi.authorization_namespace,
      instance: hashi.authenticated_instance_id }, operation, sourceAgentId);
    setPendingRestartReference(true);
    setRestartProgress(operation);
    reportRuntimeEvent('lifecycle_operation_received', { operation_id: operation.operation_id,
      phase: operation.phase, status: operation.status, sequence: operation.latest_sequence });
    return operation;
  }

  async function handleSystemRestart(action) {
    const plan = systemRestartPlan(action);
    if (!plan) {
      throw Object.assign(new Error('system_restart_invalid'), { code: 'system_restart_invalid' });
    }
    if (systemRestartInFlight.current) {
      throw Object.assign(new Error('system_restart_busy'), { code: 'system_restart_busy' });
    }
    const agentId = getBridgeCommandAgentId(plan.action);
    if (!agentId) {
      reportRuntimeEvent('system_restart_unavailable', { action: plan.action, reason: 'no_agent' });
      throw Object.assign(new Error('system_restart_unavailable'), { code: 'system_restart_unavailable' });
    }
    systemRestartInFlight.current = true;
    setRestartAction(plan.action);
    setRestartProgress(null);
    reportRuntimeEvent('system_restart_started', { action: plan.action });
    const generation = runtimeGeneration.current;
    const connectionId = activeConnectionRef.current;
    const isCurrent = () => generation === runtimeGeneration.current
      && connectionId === activeConnectionRef.current && !connectionSelectingRef.current;
    try {
      const result = await runAgentCommand(agentId, plan.command, {
        refreshAfter: false, trackRestart: false, preserveEnvelope: plan.action === 'cold',
      });
      if (plan.action === 'cold') {
        const admission = coldRestartAdmission(result);
        if (!admission.accepted) {
          throw Object.assign(new Error(admission.reason), {
            code: 'system_restart_not_accepted',
          });
        }
        const operation = rebootOperationFromCommandResult(result);
        if (!operation) throw Object.assign(new Error('system_restart_operation_identity_unavailable'),
          { code: 'system_restart_operation_identity_unavailable' });
        trackSystemRestart(operation, agentId, isCurrent);
        reportRuntimeEvent('system_restart_accepted', { action: plan.action,
          operation_id: operation.operation_id });
        return;
      }
      const operation = rebootOperationFromCommandResult(result);
      if (!operation) {
        throw Object.assign(new Error('system_restart_operation_identity_unavailable'), {
          code: 'system_restart_operation_identity_unavailable',
        });
      }
      const completed = await trackSystemRestart(operation, agentId, isCurrent);
      if (rebootOperationNeedsObservation(completed)) {
        reportRuntimeEvent('system_restart_accepted', { operation_id: completed.operation_id });
        return;
      }
      if (!rebootOperationSucceeded(completed)) {
        throw Object.assign(new Error(String(completed?.reason || 'system_restart_failed')), {
          code: 'system_restart_failed',
        });
      }
      reportRuntimeEvent('system_restart_completed', {
        action: plan.action,
        operation_id: operation.operation_id,
      });
      try { await loadAgents(false); }
      catch (error) {
        reportRuntimeEvent('system_restart_refresh_failed', { exception_type: exceptionType(error) });
      }
    } catch (error) {
      setRestartProgress((previous) => previous && (!rebootOperationTerminal(previous)
        || (rebootOperationSucceeded(previous) && previous.connection_restored !== true))
        ? { ...previous, observation: 'unknown' } : previous);
      reportRuntimeEvent('system_restart_failed', {
        action: plan.action,
        exception_type: exceptionType(error),
      });
      throw error;
    } finally {
      systemRestartInFlight.current = false;
      setRestartAction(null);
    }
  }

  useEffect(() => {
    if (verifiedRouteGeneration !== runtimeGeneration.current
        || !hashi.authenticated_instance_id || !hashi.authorization_namespace) return;
    const scope = { connectionId: hashi.active_connection, endpoint: currentConnectionEndpoint,
      namespace: hashi.authorization_namespace, instance: hashi.authenticated_instance_id };
    const reference = readRestartReference(scope);
    if (reference && staleColdRestart({ ...reference, operation_id: reference.operationId })) {
      clearRestartReference(scope, reference.operationId);
      setPendingRestartReference(false);
      reportRuntimeEvent('system_restart_progress_unavailable',
        { operation_id: reference.operationId, exception_type: 'StaleObservation' });
      return;
    }
    const target = restartTarget.current;
    if (!target && reference) {
      restartTarget.current = { ...reference, generation: runtimeGeneration.current };
      setRestartProgress({ action: reference.action, kind: reference.kind, mode: reference.mode,
        operation_id: reference.operationId, source_agent: reference.sourceAgentId,
        status: 'running', terminal: false, observation: 'unknown' });
      setPendingRestartReference(true);
    } else if (target?.connectionId === scope.connectionId && restartProgress?.operation_id === target.operationId) {
      const pending = rebootOperationNeedsObservation(restartProgress);
      if (pending) saveRestartReference(scope, restartProgress, target.sourceAgentId);
      else clearRestartReference(scope, target.operationId);
      setPendingRestartReference(pending);
    } else setPendingRestartReference(false);
  }, [hashi.active_connection, currentConnectionEndpoint, hashi.authorization_namespace,
    hashi.authenticated_instance_id, verifiedRouteGeneration, restartProgress]);

  useEffect(() => { restartProgressRef.current = restartProgress; }, [restartProgress]);

  useEffect(() => {
    const target = restartTarget.current;
    if (!target || target.operationId !== restartProgress?.operation_id) return undefined;
    // A retry the instance accepted re-queues the catch-up on the same
    // operation. Its receipt still reads as settled, so this effect would never
    // ask again and the operator would never see the recovery. Read it at least
    // once after the retry; the receipt, not the click, decides the outcome.
    const forceInitialRead = restartObservationForceRef.current === true;
    restartObservationForceRef.current = false;
    let stopped = false;
    let stopPolling = () => {};
    const isCurrent = () => !stopped && restartTarget.current === target
      && target.connectionId === activeConnectionRef.current
      && target.generation === runtimeGeneration.current && !connectionSelectingRef.current;
    const stopObservation = () => {
      stopped = true;
      stopPolling();
      if (restartReceiptObserver.current === target) restartReceiptObserver.current = null;
    };
    const expireObservation = current => {
      stopObservation();
      clearRestartReference({ connectionId: target.connectionId, endpoint: target.endpoint,
        namespace: hashi.authorization_namespace, instance: hashi.authenticated_instance_id }, target.operationId);
      restartTarget.current = null;
      setPendingRestartReference(false);
      setRestartProgress(previous => {
        if (previous?.operation_id !== current.operation_id) return previous;
        const latest = reconcileRebootOperation(previous, current);
        return staleColdRestart(latest) ? { ...latest, observation: 'unknown' } : latest;
      });
      reportRuntimeEvent('system_restart_progress_unavailable',
        { operation_id: target.operationId, exception_type: 'StaleObservation' });
    };
    if (staleColdRestart(restartProgress)) {
      if (isCurrent()) expireObservation(restartProgress);
      return undefined;
    }
    if (!forceInitialRead && !rebootOperationNeedsObservation(restartProgress)) return undefined;
    let unavailable = false;
    let lastKey = '';
    const observationStartedAt = Date.now();
    const observer = createRebootOperationObserver({
      operation: restartProgress, isCurrent, forceInitialRead,
      read: (after, { signal }) => fetchJson('/api/runtime/reboot/operations/' + encodeURIComponent(target.operationId)
        + '?agent_id=' + encodeURIComponent(target.sourceAgentId)
        + '&connection_id=' + encodeURIComponent(target.connectionId) + '&after_sequence=' + after,
        { cache: 'no-store', signal }),
      onObservation: current => {
        if (staleColdRestart(current)) {
          expireObservation(current);
          return;
        }
        unavailable = false;
        const key = JSON.stringify([current.latest_sequence, current.connection_restored, current.status]);
        if (key !== lastKey) {
          lastKey = key;
          reportRuntimeEvent('lifecycle_operation_received', { operation_id: current.operation_id,
            phase: current.phase, status: current.status, sequence: current.latest_sequence,
            connection_restored: current.connection_restored });
        }
        setRestartProgress(previous => retainEqualJson(previous, reconcileRebootOperation(previous, current)));
        if (!rebootOperationNeedsObservation(current)) {
          stopObservation();
          requestTranscriptRefresh(target.sourceAgentId);
          // The reboot can succeed while its Remote stays behind. Reporting a
          // clean completion then would tell the operator everything settled
          // while the gateway they are connected through is still on old code.
          const remoteStatus = String(current?.remote?.status || '').toLowerCase();
          const remoteUnsettled = remoteStatus === 'failed' || remoteStatus === 'unconfirmed';
          reportRuntimeEvent(!rebootOperationSucceeded(current) ? 'system_restart_failed'
            : (remoteUnsettled ? 'system_restart_remote_unsettled' : 'system_restart_completed'),
          { operation_id: current.operation_id, status: current.status,
            ...(remoteUnsettled ? { remote_status: remoteStatus } : {}) });
          void loadAgents(false).catch(error => reportRuntimeEvent('system_restart_refresh_failed',
            { exception_type: exceptionType(error) }));
        }
      },
      onUnavailable: error => {
        if (!unavailable) reportRuntimeEvent('system_restart_progress_unavailable',
          { operation_id: target.operationId, exception_type: exceptionType(error) });
        unavailable = true;
        setRestartProgress(previous => previous?.operation_id === target.operationId
          ? { ...previous, observation: 'unknown' } : previous);
      },
    });
    restartReceiptObserver.current = target;
    stopPolling = startVisibleTaskPolling(() => observer.poll(),
      () => rebootReconnectPollInterval(observationStartedAt));
    if (stopped) stopPolling();
    return () => {
      stopObservation();
      observer.dispose();
    };
  }, [restartProgress?.operation_id, hashi.active_connection, currentConnectionEndpoint,
    hashi.authorization_namespace, hashi.authenticated_instance_id, verifiedRouteGeneration, refreshMode,
    restartObservationEpoch]);

  const acknowledgeRestartPresentation = useCallback(async (operationId, sequence, messageId) => {
    const target = restartTarget.current;
    reportRuntimeEvent('lifecycle_notice_painted', { operation_id: operationId, sequence });
    const key = `${operationId}:${sequence}`;
    if (!target || target.operationId !== operationId || presentationAcksInFlight.current.has(key)
        || target.connectionId !== activeConnectionRef.current || target.generation !== runtimeGeneration.current
        || connectionSelectingRef.current) return;
    presentationAcksInFlight.current.add(key);
    try {
      const payload = await fetchJson(`/api/runtime/reboot/operations/${encodeURIComponent(operationId)}/presentation-ack`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: target.sourceAgentId, sequence, message_id: messageId, connection_id: target.connectionId }),
      });
      const confirmed = rebootOperationFromCommandResult(payload);
      if (!confirmed || confirmed.operation_id !== operationId) {
        throw new Error('system_restart_operation_identity_unavailable');
      }
      if (target === restartTarget.current && target.connectionId === activeConnectionRef.current) {
        setRestartProgress((current) => reconcileRebootOperation(current, confirmed));
      }
      reportRuntimeEvent('system_restart_notice_presented', { operation_id: operationId, sequence });
    } catch (error) {
      // Idempotent ACK may be retried; the reboot command itself never is.
      presentationAcksInFlight.current.delete(key);
      reportRuntimeEvent('system_restart_notice_ack_unavailable', { operation_id: operationId, exception_type: exceptionType(error) });
    }
  }, []);

  useEffect(() => {
    const connectionId = hashi.active_connection;
    const endpoint = currentConnectionEndpoint;
    const priorTarget = restartTarget.current;
    if (priorTarget && (priorTarget.connectionId !== connectionId || priorTarget.endpoint !== endpoint
        || priorTarget.generation !== runtimeGeneration.current)) {
      restartTarget.current = null;
      discoveredReboots.current.delete([connectionId, endpoint].join(':'));
      setRestartProgress(null);
    }
    // The fast connection registry can arrive before the verified config.
    // Its first discovery read would be discarded, then sleep for 120 seconds.
    // Retry immediately when that snapshot establishes the route and identity.
    if (!connectionId || verifiedRouteGeneration !== runtimeGeneration.current
        || activeConnectionRef.current !== connectionId
        || activeEndpointRef.current !== endpoint) return undefined;
    const generation = runtimeGeneration.current;
    const scope = `${connectionId}:${endpoint}`;
    let stopped = false;
    let initialObservation = true;
    let discoveryInterval = 1_000;
    const isCurrent = () => !stopped && generation === runtimeGeneration.current
      && connectionId === activeConnectionRef.current && endpoint === activeEndpointRef.current && !connectionSelectingRef.current;
    const poll = async () => {
      try {
        // An active receipt reader owns the operation it is reading, but it must
        // not blind this connection to what happens next: another entry point can
        // start a newer reboot here, and that operation has to be able to replace
        // the warning the older one left. Only the operation under observation is
        // skipped, and discovery keeps running for anything else.
        //
        // That ownership ends where the reader's ability to make progress ends.
        // Its reads are bounded, so a short disconnect can use them all up while
        // the answer is still on its way; holding the operation afterwards would
        // hand discovery a result it is then required to throw away, and a
        // warning that has genuinely cleared would never leave the screen.
        const observerTarget = restartReceiptObserver.current;
        const presented = restartProgressRef.current;
        const observed = observerTarget?.connectionId === connectionId
          && rebootObservationOwns(presented, observerTarget.operationId)
          ? observerTarget.operationId : '';
        const payload = await fetchBackgroundJson(`/api/runtime/reboot/operations?connection_id=${encodeURIComponent(connectionId)}`, { cache: 'no-store' });
        if (!isCurrent() || payload.ok !== true || !Array.isArray(payload.operations)) return;
        const seen = discoveredReboots.current.get(scope) || new Set();
        discoveredReboots.current.set(scope, seen);
        const operation = rebootDiscoveryCandidate(
          payload.operations.map(rebootOperationFromCommandResult)
            .filter(value => value && !staleColdRestart(value)),
          { observedOperationId: observed, currentOperation: presented },
        );
        discoveryInterval = operation && !rebootOperationTerminal(operation)
          ? 1_000
          : refreshModeRebootDiscoveryInterval(refreshMode);
        const disposition = rebootDiscoveryDisposition(operation, {
          targetOperationId: restartTarget.current?.connectionId === connectionId
            ? restartTarget.current.operationId : '',
          knownOperationIds: seen,
          initialObservation,
          restartInFlight: systemRestartInFlight.current,
          currentOperation: presented,
        });
        initialObservation = false;
        if (!operation) return;
        if (disposition === 'reconcile') {
          setRestartProgress(previous => previous?.operation_id === operation.operation_id
            ? retainEqualJson(previous, reconcileRebootOperation(previous, operation)) : previous);
          return;
        }
        if (disposition === 'ignore') return;
        seen.add(operation.operation_id);
        if (seen.size > 50) seen.delete(seen.values().next().value);
        if (disposition === 'remember') return;
        const sourceAgentId = operation.source_agent;
        if (!sourceAgentId) return;
        restartTarget.current = { operationId: operation.operation_id, sourceAgentId, connectionId, endpoint, generation };
        setRestartProgress(operation);
        requestTranscriptRefresh(sourceAgentId);
      } catch {
        // A planned disconnect preserves the lifecycle; absence is not success.
      }
    };
    reportRuntimeEvent('lifecycle_discovery_started', { connection_id: connectionId, runtime_generation: generation });
    const stopPolling = startVisibleTaskPolling(poll, () => discoveryInterval);
    return () => { stopped = true; stopPolling(); };
  }, [hashi.active_connection, currentConnectionEndpoint,
    hashi.authorization_namespace, hashi.authenticated_instance_id, verifiedRouteGeneration, refreshMode]);

  /**
   * Read the receipt of the operation on screen again, even when it already
   * looks settled. The instance's answer to an operator retry is a new catch-up
   * on the same operation; without this the panel would keep showing the old
   * failure forever.
   */
  const resumeRestartObservation = useCallback(() => {
    if (!restartTarget.current) return false;
    restartObservationForceRef.current = true;
    setRestartObservationEpoch(value => value + 1);
    return true;
  }, []);

  const dismissRestartProgress = useCallback(operationId => {
    const target = restartTarget.current;
    if (operationId) {
      // A reconnect can retire the polling target immediately before the
      // success banner's timer fires. Remember the dismissal in the active
      // connection scope so discovery cannot present the same receipt again.
      const dismissedScope = target?.operationId === operationId
        ? target
        : { connectionId: activeConnectionRef.current, endpoint: activeEndpointRef.current || '' };
      const scope = dismissedScope.connectionId
        ? `${dismissedScope.connectionId}:${dismissedScope.endpoint}` : '';
      const seen = scope ? (discoveredReboots.current.get(scope) || new Set()) : null;
      if (seen) {
        seen.add(operationId);
        if (seen.size > 50) seen.delete(seen.values().next().value);
        discoveredReboots.current.set(scope, seen);
      }
    }
    if (!operationId || target?.operationId === operationId) {
      restartTarget.current = null;
    }
    setRestartProgress(previous => !operationId || previous?.operation_id === operationId ? null : previous);
  }, []);

  function connectionSnapshot() {
    return {
      activeConnection: activeConnectionRef.current,
      activeEndpoint: activeEndpointRef.current,
      agents,
      backendCatalogue,
      creationBackendCatalogue,
      commandMap,
      hashi,
      panelOrder,
      selected,
      sessions,
      stateMap,
      system,
      telegramActiveId,
      pollOffsets: { ...pollOffsets.current },
      messageCursors: { ...messageCursors.current },
      transcriptFailureCounts: { ...transcriptFailureCounts.current },
      transcriptNextPollAt: { ...transcriptNextPollAt.current },
      transcriptSnapshotRequired: { ...transcriptSnapshotRequired.current },
      transcriptDiscoveryPending: { ...transcriptDiscoveryPending.current },
      activityMissingCounts: { ...activityMissingCounts.current },
      olderHistoryLoading: { ...olderHistoryLoadingRef.current },
    };
  }

  function restoreConnectionSnapshot(snapshot) {
    if (!snapshot) return;
    activeConnectionRef.current = snapshot.activeConnection;
    activeEndpointRef.current = snapshot.activeEndpoint;
    setVerifiedRouteGeneration(runtimeGeneration.current);
    pollOffsets.current = { ...snapshot.pollOffsets };
    messageCursors.current = { ...snapshot.messageCursors };
    transcriptFailureCounts.current = { ...snapshot.transcriptFailureCounts };
    transcriptNextPollAt.current = { ...snapshot.transcriptNextPollAt };
    transcriptSnapshotRequired.current = { ...snapshot.transcriptSnapshotRequired };
    transcriptDiscoveryPending.current = { ...snapshot.transcriptDiscoveryPending };
    activityMissingCounts.current = { ...snapshot.activityMissingCounts };
    olderHistoryLoadingRef.current = { ...snapshot.olderHistoryLoading };
    pendingVoiceSpeech.current.clear();
    agentsRef.current = snapshot.agents;
    stateMapRef.current = snapshot.stateMap;
    setAgents(snapshot.agents);
    setBackendCatalogue(snapshot.backendCatalogue);
    setCreationBackendCatalogue(snapshot.creationBackendCatalogue);
    setCommandMap(snapshot.commandMap);
    setHashi(snapshot.hashi);
    setPanelOrder(snapshot.panelOrder);
    setSelected(snapshot.selected);
    setSessions(snapshot.sessions);
    setStateMap(snapshot.stateMap);
    setSystem(snapshot.system);
    persistTelegramActiveIdRef.current = true;
    telegramActiveIdRef.current = snapshot.telegramActiveId;
    setTelegramActiveId(snapshot.telegramActiveId);
    setRefreshing(false);
  }

  async function postHashiConnectionSelection(connectionId) {
    return fetchJson(`/api/hashi/connections/${encodeURIComponent(connectionId)}/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  }

  function requireSelectedConnection(payload, connectionId, { requireOnline = true } = {}) {
    if (payload?.active_connection !== connectionId) {
      throw Object.assign(new Error('hashi_connection_selection_mismatch'), {
        code: 'hashi_connection_selection_mismatch',
      });
    }
    if (requireOnline && payload?.probe?.online !== true) {
      throw Object.assign(new Error('hashi_connection_probe_failed'), {
        code: 'hashi_connection_probe_failed',
      });
    }
    return payload;
  }

  async function rollbackHashiConnection(snapshot) {
    const previousId = String(snapshot?.hashi?.active_connection || '');
    if (!previousId) return false;
    const payload = await postHashiConnectionSelection(previousId);
    requireSelectedConnection(payload, previousId, { requireOnline: false });
    restoreConnectionSnapshot(snapshot);
    return true;
  }

  async function selectHashiConnection(connectionId, options = {}) {
    const id = String(connectionId || '').trim();
    const retry = options.retry === true;
    if (!id || (!retry && id === hashi.active_connection) || connectionSelectingRef.current) return false;

    const snapshot = retry && connectionSnapshotRef.current
      ? connectionSnapshotRef.current
      : connectionSnapshot();
    connectionSnapshotRef.current = snapshot;
    const target = (hashi.connections || snapshot.hashi?.connections || [])
      .find((connection) => connection.id === id);
    const previousId = String(snapshot.hashi?.active_connection || '');
    const previous = snapshot.hashi?.connections?.find((connection) => connection.id === previousId);
    const attempt = ++connectionTransitionAttempt.current;
    const transition = {
      status: 'switching',
      phase: 'connecting',
      attempt,
      startedAt: Date.now(),
      targetId: id,
      targetLabel: target?.display_name || id,
      previousId,
      previousLabel: previous?.display_name || previousId || 'HASHI',
    };

    connectionSelectingRef.current = true;
    runtimeGeneration.current += 1;
    conversationPreviewNavigationEpoch.current += 1;
    refreshSequence.current += 1;
    refreshInFlight.current = false;
    setRefreshing(false);
    publishConnectionTransition(transition);
    reportRuntimeEvent('hashi_connection_select_started', {
      connection_id: id,
      attempt,
      retry,
    });
    try {
      const payload = requireSelectedConnection(await postHashiConnectionSelection(id), id);
      publishConnectionTransition({ ...transition, phase: 'loading' });

      pollOffsets.current = {};
      messageCursors.current = {};
      transcriptFailureCounts.current = {};
      transcriptNextPollAt.current = {};
      transcriptSnapshotRequired.current = {};
      transcriptDiscoveryPending.current = {};
      activityMissingCounts.current = {};
      pendingVoiceSpeech.current.clear();
      olderHistoryLoadingRef.current = {};
      stateMapRef.current = {};
      activeConnectionRef.current = id;
      commandLoadInFlight.current.clear();
      commandLoaded.current.clear();
      commandCatalogues.current.clear();
      commandAvailability.current.clear();
      activeEndpointRef.current = payload.connections?.find(item => item.id === id)?.remote_url || null;
      setStateMap({});
      setSystem(null);
      setSessions({});
      setCommandMap({});

      const loaded = await loadAgents(true, {
        allowDuringConnectionSelection: true,
        expectedConnection: id,
        resetSelection: true,
      });
      if (!loaded) {
        throw Object.assign(new Error('hashi_connection_workspace_not_ready'), {
          code: 'hashi_connection_workspace_not_ready',
        });
      }

      publishConnectionTransition({ ...transition, phase: 'preparing' });
      await afterWorkbenchPaint();
      connectionSelectingRef.current = false;
      connectionSnapshotRef.current = null;
      publishConnectionTransition(null);
      reportRuntimeEvent('hashi_connection_select_completed', {
        connection_id: id,
        attempt,
        duration_ms: Date.now() - transition.startedAt,
        agent_count: loaded.agentCount,
      });
      return true;
    } catch (error) {
      reportRuntimeEvent('hashi_connection_select_failed', {
        connection_id: id,
        attempt,
        exception_type: exceptionType(error),
        error_code: error?.code || null,
      });
      runtimeGeneration.current += 1;
      conversationPreviewNavigationEpoch.current += 1;
      refreshSequence.current += 1;
      refreshInFlight.current = false;
      setRefreshing(false);
      let rollbackReady = false;
      try {
        rollbackReady = await rollbackHashiConnection(snapshot);
        reportRuntimeEvent('hashi_connection_rollback_completed', {
          connection_id: previousId,
          failed_target_connection_id: id,
        });
      } catch (rollbackError) {
        reportRuntimeEvent('hashi_connection_rollback_failed', {
          connection_id: previousId,
          failed_target_connection_id: id,
          exception_type: exceptionType(rollbackError),
        });
      }
      connectionSelectingRef.current = false;
      publishConnectionTransition({
        ...transition,
        status: 'failed',
        phase: 'failed',
        rollbackReady,
        errorCode: error?.code || error?.message || 'hashi_connection_failed',
      });
      return false;
    }
  }

  async function dismissConnectionTransition() {
    const transition = connectionTransitionRef.current;
    if (!transition || transition.status !== 'failed' || connectionSelectingRef.current) return;
    if (transition.rollbackReady) {
      connectionSnapshotRef.current = null;
      publishConnectionTransition(null);
      return;
    }
    const snapshot = connectionSnapshotRef.current;
    if (!snapshot?.hashi?.active_connection) return;
    connectionSelectingRef.current = true;
    runtimeGeneration.current += 1;
    conversationPreviewNavigationEpoch.current += 1;
    refreshSequence.current += 1;
    publishConnectionTransition({
      ...transition,
      status: 'switching',
      phase: 'connecting',
      attempt: ++connectionTransitionAttempt.current,
      startedAt: Date.now(),
      targetId: transition.previousId,
      targetLabel: transition.previousLabel,
      previousId: transition.targetId,
      previousLabel: transition.targetLabel,
    });
    try {
      await rollbackHashiConnection(snapshot);
      connectionSelectingRef.current = false;
      connectionSnapshotRef.current = null;
      publishConnectionTransition(null);
      reportRuntimeEvent('hashi_connection_rollback_completed', {
        connection_id: transition.previousId,
        source: 'user_return',
      });
    } catch (error) {
      connectionSelectingRef.current = false;
      publishConnectionTransition({ ...transition, rollbackReady: false });
      reportRuntimeEvent('hashi_connection_rollback_failed', {
        connection_id: transition.previousId,
        source: 'user_return',
        exception_type: exceptionType(error),
      });
    }
  }

  const requestTranscriptRefresh = useCallback((agentId, pinnedScope = null, reason = 'live_call') => {
    const target = resolveTranscriptRefreshTarget({
      agentId,
      pinnedScope,
      activeConnectionId: activeConnectionRef.current,
      currentState: stateMapRef.current[String(agentId || '').trim()] || {},
      conversationStates: allConversationStates(),
    });
    if (!target) return false;
    const key = conversationPollKey(target.agentId, target.state);
    transcriptSnapshotRequired.current[key] = true;
    delete transcriptNextPollAt.current[key];
    reportRuntimeEvent('transcript_refresh_requested', {
      agent_id: target.agentId,
      source: reason || 'live_call',
    });
    transcriptPollNowRef.current?.();
    return true;
  }, []);

  const selectTelegramAgent = useCallback((agentId) => {
    setTelegramActiveId(agentId);
    const normalizedAgentId = String(agentId || '').trim();
    if (!normalizedAgentId || activeConnectionRef.current === null) return;
    const state = stateMapRef.current[normalizedAgentId] || { messages: [] };
    if (!state.hasTranscriptSnapshot || state.historyStatus === 'inactive') return;
    wakeTranscriptPolling(normalizedAgentId);
    reportRuntimeEvent('transcript_foreground_refresh_requested', {
      agent_id: normalizedAgentId,
      source: 'conversation_open',
    });
    // A foreground delta bypasses a busy background scheduler. Existing text
    // remains visible; only a missing/reset cursor or an incomplete backlog
    // needs one authoritative snapshot.
    void loadForegroundTranscript(normalizedAgentId, { refreshCached: true }).catch(() => {});
  }, []);

  // Report whether the selected view is eligible for offline snapshot writes.
  // The selected view can show cached messages while confirmation is pending.
  const selectedSessions = useMemo(() => {
    const chosen = {};
    const namespace = viewNamespace();
    for (const agent of agents) {
      const sessionId = sessionViewsRef.current.selected(namespace, agent.id);
      if (!sessionId) continue;
      const recorded = confirmedSelectionRef.current[agent.id];
      const confirmed = recorded?.sessionId === sessionId && recorded.namespace === namespace;
      chosen[agent.id] = confirmed
        ? { sessionId, confirmed, lifecycle: recorded.lifecycle }
        : { sessionId, confirmed };
    }
    return chosen;
  }, [agents, stateMap, hashi.active_connection]);

  return {
    agentLifecycle,
    agents,
    backendCatalogue,
    creationBackendCatalogue,
    cancelMessage,
    commandMap,
    fileRetrieval,
    dismissFileRetrieval: () => setFileRetrieval(null),
    reopenFileRetrieval,
    connectionTransition,
    decideIngressConfirmation,
    discardPreparedMessage,
    markPreparedMessageFailed,
    dismissConnectionTransition,
    handleAgentDeleted,
    handleSystemRestart,
    acknowledgeRestartPresentation,
    dismissRestartProgress,
    resumeRestartObservation,
    hashi,
    hashiSelecting,
    hubManaged: Boolean(hubManaged || system?.hub_managed),
    hubPortalUrl: hubPortalUrl || system?.hub_portal_url || null,
    internetReachable,
    language,
    layout,
    refreshMode,
    loadOlderMessages,
    refreshAgents,
    requestTranscriptRefresh,
    refreshing,
    restartAction,
    pendingRestartReference,
    restartProgress,
    runAgentCommand,
    ensureCommandCatalogue,
    selectConversationSession,
    runCommandInteraction,
    saveAgentIdentity,
    selected,
    selectedAgents,
    selectedSessions,
    selectHashiConnection,
    prepareOutgoingMessage,
    sendMessage,
    sendVoiceMessage,
    showInactiveAgents,
    unreadByAgent, captureRendered, acknowledgeRendered, markAgentsRead,
    sessions,
    setLanguage,
    setLayout,
    setRefreshMode,
    setSelected,
    setShowInactiveAgents,
    setTelegramActiveId: selectTelegramAgent,
    setPresentedAgentIds,
    setTransientTelegramActiveId,
    setTheme,
    stateMap, recentConversationTimes,
    system,
    systemRestartAvailability: {
      hot: agents.some((agent) => agentSupportsSystemRestart(agent, commandMap, 'hot')),
      cold: agents.some((agent) => agentSupportsSystemRestart(agent, commandMap, 'cold')),
    },
    telegramActiveId,
    telegramMirror,
    theme,
    toggleAgentActive,
    trackAgentLifecycle,
    ui,
    updateAgentSelection,
  };
}
