import { createBrowserUuid } from '../../browserId.js';

const DEVICE_KEY = 'workbench.draft-device.v1';
const identities = new WeakMap();
const unavailableStorage = {};
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);

function identityState() {
  let storage;
  try { storage = globalThis.localStorage; } catch { /* local editing remains available */ }
  storage ||= unavailableStorage;
  if (identities.has(storage)) return identities.get(storage);
  const state = { storage, id: 'device-' + createBrowserUuid(), persisted: false, ready: null };
  // Publish the provisional identity before a possibly reentrant storage read.
  identities.set(storage, state);
  try {
    const saved = storage.getItem?.(DEVICE_KEY);
    if (validId(saved)) { state.id = saved; state.persisted = true; }
  } catch { /* Coordinated initialization reports unavailable storage. */ }
  return state;
}

export const draftDeviceId = () => identityState().id;

function persistIdentity(state, id) {
  state.id = id;
  state.persisted = true;
  try { state.storage.setItem?.(DEVICE_KEY, id); } catch { /* IndexedDB remains authoritative. */ }
  return id;
}

function initializeInDatabase(state, factory) {
  return new Promise((resolve, reject) => {
    let database, settled = false;
    const finish = (error, id) => {
      if (settled) return;
      settled = true; clearTimeout(timer); database?.close();
      if (error) reject(error); else resolve(persistIdentity(state, id));
    };
    const timer = setTimeout(() => finish(new Error('draft_device_initialization_timeout')), 5000);
    let opening;
    try { opening = factory.open('hashi-workbench-draft-device-v1', 1); }
    catch (error) { finish(error); return; }
    opening.onupgradeneeded = () => {
      if (!opening.result.objectStoreNames.contains('identity')) opening.result.createObjectStore('identity');
    };
    opening.onerror = () => finish(opening.error || new Error('draft_device_storage_unavailable'));
    opening.onsuccess = () => {
      database = opening.result;
      if (settled) { database.close(); return; }
      const transaction = database.transaction('identity', 'readwrite');
      const store = transaction.objectStore('identity');
      const reading = store.get('id');
      let id;
      reading.onsuccess = () => {
        id = reading.result;
        if (id !== undefined && !validId(id)) { transaction.abort(); return; }
        if (!id) {
          let legacy;
          try { legacy = state.storage.getItem?.(DEVICE_KEY); } catch { /* no legacy identity */ }
          id = validId(legacy) ? legacy : state.id;
          store.put(id, 'id');
        }
      };
      transaction.oncomplete = () => finish(null, id);
      transaction.onabort = transaction.onerror = () => finish(transaction.error || new Error('draft_device_storage_unavailable'));
    };
  });
}

export function ensureDraftDeviceId() {
  const state = identityState();
  if (state.ready) return state.ready;
  const factory = globalThis.indexedDB || globalThis.window?.indexedDB;
  const locks = globalThis.navigator?.locks || globalThis.window?.navigator?.locks;
  let result;
  if (factory?.open) {
    result = initializeInDatabase(state, factory);
  } else if (locks?.request) {
    result = locks.request('workbench.draft-device.v1', () => {
      const saved = state.storage.getItem?.(DEVICE_KEY);
      const id = validId(saved) ? saved : state.id;
      if (!state.storage.setItem) throw new Error('draft_device_storage_unavailable');
      state.storage.setItem(DEVICE_KEY, id);
      return persistIdentity(state, id);
    });
  } else if (state.persisted) {
    result = Promise.resolve(state.id);
  } else if (typeof globalThis.window === 'undefined' && state.storage !== unavailableStorage) {
    // Native non-browser consumers have one JS realm; no cross-document race.
    const saved = state.storage.getItem?.(DEVICE_KEY);
    result = Promise.resolve(persistIdentity(state, validId(saved) ? saved : state.id));
  } else {
    result = Promise.reject(new Error('draft_device_storage_unavailable'));
  }
  state.ready = Promise.resolve(result).catch(error => {
    state.ready = null;
    if (state.persisted) return state.id;
    throw error;
  });
  return state.ready;
}
