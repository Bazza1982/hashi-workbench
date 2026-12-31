import React, { useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import ChatMode from '../../src/features/chat-mode/ChatMode.jsx';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { useMobileWorkbench } from '../../src/features/mobile-workbench/useMobileWorkbench.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { composerDraftKey } from '../../src/features/chat-panel/composerDraftPolicy.js';
import { getComposerDraftScope } from '../../src/features/chat-panel/composerDraftSync.js';
import { ensureDraftDeviceId, readDraftJournal } from '../../src/features/chat-panel/composerDraftDevice.js';

const viewport = document.createElement('meta');
viewport.name = 'viewport';
viewport.content = 'width=device-width, initial-scale=1';
document.head.append(viewport);
const params = new URLSearchParams(location.search);
const firstChat = params.has('first-chat');
const unreadBatch = params.has('unread-batch');
// Opt-in: hold the send before it touches the network, so a test can edit the
// composer while that send is still pending.
let releaseSendStart = null;
const sendStartHeld = params.has('hold-send-start')
  ? new Promise(resolve => { releaseSendStart = resolve; })
  : null;
const agent = { id: params.get('agent') || 'chat-integration', name: 'Chat integration', online: true, is_active: true };
const previousAgent = { ...agent, id: 'previous-chat', name: 'Previous chat' };
const agents = unreadBatch ? [
  agent, ...Array.from({ length: 26 }, (_, index) => ({
    ...agent, id: 'unread-' + index, name: 'Unread Agent ' + index,
  })),
] : firstChat ? [previousAgent, agent] : [agent];
const connectionId = 'chat-integration';
const connectionScope = 'https://chat-integration.invalid';
const initialStateMap = {
  [agent.id]: firstChat ? { messages: [], historyStatus: 'ready', hasTranscriptSnapshot: true }
    : { messages: [], sessionId: 'integration-session', contextGeneration: 1 },
  [previousAgent.id]: { messages: [], sessionId: 'previous-session', contextGeneration: 1 },
};
const ui = { ...WORKBENCH_UI_TEXT.en, ...getChatExperienceText('en') };
const key = composerDraftKey(connectionId, agent.id, connectionScope);
const scope = getComposerDraftScope(connectionId, agent.id, connectionScope);
window.fixture = {
  key, scope, ready: false, journal: () => readDraftJournal(key),
  releaseSendStart: () => releaseSendStart?.(),
};
function Fixture() {
  const layout = useMobileWorkbench();
  const [roster, setRoster] = useState(agents);
  window.fixture.reverseRoster = () => flushSync(() => setRoster(items => [...items].reverse()));
  // A background conversation commits: the whole map is replaced and only the
  // other Agent's slice changes, exactly like App after a reception commit.
  const [stateMap, setStateMap] = useState(initialStateMap);
  window.fixture.commitBackground = (times = 1) => flushSync(() => setStateMap(previous => {
    let next = previous;
    for (let index = 0; index < times; index += 1) {
      next = {
        ...next,
        'background-agent': {
          sessionId: 'background-session',
          contextGeneration: 1,
          messages: [{ role: 'assistant', content: 'background ' + index, messageRef: 'bg-' + index }],
        },
      };
    }
    return next;
  }));
  window.fixture.commitActive = text => flushSync(() => setStateMap(previous => {
    const current = previous[agent.id] || { sessionId: 'integration-session', contextGeneration: 1 };
    return {
      ...previous,
      [agent.id]: {
        ...current,
        messages: [...(current.messages || []), { role: 'assistant', content: text, messageRef: 'active-' + text }],
      },
    };
  }));
  const [mobilePage, setMobilePage] = useState('chat');
  const [activeAgentId, setActiveAgentId] = useState(firstChat ? previousAgent.id : agent.id);
  window.fixture.stateMap = stateMap;
  const [unreadWarningCount, setUnreadWarningCount] = useState(unreadBatch ? agents.length : 0);
  window.fixture.layout = layout.layoutMode;
  window.fixture.setUnreadWarningCount = setUnreadWarningCount;
  return <div ref={layout.rootRef} className={'app theme-dark ' + (layout.mobile ? 'is-mobile' : 'is-' + layout.layoutMode)}>
    <ChatMode agents={roster} sessions={{}} stateMap={stateMap} activeAgentId={activeAgentId}
      unreadByAgent={Object.fromEntries(agents.slice(0, unreadWarningCount)
        .map(item => [item.id, { storageError: true, syncError: true }]))}
      language="zh-CN" ui={ui} connectionId={connectionId} connectionScope={connectionScope}
      mobile={layout.mobile} regular={layout.regular} mobilePage={mobilePage}
      onActiveAgentChange={id => { setActiveAgentId(id); setMobilePage('chat'); }}
      onMobileBack={() => setMobilePage('list')} onMobilePageChange={setMobilePage}
      renderAgentPanel={(item, panelProps) => <AgentPanel key={item.id} agent={item}
        state={stateMap[item.id]} ui={ui} connectionId={connectionId} connectionScope={connectionScope}
        language="zh-CN" backendCatalogue={{}} commands={[]}
        onSend={async (source, text) => {
          const response = await fetch('/fixture/send', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ agent: source.id, text }),
          });
          if (!response.ok) throw new Error('fixture_send_failed');
        }} {...panelProps}
        onSendStarted={sendStartHeld ? async () => { await sendStartHeld; return null; } : undefined} />} />
  </div>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
await ensureDraftDeviceId();
window.fixture.ready = true;
