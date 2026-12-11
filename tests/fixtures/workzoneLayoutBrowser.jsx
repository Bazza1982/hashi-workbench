// Isolated real Workbench insights panel with the real design-system CSS.
// No installed service, HASHI connection, credential or user browser is used:
// the overview, insight-section, workzone and event endpoints are answered by
// this fixture. The panel width is bounded so a narrow sidebar can be measured
// the same way it is painted in the product.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/chat-mode.css';
import ChatInsightsPanel from '../../src/features/chat-mode/ChatInsightsPanel.jsx';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';

const params = new URLSearchParams(window.location.search);
const width = Number(params.get('width')) || 320;
const language = params.get('lang') || 'zh-CN';

async function boot() {
  const scenario = await fetch('/fixture/scenario').then(response => response.json());
  const workzone = scenario.workzone;
  const agent = {
    id: 'agent-demo',
    name: 'Demo Agent',
    status: 'idle',
    online: true,
    workzone_state: { revision: workzone.revision, slots: workzone.slots },
  };
  const root = createRoot(document.getElementById('root'));
  root.render((
    <div id="fixture-panel" style={{ width, maxWidth: width }}>
      <ChatInsightsPanel
        agent={agent}
        connectionId="fixture-connection"
        connectionScope="fixture-scope"
        language={language}
        ui={WORKBENCH_UI_TEXT[language] || WORKBENCH_UI_TEXT.en}
      />
    </div>
  ));
  window.fixture = { ready: true, width };
}

void boot();
