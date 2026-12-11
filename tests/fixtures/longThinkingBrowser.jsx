// Real Workbench AgentPanel in an isolated local browser fixture.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { appendRequestActivityEvents } from '../../src/features/chat-panel/requestActivityPresentation.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { getChatRuntimeText } from '../../src/features/chat-panel/chatRuntimeText.js';

window.fixture = { ready: false, painted: false, copied: null, renderMs: null };
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
  writeText: async (text) => { window.fixture.copied = text; },
  write: async () => { window.fixture.richWrite = true; },
} });

function Fixture() {
  const [messages, setMessages] = React.useState([]);
  React.useLayoutEffect(() => {
    if (!messages.length) return;
    requestAnimationFrame(() => {
      window.fixture.renderMs = performance.now() - window.fixture.started;
      window.fixture.painted = true;
    });
  }, [messages]);
  React.useEffect(() => {
    window.fixture.start = (count) => {
      window.fixture.painted = false;
      window.fixture.started = performance.now();
      const event = { sequence: 1, event_id: 'e1', block_id: 'b1',
        presentation_channel: 'thinking', presentation_enabled: true,
        raw_delta: '猫'.repeat(count) + 'END' };
      setMessages(appendRequestActivityEvents([], 'request', [event]));
    };
    window.fixture.ready = true;
  }, []);
  return <AgentPanel
    agent={{ id: 'performance-fixture', name: 'Fixture', online: true }}
    state={{ messages, sessionId: 'session', contextGeneration: 1, isTyping: false }}
    ui={{ ...WORKBENCH_UI_TEXT.en, ...getChatExperienceText('en'), ...getChatRuntimeText('en') }}
    connectionId="fixture" connectionScope="http://fixture.invalid" language="en"
    backendCatalogue={{}} commands={[]} readOnly
  />;
}
createRoot(document.getElementById('root')).render(<Fixture />);
