import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeVideoFrame } from './remoteDesktopVideoDecoder.js';
import { RemoteDesktopClient } from './remoteDesktopClient.js';
import { RemoteDesktopStreamTransport } from './remoteDesktopStream.js';

// 2a reports the granted tier as an object ({engine, codec}), so a string-only
// check left the page claiming a GPU tier after the decode had already failed.
test('a failed decode of an object-shaped grant demotes the reported engine', async () => {
  const decoder = { reason: 'decode_failed', async decode() { return null; } };
  const payload = { contentType: 'video/h264', bytes: new Uint8Array([0, 0, 0, 1]), decoder };
  payload.meta = { frame_id: 'f1', view_revision: 'v1', width: 100, height: 50, age_ms: 10, engine: { engine: 'gpu_video', codec: 'h264' } };
  const result = await decodeVideoFrame(payload);
  assert.equal(result.blob, null);
  assert.equal(result.meta.engine, 'turbo_tiles');
  assert.equal(result.meta.video_fallback, 'decode_failed');
});

test('a string-shaped grant is demoted the same way', async () => {
  const decoder = { reason: 'not_capturable', async decode() { return null; } };
  const payload = { contentType: 'video/h264', bytes: new Uint8Array([0, 0, 0, 1]), decoder };
  payload.meta = { frame_id: 'f2', view_revision: 'v2', width: 100, height: 50, age_ms: 10, engine: 'gpu_video' };
  const result = await decodeVideoFrame(payload);
  assert.equal(result.meta.engine, 'turbo_tiles');
});

// The tier that follows a failed decode used to be a label only: the page said
// Turbo while the same socket kept asking for access units this browser cannot
// start, so the picture never came back.
test('a granted tier that fails to decode is asked for again on the same socket', async () => {
  let captured = null;
  const client = new RemoteDesktopClient({ openStream: async args => { captured = args; return () => {}; } }, () => {});
  client.state.session = { session_id: 'session-a' };
  client.engine = 'gpu_video';
  const opened = await client.startStream();
  assert.equal(opened, true);
  const asked = [];
  client.stream = { configureEngine: (engine, decoders) => asked.push([engine, decoders]) };
  captured.onEngine({ type: 'engine', engine: 'turbo_tiles', requested: 'gpu_video', fallback_reason: 'decode_failed' });
  assert.equal(client.engine, 'turbo_tiles');
  assert.deepEqual(asked, [['turbo_tiles', []]]);
});

// A frame that does not decode still has to release the server's in-flight
// budget, or the stream stalls and the frame that would restore the picture is
// never sent. Nothing is drawn, so the last good picture stays on screen.
test('a frame that does not decode is still acknowledged and never drawn', async () => {
  const sent = [];
  const drawn = [];
  const decoder = { decode: async () => null };
  const transport = new RemoteDesktopStreamTransport({ WebSocketImpl: function () {}, url: 'ws://127.0.0.1/', decoder });
  transport.config = { onFrame: frame => drawn.push(frame) };
  transport.intentional = false;
  transport.socket = { readyState: 1, send: value => sent.push(JSON.parse(value)) };
  transport.consumeFrame({ sequence: 7, payload_length: 5 }, null);
  for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(drawn, []);
  assert.deepEqual(sent, [{ type: 'ack', sequence: 7 }]);
});

// 2a answers a GPU request on Turbo (HTTP 200, whole frames) when the source has
// no hardware encoder and names that tier in the frame meta. A selection that
// ignored the answer kept asking for a stream the source could not produce.
test('an object-shaped fallback changes the effective tier and reconfigures the existing stream once', async () => {
  const client = new RemoteDesktopClient({ openStream: async () => () => {} }, () => {});
  const requested = [];
  client.stream = { configureEngine: engine => requested.push(engine) };
  client.engine = 'gpu_video';
  const meta = { frame_id: 'f1', view_revision: 'v1', width: 100, height: 50, age_ms: 10 };
  const earlierRequest = { requested: 'turbo_tiles', engine: 'turbo_tiles' };
  await client.acceptFrame({ meta: { ...meta, engine: earlierRequest }, visible: true }, client.epoch);
  assert.equal(client.state.engine, 'gpu_video');
  assert.deepEqual(requested, []);

  const fallback = {
    meta: { ...meta, engine: { requested: 'gpu_video', engine: 'turbo_tiles', fallback_reason: 'encoder_side_not_ready' } },
    visible: true,
  };
  const accepted = await client.acceptFrame(fallback, client.epoch);
  assert.equal(accepted, true);
  assert.equal(client.state.engine, 'turbo_tiles');
  assert.equal(client.state.engineNotice, true);
  assert.equal(client.state.gpuFallbackReason, 'encoder_side_not_ready');
  await client.acceptFrame(fallback, client.epoch);
  await client.acceptFrame({ meta: { ...meta, engine: earlierRequest }, visible: true }, client.epoch);
  assert.equal(client.state.gpuFallbackReason, 'encoder_side_not_ready');
  assert.deepEqual(requested, ['turbo_tiles']);
  client.setEngine('classic');
  assert.equal(client.state.gpuFallbackReason, null);
});

test('a frame without a fallback leaves the GPU selection in force', async () => {
  const other = new RemoteDesktopClient({ openStream: async () => () => {} }, () => {});
  other.engine = 'gpu_video';
  await other.acceptFrame({ meta: { frame_id: 'f2', view_revision: 'v2', width: 100, height: 50, age_ms: 10, engine: 'gpu_video' }, blob: null, visible: true }, other.epoch);
  await other.acceptFrame({ meta: { frame_id: 'f3', view_revision: 'v3', width: 100, height: 50, age_ms: 10 }, blob: null, visible: true }, other.epoch);
  assert.equal(other.engine, 'gpu_video');
  assert.equal(other.engineNotice, false);
});

test('a legacy string report also reconfigures the existing stream', async () => {
  const client = new RemoteDesktopClient({}, () => {});
  client.engine = 'gpu_video';
  const asked = [];
  client.stream = { configureEngine: engine => asked.push(engine) };
  const meta = { frame_id: 'legacy', view_revision: 'v1', width: 100, height: 50, age_ms: 10, engine: 'turbo_tiles' };
  await client.acceptFrame({ meta, visible: true }, client.epoch);
  assert.equal(client.state.engine, 'turbo_tiles');
  assert.deepEqual(asked, ['turbo_tiles']);
});

test('the picker ceiling reaches a local capture and never a remote binding', () => {
  const make = (options) => new RemoteDesktopClient(async () => ({ meta: {} }), () => {}, options);
  const local = make({ local: true, maxSizeMode: 'full' });
  // The native adapter answers 1080p now, so the top preset asks for it.
  assert.deepEqual(local.maxSizeOptions(), { max_width: 1920, max_height: 1080 });
  local.maxSizeMode = 'compact';
  assert.deepEqual(local.maxSizeOptions(), { max_width: 960, max_height: 540 });
  // A remote binding has its own contract; sending an unknown view field there
  // would be rejected by the peer.
  const remote = make({ local: false, maxSizeMode: 'full' });
  assert.deepEqual(remote.maxSizeOptions(), {}, 'a remote profile never sees the local ceiling');
  const previous = { width: globalThis.innerWidth, height: globalThis.innerHeight };
  globalThis.innerWidth = 1000;
  globalThis.innerHeight = 700;
  try {
    const auto = make({ local: true });
    auto.maxSizeMode = 'auto';
    assert.deepEqual(auto.maxSizeOptions(), { max_width: 1000, max_height: 700 });
  } finally {
    globalThis.innerWidth = previous.width;
    globalThis.innerHeight = previous.height;
  }
});
