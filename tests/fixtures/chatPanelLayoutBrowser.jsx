// Isolated real Chat Mode with the real design-system CSS, so the three-column
// grid can be measured the way it is painted. No installed service, HASHI
// connection, credential or user browser is involved: every API the shell asks
// for is answered by the fixture server.
//
// `?collapse=` writes the stored preference *before* the first render, which is
// exactly the "user collapsed a panel yesterday and reopened the page" case.
import React, { useState } from 'react';
import GetFileResult from '../../src/features/command-menu/GetFileResult.jsx';
import OfflineReadBanner from '../../src/features/offline-read/OfflineReadBanner.jsx';
import OperationalFooter from '../../src/features/workbench-shell/OperationalFooter.jsx';
import { createRoot } from 'react-dom/client';
// The same design-system sheets the product entry point loads, in the same
// order: the layout under test is the real grid, not a copy of it.
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
// The `/getfile` toast ships its own feature sheet; the product loads it too.
import '../../src/features/command-menu/command-menu.css';
import '../../src/features/offline-read/offline-read.css';
import '../../src/design-system/patterns/operational-footer.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/panel-grid.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/chat-mode.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/features/chat-search/chat-search.css';
import ChatMode from '../../src/features/chat-mode/ChatMode.jsx';
import { useMobileWorkbench } from '../../src/features/mobile-workbench/useMobileWorkbench.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { readChatPanelLayout, writeChatPanelLayout } from '../../src/features/chat-mode/chatPanelLayout.js';

const params = new URLSearchParams(location.search);
const language = params.get('lang') || 'en';
const collapse = params.get('collapse') || 'none';
// Themes are the ones the card names: FC (nintendo), light (bright) and dark.
const theme = params.get('theme') || 'dark';
const storedWidth = Number(params.get('width')) || null;

writeChatPanelLayout({
  leftCollapsed: collapse === 'left' || collapse === 'both',
  rightCollapsed: collapse === 'right' || collapse === 'both',
  leftWidth: storedWidth,
  rightWidth: null,
});

const agent = { id: 'panel-fixture', name: 'Panel fixture', online: true, is_active: true };
const agents = [agent];
const connectionId = 'panel-fixture';
const connectionScope = 'https://panel-fixture.invalid';
const stateMap = {
  [agent.id]: { messages: [], sessionId: 'fixture-session', contextGeneration: 1 },
};
const ui = { ...WORKBENCH_UI_TEXT[language], ...getChatExperienceText(language) };

function Fixture() {
  const layout = useMobileWorkbench();
  const [panelLayout, setPanelLayout] = useState(() => readChatPanelLayout());
  return (
    <div ref={layout.rootRef} className={'app theme-' + theme + ' ' + (layout.mobile ? 'is-mobile' : 'is-' + layout.layoutMode)}>
      {/* App.jsx mounts the offline banner above the shell as a direct child of
          `.app`; `.offline-read-banner` is `position: sticky; top: 0`, so it owns the
          top row of the column. `?notices=1` shows it. */}
      {params.get('notices') === '1' ? (
        <OfflineReadBanner active connectionStatus="offline" updatedAt={null} storageErrorOperation={null} language={language} />
      ) : null}
      <ChatMode
        agents={agents}
        sessions={{}}
        stateMap={stateMap}
        activeAgentId={agent.id}
        language={language}
        ui={ui}
        connectionId={connectionId}
        connectionScope={connectionScope}
        mobile={layout.mobile}
        regular={layout.regular}
        mobilePage={params.get('mobilePage') === 'chat' ? 'chat' : 'list'}
        visible
        readOnly={false}
        roster={null}
        panelLayout={{
          layout: panelLayout,
          setWidth: (side, width) => setPanelLayout(previous => ({
            ...previous,
            [side === 'left' ? 'leftWidth' : 'rightWidth']: width,
          })),
          toggle: side => setPanelLayout(previous => ({
            ...previous,
            [side === 'left' ? 'leftCollapsed' : 'rightCollapsed']:
              !previous[side === 'left' ? 'leftCollapsed' : 'rightCollapsed'],
          })),
        }}
        renderAgentPanel={() => <div className="panel fixture-conversation-body">conversation body</div>}
        onActiveAgentChange={() => {}}
        onMobileBack={() => {}}
        onMobilePageChange={() => {}}
      />
      {/* Mirrors App.jsx: the `/getfile` result is mounted as a sibling of the
          workbench shell, not inside a panel. `?toast=1` reveals it. */}
      {params.get('toast') === '1' ? (
        <GetFileResult
          result={{ file: { file_id: 'fixture-file', name: params.get('name') || 'quarterly-report.pdf', available: true, media_type: 'application/pdf' } }}
          language={language}
          onClose={() => {}}
          onReopen={() => {}}
        />
      ) : null}
      {/* App.jsx mounts the ticker footer after the shell, where it is the last row of
          the column (the adaptive pattern hides it in the regular shell). `?notices=1`. */}
      {params.get('notices') === '1' ? (
        <>
          <OperationalFooter />
        </>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Fixture />);
window.fixtureReady = true;
