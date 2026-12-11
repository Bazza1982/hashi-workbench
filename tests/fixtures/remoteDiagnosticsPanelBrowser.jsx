// Mounts the real Remote diagnostics panel with the real design-system CSS, so
// the folded section and the ignore/restore action are measured where they
// actually live. Only the network is answered locally: no installed instance is
// contacted.
import React from 'react';
import { createRoot } from 'react-dom/client';
import HashiRemoteDiagnostics from '../../src/features/workbench-shell/HashiRemoteDiagnostics.jsx';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { fixtureConnections, activeConnectionId } from './remoteDiagnosticsConnections.js';

const params = new URLSearchParams(window.location.search);
const ui = WORKBENCH_UI_TEXT[params.get('language') || 'zh-CN'] || WORKBENCH_UI_TEXT.en;

window.fixture = { ready: false, ui };
const root = createRoot(document.getElementById('root'));
root.render(
  <HashiRemoteDiagnostics
    connections={fixtureConnections.map((connection) => ({ ...connection }))}
    activeConnectionId={activeConnectionId}
    ui={ui}
  />,
);
window.fixture.ready = true;
