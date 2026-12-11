import { matchesNamespacedContract } from '../../../shared/namespaced_contract.js';

const MAX_KEYS = 512;

function matchingKeys(storage, canonicalKey) {
  const length = Math.min(Number(storage?.length) || 0, MAX_KEYS);
  const keys = [];
  for (let index = 0; index < length; index += 1) {
    const key = storage?.key?.(index);
    if (key !== canonicalKey && matchesNamespacedContract(key, canonicalKey)) keys.push(key);
  }
  return keys;
}

export function readNamespacedStorageValue(storage, canonicalKey) {
  const current = storage?.getItem?.(canonicalKey);
  if (current != null) {
    for (const key of matchingKeys(storage, canonicalKey)) storage?.removeItem?.(key);
    return current;
  }
  for (const key of matchingKeys(storage, canonicalKey)) {
    const value = storage?.getItem?.(key);
    if (value == null) continue;
    storage?.setItem?.(canonicalKey, value);
    storage?.removeItem?.(key);
    return value;
  }
  return null;
}

export function writeNamespacedStorageValue(storage, canonicalKey, value) {
  storage?.setItem?.(canonicalKey, value);
  for (const key of matchingKeys(storage, canonicalKey)) storage?.removeItem?.(key);
}

export function removeNamespacedStorageValues(storage, canonicalKey) {
  storage?.removeItem?.(canonicalKey);
  for (const key of matchingKeys(storage, canonicalKey)) storage?.removeItem?.(key);
}
