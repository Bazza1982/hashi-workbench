import React from 'react';
import { createRoot } from 'react-dom/client';
import ControlPanel from '../../src/features/control-panel/ControlPanel.jsx';
import { SystemSettingsPanel } from '../../src/features/workbench-shell/SystemSettings.jsx';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/design-system/components.generated.css';
import '../../src/styles.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';

const query = new URLSearchParams(location.search);
const mobile = query.has('mobile');
const agents = [{ id: 'atlas', displayName: 'Atlas', online: true },
  { id: 'rio', displayName: 'Rio', online: true }];
const connection = { connectionId: 'lab', connectionScope: 'http://lab.invalid' };
const memoryTarget = { agents, activeAgentId: 'atlas', instanceLabel: 'HASHI Lab' };
// Real Settings navigation and drawer. The API replies are synthetic.
createRoot(document.getElementById('root')).render(
  <div className={'app theme-telegram' + (mobile ? ' is-mobile' : '')}>
    <ControlPanel language="en" agents={agents} stateMap={{}} mobile={mobile} {...connection}
      onOpenChat={() => {}}
      renderSystemSettings={() => <SystemSettingsPanel language="en" refreshMode="normal"
        desktop={{ enabled: false }} sharedToken={{}} panelId="fixture-settings"
        memoryTarget={memoryTarget} {...connection} />}
    />
  </div>,
);
