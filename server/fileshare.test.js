import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import express from 'express';
import { FileShareStore } from './fileshare_store.js';
import { createFileShareRouter } from './fileshare_routes.js';

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-fileshare-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, store: new FileShareStore({ root: path.join(root, 'shared'), ...options }) };
}
async function upload(store, name, content) {
  return store.upload(Readable.from([Buffer.from(content)]), { name });
}
async function server(t, store) {
  const app = express();
  app.use('/api/fileshare', createFileShareRouter({ store }));
  const service = app.listen(0, '127.0.0.1');
  await new Promise(resolve => service.once('listening', resolve));
  t.after(() => new Promise(resolve => service.close(resolve)));
  return 'http://127.0.0.1:' + service.address().port + '/api/fileshare';
}
test('uploaded files survive reopening; stale rename/removal preserves concurrent changes', async t => {
  const { root, store } = fixture(t);
  const item = await upload(store, '照片.txt', 'hello');
  assert.equal(item.name, '照片.txt');
  const reopened = new FileShareStore({ root: path.join(root, 'shared') });
  assert.equal(reopened.list()[0].file_id, item.file_id);
  const renamed = reopened.update(item.file_id, { expected_revision: item.revision, name: 'renamed.txt' });
  assert.throws(() => store.remove(item.file_id, item.revision), { code: 'fileshare_conflict' });
  assert.equal(store.list()[0].name, 'renamed.txt');
  store.remove(item.file_id, renamed.revision);
  assert.equal(store.list().length, 0);
});
test('host references do not copy or delete originals; missing and symlink replacements fail closed', async t => {
  const { root, store } = fixture(t);
  const original = path.join(root, 'original.txt');
  fs.writeFileSync(original, 'original');
  let item = store.reference(original);
  assert.equal(item.source, 'reference');
  assert.equal(JSON.stringify(item).includes(original), false);
  store.remove(item.file_id, item.revision);
  assert.equal(fs.readFileSync(original, 'utf8'), 'original');
  item = store.reference(original);
  fs.renameSync(original, original + '.moved');
  assert.equal(store.list()[0].available, false);
  assert.throws(() => store.open(item.file_id), { code: 'fileshare_unavailable' });
  try { fs.symlinkSync(original + '.moved', original); }
  catch (error) { if (error.code === 'EPERM') return; throw error; }
  assert.throws(() => store.open(item.file_id), { code: 'fileshare_unavailable' });
});
test('default store imposes no artificial total storage cap; explicit env cap is enforced', async t => {
  const { store } = fixture(t, { env: {} });
  assert.equal(store.maxTotalBytes, null);
  const base = await server(t, store);
  const body = await (await fetch(base)).json();
  assert.equal(body.limits.storage_bytes, null);
  await upload(store, 'default.txt', '0123456789');
  assert.equal(store.list().length, 1);

  const { store: envLimited } = fixture(t, { env: { HASHI_WORKBENCH_FILESHARE_MAX_TOTAL_BYTES: '10' } });
  assert.equal(envLimited.maxTotalBytes, 10);
  await upload(envLimited, 'one.txt', '123456');
  await assert.rejects(() => upload(envLimited, 'two.txt', '12345'), { code: 'fileshare_quota_exceeded' });
});
test('interrupted or oversized uploads leave neither records nor partial files; quota is durable', async t => {
  const { store } = fixture(t, { maxFileBytes: 8, maxTotalBytes: 10 });
  await assert.rejects(() => upload(store, 'large.bin', '012345678'), { code: 'fileshare_too_large' });
  await assert.rejects(() => store.upload(Readable.from((async function* () {
    yield Buffer.from('part'); throw new Error('connection lost');
  })()), { name: 'interrupted' }));
  assert.equal(store.list().length, 0);
  assert.deepEqual(fs.readdirSync(store.stagingRoot), []);
  await upload(store, 'one', '123456');
  await assert.rejects(() => upload(store, 'two', '12345'), { code: 'fileshare_quota_exceeded' });
  assert.equal(store.list().length, 1);
});
test('disk failures never turn unreadable metadata into an empty writable library', async t => {
  const { store } = fixture(t);
  await upload(store, 'one', '1');
  fs.writeFileSync(store.indexPath, '{broken');
  assert.throws(() => store.list(), { code: 'fileshare_state_unreadable' });
  await assert.rejects(() => upload(store, 'two', '2'), { code: 'fileshare_state_unreadable' });
});
test('HTTP supports video byte ranges, suffix/HEAD, If-Range and download disposition', async t => {
  const { store } = fixture(t);
  const item = await upload(store, 'movie.mp4', '0123456789');
  const base = await server(t, store);
  const url = base + '/files/' + item.file_id + '/content';
  let response = await fetch(url, { headers: { Range: 'bytes=2-5' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(await response.text(), '2345');
  const etag = response.headers.get('etag');
  response = await fetch(url, { headers: { Range: 'bytes=-3' } });
  assert.equal(await response.text(), '789');
  response = await fetch(url, { method: 'HEAD' });
  assert.equal(response.headers.get('content-length'), '10');
  assert.equal(await response.text(), '');
  response = await fetch(url, { headers: { Range: 'bytes=99-' } });
  assert.equal(response.status, 416);
  response = await fetch(url, { headers: { Range: 'bytes=0-1', 'If-Range': '"old"' } });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '0123456789');
  response = await fetch(url, { headers: { Range: 'bytes=0-1', 'If-Range': etag } });
  assert.equal(response.status, 206);
  assert.match((await fetch(url + '?download=1')).headers.get('content-disposition'), /^attachment/);
});
test('host path registration rejects proxied and foreign browser requests; active content downloads only', async t => {
  const { root, store } = fixture(t);
  const original = path.join(root, 'private.txt');
  fs.writeFileSync(original, 'private');
  const base = await server(t, store);
  let response = await fetch(base + '/references', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.2' },
    body: JSON.stringify({ path: original }) });
  assert.equal(response.status, 403);
  response = await fetch(base + '/references', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://untrusted.example' },
    body: JSON.stringify({ path: original }) });
  assert.equal(response.status, 403);
  const item = await upload(store, 'active.html', '<script>alert(1)</script>');
  response = await fetch(base + '/files/' + item.file_id + '/content');
  assert.match(response.headers.get('content-disposition'), /^attachment/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-security-policy'), /sandbox/);
  response = await fetch(base + '/files/../../etc/content');
  assert.notEqual(response.status, 200);
});
