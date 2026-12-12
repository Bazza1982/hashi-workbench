import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/workbench-header.css';
import { LANGUAGE_STORAGE_KEY, applyLaunchLanguage } from '../../src/features/workbench-runtime/launchLanguage.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import WorkbenchHeader from '../../src/features/workbench-shell/WorkbenchHeader.jsx';

// The exact call main.jsx makes, so the page proves the real hand-over rather
// than a re-implementation of it.
const language = applyLaunchLanguage({
  search: window.location.search,
  href: window.location.href,
  history: window.history,
  storage: window.localStorage,
}) || 'en';

const ui = WORKBENCH_UI_TEXT[language] || WORKBENCH_UI_TEXT.en;
const hashi = {
  active_connection: 'HUB_FF26835B66954A38AC251A0E',
  connections: [
    {
      id: 'HUB_FF26835B66954A38AC251A0E',
      display_name: 'Barry Li的虚拟机',
      enabled: true,
      discovery_status: { gateway_status: 'ready' },
    },
    { id: 'HUB_LOCAL_ONLY', enabled: true, discovery_status: { gateway_status: 'ready' } },
  ],
};

createRoot(document.getElementById('root')).render(
  <div className="app theme-teams" data-fixture="hub-launch">
    <WorkbenchHeader
      language={language}
      layout="chats"
      theme="teams"
      ui={ui}
      system={{}}
      hashi={hashi}
      hashiSelecting={false}
      onLanguageChange={() => {}}
      onLayoutChange={() => {}}
      onHashiConnectionChange={() => {}}
      onThemeChange={() => {}}
      onOpenAgentManagement={() => {}}
      showInactiveAgents
      onShowInactiveAgentsChange={() => {}}
    />
  </div>,
);

window.__fixture = {
  language,
  storedLanguage: window.localStorage.getItem(LANGUAGE_STORAGE_KEY),
  search: window.location.search,
};
