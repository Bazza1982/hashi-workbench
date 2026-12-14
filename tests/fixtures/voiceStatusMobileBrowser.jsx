import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/chat-mode.css';
import '../../src/design-system/patterns/simple-mode.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';
import ChatMode from '../../src/features/chat-mode/ChatMode.jsx';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { useMobileWorkbench } from '../../src/features/mobile-workbench/useMobileWorkbench.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';

const params = new URLSearchParams(location.search);
const withPendingVoice = params.has('pending-voice');
const voiceSend = params.get('voice-send') || 'ok';

const agent = { id: 'voice-fixture', name: 'Voice fixture', online: true, is_active: true };
const connectionId = 'voice-fixture';
const connectionScope = 'https://voice-fixture.invalid';
const sessionId = 'voice-session';
const contextGeneration = 1;
const request = { requestId: 'req-voice-1', runId: 'run-voice-1', sessionId, contextGeneration,
  phase: 'transcribing', executionTerminal: false };
const baseState = { messages: [], sessionId, contextGeneration, historyStatus: 'ready', hasTranscriptSnapshot: true };
if (params.has('queued')) {
  agent.execution_queue_reasons = { 'queue-test': 'agent_capacity' };
  Object.assign(baseState, { isTyping: true, activeRequestId: 'queue-test' });
}
const stateMap = {
  [agent.id]: withPendingVoice ? {
    ...baseState,
    requestPresentations: { 'req-voice-1': request },
    // `pendingVoiceRequest` discovers the pending Run from canonical prompts.
    messages: [{ id: 'msg-voice-1', role: 'user', content: '', requestId: 'req-voice-1', runId: 'run-voice-1',
      attachments: [{ id: 'att-voice-1', semantic_role: 'voice_message' }] }],
  } : baseState,
};
const ui = { ...WORKBENCH_UI_TEXT.en, ...getChatExperienceText('en') };

window.fixture = { ready: false, sends: 0 };

async function onSendVoice() {
  window.fixture.sends += 1;
  if (voiceSend === 'fail') throw Object.assign(new Error('fixture voice send failed'), { code: 'voice_upload_failed' });
  if (voiceSend === 'pending') return new Promise(() => {});
  if (voiceSend === 'confirm') {
    return { voice_confirmation: { session_id: sessionId, context_generation: contextGeneration,
      transcript: 'fixture transcript', pending_id: 'pending-1' } };
  }
  return {};
}

function Fixture() {
  const layout = useMobileWorkbench();
  const [mobilePage, setMobilePage] = useState('chat');
  const [activeAgentId, setActiveAgentId] = useState(agent.id);
  window.fixture.layout = layout.layoutMode;
  return <div ref={layout.rootRef} className={'app theme-dark ' + (layout.mobile ? 'is-mobile' : 'is-' + layout.layoutMode)}>
    <ChatMode agents={[agent]} sessions={{}} stateMap={stateMap} activeAgentId={activeAgentId}
      unreadByAgent={{}} language="en" ui={ui} connectionId={connectionId} connectionScope={connectionScope}
      mobile={layout.mobile} regular={layout.regular} mobilePage={mobilePage}
      onActiveAgentChange={id => { setActiveAgentId(id); setMobilePage('chat'); }}
      onMobileBack={() => setMobilePage('list')} onMobilePageChange={setMobilePage}
      renderAgentPanel={(item, panelProps) => <AgentPanel key={item.id} agent={item}
        state={stateMap[item.id]} ui={ui} connectionId={connectionId} connectionScope={connectionScope}
        language="en" backendCatalogue={{}} commands={[]}
        onSend={async () => {}} {...panelProps} onSendVoice={onSendVoice} />} />
  </div>;
}

createRoot(document.getElementById('root')).render(<Fixture />);
window.fixture.ready = true;
