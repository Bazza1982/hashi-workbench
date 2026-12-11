import test from 'node:test';
import assert from 'node:assert/strict';

// The GPU tier used to be unreachable from a normal session: engineSupport only
// flipped to gpuVideo after the server sent an engine message, and the server
// only sends that after a higher tier was refused. A browser that can start a
// VideoDecoder is the real entry point, so announce it with the probe.
globalThis.VideoDecoder = class {
  static async isConfigSupported() { return { supported: true }; }
};
const { RemoteDesktopClient } = await import('./remoteDesktopClient.js');

test('a browser that can start a video decoder announces the GPU tier from a normal session', async () => {
  const client = new RemoteDesktopClient(async () => ({}), () => {});
  client.probeTurboTier = async () => true;
  client.state = { ...client.state, session: { session_id: 'session-a' } };
  const result = await client.refreshEngineSupport();
  assert.equal(result, true);
  assert.equal(client.engineSupport.turboTiles, true);
  assert.equal(client.engineSupport.gpuVideo, true);
});
