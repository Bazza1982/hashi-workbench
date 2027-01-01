import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { RosterSections } from '../roster/RosterSections.jsx';
import { orderRosterConversationRows } from '../roster/rosterIntegrationPolicy.js';
import { getChatRuntimeText } from '../chat-panel/chatRuntimeText.js';
import { projectAgentMembers, projectRosterSections, rosterGroupLabels } from '../roster/rosterPolicy.js';
import { moveControlPanelAgentToGroup } from '../control-panel/controlPanelPolicy.js';
import { getControlPanelText } from '../control-panel/controlPanelText.js';
import { getRosterText } from '../roster/rosterText.js';
import { agentStatusTone, agentRegistryStatus } from '../agent-registry/agentRegistryPolicy.js';
import { isAgentActive } from '../workbench-runtime/runtimePolicy.js';
import { agentLifecycleFor, agentLifecyclePendingText } from '../workbench-runtime/agentLifecyclePolicy.js';
import { getAgentRegistryText } from '../agent-registry/agentRegistryText.js';
import {
  conversationLoadLabel, conversationRows, isConversationAgentWorking,
  visibleConversationRows,
} from './conversationPolicy.js';
import { useConversationListAnchor } from '../chat-panel/useConversationScroll.js';
import { emitDebugUiEvent } from '../../uiObservability.js';
import AgentLifecycleMenu from './AgentLifecycleMenu.jsx';
import { useAutoDraftReplySettings } from '../workbench-shell/autoDraftReplySettings.js';
import { getAutoDraftReplyText } from '../workbench-shell/autoDraftReplyText.js';
import ChatInsightsPanel from './ChatInsightsPanel.jsx';
import AgentNotepad from './AgentNotepad.jsx';
import { appendNotepadToDraft } from './notepadDraftHandoff.js';
import { agentNotepadText } from './agentNotepadText.js';
import { pinnedMessageScope } from './pinnedMessageSync.js';
import { insightsTranscriptRevision } from './chatInsightsPolicy.js';
import ChatPanelSeparator from './ChatPanelSeparator.jsx';
import ChatPanelToggle from './ChatPanelToggle.jsx';
import { getChatPanelText } from './chatPanelText.js';
import { chatPanelTrackStyles, resolveChatPanelLayout } from './chatPanelLayout.js';
import { useChatSearch } from '../chat-search/useChatSearch.js';
import { SearchPanel, SearchIcon } from '../chat-search/SearchPanel.jsx';
import { SearchHistory } from '../chat-search/SearchHistory.jsx';
import { searchText } from '../chat-search/searchText.js';
import {
  projectSearchContextMessages, quotedReplyFromSearchMessage, searchContextMatchesCurrentSession,
} from '../chat-search/searchNavigation.js';
import { usePinnedMessages } from './usePinnedMessages.js';
import { getMobileWorkbenchText } from '../mobile-workbench/mobileWorkbenchText.js';
import { isMobileComposerEnter, mobileMessageTime } from '../mobile-workbench/mobileLayoutPolicy.js';
import { getUnreadText, unreadAccessibleLabel } from './unreadText.js';
import {
  COMPOSER_DRAFT_CHANGED_EVENT,
  composerDraftKey,
  readComposerDraft,
  readComposerDraftActivity,
  readComposerDraftAttachments,
} from '../chat-panel/composerDraftPolicy.js';
import {
  draftAgentSetKey,
  initGlobalDraftSync,
  syncAgentsDrafts,
} from '../chat-panel/composerDraftSync.js';
import {
  detailMotionProfile,
  prefersReducedWorkbenchMotion,
} from '../ui-experience/motionPolicy.js';
import AgentAvatar from '../agent-avatar/AgentAvatar.jsx';
import AvatarControls from '../agent-avatar/AvatarControls.jsx';
import { retainedConversationIds } from './retainedConversationPolicy.js';

export default function ChatMode({
  agentLifecycle, agents, sessions, stateMap, activeAgentId, language, ui,
  connectionId, connectionScope = '', backendLabel = connectionId,
  onActiveAgentChange,
  onRunCommand, onToggleActive, renderAgentPanel,
  mobile = false, regular = false, mobilePage = 'list', visible = true,
  onMobileBack, onMobilePageChange, recentConversationTimes, unreadByAgent = {},
  onMarkGroupRead,
  showInactiveAgents = true, onShowInactiveAgentsChange,
  onOpenAgentManagement,
  readOnly = false,
  roster = null,
  liveCall = null,
  call = null,
  refreshMode = 'normal',
  panelLayout = null,
  internetReachable = true,
}) {
  const statusText = getAgentRegistryText(language);
  const groupText = getControlPanelText(language);
  const mobileText = getMobileWorkbenchText(language);
  const unreadText = getUnreadText(language);
  const rootRef = useRef(null);
  const detailMotionRef = useRef(null);
  const previousAnimatedAgentRef = useRef(activeAgentId);
  const navigationFocusRef = useRef(null);

  // The control for a side swaps between the panel header and the edge rail, so
  // the button that was pressed unmounts. Remember which side the reader just
  // toggled and hand the focus to its replacement, so a keyboard user can fold
  // and unfold a panel with consecutive Enter presses.
  const panelToggleFocusRef = useRef(null);
  const [draftsVersion, setDraftsVersion] = useState(0);
  const draftAgentKey = useMemo(() => draftAgentSetKey(agents), [agents]);
  const draftRecoveryRef = useRef(null);
  draftRecoveryRef.current = {
    connectionId, endpoint: connectionScope, agents, enabled: !readOnly,
  };

  // Desktop-only panel arrangement. Mobile and tablet widths keep the approved
  // layout untouched: the controls are not rendered and no inline width is set.
  const desktopPanels = !mobile && !regular;
  const panelText = getChatPanelText(language);
  const [panelAvailable, setPanelAvailable] = useState(() => {
    const inner = Number(globalThis.innerWidth);
    return Number.isFinite(inner) && inner > 0 ? Math.max(0, Math.round(inner - 24)) : 0;
  });

  useEffect(() => {
    if (!desktopPanels) return undefined;
    const element = rootRef.current;
    if (!element?.getBoundingClientRect) return undefined;
    const measure = () => {
      const width = Math.round(element.getBoundingClientRect().width || 0);
      if (width > 0) setPanelAvailable((previous) => (previous === width ? previous : width));
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    globalThis.addEventListener?.('resize', measure);
    return () => globalThis.removeEventListener?.('resize', measure);
  }, [desktopPanels]);

  // A saved collapse belongs to the desktop arrangement only. Below the desktop
  // breakpoint the side panels are part of the phone/tablet layout, so the
  // stored preference must never hide them: the toggle that could bring them
  // back is not rendered there.
  const panelState = desktopPanels ? (panelLayout?.layout || null) : null;
  const panels = resolveChatPanelLayout(panelState, desktopPanels ? panelAvailable : 0);
  const panelStyle = desktopPanels && panelState
    ? chatPanelTrackStyles(panelState, panelAvailable)
    : undefined;

  // A drag previews straight on the grid element so moving the pointer does not
  // re-render the whole shell; the width is committed once, on release.
  const previewPanelWidth = useCallback((side, width) => {
    const element = rootRef.current;
    if (!element?.style?.setProperty || !Number.isFinite(Number(width))) return;
    element.style.setProperty(
      side === 'left' ? '--wb-chat-panel-left-track' : '--wb-chat-panel-right-track',
      `${Math.round(Number(width))}px`,
    );
  }, []);
  const commitPanelWidth = useCallback((side, width) => {
    panelLayout?.setWidth?.(side, width);
  }, [panelLayout]);

  const togglePanelFromControl = useCallback((side) => {
    panelToggleFocusRef.current = side;
    panelLayout?.toggle?.(side);
  }, [panelLayout]);

  useEffect(() => {
    const side = panelToggleFocusRef.current;
    if (!side) return;
    panelToggleFocusRef.current = null;
    rootRef.current?.querySelector?.(`[data-panel-toggle="${side}"]`)?.focus?.();
  }, [panels.leftCollapsed, panels.rightCollapsed]);

  useEffect(() => {
    const handleDraftChange = () => setDraftsVersion((v) => v + 1);
    globalThis.addEventListener?.(COMPOSER_DRAFT_CHANGED_EVENT, handleDraftChange);
    globalThis.addEventListener?.('storage', handleDraftChange);
    const unsubGlobal = initGlobalDraftSync(handleDraftChange, {
      getRecoveryConnection: () => draftRecoveryRef.current,
    });
    return () => {
      globalThis.removeEventListener?.(COMPOSER_DRAFT_CHANGED_EVENT, handleDraftChange);
      globalThis.removeEventListener?.('storage', handleDraftChange);
      unsubGlobal?.();
    };
  }, []);

  useEffect(() => {
    if (!readOnly && visible && connectionId && draftAgentKey !== '[]') {
      void syncAgentsDrafts(connectionId, JSON.parse(draftAgentKey), connectionScope);
    }
  }, [connectionId, connectionScope, draftAgentKey, readOnly, visible]);

  useEffect(() => {
    const previousAgentId = previousAnimatedAgentRef.current;
    previousAnimatedAgentRef.current = activeAgentId;
    if (!visible || mobile || !previousAgentId || !activeAgentId || previousAgentId === activeAgentId) return undefined;
    if (prefersReducedWorkbenchMotion()) return undefined;
    const element = detailMotionRef.current;
    if (!element?.animate) return undefined;
    const profile = detailMotionProfile(regular ? 'regular' : 'wide');
    const animation = element.animate(profile.keyframes, {
      duration: profile.duration,
      easing: 'cubic-bezier(.2, 0, 0, 1)',
      fill: 'none',
    });
    animation.id = 'workbench-detail-transition';
    return () => animation.cancel();
  }, [activeAgentId, mobile, regular, visible]);

  const drafts = useMemo(() => {
    const map = {};
    if (!connectionId) return map;
    for (const agent of agents) {
      const key = composerDraftKey(connectionId, agent.id, connectionScope);
      const text = readComposerDraft(key);
      const attachments = readComposerDraftAttachments(key);
      if (text || attachments.length) {
        map[agent.id] = { text, attachments, activityAt: readComposerDraftActivity(key) };
      }
    }
    return map;
  }, [agents, connectionId, connectionScope, draftsVersion]);

  const allRows = useMemo(() => conversationRows(
    agents, stateMap, recentConversationTimes, drafts,
  ), [agents, stateMap, recentConversationTimes, drafts]);
  const rows = useMemo(() => orderRosterConversationRows(
    visibleConversationRows(allRows, showInactiveAgents), roster?.layout,
  ), [allRows, showInactiveAgents, roster?.layout]);
  const groupLabels = useMemo(() => rosterGroupLabels(roster?.layout,
    projectAgentMembers(agents, roster?.layout?.scope_id), getRosterText(language).ungrouped),
  [agents, roster?.layout, language]);
  const inactiveCount = useMemo(() => agents.filter((agent) => !isAgentActive(agent)).length, [agents]);
  const { listRef, onListScroll } = useConversationListAnchor(rows, visible && (!mobile || mobilePage === 'list'));
  const activeAgent = agents.find((agent) => agent.id === activeAgentId) || null;
  const {
    pinnedByAgent,
    pinMessageToTop,
    clearPinnedMessage: clearPinnedMessageForAgent,
  } = usePinnedMessages({
    agents,
    connectionId,
    connectionScope,
    readOnly,
    refreshMode,
  });
  const [conversationOpenRequest, setConversationOpenRequest] = useState(0);
  const [latestRequests, setLatestRequests] = useState({});
  const openConversation = useCallback((id) => {
    setConversationOpenRequest(value => value + 1);
    // Selecting another conversation restores its reading position. Clicking
    // the current conversation is an explicit request to return to latest.
    if (id === activeAgentId) setLatestRequests(value => ({ ...value, [id]: (value[id] || 0) + 1 }));
    onActiveAgentChange?.(id);
  }, [activeAgentId, onActiveAgentChange]);
  const search = useChatSearch({ connectionId, connectionScope, activeAgentId, mobile, visible, disabled: readOnly, onReturnCurrent: (id) => {
    setConversationOpenRequest(value => value + 1);
    onActiveAgentChange?.(id);
  } });
  const searchUi = searchText(language);
  const [quotedReply, setQuotedReply] = useState(null);
  const [retainedHistoryLocation, setHistoryLocation] = useState(null);
  useEffect(() => { setQuotedReply(null); setHistoryLocation(null); }, [connectionId, connectionScope]);
  const searchState = search.state;
  const selectedHistory = searchState.history;
  const selectedResultIndex = selectedHistory
    ? searchState.results.findIndex(row => row.result_id === selectedHistory.hit.result_id) : -1;

  // Native Back/Forward, Escape and query changes update the search client
  // directly. Retained context is presentable only for its current ready hit;
  // a stale local projection must not keep the conversation pane open.
  const historyLocation = searchState.stage === 'history' && selectedHistory?.status === 'ready'
    && retainedHistoryLocation?.resultId === selectedHistory.hit.result_id
    ? retainedHistoryLocation : null;

  useEffect(() => {
    if (searchState.stage !== 'history' || selectedHistory?.status !== 'ready' || !selectedHistory.data) return;
    const { hit, data } = selectedHistory;
    if (!data.messages?.some(message => message.message_ref === data.target_ref)) return;
    const key = [hit.result_id, data.session_id, data.context_generation, data.target_ref].join(':');
    const next = {
      key, resultId: hit.result_id, agentId: hit.agent_id, sessionId: data.session_id,
      contextGeneration: data.context_generation, targetMessageRef: data.target_ref,
      messages: projectSearchContextMessages(data),
      readOnly: !searchContextMatchesCurrentSession(data, stateMap[hit.agent_id]),
    };
    setHistoryLocation(current => current?.key === key && current.readOnly === next.readOnly ? current : next);
  }, [searchState.stage, selectedHistory, stateMap]);

  const historyAgent = historyLocation ? agents.find(item => item.id === historyLocation.agentId) || null : null;
  const presentedAgent = historyAgent || activeAgent;
  const retentionScope = `${connectionId}:${connectionScope}`;
  const [retained, setRetained] = useState({ scope: retentionScope, ids: [] });
  const retainedIds = retainedConversationIds(retained.scope === retentionScope ? retained.ids : [],
    presentedAgent?.id, agents.map(agent => agent.id));
  const retainedKey = JSON.stringify(retainedIds);
  useEffect(() => {
    setRetained(current => current.scope === retentionScope && JSON.stringify(current.ids) === retainedKey
      ? current : { scope: retentionScope, ids: JSON.parse(retainedKey) });
  }, [retentionScope, retainedKey]);
  // Moving a focused panel during roster refresh breaks native composition
  // even when React restores focus. Only the retained DOM needs a stable order.
  const retainedAgents = agents.filter(agent => retainedIds.includes(agent.id))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const effectiveMobilePage = historyLocation ? 'chat' : mobilePage;
  const showSearchResults = searchState.open && (!mobile || searchState.stage === 'results');
  const showSearchHistory = Boolean(searchState.stage === 'history' && searchState.history && !historyLocation);
  const insightsAgent = historyAgent
    || (searchState.history ? agents.find(item => item.id === searchState.history.hit.agent_id) || activeAgent : activeAgent);
  // One condition for the Agent overview: the resize handle must exist exactly
  // when the panel it resizes exists.
  const insightsPanelVisible = Boolean(insightsAgent) && !readOnly && visible && !regular;
  const insightsRefreshSignal = insightsTranscriptRevision(
    insightsAgent ? stateMap[insightsAgent.id] : null,
  );
  const [agentMenu, setAgentMenu] = useState(null);
  const [notepad, setNotepad] = useState(null);
  const notepadLabels = agentNotepadText(language);
  const noteAgent = notepad ? agents.find(agent => agent.id === notepad.agentId) : null;
  const noteScope = noteAgent && pinnedMessageScope(connectionId, noteAgent.id, connectionScope);
  // Every other Agent of this same HASHI connection is a valid destination: the scope token
  // keeps this instance's connection and endpoint and only swaps the Agent.
  const noteTransferTargets = useMemo(() => (!noteAgent ? [] : agents
    .filter(agent => agent.id !== noteAgent.id)
    .map(agent => ({
      id: agent.id,
      name: agent.displayName || agent.name || agent.id,
      scope: pinnedMessageScope(connectionId, agent.id, connectionScope),
    }))
    .filter(target => target.scope)), [agents, connectionId, connectionScope, noteAgent]);
  const noteDraftTarget = useRef(null);
  useLayoutEffect(() => {
    noteDraftTarget.current = visible && !readOnly && noteScope && noteScope === notepad?.scope ? {} : null;
    return () => { noteDraftTarget.current = null; };
  }, [visible, readOnly, noteScope, notepad]);
  const openNotepad = (agent, trigger) => {
    const scope = pinnedMessageScope(connectionId, agent?.id, connectionScope);
    if (!scope) return;
    const row = rootRef.current?.querySelectorAll('.telegram-chat-item');
    const menuTrigger = [...(row || [])].find(element => element.dataset.agentId === agent.id)
      ?.querySelector('.telegram-chat-more');
    setNotepad({ agentId: agent.id, scope, trigger: trigger || menuTrigger });
  };
  const closeNotepad = () => {
    noteDraftTarget.current = null;
    const trigger = notepad?.trigger;
    setNotepad(null);
    window.requestAnimationFrame(() => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }); });
  };
  useEffect(() => {
    if (!visible) setNotepad(null);
  }, [visible]);
  const [avatarManager, setAvatarManager] = useState({ agentId: '', request: 0 });
  const [groupMove, setGroupMove] = useState({ pending: false, error: '' });
  const groupMoveAttempt = useRef(0);
  const groupScopeRef = useRef('');
  groupScopeRef.current = JSON.stringify([connectionId, connectionScope]);
  const closeAgentMenu = useCallback(() => {
    groupMoveAttempt.current += 1;
    setGroupMove({ pending: false, error: '' });
    setAgentMenu(null);
  }, []);
  const avatarManagerAgent = avatarManager.agentId
    ? agents.find((agent) => agent.id === avatarManager.agentId) || null
    : null;
  const openAvatarManager = useCallback((agent) => {
    const agentId = String(agent?.id || '').trim();
    if (!agentId) return;
    setAvatarManager((current) => ({ agentId, request: current.request + 1 }));
  }, []);
  const closeAvatarManager = useCallback((open) => {
    if (!open) setAvatarManager((current) => ({ ...current, agentId: '' }));
  }, []);
  const openAgentMenu = useCallback((event, agent) => {
    event.preventDefault();
    setAgentMenu({ agentId: agent.id, x: event.clientX, y: event.clientY });
  }, []);
  const openAgentMenuFromTrigger = useCallback((agent, trigger) => {
    const rect = trigger?.getBoundingClientRect?.();
    if (!rect) return;
    setAgentMenu({
      agentId: agent.id,
      x: Math.max(8, rect.right - 4),
      y: Math.max(8, rect.bottom + 4),
    });
  }, []);
  const openAgentMenuFromKeyboard = useCallback((event, agent) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setAgentMenu({
      agentId: agent.id,
      x: rect.left + Math.min(rect.width, 48),
      y: rect.top + Math.min(rect.height, 48),
    });
  }, []);
  const menuAgent = agentMenu ? agents.find((agent) => agent.id === agentMenu.agentId) || null : null;
  // The per-agent override lives inside the existing agent menu: its settings
  // are read only while that menu is open, never polled in the background.
  const autoDraftMenu = useAutoDraftReplySettings({ enabled: Boolean(menuAgent) && !readOnly });
  const autoDraftText = getAutoDraftReplyText(language);
  const changeAutoDraftOverride = (agentId, value) => {
    void autoDraftMenu.save({ agents: { [agentId]: value } });
  };
  const groupSections = roster?.status === 'ready' && roster.layout?.groups?.length
    ? projectRosterSections(roster.layout, projectAgentMembers(agents, roster.layout.scope_id)).sections : [];
  const groupOptions = groupSections.map((section) => ({
    id: section.id, name: section.name || groupText.ungrouped,
  }));
  const currentGroupId = groupSections.find((section) =>
    section.members.some((member) => member.subjectId === menuAgent?.id))?.id || '';
  const moveMenuAgent = async (agent, groupId) => {
    const previous = roster?.layout;
    if (!previous || !agent?.id || groupMove.pending) return;
    const attempt = ++groupMoveAttempt.current;
    const scope = groupScopeRef.current;
    setGroupMove({ pending: true, error: '' });
    try {
      const next = moveControlPanelAgentToGroup(previous, agents, agent.id, groupId);
      if (next === previous) { closeAgentMenu(); return; }
      const result = await roster.save(next, previous.revision);
      if (groupMoveAttempt.current !== attempt || groupScopeRef.current !== scope) return;
      if (result?.ok) closeAgentMenu();
      else setGroupMove({ pending: false, error: result?.code === 'roster_revision_conflict'
        ? groupText.groupMoveConflict : groupText.groupMoveFailed });
    } catch (error) {
      if (groupMoveAttempt.current === attempt && groupScopeRef.current === scope) {
        setGroupMove({ pending: false, error: error?.code === 'roster_identity_unavailable'
          ? getRosterText(language).unverifiedMembers : groupText.groupMoveFailed });
      }
    }
  };
  const openAgentConversation = useCallback((agent) => {
    if (!agent?.id) return;
    openConversation(agent.id);
  }, [openConversation]);
  const copyAgentId = useCallback(async (agentId) => {
    const value = String(agentId || '').trim();
    if (!value || typeof document === 'undefined') return false;
    try {
      const clipboard = globalThis.navigator?.clipboard;
      if (clipboard?.writeText) {
        await clipboard.writeText(value);
        return true;
      }
      const field = document.createElement('textarea');
      field.value = value;
      field.setAttribute('readonly', '');
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.appendChild(field);
      try {
        field.select();
        return document.execCommand?.('copy') === true;
      } finally {
        field.remove();
      }
    } catch {
      return false;
    }
  }, []);
  const pinPresentedMessageToTop = useCallback((message, messageKey) => {
    if (presentedAgent) pinMessageToTop(presentedAgent, message, messageKey);
  }, [pinMessageToTop, presentedAgent]);
  const selectQuotedReply = useCallback((quote) => setQuotedReply(quote), []);
  const clearQuotedReply = useCallback(() => setQuotedReply(null), []);
  const clearPinnedMessage = useCallback(() => {
    if (!activeAgent) return;
    clearPinnedMessageForAgent(activeAgent.id);
  }, [activeAgent, clearPinnedMessageForAgent]);

  useEffect(() => { setAgentMenu(null); }, [visible, mobilePage, mobile]);
  useEffect(() => {
    // A viewport breakpoint is presentation, not navigation. Moving focus to
    // Back on rotation blurs the native IME and can commit unfinished Pinyin.
    const navigation = [mobilePage, visible, activeAgentId, searchState.open, searchState.history];
    const previous = navigationFocusRef.current;
    navigationFocusRef.current = navigation;
    if (previous && navigation.every((value, index) => value === previous[index])) return;
    if (!mobile || !visible || searchState.open || searchState.history) return;
    const target = mobilePage === 'list'
      ? rootRef.current?.querySelector('.telegram-chat-select[aria-current="true"], .telegram-chat-select')
      : rootRef.current?.querySelector('.mobile-chat-back');
    target?.focus({ preventScroll: true });
  }, [mobile, mobilePage, visible, activeAgentId, searchState.open, searchState.history]);

  const historyTotal = Math.max(searchState.found_count || 0, searchState.results.length);
  const historyPosition = searchUi.resultPosition
    .replace('{current}', String(selectedResultIndex >= 0 ? selectedResultIndex + 1 : 0))
    .replace('{total}', String(historyTotal));
  const backToSearchFromHistory = () => { setHistoryLocation(null); search.back(); };
  const returnFromHistory = () => { setHistoryLocation(null); search.returnCurrent(); };
  const selectAdjacentHistory = (delta) => {
    const row = searchState.results[selectedResultIndex + delta];
    if (!row) return;
    setHistoryLocation(null);
    search.select(row);
  };
  const quoteFromHistory = (message) => {
    if (!historyLocation) return;
    const sourceAgent = agents.find(item => item.id === historyLocation.agentId);
    const author = message.role === 'user' ? searchUi.me
      : sourceAgent?.displayName || sourceAgent?.name || sourceAgent?.id || historyLocation.agentId;
    const quote = quotedReplyFromSearchMessage({ message, location: historyLocation, author });
    if (!quote) return;
    setQuotedReply(quote);
    setHistoryLocation(null);
    search.returnCurrent();
  };

  const displayName = presentedAgent?.displayName || presentedAgent?.name || presentedAgent?.id || '';
  const session = presentedAgent ? sessions[presentedAgent.id] : null;
  const runtimeSummary = [session?.model || presentedAgent?.model, session?.effort].filter(Boolean).join(' · ');
  return (
    <main
      ref={rootRef}
      className={`telegram-layout${mobile ? ` mobile-chat-layout mobile-page-${effectiveMobilePage}` : ''}${regular ? ' regular-chat-layout' : ''}`}
      style={panelStyle}
      data-panel-left={desktopPanels && panelState ? (panels.leftCollapsed ? 'collapsed' : 'expanded') : undefined}
      data-panel-right={desktopPanels && panelState ? (panels.rightCollapsed ? 'collapsed' : 'expanded') : undefined}
      data-panel-layout={desktopPanels && panelState ? 'desktop' : undefined}
    >
      {mobile && effectiveMobilePage !== 'list' && (!searchState.open || historyLocation) && !showSearchHistory ? (
        <div className="mobile-chat-header">
          <button type="button" className="mobile-chat-back" data-ui-variant="quiet" onClick={historyLocation ? backToSearchFromHistory : onMobileBack} aria-label={mobileText.back}>‹</button>
          <button
            type="button"
            className="mobile-chat-identity"
            data-ui-variant="quiet"
            disabled={!presentedAgent || Boolean(historyLocation)}
            aria-label={`${displayName} — ${mobileText.details}`}
            onClick={() => onMobilePageChange('details')}
          >
            <strong dir="auto">{mobilePage === 'controls' ? mobileText.controls : mobilePage === 'details' ? mobileText.details : displayName}</strong>
            <small dir="auto">{mobilePage === 'chat' ? runtimeSummary : displayName}</small>
          </button>
          {!readOnly ? <button type="button" className="chat-search-button" data-ui-variant="quiet"
            aria-label={searchUi.inAgent} title={searchUi.inAgent} disabled={!presentedAgent || Boolean(historyLocation)}
            onClick={event => search.open(presentedAgent.id, event.currentTarget)}><SearchIcon /></button> : null}
          <button type="button" className="mobile-chat-tools" data-ui-variant="quiet"
            aria-label={mobileText.controls} disabled={!presentedAgent || Boolean(historyLocation)}
            onClick={() => onMobilePageChange('controls')}>⋯</button>
        </div>
      ) : null}

      <aside className="telegram-sidebar" id="chat-mode-sidebar" aria-labelledby="chat-mode-title"
        hidden={panels.leftCollapsed || (mobile && (showSearchHistory || (!showSearchResults && effectiveMobilePage !== 'list')))}>
        <div className="telegram-sidebar-header" hidden={mobile && searchState.open}>
          <span id="chat-mode-title" aria-label={mobile ? mobileText.chats : undefined}>
            {mobile ? <strong className="mobile-brand">HASHI</strong> : ui.chats}
          </span>
          {desktopPanels && panelLayout && !panels.leftCollapsed ? (
            <ChatPanelToggle
              side="left"
              label={panelText.collapseChatList}
              controls="chat-mode-sidebar"
              onToggle={togglePanelFromControl}
            />
          ) : null}
        </div>
        {!readOnly ? <button type="button" className="chat-search-entry" hidden={searchState.open}
          onClick={event => search.open(null, event.currentTarget)}><SearchIcon /><span>{searchUi.global}</span></button> : null}
        {!readOnly ? <SearchPanel search={search} agents={agents} backendLabel={backendLabel || searchUi.noConnection}
          groupLabels={groupLabels} language={language} text={searchUi} onOpenAgent={id => {
            search.client.returnCurrent(); setConversationOpenRequest(value => value + 1); onActiveAgentChange(id);
          }} /> : null}
        {(agentLifecycleFor(agentLifecycle, menuAgent?.id)?.error || agentLifecycleFor(agentLifecycle, activeAgent?.id)?.error) ? <p className="agent-lifecycle-error telegram-lifecycle-error" role="alert">{statusText.lifecycleFailed}</p> : null}
        <div id="telegram-chat-list" className="telegram-chat-list" hidden={searchState.open} ref={listRef} onScroll={onListScroll}>
          {!rows.length && !roster?.layout?.groups.length ? <p className={mobile ? 'mobile-empty' : 'telegram-chat-empty'} role="status">
            {agents.length ? ui.chatInactiveAgentsHidden : mobile ? mobileText.noAgents : statusText.empty}
          </p> : null}
          <RosterSections roster={roster} agents={agents} language={language} view="chat" unreadByAgent={unreadByAgent}
            presence={readOnly ? 'offline' : 'online'}
            onMarkGroupRead={readOnly ? undefined : onMarkGroupRead}
            revealAgentId={activeAgentId} revealRequest={conversationOpenRequest}>
          {rows.map(({ agent, preview, timestamp, hasDraft, draftText, receiptSender }) => {
            const agentSession = sessions[agent.id];
            const chatState = stateMap[agent.id];
            const receiptText = !preview && receiptSender
              ? `${getChatRuntimeText(language).chatHchatReceiptShort} · ${receiptSender}` : '';
            const loadLabel = conversationLoadLabel(chatState, ui, Boolean(preview || receiptText));
            const isCurrent = activeAgentId === agent.id;
            const state = agentRegistryStatus(agent, { internetReachable });
            const time = mobileMessageTime(timestamp, language);
            const unread = unreadByAgent[agent.id];
            const hasUnread = unread?.count > 0;
            const unreadLabel = hasUnread ? unreadAccessibleLabel(unread, unreadText) : '';
            const isWorking = isConversationAgentWorking(agent, chatState);
            const rowDisplayName = agent.displayName || agent.name || agent.id;
            return (
              <div key={agent.id} data-agent-id={agent.id} data-history-status={chatState?.historyStatus || 'loading'}
                className={`telegram-chat-item ${isCurrent ? 'active' : ''} ${isAgentActive(agent) ? '' : 'inactive'}${hasUnread ? ' is-unread' : ''}${hasDraft ? ' is-draft' : ''}`}
                onClick={(event) => {
                  if (event.target === event.currentTarget) openConversation(agent.id);
                }}
                onContextMenu={(event) => openAgentMenu(event, agent)}>
                <button type="button" className="telegram-chat-select" aria-current={isCurrent ? 'true' : undefined}
                  aria-haspopup="menu" onClick={() => openConversation(agent.id)}
                  onKeyDown={(event) => openAgentMenuFromKeyboard(event, agent)}>
                  <span className={`telegram-chat-avatar is-${state}`} aria-hidden="true">
                    <AgentAvatar agent={agent} connectionId={connectionId} connectionScope={connectionScope} fallbackLabel={rowDisplayName} readOnly={readOnly} />
                  </span>
                  <div className="telegram-chat-copy">
                    <div className="telegram-chat-item-top">
                      <span className="telegram-chat-name" dir="auto">{rowDisplayName}</span>
                      {time ? <time className="telegram-chat-time mobile-chat-time" dateTime={timestamp}>{time}</time> : null}
                      <span className="telegram-chat-state">
                        <span className={`status-dot ${agentStatusTone(agent, state)}`} aria-hidden="true" />
                        <span className="telegram-chat-state-label">{statusText[state]}</span>
                      </span>
                    </div>
                    <div className="telegram-chat-meta">{agent.engine} | {agentSession?.model || agent.model || ui.unknownModel}</div>
                    <div className="telegram-chat-preview-row">
                      <div className={`telegram-chat-preview${isWorking ? ' telegram-chat-working' : ''}`} dir="auto">
                        {isWorking ? <><span className="typing-dots" aria-hidden="true"><span /><span /><span /></span>
                          <span className="telegram-chat-working-label">{ui.chatAgentWorking}</span></> : hasDraft ? <>
                          <span className="telegram-chat-draft-prefix">{ui.chatDraftPrefix || 'Draft: '}</span>
                          <span className="telegram-chat-draft-text">{draftText}</span>
                        </> : preview || receiptText || loadLabel}
                      </div>
                      {hasUnread ? <span className="telegram-chat-unread" aria-label={unreadLabel} title={unreadLabel}>{unread.badge}</span> : null}
                    </div>
                    {preview && loadLabel ? <small className="telegram-chat-sync" title={loadLabel}>{loadLabel}</small> : null}
                    {unread?.syncError && !unread.storageError ? <small className="telegram-chat-sync" role="status">{unreadText.deviceOnly}</small> : null}
                  </div>
                </button>
                <button
                  type="button"
                  className="telegram-chat-more"
                  data-ui-variant="quiet"
                  aria-haspopup="menu"
                  aria-label={`${ui.agentMenuMore}: ${rowDisplayName}`}
                  title={ui.agentMenuMore}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    openAgentMenuFromTrigger(agent, event.currentTarget);
                  }}
                >{'\u22ef'}</button>
              </div>
            );
          })}
          </RosterSections>
        </div>
        {!mobile && !searchState.open && inactiveCount > 0 ? (
          <div className="telegram-sidebar-options">
            <button type="button" className="telegram-inactive-filter" data-ui-variant="quiet"
              aria-controls="telegram-chat-list" aria-pressed={showInactiveAgents}
              aria-label={ui.chatShowInactiveAgents} title={ui.chatShowInactiveAgents}
              onClick={() => onShowInactiveAgentsChange?.(!showInactiveAgents)}>
              <span>{statusText.inactive}</span>
              <span className="telegram-inactive-count" aria-hidden="true">{inactiveCount}</span>
            </button>
          </div>
        ) : null}
        {menuAgent && visible ? (
          <AgentLifecycleMenu agent={menuAgent}
            changing={Boolean(agentLifecycleFor(agentLifecycle, menuAgent.id)?.pending)}
            changingText={agentLifecyclePendingText(agentLifecycleFor(agentLifecycle, menuAgent.id), statusText)}
            disabled={Boolean(agentLifecycleFor(agentLifecycle, menuAgent.id)?.pending)} position={agentMenu}
            statusText={statusText} ui={ui} onClose={closeAgentMenu} onToggleActive={readOnly ? undefined : onToggleActive}
            onOpenChat={openAgentConversation} onOpenAvatarManagement={openAvatarManager}
            onOpenNotepad={connectionId ? openNotepad : undefined} notepadLabel={notepadLabels.title}
            onOpenSettings={readOnly ? undefined : onOpenAgentManagement}
            onOpenTelegram={!readOnly && onOpenAgentManagement ? (agent) => onOpenAgentManagement(agent, 'telegram') : undefined}
            onEditName={!readOnly && onOpenAgentManagement ? (agent) => onOpenAgentManagement(agent, 'rename') : undefined}
            groupOptions={groupOptions} currentGroupId={currentGroupId} groupText={groupText}
            groupPending={groupMove.pending} groupError={groupMove.error}
            onMoveGroup={roster?.status === 'ready' ? moveMenuAgent : undefined}
            onCopyId={copyAgentId}
            autoDraftValue={autoDraftMenu.settings?.agents?.[menuAgent.id] || 'inherit'}
            autoDraftText={autoDraftText}
            onAutoDraftChange={readOnly ? undefined : changeAutoDraftOverride} />
        ) : null}
      </aside>

      {mobile && mobilePage === 'controls' && activeAgent && !searchState.open && !showSearchHistory ? (
        <div className="mobile-agent-actions">
          <span>{mobileText.runtimeHint}</span>
          <button type="button" data-ui-variant="secondary"
            onClick={() => openAvatarManager(activeAgent)}>{ui.avatarManagement}</button>
          {onToggleActive ? <button type="button" data-ui-variant="secondary" disabled={Boolean(agentLifecycleFor(agentLifecycle, activeAgent.id)?.pending)}
            onClick={() => onToggleActive(activeAgent.id, !isAgentActive(activeAgent))}>
            {agentLifecycleFor(agentLifecycle, activeAgent.id)?.pending ? agentLifecyclePendingText(agentLifecycleFor(agentLifecycle, activeAgent.id), statusText) : isAgentActive(activeAgent) ? ui.deactivate : ui.activate}
          </button> : null}
          {agentLifecycleFor(agentLifecycle, activeAgent.id)?.error ? <p role="alert">{statusText.lifecycleFailed}</p> : null}
        </div>
      ) : null}

      {desktopPanels && panelLayout ? (
        <>
          {!panels.leftCollapsed ? (
            <ChatPanelSeparator
              side="left"
              label={panelText.resizeChatList}
              value={panels.leftWidth}
              otherWidth={panels.rightWidth}
              available={panelAvailable}
              onPreview={(width) => previewPanelWidth('left', width)}
              onCancel={(width) => previewPanelWidth('left', width)}
              onCommit={(width) => commitPanelWidth('left', width)}
            />
          ) : null}
          {!panels.rightCollapsed && insightsPanelVisible ? (
            <ChatPanelSeparator
              side="right"
              label={panelText.resizeAgentOverview}
              value={panels.rightWidth}
              otherWidth={panels.leftWidth}
              available={panelAvailable}
              onPreview={(width) => previewPanelWidth('right', width)}
              onCancel={(width) => previewPanelWidth('right', width)}
              onCommit={(width) => commitPanelWidth('right', width)}
            />
          ) : null}
        </>
      ) : null}

      {/* A collapsed panel keeps its own slim rail in its grid lane, so the way
          back sits exactly where the panel was and never covers the
          conversation. */}
      {desktopPanels && panelLayout && panels.leftCollapsed ? (
        <ChatPanelToggle
          side="left"
          collapsed
          label={panelText.expandChatList}
          controls="chat-mode-sidebar"
          onToggle={togglePanelFromControl}
        />
      ) : null}
      {desktopPanels && panelLayout && insightsPanelVisible && panels.rightCollapsed ? (
        <ChatPanelToggle
          side="right"
          collapsed
          label={panelText.expandAgentOverview}
          controls="chat-agent-overview"
          onToggle={togglePanelFromControl}
        />
      ) : null}

      <section
        ref={detailMotionRef}
        className="telegram-main"
        hidden={mobile && !historyLocation && !showSearchHistory && (showSearchResults || mobilePage === 'list' || mobilePage === 'details')}
        onKeyDownCapture={(event) => {
          if (mobile && isMobileComposerEnter(event)) event.stopPropagation();
        }}
      >
        {showSearchHistory ? <SearchHistory search={search} agents={agents} language={language} text={searchUi}
          onQuoteReply={(quote) => {
            setQuotedReply(quote);
            search.returnCurrent();
          }} /> : null}
        {retainedAgents.map(panelAgent => {
          const current = panelAgent.id === presentedAgent?.id;
          const displayName = panelAgent.displayName || panelAgent.name || panelAgent.id;
          return <div className="chat-search-live" key={panelAgent.id}
            data-conversation-id={panelAgent.id} hidden={!current || showSearchHistory}>
        {renderAgentPanel(panelAgent, {
          mobileComposer: current && mobile && visible && effectiveMobilePage === 'chat',
          transcriptVisible: current && visible && !showSearchHistory && (!mobile || effectiveMobilePage === 'chat')
            && (historyLocation ? historyLocation.agentId === panelAgent.id : !searchState.open),
          onSearch: readOnly ? undefined : () => search.open(panelAgent.id), searchLabel: searchUi.inAgent,
          composerPlaceholder: mobileText.messagePlaceholder.replace('{name}', displayName),
          pinnedMessage: pinnedByAgent[panelAgent.id] || null,
          onClearPinnedMessage: current ? clearPinnedMessage : undefined,
          onPinToTop: current ? pinPresentedMessageToTop : undefined,
          conversationOpenRequest: latestRequests[panelAgent.id] || 0,
          historyNavigation: historyLocation?.agentId === panelAgent.id ? {
            ...historyLocation, position: historyPosition,
            canPrevious: selectedResultIndex > 0,
            canNext: selectedResultIndex >= 0 && selectedResultIndex < searchState.results.length - 1,
            onBack: backToSearchFromHistory,
            onPrevious: () => selectAdjacentHistory(-1),
            onNext: () => selectAdjacentHistory(1),
            onCurrent: returnFromHistory,
            onQuote: quoteFromHistory,
          } : null,
          quotedReply: quotedReply?.agentId === panelAgent.id ? quotedReply : null,
          onQuotedReplyChange: selectQuotedReply,
          onClearQuotedReply: clearQuotedReply,
          quoteUi: searchUi,
          onAgentMenuRequest: openAgentMenuFromTrigger,
        })}
        </div>;
        })}
        {!presentedAgent && mobile && mobilePage !== 'list' ? <p className="mobile-empty" role="status">{mobileText.missingAgent}</p> : null}
      </section>
      {insightsPanelVisible && (!mobile || (!searchState.open && !showSearchHistory && mobilePage === 'details')) ? <ChatInsightsPanel id="chat-agent-overview" hidden={panels.rightCollapsed} agent={insightsAgent} connectionId={connectionId} connectionScope={connectionScope} language={language} onRunCommand={readOnly ? undefined : onRunCommand} ui={ui} refreshMode={refreshMode} refreshSignal={insightsRefreshSignal}
        onOpenNotepad={connectionId ? openNotepad : undefined} notepadLabel={notepadLabels.title}
        panelToggle={desktopPanels && panelLayout && !panels.rightCollapsed ? (
          <ChatPanelToggle
            side="right"
            label={panelText.collapseAgentOverview}
            controls="chat-agent-overview"
            onToggle={togglePanelFromControl}
          />
        ) : null} /> : null}
      {visible && noteScope && noteScope === notepad.scope ? <AgentNotepad key={noteScope} scope={noteScope}
        agentName={noteAgent.displayName || noteAgent.name || noteAgent.id} text={notepadLabels} onClose={closeNotepad}
        transferTargets={noteTransferTargets}
        onAppend={!readOnly ? async (content, options = {}) => {
          const target = noteDraftTarget.current;
          const isCurrent = () => target !== null && noteDraftTarget.current === target;
          const added = await appendNotepadToDraft(content, { noteScope, noteId: options.noteId,
            deleteAfter: options.deleteAfter === true, connectionId, connectionScope,
            agentId: noteAgent.id, isCurrent });
          if (added && isCurrent()) {
            setHistoryLocation(null);
            search.close();
            openConversation(noteAgent.id);
          }
          return added;
        } : undefined} /> : null}
      {avatarManagerAgent ? <AvatarControls
        key={`${connectionId}:${connectionScope}:${avatarManagerAgent.id}`}
        agent={avatarManagerAgent}
        connectionId={connectionId}
        connectionScope={connectionScope}
        labels={ui}
        locale={language}
        presentation="dialog"
        openRequest={avatarManager.request}
        onPickerOpenChange={closeAvatarManager}
      /> : null}
      {mobile && mobilePage === 'details' && !activeAgent ? <p className="mobile-empty" role="status">{mobileText.missingAgent}</p> : null}
    </main>
  );
}
