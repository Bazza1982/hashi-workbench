import {
  MAX_CHAT_DRAFT_ATTACHMENTS,
  MAX_CHAT_DRAFT_SYNC_SCOPES,
  MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES,
  MAX_DRAFT_TEXT_LENGTH,
  createDraftScopeToken,
  draftScopeFingerprint,
  parseChatDraftChangedEvent,
} from '../../../shared/chat_draft_contract.js';
import {
  clearComposerDraft,
  composerDraftKey,
  draftEndpointFingerprint,
  notifyDraftChanged,
  readComposerDraft,
  readComposerDraftActivity,
  readComposerDraftAttachments,
  writeComposerDraft,
  writeComposerDraftAttachments,
} from './composerDraftPolicy.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';
import {
  beginDraftOperation,
  completeDraftOperation,
  noteLocalDraftEdit,
} from './draftOwnershipPolicy.js';
import {
  emitDebugUiEvent,
  isUiObservabilityInstalled,
} from '../../uiObservability.js';
import { createBrowserUuid } from '../../browserId.js';

import {
  draftDeviceId, ensureDraftDeviceId, readDraftJournal, restoreDraftJournal, recordDraftDeviceEdit,
  recordDraftMemoryEdit, flushDraftDeviceEdit, currentDraftDeviceEdit,
  latestDraftDeviceEdit, persistDraftBaseline, hasNewerLocalDeviceEdit,
  isDraftJournalStorageEvent,
} from './composerDraftDevice.js';
import { compareDraftDeviceEdits } from '../../../shared/chat_draft_contract.js';

const scopeStateMap = new Map();
const bulkSyncPromiseMap = new Map();
let globalUnsubscribe = null;
let draftRecoveryQueued = false;
let draftRecoveryGeneration = 0;
const globalListeners = new Set();
let editorClientId = null;

function generateMutationId() {
  const rand = Math.random().toString(36).slice(2, 10);
  return `mut-${Date.now()}-${rand}`;
}

function generateEditorClientId() {
  return `editor-${createBrowserUuid()}`;
}

function getEditorClientId() {
  if (!editorClientId) editorClientId = generateEditorClientId();
  return editorClientId;
}

function normalizeAttachmentDescriptors(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((attachment) => (
    attachment
    && typeof attachment.attachment_id === 'string'
    && typeof attachment.name === 'string'
  )).map((attachment) => ({
    attachment_id: attachment.attachment_id,
    name: attachment.name,
    media_type: typeof attachment.media_type === 'string'
      ? attachment.media_type
      : 'application/octet-stream',
    size: Number.isFinite(Number(attachment.size)) ? Number(attachment.size) : 0,
  }));
}

export function draftAttachmentsFromDescriptors(value) {
  return normalizeAttachmentDescriptors(value).map((attachment) => ({
    id: `draft-${attachment.attachment_id}`,
    type: 'draft',
    attachment,
    previewUrl: null,
  }));
}

// A fresh document has no volatile attachment cache. Restore descriptors before
// reconnect compares its snapshot, so absence of that cache is not a user edit.
export function readRecoverableComposerDraftAttachments(key) {
  const cached = readComposerDraftAttachments(key);
  if (cached.length) return cached;
  const journal = readDraftJournal(key);
  return journal && readComposerDraft(key) === journal.snapshot.text
    ? draftAttachmentsFromDescriptors(journal.snapshot.attachments) : cached;
}

export function draftAttachmentIds(attachments = []) {
  if (!Array.isArray(attachments)) return [];
  return attachments
    .filter((attachment) => attachment?.type === 'draft')
    .map((attachment) => attachment.attachment?.attachment_id)
    .filter((attachmentId) => typeof attachmentId === 'string');
}

function draftEditSnapshot(state, key, text, attachmentIds, attachments = []) {
  const descriptions = normalizeAttachmentDescriptors([
    ...(state.lastSyncedAttachments || []),
    ...readComposerDraftAttachments(key),
    ...attachments,
  ].map(item => item?.attachment || item));
  const byId = new Map(descriptions.map(item => [item.attachment_id, item]));
  return {
    text, attachmentIds: [...attachmentIds],
    attachments: attachmentIds.map(id => byId.get(id) || {
      attachment_id: id, name: '', media_type: 'application/octet-stream', size: 0,
    }),
  };
}

function sameIds(left = [], right = []) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function performanceNow() {
  return globalThis.performance?.now?.() ?? Date.now();
}

function draftDiagnostic(event, details = {}) {
  if (!isUiObservabilityInstalled()) return;
  try { emitDebugUiEvent(`draft.${event}`, details); }
  catch { /* Draft correctness never depends on diagnostics. */ }
}

function normalizedDraftAgentIds(agents = []) {
  return [...new Set(agents.map((agent) => String(agent?.id || agent || '').trim()).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right));
}

export function draftAgentSetKey(agents = []) {
  return JSON.stringify(normalizedDraftAgentIds(agents));
}

function draftRequestShape(scopes = []) {
  let mutationCount = 0;
  let deletionCount = 0;
  let attachmentCount = 0;
  let textCharacters = 0;
  let reviveCount = 0;
  for (const scope of scopes) {
    const mutation = scope?.mutation;
    if (!mutation) continue;
    mutationCount += 1;
    const text = typeof mutation.text === 'string' ? mutation.text : '';
    const attachments = Array.isArray(mutation.attachment_ids) ? mutation.attachment_ids : [];
    textCharacters += text.length;
    attachmentCount += attachments.length;
    if (!text && attachments.length === 0) deletionCount += 1;
    if (mutation.revive_deleted === true) reviveCount += 1;
  }
  return {
    scope_count: scopes.length,
    mutation_count: mutationCount,
    deletion_count: deletionCount,
    attachment_count: attachmentCount,
    text_characters: textCharacters,
    revive_count: reviveCount,
  };
}

function writeComposerDraftFromServer(key, text, attachments, updatedAt) {
  const started = performanceNow();
  const currentAttachments = readComposerDraftAttachments(key);
  const localOnly = currentAttachments.filter((attachment) => attachment?.type !== 'draft');
  const synchronized = draftAttachmentsFromDescriptors(attachments);
  const merged = [...synchronized, ...localOnly];
  const sameAttachments = currentAttachments.length === merged.length
    && currentAttachments.every((item, index) => item === merged[index]
      || (item?.type === 'draft' && merged[index]?.type === 'draft'
        && JSON.stringify(item.attachment) === JSON.stringify(merged[index].attachment)));
  if (readComposerDraft(key) !== text || !sameAttachments) {
    writeComposerDraft(key, text, undefined, { activityAt: updatedAt ?? null });
    writeComposerDraftAttachments(key, merged);
  }
  draftDiagnostic('local_apply.completed', {
    operation: 'server_snapshot',
    duration_ms: Math.max(0, performanceNow() - started),
    text_characters: typeof text === 'string' ? text.length : 0,
    attachment_count: merged.length,
    visibility_state: globalThis.document?.visibilityState || 'unknown',
  });
  return merged;
}

function cancelDebounce(state) {
  if (!state.debounceTimer) return;
  clearTimeout(state.debounceTimer.timer);
  state.debounceTimer.resolve({ ok: false, superseded: true });
  state.debounceTimer = null;
}

export function cancelComposerDraftSave(scopeToken) {
  const state = scopeToken ? scopeStateMap.get(scopeToken) : null;
  if (state) cancelDebounce(state);
}

export function hasPendingLocalComposerDraftEdit(scopeToken, key) {
  const state = scopeToken ? scopeStateMap.get(scopeToken) : null;
  if (state?.hasUnflushedDeviceEdit) return true;
  if (!state && key) return readDraftJournal(key)?.pending === true;
  return false;
}

export function hasPendingComposerDraftSync(scopeToken, key) {
  const state = scopeToken ? scopeStateMap.get(scopeToken) : null;
  const edit = currentDraftDeviceEdit(state, key);
  return edit?.pending === true;
}

// Check whether the visible composer snapshot corresponds to the persisted
// draft (local journal and synchronized server baseline) before pre-send sync/clear.
export function doesSnapshotMatchPersistedDraft(scopeToken, key, text, attachmentIds = []) {
  const safeText = typeof text === 'string' ? text : '';
  const safeIds = Array.isArray(attachmentIds) ? attachmentIds : [];
  const state = scopeToken ? scopeStateMap.get(scopeToken) : null;
  const latest = currentDraftDeviceEdit(state, key);
  if (latest) {
    if (latest.snapshot.text !== safeText && latest.snapshot.text.trim() !== safeText) return false;
    if (!sameIds(latest.snapshot.attachmentIds, safeIds)) return false;
  }
  if (state && state.serverRevision > 0 && !state.hasUnflushedDeviceEdit && !latest?.pending) {
    if (state.lastSyncedText !== safeText && state.lastSyncedText.trim() !== safeText) return false;
    if (!sameIds(state.lastSyncedAttachmentIds, safeIds)) return false;
  }
  return true;
}

// Pause only this editor's IME-sensitive work; other scopes keep synchronizing.
export function beginComposerDraftComposition(scopeToken, key) {
  if (!scopeToken) return () => {};
  const state = getScopeState(scopeToken, key);
  cancelDebounce(state);
  // Preserve any previously confirmed in-memory edit before entering a new
  // composition so continuous IME input cannot lose confirmed text on reload/blur.
  if (state.hasUnflushedDeviceEdit && state.deviceEdit) {
    const confirmed = state.deviceEdit.snapshot;
    if (flushDraftDeviceEdit(state, state.key || key)) {
      writeComposerDraft(state.key || key, confirmed.text);
    }
  }
  if (!state.composition) {
    let resume;
    const pending = new Promise(resolve => { resume = resolve; });
    state.composition = { pending, resume, editors: new Set() };
  }
  const hold = state.composition;
  const token = {};
  hold.editors.add(token);
  noteLocalDraftEdit(state);
  return () => {
    if (!hold.editors.delete(token) || hold.editors.size) return;
    state.composition = null;
    hold.resume();
    if (state.compositionRefresh) {
      state.compositionRefresh = false;
      // Re-read the remote revision after the final local journal is committed.
      void pullDraftFromServer(scopeToken, key, '', { isSimpleMode: state.isSimpleMode?.() === true });
    }
  };
}
function deferCompositionRefresh(state) {
  if (!state.composition) return false;
  state.compositionRefresh = true;
  return true;
}

function enqueueScopeOperation(state, operation) {
  const result = state.operationTail.catch(() => undefined).then(operation);
  state.operationTail = result.then(() => undefined, () => undefined);
  return result;
}

export function resetDraftSyncStateForTesting() {
  for (const state of scopeStateMap.values()) cancelDebounce(state);
  scopeStateMap.clear();
  bulkSyncPromiseMap.clear();
  editorClientId = null;
  if (globalUnsubscribe) {
    globalUnsubscribe();
    globalUnsubscribe = null;
  }
  globalListeners.clear();
  draftRecoveryGeneration += 1;
  draftRecoveryQueued = false;
}

export function getComposerDraftScope(connectionId, agentId, endpoint = '', accountId = '', sessionId = '') {
  try {
    return createDraftScopeToken({
      accountId: accountId || '',
      connectionId,
      endpointFingerprint: draftEndpointFingerprint(endpoint),
      agentId,
      sessionId,
    });
  } catch {
    return null;
  }
}

function getScopeState(scopeToken, key) {
  let state = scopeStateMap.get(scopeToken);
  if (!state) {
    state = {
      scopeToken,
      key,
      localEditSeq: 0,
      serverRevision: 0,
      localRevision: 0,
      lastSyncedText: '',
      lastSyncedAttachmentIds: [],
      lastSyncedAttachments: [],
      serverDeleted: false,
      conflict: null,
      syncStatus: 'idle',
      debounceTimer: null,
      operationTail: Promise.resolve(),
      listeners: new Set(),
      // This document opened a genuinely empty editor. Restored/offline drafts
      // must still respect a previously unseen deletion on another device.
      startedEmpty: !readDraftJournal(key) && !readComposerDraft(key)
        && readComposerDraftAttachments(key).length === 0,
    };
    restoreDraftJournal(state, key);
    scopeStateMap.set(scopeToken, state);
  }
  if (key && !state.key) {
    state.key = key;
    restoreDraftJournal(state, key);
  }
  return state;
}

function readScopeLocal(state, fallbackText = '', fallbackAttachmentIds = []) {
  refreshLocalDeviceEdit(state);
  const journal = currentDraftDeviceEdit(state, state.key);
  const durable = journal?.pending ? journal.snapshot : null;
  const text = state.getCurrentText ? state.getCurrentText() : durable?.text ?? fallbackText;
  const attachmentIds = state.getCurrentAttachmentIds
    ? state.getCurrentAttachmentIds()
    : durable?.attachmentIds ?? fallbackAttachmentIds;
  return {
    text: typeof text === 'string' ? text : '',
    attachmentIds: Array.isArray(attachmentIds) ? [...attachmentIds] : [],
  };
}

function sameLocalDraft(left, right) {
  return left.text === right.text && sameIds(left.attachmentIds, right.attachmentIds);
}

// Autosave and unmount are persistence, never new user edits. An older tab's
// delayed effect therefore cannot replace the durable snapshot of a newer edit.
export function persistComposerDraftSnapshot(scopeToken, key, text, attachments = [], { onStorageFailure } = {}) {
  const state = scopeStateMap.get(scopeToken);
  if (state?.composition) return false;
  if (state?.hasUnflushedDeviceEdit) flushDraftDeviceEdit(state, key);
  if (state?.journalPersistenceFailed) {
    onStorageFailure?.();
    return false;
  }
  const journal = currentDraftDeviceEdit(state, key);
  if (journal && !sameLocalDraft(journal.snapshot,
    { text, attachmentIds: draftAttachmentIds(attachments) })) return false;
  const textSaved = writeComposerDraft(key, text);
  const attachmentsSaved = writeComposerDraftAttachments(key, attachments);
  if (!textSaved || !attachmentsSaved) {
    draftDiagnostic('local_apply.failed', {
      operation: 'persist_snapshot',
      text_saved: textSaved,
      attachments_saved: attachmentsSaved,
      text_characters: typeof text === 'string' ? text.length : 0,
    });
    onStorageFailure?.();
    return false;
  }
  return true;
}

// Pure in-memory edit recording for ordinary typing: no localStorage scan,
// no journal write, no global draft broadcast, no network call.
export function noteComposerDraftLocalEdit(scopeToken, key, text, attachmentIds, attachments = []) {
  if (!scopeToken) return 0;
  const state = getScopeState(scopeToken, key);
  if (state.composition) return noteLocalDraftEdit(state);
  const safeText = typeof text === 'string' ? text : '';
  const safeIds = Array.isArray(attachmentIds) ? attachmentIds : [];
  recordDraftMemoryEdit(state, state.key,
    draftEditSnapshot(state, state.key, safeText, safeIds, attachments));
  return noteLocalDraftEdit(state);
}

export function recordComposerDraftLocalEdit(scopeToken, key, text, attachmentIds, attachments = [], { persist = true } = {}) {
  if (!scopeToken) return 0;
  if (!persist) return noteComposerDraftLocalEdit(scopeToken, key, text, attachmentIds, attachments);
  const state = getScopeState(scopeToken, key);
  // Fence late responses immediately, but journal only committed native text.
  if (state.composition) return noteLocalDraftEdit(state);
  const local = {
    text: typeof text === 'string' ? text : state.getCurrentText?.() ?? readComposerDraft(state.key),
    attachmentIds: Array.isArray(attachmentIds) ? attachmentIds : state.getCurrentAttachmentIds?.()
      ?? draftAttachmentIds(readComposerDraftAttachments(state.key)),
  };
  recordDraftDeviceEdit(state, state.key,
    draftEditSnapshot(state, state.key, local.text, local.attachmentIds, attachments));
  return noteLocalDraftEdit(state);
}

// Synchronously flush the latest confirmed in-memory draft to localStorage/journal
// without waiting for network (used on switch, hide, pagehide, unmount, pre-send).
export function flushComposerDraftPersistence(scopeToken, key, text, attachments = [], { onStorageFailure } = {}) {
  if (!key) return false;
  const state = scopeToken ? scopeStateMap.get(scopeToken) : null;
  if (state?.composition) return false;
  if (state) {
    if (state.hasUnflushedDeviceEdit || state.journalPersistenceFailed) {
      flushDraftDeviceEdit(state, key);
    }
    return persistComposerDraftSnapshot(scopeToken, key, text, attachments, { onStorageFailure });
  }
  const textSaved = writeComposerDraft(key, text);
  const attachmentsSaved = writeComposerDraftAttachments(key, attachments);
  if (!textSaved || !attachmentsSaved) {
    onStorageFailure?.();
    return false;
  }
  return true;
}

// Single debounced background save: batches persistence (journal + localStorage)
// and server sync on the existing serialized queue instead of two stacked timers.
export function scheduleComposerDraftSave(scopeToken, key, {
  delayMs = 600,
  sync = true,
  getSnapshot,
  onStorageFailure,
  onPersisted,
} = {}) {
  if (!scopeToken) return Promise.resolve({ ok: false });
  const state = getScopeState(scopeToken, key);
  cancelDebounce(state);
  if (state.composition) return Promise.resolve({ ok: false, deferred: true });
  const requestedAt = performanceNow();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      state.debounceTimer = null;
      if (state.composition) {
        resolve({ ok: false, deferred: true });
        return;
      }
      const snapshot = typeof getSnapshot === 'function' ? getSnapshot() : null;
      if (!snapshot) {
        resolve({ ok: false, skipped: true });
        return;
      }
      const text = typeof snapshot.text === 'string' ? snapshot.text : '';
      const attachments = Array.isArray(snapshot.attachments) ? snapshot.attachments : [];
      const attachmentIds = draftAttachmentIds(attachments);
      const persisted = flushComposerDraftPersistence(scopeToken, key, text, attachments, { onStorageFailure });
      if (persisted) onPersisted?.();
      if (!persisted || !sync) {
        resolve({ ok: persisted, localOnly: true });
        return;
      }
      const queuedAt = performanceNow();
      const deviceEdit = latestDraftDeviceEdit(state, key, draftEditSnapshot(state, key, text, attachmentIds, attachments));
      void enqueueScopeOperation(state, () => performDraftSync(state, key, text, attachmentIds, {
        deviceEdit,
        debounceWaitMs: Math.max(0, queuedAt - requestedAt),
        queueWaitMs: Math.max(0, performanceNow() - queuedAt),
      })).then(resolve);
    }, delayMs);
    state.debounceTimer = { timer, resolve };
  });
}

export function subscribeScopeDraft(
  scopeToken,
  listener,
  { key, getCurrentText, getCurrentAttachmentIds, isSimpleMode } = {},
) {
  if (!scopeToken || typeof listener !== 'function') return () => {};
  const state = getScopeState(scopeToken, key);
  state.listeners.add(listener);
  if (getCurrentText) state.getCurrentText = getCurrentText;
  if (getCurrentAttachmentIds) state.getCurrentAttachmentIds = getCurrentAttachmentIds;
  if (isSimpleMode) state.isSimpleMode = isSimpleMode;
  const onStorage = event => {
    if (isDraftJournalStorageEvent(event, state.key)) refreshLocalDeviceEdit(state);
  };
  globalThis.addEventListener?.('storage', onStorage);
  if (state.restorePendingDeviceEdit) refreshLocalDeviceEdit(state);
  return () => {
    globalThis.removeEventListener?.('storage', onStorage);
    state.listeners.delete(listener);
    if (state.listeners.size === 0) {
      delete state.getCurrentText;
      delete state.getCurrentAttachmentIds;
      delete state.isSimpleMode;
    }
  };
}

function notifyScopeListeners(state, extra = {}) {
  const payload = {
    syncStatus: state.syncStatus, conflict: state.conflict,
    serverRevision: state.serverRevision, ...extra,
  };
  const signature = JSON.stringify(payload);
  state.listenerSnapshots ||= new WeakMap();
  for (const listener of state.listeners) {
    if (state.listenerSnapshots.get(listener) === signature) continue;
    try {
      listener(payload);
      state.listenerSnapshots.set(listener, signature);
    } catch {
      /* fail soft */
    }
  }
}

const syncDocumentTransports = new WeakMap();

function draftSyncDocumentSignal() {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
  let transport = syncDocumentTransports.get(window);
  if (!transport) {
    transport = { controller: new AbortController() };
    syncDocumentTransports.set(window, transport);
    // The journal is already durable. Do not start queued fetches from a
    // departing document, or leave its active transport alive during teardown.
    window.addEventListener('pagehide', () => transport.controller.abort());
    window.addEventListener('pageshow', () => {
      if (transport.controller.signal.aborted) transport.controller = new AbortController();
    });
  }
  return transport.controller.signal;
}

async function callSyncEndpoint(scopes, diagnostics = {}) {
  const documentSignal = draftSyncDocumentSignal();
  const controller = new AbortController();
  const abortDocument = () => controller.abort(documentSignal.reason);
  if (documentSignal?.aborted) abortDocument();
  else documentSignal?.addEventListener('abort', abortDocument, { once: true });
  let rejectAborted;
  const aborted = new Promise((_, reject) => { rejectAborted = () => reject(controller.signal.reason); });
  controller.signal.addEventListener('abort', rejectAborted, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('draft_sync_timeout', 'TimeoutError')), 15_000);
  try {
    controller.signal.throwIfAborted();
    return await Promise.race([performSyncEndpoint(scopes, diagnostics, controller.signal), aborted]);
  } finally {
    clearTimeout(timer);
    documentSignal?.removeEventListener('abort', abortDocument);
    controller.signal.removeEventListener('abort', rejectAborted);
  }
}

async function performSyncEndpoint(scopes, diagnostics, signal) {
  const started = performanceNow();
  const serializeStarted = performanceNow();
  signal?.throwIfAborted();
  const deviceId = await ensureDraftDeviceId();
  signal?.throwIfAborted();
  const boundScopes = scopes.map(scope => scope.mutation?.device_id
    ? { ...scope, mutation: { ...scope.mutation, device_id: deviceId } } : scope);
  const body = JSON.stringify({ schema_version: 1, scopes: boundScopes });
  const serializeMs = Math.max(0, performanceNow() - serializeStarted);
  const requestShape = draftRequestShape(scopes);
  const common = {
    operation: diagnostics.operation || 'unknown',
    ...requestShape,
    debounce_wait_ms: Math.max(0, Number(diagnostics.debounceWaitMs) || 0),
    queue_wait_ms: Math.max(0, Number(diagnostics.queueWaitMs) || 0),
    serialize_ms: serializeMs,
    request_bytes: body.length,
    visibility_state: globalThis.document?.visibilityState || 'unknown',
  };
  const fetchStarted = performanceNow();
  try {
    const response = await fetch('/api/chat/drafts/sync', {
      signal,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
      body,
    });
    const fetchMs = Math.max(0, performanceNow() - fetchStarted);
    const parseStarted = performanceNow();
    const data = await response.json().catch(() => ({}));
    signal.throwIfAborted();
    const parseMs = Math.max(0, performanceNow() - parseStarted);
    const durationMs = Math.max(0, performanceNow() - started);
    const correlationId = response.headers?.get?.('x-hashi-trace-id')
      || response.headers?.get?.('x-hashi-correlation-id')
      || null;
    const conflict = response.status === 409 || data?.error_code === 'draft_conflict';
    const outcome = response.ok && data?.ok === true ? 'ok' : conflict ? 'conflict' : 'rejected';
    draftDiagnostic(durationMs >= 1_000 ? 'sync.slow' : `sync.${outcome === 'rejected' ? 'rejected' : 'completed'}`, {
      ...common,
      ...(correlationId ? { trace_id: correlationId, transport_correlation_id: correlationId } : {}),
      outcome,
      status: response.status,
      fetch_ms: fetchMs,
      parse_ms: parseMs,
      duration_ms: durationMs,
    });
    return { status: response.status, data };
  } catch (error) {
    draftDiagnostic('sync.failed', {
      ...common,
      outcome: 'network_error',
      exception_type: error?.constructor?.name || 'Error',
      fetch_ms: Math.max(0, performanceNow() - fetchStarted),
      duration_ms: Math.max(0, performanceNow() - started),
    });
    throw error;
  }
}

function adoptResponseSnapshot(state, key, respScope, fallbackText, fallbackAttachmentIds) {
  const deleted = respScope?.deleted === true;
  const text = deleted ? '' : typeof respScope?.text === 'string' ? respScope.text : fallbackText;
  const attachments = deleted ? [] : normalizeAttachmentDescriptors(respScope?.attachments);
  const attachmentIds = attachments.length
    ? attachments.map((attachment) => attachment.attachment_id)
    : fallbackAttachmentIds;
  state.serverRevision = respScope?.revision || 0;
  state.localRevision = state.serverRevision;
  state.lastSyncedText = text;
  state.lastSyncedAttachmentIds = [...attachmentIds];
  state.lastSyncedAttachments = attachments;
  state.serverDeleted = deleted;
  state.conflict = null;
  persistDraftBaseline(state, key, { adopted: true });
  const adoptedAttachments = writeComposerDraftFromServer(
    key,
    text,
    attachments,
    respScope?.updated_at,
  );
  return { text, attachments, attachmentIds, adoptedAttachments, deleted };
}

function refreshLocalDeviceEdit(state) {
  if (deferCompositionRefresh(state)) return;
  const journal = hasNewerLocalDeviceEdit(state, state.key)
    || (state.restorePendingDeviceEdit ? readDraftJournal(state.key) : null);
  if (!journal) return;
  const previousEdit = state.deviceEdit;
  const applySnapshot = state.restorePendingDeviceEdit
    || compareDraftDeviceEdits(journal, previousEdit) > 0
    || (compareDraftDeviceEdits(journal, previousEdit) === 0
      && !sameLocalDraft(journal.snapshot, previousEdit.snapshot));
  if (journal.baseline.revision > state.serverRevision) {
    restoreDraftJournal(state, state.key);
  }
  state.deviceEdit = compareDraftDeviceEdits(previousEdit, journal) > 0 ? previousEdit : journal;
  state.restorePendingDeviceEdit = false;
  if (!applySnapshot) return;
  state.localEditSeq += 1;
  const snapshot = draftEditSnapshot(state, state.key, journal.snapshot.text,
    journal.snapshot.attachmentIds, journal.snapshot.attachments);
  const attachments = draftAttachmentsFromDescriptors(snapshot.attachments);
  writeComposerDraft(state.key, journal.snapshot.text);
  if (state.getCurrentText) {
    writeComposerDraftAttachments(state.key, attachments);
    notifyScopeListeners(state, { adoptedText: journal.snapshot.text, adoptedAttachments: attachments });
  }
}

// Simple Mode keeps the composer off the wire until the user acts, so a server
// clear (another editor's send, or this editor's own acknowledged send) must
// never discard text typed after it: the unsent draft simply becomes the next
// draft instead of a conflict the banner keeps re-raising.
function keepsSimpleModeDraftAcrossClear(state, local) {
  if (state.isSimpleMode?.() !== true) return false;
  if (!local.text && !local.attachmentIds.length) return false;
  return local.text !== state.lastSyncedText
    || !sameIds(local.attachmentIds, state.lastSyncedAttachmentIds);
}

// Answering a Simple Mode clear by keeping the local text still has to move the
// synchronized baseline onto that clear. The re-save then targets the revision
// the store just published, so an edit from any other editor still conflicts.
function rebaseSimpleModeClear(state, key, remote) {
  state.serverRevision = remote.revision;
  state.localRevision = remote.revision;
  state.lastSyncedText = '';
  state.lastSyncedAttachmentIds = [];
  state.lastSyncedAttachments = [];
  state.serverDeleted = true;
  state.conflict = null;
  persistDraftBaseline(state, key);
}

function acknowledgeEmptyBaselineForFreshInput(state, key, remote) {
  if (!state.startedEmpty || state.serverRevision !== 0 || state.localEditSeq === 0
    || state.conflict || remote.deleted !== true || remote.conflict === true) return false;
  const local = currentDraftDeviceEdit(state, key);
  if (!local?.pending || local.baseline.revision !== 0 || local.baseline.text
    || local.baseline.attachmentIds.length
    || (!local.snapshot.text && !local.snapshot.attachmentIds.length)) return false;
  // There was no earlier local draft for this clear to invalidate. A live edit
  // made in this initially empty document is a new draft, not a resurrection.
  // The subsequent save uses this exact revision; a concurrent remote change
  // still conflicts normally at the store's compare-and-swap boundary.
  state.serverRevision = remote.revision;
  state.localRevision = remote.revision;
  state.lastSyncedText = '';
  state.lastSyncedAttachments = [];
  state.lastSyncedAttachmentIds = [];
  state.serverDeleted = true;
  persistDraftBaseline(state, key);
  return true;
}

function reconcileDeviceDraft(state, key, remote, { isSimpleMode = false, ticket, submittedEdit } = {}) {
  refreshLocalDeviceEdit(state);
  if (remote?.revision < state.serverRevision) return { ok: false, stale: true };
  if (!ticket && acknowledgeEmptyBaselineForFreshInput(state, key, remote)) {
    state.syncStatus = 'syncing';
    notifyScopeListeners(state);
    return { ok: true, revision: remote.revision, needsSave: true, preserveLocal: true };
  }
  if (remote?.device_id !== draftDeviceId() || !Number.isSafeInteger(remote?.edit_order)) return null;
  const local = currentDraftDeviceEdit(state, key);
  const pending = local?.pending === true;
  if (isSimpleMode && !pending && remote.deleted !== true) return null;
  // Simple Mode: a clear is not an adoption signal for an editor holding
  // unsent text. Returning null leaves the decision to the caller, which keeps
  // and re-saves the draft instead of overwriting the composer with ''.
  if (isSimpleMode && remote.deleted === true) {
    const localDraft = readScopeLocal(state, readComposerDraft(key),
      draftAttachmentIds(readComposerDraftAttachments(key)));
    if (keepsSimpleModeDraftAcrossClear(state, localDraft)) return null;
  }
  const newerLocal = pending && compareDraftDeviceEdits(local, remote) > 0;
  if (newerLocal) {
    // Advance only the synchronized baseline; the real local edit stays intact.
    state.serverRevision = remote.revision;
    state.localRevision = remote.revision;
    state.lastSyncedText = remote.deleted ? '' : remote.text;
    state.lastSyncedAttachments = normalizeAttachmentDescriptors(remote.attachments);
    state.lastSyncedAttachmentIds = state.lastSyncedAttachments.map(item => item.attachment_id);
    state.serverDeleted = remote.deleted === true;
    state.conflict = null;
    state.syncStatus = 'syncing';
    persistDraftBaseline(state, key);
    notifyScopeListeners(state);
    return { ok: true, revision: remote.revision, needsSave: true, preserveLocal: true };
  }
  if (ticket && submittedEdit && compareDraftDeviceEdits(remote, submittedEdit) === 0) {
    // A save acknowledgement confirms the submitted edit. Transient composer
    // clearing is neither a new input nor permission to refill the editor.
    const decision = completeDraftOperation(state, ticket, remote, {
      readLocal: () => readScopeLocal(state, submittedEdit.snapshot.text, submittedEdit.snapshot.attachmentIds),
      applyLocal: () => {},
    });
    if (decision.kind === 'acknowledged') {
      persistDraftBaseline(state, key);
      if (!state.getCurrentText && !state.getCurrentAttachmentIds) {
        writeComposerDraftFromServer(key, remote.deleted ? '' : remote.text,
          normalizeAttachmentDescriptors(remote.attachments), remote.updated_at);
      }
      notifyScopeListeners(state);
      return { ok: true, revision: state.serverRevision, needsSave: decision.needsSave === true };
    }
    return { ok: false, stale: true };
  }
  const remoteText = remote.deleted ? '' : remote.text;
  const remoteAttachments = normalizeAttachmentDescriptors(remote.attachments);
  const currentLocal = readScopeLocal(state, readComposerDraft(key),
    draftAttachmentIds(readComposerDraftAttachments(key)));
  if (!state.conflict && remote.revision === state.serverRevision
      && remoteText === state.lastSyncedText
      && JSON.stringify(remoteAttachments) === JSON.stringify(state.lastSyncedAttachments)
      && currentLocal.text === remoteText
      && sameIds(currentLocal.attachmentIds, remoteAttachments.map(item => item.attachment_id))) {
    // A repeated observation is not another editor adoption. Still persist a
    // pending -> confirmed transition when the content has converged.
    state.syncStatus = remote.deleted || (!remoteText && !remoteAttachments.length) ? 'idle' : 'saved';
    persistDraftBaseline(state, key);
    notifyScopeListeners(state);
    return { ok: true, converged: true, remoteExists: !remote.deleted && Boolean(remoteText || remoteAttachments.length),
      remoteDeleted: remote.deleted === true, revision: remote.revision };
  }
  const remoteAttachmentIds = remoteAttachments.map(item => item.attachment_id);
  if (!pending && local && compareDraftDeviceEdits(local, remote) === 0
      && currentLocal.text !== '' && readComposerDraftActivity(key) === null
      && (currentLocal.text !== remoteText || !sameIds(currentLocal.attachmentIds, remoteAttachmentIds))) {
    // A failed-send local recovery colliding with a newer persisted draft on this
    // device must stay visible and raise a conflict instead of auto-uploading or
    // silently discarding the recovered text on reload.
    state.serverRevision = remote.revision;
    state.localRevision = remote.revision;
    state.lastSyncedText = remoteText;
    state.lastSyncedAttachments = remoteAttachments;
    state.lastSyncedAttachmentIds = remoteAttachmentIds;
    state.serverDeleted = remote.deleted === true;
    state.conflict = {
      remoteText,
      remoteRevision: remote.revision,
      remoteUpdatedAt: remote.updated_at,
      remoteAttachments,
      remoteAttachmentIds,
      remoteDeleted: remote.deleted === true,
    };
    state.syncStatus = 'conflict';
    notifyScopeListeners(state);
    return {
      ok: false,
      conflict: true,
      remoteText,
      remoteRevision: remote.revision,
      remoteAttachments,
    };
  }
  const snapshot = adoptResponseSnapshot(state, key, remote, '', []);
  state.syncStatus = snapshot.deleted || (!snapshot.text && !snapshot.attachmentIds.length) ? 'idle' : 'saved';
  notifyScopeListeners(state, { adoptedText: snapshot.text, adoptedAttachments: snapshot.adoptedAttachments });
  return { ok: true, adopted: true, remoteExists: !snapshot.deleted && Boolean(snapshot.text || snapshot.attachmentIds.length),
    remoteDeleted: snapshot.deleted, revision: remote.revision, text: snapshot.text };
}

async function performDraftSync(state, key, text, attachmentIds, diagnostics = {}) {
  while (state.composition) await state.composition.pending;
  if (state.hasUnflushedDeviceEdit) flushDraftDeviceEdit(state, key);
  let safeText = typeof text === 'string' ? text : '';
  let safeAttachmentIds = Array.isArray(attachmentIds) ? [...attachmentIds] : [];
  const journal = currentDraftDeviceEdit(state, key);
  const capturedEdit = diagnostics.deviceEdit;
  const deviceEdit = capturedEdit
    ? (journal && compareDraftDeviceEdits(journal, capturedEdit) > 0 ? journal : capturedEdit)
    : latestDraftDeviceEdit(state, key, draftEditSnapshot(state, key, safeText, safeAttachmentIds));
  refreshLocalDeviceEdit(state);
  safeText = deviceEdit.snapshot.text;
  safeAttachmentIds = [...deviceEdit.snapshot.attachmentIds];
  if (state.conflict) {
    state.syncStatus = 'conflict';
    notifyScopeListeners(state);
    return {
      ok: false,
      conflict: true,
      remoteText: state.conflict.remoteText,
      remoteRevision: state.conflict.remoteRevision,
      remoteAttachments: state.conflict.remoteAttachments,
      remoteDeleted: state.conflict.remoteDeleted === true,
    };
  }
  if (
    safeText === state.lastSyncedText
    && sameIds(safeAttachmentIds, state.lastSyncedAttachmentIds)
    && !state.conflict
    && (safeText !== '' || safeAttachmentIds.length > 0 || state.serverRevision === 0)
  ) {
    state.syncStatus = safeText || safeAttachmentIds.length ? 'saved' : 'idle';
    persistDraftBaseline(state, key);
    notifyScopeListeners(state);
    return { ok: true, revision: state.serverRevision };
  }

  const ticket = beginDraftOperation(
    state,
    'save',
    () => readScopeLocal(state, safeText, safeAttachmentIds),
    { text: safeText, attachmentIds: safeAttachmentIds },
  );
  state.syncStatus = 'syncing';
  notifyScopeListeners(state);
  const mutation = {
    base_revision: state.localRevision,
    client_mutation_id: generateMutationId(),
    editor_client_id: getEditorClientId(),
    device_id: deviceEdit.device_id, edit_order: deviceEdit.edit_order, edit_id: deviceEdit.edit_id,
    text: safeText,
    attachment_ids: safeAttachmentIds,
    ...(state.serverDeleted && (safeText !== '' || safeAttachmentIds.length > 0)
      ? { revive_deleted: true } : {}),
  };

  try {
    const operation = diagnostics.operation || (
      !safeText && safeAttachmentIds.length === 0 && state.serverRevision > 0
        ? 'delete'
        : state.serverDeleted ? 'revive' : 'save'
    );
    const { status, data } = await callSyncEndpoint([{
        scope_token: state.scopeToken,
        known_revision: state.serverRevision,
        mutation,
      }], { ...diagnostics, operation });
      while (state.composition) {
        await state.composition.pending;
      }
      const respScope = Array.isArray(data?.scopes) ? data.scopes[0] : null;

      if (status === 200 && data.ok && respScope) {
        const deviceDecision = reconcileDeviceDraft(state, key, respScope, { ticket, submittedEdit: deviceEdit });
        if (deviceDecision) return deviceDecision;
        const decision = completeDraftOperation(state, ticket, respScope, {
          readLocal: () => readScopeLocal(state, safeText, safeAttachmentIds),
          applyLocal: () => {},
        });
        if (decision.kind === 'acknowledged') {
          persistDraftBaseline(state, key);
          if (
            decision.needsSave !== true
            && !state.getCurrentText
            && !state.getCurrentAttachmentIds
          ) {
            writeComposerDraftFromServer(
              key,
              respScope.deleted === true ? '' : respScope.text || safeText,
              normalizeAttachmentDescriptors(respScope.attachments),
              respScope.updated_at,
            );
          }
          notifyScopeListeners(state);
          return {
            ok: true,
            revision: state.serverRevision,
            needsSave: decision.needsSave === true,
          };
        }
        if (decision.kind === 'conflict') {
          notifyScopeListeners(state);
          return {
            ok: false,
            conflict: true,
            remoteText: state.conflict.remoteText,
            remoteRevision: state.conflict.remoteRevision,
            remoteAttachments: state.conflict.remoteAttachments,
            remoteDeleted: state.conflict.remoteDeleted === true,
          };
        }
        state.syncStatus = 'offline';
        notifyScopeListeners(state);
        return { ok: false, stale: true };
      }

    if ((status === 409 || data.error_code === 'draft_conflict') && respScope?.conflict) {
        const decision = completeDraftOperation(
          state,
          ticket,
          { ...respScope, conflict: true },
          {
            readLocal: () => readScopeLocal(state, safeText, safeAttachmentIds),
            applyLocal: () => {},
          },
        );
        notifyScopeListeners(state);
        return {
          ok: false,
          conflict: true,
          remoteText: decision.conflict?.remoteText || '',
          remoteRevision: decision.conflict?.remoteRevision || 0,
          remoteAttachments: decision.conflict?.remoteAttachments || [],
          remoteDeleted: decision.conflict?.remoteDeleted === true,
        };
      }

    state.syncStatus = 'offline';
    notifyScopeListeners(state);
    return { ok: false, error: data?.error || 'sync_failed' };
  } catch {
    state.syncStatus = 'offline';
    notifyScopeListeners(state);
    return { ok: false, offline: true };
  }
}

export async function syncDraftToServer(
  scopeToken,
  key,
  text,
  { immediate = false, attachmentIds = [], operation: operationName = '' } = {},
) {
  if (!scopeToken) return { ok: false };
  const state = getScopeState(scopeToken, key);
  cancelDebounce(state);
  if (state.composition) return { ok: false, deferred: true };
  const requestedAt = performanceNow();
  const deviceEdit = latestDraftDeviceEdit(state, key, draftEditSnapshot(state, key, text, attachmentIds));
  let queuedAt = requestedAt;
  const operation = () => performDraftSync(state, key, text, attachmentIds, {
    deviceEdit,
    operation: operationName,
    debounceWaitMs: Math.max(0, queuedAt - requestedAt),
    queueWaitMs: Math.max(0, performanceNow() - queuedAt),
  });
  if (immediate) return enqueueScopeOperation(state, operation);

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      state.debounceTimer = null;
      queuedAt = performanceNow();
      void enqueueScopeOperation(state, operation).then(resolve);
    }, 750);
    state.debounceTimer = { timer, resolve };
  });
}

// Recover only a confirmed server handoff after volatile attachment state was
// lost on reload. A mounted editor or changed text remains authoritative.
export function recoverDraftAttachmentHandoff(scopeToken, key, staged) {
  const state = getScopeState(scopeToken, key);
  return enqueueScopeOperation(state, async () => {
    if (state.getCurrentText || readComposerDraftAttachments(key).length) return null;
    if (state.serverRevision && !readDraftJournal(key)?.pending) return null;
    const localText = readComposerDraft(key);
    const beforeRevision = state.serverRevision;
    try {
      const {status,data} = await callSyncEndpoint([{scope_token:scopeToken,known_revision:0}],{operation:'file_share_recovery'});
      const snapshot = data?.scopes?.[0];
      if (status !== 200 || !data.ok || !snapshot || snapshot.deleted) return {ok:false};
      const descriptors = normalizeAttachmentDescriptors(snapshot.attachments);
      const local = readDraftJournal(key);
      if (snapshot.text !== localText && snapshot.device_id === draftDeviceId()
          && local?.pending && local.snapshot.text === localText
          && compareDraftDeviceEdits(local, snapshot) > 0
          && staged.every(item => descriptors.some(remote => remote.attachment_id === item.attachment?.attachment_id))) {
        const decision = reconcileDeviceDraft(state, key, snapshot);
        if (decision?.needsSave) {
          return performDraftSync(state, key, local.snapshot.text, local.snapshot.attachmentIds,
            { operation: 'file_share_recovery_newer_local' });
        }
      }
      if (snapshot.text !== localText
        || !staged.every(item => descriptors.some(remote => remote.attachment_id === item.attachment?.attachment_id))
        || state.getCurrentText || state.serverRevision !== beforeRevision
        || readComposerDraft(key) !== localText || readComposerDraftAttachments(key).length) return {ok:false};
      const adopted = adoptResponseSnapshot(state,key,snapshot,snapshot.text,descriptors.map(item=>item.attachment_id));
      state.syncStatus = 'saved';
      notifyScopeListeners(state,{adoptedText:snapshot.text,adoptedAttachments:adopted.adoptedAttachments});
      return {ok:true};
    } catch { return {ok:false}; }
  });
}

// Keep a handoff in the same serialized scope writer as the composer.
export function appendDraftAttachmentsAndSync(scopeToken, key, staged, {isCurrent = () => true, text} = {}) {
  const state = getScopeState(scopeToken, key);
  cancelDebounce(state);
  return enqueueScopeOperation(state, async () => {
    if (!isCurrent()) return {ok:false, targetChanged:true};
    if (state.conflict) return {ok:false, conflict:true};
    if (text !== undefined && (state.composition || state.pendingSends?.size)) return {ok:false, deferred:true};
    const cached = readComposerDraftAttachments(key);
    const local = readScopeLocal(state, readComposerDraft(key), draftAttachmentIds(cached));
    // A mounted editor is authoritative. Refuse an inconsistent cache instead of
    // replacing its newer selection with the handoff's older snapshot.
    if (!sameIds(local.attachmentIds, draftAttachmentIds(cached))) return {ok:false, stale:true};
    const ids = new Set(draftAttachmentIds(cached));
    const all = [...cached, ...staged.filter(item => !ids.has(item.attachment?.attachment_id))];
    const bytes = all.reduce((sum,item) => sum + Number(item.attachment?.size || item.file?.size || 0),0);
    if (all.length > MAX_CHAT_DRAFT_ATTACHMENTS || bytes > MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES) {
      return {ok:false, attachmentLimit:true};
    }
    const nextText = text ? (local.text ? local.text + '\n\n' : '') + text : local.text;
    if (nextText.length > MAX_DRAFT_TEXT_LENGTH) return {ok:false, textLimit:true};
    const previousEdit = state.deviceEdit;
    const previousRestore = state.restorePendingDeviceEdit;
    recordDraftDeviceEdit(state, key, draftEditSnapshot(state, key, nextText, draftAttachmentIds(all), all));
    if (state.journalPersistenceFailed && text !== undefined) {
      state.deviceEdit = previousEdit;
      state.restorePendingDeviceEdit = previousRestore;
      return {ok:false, storageFailed:true};
    }
    if (text) writeComposerDraft(key, nextText);
    writeComposerDraftAttachments(key, all);
    noteLocalDraftEdit(state);
    notifyScopeListeners(state, {adoptedAttachments:all, ...(text && {adoptedText:nextText})});
    if (text !== undefined) {
      const result = await performDraftSync(state, key, nextText, draftAttachmentIds(all), {operation:'draft_append'});
      // `applied` means the server now owns this content; a failed sync (offline, 5xx,
      // conflict) keeps the local cache but must not let callers drop the source copy.
      return {...result, applied: result?.ok === true};
    }
    const latest = readScopeLocal(state, readComposerDraft(key), draftAttachmentIds(all));
    return performDraftSync(state, key, latest.text, latest.attachmentIds, {operation:'file_share_append'});
  });
}

export async function stageDraftAttachments(scopeToken, files) {
  if (!scopeToken || !Array.isArray(files) || files.length === 0) return [];
  const form = new FormData();
  form.append('scope_token', scopeToken);
  for (const file of files) form.append('files', file, file.name);
  const response = await fetch('/api/chat/drafts/attachments', { method: 'POST', body: form });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok !== true) {
    throw new Error(data.error_code || data.error || `HTTP ${response.status}`);
  }
  return draftAttachmentsFromDescriptors(data.attachments);
}

// The fixed-copy capture route lives under the synchronized draft router.
// Keep the browser and the server on one shared constant.
export const PATH_ATTACHMENT_SNAPSHOTS_ENDPOINT = '/api/chat/drafts/path-attachment-snapshots';

// Capture fixed copies of locally selected files. The server verifies the
// native selection proof and the selected object identity before reading any
// bytes, then stores an immutable copy in the same private draft attachment
// store as Upload files.
export async function capturePathSnapshots(scopeToken, records) {
  if (!scopeToken || !Array.isArray(records) || !records.length) return [];
  const response = await fetch(PATH_ATTACHMENT_SNAPSHOTS_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify({ scope_token: scopeToken, attachments: records }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok !== true) {
    throw new Error(data.error_code || data.error || `HTTP ${response.status}`);
  }
  const captured = draftAttachmentsFromDescriptors(data.attachments);
  if (captured.length !== records.length) throw new Error('draft_attachment_response_invalid');
  return captured;
}

export async function readDraftAttachmentBlob(scopeToken, attachmentId) {
  const response = await fetch('/api/chat/drafts/attachments/content', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify({ scope_token: scopeToken, attachment_id: attachmentId }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

async function performPull(
  state,
  key,
  currentLocalText,
  currentAttachmentIds,
  isSimpleMode,
  diagnostics = {},
) {
  while (state.composition) await state.composition.pending;
  if (deferDraftPullDuringSend(state)) return { remoteExists: false, deferred: true };
  const localJournal = readDraftJournal(key);
  const localSnapshot = draftEditSnapshot(state, key, currentLocalText, currentAttachmentIds);
  // Older callers wrote the local cache before asking to reconnect. Preserve
  // that explicit text edit. Attachment intent is journaled at the user action;
  // an empty or stale volatile attachment cache after remount is not a new edit.
  if (localJournal && !localJournal.pending
      && localSnapshot.text !== localJournal.snapshot.text
      && readComposerDraft(key) === currentLocalText
      && (localSnapshot.text === '' || readComposerDraftActivity(key) !== null)) {
    recordDraftDeviceEdit(state, key, localSnapshot);
  }
  const ticket = beginDraftOperation(
    state,
    'pull',
    () => readScopeLocal(state, currentLocalText, currentAttachmentIds),
  );
  try {
    // A reconnect recovers every open conversation at once: one batched request
    // answers this scope, so a phone re-opening its event stream no longer fires
    // one pull per Agent.
    const { status, data } = diagnostics.prefetched
      ? { status: 200, data: { ok: true, scopes: [diagnostics.prefetched] } }
      : await callSyncEndpoint([{
        scope_token: state.scopeToken,
        known_revision: state.serverRevision,
      }], { ...diagnostics, operation: diagnostics.operation || 'pull' });
    while (state.composition) {
      await state.composition.pending;
    }
    if (status !== 200 || !data.ok) return {remoteExists:false, error:true};
    const respScope = Array.isArray(data?.scopes) ? data.scopes[0] : null;
    if (!respScope) return { remoteExists: false };
    if (deferDraftPullDuringSend(state)) return { remoteExists: false, deferred: true };

    const deviceDecision = reconcileDeviceDraft(state, key, respScope, { isSimpleMode });
    if (deviceDecision) {
      if (deviceDecision.needsSave) {
        const current = readScopeLocal(state, readComposerDraft(key),
          draftAttachmentIds(readComposerDraftAttachments(key)));
        const journal = currentDraftDeviceEdit(state, key);
        const local = journal?.pending ? journal.snapshot : current;
        const saved = await performDraftSync(state, key, local.text, local.attachmentIds, { operation: 'same_device_reconnect' });
        return { ...saved, synchronizedLocal: saved.ok === true, remoteDeleted: state.serverDeleted,
          remoteExists: !state.serverDeleted && Boolean(local.text || local.attachmentIds.length) };
      }
      return deviceDecision;
    }
    const remoteRevision = respScope.revision || 0;
    const remoteText = respScope.text || '';
    const remoteAttachments = normalizeAttachmentDescriptors(respScope.attachments);
    const remoteAttachmentIds = remoteAttachments.map((attachment) => attachment.attachment_id);
    const remoteUpdatedAt = respScope.updated_at ?? null;
    const remoteDeleted = respScope.deleted === true;
    const remoteExists = remoteRevision > 0 && (remoteText.trim() || remoteAttachmentIds.length > 0);
    const latestLocal = readScopeLocal(state, currentLocalText, currentAttachmentIds);
    const localChangedWhilePending = state.localEditSeq !== ticket.editSeq
      || !sameLocalDraft(latestLocal, ticket.local);
    currentLocalText = latestLocal.text;
    currentAttachmentIds = latestLocal.attachmentIds;

    if (remoteDeleted) {
      const localMatchesSynced = currentLocalText === state.lastSyncedText
        && sameIds(currentAttachmentIds, state.lastSyncedAttachmentIds);
      const localIsEmpty = !currentLocalText && currentAttachmentIds.length === 0;
      if (keepsSimpleModeDraftAcrossClear(state, latestLocal)) {
        rebaseSimpleModeClear(state, key, respScope);
        const synchronized = await performDraftSync(
          state, key, currentLocalText, currentAttachmentIds,
          { operation: 'simple_clear_sync' },
        );
        return {
          ...synchronized,
          remoteExists: !state.serverDeleted,
          remoteDeleted: state.serverDeleted === true,
          synchronizedLocal: synchronized.ok === true,
        };
      }
      if (
        state.serverDeleted
        && remoteRevision === state.serverRevision
        && !state.conflict
        && !localIsEmpty
        && !localMatchesSynced
      ) {
        // This editor already acknowledged this clear (for example after send).
        // A remount may pull before the next autosave; preserve its new input.
        // A newer or previously unseen deletion still follows conflict handling.
        const synchronized = await performDraftSync(
          state, key, currentLocalText, currentAttachmentIds,
          { operation: 'reconnect_sync' },
        );
        return {
          ...synchronized,
          remoteExists: !state.serverDeleted,
          remoteDeleted: state.serverDeleted === true,
          synchronizedLocal: synchronized.ok === true,
        };
      }
      const localActivity = readComposerDraftActivity(key);
      const deletedAt = Date.parse(remoteUpdatedAt || '');
      const localPredatesDeletion = localActivity === null
        || (Number.isFinite(deletedAt) && localActivity <= deletedAt);
      // A journaled edit is explicit unsaved intent. Device/server clocks and
      // the later deletion time cannot turn it into discardable stale cache.
      const pendingLocal = currentDraftDeviceEdit(state, key)?.pending === true
        && !localIsEmpty && !localMatchesSynced;
      if (!localChangedWhilePending
        && (localIsEmpty || localMatchesSynced || (localPredatesDeletion && !pendingLocal))) {
        const snapshot = adoptResponseSnapshot(state, key, respScope, '', []);
        state.syncStatus = 'idle';
        notifyDraftChanged(key);
        notifyScopeListeners(state, { adoptedText: '', adoptedAttachments: snapshot.adoptedAttachments });
        return { remoteExists: false, remoteDeleted: true, adopted: true, revision: remoteRevision };
      }
      state.serverRevision = remoteRevision;
      state.localRevision = remoteRevision;
      state.serverDeleted = true;
      state.conflict = {
        remoteText: '', remoteRevision, remoteUpdatedAt,
        remoteAttachments: [], remoteAttachmentIds: [], remoteDeleted: true,
      };
      state.syncStatus = 'conflict';
      notifyScopeListeners(state);
      return { remoteExists: false, remoteDeleted: true, conflict: true, remoteText: '', remoteRevision,
        remoteAttachments: [] };
    }

    if (!remoteExists) {
      if ((currentLocalText?.trim() || currentAttachmentIds.length > 0) && !state.serverRevision) {
        await performDraftSync(state, key, currentLocalText, currentAttachmentIds, {
          operation: 'legacy_migration',
        });
        return { remoteExists: false, migrated: true };
      }
      return { remoteExists: false };
    }

    if (isSimpleMode) {
      state.serverRevision = remoteRevision;
      state.localRevision = remoteRevision;
      state.lastSyncedText = remoteText;
      state.lastSyncedAttachmentIds = remoteAttachmentIds;
      state.lastSyncedAttachments = remoteAttachments;
      state.serverDeleted = false;
      state.conflict = null;
      state.syncStatus = 'saved';
      const simpleAvailable = {
        remoteText,
        remoteRevision,
        remoteAttachments,
        remoteAttachmentIds,
      };
      notifyScopeListeners(state, { simpleAvailable });
      return { remoteExists: true, simpleAvailable: true, ...simpleAvailable };
    }

    const localMatchesSynced = currentLocalText === state.lastSyncedText
      && sameIds(currentAttachmentIds, state.lastSyncedAttachmentIds);
    const localMatchesRemote = currentLocalText === remoteText
      && sameIds(currentAttachmentIds, remoteAttachmentIds);
    if (localMatchesRemote) {
      adoptResponseSnapshot(state, key, respScope, remoteText, remoteAttachmentIds);
      state.syncStatus = 'saved';
      notifyScopeListeners(state);
      return { remoteExists: true, adopted: false, converged: true };
    }
    if (localMatchesSynced && !localChangedWhilePending) {
      const snapshot = adoptResponseSnapshot(
        state,
        key,
        respScope,
        remoteText,
        remoteAttachmentIds,
      );
      state.syncStatus = 'saved';
      notifyDraftChanged(key);
      notifyScopeListeners(state, {
        adoptedText: remoteText,
        adoptedAttachments: snapshot.adoptedAttachments,
      });
      return {
        remoteExists: true,
        adopted: true,
        text: remoteText,
        attachments: snapshot.adoptedAttachments,
        revision: remoteRevision,
      };
    }

    const isFailedSendRecovery = currentLocalText !== '' && readComposerDraftActivity(key) === null;
    if (remoteRevision === state.serverRevision && !state.conflict && !isFailedSendRecovery) {
      const synchronized = await performDraftSync(
        state,
        key,
        currentLocalText,
        currentAttachmentIds,
        { operation: 'reconnect_sync' },
      );
      return {
        ...synchronized,
        remoteExists: !state.serverDeleted
          && Boolean(currentLocalText?.trim() || currentAttachmentIds.length > 0),
        remoteDeleted: state.serverDeleted === true,
        synchronizedLocal: synchronized.ok === true,
      };
    }

    state.conflict = {
      remoteText,
      remoteRevision,
      remoteUpdatedAt,
      remoteAttachments,
      remoteAttachmentIds,
      remoteDeleted: false,
    };
    state.syncStatus = 'conflict';
    notifyScopeListeners(state);
    return {
      remoteExists: true,
      conflict: true,
      remoteText,
      remoteRevision,
      remoteAttachments,
    };
  } catch {
    return { remoteExists: false, offline: true };
  }
}

export async function pullDraftFromServer(
  scopeToken,
  key,
  currentLocalText = '',
  { isSimpleMode = false, attachmentIds = [], prefetched = null } = {},
) {
  if (!scopeToken) return { remoteExists: false };
  const state = getScopeState(scopeToken, key);
  const request = { key, currentLocalText, attachmentIds, isSimpleMode, prefetched, queuedAt: performanceNow() };
  if (state.pullFlight) {
    // A read already queued for the network must not be answered by a batch
    // snapshot that arrives later: the real pull stays required.
    if (state.pullFlight.request?.prefetched == null) request.prefetched = null;
    state.pullFlight.request = request;
    // A queued read already covers every invalidation before dispatch.
    if (state.pullFlight.started) state.pullFlight.dirty = true;
    return state.pullFlight.promise;
  }
  const flight = { request, dirty: false, started: false };
  state.pullFlight = flight;
  flight.promise = (async () => {
    let result;
    do {
      flight.started = false;
      result = await enqueueScopeOperation(state, () => {
        flight.started = true;
        flight.dirty = false;
        const latest = flight.request;
        return performPull(
          state, latest.key,
          state.getCurrentText ? state.getCurrentText() : latest.currentLocalText,
          state.getCurrentAttachmentIds ? state.getCurrentAttachmentIds() : latest.attachmentIds,
          latest.isSimpleMode,
          {
            operation: 'pull',
            queueWaitMs: Math.max(0, performanceNow() - latest.queuedAt),
            prefetched: latest.prefetched,
          },
        );
      });
      // Put the dirty follow-up behind mutations already queued.
    } while (flight.dirty && scopeStateMap.get(scopeToken) === state);
    if (state.pullFlight === flight) state.pullFlight = null;
    return result;
  })().finally(() => {
    if (state.pullFlight === flight) state.pullFlight = null;
  });
  return flight.promise;
}

export async function resolveDraftConflict(
  scopeToken,
  key,
  choice,
  localText,
  localAttachmentIds = [],
) {
  if (!scopeToken) return localText;
  const state = getScopeState(scopeToken, key);
  if (state.composition) {
    while (state.composition) await state.composition.pending;
    localText = state.getCurrentText?.() ?? localText;
    localAttachmentIds = state.getCurrentAttachmentIds?.() ?? localAttachmentIds;
  }
  const conflict = state.conflict;
  if (!conflict) return localText;

  if (choice === 'this') {
    state.localRevision = conflict.remoteRevision;
    state.serverRevision = conflict.remoteRevision;
    state.serverDeleted = conflict.remoteDeleted === true;
    // Rebase against the rejected remote snapshot, not the older baseline.
    // Otherwise choosing the old text can be mistaken for a no-op save.
    state.lastSyncedText = conflict.remoteText || '';
    state.lastSyncedAttachmentIds = [...(conflict.remoteAttachmentIds || [])];
    state.lastSyncedAttachments = [...(conflict.remoteAttachments || [])];
    state.conflict = null;
    recordComposerDraftLocalEdit(scopeToken, key, localText, localAttachmentIds);
    await syncDraftToServer(scopeToken, key, localText, {
      immediate: true,
      attachmentIds: localAttachmentIds,
      operation: 'conflict_keep_local',
    });
    return localText;
  }

  if (choice === 'other') {
    const chosenText = conflict.remoteText || '';
    state.serverRevision = conflict.remoteRevision;
    state.localRevision = conflict.remoteRevision;
    state.lastSyncedText = chosenText;
    state.lastSyncedAttachmentIds = [...(conflict.remoteAttachmentIds || [])];
    state.lastSyncedAttachments = [...(conflict.remoteAttachments || [])];
    state.serverDeleted = conflict.remoteDeleted === true;
    state.conflict = null;
    state.syncStatus = 'saved';
    persistDraftBaseline(state, key, { adopted: true });
    const adoptedAttachments = writeComposerDraftFromServer(
      key,
      chosenText,
      conflict.remoteAttachments || [],
      conflict.remoteUpdatedAt,
    );
    notifyDraftChanged(key);
    notifyScopeListeners(state, { adoptedText: chosenText, adoptedAttachments });
    return chosenText;
  }
  return localText;
}

export function draftHasNewerDeviceEdit(key, capturedContext) {
  const state = capturedContext?.scopeToken ? scopeStateMap.get(capturedContext.scopeToken) : null;
  const latest = currentDraftDeviceEdit(state, key);
  const captured = capturedContext?.deviceEdit;
  return Boolean(latest && captured && compareDraftDeviceEdits(latest, captured) > 0);
}

function deferDraftPullDuringSend(state) {
  if (!state.pendingSends?.size) return false;
  state.pullDeferredBySend = true;
  draftDiagnostic('pull.deferred', {
    scope_fingerprint: draftScopeFingerprint(state.scopeToken), reason: 'send_pending',
    pending_send_count: state.pendingSends.size,
  });
  return true;
}

// A temporary empty composer is not an edit. Keep both refresh entry points
// behind the same fence until send recovery or the accepted-send clear settles.
// Genuine input/storage events still record and display newer device edits.
export function beginComposerDraftSend(scopeToken, key) {
  if (!scopeToken) return () => {};
  const state = getScopeState(scopeToken, key);
  const owner = {};
  (state.pendingSends ||= new Set()).add(owner);
  return () => {
    if (!state.pendingSends.delete(owner) || state.pendingSends.size) return;
    if (!state.pullDeferredBySend || scopeStateMap.get(scopeToken) !== state) return;
    state.pullDeferredBySend = false;
    void pullDraftFromServer(scopeToken, key, readComposerDraft(key), {
      attachmentIds: draftAttachmentIds(readComposerDraftAttachments(key)),
      isSimpleMode: state.isSimpleMode?.() === true,
    });
  };
}

export function captureDraftSendContext(scopeToken, key) {
  if (!scopeToken) return { revision: 0, text: '', attachmentIds: [] };
  const state = getScopeState(scopeToken, key);
  return {
    scopeToken,
    key,
    revision: state.serverRevision,
    text: state.lastSyncedText,
    attachmentIds: [...state.lastSyncedAttachmentIds],
    deviceEdit: currentDraftDeviceEdit(state, key),
  };
}

export async function clearDraftAfterSend(scopeToken, key, capturedContext, { shouldClear } = {}) {
  if (!scopeToken) return;
  if (typeof shouldClear === 'function' && !shouldClear()) return;
  const state = getScopeState(scopeToken, key);
  const newest = currentDraftDeviceEdit(state, key);
  if (capturedContext?.deviceEdit && newest
      && compareDraftDeviceEdits(newest, capturedContext.deviceEdit) > 0) return;
  cancelDebounce(state);
  const queuedAt = performanceNow();

  return enqueueScopeOperation(state, async () => {
    while (state.composition) await state.composition.pending;
    if (typeof shouldClear === 'function' && !shouldClear()) return;
    const newer = currentDraftDeviceEdit(state, key);
    if (capturedContext?.deviceEdit && newer
        && compareDraftDeviceEdits(newer, capturedContext.deviceEdit) > 0) return;
    // Recheck the actual user edit before creating our deletion. Checking the
    // sent-edit guard after this write would reject our own new clear edit.
    const clearEdit = recordDraftDeviceEdit(state, key, { text: '', attachmentIds: [] });
    const clearEditSeq = state.localEditSeq;
    clearComposerDraft(key);
    const baseRevision = capturedContext?.revision ?? state.serverRevision;
    try {
      const { status, data } = await callSyncEndpoint([{
        scope_token: scopeToken,
        known_revision: state.serverRevision,
        mutation: {
          base_revision: baseRevision,
          client_mutation_id: generateMutationId(),
          editor_client_id: getEditorClientId(),
          device_id: clearEdit.device_id, edit_order: clearEdit.edit_order, edit_id: clearEdit.edit_id,
          text: '',
          attachment_ids: [],
        },
      }], {
        operation: 'delete_after_send',
        queueWaitMs: Math.max(0, performanceNow() - queuedAt),
      });
      while (state.composition) {
        await state.composition.pending;
      }

      // Compare against our own ordered clear, rather than the sent edit.
      // Nothing below may alter newer text/attachments/journal after either wait.
      const currentEdit = currentDraftDeviceEdit(state, key);
      if (scopeStateMap.get(scopeToken) !== state || state.localEditSeq !== clearEditSeq
          || (currentEdit && compareDraftDeviceEdits(currentEdit, clearEdit) > 0)) {
        return { ok: false, superseded: true, preserveLocal: true };
      }
      if (status === 200 && data.ok) {
        const respScope = data.scopes?.[0];
        if (respScope) {
          const decision = reconcileDeviceDraft(state, key, respScope);
          if (decision) return decision;
          if (respScope.text || respScope.attachments?.length) {
            const snapshot = adoptResponseSnapshot(state, key, respScope, '', []);
            state.syncStatus = 'saved';
            notifyScopeListeners(state, { adoptedText: snapshot.text, adoptedAttachments: snapshot.adoptedAttachments });
            return { ok: true, superseded: true };
          }
          state.serverRevision = respScope.revision;
          state.localRevision = respScope.revision;
          state.lastSyncedText = '';
          state.lastSyncedAttachmentIds = [];
          state.lastSyncedAttachments = [];
          state.serverDeleted = respScope.deleted === true;
          state.conflict = null;
          state.syncStatus = 'idle';
          persistDraftBaseline(state, key);
        }
      } else if (status === 409) {
        const respScope = data.scopes?.[0];
        if (respScope) {
          const responseAttachmentIds = normalizeAttachmentDescriptors(respScope.attachments)
            .map((attachment) => attachment.attachment_id);
          const snapshot = adoptResponseSnapshot(
            state,
            key,
            respScope,
            respScope.text || '',
            responseAttachmentIds,
          );
          state.syncStatus = 'saved';
          notifyDraftChanged(key);
          notifyScopeListeners(state, {
            adoptedText: snapshot.text,
            adoptedAttachments: snapshot.adoptedAttachments,
          });
        }
      }
      notifyScopeListeners(state);
    } catch {
      /* fail soft */
    }
  });
}

export function restoreDraftOnSendFailed(
  scopeToken,
  key,
  capturedContext,
  currentText,
  currentAttachments = [],
  { preserveRemoteConflict = false } = {},
) {
  if (!key) return;
  if (!scopeToken) {
    writeComposerDraft(key, currentText);
    writeComposerDraftAttachments(key, currentAttachments);
    return;
  }
  const state = getScopeState(scopeToken, key);
  const remoteRevision = Math.max(
    state.serverRevision,
    Number(state.conflict?.remoteRevision) || 0,
  );
  const currentAttachmentIds = draftAttachmentIds(currentAttachments);
  const remoteText = state.conflict?.remoteText ?? state.lastSyncedText;
  const remoteAttachments = state.conflict?.remoteAttachments ?? state.lastSyncedAttachments;
  const remoteAttachmentIds = state.conflict?.remoteAttachmentIds ?? state.lastSyncedAttachmentIds;
  const remoteDeleted = state.conflict?.remoteDeleted ?? state.serverDeleted;
  const synchronizedWithFailedSend = Boolean(
    capturedContext
    && remoteRevision > capturedContext.revision
    && remoteDeleted !== true
    && remoteText === currentText
    && sameIds(remoteAttachmentIds, currentAttachmentIds),
  );
  if (synchronizedWithFailedSend) {
    writeComposerDraft(key, currentText);
    writeComposerDraftAttachments(key, currentAttachments);
    state.serverRevision = remoteRevision;
    state.localRevision = remoteRevision;
    state.lastSyncedText = currentText;
    state.lastSyncedAttachmentIds = [...currentAttachmentIds];
    state.lastSyncedAttachments = [...remoteAttachments];
    state.serverDeleted = false;
    state.conflict = null;
    state.syncStatus = 'saved';
    notifyScopeListeners(state);
    return;
  }
  if (preserveRemoteConflict || (capturedContext && remoteRevision > capturedContext.revision)) {
    // Keep the failed send recoverable on this device while retaining the
    // newer server snapshot as the conflict choice. Omit activityAt so reload
    // does not auto-promote this recovery over the newer persisted draft.
    writeComposerDraft(key, currentText, undefined, { activityAt: null });
    writeComposerDraftAttachments(key, currentAttachments);
    state.conflict = {
      remoteText: state.conflict?.remoteText ?? state.lastSyncedText,
      remoteRevision,
      remoteUpdatedAt: state.conflict?.remoteUpdatedAt,
      remoteAttachments: state.conflict?.remoteAttachments ?? state.lastSyncedAttachments,
      remoteAttachmentIds: state.conflict?.remoteAttachmentIds ?? state.lastSyncedAttachmentIds,
      remoteDeleted: state.conflict?.remoteDeleted ?? state.serverDeleted,
    };
    state.syncStatus = 'conflict';
    notifyScopeListeners(state);
    return;
  }
  writeComposerDraft(key, currentText);
  writeComposerDraftAttachments(key, currentAttachments);
  state.lastSyncedText = currentText;
  state.lastSyncedAttachmentIds = currentAttachmentIds;
  notifyScopeListeners(state);
}

export async function syncAgentsDrafts(connectionId, agents = [], endpoint = '') {
  const agentIds = normalizedDraftAgentIds(agents);
  if (!connectionId || !agentIds.length) return;
  const requestKey = JSON.stringify([connectionId, endpoint, agentIds]);
  const existing = bulkSyncPromiseMap.get(requestKey);
  if (existing) return existing;

  const operation = (async () => {
    const scopesToQuery = [];
    const scopeMap = new Map();
    for (const agentId of agentIds) {
      const scopeToken = getComposerDraftScope(connectionId, agentId, endpoint);
      if (!scopeToken) continue;
      const key = composerDraftKey(connectionId, agentId, endpoint);
      const state = getScopeState(scopeToken, key);
      if (deferDraftPullDuringSend(state) || deferCompositionRefresh(state)) continue;
      scopeMap.set(scopeToken, { key, state });
      scopesToQuery.push({ scope_token: scopeToken, known_revision: state.serverRevision });
    }
    if (!scopesToQuery.length) return;

    try {
      let anyChanged = false;
      for (let offset = 0; offset < scopesToQuery.length; offset += MAX_CHAT_DRAFT_SYNC_SCOPES) {
        const batch = scopesToQuery.slice(offset, offset + MAX_CHAT_DRAFT_SYNC_SCOPES);
        const { status, data } = await callSyncEndpoint(batch, { operation: 'batch_refresh' });
        if (status !== 200 || !data.ok || !Array.isArray(data.scopes)) break;
        for (const scopeResp of data.scopes) {
        const entry = scopeMap.get(scopeResp.scope_token);
        if (!entry) continue;
        const { key, state } = entry;
        if (deferDraftPullDuringSend(state) || deferCompositionRefresh(state)) continue;
        const deviceDecision = reconcileDeviceDraft(state, key, scopeResp,
          { isSimpleMode: state.isSimpleMode?.() === true });
        if (deviceDecision) {
          if (deviceDecision.needsSave) {
            const local = currentDraftDeviceEdit(state, key)?.snapshot;
            if (local) await enqueueScopeOperation(state, () => performDraftSync(state, key, local.text, local.attachmentIds));
          }
          anyChanged ||= deviceDecision.adopted === true;
          continue;
        }
        const serverRev = scopeResp.revision || 0;
        if (serverRev > state.serverRevision) {
          const remoteDeleted = scopeResp.deleted === true;
          const remoteText = remoteDeleted ? '' : scopeResp.text || '';
          const remoteAttachments = normalizeAttachmentDescriptors(scopeResp.attachments);
          const remoteAttachmentIds = remoteAttachments
            .map((attachment) => attachment.attachment_id);
          // A background refresh sees every agent of the connection, so a
          // Simple Mode session that is simply resting on unsent text would
          // raise the conflict banner on every switch or refocus. Simple Mode
          // keeps the composer off the wire and offers the saved draft as a
          // suggestion instead (`performPull` does the same), so the differing
          // local text is the normal steady state, never a conflict.
          if (!remoteDeleted && state.isSimpleMode?.() === true) {
            state.serverRevision = serverRev;
            state.localRevision = serverRev;
            state.lastSyncedText = remoteText;
            state.lastSyncedAttachmentIds = remoteAttachmentIds;
            state.lastSyncedAttachments = remoteAttachments;
            state.serverDeleted = false;
            state.conflict = null;
            state.syncStatus = remoteText || remoteAttachmentIds.length ? 'saved' : 'idle';
            notifyScopeListeners(state, remoteText || remoteAttachmentIds.length
              ? { simpleAvailable: { remoteText, remoteRevision: serverRev, remoteAttachments, remoteAttachmentIds } }
              : {});
            anyChanged = true;
            continue;
          }
          const local = readScopeLocal(state, readComposerDraft(key),
            draftAttachmentIds(readComposerDraftAttachments(key)));
          const localText = local.text;
          const localAttachmentIds = local.attachmentIds;
          const localMatchesSynced = localText === state.lastSyncedText
            && sameIds(localAttachmentIds, state.lastSyncedAttachmentIds);
          const localMatchesRemote = localText === remoteText
            && sameIds(localAttachmentIds, remoteAttachmentIds);
          if (remoteDeleted && keepsSimpleModeDraftAcrossClear(state, local)) {
            // Saving the draft (instead of conflicting or dropping it) is the
            // same convergence the pull path uses for its reconnect case.
            rebaseSimpleModeClear(state, key, scopeResp);
            await enqueueScopeOperation(state, () => performDraftSync(
              state, key, localText, localAttachmentIds, { operation: 'simple_clear_sync' },
            ));
            anyChanged = true;
            continue;
          }
          const localActivity = readComposerDraftActivity(key);
          const deletedAt = Date.parse(scopeResp.updated_at || '');
          const newerLocalAfterDelete = remoteDeleted
            && (localText || localAttachmentIds.length > 0)
            && !localMatchesSynced
            && localActivity !== null
            && Number.isFinite(deletedAt)
            && localActivity > deletedAt;
          const pendingLocal = currentDraftDeviceEdit(state, key)?.pending === true
            && (localText || localAttachmentIds.length > 0) && !localMatchesSynced;
          const divergentLocal = remoteDeleted
            ? pendingLocal || newerLocalAfterDelete
            : !localMatchesSynced && !localMatchesRemote;
          if (divergentLocal) {
            state.serverRevision = serverRev;
            state.localRevision = serverRev;
            state.serverDeleted = remoteDeleted;
            state.conflict = {
              remoteText, remoteRevision: serverRev, remoteUpdatedAt: scopeResp.updated_at,
              remoteAttachments, remoteAttachmentIds, remoteDeleted,
            };
            state.syncStatus = 'conflict';
            notifyScopeListeners(state);
            continue;
          }
          const snapshot = adoptResponseSnapshot(
            state,
            key,
            scopeResp,
            remoteText,
            remoteAttachmentIds,
          );
          state.syncStatus = remoteDeleted ? 'idle' : 'saved';
          notifyScopeListeners(state, {
            adoptedText: snapshot.text,
            adoptedAttachments: snapshot.adoptedAttachments,
          });
          anyChanged = true;
        }
      }
      }
      if (anyChanged) notifyDraftChanged('');
    } catch {
      /* fail soft */
    }
  })();
  bulkSyncPromiseMap.set(requestKey, operation);
  try {
    return await operation;
  } finally {
    if (bulkSyncPromiseMap.get(requestKey) === operation) bulkSyncPromiseMap.delete(requestKey);
  }
}

// Recovery is a connection lifecycle signal, not a fabricated draft event.
// Read only the active connection's known agent drafts and mounted sessions.
function recoveryDraftScopes() {
  const providers = [...globalListeners].filter(item => item.getRecoveryConnection);
  const connections = [];
  for (const item of providers) {
    try {
      const value = item.getRecoveryConnection();
      if (value?.connectionId && value.enabled !== false) connections.push({
        ...value, endpoint: draftEndpointFingerprint(value.endpoint || ''),
        agents: new Set(normalizedDraftAgentIds(value.agents)),
      });
    } catch { /* A disappearing view is no longer a recovery owner. */ }
  }
  return [...scopeStateMap].filter(([scopeToken, state]) => {
    if (!providers.length) return state.listeners.size > 0;
    const parts = JSON.parse(scopeToken);
    return connections.some(connection => parts[1] === (connection.accountId || '')
      && parts[2] === connection.connectionId && parts[3] === connection.endpoint
      && connection.agents.has(parts[4]) && (parts.length === 5 || state.listeners.size > 0));
  });
}
// The recovery read is batched: a reconnect used to fire one pull per open
// conversation (25 requests at once on a phone) while the person was still
// typing. Each scope still decides for itself, from the response of that one
// request, whether to adopt, keep its newer local edit or raise a conflict.
async function recoverDraftScopes(scopes, owner) {
  for (let offset = 0; offset < scopes.length; offset += MAX_CHAT_DRAFT_SYNC_SCOPES) {
    if (owner !== draftRecoveryGeneration) return;
    const batch = scopes.slice(offset, offset + MAX_CHAT_DRAFT_SYNC_SCOPES);
    let responses;
    try {
      const { status, data } = await callSyncEndpoint(batch.map(([scopeToken, state]) => ({
        scope_token: scopeToken,
        known_revision: state.serverRevision,
      })), { operation: 'recovery_batch' });
      if (status !== 200 || !data?.ok || !Array.isArray(data.scopes)) continue;
      responses = new Map(data.scopes.map(scope => [scope?.scope_token, scope]));
    } catch {
      continue;
    }
    // A newer reconnect owns the recovery now: this batch is stale and must
    // not pull drafts over whatever that recovery already adopted.
    if (owner !== draftRecoveryGeneration) return;
    for (const [scopeToken, state] of batch) {
      const response = responses.get(scopeToken);
      if (!response) continue;
      void pullDraftFromServer(scopeToken, state.key, readComposerDraft(state.key), {
        attachmentIds: draftAttachmentIds(readComposerDraftAttachments(state.key)),
        isSimpleMode: state.isSimpleMode?.() === true,
        prefetched: response,
      });
    }
  }
}
function scheduleDraftRecovery() {
  if (draftRecoveryQueued) return;
  draftRecoveryQueued = true;
  const owner = draftRecoveryGeneration;
  queueMicrotask(() => {
    if (owner !== draftRecoveryGeneration) return;
    draftRecoveryQueued = false;
    if (!globalListeners.size) return;
    const scopes = recoveryDraftScopes();
    if (!scopes.length) return;
    void recoverDraftScopes(scopes, owner);
  });
}
function isDraftReplayReset(event) {
  if (event?.type !== 'canvas.events.reset' || typeof event.data !== 'string' || event.data.length > 8192) return false;
  try { return JSON.parse(event.data)?.type === 'canvas.events.reset'; }
  catch { return false; }
}

export function initGlobalDraftSync(onRemoteDraftChanged, {
  subscribe = subscribeWorkbenchEvent, getRecoveryConnection,
} = {}) {
  const subscription = {
    listener: typeof onRemoteDraftChanged === 'function' ? onRemoteDraftChanged : null,
    getRecoveryConnection: typeof getRecoveryConnection === 'function' ? getRecoveryConnection : null,
  };
  globalListeners.add(subscription);

  if (!globalUnsubscribe) {
    globalUnsubscribe = subscribe(['workbench.chat_draft.changed', 'canvas.events.reset'], (event) => {
      if (event?.type === 'canvas.events.reset') {
        if (isDraftReplayReset(event)) scheduleDraftRecovery();
        return;
      }
      const fingerprints = parseChatDraftChangedEvent(event)?.scope_fingerprints;
      if (Array.isArray(fingerprints)) {
        for (const [scopeToken, state] of scopeStateMap.entries()) {
          if (!fingerprints.includes(draftScopeFingerprint(scopeToken))) continue;
          const localText = state.getCurrentText ? state.getCurrentText() : readComposerDraft(state.key);
          const attachmentIds = state.getCurrentAttachmentIds
            ? state.getCurrentAttachmentIds()
            : draftAttachmentIds(readComposerDraftAttachments(state.key));
          void pullDraftFromServer(scopeToken, state.key, localText, {
            attachmentIds,
            isSimpleMode: state.isSimpleMode ? state.isSimpleMode() : false,
          });
        }
      }
      for (const { listener } of globalListeners) {
        if (!listener) continue;
        try {
          listener(event);
        } catch {
          /* fail soft */
        }
      }
    }, { onOpen: scheduleDraftRecovery });
  }

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    globalListeners.delete(subscription);
    if (globalListeners.size === 0 && globalUnsubscribe) {
      const unsubscribe = globalUnsubscribe;
      globalUnsubscribe = null;
      draftRecoveryGeneration += 1;
      draftRecoveryQueued = false;
      unsubscribe();
    }
  };
}
