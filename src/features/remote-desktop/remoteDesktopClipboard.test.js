import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RemoteDesktopClient } from './remoteDesktopClient.js';

function harness(overrides = {}) {
  const calls = [];
  const api = async () => { throw new Error('unexpected operation'); };
  api.clipboardPush = async payload => { calls.push({ kind: 'push', payload }); return { ok: true, kind: payload.kind }; };
  api.clipboardPull = async payload => { calls.push({ kind: 'pull', payload }); return { ok: true, kind: 'text', text: 'remote note' }; };
  api.clipboardPushFile = async payload => { calls.push({ kind: 'file', payload }); return { ok: true, kind: 'file', bytes: payload.blob.size }; };
  const client = new RemoteDesktopClient(api, () => {});
  client.state.session = { session_id: 'sess-1' };
  client.lease = 'lease-1';
  Object.assign(client, overrides);
  return { client, calls };
}

test('a text clipboard push rides the live session and its control lease', async () => {
  const { client, calls } = harness();
  const result = await client.sendClipboard({ kind: 'text', text: 'hello' });
  assert.equal(result.status, 'sent');
  assert.deepEqual(calls, [{ kind: 'push', payload: { session_id: 'sess-1', lease_id: 'lease-1', kind: 'text', auto_paste: true, text: 'hello' } }]);
});

test('a picture push names its mime and never re-encodes in the client', async () => {
  const { client, calls } = harness();
  await client.sendClipboard({ kind: 'image', imageBase64: 'QUJD', mime: 'image/png', autoPaste: false });
  assert.deepEqual(calls[0].payload, { session_id: 'sess-1', lease_id: 'lease-1', kind: 'image', auto_paste: false, image_base64: 'QUJD', mime: 'image/png' });
});

test('a file uploads as bytes and stays off the auto-paste path', async () => {
  const { client, calls } = harness();
  const blob = new Blob([Buffer.from('twelve bytes')]);
  const result = await client.sendClipboardFile({ name: 'notes.txt', size: blob.size, blob });
  assert.equal(result.status, 'sent');
  assert.equal(calls[0].kind, 'file');
  assert.equal(calls[0].payload.name, 'notes.txt');
  assert.equal(calls[0].payload.auto_paste, false);
  assert.equal(calls[0].payload.session_id, 'sess-1');
});

test('a pull returns the remote kind for the preview bar', async () => {
  const { client, calls } = harness();
  const result = await client.pullClipboard();
  assert.deepEqual(result, { status: 'ok', ok: true, kind: 'text', text: 'remote note' });
  assert.deepEqual(calls, [{ kind: 'pull', payload: { session_id: 'sess-1', lease_id: 'lease-1' } }]);
});

test('without control there is no clipboard transfer at all', async () => {
  const { client, calls } = harness();
  client.lease = null;
  for (const result of [
    await client.sendClipboard({ kind: 'text', text: 'hello' }),
    await client.sendClipboardFile({ name: 'a.txt', blob: new Blob(['x']) }),
    await client.pullClipboard(),
  ]) assert.deepEqual(result, { status: 'rejected', reason: 'desktop_clipboard_needs_control' });
  assert.equal(calls.length, 0);
});

test('an upstream refusal surfaces its own code instead of a generic failure', async () => {
  const { client } = harness();
  client.api = Object.assign(async () => {}, {
    clipboardPush: async () => { throw Object.assign(new Error('desktop_clipboard_too_large'), { status: 413, retryable: false }); },
  });
  const result = await client.sendClipboard({ kind: 'text', text: 'x' });
  assert.deepEqual(result, { status: 'failed', reason: 'desktop_clipboard_too_large', retryable: false });
});

test('the entry always opens this installation’s own desktop and offers no target picker', () => {
  const source = readFileSync(new URL('./RemoteDesktopMode.jsx', import.meta.url), 'utf8');
  assert.match(source, /connectionId=\{LOCAL_DESKTOP\}/);
  assert.doesNotMatch(source, /vd-target-picker|targetPicker|preferredDesktopTarget\(/);
});
