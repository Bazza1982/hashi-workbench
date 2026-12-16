import React from 'react';
import { createRoot } from 'react-dom/client';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import AgentRegistry from '../../src/features/agent-registry/AgentRegistry.jsx';
import ControlPanel from '../../src/features/control-panel/ControlPanel.jsx';
import CommandPanel from '../../src/features/command-menu/CommandPanel.jsx';
import { RuntimeSettingsPanel } from '../../src/features/workbench-shell/RuntimeSettingsPanel.jsx';
import '../../src/features/workbench-shell/runtime-settings.css';
import { RosterControls } from '../../src/features/roster/RosterSections.jsx';
import { projectAgentMembers } from '../../src/features/roster/rosterPolicy.js';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
// The product base sheet: `.app` is the flex column that gives the screen its
// height, so without it a short surface would clip the panel instead of letting
// the entry list scroll.
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/agent-registry.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';
import '../../src/features/command-menu/command-panel.css';

// Real component, real stylesheet, no backend: this harness exists to measure
// the one thing unit tests cannot — whether the top bar and the phone menu
// actually fit the viewport.
const params = new URLSearchParams(window.location.search);
const language = params.get('language') || 'en';
const mobile = params.get('mobile') === '1';
// Offline read-only mode disables anything that would write roster state.
const readOnly = params.get('readOnly') === '1';
// A cached layout whose live read went stale: the editor must stay shut.
const stale = params.get('stale') === '1';
// The real app puts the panel inside the mobile screen: a page heading above it
// and the bottom navigation below it. `shell=1` reproduces that so a short
// surface (phone landscape) clips exactly the way the product does.
const shell = params.get('shell') === '1';
// `manage=1` reproduces the product's plain "open the control panel" request;
// `manage=agent-2` reproduces a deep link that names one Agent. The product
// sends the first one from the phone's settings entry, before any Agent exists.
const manage = params.get('manage') || '';
const agentManagementRequest = manage
  ? { agentId: manage === '1' ? '' : manage, action: 'manage', connectionId: 'hashi8', connectionScope: 'instance' }
  : null;

const catalogue = { 'her-v3': { creation: { mode: 'model' } } };
const agents = Array.from({ length: 6 }, (_, index) => ({
  id: `agent-${index}`,
  name: `agent-${index}`, agent_lifecycle_id: `creation-${index}`,
  displayName: `Agent ${index}`,
  role: 'builder', isActive: true, status: 'active',
  engine: 'her-v3',
}));

const SCOPE = 'instance:hashi8';
const roster = {
  key: SCOPE,
  status: stale ? 'stale' : 'ready',
  saving: false,
  layout: {
    schema_version: 1,
    scope_id: SCOPE,
    revision: 3,
    groups: [{ id: 'core', name: 'Core', member_ids: [] }],
    ungrouped_member_ids: projectAgentMembers(agents, SCOPE).map((member) => member.id),
  },
  save: async (layout) => ({ ok: true, layout }),
  refresh: async () => null,
};

const body = (label) => () => React.createElement('p', null, `${label}-BODY`);

window.__refreshCount = 0;
const commandCatalog = {
  ok: true, panel: 'all', locale: 'en', capabilities: ['command_panel_scope'],
  contract: { type: 'hashi.command-catalog', version: 1 },
  categories: [{ id: 'maintenance', label: 'Maintenance' }, { id: 'status', label: 'Status' }],
  commands: ['version', 'restart'].map((name, index) => ({
    name, description: index ? 'Restart the instance' : 'Current build', scope: 'global',
    panel_category: index ? 'maintenance' : 'status', panel_visible: true, panels: { agent: false, global: true },
    actions: { agent: [], global: [{ action_id: 'show', panel: 'global', label: index ? 'Restart' : 'Version',
      command_template: '/' + name, danger_confirm: Boolean(index), requires_input: false }] },
  })),
};
window.__commands = [];
const runtimeTransport = {
  fetch: async () => ({ ok: true, snapshot: { ok: true, settings: {
    revision: 'fixture', values: { timeout: 60, live: 45 }, defaults: { timeout: 60, live: 45 }, overridden: [],
    specs: Object.fromEntries(['timeout', 'live'].map((key, index) => [key, {
      key, kind: 'int', default: index ? 45 : 60, min: 5, max: 180, unit: 's', group: index ? 'live_voice' : 'call',
      label_zh: index ? '开场超时' : '呼叫提供方 HTTP 超时', description_zh: '提供方 HTTP 请求的总超时时长。'
    }]))
  } } }),
};


// A save whose answer comes back as a revision conflict: the editor must keep
// its draft and recovery controls while the write is pending and after it fails.
const conflict = params.get('conflict') === '1';
let notifyHarness = () => {};
const buildPanel = (rosterLive, showInactive, setShowInactive) => <ControlPanel
  agents={agents}
  creationCatalogue={catalogue}
  selected={[]} onSelectionChange={(id, checked) => { window.__selection = { id, checked }; }}
  stateMap={{}}
  unreadByAgent={{}}
  connectionId="hashi8"
  connectionScope="instance"
  language={language}
  showInactiveAgents={showInactive}
  onShowInactiveAgentsChange={setShowInactive}
  showInactiveAgentsLabel={getChatExperienceText(language).chatShowInactiveAgents}
  refreshing={false}
  onRefresh={() => { window.__refreshCount += 1; }}
  onOpenChat={() => {}}
  mobile={mobile}
  readOnly={readOnly}
  roster={rosterLive}
  renderRosterControls={({ label, disabled, open, onOpenChange, hideTrigger } = {}) => <RosterControls roster={rosterLive}
    agents={agents} language="en" buttonLabel={label} disabled={disabled}
    open={open} onOpenChange={onOpenChange} hideTrigger={hideTrigger} />}
  renderUserProfile={body('PROFILE')}
  renderSystemSettings={() => <>{body('SYSTEM')()}<RuntimeSettingsPanel language="zh-CN" connectionId="hashi8" transport={runtimeTransport} /></>}
  renderAnnouncements={body('ANNOUNCEMENTS')}
  renderCommandPanel={({ close } = {}) => <CommandPanel
    open embedded panel="global" language="en"
    connectionId="hashi8" connectionBusy={false} scopeLabel="Global"
    onRun={async command => { window.__commands.push(command); }} onClose={close}
    fetchCatalog={async () => ({ ok: true, payload: commandCatalog })} />}
  commandPanelLabel="Commands"
  agentManagementRequest={agentManagementRequest}
  onAgentManagementRequestHandled={() => {}}
  renderAgentRegistry={({ agentId, openAddOnMount, key, action }) => <AgentRegistry key={key}
    roster={rosterLive} agents={agents} selected={[]} readOnly={readOnly} ui={WORKBENCH_UI_TEXT.en} language="en" backendCatalogue={catalogue}
    connectionId="hashi8" connectionScope="instance" presentation="drawer" defaultOpen
    initialAgentId={agentId} initialAction={action} openAddOnMount={openAddOnMount} showSystemActions={false} />}
/>;

// The roster client normally owns saving:true. Mutating the fixture roster and
// re-rendering keeps that behaviour without pulling in the real client.
const liveRoster = () => ({
  ...roster,
  save: async (layout) => {
    window.__rosterSaveCalls = (window.__rosterSaveCalls || 0) + 1;
    roster.saving = true;
    notifyHarness();
    try {
      await (window.__saveGate ?? new Promise((resolve) => setTimeout(resolve, 350)));
      if (conflict) return { ok: false, code: 'roster_revision_conflict' };
      roster.layout = { ...layout, revision: roster.layout.revision + 1 };
      window.__saved = roster.layout;
      return { ok: true, layout: roster.layout };
    } finally {
      roster.saving = false;
      notifyHarness();
    }
  },
});

function Harness() {
  const [, force] = React.useReducer((count) => count + 1, 0);
  React.useEffect(() => { notifyHarness = force; return () => { notifyHarness = () => {}; }; }, []);
  const [showInactive, setShowInactive] = React.useState(true);
  return buildPanel(liveRoster(), showInactive, setShowInactive);
}

const theme = params.get('theme') || 'bright';
createRoot(document.getElementById('root')).render(<div className={'app theme-' + theme + (shell ? ' is-mobile' : '')}>{shell
  ? <>
    <div className="workbench-screen mobile-workspace">
      <div className="mobile-page-heading">
        <button type="button" data-ui-variant="quiet" aria-label="Back">‹</button>
        <h1>Workspace</h1>
      </div>
      <Harness />
    </div>
    <nav className="mobile-bottom-nav" aria-label="Sections">
      {['Chats', 'Canvas', 'Console', 'Settings'].map((label) => <button key={label} type="button">{label}</button>)}
    </nav>
  </>
  : <Harness />}</div>);
