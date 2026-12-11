import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../../src/App.jsx';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/design-system/components.generated.css';
import '../../src/styles.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';

// Card 951cf0dc (round 2 review): the previous fixture replaced the production
// exit wiring with a local go('chat'), so the green run never proved that a
// phone leaving Blackboard or Supervision also leaves the Settings route.  This
// harness mounts the real App at #wb/settings and stubs only the network, so the
// exits travel App's own closeBlackboard/onExit wiring and the adaptive shell's
// route-driven view.
const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
globalThis.fetch = async (input) => {
  const href = String(input);
  if (href.includes('/api/config')) {
    return json({ connections: [], active_connection: null, agents: [], sessions: [], revision: 1 });
  }
  if (href.includes('/api/agents') || href.includes('/api/sessions')) return json([]);
  return json({});
};

class FakeEventSource {
  constructor() { this.readyState = 1; this.listeners = {}; setTimeout(() => this.emit('open', {}), 0); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(item => item !== fn); }
  emit(type, event) { (this.listeners[type] || []).forEach(fn => fn(event)); }
  close() { this.readyState = 2; }
}
globalThis.EventSource = FakeEventSource;

window.location.hash = '#wb/settings';
createRoot(document.getElementById('root')).render(<App />);
