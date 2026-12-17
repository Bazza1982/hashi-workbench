import assert from 'node:assert/strict';
import test from 'node:test';

import { isChunkLoadError, createPreloadErrorGuard } from './staleChunkRecovery.js';

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    map,
  };
}

test('isChunkLoadError recognizes all engines\' dynamic-import failures', () => {
  assert.equal(isChunkLoadError(new Error('Failed to fetch dynamically imported module: http://x/assets/index-abc123.js')), true);
  assert.equal(isChunkLoadError(new Error('Importing a module script failed.')), true);
  assert.equal(isChunkLoadError(Object.assign(new Error('whatever'), { name: 'ChunkLoadError' })), true);
  assert.equal(isChunkLoadError(new Error('TypeError: x is not a function')), false);
  assert.equal(isChunkLoadError(null), false);
});

test('guard reloads once per build key and blocks the second failure', () => {
  const storage = fakeStorage();
  const guard = createPreloadErrorGuard({ sessionStorage: storage, buildKey: '/assets/app-v1.js' });
  const error = new Error('Failed to fetch dynamically imported module: /assets/old-dead.chunk.js');

  assert.equal(guard.shouldReload(error), true, 'first chunk failure reloads');
  assert.equal(guard.markReloaded(), true, 'marker write persisted');
  assert.equal(guard.shouldReload(error), false, 'repeat failure in same session never loops');

  // A new build (different asset URL) gets a fresh one-shot budget.
  const afterUpdate = createPreloadErrorGuard({ sessionStorage: storage, buildKey: '/assets/app-v2.js' });
  assert.equal(afterUpdate.shouldReload(error), true, 'new build key allows one reload');
});

test('guard ignores non-chunk errors entirely', () => {
  const storage = fakeStorage();
  const guard = createPreloadErrorGuard({ sessionStorage: storage, buildKey: 'k' });
  assert.equal(guard.shouldReload(new Error('TypeError: cannot read properties of undefined')), false);
  assert.equal(storage.map.size, 0, 'ordinary errors never consume the guard budget');
});

// PIT-10: without a durable guard marker we cannot prove we have not already
// reloaded, so fail-closed — no automatic reload when storage is hostile.
test('guard refuses auto-reload when sessionStorage is absent', () => {
  const guard = createPreloadErrorGuard({ buildKey: 'k' });
  const error = new Error('Failed to fetch dynamically imported module');
  assert.equal(guard.shouldReload(error), false, 'no storage -> no auto-reload (loop safety)');
  assert.equal(guard.markReloaded(), false);
});

test('guard refuses auto-reload when sessionStorage throws (PIT-10)', () => {
  const hostile = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  const guard = createPreloadErrorGuard({ sessionStorage: hostile, buildKey: 'k' });
  const error = new Error('Failed to fetch dynamically imported module');
  assert.equal(guard.shouldReload(error), false, 'unreadable guard -> refuse reload');
  assert.doesNotThrow(() => assert.equal(guard.markReloaded(), false), 'unwritable marker reports false');
});

test('guard refuses auto-reload when only the marker write throws', () => {
  const writeBlocked = {
    getItem: () => null,
    setItem() { throw new Error('quota'); },
  };
  const guard = createPreloadErrorGuard({ sessionStorage: writeBlocked, buildKey: 'k' });
  const error = new Error('ChunkLoadError');
  // shouldReload may pass (read works), but the durable marker cannot be
  // written, so markReloaded must report false and the caller skips reload.
  assert.equal(guard.markReloaded(), false, 'unwritable guard marker -> no reload');
});
