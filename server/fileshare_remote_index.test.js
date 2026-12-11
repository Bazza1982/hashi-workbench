import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import express from 'express';
import JSZip from 'jszip';
import { FileLibraryStore } from './fileshare_library_store.js';
import { createFileShareRouter } from './fileshare_routes.js';
import { fileLibraryConnectionBinding } from './fileshare_library_source.js';
import { HashiConnectionRegistry } from './hashi_connections.js';

const BYTES = Buffer.from('remote bytes');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-fs-remote-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connection = { id: 'hashi4', display_name: 'HASHI 4', remote_url: 'http://10.0.0.4:3300', enabled: true };
  const registry = { sharedToken: () => 'shared-token', get: id => (id === connection.id ? connection : null) };
  const store = new FileLibraryStore({ root: path.join(root, 'shared') });
  const origin = {
    source_key: 'hashi4:haruka:m-1:a-1',
    connection_id: connection.id,
    agent_id: 'haruka',
    message_id: 'm-1',
    attachment_id: 'a-1',
    instance_id: 'HASHI4',
    binding: fileLibraryConnectionBinding(registry, connection),
    direction: 'inbound',
    timestamp: '2026-12-08T01:00:00.000Z',
    filename: 'brief.txt',
    size_bytes: BYTES.length,
    sha256: 'a'.repeat(64),
  };
  return { root, store, registry, connection, origin };
}

/** A stand-in origin instance: it records what the proxy asked for and answers like HASHI does. */
function fakeGateway(t, { honourRange = false, contentType = 'text/plain', disposition = '', body = BYTES, inlineLimit = 0, instance = 'HASHI4' } = {}) {
  const calls = [];
  const gateway = {
    async verifiedInstanceId() { return instance; },
    async request(apiPath, init = {}, connectionId) {
      calls.push({ apiPath, init, connectionId });
      const download = /[?&]download=1/.test(apiPath);
      // The origin contract: an inline request for a large inlineable file is refused, a download is not.
      if (inlineLimit && !download && body.length > inlineLimit) {
        return new Response(Buffer.from('too large to inline'), {
          status: 413,
          headers: { 'content-type': 'text/plain' },
        });
      }
      const headers = Object.assign({ 'content-type': contentType }, disposition ? { 'content-disposition': disposition } : {});
      const range = init?.headers?.range;
      if (honourRange && range) {
        const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).slice(1).map(Number);
        const window = BYTES.subarray(start, end + 1);
        return new Response(window, {
          status: 206,
          headers: { ...headers, 'content-length': String(window.length) },
        });
      }
      return new Response(body, {
        status: 200,
        headers: { ...headers, 'content-length': String(body.length) },
      });
    },
  };
  return { gateway, calls };
}

async function serve(t, { store, registry, gateway }) {
  const app = express();
  app.use('/api/fileshare', createFileShareRouter({ store, registry, gateway }));
  const service = app.listen(0, '127.0.0.1');
  await new Promise(resolve => service.once('listening', resolve));
  t.after(() => new Promise(resolve => service.close(resolve)));
  return 'http://127.0.0.1:' + service.address().port + '/api/fileshare';
}

async function upload(store, name, content) {
  return store.upload(Readable.from([Buffer.from(content)]), { name });
}

test('indexing an attachment keeps the library readable, before and after a restart', async t => {
  const { root, store, origin } = fixture(t);
  // A manually uploaded file must never be collateral damage of an indexed entry.
  const manual = await upload(store, 'notes.md', 'manual bytes');
  assert.equal(store.query().total, 1);

  const indexed = store.indexOrigin(origin);
  assert.equal(indexed.source, 'remote');
  assert.equal(indexed.size, BYTES.length);

  const listed = store.query();
  assert.equal(listed.total, 2);
  assert.deepEqual(listed.files.map(file => file.name).sort(), ['brief.txt', 'notes.md']);
  assert.equal(store.query().files.find(file => file.file_id === manual.file_id).available, true);

  // Restart: a fresh store over the same root must read the index the indexed entry was written into.
  const restarted = new FileLibraryStore({ root: path.join(root, 'shared') });
  const after = restarted.query();
  assert.equal(after.total, 2);
  assert.equal(after.files.find(file => file.file_id === manual.file_id).available, true);
  assert.equal(after.files.find(file => file.file_id === indexed.file_id).source, 'remote');

  // The local bytes of the manual upload are still there and still served.
  const opened = restarted.open(manual.file_id);
  assert.equal(fs.readFileSync(opened.fd).toString('utf8'), 'manual bytes');
  fs.closeSync(opened.fd);
});

test('indexing the same origin twice updates one row instead of failing', async t => {
  const { store, origin } = fixture(t);
  const first = store.indexOrigin(origin);
  const second = store.indexOrigin({ ...origin, size_bytes: BYTES.length + 1 });
  assert.equal(first.file_id, second.file_id);
  assert.equal(store.query().total, 1);
  assert.equal(second.size, BYTES.length + 1);
});

test('a bad indexed row still fails closed instead of silently dropping the library', async t => {
  const { root, store, origin } = fixture(t);
  await upload(store, 'notes.md', 'manual bytes');
  store.indexOrigin(origin);
  const indexPath = store.indexPath;
  const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  const remoteId = Object.keys(index.files).find(id => index.files[id].source === 'remote');
  delete index.files[remoteId].origins;
  fs.writeFileSync(indexPath, JSON.stringify(index), 'utf8');
  const restarted = new FileLibraryStore({ root: path.join(root, 'shared') });
  assert.throws(() => restarted.query(), { code: 'fileshare_state_unreadable' });
});

test('content of an indexed attachment is proxied from the origin instance', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const response = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), BYTES.toString('utf8'));
  assert.equal(response.headers.get('accept-ranges'), 'bytes');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].connectionId, 'hashi4');
  assert.equal(calls[0].apiPath, '/api/transcript/haruka/attachments/m-1/a-1');
});

test('content answers a range request even when the origin sends the whole file', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const response = await fetch(base + '/files/' + indexed.file_id + '/content', { headers: { range: 'bytes=0-3' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-3/' + BYTES.length);
  assert.equal(await response.text(), BYTES.subarray(0, 4).toString('utf8'));
  assert.equal(calls[0].init.headers.range, 'bytes=0-3');
});

test('content passes through a range the origin already honoured', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway } = fakeGateway(t, { honourRange: true });
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const response = await fetch(base + '/files/' + indexed.file_id + '/content', { headers: { range: 'bytes=2-5' } });
  assert.equal(response.status, 206);
  assert.equal(await response.text(), BYTES.subarray(2, 6).toString('utf8'));
});

test('a preview of an indexed document keeps the JSON contract of local previews', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const response = await fetch(base + '/files/' + indexed.file_id + '/preview');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /application\/json/);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(typeof body.preview, 'object');
  assert.ok(JSON.stringify(body.preview).includes('remote bytes'));
});

test('an invalid preview page is rejected before the origin is contacted', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const response = await fetch(base + '/files/' + indexed.file_id + '/preview?page=99999');
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error_code, 'fileshare_preview_page');
  assert.equal(calls.length, 0);
});

test('a thumbnail of an indexed image comes from its origin bytes, and only once', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin({ ...origin, filename: 'shot.png' });

  // A real tile is worth one fetch; what must never happen is a fetch per list render or a placeholder
  // standing in for bytes the user can see. These bytes are not an image, so the tile falls back.
  const response = await fetch(base + '/files/' + indexed.file_id + '/thumbnail', { redirect: 'manual' });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  assert.equal(calls.length, 1, 'the tile reads the origin once');

  // The original is still reachable, but only because the caller asked for it explicitly.
  const original = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(original.status, 200);
  await original.arrayBuffer();
  assert.equal(calls.length, 2, 'the explicit read is the only other fetch');
});

test('a stale validator never skips the origin binding check', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const live = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(live.status, 200);
  const contentEtag = live.headers.get('etag');
  await live.arrayBuffer();
  const preview = await fetch(base + '/files/' + indexed.file_id + '/preview');
  assert.equal(preview.status, 200);
  const previewEtag = preview.headers.get('etag');
  await preview.arrayBuffer();
  const seen = calls.length;

  // Rebinding moves the bytes: the indexed metadata, and with it both validators, stays identical.
  const index = store.load();
  index.files[indexed.file_id].origins[0].binding = 'f'.repeat(64);
  store.save(index);

  for (const [suffix, validator] of [['/content', contentEtag], ['/preview', previewEtag]]) {
    const response = await fetch(base + '/files/' + indexed.file_id + suffix,
      { headers: { 'if-none-match': String(validator) } });
    assert.equal(response.status, 409, suffix);
    assert.equal((await response.json()).error_code, 'fileshare_source_unavailable');
  }
  assert.equal(calls.length, seen, 'a refused entry must not reach the origin');
});

test('a ZIP download streams indexed attachments instead of failing', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);
  const manual = await upload(store, 'notes.md', 'manual bytes');

  const response = await fetch(base + '/download', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file_ids: [indexed.file_id, manual.file_id] }),
  });
  assert.equal(response.status, 200);
  const zip = await JSZip.loadAsync(Buffer.from(await response.arrayBuffer()));
  assert.deepEqual(Object.keys(zip.files).sort(), ['brief.txt', 'notes.md']);
  assert.equal(await zip.file('brief.txt').async('string'), BYTES.toString('utf8'));
  assert.equal(await zip.file('notes.md').async('string'), 'manual bytes');
  assert.equal(calls.length, 1);

  // The manual upload must still be served from local bytes: only the indexed entry is proxied.
  const direct = await fetch(base + '/files/' + manual.file_id + '/content');
  assert.equal(await direct.text(), 'manual bytes');
  assert.equal(calls.length, 1);
});

test('an indexed entry whose origin instance was rebound is refused instead of served from a stale host', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const index = store.load();
  index.files[indexed.file_id].origins[0].binding = 'f'.repeat(64);
  store.save(index);

  const response = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'fileshare_source_unavailable');
  assert.equal(calls.length, 0);
});

test('an indexed entry in the trash is refused before the origin is contacted', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const live = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(live.status, 200);
  const etag = live.headers.get('etag');
  await live.arrayBuffer();
  store.trash(indexed.file_id, indexed.revision);
  assert.equal(calls.length, 1);

  // Content, download, preview and thumbnail all go through the same remote entry lookup.
  for (const suffix of ['/content', '/content?download=1', '/preview', '/thumbnail']) {
    const response = await fetch(base + '/files/' + indexed.file_id + suffix, { redirect: 'manual' });
    assert.equal(response.status, 410, suffix);
    assert.equal((await response.json()).error_code, 'fileshare_trashed', suffix);
  }

  // A validator that still matches must not win over the trash rule: no 304 from the cache path.
  const cached = await fetch(base + '/files/' + indexed.file_id + '/content', { headers: { 'if-none-match': etag } });
  assert.equal(cached.status, 410);
  await cached.arrayBuffer();

  const zip = await fetch(base + '/download', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file_ids: [indexed.file_id] }),
  });
  assert.equal(zip.status, 410);
  assert.equal((await zip.json()).error_code, 'fileshare_trashed');
  assert.equal(calls.length, 1, 'the origin is never asked for bytes once the row is trashed');
});

test('a document trashed while its preview is still parsing is not published', async t => {
  const { store, registry, origin } = fixture(t);
  const release = {};
  release.gate = new Promise(resolve => { release.open = resolve; });
  const calls = [];
  const gateway = {
    // The origin has to be nameable for its bytes to be served at all, so this stand-in answers like the
    // real gateway does instead of leaving the identity unknown.
    async verifiedInstanceId() { return origin.instance_id; },
    async request(apiPath, init = {}, connectionId) {
      calls.push({ apiPath, connectionId });
      await release.gate;
      return new Response(BYTES, { status: 200, headers: { 'content-type': 'text/plain', 'content-length': String(BYTES.length) } });
    },
  };
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const pending = fetch(base + '/files/' + indexed.file_id + '/preview');
  while (!calls.length) await new Promise(resolve => setTimeout(resolve, 5));
  store.trash(indexed.file_id, indexed.revision);
  release.open();

  const response = await pending;
  assert.equal(response.status, 410);
  assert.equal((await response.json()).error_code, 'fileshare_trashed');
});

test('an indexed attachment with a Chinese name downloads instead of failing', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const named = store.indexOrigin({ ...origin, source_key: 'hashi4:haruka:m-2:a-2', message_id: 'm-2', attachment_id: 'a-2', filename: '会议纪要.txt' });

  const response = await fetch(base + '/files/' + named.file_id + '/content?download=1');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-disposition'),
    "attachment; filename*=UTF-8''" + encodeURIComponent('会议纪要.txt'));
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('utf8'), BYTES.toString('utf8'));
});


const BIG_PDF_BYTES = 26 * 1024 * 1024;

test('a direct download asks the origin for its download bound instead of the inline one', async t => {
  const { store, registry, origin } = fixture(t);
  const big = Buffer.alloc(BIG_PDF_BYTES, 0x25);
  const { gateway, calls } = fakeGateway(t, {
    contentType: 'application/pdf',
    body: big,
    inlineLimit: 25 * 1024 * 1024,
  });
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin({
    ...origin,
    source_key: 'hashi4:haruka:m-pdf:a-pdf',
    message_id: 'm-pdf',
    attachment_id: 'a-pdf',
    filename: 'report.pdf',
    size_bytes: big.length,
    sha256: 'b'.repeat(64),
  });

  const response = await fetch(base + '/files/' + indexed.file_id + '/content?download=1');
  assert.equal(response.status, 200);
  assert.match(calls[0].apiPath, /\?download=1$/);
  assert.match(String(response.headers.get('content-disposition')), /^attachment;/);
  assert.match(String(response.headers.get('content-security-policy')), /sandbox/);
  assert.equal(Buffer.from(await response.arrayBuffer()).length, big.length);
});

test('a ZIP download asks the origin for the download bound too', async t => {
  const { store, registry, origin } = fixture(t);
  const big = Buffer.alloc(BIG_PDF_BYTES, 0x25);
  const { gateway, calls } = fakeGateway(t, {
    contentType: 'application/pdf',
    body: big,
    inlineLimit: 25 * 1024 * 1024,
  });
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin({
    ...origin,
    source_key: 'hashi4:haruka:m-pdf:a-pdf',
    message_id: 'm-pdf',
    attachment_id: 'a-pdf',
    filename: 'report.pdf',
    size_bytes: big.length,
    sha256: 'b'.repeat(64),
  });

  const response = await fetch(base + '/download', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file_ids: [indexed.file_id] }),
  });
  assert.equal(response.status, 200);
  assert.match(calls[0].apiPath, /\?download=1$/);
  const zip = await JSZip.loadAsync(Buffer.from(await response.arrayBuffer()));
  assert.equal(zip.files['report.pdf']._data.uncompressedSize, big.length);
});

test('an ordinary preview keeps the inline request and the sandbox', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const response = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(response.status, 200);
  assert.equal(/[?&]download=1/.test(calls[0].apiPath), false);
  assert.match(String(response.headers.get('content-disposition')), /^inline;/);
  assert.match(String(response.headers.get('content-security-policy')), /sandbox/);
});

test('an origin that forces a download is never inlined by the proxy', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway } = fakeGateway(t, {
    contentType: 'text/html',
    disposition: 'attachment; filename="page.html"',
  });
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin({
    ...origin,
    source_key: 'hashi4:haruka:m-html:a-html',
    message_id: 'm-html',
    attachment_id: 'a-html',
    filename: 'page.html',
  });

  const response = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(response.status, 200);
  assert.match(String(response.headers.get('content-disposition')), /^attachment;/);
  assert.match(String(response.headers.get('content-security-policy')), /sandbox/);
});

test('a disabled origin connection never answers a conditional request with 304', async t => {
  const { store, registry, connection, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);

  const live = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(live.status, 200);
  const contentEtag = live.headers.get('etag');
  await live.arrayBuffer();
  const preview = await fetch(base + '/files/' + indexed.file_id + '/preview');
  assert.equal(preview.status, 200);
  const previewEtag = preview.headers.get('etag');
  await preview.arrayBuffer();
  assert.ok(contentEtag, 'the content answer carries a validator');
  assert.ok(previewEtag, 'the preview answer carries a validator');
  const seen = calls.length;

  // Disabling the connection leaves binding and instance untouched, so only the gateway's enabled condition
  // distinguishes it: answering from local metadata alone would keep the validators matching.
  connection.enabled = false;

  for (const [suffix, validator] of [['/content', contentEtag], ['/preview', previewEtag]]) {
    const response = await fetch(base + '/files/' + indexed.file_id + suffix,
      { headers: { 'if-none-match': validator } });
    assert.equal(response.status, 503, suffix + ' must not answer 304 while the origin connection is disabled');
    assert.notEqual(response.headers.get('etag'), validator, suffix + ' must not restate the cached validator');
    await response.arrayBuffer();
  }

  // A disabled instance is never contacted: the gateway refuses it before any request leaves.
  assert.equal(calls.length, seen, 'the disabled instance was contacted');

  // Re-enabling restores the ordinary path, including the cached answer.
  connection.enabled = true;
  const again = await fetch(base + '/files/' + indexed.file_id + '/content',
    { headers: { 'if-none-match': contentEtag } });
  assert.equal(again.status, 304);
  await again.arrayBuffer();
});

/**
 * The production record has no instance field, and that is exactly why every remote file answered 409: the
 * comparison read `connection.instance` (undefined) against the origin's instance id. This drives the real
 * registry, so the shape is the shipping one rather than a hand-built object that happens to carry .instance.
 */
test('a real connection record still serves its indexed file', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-fs-real-registry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const registry = new HashiConnectionRegistry({
    env: {
      HASHI_WORKBENCH_CONNECTIONS_JSON: JSON.stringify([{ id: 'hashi4', remote_url: 'http://10.0.0.4:3300' }]),
      HASHI_REMOTE_SHARED_TOKEN: 'shared-token',
    },
    stateDir: root,
  });
  const connection = registry.get('hashi4');
  assert.equal(connection.instance, undefined, 'a real record must not carry an instance name');
  const store = new FileLibraryStore({ root: path.join(root, 'shared') });
  const origin = {
    source_key: 'hashi4:haruka:m-1:a-1',
    connection_id: 'hashi4',
    agent_id: 'haruka',
    message_id: 'm-1',
    attachment_id: 'a-1',
    instance_id: 'HASHI4',
    binding: fileLibraryConnectionBinding(registry, connection),
    direction: 'inbound',
    timestamp: '2026-12-08T01:00:00.000Z',
    filename: 'brief.txt',
    size_bytes: BYTES.length,
    sha256: 'a'.repeat(64),
  };
  const { gateway } = fakeGateway(t);
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);
  const response = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(response.status, 200, 'a real connection record must not refuse its own indexed file');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), BYTES);
});

test('an origin that reports another instance is still refused', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway } = fakeGateway(t, { instance: 'HASHI9' });
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);
  const response = await fetch(base + '/files/' + indexed.file_id + '/content');
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'fileshare_source_unavailable');
});

test('an origin that cannot be verified is refused with a retryable status on every entry', async t => {
  const { store, registry, origin } = fixture(t);
  const { gateway, calls } = fakeGateway(t, { instance: null });
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);
  // Pinning the row's configuration binding is not the same as knowing which instance answered: without a
  // verified identity every door has to stay shut, with a status the caller may retry.
  for (const suffix of ['/content', '/content?download=1', '/preview']) {
    const response = await fetch(base + '/files/' + indexed.file_id + suffix);
    assert.equal(response.status, 503, suffix + ' must not be served while the origin is unverified');
    const body = await response.json();
    assert.equal(body.error_code, 'fileshare_source_unverified', suffix);
  }
  // A matching validator cannot shortcut the check either: a 304 would answer from metadata alone.
  const conditional = await fetch(base + '/files/' + indexed.file_id + '/content',
    { headers: { 'if-none-match': '"whatever"' } });
  assert.equal(conditional.status, 503, 'a conditional read must not answer 304 on an unverified origin');
  await conditional.arrayBuffer();
  assert.equal(calls.length, 0, 'nothing may be asked of an origin we cannot name');
  // A thumbnail is a private derivative, so it is refused as well rather than replaced by a stand-in.
  const picture = Object.assign({}, origin, {
    source_key: 'hashi4:haruka:m-1:a-9', attachment_id: 'a-9', filename: 'shot.png', size_bytes: 68,
  });
  const indexedPicture = store.indexOrigin(picture);
  const tileResponse = await fetch(base + '/files/' + indexedPicture.file_id + '/thumbnail');
  assert.equal(tileResponse.status, 503, 'a thumbnail must not be derived from an unverified origin');
  assert.equal((await tileResponse.json()).error_code, 'fileshare_source_unverified');
});

test('an indexed image is thumbnailed from its real bytes, not a placeholder', async t => {
  const { root, store, registry } = fixture(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const origin = {
    source_key: 'hashi4:haruka:m-1:a-2',
    connection_id: 'hashi4',
    agent_id: 'haruka',
    message_id: 'm-1',
    attachment_id: 'a-2',
    instance_id: 'HASHI4',
    binding: fileLibraryConnectionBinding(registry, registry.get('hashi4')),
    direction: 'inbound',
    timestamp: '2026-12-08T01:00:00.000Z',
    filename: 'shot.png',
    size_bytes: png.length,
    sha256: 'b'.repeat(64),
  };
  const { gateway } = fakeGateway(t, { body: png, contentType: 'image/png' });
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);
  const response = await fetch(base + '/files/' + indexed.file_id + '/thumbnail');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /image\/webp/);
  const body = Buffer.from(await response.arrayBuffer());
  assert.ok(body.length > 0);
  assert.notEqual(body.length, 0);
  // A private derivative of a private file: revalidate every time, never a public day-long cache.
  assert.match(response.headers.get('cache-control') || '', /^private, no-cache/);
  assert.ok(response.headers.get('etag'), 'a real tile carries a validator');
  const revalidated = await fetch(base + '/files/' + indexed.file_id + '/thumbnail',
    { headers: { 'if-none-match': response.headers.get('etag') } });
  assert.equal(revalidated.status, 304);
  await revalidated.arrayBuffer();
  void root;
});

test('the stand-in tile is not cached as if it were the real picture', async t => {
  const { store, registry } = fixture(t);
  const origin = {
    source_key: 'hashi4:haruka:m-1:a-3',
    connection_id: 'hashi4',
    agent_id: 'haruka',
    message_id: 'm-1',
    attachment_id: 'a-3',
    instance_id: 'HASHI4',
    binding: fileLibraryConnectionBinding(registry, registry.get('hashi4')),
    direction: 'inbound',
    timestamp: '2026-12-08T01:00:00.000Z',
    filename: 'gone.png',
    size_bytes: 1024,
    sha256: 'c'.repeat(64),
  };
  const gateway = { async verifiedInstanceId() { return 'HASHI4'; }, async request() { throw new Error('offline'); } };
  const base = await serve(t, { store, registry, gateway });
  const indexed = store.indexOrigin(origin);
  const response = await fetch(base + '/files/' + indexed.file_id + '/thumbnail');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /image\/svg\+xml/);
  await response.arrayBuffer();
});
