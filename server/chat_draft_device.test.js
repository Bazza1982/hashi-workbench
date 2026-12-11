import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatDraftStore } from './chat_draft_store.js';
import { createDraftScopeToken, validateDraftMutation } from '../shared/chat_draft_contract.js';

function fixture(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-device-order-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const scope = createDraftScopeToken({ connectionId: 'synthetic', agentId: 'draft-order' });
  let store = new ChatDraftStore({ stateDir });
  const save = (text, order, base = 0, device = 'device-phone', editId = `edit-${order}`) => store.sync({
    schema_version: 1,
    scopes: [{ scope_token: scope, known_revision: base, mutation: {
      base_revision: base, client_mutation_id: `mutation-${device}-${order}-${editId}`,
      editor_client_id: `tab-${editId}`, device_id: device, edit_order: order,
      edit_id: editId, text, attachment_ids: [],
    }}],
  });
  const read = () => store.sync({ schema_version: 1, scopes: [{ scope_token: scope }] }).scopes[0];
  return { save, read, reload() { store = new ChatDraftStore({ stateDir }); } };
}

test('new edits from the same device replace a committed draft whose acknowledgement was lost', t => {
  const f = fixture(t);
  assert.equal(f.save('first edit', 100).ok, true);
  const next = f.save('new edit after reconnect', 200);
  assert.equal(next.ok, true);
  assert.equal(next.scopes[0].text, 'new edit after reconnect');
  assert.equal(next.scopes[0].device_id, 'device-phone');
});

test('a delayed older edit cannot overwrite a newer edit even when it has a current base revision', t => {
  const f = fixture(t);
  const newer = f.save('newest', 200);
  const older = f.save('older request arrived late', 100, newer.scopes[0].revision);
  assert.equal(older.ok, true);
  assert.equal(older.scopes[0].superseded, true);
  assert.equal(f.read().text, 'newest');
});

test('edit ordering survives server reload and a different device editing in between', t => {
  const f = fixture(t);
  const a = f.save('phone newest', 200);
  const b = f.save('laptop changed', 10, a.scopes[0].revision, 'device-laptop');
  assert.equal(b.ok, true);
  f.reload();
  const late = f.save('phone old', 100, b.scopes[0].revision);
  assert.equal(late.ok, true);
  assert.equal(late.scopes[0].superseded, true);
  assert.equal(f.read().text, 'laptop changed');
});

test('a later same-device clear prevents an older nonempty draft from returning', t => {
  const f = fixture(t);
  f.save('before send', 100);
  const clear = f.save('', 200);
  assert.equal(clear.ok, true);
  assert.equal(clear.scopes[0].deleted, true);
  const old = f.save('before send', 100, clear.scopes[0].revision, 'device-phone', 'late-old-tab');
  assert.equal(old.ok, true);
  assert.equal(f.read().deleted, true);
  assert.equal(f.save('new edit after clear', 300).ok, true);
  assert.equal(f.read().text, 'new edit after clear');
});

test('only a different device with a divergent stale baseline returns a conflict', t => {
  const f = fixture(t);
  const first = f.save('phone', 100);
  const conflict = f.save('laptop diverged', 200, 0, 'device-laptop');
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error_code, 'draft_conflict');
  assert.equal(f.read().text, 'phone');
  assert.equal(f.save('laptop explicitly rebased', 300, first.scopes[0].revision, 'device-laptop').ok, true);
});

test('device edit provenance is validated as one bounded tuple', () => {
  const base = { base_revision: 0, client_mutation_id: 'm', text: 'text' };
  for (const invalid of [
    { device_id: 'device', edit_order: -1, edit_id: 'edit' },
    { device_id: 'device', edit_order: 1.5, edit_id: 'edit' },
    { device_id: 'device' },
    { device_id: 'device', edit_order: 1, edit_id: 'bad space' },
  ]) assert.throws(() => validateDraftMutation({ ...base, ...invalid }), /draft_device_edit_invalid/);
});
