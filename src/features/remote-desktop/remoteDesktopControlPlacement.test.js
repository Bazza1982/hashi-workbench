import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearControlPlacement, controlPanelOffset, controlPoint, controlPosition,
  defaultControlPlacement, desktopControlPlacementKey, readControlPlacement,
  snapControlPosition, writeControlPlacement,
} from './remoteDesktopControlPlacement.js';

const storage = () => {
  const map = new Map();
  return {
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    raw: map,
  };
};

test('control placement is isolated per connection, host and interactive session', () => {
  const first = desktopControlPlacementKey('pc-1', 'scope-a',
    { instance_id: 'i1', physical_host_id: 'host-a', interactive_session_id: 's1' });
  const second = desktopControlPlacementKey('pc-1', 'scope-a',
    { instance_id: 'i1', physical_host_id: 'host-b', interactive_session_id: 's1' });
  const third = desktopControlPlacementKey('pc-2', 'scope-a',
    { instance_id: 'i1', physical_host_id: 'host-a', interactive_session_id: 's1' });
  assert.notEqual(first, second);
  assert.notEqual(first, third);
  assert.equal(desktopControlPlacementKey('pc-1', 'scope-a',
    { instance_id: 'i1', device_id: 'host-a', user_session_id: 's1' }), first);
});

test('stored control placement survives a round trip and rejects bad values', () => {
  const store = storage();
  const key = desktopControlPlacementKey('pc-1');
  assert.equal(readControlPlacement(store, key), null);
  assert.equal(writeControlPlacement(store, key, { x: 0.25, y: 0.75 }), true);
  assert.deepEqual(readControlPlacement(store, key), { x: 0.25, y: 0.75 });
  assert.equal(writeControlPlacement(store, key, { x: 2, y: 0.5 }), false);
  store.setItem(key, '{bad json');
  assert.equal(readControlPlacement(store, key), null);
  store.setItem(key, JSON.stringify({ x: -0.1, y: 0.4 }));
  assert.equal(readControlPlacement(store, key), null);
  assert.equal(clearControlPlacement(store, key), true);
  assert.equal(store.getItem(key), null);
});

test('writeControlPlacement clamps and rounds, and storage failures are non-fatal', () => {
  const store = storage();
  const key = 'k';
  assert.equal(writeControlPlacement(store, key, { x: 1.4, y: -0.2 }), false);
  assert.equal(writeControlPlacement(store, key, { x: 0.123456, y: 0.987654 }), true);
  assert.deepEqual(JSON.parse(store.getItem(key)), { x: 0.1235, y: 0.9877 });
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(readControlPlacement(broken, key), null);
  assert.equal(writeControlPlacement(broken, key, { x: 0.5, y: 0.5 }), false);
  assert.equal(clearControlPlacement(broken, key), false);
});

test('default placement is bottom right and is clamped inside the viewport', () => {
  const viewport = { width: 1920, height: 1080 };
  const point = defaultControlPlacement();
  assert.deepEqual(point, { x: 1, y: 0.94 });
  const placed = controlPosition(point, viewport, 96, 34);
  assert.equal(placed.left, 1816);
  assert.ok(Math.abs(placed.top - 998.2) < 0.001);
  assert.deepEqual(controlPoint(912, 8, 96, 34, viewport), { x: 0.5, y: 0.0231 });
  assert.deepEqual(controlPosition({ x: -1, y: 2 }, viewport, 96, 34), { left: 8, top: 1038 });
  assert.deepEqual(controlPosition(point, { width: 80, height: 40 }, 96, 34),
    { left: 8, top: 8 });
});

test('snapControlPosition docks near an edge and leaves centre positions alone', () => {
  const viewport = { width: 1000, height: 800 };
  assert.deepEqual(snapControlPosition(30, 300, viewport, 100, 40, 8, 24), { left: 8, top: 300 });
  assert.deepEqual(snapControlPosition(880, 300, viewport, 100, 40, 8, 24), { left: 892, top: 300 });
  assert.deepEqual(snapControlPosition(400, 20, viewport, 100, 40, 8, 24), { left: 400, top: 8 });
  assert.deepEqual(snapControlPosition(400, 745, viewport, 100, 40, 8, 24), { left: 400, top: 752 });
  assert.deepEqual(snapControlPosition(400, 300, viewport, 100, 40, 8, 24), { left: 400, top: 300 });
});

test('a tall panel moves beside its pill instead of covering it', () => {
  const viewport = { width: 1200, height: 900 };
  const pill = { left: 200, top: 300, width: 90, height: 34 };
  const offset = controlPanelOffset(pill, { width: 440, height: 820 }, viewport);
  assert.deepEqual(offset, { left: 96, top: -292 });
  assert.ok(offset.left >= pill.width + 6, 'the panel clears the pill horizontally');
  const narrow = controlPanelOffset({ left: 180, top: 300, width: 90, height: 34 },
    { width: 440, height: 820 }, { width: 500, height: 900 });
  assert.deepEqual(narrow, { left: -172, top: -292 });
});

test('the expanded panel grows down/right, flips near the bottom/right and always fits', () => {
  const viewport = { width: 1200, height: 900 };
  const pill = { left: 200, top: 100, width: 90, height: 34 };
  assert.deepEqual(controlPanelOffset(pill, { width: 440, height: 220 }, viewport),
    { left: 0, top: 40 });
  const lowPill = { left: 200, top: 820, width: 90, height: 34 };
  assert.deepEqual(controlPanelOffset(lowPill, { width: 440, height: 220 }, viewport),
    { left: 0, top: -226 });
  const rightPill = { left: 1100, top: 100, width: 90, height: 34 };
  assert.deepEqual(controlPanelOffset(rightPill, { width: 440, height: 220 }, viewport),
    { left: -350, top: 40 });
  const tiny = controlPanelOffset({ left: 20, top: 20, width: 90, height: 34 },
    { width: 1184, height: 884 }, { width: 1200, height: 900 });
  assert.ok(tiny.left >= 8 - 20 && tiny.top >= 8 - 20);
  assert.deepEqual(controlPanelOffset({ left: 20, top: 20, width: 90, height: 34 },
    { width: 1184, height: 884 }, { width: 1200, height: 900 }), { left: -12, top: -12 });
});
