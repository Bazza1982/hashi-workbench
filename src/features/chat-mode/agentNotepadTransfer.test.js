import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';
import { agentNotepadText } from './agentNotepadText.js';
import { resetWorkbenchEventHubForTests } from '../workbench-runtime/workbenchEvents.js';
import { createChatPinScopeToken } from '../../../shared/chat_pin_contract.js';

const text = agentNotepadText('en');
const scope = createChatPinScopeToken({ connectionId: 'fixture', endpointFingerprint: '', agentId: 'alpha' });
const betaScope = createChatPinScopeToken({ connectionId: 'fixture', endpointFingerprint: '', agentId: 'beta' });
const entries = [
  { id: 'note-a', text: 'Alpha note' },
  { id: 'note-b', text: 'Beta note' },
];
const targets = [
  { id: 'beta', name: 'Beta', scope: betaScope },
  { id: 'gamma', name: 'Gamma', scope: createChatPinScopeToken({ connectionId: 'fixture', endpointFingerprint: '', agentId: 'gamma' }) },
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

// `respond` decides what the transfer endpoint answers; everything else goes through the
// same small stand-in store the other notepad tests use.
async function fixture(t, { respond } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.invalid/', pretendToBeVisual: true });
  const dialogProto = dom.window.HTMLDialogElement?.prototype ?? dom.window.HTMLElement.prototype;
  dialogProto.showModal = function showModal() { this.setAttribute('open', ''); };
  dialogProto.close = function closeDialog() { this.removeAttribute('open'); };
  let record = { scope, revision: 3, text: entries.map(note => note.text).join('\n\n'), notes: entries };
  const transfers = [];
  const writes = [];
  let confirms = 0;
  dom.window.confirm = () => { confirms += 1; return false; };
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
      const method = init.method || 'GET';
      if (method === 'GET') return json({ ok: true, record });
      if (String(url).endsWith('/transfer')) {
        const body = JSON.parse(init.body);
        transfers.push(body);
        const answer = respond ? respond(body, () => record) : { status: 200, body: {} };
        if (answer.record) record = answer.record;
        return json(answer.body, answer.status);
      }
      const body = JSON.parse(init.body);
      writes.push(body);
      record = { scope, revision: record.revision + 1, text: body.notes.map(note => note.text).join('\n\n'), notes: body.notes };
      return json({ ok: true, record });
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(React.createElement(Notepad, {
      scope, agentName: 'Alpha', text, transferTargets: targets, onClose: () => {},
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
  const byLabel = label => buttons().find(button => button.textContent.trim() === label);
  const pickerButtons = () => [...document.querySelectorAll('.agent-notepad-transfer-list button')];
  const tabs = () => [...document.querySelectorAll('.agent-notepad-tabs button')].map(button => button.textContent.trim());
  const alerts = () => [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent);
  return {
    transfers, writes, tabs, alerts, byLabel, pickerButtons,
    confirms: () => confirms,
    record: () => record,
  };
}

test('the footer offers a move control that lists the other Agents of this instance', async t => {
  const view = await fixture(t);
  const move = view.byLabel(text.transfer);
  assert.ok(move, 'the move control is offered when other Agents exist');
  await click(move);
  assert.deepEqual(view.pickerButtons().map(button => button.textContent.trim()), ['Beta', 'Gamma']);
});

test('moving the selected note hands it over and removes it here', async t => {
  const view = await fixture(t, {
    respond: () => ({
      status: 200,
      body: { ok: true, transferred: true, record: { scope, revision: 4, text: 'Beta note', notes: [entries[1]] } },
    }),
  });
  await click(view.byLabel(text.transfer));
  await click(view.pickerButtons()[0]);
  assert.deepEqual(view.transfers, [{ to_scope: betaScope, note_id: 'note-a', base_revision: 3 }],
    'the exact note version on screen is handed to the chosen Agent');
  assert.deepEqual(view.tabs(), ['Beta note'], 'the moved note no longer exists here');
});

test('a note that is already gone is reported instead of being moved twice', async t => {
  const view = await fixture(t, {
    respond: () => ({ status: 404, body: { ok: false, error_code: 'notepad_transfer_note_missing' } }),
  });
  await click(view.byLabel(text.transfer));
  await click(view.pickerButtons()[0]);
  assert.ok(view.alerts().includes(text.transferMissing));
  assert.deepEqual(view.tabs(), ['Alpha note', 'Beta note']);
});

test('a half-finished move says so and keeps this copy visible', async t => {
  const view = await fixture(t, {
    respond: () => ({
      status: 409,
      body: { ok: false, error_code: 'notepad_conflict', transferred: true, record: { scope, revision: 4, ...entriesRecord() } },
    }),
  });
  await click(view.byLabel(text.transfer));
  await click(view.pickerButtons()[0]);
  assert.ok(view.alerts().includes(text.transferPartial), 'the copy is already there, so it is not deleted again');
});

test('a move whose local removal failed says the copy arrived and can be retried', async t => {
  const view = await fixture(t, {
    respond: () => ({ status: 500, body: { ok: false, error_code: 'notepad_transfer_source_failed' } }),
  });
  await click(view.byLabel(text.transfer));
  await click(view.pickerButtons()[0]);
  assert.ok(view.alerts().includes(text.transferPartial), 'the user is told only this copy is left');
  assert.deepEqual(view.tabs(), ['Alpha note', 'Beta note'], 'the note stays visible until the removal succeeds');
});

test('a move refused because the other Agent changed the copy keeps both sides', async t => {
  const view = await fixture(t, {
    respond: () => ({ status: 409, body: { ok: false, error_code: 'notepad_transfer_target_edited' } }),
  });
  await click(view.byLabel(text.transfer));
  await click(view.pickerButtons()[0]);
  assert.ok(view.alerts().includes(text.transferTargetEdited), 'the two copies are reported, not one of them silently chosen');
  assert.deepEqual(view.tabs(), ['Alpha note', 'Beta note'], 'the note stays here as well');
});

test('deleting a note acts on the click without asking for confirmation', async t => {
  const view = await fixture(t);
  await click(view.byLabel(text.remove));
  assert.equal(view.confirms(), 0, 'no confirmation dialog is raised');
  assert.deepEqual(view.tabs(), ['Beta note'], 'the note is removed at once');
  assert.equal(view.alerts().length, 0, 'nothing to retry or explain');
});

function entriesRecord() {
  return { text: entries.map(note => note.text).join('\n\n'), notes: entries };
}
