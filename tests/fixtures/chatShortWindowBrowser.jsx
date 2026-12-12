// The real chat shell at a short window (1440x700): WorkbenchHeader above the
// `.workbench-screen` that App.jsx renders, then the real ChatMode/AgentPanel.
// Twelve timestamped one-line messages and three composer thumbnails are the
// acceptance case: five whole messages must stay visible while the tray is usable.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/workbench-header.css';
import '../../src/design-system/patterns/hashi-connection-transition.css';
import '../../src/design-system/patterns/agent-registry.css';
import '../../src/design-system/patterns/panel-grid.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/chat-mode.css';
import '../../src/design-system/patterns/simple-mode.css';
import '../../src/design-system/patterns/operational-footer.css';
import '../../src/design-system/patterns/canvas-mode.css';
import '../../src/design-system/patterns/minato-mode.css';
import '../../src/design-system/patterns/blackboard-mode.css';
import '../../src/design-system/patterns/minato-modules.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';
import '../../src/design-system/patterns/experience-feedback.css';
import '../../src/features/command-menu/command-menu.css';
import '../../src/features/command-menu/command-panel.css';
import '../../src/features/chat-search/chat-search.css';
import '../../src/features/offline-read/offline-read.css';
import WorkbenchHeader from '../../src/features/workbench-shell/WorkbenchHeader.jsx';
import ChatMode from '../../src/features/chat-mode/ChatMode.jsx';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { useMobileWorkbench } from '../../src/features/mobile-workbench/useMobileWorkbench.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';

const params = new URLSearchParams(window.location.search);
const language = 'en';
const ui = {
  ...WORKBENCH_UI_TEXT[language],
  ...getChatExperienceText(language),
  chatMessageLocale: language,
};
const agent = { id: 'short-window', name: 'Short window', online: true, is_active: true };
const LINES = ['Morning check-in', 'Run the tests', 'Looks green', 'Ship it',
  'One more pass', 'Same here', 'Queue is empty', 'Deploy done',
  'Nice', 'Thanks', 'Ack', 'Closing out'];
const messages = LINES.map((text, at) => ({
  id: 'm' + (at + 1),
  role: at % 2 === 0 ? 'user' : 'assistant',
  messageRef: 'm' + (at + 1),
  content: text,
  timestamp: new Date(Date.UTC(2026, 11, 12, 0, at)).toISOString(),
}));
const stateMap = {
  [agent.id]: {
    sessionId: 'short-window-session',
    contextGeneration: 1,
    messages,
    olderHistoryComplete: true,
    olderHistoryStatus: 'ready',
  },
};
const hashi = { connections: [], active_connection: '' };

function Fixture() {
  const layout = useMobileWorkbench();
  const [activeAgentId, setActiveAgentId] = useState(agent.id);
  const [mobilePage, setMobilePage] = useState('chat');
  return (
    <div ref={layout.rootRef} className={'app theme-dark ' + (layout.mobile ? 'is-mobile' : 'is-' + layout.layoutMode)}
      style={{ height: '100vh' }}>
      {/* The real header at its real folded height: no clamp, so the assertion
          measures what a 1440x700 window actually shows. */}
      <WorkbenchHeader
        hashi={hashi} hashiSelecting={false} language={language} layout={layout}
        onLanguageChange={() => {}} onLayoutChange={() => {}} onHashiConnectionChange={() => {}}
        onThemeChange={() => {}} system={{}} theme="dark" ui={ui}
        mobile={layout.mobile} showInactiveAgents readOnly={false}
        onShowInactiveAgentsChange={() => {}} onOpenAgentManagement={() => {}}
      />
      <div className="workbench-screen" style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <ChatMode
          agents={[agent]} sessions={{}} stateMap={stateMap} activeAgentId={activeAgentId}
          unreadByAgent={{}} language={language} ui={ui}
          connectionId="short-window" connectionScope="https://short-window.invalid"
          mobile={layout.mobile} regular={layout.regular} mobilePage={mobilePage}
          visible readOnly={false} roster={null}
          onActiveAgentChange={(id) => { setActiveAgentId(id); setMobilePage('chat'); }}
          onMobileBack={() => setMobilePage('list')}
          onMobilePageChange={setMobilePage}
          renderAgentPanel={(item, panelProps) => (
            <AgentPanel key={item.id} agent={item} state={stateMap[item.id]} ui={ui}
              connectionId="short-window" connectionScope="https://short-window.invalid"
              language={language} backendCatalogue={{}} commands={[]}
              {...panelProps} onSend={async () => {}} />
          )}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Fixture />);
window.fixture = { ready: true, query: params.toString() };
