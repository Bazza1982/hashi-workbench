// Real ChatTranscript with the real design-system CSS, so a folded archived
// HChat receipt can be measured the way it is painted. No installed service,
// HASHI connection, credential or user browser is involved: every API the
// transcript asks for is answered by the fixture server.
import React from 'react';
import { createRoot } from 'react-dom/client';
// The same design-system sheets the product entry point loads, in the same
// order: the row under test is the real one, not a copy of it.
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/panel-grid.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/chat-mode.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/features/chat-search/chat-search.css';
import { ChatTranscript } from '../../src/features/chat-panel/AgentPanel.jsx';
import { normalizeMessages } from '../../src/features/chat-panel/messagePolicy.js';
import { getChatRuntimeText } from '../../src/features/chat-panel/chatRuntimeText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';

const params = new URLSearchParams(location.search);
const language = params.get('lang') || 'en';
const theme = params.get('theme') || 'dark';
const author = params.get('author') || 'KQS';

const [receipt] = normalizeMessages([{
  role: 'assistant',
  text: 'The peer answered this in HChat. This archived copy is the record of that answer.',
  message_ref: 'hchat-receipt',
  presentation_channel: 'hchat-reply',
  hchat_from_agent: author,
  hchat_from_instance: 'LAB',
  timestamp: '2026-12-02T23:47:00Z',
}]);
const ui = {
  ...WORKBENCH_UI_TEXT[language],
  ...getChatExperienceText(language),
  ...getChatRuntimeText(language),
  you: 'You',
};

createRoot(document.getElementById('root')).render(
  <div className={'app theme-' + theme}>
    <ChatTranscript agentId="archived-receipt-fixture" connectionId="fixture-connection"
      sessionId="fixture-session" contextGeneration={1} displayName="Fixture"
      language={language} ui={ui} messages={[receipt]} isTyping={false}
      readOnly hasTranscriptSnapshot />
  </div>,
);
window.fixtureReady = true;