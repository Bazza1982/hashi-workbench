import assert from 'node:assert/strict';
import test from 'node:test';

import {
  readNamespacedStorageValue,
  removeNamespacedStorageValues,
  writeNamespacedStorageValue,
} from './namespacedStorage.js';

function storageFixture(entries) {
  const values = new Map(entries);
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    values,
  };
}

test('storage migration adopts the same preference from an earlier namespace once', () => {
  const storage = storageFixture([['former.workbench.activeCanvasId', 'canvas-7']]);
  assert.equal(readNamespacedStorageValue(storage, 'hashi.workbench.activeCanvasId'), 'canvas-7');
  assert.equal(storage.values.get('hashi.workbench.activeCanvasId'), 'canvas-7');
  assert.equal(storage.values.has('former.workbench.activeCanvasId'), false);
});

test('storage migration prefers current state and can clear all matching namespaces', () => {
  const storage = storageFixture([
    ['former.workbench.minatoProject', 'old'],
    ['hashi.workbench.minatoProject', 'current'],
  ]);
  assert.equal(readNamespacedStorageValue(storage, 'hashi.workbench.minatoProject'), 'current');
  removeNamespacedStorageValues(storage, 'hashi.workbench.minatoProject');
  assert.equal(storage.values.size, 0);
});

test('canonical writes retire earlier namespace keys', () => {
  const storage = storageFixture([['former.workbench.canvasHygieneStrict', '0']]);
  writeNamespacedStorageValue(storage, 'hashi.workbench.canvasHygieneStrict', '1');
  assert.equal(storage.values.get('hashi.workbench.canvasHygieneStrict'), '1');
  assert.equal(storage.values.has('former.workbench.canvasHygieneStrict'), false);
});
