import test from 'node:test';
import assert from 'node:assert/strict';

import {
  beginDraftOperation,
  completeDraftOperation,
  noteLocalDraftEdit,
} from './draftOwnershipPolicy.js';

function fixture(text = '') {
  const state = {
    scopeToken: 'scope-a',
    localEditSeq: 0,
    serverRevision: 0,
    localRevision: 0,
    lastSyncedText: '',
    lastSyncedAttachmentIds: [],
    conflict: null,
  };
  let local = { text, attachmentIds: [] };
  let durable = { ...local };
  let adoptions = 0;
  const readLocal = () => local;
  const applyLocal = (value) => {
    local = structuredClone(value);
    durable = structuredClone(value);
    adoptions += 1;
  };
  const edit = (nextText, attachmentIds = []) => {
    noteLocalDraftEdit(state);
    local = { text: nextText, attachmentIds };
    durable = structuredClone(local);
  };
  const reply = (nextText, revision = 1, extra = {}) => ({
    scope_token: 'scope-a',
    text: nextText,
    revision,
    attachments: [],
    ...extra,
  });
  return {
    state,
    readLocal,
    applyLocal,
    edit,
    reply,
    local: () => local,
    durable: () => durable,
    adoptions: () => adoptions,
  };
}

function complete(fixtureValue, ticket, reply, extra = {}) {
  return completeDraftOperation(fixtureValue.state, ticket, reply, {
    readLocal: fixtureValue.readLocal,
    applyLocal: fixtureValue.applyLocal,
    ...extra,
  });
}

test('a delayed pull preserves local text edited while HTTP is pending', () => {
  const f = fixture();
  const ticket = beginDraftOperation(f.state, 'pull', f.readLocal);
  f.edit('NEW local words');
  const result = complete(f, ticket, f.reply('OLD remote words'));
  assert.equal(result.kind, 'conflict');
  assert.equal(f.local().text, 'NEW local words');
  assert.equal(f.durable().text, 'NEW local words');
  assert.equal(f.adoptions(), 0);
});

test('an old save acknowledgement advances baseline without rolling V2 back to V1', () => {
  const f = fixture();
  f.edit('V1');
  const first = beginDraftOperation(f.state, 'save', f.readLocal);
  f.edit('V2');
  const result = complete(f, first, f.reply('V1', 1));
  assert.equal(result.needsSave, true);
  assert.equal(f.state.lastSyncedText, 'V1');
  assert.equal(f.state.localRevision, 1);
  assert.equal(f.durable().text, 'V2');
});

test('a queued V1 body is separate from the V2 editor visible when it executes', () => {
  const f = fixture();
  f.edit('V2 already in editor');
  const ticket = beginDraftOperation(
    f.state,
    'save',
    f.readLocal,
    { text: 'queued V1', attachmentIds: [] },
  );
  const result = complete(f, ticket, f.reply('queued V1', 1));
  assert.equal(result.kind, 'acknowledged');
  assert.equal(result.needsSave, true);
  assert.equal(f.state.lastSyncedText, 'queued V1');
  assert.equal(f.local().text, 'V2 already in editor');
});

test('edit then undo still counts as activity and rejects late auto-adoption', () => {
  const f = fixture();
  const ticket = beginDraftOperation(f.state, 'pull', f.readLocal);
  f.edit('temporary');
  f.edit('');
  assert.equal(complete(f, ticket, f.reply('remote')).kind, 'conflict');
  assert.equal(f.local().text, '');
});

test('attachment-only activity and a newly observed deletion preserve the local editor', () => {
  const attachment = fixture();
  const attachmentTicket = beginDraftOperation(
    attachment.state,
    'pull',
    attachment.readLocal,
  );
  attachment.edit('', ['attachment-new']);
  assert.equal(complete(attachment, attachmentTicket, attachment.reply('remote')).kind, 'conflict');
  assert.deepEqual(attachment.local().attachmentIds, ['attachment-new']);

  const deletion = fixture();
  const deletionTicket = beginDraftOperation(deletion.state, 'pull', deletion.readLocal);
  deletion.edit('typed after pull');
  assert.equal(complete(
    deletion,
    deletionTicket,
    deletion.reply('', 2, { deleted: true }),
  ).kind, 'conflict');
  assert.equal(deletion.local().text, 'typed after pull');
});

test('a clean editor adopts a newer remote draft while Simple mode only offers it', () => {
  const normal = fixture();
  const normalTicket = beginDraftOperation(normal.state, 'pull', normal.readLocal);
  assert.equal(complete(normal, normalTicket, normal.reply('remote')).kind, 'adopted');
  assert.equal(normal.local().text, 'remote');

  const simple = fixture('local');
  const simpleTicket = beginDraftOperation(simple.state, 'pull', simple.readLocal);
  assert.equal(complete(simple, simpleTicket, simple.reply('remote'), { mode: 'simple' }).kind, 'available');
  assert.equal(simple.local().text, 'local');
});
