// Real React composer + the real Workbench observability module, in a browser.
// No installed service, HASHI connection, credential or user profile is used:
// the telemetry endpoint is captured in memory by the fixture server.
import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import { flushUiDiagnostics, installUiObservability } from '../../src/uiObservability.js';

installUiObservability();

function busy(milliseconds) {
  const started = performance.now();
  while (performance.now() - started < milliseconds);
}

function Composer() {
  const [text, setText] = useState('');
  const [messages, setMessages] = useState([]);
  const slow = useRef({ handler: false, paint: false });

  useEffect(() => {
    window.fixture = {
      ready: true,
      flush: () => flushUiDiagnostics(),
      setSlow(kind, active) { slow.current[kind] = active === true; },
      useComposerInput() { return text; },
    };
  }, [text]);

  // A conversation that keeps updating while the user types.
  useEffect(() => {
    const timer = setInterval(() => {
      setMessages((rows) => [...rows.slice(-40), `agent update ${rows.length}`]);
    }, 200);
    return () => clearInterval(timer);
  }, []);

  const onChange = (event) => {
    if (slow.current.handler) busy(320);
    if (slow.current.paint) setTimeout(() => busy(320), 0);
    setText(event.target.value);
  };

  return (
    <div>
      <div id="chat" style={{ height: 240, overflow: 'hidden' }}>
        {messages.map((message, index) => <p key={index}>{message}</p>)}
      </div>
      <textarea
        id="composer-input"
        data-testid="composer"
        aria-label="Message"
        style={{ width: 640, height: 120, fontSize: 16 }}
        value={text}
        onChange={onChange}
      />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Composer />);
