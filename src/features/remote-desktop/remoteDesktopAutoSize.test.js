import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteDesktopClient } from './remoteDesktopClient.js';

const stub = () => new RemoteDesktopClient(async () => ({}), () => {}, { local: true });

test('a local client asks for the sharpest picture the window can use by default', () => {
  const saved = { w: globalThis.innerWidth, h: globalThis.innerHeight, d: globalThis.devicePixelRatio };
  try {
    globalThis.innerWidth = 1280; globalThis.innerHeight = 720; globalThis.devicePixelRatio = 1;
    const client = stub();
    // Auto is the shipped default: the first frame already carries a ceiling.
    assert.equal(client.maxSizeMode, 'auto');
    assert.deepEqual(client.maxSizeOptions(), { max_width: 1280, max_height: 720 });
    // A HiDPI window captures twice the pixels across; asking for CSS width
    // alone would hand back a picture half that size and stretch it.
    globalThis.devicePixelRatio = 2;
    assert.deepEqual(client.maxSizeOptions(), { max_width: 2560, max_height: 1440 });
    // The native capture stops at 4K, so a huge window is clamped there.
    globalThis.innerWidth = 5120; globalThis.innerHeight = 2880;
    assert.deepEqual(client.maxSizeOptions(), { max_width: 3840, max_height: 2160 });
    client.dispose();
  } finally {
    globalThis.innerWidth = saved.w; globalThis.innerHeight = saved.h; globalThis.devicePixelRatio = saved.d;
  }
});

test('a remote binding never receives a picture cap', () => {
  const client = new RemoteDesktopClient(async () => ({}), () => {}, { local: false });
  assert.equal(client.maxSizeMode, null);
  assert.deepEqual(client.maxSizeOptions(), {});
  client.dispose();
});

test('a window resize asks the capture again, and only while Auto is chosen', async () => {
  const client = stub();
  let asked = 0;
  client.refreshSizeCap = () => { asked += 1; };
  client.onViewportResize();
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.equal(asked, 1);
  client.maxSizeMode = 'hd';
  client.onViewportResize();
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.equal(asked, 1);
  client.dispose();
});
