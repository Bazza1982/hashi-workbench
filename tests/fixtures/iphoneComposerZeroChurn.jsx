import React, { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { useMobileWorkbench } from '../../src/features/mobile-workbench/useMobileWorkbench.js';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { composerDraftKey, readComposerDraft } from '../../src/features/chat-panel/composerDraftPolicy.js';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/design-system/components.generated.css';
import '../../src/styles.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/chat-mode.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';

// Real mobile chat surface with the real composer stylesheet, so composer
// geometry (padding slots, textarea height) is the shipped one.
const agent = { id: 'ime-fixture', name: 'IME fixture', online: true };
const connectionId = 'ime-fixture-local';
window.fixture = { ready: false, sends: [], readDraft: () => readComposerDraft(composerDraftKey(connectionId, agent.id)) };
// ``?voice=1`` renders the same panel with a voice entry point so the action
// row holds its microphone slot, which is what the slot-stability test needs.
const voiceEnabled = new URLSearchParams(globalThis.location?.search || '').get('voice') === '1';

function Fixture() {
  // ``?replying=1`` renders the same panel with a reply in flight so the
  // screenshot suite can capture the single stop button. Default stays false,
  // which is what every IME and draft test relies on.
  const replying = new URLSearchParams(globalThis.location?.search || '').get('replying') === '1';
  const questions = new URLSearchParams(location.search).has('questions');
  // ChatMode only adds mobile-page-chat when the route says so; a bare shell
  // reproduces the phone markup where that optional class is absent.
  const bareShell = new URLSearchParams(globalThis.location?.search || '').has('bare-shell');
  const layout = useMobileWorkbench();
  const rootRef = useRef(null);
  const [messages, setMessages] = React.useState([]);
  window.fixture.setMessages = setMessages;
  window.fixture.layout = layout.layoutMode;
  return <div ref={rootRef}
    className={'app theme-light is-' + layout.layoutMode + (layout.mobile ? ' is-mobile' : '')}>
    <main className={bareShell ? 'workbench-screen' : 'workbench-screen mobile-page-chat'}>
      <AgentPanel agent={agent} connectionId={connectionId}
        connectionScope={questions ? 'fixture-scope' : ''}
        ui={{ ...WORKBENCH_UI_TEXT.en, ...getChatExperienceText('en') }}
        backendCatalogue={{}} commands={[]} mobileComposer={layout.mobile} composerPlaceholder="Draft"
        state={{ sessionId: 'session-ime', contextGeneration: 1, messages: questions ? [
          { role: 'user', content: 'First request', requestId: 'r1', messageRef: 'first' },
          { role: 'assistant', content: 'First result', requestId: 'r1', messageRef: 'result' },
          { role: 'user', content: 'Show me updates', requestId: 'r2', messageRef: 'second' },
        ] : messages, isTyping: replying }}
        onSend={async (source, text) => { window.fixture.sends.push({ agent: source.id, text }); }}
        {...(voiceEnabled ? { onSendVoice: async () => ({ ok: true }) } : {})} />
    </main>
  </div>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
window.fixture.ready = true;