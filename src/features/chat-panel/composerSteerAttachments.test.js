// The composer is where a "/steer" line is classified. A bare "/steer" is the
// command it is, but as soon as it carries an attachment it must travel as chat
// and Enter must not be swallowed by the slash-command picker.
//
// React-DOM decides how input events work when it is first imported, so this
// file installs the JSDOM globals before importing React.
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
import { resetDraftSyncStateForTesting } from './composerDraftSync.js';

const ui = {
  ...(WORKBENCH_UI_TEXT.en),
  ...getChatExperienceText('en'),
  ...getCommandMenuText('en'),
  ...getChatMessageText('en'),
  ...getChatRuntimeText('en'),
};

function installGlobals(dom) {
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    location: dom.window.location,
    localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage,
    indexedDB: dom.window.indexedDB,
    HTMLElement: dom.window.HTMLElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    Element: dom.window.Element,
    Event: dom.window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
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

test('a bare /steer with a pasted screenshot is sent by Enter together with its file', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://workbench.test/', pretendToBeVisual: true,
  });
  dom.window.indexedDB = new IDBFactory();
  const restoreGlobals = installGlobals(dom);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ ok: true, messages: [], requests: [] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
  resetDraftSyncStateForTesting();
  dom.window.localStorage.clear();
  const React = await import('react');
  const { act } = React;
  const { createRoot } = await import('react-dom/client');
  const { AgentPanel } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { AgentPanel } from './AgentPanel.jsx';",
  });
  const root = createRoot(dom.window.document.getElementById('root'));
  const sent = [];
  const pump = async (times = 6) => {
    for (let index = 0; index < times; index += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
  };
  const waitFor = async (predicate, timeoutMs = 5000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (predicate()) return true;
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
    return false;
  };
  try {
    await act(async () => {
      root.render(React.createElement(AgentPanel, {
        agent: { id: 'may', name: 'may', displayName: 'May', online: true, is_active: true, type: 'flex' },
        session: { session_id: 'session-1', context_generation: 1 },
        state: { messages: [], sessionId: 'session-1', contextGeneration: 1 },
        onSend: async (...args) => { sent.push(args); },
        onSendStarted: null,
        onSendFailed: null,
        onCancel: null,
        commands: [],
        ui,
        connectionId: 'steer-conn',
        connectionScope: '',
        language: 'en',
        mobileComposer: false,
      }));
    });
    await pump();
    const field = dom.window.document.querySelector('textarea');
    assert.ok(field, 'composer textarea is mounted');
    const setValue = Object.getOwnPropertyDescriptor(
      dom.window.HTMLTextAreaElement.prototype, 'value',
    ).set;
    await act(async () => {
      setValue.call(field, '/steer');
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const file = new dom.window.File(
      [new Uint8Array([1, 2, 3])], 'steer-shot.png', { type: 'application/octet-stream' },
    );
    const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { items: [{ getAsFile: () => file }] },
    });
    await act(async () => { field.dispatchEvent(paste); });
    assert.ok(await waitFor(() => dom.window.document.querySelector('[data-testid="attachment-tray"]')),
      'the pasted attachment is kept in the composer');
    assert.equal(dom.window.document.querySelector('.command-picker'), null,
      'an attached /steer is chat, so the slash picker stays out of the way');
    await pump();
    const enter = new dom.window.KeyboardEvent('keydown', {
      key: 'Enter', keyCode: 13, bubbles: true, cancelable: true,
    });
    await act(async () => { dom.window.document.querySelector('textarea').dispatchEvent(enter); });
    assert.ok(await waitFor(() => sent.length === 1), 'Enter sends the attached /steer');
    const [, text, files] = sent[0];
    assert.equal(text, '/steer');
    assert.equal(files.length, 1, 'the attachment travels with the steer');
    assert.equal(files[0].name, 'steer-shot.png');
  } finally {
    await act(async () => { root.unmount(); });
    globalThis.fetch = originalFetch;
    dom.window.close();
    restoreGlobals();
  }
});
