import test from 'node:test';
import assert from 'node:assert/strict';
import { RemoteDesktopVideoDecoder, decodeVideoFrame, isVideoFrameType, supportedVideoDecoders, videoCodecOf } from './remoteDesktopVideoDecoder.js';

globalThis.EncodedVideoChunk = class { constructor(init) { Object.assign(this, init); } };

class FakeVideoDecoder {
  static instances = [];
  constructor({ output, error }) { this.output = output; this.error = error; this.state = 'configured'; this.fail = false; FakeVideoDecoder.instances.push(this); }
  configure(config) { this.config = config; this.state = 'configured'; }
  decode(chunk) {
    this.chunk = chunk;
    queueMicrotask(() => { if (this.fail) { this.error(new Error('boom')); return; } this.output({ displayWidth: 64, displayHeight: 32, close() {} }); });
  }
  close() { this.state = 'closed'; }
}

function fakeCanvas() {
  const canvas = { width: 0, height: 0, drawn: 0, getContext: () => ({ drawImage: () => { canvas.drawn += 1; } }), toBlob: cb => cb(new Blob(['jpeg'], { type: 'image/jpeg' })) };
  return canvas;
}

test('video frame types are recognised by content type', () => {
  assert.equal(isVideoFrameType('video/h264'), true);
  assert.equal(isVideoFrameType('video/H265; codecs=hev1'), true);
  assert.equal(isVideoFrameType('image/jpeg'), false);
  assert.equal(isVideoFrameType(''), false);
});

test('the codec comes from the report first and the content type second', () => {
  assert.equal(videoCodecOf('video/h264', { codec: 'hevc' }), 'hev1.1.6.L93.B0');
  assert.equal(videoCodecOf('video/h264', {}), 'avc1.42E01E');
  assert.equal(videoCodecOf('video/h265', {}), 'hev1.1.6.L93.B0');
  assert.equal(videoCodecOf('text/plain', {}), '');
});

test('a runtime without EncodedVideoChunk reports no decodable codec', async () => {
  const saved = globalThis.EncodedVideoChunk;
  delete globalThis.EncodedVideoChunk;
  try {
    const decoder = new RemoteDesktopVideoDecoder({ VideoDecoderImpl: FakeVideoDecoder, canvasFactory: fakeCanvas });
    assert.equal(await decoder.decode(new Uint8Array([1]), { codec: 'avc1.42E01E', keyframe: true }), null);
    assert.equal(decoder.reason, 'client_cannot_decode');
  } finally { globalThis.EncodedVideoChunk = saved; }
});

test('no VideoDecoder in the runtime advertises no decoders', () => {
  const saved = globalThis.VideoDecoder;
  delete globalThis.VideoDecoder;
  try { assert.deepEqual(supportedVideoDecoders(), []); } finally { if (saved) globalThis.VideoDecoder = saved; }
});

test('a keyframe decodes into a jpeg blob and reuses one decoder per codec', async () => {
  FakeVideoDecoder.instances = [];
  const canvas = fakeCanvas();
  const decoder = new RemoteDesktopVideoDecoder({ VideoDecoderImpl: FakeVideoDecoder, canvasFactory: () => canvas });
  const blob = await decoder.decode(new Uint8Array([1, 2, 3]), { codec: 'avc1.42E01E', keyframe: true });
  assert.equal(blob.type, 'image/jpeg');
  assert.equal(canvas.width, 64);
  assert.equal(FakeVideoDecoder.instances.length, 1);
  assert.equal(FakeVideoDecoder.instances[0].config.avc.format, 'annexb');
  await decoder.decode(new Uint8Array([4]), { codec: 'avc1.42E01E' });
  assert.equal(FakeVideoDecoder.instances.length, 1);
  assert.equal(FakeVideoDecoder.instances[0].chunk.type, 'delta');
});

test('a delta frame before any keyframe is refused with a reason', async () => {
  FakeVideoDecoder.instances = [];
  const decoder = new RemoteDesktopVideoDecoder({ VideoDecoderImpl: FakeVideoDecoder, canvasFactory: fakeCanvas });
  const blob = await decoder.decode(new Uint8Array([9]), { codec: 'avc1.42E01E' });
  assert.equal(blob, null);
  assert.equal(decoder.reason, 'awaiting_keyframe');
  assert.equal(FakeVideoDecoder.instances.length, 0);
});

test('a decoder error and an undecodable payload both come back as null', async () => {
  FakeVideoDecoder.instances = [];
  const decoder = new RemoteDesktopVideoDecoder({ VideoDecoderImpl: FakeVideoDecoder, canvasFactory: fakeCanvas });
  const first = decoder.decode(new Uint8Array([1]), { codec: 'avc1.42E01E', keyframe: true });
  FakeVideoDecoder.instances[0].fail = true;
  assert.equal(await first, null);
  assert.equal(decoder.reason, 'decode_failed');
  const empty = await new RemoteDesktopVideoDecoder({ VideoDecoderImpl: FakeVideoDecoder, canvasFactory: fakeCanvas }).decode(new Uint8Array(0), { codec: 'avc1.42E01E', keyframe: true });
  assert.equal(empty, null);
});

test('a decoder that never answers times out instead of hanging the frame', async () => {
  class Silent { constructor() {} configure() {} decode() {} close() {} }
  const decoder = new RemoteDesktopVideoDecoder({ VideoDecoderImpl: Silent, canvasFactory: fakeCanvas, timeoutMs: 20 });
  assert.equal(await decoder.decode(new Uint8Array([1]), { codec: 'avc1.42E01E', keyframe: true }), null);
  assert.equal(decoder.reason, 'decode_timeout');
});

test('a video response decodes to a blob and keeps the granted engine', async () => {
  const decoder = { decode: async () => new Blob(['jpeg'], { type: 'image/jpeg' }) };
  const meta = { frame_id: 'f1', view_revision: 'r1', width: 64, height: 32, age_ms: 5, engine: 'gpu_video', keyframe: true };
  const out = await decodeVideoFrame({ contentType: 'video/h264', bytes: new Uint8Array([1, 2]), meta, decoder });
  assert.equal(out.blob.type, 'image/jpeg');
  assert.equal(out.meta.engine, 'gpu_video');
});

test('an undecodable video response degrades to tiles with a reason', async () => {
  const meta = { frame_id: 'f1', view_revision: 'r1', width: 64, height: 32, age_ms: 5, engine: 'gpu_video' };
  const missing = await decodeVideoFrame({ contentType: 'video/h264', bytes: new Uint8Array([1]), meta, decoder: null });
  assert.equal(missing.blob, null);
  assert.equal(missing.meta.engine, 'turbo_tiles');
  assert.equal(missing.meta.video_fallback, 'client_cannot_decode');
  const refused = await decodeVideoFrame({ contentType: 'video/h264', bytes: new Uint8Array([1]), meta, decoder: { decode: async () => null, reason: 'decode_failed' } });
  assert.equal(refused.meta.video_fallback, 'decode_failed');
  assert.equal(await decodeVideoFrame({ contentType: 'image/jpeg', bytes: new Uint8Array([1]), meta, decoder: null }), null);
});
