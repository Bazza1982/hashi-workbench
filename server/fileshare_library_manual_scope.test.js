import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import express from 'express';
import { FileLibraryStore } from './fileshare_library_store.js';
import { installFileLibraryRoutes } from './fileshare_library_routes.js';

const stream = text => Readable.from([Buffer.from(text)]);
const origin = (connection, filename) => ({
  instance_id: 'HASHI-' + connection, connection_id: connection, agent_id: 'alice',
  agent_identity: 'alice-' + connection, agent_name: 'Alice', session_id: 'session-' + connection,
  message_id: 'message-' + connection, attachment_id: 'attachment-' + connection,
  direction: 'received', timestamp: '2026-12-01T00:00:00Z', filename, text: 'Source ' + filename,
});
const registry = active => ({
  active: () => (active ? { id: active } : null),
  list: () => [{ id: 'lab', display_name: 'LAB', enabled: true }, { id: 'hashi4', display_name: 'HASHI4', enabled: true }],
  get: id => ({ id, enabled: true }),
});

async function fixture(t, { active = 'lab' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-library-scope-'));
  const store = new FileLibraryStore({ root });
  const chat = await store.retain(origin('hashi4', 'chat-hashi4.txt'), stream('chat bytes from HASHI4'));
  const manual = await store.upload(stream('manual bytes'), { name: 'review-manual.txt', media_type: 'text/plain' });
  const app = express();
  installFileLibraryRoutes(app, {
    store, registry: registry(active), gateway: null, collector: null, sourceContext: null, requireHost: () => null,
    errorResponse: (res, error) => res.status(error?.status || 500).json({ ok: false, error: error?.code || error?.message }),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(() => { server.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  // The list the person actually sees: same route, same default filter injection.
  const names = async filter => {
    const url = base + '/library' + (filter ? '?filter=' + encodeURIComponent(JSON.stringify(filter)) : '');
    const response = await fetch(url);
    assert.equal(response.status, 200, 'the library route answers ' + response.status);
    const body = await response.json();
    return body.files.map(file => file.name).sort();
  };
  return { chat, manual, names, store, base };
}

test('the active instance narrows chat sources but never hides local manual uploads', async t => {
  const { names } = await fixture(t);
  assert.deepEqual(await names(), ['review-manual.txt'],
    'with LAB active the HASHI4 chat attachment is scoped out and the manual upload stays');
});

test('the explicit manual view still finds local uploads under an active instance', async t => {
  const { names } = await fixture(t);
  assert.deepEqual(await names({ direction: 'manual' }), ['review-manual.txt'],
    'the manual upload list must not be emptied by the instance scope');
});

test('an explicit source filter keeps that instance chat attachments and the local uploads', async t => {
  const { names } = await fixture(t);
  assert.deepEqual(await names({ connection_id: 'hashi4' }), ['chat-hashi4.txt', 'review-manual.txt'],
    'asking for HASHI4 shows its chat attachments next to this machine\'s uploads');
});

test('the chat attachment of the active instance is listed', async t => {
  const { names } = await fixture(t, { active: 'hashi4' });
  assert.deepEqual(await names(), ['chat-hashi4.txt', 'review-manual.txt'],
    'HASHI4 chat attachment and the local upload are both visible when HASHI4 is active');
});
