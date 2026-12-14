// Real Workbench header (desktop row and mobile Settings card) with the real
// design-system CSS, so the diagnostics chip is measured where it actually lives.
// Nothing is stubbed except the network: no installed service is contacted.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/workbench-header.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';
import '../../src/features/workbench-shell/system-settings.css';
import WorkbenchHeader from '../../src/features/workbench-shell/WorkbenchHeader.jsx';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getMobileWorkbenchText } from '../../src/features/mobile-workbench/mobileWorkbenchText.js';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') || 'telegram';
const layout = params.get('layout') || 'telegram';
const mobile = params.has('mobile');
const language = params.get('language') || 'zh-CN';
// The real App hides the whole header in Simple layout; mirror that so the
// "Simple gains no new control" requirement is exercised against real markup.
const simple = params.has('simple');
const connectivityFixture = params.has('connectivity');

const ui = WORKBENCH_UI_TEXT[language] || WORKBENCH_UI_TEXT.en;

// A saved offline instance plus a live one: the diagnostics entry targets any
// saved instance, so it must never depend on the selected backend being online.
const connections = [
  { id: 'hashi4', label: 'HASHI4', url: 'http://127.0.0.1:5176', enabled: true, online: true, active: true },
  { id: 'hashi6', label: 'HASHI6', url: 'http://127.0.0.1:8770', enabled: true, online: false },
];
if (connectivityFixture) connections.push({ id: 'hashi7', enabled: true });
const hashi = { connections, active_connection: 'hashi4' };
const system = { bridge: { online: true, connection_status: 'connected' } };

const mobileText = getMobileWorkbenchText(language);

window.fixture = { ready: false };
const root = createRoot(document.getElementById('root'));
function Fixture() {
  const [snapshot, setSnapshot] = React.useState(system);
  window.fixture.refreshSystem = () => setSnapshot(current => ({ ...current }));
  return <div className={`app theme-${theme} is-${layout}${mobile ? ' is-mobile' : ''}`} data-layout={layout}
    dir={language === 'ar' ? 'rtl' : 'ltr'}>
    <WorkbenchHeader
      hashi={hashi} hashiSelecting={false}
      language={language} layout={layout}
      onLanguageChange={() => {}} onLayoutChange={() => {}}
      onHashiConnectionChange={() => {}} onThemeChange={() => {}}
      system={snapshot} theme={theme} ui={ui} mobile={mobile}
      mobileText={mobileText} onOpenAgentManagement={() => {}}
      experienceSettings={null} panelControls={null}
      hidden={simple}
    />
  </div>;
}
root.render(<Fixture />);
window.fixture.ready = true;

