import React from 'react';
import { createRoot } from 'react-dom/client';
import { AgentPanel } from '../../src/features/chat-panel/AgentPanel.jsx';
import { WORKBENCH_UI_TEXT } from '../../src/features/workbench-shell/workbenchText.js';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { composerDraftKey } from '../../src/features/chat-panel/composerDraftPolicy.js';
import { getComposerDraftScope, pullDraftFromServer, syncAgentsDrafts } from '../../src/features/chat-panel/composerDraftSync.js';
import { ensureDraftDeviceId, readDraftJournal, recordDraftDeviceEdit } from '../../src/features/chat-panel/composerDraftDevice.js';

const agentId = new URLSearchParams(location.search).get('agent') || 'draft-browser';
const connectionId = 'draft-browser-fixture';
const connectionScope = 'https://draft-fixture.invalid';
const key = composerDraftKey(connectionId, agentId, connectionScope);
const scope = getComposerDraftScope(connectionId, agentId, connectionScope);
window.fixture = { key, scope, ready: false, journal: () => readDraftJournal(key), measurements: [] };
window.fixture.pull = () => pullDraftFromServer(scope, key, document.querySelector('textarea').value);
window.fixture.refreshDrafts = () => syncAgentsDrafts(connectionId, [agentId], connectionScope);

// Observe the actual input event around React's delegated handler. The bundle
// instruments the real journal module; no storage or input handler is mocked.
let inputStarted;
const nativeStorageKey = Storage.prototype.key;
Storage.prototype.key = function (...args) {
  if (window.__draftJournalProbe) window.__draftJournalProbe.storageKeys += 1;
  return nativeStorageKey.apply(this, args);
};
document.addEventListener('input', event => {
  if (event.target.tagName !== 'TEXTAREA') return;
  inputStarted = performance.now();
  window.__draftJournalProbe = { depth: 0, elapsed: 0, storageKeys: 0, calls: {} };
}, true);
document.addEventListener('input', event => {
  if (event.target.tagName !== 'TEXTAREA') return;
  const probe = window.__draftJournalProbe;
  window.fixture.measurements.push({
    inputMs: performance.now() - inputStarted,
    journalMs: probe.elapsed, storageKeys: probe.storageKeys, calls: probe.calls,
  });
  window.__draftJournalProbe = null;
});

window.fixture.seed = (ordinaryRecords, agentDrafts) => {
  const state = { serverRevision: 1, lastSyncedText: '', lastSyncedAttachmentIds: [] };
  const seed = recordDraftDeviceEdit(state, key, { text: 'fixture', attachmentIds: [], attachments: [] });
  const value = 'x'.repeat(256);
  for (let i = 0; i < ordinaryRecords; i += 1) {
    localStorage.setItem('fixture.accumulated.' + i, value);
  }
  for (let i = 0; i < agentDrafts; i += 1) {
    const draftKey = composerDraftKey(connectionId, 'accumulated-agent-' + i, connectionScope);
    const journal = { ...seed, draft_key: draftKey, snapshot: { ...seed.snapshot, text: value } };
    localStorage.setItem(draftKey, value);
    localStorage.setItem('workbench.composer-draft-activity.' + draftKey.slice('workbench.composer-draft.'.length), '1');
    localStorage.setItem('workbench.draft-journal.v1.' + draftKey, JSON.stringify(journal));
    for (let record = 0; record < 2; record += 1) {
      localStorage.setItem('workbench.draft-record.v1.' + JSON.stringify([draftKey]) + '.fixture-' + record,
        JSON.stringify({ ...journal, edit_order: journal.edit_order - record }));
    }
  }
  let bytes = 0;
  for (let i = 0; i < localStorage.length; i += 1) {
    const name = localStorage.key(i);
    bytes += 2 * (name.length + localStorage.getItem(name).length);
  }
  return { ordinaryRecords, agentDrafts, storageKeys: localStorage.length, utf16Bytes: bytes };
};

function Fixture() {
  const [visible, setVisible] = React.useState(true);
  return <><button data-draft-visibility onClick={() => setVisible(value => !value)}>Toggle transcript</button>
    <div hidden={!visible}><AgentPanel
  agent={{ id: agentId, name: 'Draft browser fixture', online: true }}
  state={{ messages: [] }} ui={{ ...WORKBENCH_UI_TEXT.en, ...getChatExperienceText('en') }}
  connectionId={connectionId} connectionScope={connectionScope} language="en"
  backendCatalogue={{}} commands={[]} transcriptVisible={visible}
  onSend={async (_agent, text, _files, _paths, options) => {
    const response = await fetch('/fixture/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, attachmentIds: options.draftAttachmentIds }),
    });
    if (!response.ok) throw new Error('fixture_send_failed');
    return response.json();
  }}
/></div></>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
await ensureDraftDeviceId();
window.fixture.ready = true;
