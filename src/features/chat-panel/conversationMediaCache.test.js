import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { conversationMediaKey, createConversationMediaCache } from './conversationMediaCache.js';
import { clearConversationMediaStorage, createConversationMediaStorage, mediaPersistenceEpoch } from './conversationMediaStorage.js';

const source = '/api/transcript/a/attachments/message/image';
const keyFor = (namespace = 'account:connection:endpoint:authorization', agent = 'a', session = 's', generation = 1) => (
  conversationMediaKey(namespace, agent, session, generation, source)
);
const image = () => new Blob(['synthetic image fixture'], { type: 'image/png' });
function harness(options = {}) {
  const requests = [];
  const revoked = [];
  let urls = 0;
  const cache = createConversationMediaCache({
    fetcher: async (url, init) => { requests.push({ url, init }); return new Response(image()); },
    createUrl: () => `blob:fixture-${++urls}`, revokeUrl: url => revoked.push(url),
    ...options,
  });
  return { cache, requests, revoked };
}

test('preview, viewer and a revisited conversation share one authenticated image fetch', async () => {
  let storageReads = 0;
  const { cache, requests, revoked } = harness({ storage: {
    get: async () => { storageReads += 1; return null; }, put: async () => assert.fail('persistence is opt-in'),
  } });
  const [preview, viewer] = await Promise.all([cache.acquire(keyFor(), source), cache.acquire(keyFor(), source)]);
  assert.equal(preview.src, viewer.src);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.credentials, 'same-origin');
  assert.equal(requests[0].init.cache, 'no-store');
  preview.release(); viewer.release();
  const revisited = await cache.acquire(keyFor(), source);
  assert.equal(revisited.src, preview.src);
  assert.equal(requests.length, 1);
  assert.equal(storageReads, 0);
  revisited.release(); cache.dispose();
  assert.deepEqual(revoked, [preview.src]);
});

test('offline media survives a new app instance and is isolated by account connection agent session and generation', async () => {
  const storage = createConversationMediaStorage({ indexedDB: new IDBFactory() });
  const writes = [];
  const writer = harness({ persistent: true, storage: {
    get: key => storage.get(key),
    put: (...args) => { const write = storage.put(...args); writes.push(write); return write; },
  } });
  const lease = await writer.cache.acquire(keyFor(), source);
  lease.release();
  await Promise.all(writes);
  writer.cache.dispose();
  const reader = harness({ persistent: true, storage });
  const restored = await reader.cache.acquire(keyFor(), source, { offline: true });
  assert.ok(restored?.src);
  for (const foreign of [keyFor('other-account'), keyFor('other-connection'), keyFor('other-endpoint'),
    keyFor('other-authorization'), keyFor(undefined, 'b'), keyFor(undefined, undefined, 'new-session'),
    keyFor(undefined, undefined, undefined, 2)]) {
    assert.equal(await reader.cache.acquire(foreign, source, { offline: true }), null);
  }
  assert.equal(reader.requests.length, 0);
  restored.release(); reader.cache.dispose();
  await clearConversationMediaStorage(storage);
  assert.equal(await storage.get(keyFor()), null);
});

test('LRU eviction releases Blob URLs, while a displayed image remains usable', async () => {
  const { cache, revoked } = harness({ maxEntries: 1 });
  const active = await cache.acquire(keyFor(), source);
  const other = await cache.acquire(keyFor(undefined, 'b'), source);
  assert.equal(revoked.length, 0);
  other.release();
  assert.deepEqual(revoked, [other.src]);
  active.release();
  assert.equal(cache.peek(keyFor()), active.src);
  cache.dispose();
  assert.deepEqual(revoked, [other.src, active.src]);
});

test('IndexedDB LRU, byte and age limits prune media without exposing another key', async () => {
  let now = 10;
  const environment = { indexedDB: new IDBFactory() };
  const storage = createConversationMediaStorage(environment, { maxBytes: 50, maxEntries: 2, maxAge: 100, now: () => now });
  await storage.put('one', image()); now += 1;
  await storage.put('two', image()); now += 1;
  await storage.get('one'); now += 1;
  await storage.put('three', image());
  assert.equal(await storage.get('two'), null);
  assert.ok(await storage.get('one'));
  assert.ok(await storage.get('three'));
  now = 200;
  assert.equal(await storage.get('one'), null);
  await storage.put('oversized', new Blob(['x'.repeat(51)], { type: 'image/png' }));
  assert.equal(await storage.get('oversized'), null);
});

test('clearing offline data cannot be undone by an in-flight image download', async () => {
  const storage = createConversationMediaStorage({ indexedDB: new IDBFactory() });
  let finish;
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const { cache } = harness({ persistent: true, storage, fetcher: async () => {
    started();
    return new Promise(resolve => { finish = resolve; });
  } });
  const request = cache.acquire(keyFor(), source);
  await ready;
  await clearConversationMediaStorage(storage);
  finish(new Response(image()));
  const lease = await request;
  assert.ok(lease.src, 'the current in-memory view remains usable');
  assert.equal(await storage.get(keyFor()), null);
  const staleEpoch = mediaPersistenceEpoch() - 1;
  await storage.put('stale-write', image(), staleEpoch);
  assert.equal(await storage.get('stale-write'), null);
  lease.release(); cache.dispose();
});

test('storage failure falls back to memory; disabling persistence and connection departure reject late writes', async () => {
  let writes = 0;
  let finish;
  const { cache } = harness({ persistent: true, storage: {
    get: async () => { throw new Error('storage denied'); },
    put: async () => { writes += 1; },
  }, fetcher: async () => new Promise(resolve => { finish = resolve; }) });
  const request = cache.acquire(keyFor(), source);
  await new Promise(resolve => setImmediate(resolve));
  cache.setPersistent(false);
  finish(new Response(image()));
  const lease = await request;
  assert.ok(lease?.src);
  assert.equal(writes, 0);
  lease.release(); cache.dispose();
  assert.equal(await cache.acquire(keyFor(), source), null);
  const disposed = harness({ fetcher: async () => new Promise(resolve => { finish = resolve; }) });
  const late = disposed.cache.acquire(keyFor(), source);
  disposed.cache.dispose();
  finish(new Response(image()));
  assert.equal(await late, null);
  assert.equal(disposed.cache.peek(keyFor()), '');
});

test('unavailable image storage fails instead of reporting a completed clear or write', async () => {
  const storage = createConversationMediaStorage({});
  await assert.rejects(storage.put('image', image()), /media_cache_unavailable/);
  await assert.rejects(storage.clear(), /media_cache_unavailable/);
});

test('failed offline image write is reported and the same image can retry on reuse', async () => {
  const observations = [];
  let fail = true;
  const storage = {
    get: async () => null,
    put: async () => { if (fail) throw new Error('image_quota'); return true; },
  };
  const { cache } = harness({
    persistent: true, storage,
    onStorageError: (operation, error) => observations.push([operation, error?.message || null]),
  });
  const first = await cache.acquire(keyFor(), source);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(observations.at(-1), ['media_write', 'image_quota']);
  fail = false;
  const second = await cache.acquire(keyFor(), source);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(observations.at(-1), ['media_write', null]);
  first.release(); second.release(); cache.dispose();
});

test('an error page is never retained or presented as a cached image', async () => {
  const { cache } = harness({ fetcher: async () => new Response('login required', { headers: { 'content-type': 'text/html' } }) });
  assert.equal(await cache.acquire(keyFor(), source), null);
  assert.equal(cache.peek(keyFor()), '');
  cache.dispose();
});
