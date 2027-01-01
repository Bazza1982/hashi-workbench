import { createBrowserUuid } from '../../browserId.js';
import { MAX_DRAFT_TEXT_LENGTH, compareDraftDeviceEdits, validateDraftDeviceEdit } from '../../../shared/chat_draft_contract.js';

import { draftDeviceId } from './composerDraftIdentity.js';
export { draftDeviceId, ensureDraftDeviceId } from './composerDraftIdentity.js';

const JOURNAL_PREFIX = 'workbench.draft-journal.v1.';
// A journal contains a current draft and a baseline. JSON may escape each
// character as six code units; keep the existing metadata allowance separately.
const MAX_JOURNAL_JSON_LENGTH = 2 * 6 * MAX_DRAFT_TEXT_LENGTH + 128_000;
export const draftJournalKey = key => key ? JOURNAL_PREFIX + key : null;
const recordPrefix = key => 'workbench.draft-record.v1.' + JSON.stringify([key]) + '.';

function sameSnapshot(a, b) {
  return a?.text === b?.text && Array.isArray(a?.attachmentIds) && Array.isArray(b?.attachmentIds)
    && a.attachmentIds.length === b.attachmentIds.length
    && a.attachmentIds.every((id, i) => id === b.attachmentIds[i]);
}

function sameDescriptors(left = [], right = []) {
  return left.length === right.length && left.every((item, index) => {
    const other = right[index];
    return item?.attachment_id === other?.attachment_id && item?.name === other?.name
      && item?.media_type === other?.media_type && item?.size === other?.size;
  });
}

function decodeJournal(raw, key, legacy = false) {
  try {
    if (!raw || raw.length > MAX_JOURNAL_JSON_LENGTH) return null;
    const value = JSON.parse(raw);
    if (value.schema !== 1 || (!legacy && value.draft_key !== key)
      || !validateDraftDeviceEdit(value) || typeof value.snapshot?.text !== 'string'
      || value.snapshot.text.length > MAX_DRAFT_TEXT_LENGTH || !Array.isArray(value.snapshot.attachmentIds)
      || value.snapshot.attachmentIds.length > 16
      || value.snapshot.attachmentIds.some(id => typeof id !== 'string')
      || !Number.isSafeInteger(value.baseline?.revision) || value.baseline.revision < 0
      || typeof value.baseline.text !== 'string' || value.baseline.text.length > MAX_DRAFT_TEXT_LENGTH
      || !Array.isArray(value.baseline.attachmentIds)
    ) return null;
    return value;
  } catch { return null; }
}

function journalRecords(key) {
  const storage = globalThis.localStorage;
  const base = draftJournalKey(key);
  if (!storage || !base) return [];
  const records = [];
  const mirror = decodeJournal(storage.getItem(base), key, true);
  if (mirror) records.push({ key: base, value: mirror, mirror: true });
  const prefix = recordPrefix(key);
  // Storage keys are snapshotted before reading values. Other tabs only add
  // immutable records, so a late write cannot overwrite a newer tab's input.
  const keys = [];
  for (let i = 0; i < storage.length; i += 1) {
    const name = storage.key(i);
    if (name?.startsWith(prefix)) keys.push(name);
  }
  for (const name of keys) {
    const value = decodeJournal(storage.getItem(name), key);
    if (value) records.push({ key: name, value });
  }
  return records;
}

function compareRecords(a, b) {
  return compareDraftDeviceEdits(a.value, b.value)
    || a.value.baseline.revision - b.value.baseline.revision
    || Number(b.value.pending === true) - Number(a.value.pending === true);
}

export function readDraftJournal(key) {
  try {
    const records = journalRecords(key);
    if (!records.length) return null;
    const latest = records.reduce((a, b) => compareRecords(a, b) >= 0 ? a : b).value;
    const confirmed = records.reduce((a, b) => a.value.baseline.revision >= b.value.baseline.revision ? a : b).value;
    return { ...latest, device_id: draftDeviceId(), baseline: confirmed.baseline };
  } catch { return null; }
}

function writeJournal(key, value) {
  if (!key) return false;
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    const base = draftJournalKey(key);
    // Write ahead of the legacy mirror. Every record has a unique key; the
    // mirror is a compatibility view, never the authority over a newer record.
    const bound = { ...value, draft_key: key };
    storage.setItem(recordPrefix(key) + createBrowserUuid(), JSON.stringify(bound));
    storage.setItem(base, JSON.stringify(bound));
    const records = journalRecords(key).filter(record => !record.mirror);
    if (!records.length) return false;
    const latest = records.reduce((a, b) => compareRecords(a, b) >= 0 ? a : b);
    const confirmed = records.reduce((a, b) => a.value.baseline.revision >= b.value.baseline.revision ? a : b);
    const keep = new Set([latest.key, confirmed.key]);
    // Only delete immutable keys observed in this snapshot. New concurrent
    // records cannot be removed, and the newest edit / baseline remain durable.
    for (const record of records) if (!keep.has(record.key)) storage.removeItem(record.key);
    return true;
  } catch {
    // The live editor retains its content; the caller must not claim it was saved.
    return false;
  }
}

function baseline(state) {
  return {
    revision: state.serverRevision || 0,
    text: state.lastSyncedText || '',
    attachmentIds: [...(state.lastSyncedAttachmentIds || [])],
    attachments: [...(state.lastSyncedAttachments || [])],
    deleted: state.serverDeleted === true,
  };
}

export function restoreDraftJournal(state, key) {
  const journal = readDraftJournal(key);
  if (!journal) return;
  state.deviceEdit = journal;
  state.restorePendingDeviceEdit = journal.pending === true;
  const saved = journal.baseline;
  state.serverRevision = saved.revision;
  state.localRevision = saved.revision;
  state.lastSyncedText = saved.text;
  state.lastSyncedAttachmentIds = [...saved.attachmentIds];
  state.lastSyncedAttachments = [...(saved.attachments || [])];
  state.serverDeleted = saved.deleted === true;
}

export function currentDraftDeviceEdit(state, key) {
  const journal = readDraftJournal(key);
  const mem = state?.deviceEdit || null;
  if (!journal) return mem;
  if (!mem) return journal;
  const cmp = compareDraftDeviceEdits(mem, journal);
  if (cmp > 0) return mem;
  if (cmp < 0) return journal;
  // Same edit: prefer the persisted record if it has a higher baseline or cleared pending flag.
  if (journal.baseline.revision > mem.baseline.revision) return journal;
  if (mem.pending === true && journal.pending !== true) return journal;
  return mem;
}

export function recordDraftMemoryEdit(state, key, snapshot) {
  const time = Math.floor(((globalThis.performance?.timeOrigin || Date.now())
    + (globalThis.performance?.timeOrigin ? globalThis.performance.now() : 0)) * 1000);
  const order = Math.max(time, (state.deviceEdit?.edit_order || 0) + 1);
  if (!Number.isSafeInteger(order)) throw new RangeError('draft_edit_order_exhausted');
  const edit = {
    schema: 1, device_id: draftDeviceId(), edit_order: order,
    edit_id: 'edit-' + createBrowserUuid(),
    snapshot: {
      text: snapshot.text, attachmentIds: [...snapshot.attachmentIds],
      attachments: (snapshot.attachments || []).filter(item => snapshot.attachmentIds.includes(item.attachment_id))
        .map(({ attachment_id, name, media_type, size }) => ({ attachment_id, name, media_type, size })),
    },
    baseline: baseline(state), pending: true,
  };
  state.deviceEdit = edit;
  state.restorePendingDeviceEdit = false;
  state.hasUnflushedDeviceEdit = true;
  return edit;
}

export function flushDraftDeviceEdit(state, key) {
  if (!state?.deviceEdit || !key) return true;
  const prior = readDraftJournal(key);
  if (prior && compareDraftDeviceEdits(prior, state.deviceEdit) > 0) {
    state.deviceEdit = prior;
    state.hasUnflushedDeviceEdit = false;
    state.journalPersistenceFailed = false;
    return true;
  }
  if (!state.hasUnflushedDeviceEdit && !state.journalPersistenceFailed && prior) return true;
  let edit = state.deviceEdit;
  if (prior && edit.edit_order <= prior.edit_order && !sameSnapshot(edit.snapshot, prior.snapshot)) {
    edit = { ...edit, edit_order: prior.edit_order + 1 };
    state.deviceEdit = edit;
  }
  const ok = writeJournal(key, edit);
  state.journalPersistenceFailed = !ok;
  state.hasUnflushedDeviceEdit = !ok;
  return ok;
}

export function recordDraftDeviceEdit(state, key, snapshot) {
  const prior = readDraftJournal(key);
  const edit = recordDraftMemoryEdit(state, key, snapshot);
  if (prior && edit.edit_order <= prior.edit_order) {
    edit.edit_order = prior.edit_order + 1;
    state.deviceEdit = edit;
  }
  flushDraftDeviceEdit(state, key);
  return state.deviceEdit;
}

export function latestDraftDeviceEdit(state, key, snapshot) {
  const current = currentDraftDeviceEdit(state, key);
  if (current && (state.localEditSeq > 0 || sameSnapshot(current.snapshot, snapshot))) {
    state.deviceEdit = current;
    return current;
  }
  return recordDraftDeviceEdit(state, key, snapshot);
}

export function persistDraftBaseline(state, key, { adopted = false } = {}) {
  const journal = currentDraftDeviceEdit(state, key);
  if (!journal || journal.baseline.revision > (state.serverRevision || 0)) return;
  const saved = baseline(state);
  const converged = sameSnapshot(journal.snapshot, saved);
  const next = {
    ...journal, baseline: saved,
    ...(adopted ? { snapshot: { text: saved.text, attachmentIds: saved.attachmentIds, attachments: saved.attachments }, pending: false }
      : converged ? { pending: false } : {}),
  };
  const disk = readDraftJournal(key);
  const sameBaseline = disk && disk.baseline.revision === saved.revision
    && (disk.baseline.deleted === true) === saved.deleted
    && sameSnapshot(disk.baseline, saved)
    && sameDescriptors(disk.baseline.attachments, saved.attachments);
  const sameContent = disk && sameSnapshot(disk.snapshot, next.snapshot)
    && sameDescriptors(disk.snapshot.attachments, next.snapshot.attachments);
  if (!disk || !sameBaseline || !sameContent || disk.pending !== next.pending) {
    const ok = writeJournal(key, next);
    if (ok) {
      state.deviceEdit = next;
      state.hasUnflushedDeviceEdit = false;
      state.journalPersistenceFailed = false;
    }
  } else {
    state.deviceEdit = next;
    state.hasUnflushedDeviceEdit = false;
  }
}

export function hasNewerLocalDeviceEdit(state, key) {
  const journal = readDraftJournal(key);
  return journal && (compareDraftDeviceEdits(journal, state.deviceEdit) > 0
    || journal.baseline.revision > (state.serverRevision || 0)) ? journal : null;
}

export function isDraftJournalStorageEvent(event, key) {
  const base = draftJournalKey(key);
  return Boolean(base && (event?.key === base || event?.key?.startsWith(recordPrefix(key))));
}
