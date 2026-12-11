// Real Simple Mode chat panel with the real design-system CSS, so long
// messages, wide tables and long links are measured where they are painted.
//
// The panel is the product component (AgentPanel, variant="simple"), not a
// copied layout: whatever the card saw on screen is what this page renders.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/panel-grid.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/simple-mode.css';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { getSimpleModeText } from '../../src/features/simple-mode/simpleModeText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') || 'dark';
const language = params.get('lang') || 'en';

const LONG_URL = 'https://example.invalid/archive/' + 'segment-'.repeat(28) + 'end';
const LONG_WORD = 'W'.repeat(320);
const WIDE_TABLE = [
  '| Stage | Owner | Started | Duration | Artifact | Notes | Result | Next |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ...Array.from({ length: 5 }, (_, row) => '| step-' + row
    + ' | malachi-okonkwo-ventures | 2026-12-05T03:15:00+11:00 | 00:0' + row
    + ':12 | artifact-' + 'x'.repeat(40) + '.jsonl | note-' + 'y'.repeat(48)
    + ' | succeeded | follow-up-' + row + ' |'),
].join('\n');
const LONG_CODE = '```json\n'
  + JSON.stringify({ run: 'r-1', payload: 'z'.repeat(280), nested: { k: 'v'.repeat(120) } })
  + '\n```';

const CASES = {
  'long-link': LONG_URL,
  'long-word': LONG_WORD,
  'wide-table': 'Wide table from the run:\n\n' + WIDE_TABLE,
  'long-code': 'Run payload:\n\n' + LONG_CODE,
};

const caseName = params.get('case') || 'long-link';
const body = CASES[caseName] || CASES['long-link'];
const agent = { id: 'simple-fixture', name: 'Simple fixture', online: true, is_active: true };
const messages = [
  { id: 'm1', role: 'user', messageRef: 'm1', content: body },
  { id: 'm2', role: 'assistant', messageRef: 'm2', content: body },
];
const state = {
  sessionId: 'simple-session',
  contextGeneration: 1,
  messages,
  olderHistoryComplete: true,
  olderHistoryStatus: 'ready',
};
const ui = {
  ...(WORKBENCH_UI_TEXT[language] || WORKBENCH_UI_TEXT.en),
  ...getChatExperienceText(language),
  chatMessageLocale: language,
};
const simpleText = getSimpleModeText(language);

function Fixture() {
  return (
    <div className={'app theme-' + theme}>
      <AgentPanel
        variant="simple"
        simpleText={simpleText}
        agent={agent}
        state={state}
        ui={ui}
        language={language}
        connectionId="simple-fixture"
        connectionScope="https://simple-fixture.invalid"
        backendCatalogue={{}}
        commands={[]}
        onSend={async () => {}}
      />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Fixture />);
window.fixture = { ready: true, case: caseName, theme };
