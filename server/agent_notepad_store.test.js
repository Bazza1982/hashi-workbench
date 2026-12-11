import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { AgentNotepadStore, createAgentNotepadRouter } from './agent_notepad_store.js';
import { createLocalWorkbenchRequestGuard } from './local_workbench_request.js';
import { createChatPinScopeToken, chatPinScopeFingerprint } from '../shared/chat_pin_contract.js';
import { MAX_NOTEPAD_LENGTH, notepadEntries, notepadImagePath } from '../shared/agent_notepad_contract.js';

function scope(agentId, endpointFingerprint = '0123456789abcdef', connectionId = 'instance-a') {
  return createChatPinScopeToken({ connectionId, endpointFingerprint, agentId });
}

function webpBytes() {
  return Buffer.concat([
    Buffer.from('RIFF'), Buffer.from([0x20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(8, 7),
  ]);
}

test('device saves use a shared revision, survive restart and stay isolated by Agent and endpoint', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const events = [];
  const store = new AgentNotepadStore({ stateDir, onChange: event => events.push(event) });
  const app = express();
  app.use('/api', createLocalWorkbenchRequestGuard());
  app.use('/api/chat/notepad', express.json(), createAgentNotepadRouter({ store }));
  const service = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => { service.closeAllConnections(); service.close(resolve); }));
  const base = 'http://127.0.0.1:' + service.address().port + '/api/chat/notepad/';
  const alpha = scope('alpha');
  const read = async (key) => fetch(base + encodeURIComponent(key));
  const put = (key, text, baseRevision) => fetch(base + encodeURIComponent(key), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, base_revision: baseRevision }),
  });

  const [deviceOne, deviceTwo] = await Promise.all([read(alpha), read(alpha)]);
  assert.match(deviceOne.headers.get('cache-control'), /private, no-store/);
  assert.deepEqual(await deviceOne.json(), { ok: true, record: { scope: alpha, revision: 0, text: '' } });
  assert.equal((await deviceTwo.json()).record.revision, 0);
  const text = '# Scratch notes\n\n- Preserve **Markdown** and spaces.  ';
  const [one, two] = await Promise.all([put(alpha, text, 0), put(alpha, 'Other device text', 0)]);
  const results = await Promise.all([one, two].map(async response => [response.status, await response.json()]));
  assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
  const accepted = results.find(([status]) => status === 200)[1].record;
  const conflict = results.find(([status]) => status === 409)[1];
  assert.equal(conflict.error_code, 'notepad_conflict');
  assert.deepEqual(conflict.record, accepted);
  assert.ok([text, 'Other device text'].includes(accepted.text));
  assert.deepEqual(new AgentNotepadStore({ stateDir }).read(alpha), accepted);
  assert.deepEqual(events, [{ surface_id: chatPinScopeFingerprint(alpha), revision: 1 }]);
  assert.equal((await (await put(alpha, accepted.text, 0)).json()).record.revision, 1);
  assert.equal(events.length, 1, 'identical retry emits no new event');

  assert.equal((await (await read(scope('beta'))).json()).record.text, '');
  assert.equal((await (await read(scope('alpha', '1111111111111111'))).json()).record.text, '');
  assert.equal((await put(alpha, 'x'.repeat(MAX_NOTEPAD_LENGTH + 1), 1)).status, 400);
  assert.equal((await read('../other-file')).status, 400);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
  const upload = type => fetch(base + encodeURIComponent(alpha) + '/images', {
    method: 'POST', headers: { 'Content-Type': type }, body: png,
  });
  const uploaded = await upload('image/png');
  assert.equal(uploaded.status, 201);
  const { id, url } = await uploaded.json();
  const image = await fetch(new URL(url, base));
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.equal((await fetch(new URL(notepadImagePath(scope('beta'), id), base))).status, 404);
  assert.equal((await upload('image/jpeg')).status, 400);
  const foreign = await fetch(base + encodeURIComponent(alpha), {
    method: 'PUT',
    headers: { Origin: 'https://other.invalid', 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'foreign', base_revision: 1 }),
  });
  assert.equal(foreign.status, 403);
  assert.equal(store.read(alpha).text, accepted.text);
  assert.equal((await (await put(alpha, '', 1)).json()).record.revision, 2);
  assert.equal((await put(alpha, accepted.text, 1)).status, 409, 'a stale writer cannot revive a cleared note');
  assert.equal(store.read(alpha).text, '');
});

test('a malformed note file fails closed and keeps the evidence on disk', t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const alpha = scope('alpha');
  store.update(alpha, { text: 'Saved text', base_revision: 0 });
  fs.writeFileSync(store.file(alpha), '{incomplete');
  assert.throws(() => store.update(alpha, { text: 'Overwrite', base_revision: 1 }));
  assert.equal(fs.readFileSync(store.file(alpha), 'utf8'), '{incomplete');
});

test('a saved single note becomes the first entry and older clients preserve additional notes', t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const alpha = scope('alpha');
  store.update(alpha, { text: 'Existing note', base_revision: 0 });
  const first = { id: 'legacy', text: 'Existing note' };
  const second = { id: 'new', text: 'Second note' };
  assert.deepEqual(store.update(alpha, { notes: [first, second], base_revision: 1 }).record.notes, [first, second]);
  assert.deepEqual(store.update(alpha, { text: 'Legacy edit', base_revision: 2 }).record.notes,
    [{ ...first, text: 'Legacy edit' }, second]);
});

test('a note moves to another Agent of the same instance with its images and leaves this notepad', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const app = express();
  app.use('/api/chat/notepad', express.json(), createAgentNotepadRouter({ store }));
  const service = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => { service.closeAllConnections(); service.close(resolve); }));
  const base = 'http://127.0.0.1:' + service.address().port + '/api/chat/notepad/';
  const alpha = scope('alpha');
  const beta = scope('beta');
  const transfer = (from, body) => fetch(base + encodeURIComponent(from) + '/transfer', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
  const { id: imageId, url } = store.saveImage(alpha, png, 'image/png');
  store.update(alpha, { notes: [
    { id: 'keep', text: 'Stay here' },
    { id: 'move', text: 'Take the picture\n\n![](' + url + ')' },
  ], base_revision: 0 });
  store.update(beta, { notes: [{ id: 'beta-note', text: 'Beta note' }], base_revision: 0 });
  const source = store.read(alpha);

  const response = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: source.revision });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.record.notes, [{ id: 'keep', text: 'Stay here' }]);
  assert.deepEqual(store.read(alpha).notes, [{ id: 'keep', text: 'Stay here' }]);

  const target = store.read(beta).notes;
  assert.equal(target.length, 2);
  const moved = target.find(note => note.id !== 'beta-note');
  assert.ok(moved.id !== 'move', 'the copy gets its own id so it cannot collide with the receiving notepad');
  assert.ok(moved.text.includes(notepadImagePath(beta, imageId)));
  assert.ok(!moved.text.includes(notepadImagePath(alpha, imageId)), 'the picture is referenced in the receiving scope');
  const copied = await fetch(new URL(notepadImagePath(beta, imageId), base));
  assert.equal(copied.status, 200);
  assert.deepEqual(Buffer.from(await copied.arrayBuffer()), png);

  // The same hand-off replayed cannot move a second copy: the source revision moved on.
  const replay = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: source.revision });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).error_code, 'notepad_conflict');
  assert.equal(store.read(beta).notes.length, 2);

  const missing = await transfer(alpha, { to_scope: beta, note_id: 'ghost', base_revision: store.read(alpha).revision });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error_code, 'notepad_transfer_note_missing');
  assert.equal((await transfer(alpha, { to_scope: alpha, note_id: 'keep', base_revision: store.read(alpha).revision })).status, 400);
  assert.equal((await transfer(alpha, { to_scope: beta, note_id: '../move', base_revision: store.read(alpha).revision })).status, 400);
  assert.equal(store.read(beta).notes.length, 2, 'rejected hand-offs change nothing');
});

async function transferService(t, store) {
  const app = express();
  app.use('/api/chat/notepad', express.json(), createAgentNotepadRouter({ store }));
  const service = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => { service.closeAllConnections(); service.close(resolve); }));
  const base = 'http://127.0.0.1:' + service.address().port + '/api/chat/notepad/';
  return async (from, body) => fetch(base + encodeURIComponent(from) + '/transfer', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

test('a hand-off to another connection or endpoint is refused before anything is written', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  store.update(alpha, { notes: [{ id: 'move', text: 'Only here' }], base_revision: 0 });

  const elsewhereEndpoint = scope('beta', 'fedcba9876543210');
  const elsewhereConnection = scope('beta', '0123456789abcdef', 'instance-b');
  for (const target of [elsewhereEndpoint, elsewhereConnection]) {
    const response = await transfer(alpha, { to_scope: target, note_id: 'move', base_revision: 0 });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error_code, 'notepad_transfer_invalid');
    assert.equal(store.read(target).notes, undefined, 'the other instance notepad is untouched');
  }
  assert.deepEqual(store.read(alpha).notes, [{ id: 'move', text: 'Only here' }]);
  assert.equal(store.read(scope('beta')).notes, undefined, 'the same instance is reachable but no copy was written');
});

test('a picture whose extension is longer than png travels with its note', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  const beta = scope('beta');
  const { id, url } = store.saveImage(alpha, webpBytes(), 'image/webp');
  assert.ok(id.endsWith('.webp'), 'the id carries the longer extension');
  store.update(alpha, { notes: [{ id: 'move', text: 'Look\n\n![](' + url + ')' }], base_revision: 0 });

  const response = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: 1 });
  assert.equal(response.status, 200);
  const moved = store.read(beta).notes[0];
  assert.ok(moved.text.includes(notepadImagePath(beta, id)), 'the reference is rewritten to the receiving scope');
  assert.ok(!moved.text.includes(notepadImagePath(alpha, id)));
  assert.equal(store.read(alpha).notes.length, 0);
  const imagePath = path.join(path.dirname(store.file(beta)), path.basename(store.file(beta)) + '.images', id);
  assert.deepEqual(fs.readFileSync(imagePath), webpBytes(), 'the file itself is copied, not only the reference');
});

test('a picture that cannot be copied stops the hand-off and keeps both notepads as they were', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  const beta = scope('beta');
  const { url } = store.saveImage(alpha, webpBytes(), 'image/webp');
  store.update(alpha, { notes: [{ id: 'move', text: '![](' + url + ')' }, { id: 'keep', text: 'Stay' }], base_revision: 0 });
  // A file where the receiving image directory has to go: every copy into it must fail.
  fs.writeFileSync(store.file(beta) + '.images', 'not a directory');

  const response = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: 1 });
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error_code, 'notepad_transfer_image_failed');
  assert.equal(store.read(alpha).notes.length, 2, 'the source note is not removed');
  assert.equal(store.read(beta).notes, undefined, 'nothing was written to the receiving notepad');

  // Once the obstruction is gone the same hand-off completes normally.
  fs.rmSync(store.file(beta) + '.images');
  assert.equal((await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: 1 })).status, 200);
  assert.deepEqual(store.read(alpha).notes, [{ id: 'keep', text: 'Stay' }]);
  assert.equal(store.read(beta).notes.length, 1);
});

test('retrying after a failed source removal finishes the hand-off without a second copy', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  const beta = scope('beta');
  store.update(alpha, { notes: [{ id: 'move', text: 'Only once' }], base_revision: 0 });
  const realUpdate = store.update.bind(store);
  let failures = 1;
  store.update = (target, payload) => {
    if (target === alpha && failures > 0) {
      failures -= 1;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return realUpdate(target, payload);
  };

  const first = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: 1 });
  assert.equal(first.status, 500);
  assert.equal((await first.json()).error_code, 'notepad_transfer_source_failed');
  assert.equal(store.read(beta).notes.length, 1, 'the copy is already in the receiving notepad');
  assert.equal(store.read(alpha).notes.length, 1, 'the source note stays until its removal is acknowledged');

  const retry = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: 1 });
  assert.equal(retry.status, 200);
  assert.deepEqual(store.read(alpha).notes, [], 'the retry only finishes the removal');
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['Only once'], 'and adds no second copy');

  // A third attempt cannot move a note that is already gone.
  const after = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: store.read(alpha).revision });
  assert.equal(after.status, 404);
  assert.equal(store.read(beta).notes.length, 1);
});

test('a retry keeps what the receiving Agent changed instead of writing over it', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  const beta = scope('beta');
  store.update(alpha, { notes: [{ id: 'move', text: 'Original from alpha' }], base_revision: 0 });
  const realUpdate = store.update.bind(store);
  let failures = 1;
  store.update = (target, payload) => {
    if (target === alpha && failures > 0) {
      failures -= 1;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return realUpdate(target, payload);
  };

  const first = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: 1 });
  assert.equal(first.status, 500);
  assert.equal((await first.json()).error_code, 'notepad_transfer_source_failed');
  const landed = store.read(beta).notes;
  assert.equal(landed.length, 1, 'the copy arrived before the removal failed');

  // The receiving Agent edits that copy before the sender retries.
  assert.equal(store.update(beta, {
    notes: [{ ...landed[0], text: 'Edited by beta' }], base_revision: store.read(beta).revision,
  }).conflict, undefined);

  const retry = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: 1 });
  assert.equal(retry.status, 200);
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['Edited by beta'],
    'the retry finishes the removal without writing the old source text over the edit');
  assert.equal(store.read(beta).notes.length, 1, 'and adds no second copy');
  assert.deepEqual(store.read(alpha).notes, [], 'the source copy is finally removed');
});

test('a note that changed here while its copy was edited there keeps both copies', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  const beta = scope('beta');
  store.update(alpha, { notes: [{ id: 'move', text: 'Original from alpha' }], base_revision: 0 });
  const realUpdate = store.update.bind(store);
  let failures = 1;
  store.update = (target, payload) => {
    if (target === alpha && failures > 0) {
      failures -= 1;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return realUpdate(target, payload);
  };

  const first = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: 1 });
  assert.equal(first.status, 500);
  const landed = store.read(beta).notes;
  store.update(beta, { notes: [{ ...landed[0], text: 'Edited by beta' }], base_revision: store.read(beta).revision });
  store.update(alpha, { notes: [{ id: 'move', text: 'Changed here too' }], base_revision: store.read(alpha).revision });

  const retry = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: store.read(alpha).revision });
  assert.equal(retry.status, 409);
  assert.equal((await retry.json()).error_code, 'notepad_transfer_target_edited');
  assert.deepEqual(store.read(alpha).notes.map(note => note.text), ['Changed here too'], 'this side is untouched');
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['Edited by beta'], 'the other side is untouched');
});

test('two notes that reuse the same legacy id arrive as two copies', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  const beta = scope('beta');

  store.update(alpha, { text: 'First legacy note', base_revision: 0 });
  assert.equal(notepadEntries(store.read(alpha))[0].id, 'legacy');
  const first = await transfer(alpha, { to_scope: beta, note_id: 'legacy', base_revision: store.read(alpha).revision });
  assert.equal(first.status, 200);
  assert.deepEqual(store.read(alpha).notes, []);

  // An older client writes the next note through the same single-text interface.
  store.update(alpha, { text: 'Second legacy note', base_revision: store.read(alpha).revision });
  assert.equal(notepadEntries(store.read(alpha))[0].id, 'legacy', 'the id is reused for a different note');
  const second = await transfer(alpha, { to_scope: beta, note_id: 'legacy', base_revision: store.read(alpha).revision });
  assert.equal(second.status, 200);
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['First legacy note', 'Second legacy note'],
    'the second hand-off gets a copy of its own instead of replacing the first');
  assert.equal(new Set(store.read(beta).notes.map(note => note.id)).size, 2);
});

test('deleting a note here ends its unfinished hand-off instead of handing it to the next note', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  const beta = scope('beta');

  store.update(alpha, { text: 'First legacy note', base_revision: 0 });
  const realUpdate = store.update.bind(store);
  let failures = 1;
  store.update = (target, payload) => {
    if (target === alpha && failures > 0) {
      failures -= 1;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return realUpdate(target, payload);
  };
  const first = await transfer(alpha, { to_scope: beta, note_id: 'legacy', base_revision: store.read(alpha).revision });
  assert.equal(first.status, 500);
  assert.equal((await first.json()).error_code, 'notepad_transfer_source_failed');
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['First legacy note']);

  // The note is deleted here by an ordinary save, while its hand-off was never finished.
  store.update(alpha, { notes: [], base_revision: store.read(alpha).revision });
  assert.deepEqual(store.read(alpha).notes, []);

  // An older client writes its next note under the same reused id and moves it to the same
  // Agent. It is a different note and must not take over the copy the first one left behind.
  store.update(alpha, { text: 'Second legacy note', base_revision: store.read(alpha).revision });
  assert.equal(notepadEntries(store.read(alpha))[0].id, 'legacy');
  const second = await transfer(alpha, { to_scope: beta, note_id: 'legacy', base_revision: store.read(alpha).revision });
  assert.equal(second.status, 200);
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['First legacy note', 'Second legacy note'],
    'the copy left by the deleted note is kept and the new note arrives as its own copy');
  assert.equal(new Set(store.read(beta).notes.map(note => note.id)).size, 2);
  assert.deepEqual(store.read(alpha).notes, []);
});

test('clearing a note with an older client ends its unfinished hand-off as well', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  const beta = scope('beta');

  store.update(alpha, { text: 'First legacy note', base_revision: 0 });
  const realUpdate = store.update.bind(store);
  let failures = 1;
  store.update = (target, payload) => {
    if (target === alpha && failures > 0) {
      failures -= 1;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return realUpdate(target, payload);
  };
  const first = await transfer(alpha, { to_scope: beta, note_id: 'legacy', base_revision: store.read(alpha).revision });
  assert.equal(first.status, 500);
  assert.equal((await first.json()).error_code, 'notepad_transfer_source_failed');
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['First legacy note']);

  // The same older client clears the note by saving empty text through its single-text
  // interface, which keeps the note id. The note is gone all the same.
  store.update(alpha, { text: '', base_revision: store.read(alpha).revision });
  store.update(alpha, { text: 'Second legacy note', base_revision: store.read(alpha).revision });
  assert.equal(notepadEntries(store.read(alpha))[0].id, 'legacy', 'the id is reused for a different note');

  const second = await transfer(alpha, { to_scope: beta, note_id: 'legacy', base_revision: store.read(alpha).revision });
  assert.equal(second.status, 200);
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['First legacy note', 'Second legacy note'],
    'the copy left by the cleared note is kept and the new note arrives as its own copy');
  assert.equal(new Set(store.read(beta).notes.map(note => note.id)).size, 2);
  assert.deepEqual(store.read(alpha).notes, []);
});

test('a copy that never landed is not mistaken for the receiving Agent edit', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-agent-notepad-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AgentNotepadStore({ stateDir });
  const transfer = await transferService(t, store);
  const alpha = scope('alpha');
  const beta = scope('beta');

  store.update(alpha, { notes: [{ id: 'move', text: 'First version' }], base_revision: 0 });
  const realUpdate = store.update.bind(store);
  let sourceFailures = 1;
  store.update = (target, payload) => {
    if (target === alpha && sourceFailures > 0) {
      sourceFailures -= 1;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return realUpdate(target, payload);
  };
  const first = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: 1 });
  assert.equal(first.status, 500);
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['First version']);

  // The sender changes the note, then the next attempt cannot write into the other notepad.
  store.update(alpha, { notes: [{ id: 'move', text: 'Second version' }], base_revision: store.read(alpha).revision });
  let targetFailures = 1;
  store.update = (target, payload) => {
    if (target === beta && targetFailures > 0) {
      targetFailures -= 1;
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return realUpdate(target, payload);
  };
  const second = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: store.read(alpha).revision });
  const secondBody = await second.json();
  assert.equal(second.status, 500);
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['First version'],
    'nothing was written into the other notepad');
  assert.deepEqual(store.read(alpha).notes.map(note => note.text), ['Second version'],
    'and the source note is still here');

  // With the obstruction gone the new version is delivered before the source is removed.
  store.update = realUpdate;
  const retry = await transfer(alpha, { to_scope: beta, note_id: 'move', base_revision: store.read(alpha).revision });
  assert.equal(retry.status, 200);
  assert.deepEqual(store.read(beta).notes.map(note => note.text), ['Second version'],
    'the version that was never delivered is delivered, not skipped');
  assert.deepEqual(store.read(alpha).notes, [], 'and only then is the source removed');
  assert.equal(secondBody.error_code, 'notepad_transfer_target_failed',
    'a receiving notepad that could not be written is reported as such, not as an edit by the other Agent');
});
