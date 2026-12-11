import assert from 'node:assert/strict';
import test from 'node:test';

import { ENGINE_GPU_VIDEO,
  ENGINE_CLASSIC,
  ENGINE_TURBO_TILES,
  availableEngines,
  createFrameMetrics,
  engineTiers,
  hudText,
  normalizeEngine,
} from './remoteDesktopEngine.js';

test('a backend without the turbo field offers classic only', () => {
  assert.deepEqual(availableEngines({}), [ENGINE_CLASSIC]);
  assert.deepEqual(availableEngines({ turboTiles: false }), [ENGINE_CLASSIC]);
  assert.equal(normalizeEngine(ENGINE_TURBO_TILES, {}), ENGINE_CLASSIC);
});

test('a turbo-capable backend offers the real tiers and keeps the placeholders inert', () => {
  assert.deepEqual(availableEngines({ turboTiles: true }), [ENGINE_CLASSIC, ENGINE_TURBO_TILES]);
  assert.equal(normalizeEngine(ENGINE_TURBO_TILES, { turboTiles: true }), ENGINE_TURBO_TILES);
  const tiers = engineTiers({ turboTiles: true });
  assert.equal(tiers.length, 5);
  // The GPU tier is offered only when the browser proved a decoder for it.
  assert.equal(availableEngines({ gpuVideo: true }).includes('gpu_video'), true);
  assert.equal(ENGINE_GPU_VIDEO, 'gpu_video');
  assert.deepEqual(tiers.filter(tier => tier.available).map(tier => tier.id),
    [ENGINE_CLASSIC, ENGINE_TURBO_TILES]);
  // Reserved tiers stay listed but can never be selected.
  assert.deepEqual(tiers.filter(tier => tier.reserved).map(tier => tier.reserved), [2, 3]);
  for (const tier of tiers.filter(row => row.reserved)) assert.equal(tier.available, false);
});

test('an unknown engine falls back to classic instead of leaving the viewer dark', () => {
  assert.equal(normalizeEngine('tier2', { turboTiles: true }), ENGINE_CLASSIC);
  assert.equal(normalizeEngine(undefined, { turboTiles: true }), ENGINE_CLASSIC);
  assert.equal(normalizeEngine('nonsense', {}), ENGINE_CLASSIC);
});

test('metrics report rate, latency and bytes over the sliding window', () => {
  const metrics = createFrameMetrics({ windowMs: 1000 });
  assert.deepEqual(metrics.snapshot(), { fps: 0, latencyMs: 0, kbps: 0, encoding: '' });
  metrics.observe({ at: 0, bytes: 10240, latencyMs: 40, encoding: 'keyframe' });
  // A single sample has no rate yet but still has a latency.
  assert.equal(metrics.snapshot().fps, 0);
  assert.equal(metrics.snapshot().latencyMs, 40);
  for (let i = 1; i <= 10; i += 1) {
    metrics.observe({ at: i * 100, bytes: 10240, latencyMs: 30 + i, encoding: 'tiles' });
  }
  const snapshot = metrics.snapshot();
  assert.equal(snapshot.fps, 10);
  assert.equal(snapshot.latencyMs, 40);
  // 11 samples of 10 KiB over 1000 ms.
  assert.equal(snapshot.kbps, 110);
  assert.equal(snapshot.encoding, 'tiles');
});

test('metrics forget samples that left the window so an idle screen reports 0', () => {
  const metrics = createFrameMetrics({ windowMs: 500 });
  metrics.observe({ at: 0, bytes: 4096, latencyMs: 20, encoding: 'keyframe' });
  metrics.observe({ at: 4000, bytes: 4096, latencyMs: 20, encoding: 'unchanged' });
  const snapshot = metrics.snapshot();
  assert.equal(snapshot.fps, 0);
  assert.equal(snapshot.encoding, 'unchanged');
  // The earlier sample left the window, so there is no rate to report.
  assert.equal(snapshot.kbps, 0);
});

test('the hud line carries units only so it needs no translation', () => {
  assert.equal(hudText({ fps: 9.94, latencyMs: 42.6, kbps: 812.4 }), '9.9 FPS · 43 ms · 812 KB/s');
  assert.equal(hudText({}), '0.0 FPS · 0 ms · 0 KB/s');
});

test('static receipts never raise the rate and an idle window drains to zero', () => {
  const metrics = createFrameMetrics({ windowMs: 1000 });
  metrics.observe({ at: 0, bytes: 10240, latencyMs: 40, encoding: 'keyframe' });
  metrics.observe({ at: 100, bytes: 9000, latencyMs: 40, encoding: 'tiles' });
  assert.ok(metrics.snapshot(100).fps > 0, 'two pictures inside the window make a rate');
  // A minute of `unchanged` receipts: they keep the clock moving but are not pictures,
  // so the window empties and the HUD settles at zero instead of freezing at the last rate.
  for (let at = 150; at <= 3150; at += 50) {
    metrics.observe({ at, bytes: 0, latencyMs: 25, encoding: 'unchanged', visible: false });
  }
  assert.deepEqual(metrics.snapshot(3150), { fps: 0, latencyMs: 0, kbps: 0, encoding: '' });
});
