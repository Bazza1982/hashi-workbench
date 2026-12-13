import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { callVoiceCost } from '../live-call/voiceBilling.js';

let CallDock;
test.before(async () => {
  ({ default: CallDock } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { default } from './CallUI.jsx';",
  }));
});

function setupDom(t) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.invalid/', pretendToBeVisual: true });
  const previous = {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(document.getElementById('root'));
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { root };
}

// A real billable voice descriptor: callVoiceCost() must produce a label, so the
// assertions below prove the dock itself dropped the badge rather than the data.
const BILLING = { scope: 'voice_media', excludes: ['backend_text_model'], currency: 'USD', cost_usd: 0.0123 };

function makeCall(overrides = {}) {
  return {
    enabled: true,
    visible: true,
    active: true,
    stage: 'speaking',
    callId: 'call-1',
    rows: [{ event_id: 'ev-1', turn_id: 'turn-1', kind: 'assistant', speaker: 'agent', text: '你好，我是 Arale。' }],
    billing: BILLING,
    agent: { id: 'arale', displayName: 'Arale' },
    scope: { connection_id: 'conn-1', agent_id: 'arale' },
    mute: () => {},
    end: () => {},
    stop: () => {},
    hide: () => {},
    ...overrides,
  };
}

async function renderDock(t, call) {
  const { root } = setupDom(t);
  await act(async () => { root.render(React.createElement(CallDock, { call, language: 'en' })); });
}

test('CallDock no longer renders the live-caption transcript block', async t => {
  await renderDock(t, makeCall());
  assert.equal(document.querySelector('.call-captions'), null, 'the caption panel is gone');
  assert.equal(document.querySelector('.call-caption-scroll'), null, 'the caption scroll region is gone');
  assert.ok(!document.body.textContent.includes('你好，我是 Arale。'),
    'transcript row text never reaches the dock');
});

test('CallDock no longer renders the voice cost badge even with billable voice usage', async t => {
  assert.ok(callVoiceCost(BILLING), 'fixture billing really is billable, so removal is proven by the dock');
  await renderDock(t, makeCall());
  assert.equal(document.querySelector('.live-call-voice-cost'), null, 'the cost badge is gone');
  assert.ok(!/US\$/.test(document.body.textContent), 'no cost figure leaks into any visible text');
});

test('CallDock keeps status text, duration and the stop control', async t => {
  await renderDock(t, makeCall());
  const status = document.querySelector('.call-status');
  assert.ok(status, 'the status line stays');
  assert.equal(status.textContent.trim(), 'Speaking', 'status text is kept without a cost suffix');
  assert.ok(document.querySelector('.call-dock time'), 'the duration clock stays');
  const stop = [...document.querySelectorAll('.call-context-actions button')].find(button => button.textContent === 'Stop speaking');
  assert.ok(stop, 'the stop-speaking control stays');
  assert.ok(document.querySelector('.live-call-controls'), 'the live-call control row stays');
});