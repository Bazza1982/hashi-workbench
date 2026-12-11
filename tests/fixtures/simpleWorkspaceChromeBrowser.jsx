// Real Simple Mode workspace chrome (real simpleUpgrade.css) at a phone
// viewport: the way out of Simple Mode must be visible, tappable, and it must
// sit in a row of its own instead of squeezing the conversation.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/features/simple-mode/simpleUpgrade.css';
import '../../src/styles.css';
import { SimpleWorkspaceChrome } from '../../src/features/simple-mode/SimpleWorkspaceChrome.jsx';
import SimpleMode from '../../src/features/simple-mode/SimpleMode.jsx';

const params = new URLSearchParams(location.search);
const hosted = params.get('hosted') === '1';
const language = params.get('lang') || 'en';
const frame = params.get('frame') || 'bare';

globalThis.__opened = [];
const chrome = (
  <SimpleWorkspaceChrome
    language={language}
    hosted={hosted}
    drawerOpen={false}
    onToggleDrawer={() => { globalThis.__drawerToggles = (globalThis.__drawerToggles || 0) + 1; }}
    onOpenLayout={(layout) => { globalThis.__opened.push(layout); }}
  />
);

// `workspace` reproduces the real row: the chrome is a sibling of the
// conversation inside `.simple-workspace` (display:flex), which is where the
// bar used to take the full width and leave the conversation 0px wide.
function WorkspaceFrame() {
  return (
    <div className="simple-workspace" style={{ height: '100vh' }} data-frame="workspace">
      {chrome}
      <aside className="simple-session-sidebar" data-probe="sidebar">
        <div className="simple-sidebar-heading"><strong>Conversations</strong></div>
      </aside>
      <div className="simple-conversation-content" data-probe="conversation">
        <div className="simple-conversation-panel" data-probe="panel">
          <textarea className="simple-composer-input" data-probe="composer" rows={2} defaultValue="" />
        </div>
      </div>
    </div>
  );
}

// `empty` is the real Simple Mode with no assistant available.
function EmptyState() {
  return (
    <SimpleMode
      agents={[]}
      activeAgentId={null}
      language={language}
      onAgentChange={() => {}}
      onResolvedAgentChange={() => {}}
      onLanguageChange={() => {}}
      onSwitchToChat={() => {}}
      onOpenFileShare={() => {}}
      onOpenLayout={(layout) => { globalThis.__opened.push(layout); }}
      renderAgentPanel={publishWorkspaceMenu}
      hosted={hosted}
    />
  );
}

// Mirrors SimpleWorkspace's menu bridge so the menu items can be clicked here.
const FIXTURE_MENU = {
  archived: () => { (globalThis.__workspaceActions ||= []).push('archived'); },
  browser: () => { (globalThis.__workspaceActions ||= []).push('browser'); },
  sessions: () => {
    (globalThis.__workspaceActions ||= []).push('sessions');
    globalThis.__drawerToggles = (globalThis.__drawerToggles || 0) + 1;
  },
};

function publishWorkspaceMenu(agent, text, theme, setMenu) {
  globalThis.setTimeout(() => { setMenu?.(FIXTURE_MENU); }, 0);
  return null;
}

const FIXTURE_AGENT = {
  id: 'fixture-agent',
  name: 'Fixture',
  display_name: 'Fixture',
  status: 'online',
  engine: 'codex',
  model: 'fixture-model',
  effort: 'normal',
  backend: 'codex',
};

// A framed page with an agent selected: the chrome drawer toggle and the Simple
// Mode menu both want to draw a hamburger here.
function FramedMenuScene() {
  return (
    <div className="simple-workspace" style={{ height: '100vh' }}>
      <SimpleWorkspaceChrome
        language={language}
        hosted={hosted}
        drawerOpen={false}
        onToggleDrawer={() => { globalThis.__drawerToggles = (globalThis.__drawerToggles || 0) + 1; }}
        onOpenLayout={(layout) => { globalThis.__opened.push(layout); }}
      />
      <SimpleMode
      agents={[FIXTURE_AGENT]}
      activeAgentId={FIXTURE_AGENT.id}
      language={language}
      onAgentChange={() => {}}
      onResolvedAgentChange={() => {}}
      onLanguageChange={() => {}}
      onSwitchToChat={() => {}}
      onOpenFileShare={() => {}}
      onOpenLayout={(layout) => { globalThis.__opened.push(layout); }}
      renderAgentPanel={publishWorkspaceMenu}
      hosted={hosted}
      />
    </div>
  );
}

const scenes = { bare: () => chrome, workspace: WorkspaceFrame, empty: EmptyState, menu: FramedMenuScene };
createRoot(document.getElementById('root')).render(scenes[frame]());