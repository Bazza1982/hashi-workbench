import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.VideoDecoder = class {
  static async isConfigSupported({ codec }) { return { supported: codec.startsWith('hev1.') }; }
};
const { RemoteDesktopClient } = await import('./remoteDesktopClient.js');

test('GPU video requires both an explicit backend grant and a browser decoder', async () => {
  const client = new RemoteDesktopClient(async () => ({}), () => {}, { engineStorage: {} });
  client.probeTurboTier = async () => true;
  client.state.session = { session_id: 'session-a' };
  await client.refreshEngineSupport();
  assert.deepEqual(client.engineSupport, { turboTiles: true, gpuVideo: false });

  client.state.session = { session_id: 'session-b', engine_modes: ['classic', 'turbo_tiles', 'gpu_video'] };
  await client.refreshEngineSupport();
  assert.deepEqual(client.engineSupport, { turboTiles: true, gpuVideo: true });
});

test('an HEVC-only browser cannot choose GPU video for the local H.264 worker', async () => {
  const client = new RemoteDesktopClient(async () => ({}), () => {}, { local: true, engineStorage: {} });
  client.state.session = { session_id: 'local', engine_modes: ['classic', 'turbo_tiles', 'gpu_video'] };
  await client.refreshEngineSupport();
  assert.deepEqual(client.engineSupport, { turboTiles: true, gpuVideo: false });
  assert.equal(client.setEngine('gpu_video'), 'classic');
});
