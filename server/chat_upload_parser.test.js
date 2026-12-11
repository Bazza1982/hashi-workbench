import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import multer from 'multer';
import { once } from 'node:events';
import { createChatUpload, chatUploadSizeErrorHandler } from './chat_upload_parser.js';

async function withUpload(operation) {
  const app = express();
  const upload = createChatUpload({ storage: multer.memoryStorage(), limits: { fileSize: 32, files: 4 } });
  app.post('/', upload.array('files'), (req, res) => res.json(req.files.map(file => ({
    name: file.originalname, bytes: [...file.buffer],
  }))));
  app.use(chatUploadSizeErrorHandler(32));
  app.use((error, _req, res, _next) => res.status(400).json({ code: error.code }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await operation(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

test('browser multipart keeps Chinese filenames, order and bytes for a mixed batch', async () => {
  await withUpload(async url => {
    const form = new FormData();
    const files = [
      ['first.txt', [1, 2]], ['夜间-文档.pdf', [3, 4, 5]],
      ['photo.png', [6]], ['夜间-第二份.txt', [7, 8]],
    ];
    for (const [name, bytes] of files) form.append('files', new Blob([Uint8Array.from(bytes)]), name);
    const response = await fetch(url, { method: 'POST', body: form });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), files.map(([name, bytes]) => ({ name, bytes })));
  });
});

test('an explicit multipart parameter charset stays authoritative', async () => {
  await withUpload(async url => {
    const boundary = 'nightly-explicit-charset';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename*=iso-8859-1''caf%E9.txt\r\nContent-Type: text/plain\r\n\r\nx\r\n--${boundary}--\r\n`;
    const response = await fetch(url, { method: 'POST', headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
    }, body });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [{ name: 'café.txt', bytes: [120] }]);
  });
});

test('multipart file size rejection retains the configured upload limit', async () => {
  await withUpload(async url => {
    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(33)]), '夜间.txt');
    const response = await fetch(url, { method: 'POST', body: form });
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { ok: false, accepted: false, error_code: 'attachment_upload_too_large', maximum: 32 });
  });
});
