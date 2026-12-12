import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import OperationalFooter from '../../src/features/workbench-shell/OperationalFooter.jsx';
import useHubAnnouncements from '../../src/features/workbench-shell/useHubAnnouncements.js';

// A stand-in for the chat surface, so a screenshot shows the ticker in context.
function Surface() {
  return (
    <main className="simple-conversation-content" style={{ padding: '24px 28px', minHeight: '60vh' }}>
      <h1 style={{ fontSize: '20px', margin: '0 0 12px' }}>Angie</h1>
      <p style={{ maxWidth: '46ch' }}>Hub pages hand the workbench its footer copy; a standalone build keeps the default slogan.</p>
    </main>
  );
}

function Harness() {
  const [language, setLanguage] = useState('en');
  const hub = useHubAnnouncements({ language });
  window.__hubFixture = { language, messages: hub.messages, absent: hub.absent };
  return (
    <div className="app theme-teams" data-hub-absent={hub.absent ? '1' : '0'} data-hub-language={language}>
      <div className="hub-fixture-bar">
        <button type="button" data-lang="zh-CN" onClick={() => setLanguage('zh-CN')}>zh</button>
        <button type="button" data-lang="en" onClick={() => setLanguage('en')}>en</button>
      </div>
      <Surface />
      <div data-hub-count={hub.messages.length}>
        <OperationalFooter messages={hub.messages} />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Harness />);