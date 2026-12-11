// The real Operations Console (Minato) page with the real design-system CSS.
// The surface manifest comes from the real Minato surface service through the
// fixture server, so the three panels under test are the ones the product draws.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/minato-mode.css';
import '../../src/design-system/patterns/minato-modules.css';
import MinatoMode from '../../src/features/minato-mode/MinatoMode.jsx';

const params = new URLSearchParams(location.search);
const language = params.get('lang') || 'en';
const theme = params.get('theme') || 'dark';

const agents = [
  { id: 'kqs', name: 'kqs', displayName: 'kqs' },
  { id: 'yun', name: 'yun', displayName: 'yun' },
];

// The console reads Agent decisions per session, exactly like the chat panel.
const stateMap = {
  kqs: { sessionId: 'sess-kqs', contextGeneration: 2 },
  yun: { sessionId: 'sess-yun', contextGeneration: 1 },
};

const ISSUE_SUMMARY = 'gateway run monitor lost 89 events in a row while the WAL was busy; every retry timed out at 150 ms, so the observation queue dropped the batch instead of waiting.';
window.__fixtureIssueSummary = ISSUE_SUMMARY;window.__dispatched = [];

// The workbench's own three reports. A test that needs a different list — or
// the same report as a second occurrence — sets it through the fixture server,
// which the page receives as window.__fixtureIssues.
const DEFAULT_ISSUES = [
  {
    code: 'gateway_lost_events',
    component: 'gateway',
    severity: 'error',
    summary: ISSUE_SUMMARY,
    instance: 'issue-0d6b1c2f8a4e5d7b9c0a1e2f3d4b5c6a7e8f9d0b',
  },
  {
    code: 'gateway_lost_events',
    component: 'gateway',
    severity: 'error',
    summary: ISSUE_SUMMARY,
    instance: 'issue-0d6b1c2f8a4e5d7b9c0a1e2f3d4b5c6a7e8f9d0b',
  },
  {
    code: 'agent_telegram_unavailable',
    component: 'telegram',
    severity: 'warning',
    summary: 'Telegram mirror is unavailable for kqs.',
    affected_agents: ['kqs'],
    instance: 'issue-7a3e5c1b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a0c',
  },
];

function Fixture() {
  return (
    <div className={'app theme-' + theme}>
      <MinatoMode
        agents={agents}
        announcements={Array.isArray(window.__fixtureAnnouncements) ? window.__fixtureAnnouncements : []}
        connectionId="conn-fixture"
        connectionScope="scope-fixture"
        language={language}
        onDispatchIssue={async (agentId, body) => { window.__dispatched.push({ agentId, body }); }}
        onNavigate={() => {}}
        stateMap={stateMap}
        operationalWarnings={Array.isArray(window.__fixtureIssues)
          ? window.__fixtureIssues
          : DEFAULT_ISSUES}
      />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Fixture />);