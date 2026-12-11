import test from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteDesktopApi } from './remoteDesktopApi.js';
import { RemoteDesktopFrameDecoder } from './remoteDesktopStream.js';
import { RemoteDesktopClient } from './remoteDesktopClient.js';

const base = { view_revision: 'v1', width: 16, height: 16, age_ms: 4, };
const keyframe = {
  ...base, frame_id: 'f1', encoding: 'keyframe', payload_length: 10,
  patches: [{ x: 0, y: 0, width: 16, height: 16, offset: 0, length: 10, mime: 'image/jpeg' }],
};
const delta = {
  ...base, frame_id: 'f2', encoding: 'tiles', payload_length: 20,
  patches: [
    { x: 0, y: 0, width: 8, height: 8, offset: 0, length: 10, mime: 'image/jpeg' },
    { x: 8, y: 0, width: 8, height: 8, offset: 10, length: 10, mime: 'image/jpeg' },
  ],
};

function bundleFetch(meta, size, contentType = 'application/octet-stream') {
  return async () => new Response(new Uint8Array(size), {
    status: 200,
    headers: { 'content-type': contentType, 'x-desktop-meta': JSON.stringify(meta) },
  });
}

test('a patch bundle from the polling path is composed on the decoder canvas', async () => {
  const drawn = [];
  const canvasFactory = () => ({ width: 0, height: 0, getContext: () => ({ drawImage: (...a) => drawn.push(a) }) });
  const works = [bundleFetch(keyframe, 10), bundleFetch(delta, 20)];
  const api = createRemoteDesktopApi({
    fetchImpl: () => works.shift()(),
    decoderFactory: () => new RemoteDesktopFrameDecoder({ canvasFactory, bitmapFactory: async () => ({ close() {} }) }),
  });
  const first = await api('frame', { session_id: 's1', after_frame: '', patch_capable: true });
  assert.equal(first.blob, null);
  assert.equal(first.package, true);
  assert.ok(first.frame?.canvas, 'a bundle must arrive as a canvas frame, never as an <img> blob');
  assert.equal(drawn.length, 1, 'the keyframe paints once');
  const second = await api('frame', { session_id: 's1', after_frame: 'f1', patch_capable: true });
  assert.equal(second.package, true);
  assert.equal(drawn.length, 3, 'each dirty rectangle is painted onto the frame it followed');
});

test('a standalone JPEG establishes the canvas baseline for the next HTTP delta', async () => {
  const drawn = [];
  const canvasFactory = () => ({ width: 0, height: 0, getContext: () => ({ drawImage: (...a) => drawn.push(a) }) });
  const responses = [bundleFetch(keyframe, 10, 'image/jpeg'), bundleFetch(delta, 20)];
  const api = createRemoteDesktopApi({
    fetchImpl: () => responses.shift()(),
    decoderFactory: () => new RemoteDesktopFrameDecoder({ canvasFactory, bitmapFactory: async () => ({ close() {} }) }),
  });
  const first = await api('frame', { session_id: 's1', patch_capable: true });
  const second = await api('frame', { session_id: 's1', after_frame: 'f1', patch_capable: true });
  assert.ok(first.frame?.canvas, 'standalone JPEG is painted on the shared HTTP canvas');
  assert.equal(second.frame?.canvas, first.frame.canvas);
  assert.equal(second.needsKeyframe, undefined);
  assert.deepEqual(drawn.map(args => args.slice(1)), [[0, 0, 16, 16], [0, 0, 8, 8], [8, 0, 8, 8]]);
});

test('standalone engine declarations enable only the available HTTP tiers without a capture probe', async () => {
  const c = new RemoteDesktopClient(async () => assert.fail('no capture probe for a declared source'), () => {});
  c.state.session = { session_id: 's1', engine_modes: ['classic', 'turbo_tiles'] };
  await c.refreshEngineSupport();
  assert.equal(c.setEngine('turbo_tiles'), 'turbo_tiles');
  assert.equal(c.pollArgs().engine_mode, 'turbo_tiles');
  assert.equal(c.state.engineSupport.gpuVideo, false);
});

test('the client declares patch capability for both the probe and the poll', async () => {
  const seen = [];
  const c = new RemoteDesktopClient(async (operation, value) => {
    seen.push({ operation, value });
    if (operation === 'frame') return { meta: { ...keyframe }, blob: null, package: true, visible: true };
    return {};
  });
  c.state.session = { session_id: 's1' };
  await c.probeTurboTier();
  assert.equal(seen[0].value.patch_capable, true);
  assert.equal(seen[0].value.engine_mode, 'turbo_tiles');
  assert.equal(c.pollArgs('standard').patch_capable, true);
});

test('a bundle encoded against a lost baseline restarts from a keyframe', async () => {
  const c = new RemoteDesktopClient(async () => ({}));
  c.state.session = { session_id: 's1' };
  c.state.meta = { frame_id: 'f9' };
  assert.equal(c.pollArgs('standard').after_frame, 'f9');
  const ready = await c.acceptFrame({ meta: { ...delta }, needsKeyframe: true }, c.epoch);
  assert.equal(ready, false);
  assert.equal(c.pollArgs('standard').after_frame, '', 'the next poll must ask for a keyframe');
  assert.equal(c.state.meta?.frame_id, 'f9', 'the visible picture must not be blanked');
});
