// The real agent-panel header (real CallEntryButtons, real stylesheets).
// Markup mirrors AgentPanel.jsx "panel-header > panel-heading-row" so the phone
// layout contract can be measured without booting a whole chat session.
import React from 'react';
import { createRoot } from 'react-dom/client';
import CallEntryButtons from '../../src/features/call/CallEntryButtons.jsx';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/experience-feedback.css';
import '../../src/design-system/patterns/agent-registry.css';
import '../../src/features/call/call.css';

const params = new URLSearchParams(location.search);
const name = params.get('name') || 'Angie（小蓉）';
const id = params.get('agent') || 'angie';

function Header() {
  return (
    <section className="panel" data-fixture="agent-header">
      <div className="panel-header">
        <div className="panel-heading-row">
          <div className="title">
            <span className="status-dot green" />
            <div className="chat-agent-identity">
              <span className="identity-editor">
                <button type="button" className="agent-name-button">{name}</button>
              </span>
              <span className="agent-id" dir="ltr"><code>{id}</code></span>
            </div>
          </div>
          <button type="button" className="chat-search-button" aria-label="Search">⌕</button>
          <CallEntryButtons liveCall={{}} agentId={id} language="zh-CN" />
          <button type="button" className="chat-agent-more-button" aria-label="More">{'\u22ef'}</button>
        </div>
      </div>
      <div className="fixture-body">conversation</div>
    </section>
  );
}

createRoot(document.getElementById('root')).render(<Header />);
window.fixture = { ready: true, name, id };