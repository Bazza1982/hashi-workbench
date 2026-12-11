// The real ChatTranscript with the real design-system sheets, so a bare blackboard
// path in a chat bubble is measured the way it is painted. No HASHI instance, no
// credential and no user browser is involved.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/panel-grid.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/chat-mode.css';
import { ChatTranscript } from '../../src/features/chat-panel/AgentPanel.jsx';
import { normalizeMessages } from '../../src/features/chat-panel/messagePolicy.js';
import { getChatRuntimeText } from '../../src/features/chat-panel/chatRuntimeText.js';

const ui = getChatRuntimeText('zh-CN');
// One message keeps its ref while its markdown link changes: that update is what
// re-renders MessageLink with a different board condition on the same mount.
const BARE_TEXT = '已生成：/blackboard/hashi4/bb_0b6bf35989b04695 打开看看。';
function build(linkMarkdown, bareText = BARE_TEXT) {
  return normalizeMessages([
    { role: 'assistant', text: bareText, message_ref: 'bare-path' },
    { role: 'assistant', text: linkMarkdown, message_ref: 'markdown-link' },
    { role: 'assistant', text: '```\ncurl /blackboard/inst-a/bb_3\n```', message_ref: 'fenced-code' },
  ]);
}

const root = createRoot(document.getElementById('root'));
function paint(messages) {
  root.render(
    React.createElement('div', { style: { width: '100%', minWidth: 0, display: 'flex' } },
      React.createElement(ChatTranscript, {
        connectionId: 'fixture-connection', sessionId: 'fixture-session', contextGeneration: 1,
        displayName: 'Fixture', language: 'zh-CN', ui, messages, isTyping: false,
        readOnly: true, hasTranscriptSnapshot: true,
      })),
  );
}
paint(build('[打开黑板](/blackboard/inst-a/bb_2)'));
window.fixtureSetLinkMarkdown = (markdown) => paint(build(markdown));
window.fixtureSetBareText = (text) => paint(build('[打开黑板](/blackboard/inst-a/bb_2)', text));
window.fixtureReady = true;
