// Auto Draft Reply acceptance surface: the real System Settings (with its own
// hook against the real Workbench routes) above the real chat composer. Only
// the network is answered locally.
import React, { useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import SystemSettings from '../../src/features/workbench-shell/SystemSettings.jsx';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { ensureDraftDeviceId } from '../../src/features/chat-panel/composerDraftDevice.js';

const params = new URLSearchParams(location.search);
const language = params.get('lang') || 'zh-CN';
const agent = { id: 'agent3', name: 'agent3', displayName: 'agent3', online: true, is_active: true };
const ui = { ...WORKBENCH_UI_TEXT.en, ...getChatExperienceText('en') };
const sent = [];
window.fixture = { sent, ready: false };

function Fixture() {
  const [state, setState] = useState({
    messages: [
      { role: 'user', content: '滑块位移幅度太小，帮我放大一点', messageRef: 'm1' },
      { role: 'assistant', content: '已把位移放大并重新导出五帧', messageRef: 'm2' },
    ],
    isTyping: false,
  });
  window.fixture.setGenerating = (value) => flushSync(() => {
    setState((previous) => ({ ...previous, isTyping: value === true }));
  });
  return (
    <div className="app theme-dark">
      <SystemSettings language={language} defaultOpen refreshMode="normal" onRefreshModeChange={() => {}} />
      <AgentPanel
        agent={agent}
        state={state}
        ui={ui}
        connectionId="auto-draft-fixture"
        connectionScope="https://auto-draft.invalid"
        language={language}
        backendCatalogue={{}}
        commands={[]}
        onSend={async (_agent, text) => { sent.push(text); window.fixture.sent = sent; }}
      />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Fixture />);
await ensureDraftDeviceId();
window.fixture.ready = true;
