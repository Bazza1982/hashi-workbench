import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ScopedEpochCache,
  scopedEpochKey,
  scopedEpochTarget,
} from './scoped_epoch_cache.js';

function target(connectionId, epoch, overrides = {}) {
  return scopedEpochTarget({
    mode: 'remote-gateway',
    connectionId,
    endpoint: `https://${connectionId}.example`,
    authorizationNamespace: `auth-${connectionId}`,
    instanceId: `instance-${connectionId}`,
    schemaGeneration: 1,
    epoch,
    ...overrides,
  });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('scoped cache keys include endpoint, authorization, instance, schema, and epoch', () => {
  const baseline = target('a', 1);
  for (const changed of [
    target('b', 1),
    target('a', 1, { endpoint: 'https://replacement.example' }),
    target('a', 1, { authorizationNamespace: 'new-token' }),
    target('a', 1, { instanceId: 'replacement-instance' }),
    target('a', 1, { schemaGeneration: 2 }),
    target('a', 2),
  ]) assert.notEqual(scopedEpochKey(baseline), scopedEpochKey(changed));
});

test('late A completion cannot replace B or a later A epoch', async () => {
  const cache = new ScopedEpochCache({ ttlMs: 60_000 });
  const firstA = target('a', 1);
  const b = target('b', 2);
  const currentA = target('a', 3);
  const held = deferred();

  const staleRead = cache.get(firstA, () => held.promise);
  assert.equal(await cache.get(b, async () => ({ source: 'B' })).then(value => value.source), 'B');
  assert.equal(await cache.get(currentA, async () => ({ source: 'A-new' })).then(value => value.source), 'A-new');
  held.resolve({ source: 'A-old' });
  assert.equal((await staleRead).source, 'A-old');

  assert.equal((await cache.get(b, async () => ({ source: 'wrong' }))).source, 'B');
  assert.equal((await cache.get(currentA, async () => ({ source: 'wrong' }))).source, 'A-new');
});

test('same-scope reads deduplicate and failed reads remain retryable', async () => {
  const cache = new ScopedEpochCache({ ttlMs: 60_000 });
  const current = target('a', 1);
  const held = deferred();
  let loads = 0;
  const loader = async () => { loads += 1; return held.promise; };
  const first = cache.get(current, loader);
  const second = cache.get(current, loader);
  held.resolve({ value: 1 });
  assert.deepEqual(await Promise.all([first, second]), [{ value: 1 }, { value: 1 }]);
  assert.equal(loads, 1);

  const failed = target('a', 2);
  await assert.rejects(cache.get(failed, async () => { throw new Error('offline'); }), /offline/u);
  assert.deepEqual(await cache.get(failed, async () => ({ value: 2 })), { value: 2 });
});

test('TTL starts after success and an invalidation never promotes an old epoch', async () => {
  let now = 1_000;
  const cache = new ScopedEpochCache({ ttlMs: 50, now: () => now });
  const old = target('a', 1);
  const held = deferred();
  const request = cache.get(old, () => held.promise);
  now = 5_000;
  cache.clear();
  held.resolve({ value: 'old' });
  await request;

  const current = target('a', 2);
  let loads = 0;
  const load = async () => ({ value: ++loads });
  assert.equal((await cache.get(current, load)).value, 1);
  now = 5_049;
  assert.equal((await cache.get(current, load)).value, 1);
  now = 5_051;
  assert.equal((await cache.get(current, load)).value, 2);
});
