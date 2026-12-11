import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { useMobileWorkbench } from '../../src/features/mobile-workbench/useMobileWorkbench.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { composerDraftKey } from '../../src/features/chat-panel/composerDraftPolicy.js';
import { getComposerDraftScope, pullDraftFromServer, syncAgentsDrafts } from '../../src/features/chat-panel/composerDraftSync.js';
import { ensureDraftDeviceId, readDraftJournal } from '../../src/features/chat-panel/composerDraftDevice.js';

const agentId = new URLSearchParams(location.search).get('agent') || 'ime-browser';
const connectionId = 'ime-browser-fixture';
const connectionScope = 'https://ime-fixture.invalid';
const key = composerDraftKey(connectionId, agentId, connectionScope);
const scope = getComposerDraftScope(connectionId, agentId, connectionScope);
window.fixture = { key, scope, ready: false, journal: () => readDraftJournal(key) };
window.fixture.pull = () => pullDraftFromServer(scope, key, document.querySelector('textarea').value);
window.fixture.refreshDrafts = () => syncAgentsDrafts(connectionId, [agentId], connectionScope);
function Fixture() {
  const layout = useMobileWorkbench();
  const [visible, setVisible] = useState(true);
  const [readOnly, setReadOnly] = useState(false);
  // The composer draft only becomes read-only/hidden for archived-history
  // navigation (draftReadOnly = historyNavigation.readOnly). The Agent-level
  // readOnly prop blocks sending but intentionally keeps drafts editable
  // while the chat backend is unavailable.
  const [historyReadOnly, setHistoryReadOnly] = useState(false);
  const [connected, setConnected] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  window.fixture.setVisible = setVisible;
  window.fixture.setReadOnly = setReadOnly;
  window.fixture.setHistoryReadOnly = setHistoryReadOnly;
  window.fixture.setConnected = setConnected;
  window.fixture.setCancelling = setCancelling;
  const historyNavigation = historyReadOnly ? {
    readOnly: true,
    onCurrent: () => {}, onBack: () => {}, onPrevious: () => {}, onNext: () => {},
  } : null;
  return <div ref={layout.rootRef} className="app">
    <div hidden={!visible}><AgentPanel
      agent={{ id: agentId, name: 'IME fixture', online: connected }}
      state={{ messages: [], sessionId: 'ime-session', contextGeneration: 1, cancellingRequest: cancelling }}
      ui={{ ...WORKBENCH_UI_TEXT.en, ...getChatExperienceText('en') }}
      connectionId={connectionId} connectionScope={connectionScope} language="zh-CN"
      backendCatalogue={{}} commands={[]} transcriptVisible={visible} readOnly={readOnly}
      historyNavigation={historyNavigation}
      mobileComposer composerPlaceholder="IME fixture"
      onSend={async (_agent, text) => {
        const response = await fetch('/fixture/send', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        return response.json();
      }}
    /></div>
  </div>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
await ensureDraftDeviceId();
window.fixture.ready = true;
