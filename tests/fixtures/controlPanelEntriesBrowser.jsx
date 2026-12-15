import React from 'react';
import { createRoot } from 'react-dom/client';
import ControlPanel from '../../src/features/control-panel/ControlPanel.jsx';
import CommandPanel from '../../src/features/command-menu/CommandPanel.jsx';
import { RosterControls } from '../../src/features/roster/RosterSections.jsx';
import { projectAgentMembers } from '../../src/features/roster/rosterPolicy.js';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/design-system/patterns/mobile-workbench.css';
// The product base sheet: `.app` is the flex column that gives the screen its
// height, so without it a short surface would clip the panel instead of letting
// the entry list scroll.
import '../../src/styles.css';
import '../../src/features/command-menu/command-panel.css';

// Real component, real stylesheet, no backend: this harness exists to measure
// the one thing unit tests cannot — whether the top bar and the phone menu
// actually fit the viewport.
const params = new URLSearchParams(window.location.search);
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

const agents = Array.from({ length: 6 }, (_, index) => ({
  id: `agent-${index}`,
  name: `agent-${index}`,
  displayName: `Agent ${index}`,
  role: 'builder',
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

// A save whose answer comes back as a revision conflict: the editor must keep
// its draft and recovery controls while the write is pending and after it fails.
const conflict = params.get('conflict') === '1';
let notifyHarness = () => {};
const buildPanel = (rosterLive) => <ControlPanel
  agents={agents}
  stateMap={{}}
  unreadByAgent={{}}
  connectionId="hashi8"
  connectionScope="instance"
  language="en"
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
  renderSystemSettings={body('SYSTEM')}
  renderAnnouncements={body('ANNOUNCEMENTS')}
  renderCommandPanel={({ close } = {}) => <CommandPanel
    open embedded panel="global" language="en"
    connectionId="hashi8" connectionBusy={false} scopeLabel="Global"
    onRun={() => {}} onClose={close}
    fetchCatalog={async () => ({ ok: true, payload: { ok: true, panel: 'global', locale: 'en', commands: [] } })} />}
  commandPanelLabel="Commands"
  agentManagementRequest={agentManagementRequest}
  onAgentManagementRequestHandled={() => {}}
  renderAgentRegistry={({ agentId } = {}) => React.createElement('p', null, `REGISTRY-BODY:${agentId || ''}`)}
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
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (conflict) return { ok: false, code: 'roster_revision_conflict' };
      return { ok: true, layout };
    } finally {
      roster.saving = false;
      notifyHarness();
    }
  },
});

function Harness() {
  const [, force] = React.useReducer((count) => count + 1, 0);
  React.useEffect(() => { notifyHarness = force; return () => { notifyHarness = () => {}; }; }, []);
  return buildPanel(liveRoster());
}

const theme = params.get('theme') || 'bright';
createRoot(document.getElementById('root')).render(<div className={'app theme-' + theme}>{shell
  ? <div className="is-mobile">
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
  </div>
  : <Harness />}</div>);
