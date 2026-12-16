import React from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import App from './App.jsx';
import { installUiObservability } from './uiObservability.js';
import { installUiInteractionOutcomes } from './uiInteractionOutcome.js';
import { registerWorkbenchServiceWorker } from './features/ui-experience/pwaRegistration.js';
import { installConnectionGraceFetch } from './features/workbench-runtime/connectionGraceFetch.js';
import {
  applyUrlLanguageOverride,
  applyUrlThemeOverride,
} from './features/workbench-runtime/runtimePolicy.js';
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
import { installPreloadErrorRecovery } from './features/blackboard/staleChunkRecovery.js';

// Stale-chunk recovery (PIT-11): after a Workbench auto-update an open tab may
// fail to import chunks that no longer exist on disk. Vite surfaces this as a
// window 'vite:preloadError' event. Cure it with exactly ONE reload — the
// reload re-fetches index.html, which references the new chunks. The
// sessionStorage guard is keyed to the current build entry URL so a
// persistently broken chunk can never produce an infinite reload loop.
// import.meta.url (not location.href) because ES modules have no
// document.currentScript, and the module URL is what changes per build.
// Do NOT pass sessionStorage here: reading globalThis.sessionStorage at this
// call site throws SecurityError BEFORE the installer's own try/catch can
// run (restricted browsers). Omitting it lets the installer read storage
// safely inside its try/catch (PIT-10 fail-closed).
installPreloadErrorRecovery({ window, buildKey: import.meta.url });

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
applyUrlLanguageOverride();
applyUrlThemeOverride();
installConnectionGraceFetch();
installUiObservability();
installUiInteractionOutcomes();
void registerWorkbenchServiceWorker();

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
