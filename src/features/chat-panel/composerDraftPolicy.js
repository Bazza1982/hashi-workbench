import { MAX_DRAFT_TEXT_LENGTH, fingerprintText } from '../../../shared/chat_draft_contract.js';

export const DRAFT_STORAGE_PREFIX = 'workbench.composer-draft.';
export const DRAFT_ACTIVITY_STORAGE_PREFIX = 'workbench.composer-draft-activity.';
export const MAX_DRAFT_LENGTH = MAX_DRAFT_TEXT_LENGTH;
const MAX_KEY_LENGTH = 512;

export function draftEndpointFingerprint(endpoint) {
  const normalized = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (!normalized) return '';
  // Offline snapshots retain only this privacy-preserving fingerprint. Treat
  // it as an endpoint identity rather than hashing it a second time.
  if (/^[0-9a-f]{16}$/iu.test(normalized)) return normalized.toLowerCase();
  return fingerprintText(normalized);
}

export function composerDraftKey(connectionId, agentId, endpoint = '', sessionId = '') {
  if (typeof connectionId !== 'string' || !connectionId.trim() || connectionId.length > MAX_KEY_LENGTH) return null;
  if (typeof agentId !== 'string' || !agentId.trim() || agentId.length > MAX_KEY_LENGTH) return null;
  if (typeof sessionId !== 'string' || sessionId.length > MAX_KEY_LENGTH) return null;
  try {
    const endpointFingerprint = draftEndpointFingerprint(endpoint);
    const scopedPrefix = endpointFingerprint ? `${endpointFingerprint}.` : '';
    return `${DRAFT_STORAGE_PREFIX}${encodeURIComponent(connectionId)}.${scopedPrefix}${encodeURIComponent(agentId)}`
      + (sessionId ? `.session.${encodeURIComponent(sessionId)}` : '');
  }
  catch { return null; }
}

export function readComposerDraft(key, storage) {
  if (!key) return '';
  try {
    const value = (storage ?? globalThis.localStorage)?.getItem(key);
    return typeof value === 'string' ? value : '';
  } catch { return ''; }
}

export function composerDraftActivityKey(key) {
  if (typeof key !== 'string' || !key.startsWith(DRAFT_STORAGE_PREFIX)) return null;
  return `${DRAFT_ACTIVITY_STORAGE_PREFIX}${key.slice(DRAFT_STORAGE_PREFIX.length)}`;
}

function normalizeDraftActivity(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = typeof value === 'number' ? value
    : /^\d+(?:\.\d+)?$/.test(String(value).trim()) ? Number(value) : Date.parse(String(value));
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 8.64e15 ? Math.trunc(numeric) : null;
}

export function readComposerDraftActivity(key, storage) {
  const activityKey = composerDraftActivityKey(key);
  if (!activityKey) return null;
  try {
    return normalizeDraftActivity((storage ?? globalThis.localStorage)?.getItem(activityKey));
  } catch { return null; }
}

export function writeComposerDraftActivity(key, activityAt = Date.now(), storage) {
  const activityKey = composerDraftActivityKey(key);
  const time = normalizeDraftActivity(activityAt);
  if (!activityKey || time === null) return false;
  try {
    const target = storage ?? globalThis.localStorage;
    if (!target) return false;
    target.setItem(activityKey, String(time));
    notifyDraftChanged(key);
    return true;
  } catch { return false; }
}

export const COMPOSER_DRAFT_CHANGED_EVENT = 'workbench:composer-draft-changed';

export function notifyDraftChanged(key) {
  try {
    if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
      globalThis.dispatchEvent(new CustomEvent(COMPOSER_DRAFT_CHANGED_EVENT, { detail: { key } }));
    }
  } catch {
    // Non-browser or mock environments
  }
}

export function writeComposerDraft(key, text, storage, options = {}) {
  if (!key) return false;
  try {
    const target = storage ?? globalThis.localStorage;
    if (!target) return false;
    const value = typeof text === 'string' ? text : '';
    const activityKey = composerDraftActivityKey(key);
    if (!value) {
      target.removeItem(key);
      if (activityKey) target.removeItem(activityKey);
      notifyDraftChanged(key);
      return true;
    }
    if (value.length > MAX_DRAFT_LENGTH) return false;
    target.setItem(key, value);
    const hasActivityAt = Object.hasOwn(options, 'activityAt');
    const activityAt = normalizeDraftActivity(hasActivityAt ? options.activityAt : Date.now());
    if (activityKey && activityAt !== null) target.setItem(activityKey, String(activityAt));
    else if (activityKey && hasActivityAt) target.removeItem(activityKey);
    notifyDraftChanged(key);
    return true;
  } catch { return false; }
}

const draftAttachmentsMap = new Map();

export function readComposerDraftAttachments(key) {
  if (!key) return [];
  const list = draftAttachmentsMap.get(key);
  return Array.isArray(list) ? [...list] : [];
}

export function writeComposerDraftAttachments(key, attachments) {
  if (!key) return false;
  if (!Array.isArray(attachments) || attachments.length === 0) {
    if (draftAttachmentsMap.has(key)) {
      draftAttachmentsMap.delete(key);
      if (readComposerDraft(key)) writeComposerDraftActivity(key);
      else {
        const activityKey = composerDraftActivityKey(key);
        try { if (activityKey) globalThis.localStorage?.removeItem(activityKey); } catch {}
      }
      notifyDraftChanged(key);
    }
    return true;
  }
  draftAttachmentsMap.set(key, [...attachments]);
  writeComposerDraftActivity(key);
  notifyDraftChanged(key);
  return true;
}

export function clearComposerDraftAttachments(key) {
  if (!key) return false;
  const existing = draftAttachmentsMap.get(key);
  if (Array.isArray(existing)) {
    for (const attachment of existing) {
      if (attachment?.previewUrl && ['upload', 'draft'].includes(attachment.type)) {
        try {
          if (typeof globalThis.URL?.revokeObjectURL === 'function') {
            globalThis.URL.revokeObjectURL(attachment.previewUrl);
          }
        } catch {}
      }
    }
    draftAttachmentsMap.delete(key);
    notifyDraftChanged(key);
  }
  return true;
}

export function clearComposerDraft(key, storage) {
  if (!key) return false;
  clearComposerDraftAttachments(key);
  try {
    const target = storage ?? globalThis.localStorage;
    target?.removeItem(key);
    const activityKey = composerDraftActivityKey(key);
    if (activityKey) target?.removeItem(activityKey);
    notifyDraftChanged(key);
    return true;
  } catch { return false; }
}
