import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { DEFAULT_ANNOUNCEMENTS } from '../shared/announcement_contract.js';
import { AnnouncementStore } from './announcement_store.js';
import { createAnnouncementRouter } from './announcement_routes.js';

async function fixture(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-announcements-'));
  const store = new AnnouncementStore({ stateDir });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/announcements', createAnnouncementRouter({ store }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(stateDir, { recursive: true, force: true });
  });
  return { stateDir, base: `http://127.0.0.1:${server.address().port}/api/announcements` };
}

const put = (base, body, extraHeaders = {}) => fetch(base, {
  method: 'PUT', headers: { 'Content-Type': 'application/json', ...extraHeaders },
  body: JSON.stringify(body),
});

test('announcements persist for all clients, and a stale edit never overwrites a newer one', async t => {
  const { stateDir, base } = await fixture(t);
  const first = await fetch(base);
  assert.equal(first.status, 200);
  assert.match(first.headers.get('cache-control'), /no-store/);
  const initial = (await first.json()).board;
  assert.deepEqual(initial.messages, DEFAULT_ANNOUNCEMENTS);
  assert.equal(initial.revision, 0);

  const messages = ['First fixed notice', '<img src=x onerror=alert(1)>', '第三条'];
  const saved = await put(base, { expected_revision: initial.revision, messages });
  assert.equal(saved.status, 200);
  const board = (await saved.json()).board;
  assert.deepEqual(board.messages, messages);
  assert.equal(board.revision, 1);
  assert.deepEqual(new AnnouncementStore({ stateDir }).get().messages, messages);

  const stale = await put(base, { expected_revision: initial.revision, messages: ['stale'] });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error_code, 'announcement_revision_conflict');
  assert.deepEqual((await (await fetch(base)).json()).board.messages, messages);

  const edits = await Promise.all([
    put(base, { expected_revision: board.revision, messages: ['device one'] }),
    put(base, { expected_revision: board.revision, messages: ['device two'] }),
  ]);
  assert.deepEqual(edits.map(result => result.status).sort(), [200, 409]);
  const current = (await (await fetch(base)).json()).board;
  const clear = await put(base, { expected_revision: current.revision, messages: [] });
  assert.equal(clear.status, 200);
  assert.deepEqual((await clear.json()).board.messages, []);
});

test('invalid and cross-origin edits fail, and unreadable saved state is never overwritten', async t => {
  const { stateDir, base } = await fixture(t);
  const denied = await put(base, { expected_revision: 0, messages: ['bad'] }, { Origin: 'https://other.invalid' });
  assert.equal(denied.status, 403);
  const invalid = await put(base, { expected_revision: 0, messages: [42] });
  assert.equal(invalid.status, 400);
  const missingRevision = await put(base, { messages: ['missing revision'] });
  assert.equal(missingRevision.status, 400);
  const tooLong = await put(base, { expected_revision: 0, messages: ['x'.repeat(2001)] });
  assert.equal(tooLong.status, 400);

  const file = path.join(stateDir, 'announcements.json');
  fs.writeFileSync(file, '{broken', 'utf8');
  const read = await fetch(base);
  assert.equal(read.status, 503);
  const write = await put(base, { expected_revision: 0, messages: ['replacement'] });
  assert.equal(write.status, 503);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('a failed atomic save leaves the last committed announcements intact', t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-announcements-failure-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const store = new AnnouncementStore({ stateDir });
  store.put({ expected_revision: 0, messages: ['kept'] });
  const failingIo = { ...fs, renameSync() { throw new Error('simulated write failure'); } };
  const failing = new AnnouncementStore({ stateDir, io: failingIo });
  assert.throws(() => failing.put({ expected_revision: 1, messages: ['lost'] }), /simulated write failure/);
  assert.deepEqual(store.get().messages, ['kept']);
  assert.deepEqual(fs.readdirSync(stateDir), ['announcements.json']);
});
