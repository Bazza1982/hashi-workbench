import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/chat-mode.css';
import '../../src/features/chat-search/chat-search.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';
import { RemoteDesktopFullscreenPortal } from '../../src/features/remote-desktop/remoteDesktopFullscreen.jsx';
import '../../src/features/remote-desktop/remoteDesktop.css';
import { readingDockNavigation, useAdaptiveWorkbenchNavigation } from '../../src/features/mobile-workbench/useAdaptiveWorkbenchNavigation.js';
import { useBlackboardEntry } from '../../src/features/blackboard/useBlackboardEntry.js';
import { requestBlackboardNavigation } from '../../src/features/blackboard/blackboardNavigation.js';
import ChatMode from '../../src/features/chat-mode/ChatMode.jsx';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { finalVoiceReply } from '../../src/features/chat-panel/speechPresentation.js';
import { normalizeMessages } from '../../src/features/chat-panel/messagePolicy.js';
import MobileNavigation from '../../src/features/mobile-workbench/MobileNavigation.jsx';
import { getMobileWorkbenchText } from '../../src/features/mobile-workbench/mobileWorkbenchText.js';
import OperationalFooter from '../../src/features/workbench-shell/OperationalFooter.jsx';
import '../../src/design-system/patterns/operational-footer.css';
import ReadingDock from '../../src/features/chat-panel/ReadingCards.jsx';
import { requestSavedSpeech } from '../../src/features/chat-panel/readingPlayback.js';
import { useMobileWorkbench } from '../../src/features/mobile-workbench/useMobileWorkbench.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { getChatMessageText } from '../../src/features/chat-panel/chatMessageText.js';

const connectionId = 'fixture-connection';
const connectionScope = 'https://voice-fixture.invalid';
const sessionId = 'fixture-session';
const contextGeneration = 1;
const agents = [
  { id: 'alpha', name: 'River Studio', online: true, is_active: true },
  { id: 'beta', name: 'Design Notes', online: true, is_active: true },
];
const recording = {
  attachment_id: 'recording', message_id: 'prompt', modality: 'audio',
  filename: 'internal-202612140042.ogg', mime_type: 'audio/ogg', semantic_role: 'voice_message', duration_ms: 8000,
};
const prompt = 'Could you summarize today’s design decisions and share the next step?';
const rich = location.search === '?rich';
const answer = location.search === '?long'
  ? Array.from({ length: 22 }, (_, i) => (i + 1) + '. ' + [
      '**会议记录** 今天讨论了新版朗读功能。长消息沿用正文的排版，播放控件放在最后一段下方。',
      '**阅读体验** 正在往上翻阅时，即使语音已经准备好，页面也应该停在正在阅读的位置。',
      '**后续安排** 明天上午十点核对桌面和手机的显示效果，下午整理反馈，确认还有哪些地方需要改进。',
    ][i % 3]).join('\n\n')
  : rich
  ? '**Meeting** [Notes](https://example.org/notes)\n\n~~~js\nconst day = 2;\n~~~'
  : 'We agreed to keep playback inside the conversation. The next step is checking the same controls on a phone.';
const state = {
  sessionId, contextGeneration, historyStatus: 'ready', hasTranscriptSnapshot: true,
  messages: [
    { id: 'prompt', messageRef: 'prompt', role: 'user', content: prompt, sessionId,
      timestamp: '2026-12-14T01:10:00Z', attachments: [recording] },
    { id: 'answer', messageRef: 'answer', requestId: 'turn-1', role: 'assistant', kind: 'final', content: answer, sessionId,
      timestamp: '2026-12-14T01:11:00Z' },
  ],
};
const stateMap = { alpha: state, beta: { ...state, messages: [] } };
const ui = { ...WORKBENCH_UI_TEXT.en, ...getChatExperienceText('en'), ...getChatMessageText('en'), chatMessageLocale: 'en' };
const query = new URLSearchParams(location.search);
const refresh = query.get('refresh');
const source = { session_id: sessionId, context_generation: contextGeneration,
  message_key: refresh === 'legacy' ? 'msg_live' : 'request:turn-1' };
const history = query.has('history') ? Array.from({ length: 20 }, (_, i) => ({
  messageRef: 'prior-' + i, role: 'user', content: 'Previous message ' + i, sessionId,
})) : [];

// The live final arrives before the transcript supplies the prompt audio and run reference.
function refreshedMessages(snapshot) {
  const [reply] = normalizeMessages([{
    role: 'assistant', kind: 'final', content: answer, message_id: 'msg_live',
    source: snapshot ? 'session-api' : 'frontend-feed:final', canonical: true,
    message_ref: snapshot ? 'run:run_abc:assistant' : undefined,
    run_id: 'run_abc', request_id: 'turn-1', session_id: sessionId,
    context_generation: contextGeneration, timestamp: state.messages[1].timestamp,
  }]);
  return [...history, { ...state.messages[0], attachments: snapshot ? [recording] : [] }, reply];
}

function Fixture() {
  const [theme, setTheme] = useState('dark');
  const layout = useMobileWorkbench();
  const [activeAgent, setActiveAgent] = useState('alpha');
  const [snapshot, setSnapshot] = useState(query.has('snapshot'));
  const messages = refresh ? refreshedMessages(snapshot) : state.messages;
  const [extra, setExtra] = useState([]);
  const [pane, setPane] = useState('chat');
  const [screen, setLayout] = useState('telegram');
  const [tab, setTab] = useState('chats');
  const [full, setFull] = useState(false);
  const { entry: blackboardEntry, exit: exitBlackboard } = useBlackboardEntry();
  const { view, openChat } = useAdaptiveWorkbenchNavigation({
    adaptive: layout.mobile, route: { tab, agentId: activeAgent, pane },
    navigate: route => { setTab(route.tab); setPane(route.pane || 'chat'); },
    layout: screen, setLayout, telegramActiveId: activeAgent, setTelegramActiveId: setActiveAgent, agents,
  });
  const renderedView = blackboardEntry || screen === 'blackboard' ? 'blackboard' : screen === 'supervision' ? screen : view;
  const away = renderedView !== 'telegram';
  const setAway = value => { setLayout(value ? 'canvas' : 'telegram'); setTab(value ? 'canvas' : 'chats'); };
  const open = id => { setActiveAgent(id); setPane('chat'); };
  window.voiceFixture = {
    open,
    away: setAway, full: setFull, pane: setPane,
    visit: mode => {
      setLayout(mode === 'deep' ? 'blackboard' : mode);
      setTab('settings');
      setActiveAgent('beta');
      if (mode === 'deep') requestBlackboardNavigation({ instance: 'msi', blackboardId: 'bb_1234567890abcdef' });
    },
    refresh: (ready = true) => setSnapshot(ready),
    theme: name => setTheme(name),
    append: () => setExtra([{ role: 'user', messageRef: 'next', content: 'Next turn', sessionId,
      timestamp: '2026-12-14T01:12:00Z' }]),
    list: () => setPane('list'),
    generate: reason => requestSavedSpeech('alpha', rich ? 'Meeting notes' : answer, reason, 'en', fetch, {
      connectionId, source: refresh === 'run'
        ? { ...source, message_key: finalVoiceReply(messages, 'turn-1').messageRef } : source,
    }),
  };
  return <div ref={layout.rootRef} className={'app theme-' + theme + ' ' + (layout.mobile ? 'is-mobile' : 'is-' + layout.layoutMode)}>
    {away && <RemoteDesktopFullscreenPortal active={full}><main className="canvas-layout" data-view={renderedView} style={{ flex: 1 }} /></RemoteDesktopFullscreenPortal>}
    <div className="workbench-screen" hidden={away}>
      <ChatMode agents={agents} sessions={{}} stateMap={stateMap} activeAgentId={activeAgent} visible
        unreadByAgent={{}} language="en" ui={ui} connectionId={connectionId} connectionScope={connectionScope}
        mobile={layout.mobile} regular={layout.regular} mobilePage={pane}
        onActiveAgentChange={open} onMobileBack={() => setPane('list')} onMobilePageChange={setPane}
        renderAgentPanel={(item, panelProps) => <AgentPanel key={item.id} agent={item} state={item.id === 'alpha' ? { ...state, messages: [...messages, ...extra] } : stateMap[item.id]}
          ui={ui} connectionId={connectionId} connectionScope={connectionScope} language="en"
          backendCatalogue={{}} commands={[]} onSend={async () => {}} {...panelProps} />} />
    </div>
    <ReadingDock connectionId={connectionId} ui={ui} activeAgentId={activeAgent} {...readingDockNavigation({ renderedView, mobile: layout.mobile, mobilePage: pane, openChat, blackboardEntry, exitBlackboard, setLayout })} />
    {away && (layout.mobile ? <MobileNavigation route={{tab:'canvas'}} text={getMobileWorkbenchText('en')}
      onNavigate={({tab}) => setAway(tab !== 'chats')} /> :
      <OperationalFooter messages={['Status']} />)}
  </div>;
}

createRoot(document.getElementById('root')).render(<Fixture />);
