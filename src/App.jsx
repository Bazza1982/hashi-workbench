import { useCallController } from './features/call/useCallController.js';
import CallDock from './features/call/CallUI.jsx';
import { createCallLauncher } from './features/call/callLauncher.js';
import ServiceSetup from './features/call/ServiceSetup.jsx';
import {canonicalLiveSession} from './features/live-call/liveCallPolicy.js';
import { useDesktopProjection } from './features/workbench-runtime/useDesktopProjection.js';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { copySharedFileToDraft } from './features/fileshare/fileShareClient.js';
import { pinSharedFileToCanvas } from './features/canvas-mode/canvasApi.js';
import { CommandMenuProvider } from './features/command-menu/CommandMenuContext.jsx';
import CommandPanel from './features/command-menu/CommandPanel.jsx';
import { getCommandPanelText } from './features/command-menu/commandPanelText.js';
import { commandDispatchOrder, PANEL_SCOPE } from './features/command-menu/commandPanelDispatchPolicy.js';
import OperationalFooter from './features/workbench-shell/OperationalFooter.jsx';
import { composeOperationalFooterMessages } from './features/workbench-shell/operationalWarningText.js';
import AnnouncementEditor from './features/announcements/AnnouncementEditor.jsx';
import { useAnnouncementBoard } from './features/announcements/useAnnouncementBoard.js';
import { rebootOperationNeedsObservation } from './features/workbench-runtime/rebootOperationObserver.js';
import { rebootRemoteCatchUpProblem } from './features/workbench-runtime/rebootOperationPolicy.js';
import HubPresence from './features/workbench-shell/HubPresence.jsx';
import WorkbenchHeader, { SystemSettings } from './features/workbench-shell/WorkbenchHeader.jsx';
import useChatPanelLayout from './features/chat-mode/useChatPanelLayout.js';
import InstanceRestartActions from './features/workbench-shell/InstanceRestartActions.jsx';
import SelfUpdatePanel from './features/workbench-shell/SelfUpdatePanel.jsx';
import HashiConnectionTransition from './features/workbench-shell/HashiConnectionTransition.jsx';
import { useWorkbenchController } from './features/workbench-runtime/useWorkbenchController.js';
import { resolveDisplayedActiveAgentId } from './features/workbench-runtime/instanceActiveAgentPolicy.js';
import AgentRegistry from './features/agent-registry/AgentRegistry.jsx';
import { pinMessageToDefaultCanvas } from './features/canvas-mode/canvasApi.js'; import ChatMode from './features/chat-mode/ChatMode.jsx';
import { useRosterWorkbench } from './features/roster/useRosterWorkbench.js'; import SimpleLayout from './features/simple-mode/SimpleLayout.jsx';
import { AgentPanel } from './features/chat-panel/AgentPanel.jsx';
import ControlPanel from './features/control-panel/ControlPanel.jsx';
import { RosterControls } from './features/roster/RosterSections.jsx';
import MobileNavigation from './features/mobile-workbench/MobileNavigation.jsx'; import { useMobileWorkbench } from './features/mobile-workbench/useMobileWorkbench.js';
import { layoutMobileTab, mobileChatBackRoute } from './features/mobile-workbench/mobileLayoutPolicy.js'; import { getMobileWorkbenchText } from './features/mobile-workbench/mobileWorkbenchText.js';
import { readingDockNavigation, useAdaptiveWorkbenchNavigation } from './features/mobile-workbench/useAdaptiveWorkbenchNavigation.js';
import { useWorkbenchExperience } from './features/ui-experience/useWorkbenchExperience.jsx';
import { useOfflineRead } from './features/offline-read/useOfflineRead.js'; import OfflineReadBanner from './features/offline-read/OfflineReadBanner.jsx';
import { offlineDisplayConnectionScope } from './features/offline-read/offlineReadPolicy.js';
import { cachedConversationPresentation } from './features/offline-read/cachedConversationPresentation.js';
import { ConversationMediaProvider } from './features/chat-panel/ConversationMedia.jsx';
import ReadingDock from './features/chat-panel/ReadingCards.jsx';
import UserProfile from './features/user-profile/UserProfile.jsx'; import { useUserProfile } from './features/user-profile/useUserProfile.js';
import { usePresenceBridge } from './features/workbench-runtime/usePresenceBridge.js';
import { useLiveCallController } from './features/live-call/useLiveCallController.js'; import GlobalLiveCallDock from './features/live-call/GlobalLiveCallDock.jsx';
import TranslationSetup from './features/translate/TranslationSetup.jsx';
import GetFileResult from './features/command-menu/GetFileResult.jsx';
import BlackboardBoundary from './features/blackboard/BlackboardBoundary.jsx';
import SupervisionBoundary from './features/supervision/SupervisionBoundary.jsx';
import { getBlackboardText } from './features/blackboard/blackboardText.js';
const BlackboardMode = lazy(() => import('./features/blackboard/BlackboardMode.jsx'));
const SupervisionMode = lazy(() => import('./features/supervision/SupervisionMode.jsx'));
import { useBlackboardEntry } from './features/blackboard/useBlackboardEntry.js';
import { applyLayoutSwitch, installBlackboardLinkInterception } from './features/blackboard/blackboardNavigation.js';
const FileShareMode = lazy(() => import('./features/fileshare/FileShareMode.jsx'));
const RemoteDesktopEntry = lazy(() => import('./features/remote-desktop/RemoteDesktopMode.jsx')
  .then(({ RemoteDesktopEntry }) => ({ default: RemoteDesktopEntry })));
const CanvasMode = lazy(() => import('./features/canvas-mode/CanvasMode.jsx')); const MinatoMode = lazy(() => import('./features/minato-mode/MinatoMode.jsx'));

function ScopedAgentPanel({ agent, onPinForAgent, ...panelProps }) {
  const onPinMessage = useCallback(
    (message) => onPinForAgent?.(agent, message),
    [onPinForAgent, agent],
  );
  return <AgentPanel {...panelProps} agent={agent}
    onPinMessage={onPinForAgent ? onPinMessage : undefined} />;
}

export default function App() {
  const controller = useWorkbenchController();
  useDesktopProjection(controller);
  const {
    agentLifecycle, agents, backendCatalogue, creationBackendCatalogue, cancelMessage, commandMap, connectionTransition, decideIngressConfirmation, dismissConnectionTransition, handleAgentDeleted,
    handleSystemRestart, hashi, hashiSelecting, hubManaged, hubPortalUrl, internetReachable, language, layout, refreshMode,
    refreshAgents, refreshing, requestTranscriptRefresh, restartAction, restartProgress, pendingRestartReference, recentConversationTimes, runAgentCommand, runCommandInteraction, resumeRestartObservation, saveAgentIdentity, ensureCommandCatalogue,
    selected, selectedAgents, selectedSessions, selectHashiConnection, sendMessage, sendVoiceMessage, sessions, showInactiveAgents,
    unreadByAgent, captureRendered, acknowledgeRendered, markAgentsRead, prepareOutgoingMessage, markPreparedMessageFailed, setLanguage, setLayout, setRefreshMode, setShowInactiveAgents, setTelegramActiveId, setPresentedAgentIds, setTheme, stateMap, system,
    systemRestartAvailability, telegramActiveId, telegramMirror, theme, toggleAgentActive, trackAgentLifecycle, ui, updateAgentSelection, loadOlderMessages,
  } = controller;
  const offlineRead = useOfflineRead({ agents, sessions, stateMap, hashi, system, selectedSessions }); const offlineMode = offlineRead.readOnly; const userProfile = useUserProfile();
  const cachedStateMap = useMemo(() => cachedConversationPresentation(stateMap, offlineRead.cachedStateMap, agents, sessions),
    [stateMap, offlineRead.cachedStateMap, agents, sessions]);
  const displayAgents = offlineMode && offlineRead.agents.length ? offlineRead.agents : agents; const displaySessions = offlineMode && offlineRead.agents.length ? offlineRead.sessions : sessions; const displayStateMap = offlineMode && offlineRead.agents.length ? offlineRead.stateMap : cachedStateMap;
  const displayConnectionId = offlineMode ? (offlineRead.connectionId || hashi.active_connection) : hashi.active_connection;
  const displaySelectedAgents = offlineMode && offlineRead.agents.length ? displayAgents : selectedAgents;
  const displaySelected = offlineMode && offlineRead.agents.length ? displayAgents.map((agent) => agent.id) : selected;
  const { mobile, regular, adaptive, layoutMode, route, navigate, back, navigationMotion } = useMobileWorkbench();
  const mobileText = getMobileWorkbenchText(language);
  const { view, presentedAgentId, openChat, navigateFromMinato } = useAdaptiveWorkbenchNavigation({
    adaptive, route, navigate, layout, setLayout, telegramActiveId, setTelegramActiveId, agents,
  });
  // Blackboard is a peer of Chat/Canvas: its entry overrides the layout view
  // and nothing in Chat or Canvas learns about it.
  const { entry: blackboardEntry, exit: exitBlackboard } = useBlackboardEntry();
  useEffect(() => installBlackboardLinkInterception(), []);
  // A deep link opens the mode, so the top-level selector must show it too —
  // otherwise choosing another mode would look like a no-op.
  useEffect(() => {
    if (blackboardEntry) setLayout('blackboard');
  }, [blackboardEntry, setLayout]);
  // During startup the live identity is briefly unavailable and Offline Read
  // owns the first paint.  Use the active conversation saved for that exact
  // connection instead of displaying whichever cached row happens to sort
  // first and then visibly jumping once /api/config completes.
  const displayActiveAgentId = resolveDisplayedActiveAgentId(displayAgents, {
    connectionId: displayConnectionId,
    presentedAgentId,
    offline: offlineMode,
  });
  // Leaving Blackboard or Supervision on a phone has to move the mobile route
  // as well: the adaptive shell renders route.tab, so a layout-only change left
  // the phone on Settings. Mirrors the Minato back path below.
  const leaveToChat = useCallback(() => {
    setLayout('telegram');
    if (adaptive) navigate({ tab: 'chats', agentId: displayActiveAgentId });
  }, [adaptive, displayActiveAgentId, navigate, setLayout]);
  const closeBlackboard = useCallback(() => {
    exitBlackboard();
    leaveToChat();
  }, [exitBlackboard, leaveToChat]);
  // Global command panel dispatch: one eligible Agent carries the instance
  // command, so it still travels the audited command path instead of opening a
  // second, unaudited channel to the instance.
  const globalCommandPanelLabel = getCommandPanelText(language).commandPanelOpen;
  const runGlobalCommand = useCallback(async (command) => {
    // While a connection switch is in flight the instance the command would
    // reach is no longer the one this panel read its catalog from, so nothing
    // is sent: the panel states the switch and reloads for the new instance.
    if (hashiSelecting) {
      throw Object.assign(new Error('command_panel_connection_switching'), {
        code: 'command_panel_connection_switching',
      });
    }
    // The control panel can be the first surface a user opens, so this path
    // loads the catalogues it needs instead of depending on a previous chat
    // visit to have filled them in.
    const catalogue = hashi.active_connection && ensureCommandCatalogue
      ? await ensureCommandCatalogue((displayAgents || []).map((agent) => agent.id))
      : commandMap;
    const [target] = commandDispatchOrder(displayAgents, catalogue, command, {
      activeId: telegramActiveId, selectedIds: (selectedAgents || []).map((record) => record.id),
    });
    if (!target) {
      throw Object.assign(new Error('command_no_dispatch_agent'), { code: 'command_no_dispatch_agent' });
    }
    // The instance panel declares its own scope: the backend judges the command
    // against that panel before anything runs.
    return runAgentCommand(target.id, command, { panelScope: PANEL_SCOPE.global });
  }, [commandMap, displayAgents, ensureCommandCatalogue, hashi.active_connection, hashiSelecting,
    runAgentCommand, selectedAgents, telegramActiveId]);

  const isHubManaged = Boolean(hubManaged || system?.hub_managed);
  const fileShareReturn = useRef(null);
  const changeLayout = useCallback((next) => {
    const resolvedNext = isHubManaged && next === 'remote-desktop' ? 'telegram' : next;
    if (resolvedNext==='fileshare' && layout!=='fileshare') fileShareReturn.current={layout,route};
    // Switching to Chat/Canvas/Control Panel from a Blackboard deep link has to
    // leave the mode, entry and URL alike.
    applyLayoutSwitch({ entry: blackboardEntry, exit: exitBlackboard, setLayout, next: resolvedNext });
    const mobileTab = adaptive ? layoutMobileTab(resolvedNext) : null;
    if (mobileTab) navigate({tab: mobileTab});
  },[layout,route,setLayout,adaptive,navigate,blackboardEntry,exitBlackboard,isHubManaged]);
  const closeFileShare = () => {
    const previous=fileShareReturn.current; fileShareReturn.current=null;
    setLayout(previous?.layout || 'telegram');
    if (adaptive) navigate(previous?.route || {tab:'chats'});
  };
  const sharedFileLinkHandled = useRef(false);
  useEffect(() => {
    if (sharedFileLinkHandled.current) return;
    sharedFileLinkHandled.current = true;
    if (window.location.hash === '#wb/fileshare' || new URLSearchParams(window.location.search).has('sharedFile')) setLayout('fileshare');
  }, [setLayout]);
  const [chatVisited, setChatVisited] = useState(view === 'telegram'); useEffect(() => { if (view === 'telegram') setChatVisited(true); }, [view]);
  const [remoteDesktopVisited, setRemoteDesktopVisited] = useState(!isHubManaged && view === 'remote-desktop');
  useEffect(() => {
    if (isHubManaged) {
      if (layout === 'remote-desktop' || view === 'remote-desktop') {
        setLayout('telegram');
        if (adaptive) navigate({ tab: 'chats' }, { replace: true });
      }
      return;
    }
    if (view === 'remote-desktop') setRemoteDesktopVisited(true);
  }, [adaptive, isHubManaged, layout, navigate, setLayout, view]);
  const [systemSettingsRequest,setSystemSettingsRequest]=useState(0);
  const openRemoteDesktopSettings=useCallback(() => {
    setSystemSettingsRequest(current => current + 1);
    setLayout('workspace');
    if (adaptive) navigate({ tab:'workspace' });
  },[adaptive,navigate,setLayout]);
  useEffect(() => {
    document.documentElement.lang = language;
    document.title = ui.brandName;
  }, [language, ui.brandName]);
  const renderedView = blackboardEntry || layout === 'blackboard'
  ? 'blackboard'
  : layout === 'supervision'
    ? 'supervision'
    : view;
  const chatPanelLayout = useChatPanelLayout();
  const announcements = useAnnouncementBoard({ enabled: renderedView !== 'simple', language });
  const footerMessages = useMemo(() => {
    const warnings = [...(system?.bridge?.warnings || [])];
    if (rebootRemoteCatchUpProblem(restartProgress)) {
      warnings.push({ code: 'remote_catch_up_failed' });
    }
    return composeOperationalFooterMessages({
      enabled: !mobile && !offlineMode && system?.bridge?.online === true
        && !['degraded', 'offline'].includes(system?.bridge?.connection_status),
      warnings,
      announcements: announcements.messages,
      ui,
    });
  }, [announcements.messages, mobile, offlineMode, restartProgress, system?.bridge, ui]);
  const fileShareScope = useRef({key:'',epoch:0});
  const mobilePage = route.agentId ? route.pane : 'list';
  const presentedIds = renderedView === 'telegram' || renderedView === 'simple'
    ? (mobile && renderedView === 'telegram' && mobilePage === 'list' ? [] : [displayActiveAgentId].filter(Boolean))
    : [];
  const presentedIdsKey = presentedIds.join('\u0000');
  useEffect(() => { setPresentedAgentIds(presentedIdsKey ? presentedIdsKey.split('\u0000') : [], {
    pauseConversationPolling: !['telegram', 'simple', 'console'].includes(renderedView),
  }); }, [presentedIdsKey, renderedView, setPresentedAgentIds]);
  const rosterHashi = offlineMode ? { ...hashi, active_connection: displayConnectionId } : hashi;
  const { activeConnection, connectionRenderKey: liveRenderKey, connectionScope: liveScope, roster } = useRosterWorkbench({ hashi: rosterHashi, hashiSelecting, view: renderedView, refreshMode });
  const displayScope = offlineMode ? offlineDisplayConnectionScope(liveScope, offlineRead.connectionScope) : liveScope;
  const fileShareScopeKey = JSON.stringify([displayConnectionId, displayScope, hashiSelecting, offlineMode]);
  if (fileShareScope.current.key !== fileShareScopeKey) fileShareScope.current = {key:fileShareScopeKey,epoch:fileShareScope.current.epoch+1};
  const connectionRenderKey = offlineMode ? `${displayConnectionId || 'offline'}:${displayScope}` : liveRenderKey;
  const pauseIdleProbes = Boolean(pendingRestartReference || restartAction || (restartProgress && rebootOperationNeedsObservation(restartProgress)));
  const [mediaConfigurationRevision,setMediaConfigurationRevision]=useState(0);
  const phoneCall = useLiveCallController({
    connectionId: displayConnectionId,
    connectionScope: displayScope,
    activeAgentId: displayActiveAgentId,
    session: displayStateMap[displayActiveAgentId],
    readOnly: offlineMode, pauseIdleProbes, configurationRevision:mediaConfigurationRevision,
    refreshMode,
    language,
    onTranscriptRefresh: requestTranscriptRefresh,
  });
  const translationCall = useLiveCallController({
    connectionId: displayConnectionId, connectionScope: displayScope, activeAgentId: displayActiveAgentId,
    session: displayStateMap[displayActiveAgentId], readOnly: offlineMode, pauseIdleProbes, configurationRevision:mediaConfigurationRevision, refreshMode, language, entrypoint: 'translate',
  });
  const mediaGate = useRef(false);
  const [translationSetup, setTranslationSetup] = useState(null);
  const [serviceSetup,setServiceSetup]=useState(null);
  const currentMediaSession=canonicalLiveSession(displayStateMap[displayActiveAgentId]);
  const serviceScope={connection_id:displayConnectionId,agent_id:displayActiveAgentId,
    session_id:currentMediaSession?.session_id,context_generation:currentMediaSession?.context_generation};
  const serviceScopeKey=JSON.stringify([serviceScope,displayScope,offlineMode]);
  const latestServiceScope=useRef(serviceScopeKey);latestServiceScope.current=serviceScopeKey;
  useEffect(()=>{setServiceSetup(null);},[serviceScopeKey]);
  const translationScopeKey = JSON.stringify([displayConnectionId, displayScope, displayActiveAgentId,
    translationCall.configurationScope?.session_id, translationCall.configurationScope?.context_generation,
    translationCall.configurationScope?.instance_id, translationCall.configurationScope?.instance_generation, offlineMode]);
  const latestTranslationScope = useRef(translationScopeKey); latestTranslationScope.current = translationScopeKey;
  useEffect(() => { setTranslationSetup(null); }, [translationScopeKey]);
  const call = useCallController({ onOpenAgent: openChat, connectionId: displayConnectionId, connectionScope: displayScope,
    activeAgentId: displayActiveAgentId, states: displayStateMap, agents: displayAgents,
    readOnly: offlineMode, pauseIdleProbes, configurationRevision:mediaConfigurationRevision, phoneActive: phoneCall.activeCall || translationCall.activeCall, language, onTranscript: requestTranscriptRefresh, refreshMode,
    onConfigure:id=>runAgentCommand(id,'/call') });
  const openServiceSetup=(entrypoint,options={})=>setServiceSetup({entrypoint,key:serviceScopeKey,scope:serviceScope,busy:false,...options});
  const liveCall = createCallLauncher({call,phone:phoneCall,translation:translationCall,mediaGate,
    activeAgentId:displayActiveAgentId,onOpenAgent:openChat,
    onOpenTranslation:()=>{
      if(!translationCall.configurationScope)return false;
      setTranslationSetup({key:translationScopeKey,scope:translationCall.configurationScope});
      return {next:'translation_setup'};
    },
    onOpenSetup:(entrypoint,_agentId,options)=>openServiceSetup(entrypoint,options),
  });
  usePresenceBridge({controller,call,phone:phoneCall,launcher:liveCall,activeAgentId:displayActiveAgentId,openAgent:openChat,offline:offlineMode,bridgeOnline:system?.bridge?.online===true,connectionScope:displayScope});
  const cachedConnection = hashi.connections?.find((item) => item.id === displayConnectionId);
  const displayHashi = offlineMode && displayConnectionId
    ? { ...hashi, active_connection: displayConnectionId,
      connections: cachedConnection ? hashi.connections : [...(hashi.connections || []), { id: displayConnectionId, display_name: displayConnectionId, enabled: false }] }
    : hashi;
  const experience = useWorkbenchExperience({ stateMap: displayStateMap, agents: displayAgents, activeAgentId: displayActiveAgentId,
    view: renderedView, language, layoutMode, bridgeOnline: system?.bridge?.online,
    onOpenChat: openChat, unreadByAgent, ui, offlineRead });
  const displayConnection = displayHashi.connections?.find((item) => item.id === displayConnectionId);
  const instanceLabel = system?.instance?.name || activeConnection?.display_name || displayConnection?.display_name || displayConnectionId || 'HASHI';
  const runCommand = offlineMode ? undefined : runAgentCommand;
  const toggleActive = offlineMode ? undefined : toggleAgentActive;
  const trackLifecycle = offlineMode ? undefined : trackAgentLifecycle;
  const saveIdentity = offlineMode ? undefined : saveAgentIdentity;
  const send = offlineMode ? undefined : sendMessage; const sendStarted = offlineMode ? undefined : prepareOutgoingMessage; const sendFailed = offlineMode ? undefined : markPreparedMessageFailed;
  const sendVoice = offlineMode ? undefined : sendVoiceMessage;
  // One-click triage: the console hands over the exact issue context instead of
  // making the operator retype it into a chat.
  const dispatchIssueToAgent = useCallback(async (agentId, body) => {
    const agent = displayAgents.find((candidate) => candidate.id === agentId);
    if (!agent) throw Object.assign(new Error('agent_unavailable'), { code: 'agent_unavailable' });
    if (!send) throw Object.assign(new Error('connection_offline'), { code: 'connection_offline' });
    const message = String(body || '').trim();
    if (!message) throw Object.assign(new Error('issue_text_empty'), { code: 'issue_text_empty' });
    await send(agent, message, [], []);
  }, [displayAgents, send]);  const cancel = offlineMode ? undefined : cancelMessage;
  const loadOlder = offlineMode ? undefined : loadOlderMessages;
  const pinMessageForAgent = useCallback((agent, message) => pinMessageToDefaultCanvas(agent, message, {
    title: message.role === 'user' ? ui.you : agent.displayName || agent.name || agent.id,
  }), [pinMessageToDefaultCanvas, ui.you]);
  const pinMessage = pinMessageForAgent;
  const [agentManagementRequest, setAgentManagementRequest] = useState(null);
  const openAgentManagement = offlineMode ? undefined : (agent, action = 'manage') => {
    const agentId = typeof agent?.id === 'string' ? agent.id : '';
    setAgentManagementRequest({ agentId, action, connectionId: displayConnectionId, connectionScope: displayScope });
    if (adaptive) navigate({ tab: 'workspace' }); else setLayout('workspace');
  };
  return <ConversationMediaProvider namespace={offlineRead.mediaNamespace} persistent={offlineRead.enabled} offline={offlineMode}
    onStorageError={offlineRead.reportMediaStorageError}>
    <CommandMenuProvider connectionId={displayConnectionId || null} language={language} onAction={offlineMode ? undefined : runCommandInteraction}>
    <div
      className={`app theme-${theme} is-${layoutMode}${mobile ? ' is-mobile' : ''}${renderedView === 'simple' ? ' view-simple' : ''}${language === 'ar' ? ' lang-ar' : ''}${offlineMode ? ' is-offline-read' : ''}`}
      data-layout={layoutMode}
      data-refresh-mode={refreshMode}
      data-nav-direction={navigationMotion.direction} data-nav-kind={navigationMotion.kind}
      data-nav-sequence={navigationMotion.sequence} dir={language === 'ar' ? 'rtl' : 'ltr'}
    >
      {isHubManaged && <HubPresence language={language} />}
      <CallDock call={call} language={language} connectionScope={displayScope} onOpenSetup={openServiceSetup} />
      <audio ref={phoneCall.audioRef} autoPlay playsInline style={{ display: 'none' }} />
      <audio ref={translationCall.audioRef} autoPlay playsInline style={{ display: 'none' }} />
      <OfflineReadBanner active={offlineRead.readOnly} connectionStatus={offlineRead.connectionStatus} updatedAt={offlineRead.lastContentAt} storageErrorOperation={offlineRead.storageErrorOperation} language={language} />
      <WorkbenchHeader
        hashi={displayHashi} hashiSelecting={hashiSelecting}
        language={language} layout={layout}
        onLanguageChange={setLanguage} onLayoutChange={changeLayout}
        onHashiConnectionChange={selectHashiConnection}
        onThemeChange={setTheme}
        system={system} theme={theme} ui={ui} mobile={adaptive} readOnly={offlineMode}
        hubManaged={isHubManaged}
        hubPortalUrl={hubPortalUrl || system?.hub_portal_url || null}
        showInactiveAgents={showInactiveAgents} onShowInactiveAgentsChange={setShowInactiveAgents}
        instanceLabel={instanceLabel} restartAction={restartAction} restartProgress={restartProgress}
        systemRestartAvailability={systemRestartAvailability} onSystemRestart={handleSystemRestart}
        hidden={renderedView === 'simple' || (adaptive && renderedView !== 'settings')} mobileText={mobileText}
        onOpenAgentManagement={openAgentManagement}
        experienceSettings={experience.settings}
      />
      {/* Keep the same chat instance across tabs/viewport changes so drafts survive Settings. */}
      <div className="workbench-screen" hidden={renderedView !== 'telegram'}>{chatVisited || renderedView === 'telegram' ? <ChatMode
        key={connectionRenderKey} roster={roster} agentLifecycle={agentLifecycle} agents={displayAgents} sessions={displaySessions} stateMap={displayStateMap}
        internetReachable={internetReachable}
        recentConversationTimes={recentConversationTimes} unreadByAgent={unreadByAgent} onMarkGroupRead={offlineMode ? undefined : markAgentsRead} showInactiveAgents={showInactiveAgents} onShowInactiveAgentsChange={setShowInactiveAgents}
        activeAgentId={displayActiveAgentId} connectionId={displayConnectionId} connectionScope={displayScope}
        backendLabel={displayConnection?.display_name || displayConnectionId} language={language} ui={ui} onActiveAgentChange={openChat}
        onRunCommand={runCommand} onToggleActive={toggleActive} onOpenAgentManagement={openAgentManagement} readOnly={offlineMode}
        mobile={mobile} regular={regular} mobilePage={mobilePage}
        refreshMode={refreshMode}
        panelLayout={chatPanelLayout}
        visible={renderedView === 'telegram'} onMobileBack={() => navigate(mobileChatBackRoute(route), { replace: true })}
        onMobilePageChange={(pane) => navigate({ tab: 'chats', agentId: route.agentId, pane })}
        liveCall={liveCall} call={call}
        renderAgentPanel={(agent, pinnedMessageProps) => <ScopedAgentPanel
          key={`${agent.id}:${displayScope}`} agent={agent} hubManaged={isHubManaged} internetReachable={internetReachable} onPinForAgent={pinMessage} backendCatalogue={backendCatalogue} session={displaySessions[agent.id]}
          state={displayStateMap[agent.id] || { messages: [] }} onCancel={cancel} onSend={send} onSendStarted={sendStarted} onSendFailed={sendFailed} connectionId={displayConnectionId}
          connectionScope={displayScope} language={language} onSendVoice={sendVoice} captureRendered={captureRendered}
          onIngressConfirmationDecision={decideIngressConfirmation}
          onAcknowledgeRendered={acknowledgeRendered}
          onSaveIdentity={saveIdentity} onRunCommand={runCommand}
          commands={commandMap[agent.id] || []} ui={ui} telegramMirror={telegramMirror} onLoadOlder={loadOlder} readOnly={offlineMode}
          userProfile={userProfile.profile} liveCall={liveCall} call={call} refreshMode={refreshMode}
          {...pinnedMessageProps}
        />} /> : null}</div>
      {renderedView === 'simple' ? <SimpleLayout controller={controller} activeAgentId={telegramActiveId} language={language} adaptive={adaptive} navigate={navigate} userProfile={userProfile.profile} liveCall={liveCall} call={call}
        onOpenFileShare={()=>changeLayout('fileshare')} onOpenLayout={changeLayout} /> : null}
      {renderedView === 'fileshare' ? <Suspense fallback={<main role="status">…</main>}>
        <FileShareMode language={language} agents={offlineMode ? [] : displayAgents} connectionId={displayConnectionId}
          onBack={adaptive ? closeFileShare : undefined}
          onSendToAgent={offlineMode ? undefined : async (file,agentId) => {
            const target = fileShareScope.current;
            await copySharedFileToDraft(file,{connectionId:displayConnectionId,connectionScope:displayScope,agentId,
              isCurrent:()=>fileShareScope.current===target});
            if (fileShareScope.current===target) openChat(agentId);
          }}
          onSendToCanvas={async file => {
            for(const item of Array.isArray(file)?file:[file])await pinSharedFileToCanvas(item);
            setLayout('canvas'); if (adaptive) navigate({tab:'canvas'});
          }} />
      </Suspense> : null}
      {!isHubManaged && (remoteDesktopVisited || renderedView === 'remote-desktop') ? <Suspense fallback={renderedView === 'remote-desktop' ? <main role="status">…</main> : null}>
        <RemoteDesktopEntry language={language} mobile={mobile}
          active={renderedView === 'remote-desktop'}
          onOpenSettings={openRemoteDesktopSettings}
          onBack={adaptive ? () => { setLayout('telegram'); if (adaptive) navigate({ tab: 'chats', agentId: displayActiveAgentId }); } : undefined} />
      </Suspense> : null}
      {renderedView === 'blackboard' ? (
        <Suspense fallback={<main className="blackboard-mode blackboard-interim">{getBlackboardText(language).loading}</main>}>
          <BlackboardBoundary text={getBlackboardText(language)} onExit={closeBlackboard}>
            <BlackboardMode
              instance={blackboardEntry?.instance || displayConnectionId || ''}
              blackboardId={blackboardEntry?.blackboardId || ''}
              language={language}
              onExit={closeBlackboard}
            />
          </BlackboardBoundary>
        </Suspense>
      ) : null}
      {renderedView === 'supervision' ? (
        <Suspense fallback={<main className="supervision-mode">Supervision</main>}>
          <SupervisionBoundary language={language} onExit={leaveToChat}>
            <SupervisionMode
              instance={displayConnectionId || hashi.active_connection || ''}
              language={language}
              onExit={adaptive ? leaveToChat : undefined}
            />
          </SupervisionBoundary>
        </Suspense>
      ) : null}
      {renderedView === 'minato' ? (
        <Suspense fallback={<main className="minato-mode minato-state">{ui.layoutMinato}</main>}>
          <MinatoMode
            agents={displayAgents}
            announcements={announcements.messages}
            connectionId={displayConnectionId}
            connectionScope={displayScope}
            language={language}
            onDispatchIssue={dispatchIssueToAgent}
            onNavigate={navigateFromMinato}
            operationalWarnings={system?.bridge?.warnings || []}
            stateMap={displayStateMap}
          />
        </Suspense>
      ) : null}
      {renderedView === 'canvas' ? (
        <Suspense fallback={<main className="canvas-layout canvas-state">{ui.layoutCanvas}</main>}>
          <CanvasMode
            agents={displayAgents}
            language={language}
            theme={theme}
            hashi={displayHashi}
            connectionId={displayConnectionId}
            connectionScope={displayScope}
          />
        </Suspense>
      ) : null}
      {renderedView === 'workspace' ? (
        <div className="workbench-screen mobile-workspace">
          {mobile ? (
            <div className="mobile-page-heading">
              <button type="button" data-ui-variant="quiet" onClick={() => back({ tab: 'settings' })} aria-label={mobileText.back}>‹</button>
              <h1>{ui.layoutWorkspace}</h1>
            </div>
          ) : null}
          <ControlPanel
            agents={displayAgents} selected={displaySelected} onSelectionChange={updateAgentSelection}
            creationCatalogue={creationBackendCatalogue}
            stateMap={displayStateMap}
            internetReachable={internetReachable}
            unreadByAgent={unreadByAgent}
            connectionId={displayConnectionId}
            connectionScope={displayScope}
            language={language}
            refreshing={refreshing}
            onRefresh={offlineMode ? undefined : refreshAgents}
            readOnly={offlineMode}
            mobile={mobile}
            onOpenChat={openChat}
            showInactiveAgents={showInactiveAgents}
            onShowInactiveAgentsChange={setShowInactiveAgents}
            showInactiveAgentsLabel={ui.chatShowInactiveAgents}
            agentManagementRequest={agentManagementRequest}
            onAgentManagementRequestHandled={() => setAgentManagementRequest(null)}
            roster={roster}
            commandPanelLabel={globalCommandPanelLabel}
            renderCommandPanel={offlineMode ? null : ({ close } = {}) => <CommandPanel
              open embedded panel="global" language={language}
              connectionId={displayConnectionId || ''}
              connectionBusy={hashiSelecting === true}
              scopeLabel={getCommandPanelText(language).commandPanelScopeGlobal}
              onRun={runGlobalCommand} onClose={close} />}
            openSystemSettingsRequest={systemSettingsRequest}
            renderUserProfile={() => <UserProfile controller={userProfile} language={language}
              fallbackLabel={ui.you} presentation="control-panel" />}
            renderAnnouncements={() => <AnnouncementEditor board={announcements} language={language} />}
            renderSystemSettings={() => <>
              <SystemSettings language={language} refreshMode={refreshMode}
                connectionId={displayConnectionId} connectionScope={displayScope}
                readOnly={offlineMode}
                memoryTarget={{ agents: displayAgents, activeAgentId: displayActiveAgentId, instanceLabel, disabled: hashiSelecting }}
                hubManaged={isHubManaged}
                onRefreshModeChange={setRefreshMode}
                onCatalogueRefresh={offlineMode ? null : refreshAgents}
                onOpenCallSettings={entrypoint => openServiceSetup(entrypoint)}
                presentation="control-panel" defaultOpen />
              <InstanceRestartActions key={displayConnectionId || 'default'} ui={ui}
                instanceLabel={instanceLabel} restartAction={restartAction}
                restartProgress={restartProgress}
                canHotRestart={systemRestartAvailability.hot === true}
                canColdRestart={systemRestartAvailability.cold === true}
                onRestart={handleSystemRestart} />
              <SelfUpdatePanel ui={ui} hubManaged={isHubManaged} />
            </>}
            renderRosterControls={({ label, disabled, open, onOpenChange, hideTrigger } = {}) => <RosterControls roster={roster}
              agents={displayAgents} language={language} buttonLabel={label} disabled={disabled}
              open={open} onOpenChange={onOpenChange} hideTrigger={hideTrigger}
              presence={offlineMode ? 'offline' : 'online'} />}
            renderAgentRegistry={({ openAddOnMount, key, agentId, action }) => <AgentRegistry
              key={key}
              roster={roster}
              agentLifecycle={agentLifecycle}
              agents={displayAgents} selected={displaySelected}
              internetReachable={internetReachable}
              backendCatalogue={creationBackendCatalogue}
              language={language} ui={ui}
              refreshing={refreshing} onRefresh={offlineMode ? undefined : refreshAgents}
              instanceLabel={instanceLabel} restartAction={restartAction} restartProgress={restartProgress}
              systemRestartAvailability={systemRestartAvailability}
              onSystemRestart={handleSystemRestart} readOnly={offlineMode}
              showSystemActions={false}
              onSelectionChange={updateAgentSelection}
              onSaveIdentity={saveIdentity} onToggleActive={toggleActive} onTrackAgentLifecycle={trackLifecycle} onAgentDeleted={handleAgentDeleted}
              connectionId={displayConnectionId} connectionScope={displayScope}
              defaultOpen openAddOnMount={openAddOnMount} presentation="drawer"
              initialAgentId={agentId} initialAction={action}
            />}
          />
        </div>
      ) : null}
      {renderedView !== 'simple' ? experience.banners : null}
      {controller.fileRetrieval && !hashiSelecting
        && controller.fileRetrieval.connectionId === displayConnectionId
        && controller.fileRetrieval.agentId === displayActiveAgentId
        && controller.fileRetrieval.sessionId === displayStateMap[displayActiveAgentId]?.sessionId
        && controller.fileRetrieval.contextGeneration === displayStateMap[displayActiveAgentId]?.contextGeneration
        ? <GetFileResult key={controller.fileRetrieval.receipt?.message_id || controller.fileRetrieval.file?.file_id}
          result={controller.fileRetrieval} language={language} onClose={controller.dismissFileRetrieval}
          onReopen={controller.reopenFileRetrieval} /> : null}
      {serviceSetup?.key === serviceScopeKey ? <ServiceSetup key={serviceSetup.key+serviceSetup.entrypoint}
        scope={serviceSetup.scope} entrypoint={serviceSetup.entrypoint} language={language} readOnly={offlineMode}
        capability={serviceSetup.entrypoint==='phone'?phoneCall.capability:serviceSetup.entrypoint==='translate'?translationCall.capability:null}
        availabilityState={serviceSetup.entrypoint==='call'?call.availabilityState:null}
        busy={liveCall.busy || serviceSetup.busy} onChanged={()=>setMediaConfigurationRevision(value=>value+1)}
        canStart={serviceSetup.entrypoint==='phone'?liveCall.canStart:serviceSetup.entrypoint==='call'?liveCall.canStartDirect:liveCall.canStartTranslation}
        onClose={()=>setServiceSetup(null)} onStart={()=>{
          if(latestServiceScope.current!==serviceSetup.key)return false;
          const options={admissionGuard:()=>latestServiceScope.current===serviceSetup.key};
          return serviceSetup.entrypoint==='phone'?liveCall.startCall(displayActiveAgentId,options)
            :serviceSetup.entrypoint==='call'?liveCall.startDirectCall(displayActiveAgentId,options)
            :liveCall.openTranslation(displayActiveAgentId);
        }}/> : null}
      {translationSetup?.scope && translationSetup.key === translationScopeKey ? <TranslationSetup
        key={translationSetup.key} scope={translationSetup.scope} language={language}
        canStart={liveCall.canStartTranslation} onClose={()=>setTranslationSetup(null)}
        onOpenSetup={openServiceSetup}
        onStart={()=>liveCall.startTranslation(displayActiveAgentId, {
          admissionGuard:()=>latestTranslationScope.current === translationSetup.key,
        })} /> : null}
      <GlobalLiveCallDock liveCall={phoneCall} agents={displayAgents} language={language} hidden={translationCall.activeCall}
        connectionId={displayConnectionId} connectionScope={displayScope} onOpenSetup={openServiceSetup} />
      <GlobalLiveCallDock liveCall={translationCall} agents={displayAgents} language={language} hidden={phoneCall.activeCall}
        connectionId={displayConnectionId} connectionScope={displayScope} onOpenSetup={openServiceSetup} />
      <ReadingDock connectionId={displayConnectionId} ui={ui} language={language} activeAgentId={displayActiveAgentId}
        {...readingDockNavigation({ renderedView, mobile, mobilePage, openChat, blackboardEntry, exitBlackboard, setLayout })} />
      {renderedView !== 'simple' && renderedView !== 'minato' ? <OperationalFooter messages={footerMessages} /> : null}
      {renderedView !== 'simple' && adaptive && (regular || !(route.tab === 'chats' && route.agentId)) ? (
        <MobileNavigation mode={layoutMode} route={route} onNavigate={navigate} text={mobileText} />
      ) : null}
      <HashiConnectionTransition transition={connectionTransition} ui={ui} onRetry={() => selectHashiConnection(connectionTransition?.targetId, { retry: true })} onReturn={dismissConnectionTransition} />
    </div></CommandMenuProvider></ConversationMediaProvider>;
}
