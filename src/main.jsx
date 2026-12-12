import React from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import App from './App.jsx';
import { installUiObservability } from './uiObservability.js';
import { installUiInteractionOutcomes } from './uiInteractionOutcome.js';
import { registerWorkbenchServiceWorker } from './features/ui-experience/pwaRegistration.js';
import { applyLaunchLanguage } from './features/workbench-runtime/launchLanguage.js';
import { installConnectionGraceFetch } from './features/workbench-runtime/connectionGraceFetch.js';
import './design-system/tokens.generated.css';
import './design-system/theme-tokens.css';
import './styles.css';
import './design-system/components.generated.css';
import './design-system/patterns/workbench-header.css';
import './design-system/patterns/hashi-connection-transition.css';
import './design-system/patterns/agent-registry.css';
import './design-system/patterns/panel-grid.css';
import './design-system/patterns/chat-panel.css';
import './design-system/patterns/chat-mode.css';
import './design-system/patterns/simple-mode.css';
import './design-system/patterns/operational-footer.css';
import './design-system/patterns/canvas-mode.css';
import './design-system/patterns/minato-mode.css';
import './design-system/patterns/blackboard-mode.css';
import './design-system/patterns/minato-modules.css';
import './design-system/patterns/mobile-workbench.css';
import './design-system/patterns/adaptive-workbench.css';
import './design-system/patterns/experience-feedback.css';
import './features/command-menu/command-menu.css';
import './features/command-menu/command-panel.css';
import './features/chat-search/chat-search.css';
import './features/offline-read/offline-read.css';

/**
 * Optional demo/dev bootstrap (only when Vite env is set).
 * Lets isolated feature runtimes force language/layout/title without
 * sharing localStorage with the main Workbench origin.
 */
function applyForcedWorkbenchDemoPrefs() {
  try {
    const lang = String(import.meta.env.VITE_WORKBENCH_FORCE_LANG || '').trim();
    if (lang) localStorage.setItem('workbench-lang', lang);
    const layout = String(import.meta.env.VITE_WORKBENCH_FORCE_LAYOUT || '').trim();
    if (layout) localStorage.setItem('workbench-layout', layout);
    const title = String(import.meta.env.VITE_WORKBENCH_FORCE_TITLE || '').trim();
    if (title) document.title = title;
  } catch {
    // private mode / storage blocked — UI still boots
  }
}

applyForcedWorkbenchDemoPrefs();
// A surface that opened us with ?lang=... already asked for that language, so it
// wins over the saved preference; the query is dropped once it has been read.
applyLaunchLanguage({
  search: window.location.search,
  href: window.location.href,
  history: window.history,
  storage: window.localStorage,
});
installConnectionGraceFetch();
installUiObservability();
installUiInteractionOutcomes();
void registerWorkbenchServiceWorker();

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
