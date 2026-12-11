import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { agentNotepadText } from './agentNotepadText.js';
import { resetWorkbenchEventHubForTests } from '../workbench-runtime/workbenchEvents.js';
import { createChatPinScopeToken } from '../../../shared/chat_pin_contract.js';

const scope = createChatPinScopeToken({ connectionId: 'fixture', endpointFingerprint: '', agentId: 'alpha' });
const notes = [
  { id: 'note-a', text: 'Alpha note' },
  { id: 'note-b', text: 'Beta note' },
];
let Notepad;
test.before(async () => {
  ({ default: Notepad } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { default } from './AgentNotepad.jsx';",
  }));
});

const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json' },
});

const flush = async () => { for (let index = 0; index < 6; index += 1) await new Promise(resolve => setTimeout(resolve, 0)); };

async function click(element) {
  assert.ok(element, 'control exists');
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
  });
}

async function fixture(t, { onAppend, putFailures = 0, entries = notes, duringAppend } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.invalid/', pretendToBeVisual: true });
  const dialogProto = dom.window.HTMLDialogElement?.prototype ?? dom.window.HTMLElement.prototype;
  dialogProto.showModal = function showModal() { this.setAttribute('open', ''); };
  dialogProto.close = function closeDialog() { this.removeAttribute('open'); };
  let record = { scope, revision: 3, text: entries.map(note => note.text).join('\n\n'), notes: entries };
  const appended = [];
  const writes = [];
  let closed = 0;
  // Stands in for the shared store: another device may write while the hand-off is in flight.
  const server = {
    snapshot: () => record,
    write: list => {
      record = { scope, revision: record.revision + 1, text: list.map(note => note.text).join('\n\n'), notes: list };
      return record;
    },
  };
  const previous = {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    sessionStorage: dom.window.sessionStorage,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url, init = {}) => {
      if ((init.method || 'GET') !== 'PUT') return json({ ok: true, record });
      const body = JSON.parse(init.body);
      writes.push(body);
      if (putFailures > 0) {
        putFailures -= 1;
        return json({ ok: false }, 500);
      }
      // The store rejects a write based on a revision it no longer holds.
      if (body.base_revision !== record.revision) {
        return json({ ok: false, error_code: 'notepad_conflict', record }, 409);
      }
      return json({ ok: true, record: server.write(body.notes) });
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(React.createElement(Notepad, {
      scope, agentName: 'Alpha', text: agentNotepadText('en'),
      onClose: () => { closed += 1; },
      onAppend: onAppend ?? (async content => {
        appended.push(content);
        if (duringAppend) await duringAppend(server);
        return true;
      }),
    }));
    await flush();
  });
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    resetWorkbenchEventHubForTests();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const buttons = () => [...document.querySelectorAll('.agent-notepad footer button')];
  const control = () => buttons().find(button => button.textContent.trim() === 'Add to draft and delete');
  const tabs = () => [...document.querySelectorAll('.agent-notepad-tabs button')].map(button => button.textContent.trim());
  const alerts = () => [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent);
  const feedback = () => [...document.querySelectorAll('.agent-notepad-feedback')].map(node => node.textContent);
  return { appended, writes, server, control, tabs, alerts, feedback, closed: () => closed };
}

test('the footer offers one control that hands the selected note to the draft and deletes it', async t => {
  const view = await fixture(t);
  assert.ok(buttonsExist(view));
  assert.deepEqual(view.tabs(), ['Alpha note', 'Beta note']);
  await click(view.control());
  assert.deepEqual(view.appended, ['Alpha note'], 'the selected note reaches the chat draft once');
  assert.equal(view.writes.length, 1, 'the deletion is persisted on the server');
  assert.deepEqual(view.writes[0].notes, [{ id: 'note-b', text: 'Beta note' }]);
  assert.deepEqual(view.tabs(), ['Beta note'], 'the handed-off note no longer exists');
  assert.equal(view.closed(), 1, 'the notepad closes like the plain handoff does');
});

test('a failed handoff keeps the note instead of deleting content that never reached the draft', async t => {
  const view = await fixture(t, { onAppend: async content => { assert.equal(content, 'Alpha note'); return false; } });
  await click(view.control());
  assert.equal(view.writes.length, 0, 'nothing is written when the draft handoff fails');
  assert.deepEqual(view.tabs(), ['Alpha note', 'Beta note']);
  assert.equal(view.closed(), 0);
  assert.ok(view.alerts().some(text => /Could not add this note/u.test(text)));
});

test('a failed deletion keeps the note visible and the retry re-checks the draft before deleting', async t => {
  const view = await fixture(t, { putFailures: 1 });
  await click(view.control());
  assert.deepEqual(view.appended, ['Alpha note']);
  assert.deepEqual(view.tabs(), ['Alpha note', 'Beta note'], 'the note stays until the deletion is really stored');
  assert.equal(view.closed(), 0);
  assert.ok(view.alerts().some(text => /could not be deleted/u.test(text)));
  await click(view.control());
  // The dialog's own stamp may not authorise the delete: the retry asks the draft layer again,
  // which re-reads the draft server and keeps a single copy there.
  assert.deepEqual(view.appended, ['Alpha note', 'Alpha note'], 'the retry re-checks the draft');
  assert.equal(view.writes.length, 2);
  assert.deepEqual(view.writes[1].notes, [{ id: 'note-b', text: 'Beta note' }]);
  assert.deepEqual(view.tabs(), ['Beta note']);
  assert.equal(view.closed(), 1);
});

test('a note another device wrote during the hand-off is never overwritten by the stale list', async t => {
  const view = await fixture(t, {
    duringAppend: async server => {
      // Another device stores an edit to Beta and a brand new Gamma while the draft is written.
      server.write([
        { id: 'note-a', text: 'Alpha note' },
        { id: 'note-b', text: 'Beta note (edited elsewhere)' },
        { id: 'note-c', text: 'Gamma note' },
      ]);
    },
  });
  await click(view.control());
  assert.equal(view.writes.length, 1, 'the deletion is one write, based on the freshest list');
  assert.equal(view.writes[0].base_revision, 4, 'the write uses the revision the other device produced');
  assert.deepEqual(view.writes[0].notes, [
    { id: 'note-b', text: 'Beta note (edited elsewhere)' },
    { id: 'note-c', text: 'Gamma note' },
  ], 'only the handed-off note disappears; the other device keeps its edit and its new note');
  assert.deepEqual(view.tabs(), ['Beta note (edited elsewhere)', 'Gamma note']);
  assert.equal(view.closed(), 1);
});

test('a note edited elsewhere keeps its stored text instead of being deleted', async t => {
  const view = await fixture(t, {
    duringAppend: async server => {
      server.write([{ id: 'note-a', text: 'Alpha note (edited elsewhere)' }, { id: 'note-b', text: 'Beta note' }]);
    },
  });
  await click(view.control());
  assert.equal(view.writes.length, 0, 'nothing is written when the handed-off version is gone');
  assert.equal(view.closed(), 0, 'the dialog stays open so the user can see what happened');
  assert.ok(view.feedback().some(text => /changed elsewhere/u.test(text)), 'the user is told the note was kept');
  assert.deepEqual(view.tabs(), ['Alpha note (edited elsewhere)', 'Beta note']);
});

function buttonsExist(view) {
  const labels = [...document.querySelectorAll('.agent-notepad footer button')].map(button => button.textContent.trim());
  return labels.includes('Add to draft') && labels.includes('Add to draft and delete');
}
