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
        <BlackboardBoundary text={getBlackboardText('en')} onExit={close}>
          <BlackboardMode
            instance={entry ? entry.instance : ''}
            blackboardId={entry ? entry.blackboardId : ''}
            language="en"
            onExit={close}
          />
        </BlackboardBoundary>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Harness />);
