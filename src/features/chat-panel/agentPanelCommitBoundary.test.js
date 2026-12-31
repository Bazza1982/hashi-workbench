// The isolation boundary around AgentPanel must never let an uncommitted render
// reach the handlers the panel is showing, and the iOS probe must still see a
// wipe that happens while the field keeps focus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { WORKBENCH_UI_TEXT } from '../workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../chat-mode/chatExperienceText.js';
import { getCommandMenuText } from '../command-menu/commandMenuText.js';
import { getChatMessageText } from './chatMessageText.js';
import { getChatRuntimeText } from './chatRuntimeText.js';

const ui = {
  ...(WORKBENCH_UI_TEXT.en),
  ...getChatExperienceText('en'),
  ...getCommandMenuText('en'),
  ...getChatMessageText('en'),
  ...getChatRuntimeText('en'),
};

// One window for the whole file: the probe is created once, when AgentPanel's
// module graph is first imported, and it reads the iOS shape from this window.
let dom;
let restoreGlobals;
let AgentPanel;
let React;
let createRoot;
let root = null;
let sent = [];
let mounted = 0;

function installGlobals(instance) {
  const replacements = {
    window: instance.window,
    document: instance.window.document,
    navigator: instance.window.navigator,
    location: instance.window.location,
    localStorage: instance.window.localStorage,
    sessionStorage: instance.window.sessionStorage,
    indexedDB: instance.window.indexedDB,
    HTMLElement: instance.window.HTMLElement,
    HTMLTextAreaElement: instance.window.HTMLTextAreaElement,
    Element: instance.window.Element,
    Event: instance.window.Event,
    InputEvent: instance.window.InputEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: instance.window.requestAnimationFrame.bind(instance.window),
    cancelAnimationFrame: instance.window.cancelAnimationFrame.bind(instance.window),
  };
  const saved = Object.fromEntries(Object.keys(replacements)
    .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  return () => {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
}

test.before(async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.test/', pretendToBeVisual: true,
  });
  dom.window.indexedDB = new IDBFactory();
  Object.defineProperty(dom.window.navigator, 'userAgent', {
    value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', configurable: true,
  });
  restoreGlobals = installGlobals(dom);
  globalThis.fetch = async () => new Response(
    JSON.stringify({ ok: true, messages: [], requests: [] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
  React = await import('react');
  createRoot = (await import('react-dom/client')).createRoot;
  ({ AgentPanel } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { AgentPanel } from './AgentPanel.jsx';",
  }));
});

test.after(async () => {
  dom?.window.close();
  restoreGlobals?.();
});

const act = (...args) => React.act(...args);
const h = (...args) => React.createElement(...args);

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  return false;
}

function panelProps(onSend) {
  mounted += 1;
  const connectionId = `commit-boundary-${mounted}`;
  return {
    agent: { id: 'may', name: 'may', displayName: 'May', online: true, is_active: true, type: 'flex' },
    session: { session_id: connectionId, context_generation: 1 },
    state: { messages: [], sessionId: connectionId, contextGeneration: 1 },
    onSend,
    onSendStarted: null,
    onSendFailed: null,
    onCancel: null,
    commands: [],
    ui,
    connectionId,
    connectionScope: '',
    language: 'en',
    mobileComposer: false,
  };
}

async function settle() {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
}

async function typeValue(value, inputType, data) {
  const field = dom.window.document.querySelector('textarea');
  assert.ok(field, 'composer textarea is mounted');
  const setValue = Object.getOwnPropertyDescriptor(
    dom.window.HTMLTextAreaElement.prototype, 'value',
  ).set;
  await act(async () => {
    setValue.call(field, value);
    field.dispatchEvent(new dom.window.InputEvent('input', { bubbles: true, inputType, data }));
  });
  return field;
}

async function pressEnter() {
  const enter = new dom.window.KeyboardEvent('keydown', {
    key: 'Enter', keyCode: 13, bubbles: true, cancelable: true,
  });
  await act(async () => { dom.window.document.querySelector('textarea').dispatchEvent(enter); });
}

test('a suspended render never reaches the handlers the panel is showing', async () => {
  sent = [];
  const pending = new Promise(() => {});
  let publish = null;
  function Suspender({ suspend }) {
    if (suspend) throw pending;
    return null;
  }
  function Harness() {
    const [stage, setStage] = React.useState(1);
    publish = setStage;
    return h(React.Suspense, { fallback: h('span', null, 'pending') },
      h(AgentPanel, panelProps(async (...args) => { sent.push([`stage-${stage}`, args[1]]); })),
      h(Suspender, { suspend: stage >= 2 }));
  }
  root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => { root.render(h(Harness)); });
  await settle();
  assert.equal(dom.window.document.body.textContent.includes('pending'), false, 'stage 1 is committed');

  // A concurrent update whose render suspends: React keeps showing stage 1.
  await act(async () => { React.startTransition(() => publish(2)); });
  await settle();
  assert.ok(dom.window.document.querySelector('textarea'),
    'the committed panel is still on screen while the next render is suspended');

  await typeValue('hello', 'insertText', 'h');
  await settle();
  await pressEnter();
  assert.ok(await waitFor(() => sent.length === 1), 'Enter still sends');
  assert.equal(sent[0][0], 'stage-1',
    'the click runs the committed closure, never the suspended render');
  await act(async () => { root.unmount(); });
  root = null;
});

test('iOS backspacing a short run to empty reports the wipe without reading the text', async () => {
  sent = [];
  const probe = dom.window.__workbenchImeDiagnostics;
  assert.ok(probe, 'AgentPanel installed the IME probe on this window');
  const from = probe.read().length;
  root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => { root.render(h(AgentPanel, panelProps(async (...args) => { sent.push(args); }))); });
  await settle();
  const field = dom.window.document.querySelector('textarea');
  await act(async () => { field.focus(); });
  for (const [index, letter] of ['m', 'i', 'm'].entries()) {
    await typeValue('mim'.slice(0, index + 1), 'insertText', letter);
    await settle();
  }
  // Backspace away the whole run while the field keeps focus and the keyboard.
  const cleared = await typeValue('', 'deleteContentBackward', null);
  assert.equal(dom.window.document.activeElement, cleared, 'the field kept focus');
  await settle();
  const entries = probe.read().slice(from);
  const wipe = entries.filter(entry => entry.event === 'plain_delete').at(-1);
  assert.ok(wipe, 'the empty field is journaled as a plain_delete');
  assert.equal(wipe.value_length, 0);
  assert.equal(wipe.incident, 'rapid_input_clear_reset');
  assert.ok(probe.incidents().some(incident => incident.kind === 'rapid_input_clear_reset'));
  assert.equal(JSON.stringify(entries).includes('mim'), false,
    'the typed letters never reach the probe');
  await act(async () => { root.unmount(); });
  root = null;
});
