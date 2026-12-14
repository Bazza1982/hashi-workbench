import { SimpleWorkspace } from './SimpleWorkspace.jsx';
import { AgentPanel } from '../chat-panel/AgentPanel.jsx';
import SimpleMode from './SimpleMode.jsx';
import { assertConversationScope } from '../workbench-runtime/conversationScopePolicy.js';
import { searchText } from '../chat-search/searchText.js';

/** Thin Simple presentation over the shared Workbench controller and panel. */
export default function SimpleLayout({
  controller, activeAgentId, language, adaptive, navigate, userProfile = null, liveCall = null, call = null,
  onOpenFileShare, onOpenLayout = null,
}) {
  const {
    agents, backendCatalogue, cancelMessage, captureRendered, commandMap, decideIngressConfirmation,
    hashi, loadOlderMessages, prepareOutgoingMessage, markPreparedMessageFailed,
    runAgentCommand, sendMessage, sendVoiceMessage,
    sessions, stateMap, telegramMirror, ui, acknowledgeRendered,
    setLanguage, setLayout, setTelegramActiveId, setTransientTelegramActiveId,
  } = controller;
  const connectionScope = hashi.connections?.find((item) => item.id === hashi.active_connection)?.remote_url || '';
  return (
    <SimpleMode
      agents={agents}
      activeAgentId={activeAgentId}
      language={language}
      onAgentChange={setTelegramActiveId}
      onResolvedAgentChange={setTransientTelegramActiveId}
      onLanguageChange={setLanguage}
      onOpenFileShare={onOpenFileShare}
      onOpenLayout={onOpenLayout}
      onSwitchToChat={(agentId) => {
        if (agentId) setTransientTelegramActiveId(agentId);
        setLayout('telegram');
        if (adaptive && agentId) navigate({ tab: 'chats', agentId });
      }}
      renderAgentPanel={(agent, simpleText, simpleTheme, onMenuActionsChange, preferences) => (
        <SimpleWorkspace
          key={`${hashi.active_connection}:${agent.id}:${connectionScope}`}
          controller={controller}
          agent={agent}
          onMenuActionsChange={onMenuActionsChange}
          simpleTheme={simpleTheme}
          onSimpleThemeChange={preferences?.setTheme}
          onLanguageChange={preferences?.setLanguage}
          onOpenLayout={onOpenLayout}
        >
          {({ state, sessionTarget, readOnly, onSend, onSendStarted }) => (
            <AgentPanel
              key={`${agent.id}:${connectionScope}:${sessionTarget?.sessionId || 'new'}`}
              variant="simple"
              simpleText={simpleText}
              agent={agent}
              internetReachable={controller.internetReachable}
              backendCatalogue={backendCatalogue}
              session={sessions[agent.id]}
              state={state}
              rebootOperation={controller.restartProgress}
              conversationId={sessionTarget?.sessionId || ''}
              readOnly={readOnly}
              onCancel={(selectedAgent, requestId) => cancelMessage(selectedAgent, requestId, { sessionTarget })}
              onSend={onSend || ((selectedAgent, text, files, paths, options) => sendMessage(selectedAgent, text, files, paths, { ...options, sessionTarget }))}
              onSendStarted={onSendStarted || ((selectedAgent, text) => {
                if (sessionTarget) assertConversationScope(stateMap[selectedAgent.id], sessionTarget);
                return prepareOutgoingMessage(selectedAgent, text);
              })}
              onSendFailed={markPreparedMessageFailed}
              connectionId={hashi.active_connection}
              connectionScope={connectionScope}
              language={language}
              simpleTheme={simpleTheme}
              hubManaged={Boolean(controller.hubManaged || controller.system?.hub_managed)}
              onSendVoice={sendVoiceMessage}
              onIngressConfirmationDecision={decideIngressConfirmation}
              captureRendered={captureRendered}
              onAcknowledgeRendered={acknowledgeRendered}
              onRunCommand={(agentId, command, options) => runAgentCommand(agentId, command, { ...options, sessionTarget })}
              commands={commandMap[agent.id] || []}
              ui={ui}
              quoteUi={searchText(language)}
              mobileComposer
              composerPlaceholder={simpleText.placeholder}
              telegramMirror={telegramMirror}
              userProfile={userProfile}
              liveCall={liveCall}
              call={call}
              onLoadOlder={loadOlderMessages}
            />
          )}
        </SimpleWorkspace>
      )}
    />
  );
}
