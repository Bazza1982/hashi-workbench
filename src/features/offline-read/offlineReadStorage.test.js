import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { createOfflineReadStorage } from './offlineReadStorage.js';
import { OFFLINE_READ_DB, OFFLINE_READ_STORE, OFFLINE_READ_MAX_AGE_MS, OFFLINE_READ_MAX_BYTES } from './offlineReadPolicy.js';

function row(scope, extra = {}) {
  return { scope, refreshedAt: Date.now(), lastAccessedAt: Date.now(), byteEstimate: 20,
    messages: [{ text: 'Previously read conversation' }], ...extra };
}

test('offline pruning never removes a snapshot refreshed concurrently by another writer', async () => {
  const indexedDB = new IDBFactory();
  let sharedConnection = null;
  const originalOpen = indexedDB.open.bind(indexedDB);
  indexedDB.open = (...args) => {
    const req = originalOpen(...args);
    req.addEventListener('success', () => {
      if (!sharedConnection) sharedConnection = req.result;
    });
    return req;
  };
  const storage = createOfflineReadStorage({ indexedDB });
  await storage.put(row('conversation'));
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open(OFFLINE_READ_DB, 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_READ_STORE, 'readwrite');
    tx.objectStore(OFFLINE_READ_STORE).put(row('conversation', { refreshedAt: Date.now() - OFFLINE_READ_MAX_AGE_MS - 1000 }));
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
  db.close();
  let replacement;
  let scheduled = false;
  const originalTransaction = sharedConnection.transaction.bind(sharedConnection);
  sharedConnection.transaction = (...args) => {
    const tx = originalTransaction(...args);
    if (!scheduled) {
      scheduled = true;
      replacement = storage.put(row('conversation'));
    }
    return tx;
  };
  await storage.prune();
  await replacement;
  assert.equal((await storage.load('conversation'))?.messages[0].text, 'Previously read conversation');
});

test('offline cache retains readable messages, prunes least recent/expired rows, and clears all data', async () => {
  const storage = createOfflineReadStorage({ indexedDB: new IDBFactory() });
  await storage.put(row('old', { lastAccessedAt: 1, byteEstimate: OFFLINE_READ_MAX_BYTES }));
  await storage.put(row('recent'));
  assert.deepEqual((await storage.list()).map((item) => item.scope), ['recent']);
  assert.equal((await storage.load('recent')).messages[0].text, 'Previously read conversation');
  await storage.prune(Date.now() + OFFLINE_READ_MAX_AGE_MS + 1000);
  assert.deepEqual(await storage.list(), []);
  await storage.put(row('again'));
  await storage.clear();
  assert.deepEqual(await storage.list(), []);
});

test('batched snapshots use one transaction and failed batches cannot leave partial writes', async () => {
  const indexedDB = new IDBFactory();
  const open = indexedDB.open.bind(indexedDB);
  let opens = 0;
  indexedDB.open = (...args) => { opens += 1; return open(...args); };
  const storage = createOfflineReadStorage({ indexedDB });
  await storage.putMany(Array.from({ length: 20 }, (_, index) => row(`agent-${index}`)));
  assert.equal(opens, 1, 'one prune per batch, not one whole-cache scan per agent');
  await assert.rejects(storage.putMany([row('partial'), row('invalid', { uncloneable: () => {} })]));
  assert.equal((await storage.list()).length, 20);
  assert.equal(await storage.load('partial'), null);
  await storage.clear();
  assert.deepEqual(await storage.list(), []);
});

test('optional batch receipt reports only rows that survive the same transaction prune', async () => {
  const storage = createOfflineReadStorage({ indexedDB: new IDBFactory() });
  const kept = row('kept', { byteEstimate: 20, lastAccessedAt: 20 });
  assert.deepEqual(await storage.putMany([kept]), [kept], 'default return contract remains compatible');

  const expired = row('expired', {
    refreshedAt: Date.now() - OFFLINE_READ_MAX_AGE_MS - 1,
    lastAccessedAt: 1,
  });
  const receipt = await storage.putMany([expired], { returnChanges: true });
  assert.deepEqual(receipt.committed, []);
  assert.deepEqual(receipt.removedScopes, ['expired']);
  assert.equal(await storage.load('expired'), null);
});

test('failed receipt transaction never reports or persists a partial commit', async () => {
  const storage = createOfflineReadStorage({ indexedDB: new IDBFactory() });
  await assert.rejects(storage.putMany([
    row('partial-receipt'),
    row('invalid-receipt', { uncloneable: () => {} }),
  ], { returnChanges: true }));
  assert.deepEqual(await storage.list(), []);
});
