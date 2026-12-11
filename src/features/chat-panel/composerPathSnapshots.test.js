import test from 'node:test';
import assert from 'node:assert/strict';

import { capturePathSnapshots, PATH_ATTACHMENT_SNAPSHOTS_ENDPOINT } from './composerDraftSync.js';

const RECORD = Object.freeze({
  attachment_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  path: 'C:\\Users\\lily\\notes.txt',
  reference_mode: 'snapshot',
  usage_scope: 'scope-token',
  issued_at_ms: 1_700_000_000_000,
  owner_id: '42',
  selection_proof: 'a'.repeat(64),
});

function withFetch(handler, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options);
  };
  return Promise.resolve(run(calls)).finally(() => {
    globalThis.fetch = original;
  });
}

test('a fixed copy is captured through the mounted draft route', async () => {
  await withFetch(
    () => new Response(JSON.stringify({
      ok: true,
      attachments: [{
        attachment_id: 'draft-att-1111',
        name: 'notes.txt',
        media_type: 'text/plain',
        size: 12,
        reference_mode: 'snapshot',
        source_path: 'C:\\Users\\lily\\notes.txt',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    async (calls) => {
      const captured = await capturePathSnapshots('scope-token', [RECORD]);
      assert.equal(calls[0].url, PATH_ATTACHMENT_SNAPSHOTS_ENDPOINT);
      assert.equal(PATH_ATTACHMENT_SNAPSHOTS_ENDPOINT, '/api/chat/drafts/path-attachment-snapshots');
      assert.equal(calls[0].options.method, 'POST');
      const body = JSON.parse(calls[0].options.body);
      assert.equal(body.scope_token, 'scope-token');
      assert.deepEqual(body.attachments, [RECORD]);
      assert.equal(captured.length, 1);
      assert.equal(captured[0].type, 'draft');
      assert.equal(captured[0].attachment.attachment_id, 'draft-att-1111');
    },
  );
});

test('a refused capture surfaces the server reason instead of a copy', async () => {
  await withFetch(
    () => new Response(JSON.stringify({
      ok: false,
      error_code: 'attachment_reselect_required',
      error: 'This selection has no current native selection proof.',
    }), { status: 400, headers: { 'Content-Type': 'application/json' } }),
    async () => {
      await assert.rejects(
        () => capturePathSnapshots('scope-token', [RECORD]),
        /attachment_reselect_required/,
      );
    },
  );
});

test('nothing is captured without a draft scope or a selection', async () => {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (...args) => { calls.push(args); throw new Error('unexpected fetch'); };
  try {
    assert.deepEqual(await capturePathSnapshots('', [RECORD]), []);
    assert.deepEqual(await capturePathSnapshots('scope-token', []), []);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = original;
  }
});
