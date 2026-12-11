export const LIVE_CALL_DISCLOSURE_STORAGE_KEY = 'hashi-workbench-live-call-disclosure-v1';

function resolveStorage(storage) {
  return storage === undefined ? globalThis.localStorage : storage;
}

export function hasAcceptedLiveCallDisclosure(storage) {
  try {
    return resolveStorage(storage)?.getItem(LIVE_CALL_DISCLOSURE_STORAGE_KEY) === 'accepted';
  } catch {
    return false;
  }
}

export function rememberLiveCallDisclosure(storage) {
  try {
    resolveStorage(storage)?.setItem(LIVE_CALL_DISCLOSURE_STORAGE_KEY, 'accepted');
    return true;
  } catch {
    return false;
  }
}
