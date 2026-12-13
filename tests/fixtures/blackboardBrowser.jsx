import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';

import BlackboardBoundary from '../../src/features/blackboard/BlackboardBoundary.jsx';
import BlackboardMode from '../../src/features/blackboard/BlackboardMode.jsx';
import { useBlackboardEntry } from '../../src/features/blackboard/useBlackboardEntry.js';
import { installBlackboardLinkInterception } from '../../src/features/blackboard/blackboardNavigation.js';
import { getBlackboardText } from '../../src/features/blackboard/blackboardText.js';

// Minimal stand-in for the Workbench shell: a chat pane with one deep link, and
// the Blackboard mode that replaces it when an entry is active. The mode itself
// is the real component with its real client and real bridge.
function Harness() {
  // The harness renders the real component; the reader language comes from the
  // page URL so a test can prove the chrome is fully localised.
  const params = new URLSearchParams(window.location.search);
  const language = params.get('language') || 'en';
  // The phone entry hands the mode a Workbench connection name, not the HASHI
  // instance behind it; this lets a test drive that exact prop value.
  const connectionAlias = params.get('instance') || '';
  const text = getBlackboardText(language);
  const { entry, exit } = useBlackboardEntry();
  useEffect(() => installBlackboardLinkInterception(), []);

  const close = () => {
    exit();
  };

  // The header's "Blackboard" layout opens the picker at /blackboard.
  const picker = typeof window !== 'undefined' && window.location.pathname.replace(/\/+$/, '') === '/blackboard';
  const open = Boolean(entry) || picker;

  return (
    <div className="harness">
      {!open ? (
        <section id="chat-pane" data-chat-pane="true">
          <p>chat</p>
          <a id="deep-link" href="/blackboard/inst-a/bb-1">open blackboard</a>
          <a id="deep-link-2" href="/blackboard/inst-a/bb-3">open another blackboard</a>
          <textarea id="composer" rows={2} />
        </section>
      ) : null}
      {open ? (
        <BlackboardBoundary text={text} onExit={close}>
          <BlackboardMode
            instance={connectionAlias || (entry ? entry.instance : '')}
            blackboardId={entry ? entry.blackboardId : ''}
            language={language}
            onExit={close}
            standalone
          />
        </BlackboardBoundary>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Harness />);
