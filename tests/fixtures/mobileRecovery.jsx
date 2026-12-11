import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useMobileWorkbench } from '../../src/features/mobile-workbench/useMobileWorkbench.js';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import RebootProgressBanner from '../../src/features/workbench-shell/RebootProgressBanner.jsx';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/design-system/components.generated.css';
import '../../src/styles.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/chat-mode.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';

const notices = ['开始完整系统重启。', '重启已经完成。'];
window.recoveryFixture = { notices, painted: [] };
function Fixture() {
  const layout = useMobileWorkbench();
  const [operation, setOperation] = useState(null);
  const [mounted, setMounted] = useState(true);
  window.recoveryFixture.setOperation = setOperation;
  window.recoveryFixture.setMounted = setMounted;
  window.recoveryFixture.layout = layout.layoutMode;
  if (!mounted) return null;
  return <div ref={layout.rootRef}
    className={'app theme-light is-' + layout.layoutMode + (layout.mobile ? ' is-mobile' : '')}>
    <RebootProgressBanner operation={operation} language="zh-CN"
      onPresented={(...args) => window.recoveryFixture.painted.push(args)} />
    <main className="workbench-screen mobile-page-chat">
      <AgentPanel agent={{id:'orientation-fixture', name:'Layout fixture', online:true}}
        ui={{...WORKBENCH_UI_TEXT.en,...getChatExperienceText('en')}}
        backendCatalogue={{}} commands={[]} mobileComposer={layout.mobile} composerPlaceholder="Draft"
        rebootOperation={operation} state={{sessionId:'session-layout',contextGeneration:1,
          messages:notices.map((content,index)=>({role:'assistant',content,
            messageRef:'canonical-notice-'+index,contentFormat:'markdown'}))}} />
    </main>
    <nav className="mobile-bottom-nav" aria-label="Navigation">
      {['Chats','Canvas','Console','Settings'].map(label=><button key={label}>{label}</button>)}
    </nav>
  </div>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
