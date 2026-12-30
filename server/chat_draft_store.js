import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { createChatUpload } from './chat_upload_parser.js';
import { fileURLToPath } from 'node:url';

import {
  CHAT_DRAFT_SCHEMA_VERSION,
  DEFAULT_DRAFT_EXPIRY_DAYS,
  MAX_CHAT_DRAFT_ATTACHMENTS,
  MAX_CHAT_DRAFT_ATTACHMENT_BYTES,
  MAX_CHAT_DRAFT_SCOPES,
  MAX_CHAT_DRAFT_SYNC_SCOPES,
  draftScopeFingerprint,
  validateDraftAttachmentIds,
  validateDraftMutation,
  validateDraftScopeToken,
  validateDraftDeviceEdit,
  compareDraftDeviceEdits,
  MAX_DRAFT_DEVICE_EDITORS,
} from '../shared/chat_draft_contract.js';
import { ChatDraftAttachmentStoreError } from './chat_draft_attachment_store.js';
import { writeDurableFile } from './state_file_durability.js';
import {
  ChatPathAttachmentError,
  identityMatches,
  localPathIdentity,
  validateChatPathAttachments,
  wslPathToWindows,
} from './chat_path_attachments.js';
import {
  createSelectionRevocationStore,
  loadOrCreateSelectionSecret,
  verifySelectionNotice,
  verifySelectionProof,
} from './chat_path_selection_authority.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKBENCH_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');

export class ChatDraftStoreError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ChatDraftStoreError';
    this.code = code;
    this.status = status;
  }
}

function fail(code, message, status = 400) {
  throw new ChatDraftStoreError(code, message, status);
}

function emptyState() {
  return {
    schema_version: CHAT_DRAFT_SCHEMA_VERSION,
    revision: 0,
    scopes: {},
  };
}

function emptyScopeResponse(scopeToken, extra = {}) {
  return {
    scope_token: scopeToken,
    revision: 0,
    text: '',
    attachments: [],
    updated_at: null,
    conflict: false,
    ...extra,
  };
}

function sameIds(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function safeJson(pathname) {
  try {
    return JSON.parse(fs.readFileSync(pathname, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new ChatDraftStoreError(
      'chat_draft_state_unreadable',
      'Workbench draft state is unreadable.',
      500,
    );
  }
}

function atomicJsonWrite(pathname, payload) {
  fs.mkdirSync(path.dirname(pathname), { recursive: true, mode: 0o700 });
  const temporary = `${pathname}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeDurableFile(temporary, `${JSON.stringify(payload, null, 2)}\n`);
    fs.renameSync(temporary, pathname);
    try {
      fs.chmodSync(pathname, 0o600);
    } catch {
      /* Windows permissions differ. */
    }
  } finally {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      /* Atomic rename removed it. */
    }
  }
}

function validateStoredDeviceEdits(record) {
  try {
    const current = validateDraftDeviceEdit(record);
    const entries = Object.entries(record.device_edits || {});
    if (entries.length > MAX_DRAFT_DEVICE_EDITORS) throw new TypeError('device_limit');
    const device_edits = Object.create(null);
    for (const [id, raw] of entries) {
      const edit = validateDraftDeviceEdit(raw);
      if (!edit || edit.device_id !== id) throw new TypeError('invalid_device');
      device_edits[id] = edit;
    }
    if (current) device_edits[current.device_id] = current;
    return { ...(current || {}), device_edits };
  } catch {
    fail('chat_draft_state_corrupt', 'Workbench draft device state is corrupt.', 500);
  }
}

function normalizeState(value, nowMs) {
  if (!value) return { state: emptyState(), pruned: false };
  if (
    value.schema_version !== CHAT_DRAFT_SCHEMA_VERSION ||
    !value.scopes ||
    typeof value.scopes !== 'object' ||
    Array.isArray(value.scopes) ||
    Object.keys(value.scopes).length > MAX_CHAT_DRAFT_SCOPES
  ) {
    fail('chat_draft_state_corrupt', 'Workbench draft state is corrupt.', 500);
  }
  const state = emptyState();
  let pruned = false;
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) {
    fail('chat_draft_state_corrupt', 'Workbench draft state contains an invalid revision.', 500);
  }
  state.revision = value.revision;
  for (const [rawScope, rawRecord] of Object.entries(value.scopes)) {
    let scopeToken;
    try {
      scopeToken = validateDraftScopeToken(rawScope);
    } catch {
      fail('chat_draft_state_corrupt', 'Workbench draft state contains an invalid scope.', 500);
    }
    if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) {
      fail('chat_draft_state_corrupt', 'Workbench draft state contains an invalid record.', 500);
    }
    const revision = rawRecord.revision;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision > state.revision) {
      fail('chat_draft_state_corrupt', 'Workbench draft state contains an invalid revision.', 500);
    }
    if (typeof rawRecord.text !== 'string' || typeof rawRecord.updated_at !== 'string') {
      fail('chat_draft_state_corrupt', 'Workbench draft state contains invalid draft data.', 500);
    }
    let attachmentIds;
    try {
      attachmentIds = validateDraftAttachmentIds(rawRecord.attachment_ids || []);
    } catch {
      fail('chat_draft_state_corrupt', 'Workbench draft state contains invalid attachment data.', 500);
    }
    const deleted = rawRecord.deleted === true;
    if (deleted && (rawRecord.text !== '' || attachmentIds.length > 0)) {
      fail('chat_draft_state_corrupt', 'Workbench draft state contains an invalid deletion marker.', 500);
    }
    const expiresAt = Number.isSafeInteger(rawRecord.expires_at) ? rawRecord.expires_at : 0;
    // Empty records have no scope state. Expired records are also removed from
    // the durable file after the entire state has been validated.
    if ((!deleted && rawRecord.text === '' && attachmentIds.length === 0)
        || (!deleted && expiresAt > 0 && expiresAt <= nowMs)) {
      pruned = true;
      continue;
    }
    state.scopes[scopeToken] = {
      scope_token: scopeToken,
      revision,
      updated_at: rawRecord.updated_at,
      text: rawRecord.text,
      attachment_ids: attachmentIds,
      last_mutation_id: typeof rawRecord.last_mutation_id === 'string' ? rawRecord.last_mutation_id : null,
      editor_client_id: typeof rawRecord.editor_client_id === 'string' ? rawRecord.editor_client_id : null,
      expires_at: expiresAt,
      deleted,
      ...(validateStoredDeviceEdits(rawRecord)),
    };
  }
  return { state, pruned };
}

function normalizeRequest(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.schema_version !== CHAT_DRAFT_SCHEMA_VERSION ||
    !Array.isArray(value.scopes) ||
    value.scopes.length > MAX_CHAT_DRAFT_SYNC_SCOPES
  ) {
    fail('chat_draft_request_invalid', 'Draft sync request is invalid.');
  }
  const seen = new Set();
  return value.scopes.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail('chat_draft_request_invalid', 'Draft sync scope is invalid.');
    }
    let scopeToken;
    try {
      scopeToken = validateDraftScopeToken(raw.scope_token);
    } catch {
      fail('draft_scope_invalid', 'Draft sync scope is invalid.');
    }
    if (seen.has(scopeToken)) {
      fail('chat_draft_request_invalid', 'Draft sync contains a duplicate scope.');
    }
    seen.add(scopeToken);

    let knownRevision = 0;
    if (raw.known_revision !== undefined) {
      if (!Number.isSafeInteger(raw.known_revision) || raw.known_revision < 0) {
        fail('chat_draft_request_invalid', 'known_revision is invalid.');
      }
      knownRevision = raw.known_revision;
    }

    let mutation = null;
    if (raw.mutation !== undefined && raw.mutation !== null) {
      try {
        mutation = validateDraftMutation(raw.mutation);
      } catch (err) {
        fail(err.code || 'chat_draft_request_invalid', err.message);
      }
    }

    return {
      scopeToken,
      knownRevision,
      mutation,
    };
  });
}

export class ChatDraftStore {
  constructor({ env = process.env, stateDir, filePath, now, onChange, attachmentStore = null } = {}) {
    const root = path.resolve(
      stateDir ||
        env.HASHI_WORKBENCH_STATE_DIR ||
        DEFAULT_WORKBENCH_STATE_DIR,
    );
    this.filePath = path.resolve(filePath || path.join(root, 'chat-draft-state.json'));
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.attachmentStore = attachmentStore;
  }

  attachmentDescriptions(scopeToken, attachmentIds, { touch = false } = {}) {
    if (!attachmentIds.length) return [];
    if (!this.attachmentStore) {
      fail('draft_attachment_unavailable', 'Synchronized draft attachments are unavailable.', 409);
    }
    try {
      return this.attachmentStore.describe(scopeToken, attachmentIds, { touch });
    } catch (error) {
      if (error instanceof ChatDraftAttachmentStoreError) {
        throw new ChatDraftStoreError(error.code, error.message, error.status);
      }
      throw error;
    }
  }

  scopeResponse(scopeToken, record, extra = {}) {
    if (!record) return emptyScopeResponse(scopeToken, extra);
    const attachmentIds = record.attachment_ids || [];
    return {
      scope_token: scopeToken,
      revision: record.revision,
      text: record.text,
      attachments: this.attachmentDescriptions(scopeToken, attachmentIds),
      updated_at: record.updated_at,
      conflict: false,
      ...(record.device_id ? {
        device_id: record.device_id, edit_order: record.edit_order, edit_id: record.edit_id,
      } : {}),
      ...(record.deleted ? { deleted: true } : {}),
      ...extra,
    };
  }

  load(nowMs = Date.parse(this.now())) {
    if (!Number.isFinite(nowMs)) {
      fail('chat_draft_clock_invalid', 'Workbench draft clock is invalid.', 500);
    }
    const { state, pruned } = normalizeState(safeJson(this.filePath), nowMs);
    if (pruned) atomicJsonWrite(this.filePath, state);
    return state;
  }

  sync(request) {
    const scopes = normalizeRequest(request);
    const nowIso = this.now();
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs)) {
      fail('chat_draft_clock_invalid', 'Workbench draft clock is invalid.', 500);
    }
    const state = this.load(nowMs);

    // Check capacity for new non-empty draft snapshots. Older clients omit
    // attachment_ids, so a non-empty text mutation remains the compatibility
    // signal that a new scope will be created.
    const newScopes = scopes.filter((item) => {
      if (!item.mutation || state.scopes[item.scopeToken]) return false;
      const attachmentIds = item.mutation.attachment_ids || [];
      return item.mutation.text !== '' || attachmentIds.length > 0;
    });
    if (Object.keys(state.scopes).length + newScopes.length > MAX_CHAT_DRAFT_SCOPES) {
      fail('draft_scope_limit', 'Workbench draft scope limit reached.', 409);
    }

    let changed = 0;
    const changedScopeTokens = [];
    const changedScopeFingerprints = [];
    const conflicts = [];
    const responseScopes = [];
    const releasedAttachments = [];
    let metadataChanged = false;

    for (const item of scopes) {
      const currentRecord = state.scopes[item.scopeToken] || null;
      const currentRevision = currentRecord ? currentRecord.revision : 0;
      const currentText = currentRecord ? currentRecord.text : '';
      const currentAttachmentIds = currentRecord?.attachment_ids || [];

      if (item.mutation) {
        const {
          base_revision,
          client_mutation_id,
          text,
          editor_client_id,
          attachment_ids: requestedAttachmentIds,
          revive_deleted,
        } = item.mutation;
        const deviceEdit = validateDraftDeviceEdit(item.mutation);
        const deviceEdits = Object.assign(Object.create(null), currentRecord?.device_edits || {});
        const previousEdit = deviceEdit ? deviceEdits[deviceEdit.device_id] : null;
        // Replayed or delayed writes are acknowledged with the current snapshot.
        // A stale body must not receive a fresh order merely because its base was refreshed.
        if (previousEdit && compareDraftDeviceEdits(deviceEdit, previousEdit) <= 0) {
          responseScopes.push(this.scopeResponse(item.scopeToken, currentRecord, { superseded: true }));
          continue;
        }
        if (deviceEdit) {
          if (!previousEdit && Object.keys(deviceEdits).length >= MAX_DRAFT_DEVICE_EDITORS) {
            fail('draft_device_limit', 'This draft has too many device editors.', 409);
          }
          deviceEdits[deviceEdit.device_id] = deviceEdit;
        }
        const sameDevice = Boolean(deviceEdit && currentRecord?.device_id === deviceEdit.device_id);
        const provenance = deviceEdit ? { ...deviceEdit, device_edits: deviceEdits }
          : { device_edits: deviceEdits };
        // Missing attachment_ids is a v1 compatibility mutation. Preserve
        // attachments during text edits, while an old-style empty mutation
        // still means clear the complete draft.
        const attachmentIds = requestedAttachmentIds === null
          ? (text === '' ? [] : currentAttachmentIds)
          : requestedAttachmentIds;

        // Idempotency: exact same mutation already recorded
        if (currentRecord && currentRecord.last_mutation_id === client_mutation_id) {
          responseScopes.push(this.scopeResponse(item.scopeToken, currentRecord));
          continue;
        }

        // Optimistic concurrency check
        if (base_revision !== currentRevision && (!sameDevice || base_revision > currentRevision)) {
          // Equal snapshots converge silently without error.
          if (text === currentText && sameIds(attachmentIds, currentAttachmentIds)) {
            if (deviceEdit && currentRecord) {
              currentRecord.device_edits = deviceEdits;
              metadataChanged = true;
            }
            responseScopes.push(this.scopeResponse(item.scopeToken, currentRecord));
            continue;
          }

          // Conflict: concurrent diverging edits
          const conflict = this.scopeResponse(item.scopeToken, currentRecord, {
            conflict: true,
            error_code: 'draft_conflict',
          });
          conflicts.push(conflict);
          responseScopes.push(conflict);
          continue;
        }

        // A deletion marker is a real synchronized revision. Recreating a
        // draft from it must be an explicit user edit made by a client that
        // observed that marker. This also prevents an older Workbench bundle
        // from auto-retrying stale text and resurrecting a deleted draft.
        if (currentRecord?.deleted && (text !== '' || attachmentIds.length > 0)
            && !revive_deleted && !sameDevice) {
          const conflict = this.scopeResponse(item.scopeToken, currentRecord, {
            conflict: true,
            error_code: 'draft_conflict',
          });
          conflicts.push(conflict);
          responseScopes.push(conflict);
          continue;
        }

        // Base revision matches: apply mutation
        if (text === '' && attachmentIds.length === 0) {
          // Explicit clear: retain a versioned tombstone so every device can
          // distinguish deletion from a scope that never had a draft.
          if (currentRecord?.deleted && !deviceEdit) {
            responseScopes.push(this.scopeResponse(item.scopeToken, currentRecord));
          } else if (currentRecord || deviceEdit) {
            if (currentAttachmentIds.length) {
              releasedAttachments.push([item.scopeToken, currentAttachmentIds]);
            }
            state.revision += 1;
            const tombstone = {
              scope_token: item.scopeToken,
              revision: state.revision,
              updated_at: nowIso,
              text: '',
              attachment_ids: [],
              last_mutation_id: client_mutation_id,
              editor_client_id: editor_client_id || null,
              ...provenance,
              expires_at: 0,
              deleted: true,
            };
            state.scopes[item.scopeToken] = tombstone;
            changed += 1;
            changedScopeTokens.push(item.scopeToken);
            changedScopeFingerprints.push(draftScopeFingerprint(item.scopeToken));
            responseScopes.push(this.scopeResponse(item.scopeToken, tombstone));
          } else {
            responseScopes.push(emptyScopeResponse(item.scopeToken));
          }
        } else {
          // Validate the complete attachment snapshot before committing the
          // draft revision, then extend the lifetime of every referenced blob.
          this.attachmentDescriptions(item.scopeToken, attachmentIds, { touch: true });
          state.revision += 1;
          const expiresAt = nowMs + DEFAULT_DRAFT_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
          const nextRecord = {
            scope_token: item.scopeToken,
            revision: state.revision,
            updated_at: nowIso,
            text,
            attachment_ids: attachmentIds,
            last_mutation_id: client_mutation_id,
            editor_client_id: editor_client_id || null,
            ...provenance,
            expires_at: expiresAt,
            deleted: false,
          };
          const removedAttachmentIds = currentAttachmentIds
            .filter((attachmentId) => !attachmentIds.includes(attachmentId));
          if (removedAttachmentIds.length) {
            releasedAttachments.push([item.scopeToken, removedAttachmentIds]);
          }
          state.scopes[item.scopeToken] = nextRecord;
          changed += 1;
          changedScopeTokens.push(item.scopeToken);
          changedScopeFingerprints.push(draftScopeFingerprint(item.scopeToken));
          responseScopes.push(this.scopeResponse(item.scopeToken, nextRecord));
        }
      } else {
        // Read-only check for this scope
        responseScopes.push(this.scopeResponse(item.scopeToken, currentRecord));
      }
    }

    if (changed > 0 || metadataChanged) atomicJsonWrite(this.filePath, state);
    if (changed > 0) {
      for (const [scopeToken, attachmentIds] of releasedAttachments) {
        try {
          this.attachmentStore?.release?.(scopeToken, attachmentIds);
        } catch {
          /* Expiry shortening is advisory; the draft state is authoritative. */
        }
      }
      try {
        this.onChange?.({
          revision: state.revision,
          changed_scopes: changedScopeTokens,
          scope_fingerprints: changedScopeFingerprints,
        });
      } catch {
        /* Invalidation is advisory; state already committed. */
      }
    }

    if (conflicts.length > 0) {
      return {
        ok: false,
        error_code: 'draft_conflict',
        error: 'Draft conflict: the saved draft changed elsewhere.',
        schema_version: CHAT_DRAFT_SCHEMA_VERSION,
        revision: state.revision,
        scopes: responseScopes,
      };
    }

    return {
      ok: true,
      schema_version: CHAT_DRAFT_SCHEMA_VERSION,
      revision: state.revision,
      scopes: responseScopes,
    };
  }
}

function draftRouterError(res, error, fallbackCode = 'chat_draft_sync_failed') {
  if (error instanceof multer.MulterError) {
    return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
      ok: false,
      error_code: error.code === 'LIMIT_FILE_SIZE' ? 'draft_attachment_too_large' : 'draft_attachments_invalid',
      error: error.code === 'LIMIT_FILE_SIZE'
        ? 'A draft attachment exceeds the Workbench limit.'
        : 'Draft attachment selection is invalid.',
    });
  }
  const known = error instanceof ChatDraftStoreError || error instanceof ChatDraftAttachmentStoreError;
  const validation = !known && typeof error?.code === 'string' && error.code.startsWith('draft_');
  return res.status(known ? error.status : validation ? 400 : 500).json({
    ok: false,
    error_code: known || validation ? error.code : fallbackCode,
    error: known ? error.message : validation ? 'Draft attachment request is invalid.' : 'Workbench draft sync failed.',
  });
}

function draftSyncRequestMetrics(body) {
  const scopes = Array.isArray(body?.scopes) ? body.scopes : [];
  let mutationCount = 0;
  let deletionCount = 0;
  let attachmentCount = 0;
  let textCharacters = 0;
  let reviveCount = 0;
  for (const scope of scopes) {
    const mutation = scope?.mutation;
    if (!mutation || typeof mutation !== 'object') continue;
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

export function createChatDraftRouter({
  store,
  attachmentStore = store?.attachmentStore,
  debugLog = null,
} = {}) {
  if (!store || typeof store.sync !== 'function') {
    throw new TypeError('createChatDraftRouter requires a ChatDraftStore');
  }
  const router = express.Router();

  // The native selection authority is the Electron main process. Its
  // short-lived selection proofs are verified with a secret shared through a
  // 0600 file in the Workbench state directory; browser-supplied paths,
  // attachment IDs and path_grant flags are never treated as authority.
  const selectionAuthority = attachmentStore
    ? loadOrCreateSelectionSecret({ stateDir: path.dirname(attachmentStore.root) })
    : null;
  const selectionRevocations = attachmentStore
    ? createSelectionRevocationStore({
      filePath: path.join(path.dirname(attachmentStore.root), 'chat-path-selection-revocations.json'),
    })
    : null;

  const attachmentUpload = createChatUpload({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_CHAT_DRAFT_ATTACHMENT_BYTES,
      files: MAX_CHAT_DRAFT_ATTACHMENTS,
    },
  }).array('files', MAX_CHAT_DRAFT_ATTACHMENTS);

  router.post('/sync', (req, res) => {
    const started = process.hrtime.bigint();
    const metrics = draftSyncRequestMetrics(req.body);
    const record = (event, details = {}) => debugLog?.record?.(`draft.sync.${event}`, {
      ...metrics,
      ...details,
      duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
    });
    try {
      res.set('Cache-Control', 'no-store');
      const result = store.sync(req.body);
      if (!result.ok && result.error_code === 'draft_conflict') {
        record('completed', { outcome: 'conflict', status: 409, revision: result.revision });
        return res.status(409).json(result);
      }
      record('completed', { outcome: 'ok', status: 200, revision: result.revision });
      return res.json(result);
    } catch (error) {
      record('failed', {
        outcome: 'error',
        status: Number(error?.status || 500),
        error_code: error?.code || 'chat_draft_sync_failed',
        exception_type: error?.constructor?.name || 'Error',
      });
      return draftRouterError(res, error);
    }
  });

  router.post('/attachments', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!attachmentStore) {
      return res.status(503).json({
        ok: false,
        error_code: 'draft_attachment_unavailable',
        error: 'Synchronized draft attachments are unavailable.',
      });
    }
    return attachmentUpload(req, res, (uploadError) => {
      if (uploadError) return draftRouterError(res, uploadError, 'draft_attachment_upload_failed');
      try {
        const attachments = attachmentStore.stageMany(req.body?.scope_token, req.files || []);
        return res.json({ ok: true, attachments });
      } catch (error) {
        return draftRouterError(res, error, 'draft_attachment_upload_failed');
      }
    });
  });

  router.post('/path-attachment-snapshots', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const pathError = (error) => {
      const known = error instanceof ChatPathAttachmentError;
      return res.status(known ? Number(error.status || 400) : 500).json({
        ok: false,
        error_code: known ? error.code : 'draft_attachment_capture_failed',
        error: known ? error.message : 'The fixed copy could not be captured.',
      });
    };
    if (!attachmentStore) {
      return res.status(503).json({
        ok: false,
        error_code: 'draft_attachment_unavailable',
        error: 'Synchronized draft attachments are unavailable.',
      });
    }
    try {
      const validated = validateChatPathAttachments(req.body?.attachments);
      if (!validated.length) {
        throw new ChatPathAttachmentError('attachment_manifest_invalid', 'No fixed-copy selections were provided.');
      }
      if (!selectionAuthority?.secret) {
        throw new ChatPathAttachmentError('attachment_reselect_required', 'Fixed-copy capture needs the native selection authority. Select the files again.');
      }
      const nowMs = Date.now();
      try {
        selectionRevocations.prune(nowMs);
      } catch {
        throw new ChatPathAttachmentError(
          'attachment_revocation_state_unreadable',
          'Fixed copies are temporarily unavailable because the released-selection records cannot be read.',
        );
      }
      const requestScope = draftScopeFingerprint(String(req.body?.scope_token || ''));
      for (const attachment of validated) {
        if (selectionRevocations.isRevoked(attachment.attachment_id)) {
          throw new ChatPathAttachmentError('attachment_reselect_required', 'The selected file grant was released. Select the files again for a fixed copy.');
        }
        // Recompute the proof payload in the issuer's (native picker)
        // namespace and verify the HMAC before reading any bytes. A fabricated
        // attachment ID, path or flag cannot produce a valid proof without the
        // local selection secret.
        const proofRecord = {
          attachment_id: attachment.attachment_id,
          owner_id: attachment.owner_id,
          resolved_path: wslPathToWindows(attachment.accessible_path) || attachment.accessible_path,
          target_identity: attachment.target_identity,
          is_dir: attachment.is_dir,
          reference_mode: attachment.reference_mode,
          issued_at_ms: attachment.issued_at_ms,
          usage_scope: attachment.usage_scope,
          selection_proof: attachment.selection_proof,
        };
        if (!attachment.target_identity || !verifySelectionProof(selectionAuthority.secret, proofRecord, { nowMs })) {
          throw new ChatPathAttachmentError('attachment_reselect_required', 'This selection has no current native selection proof. Select the files again to capture fixed copies.');
        }
        if (!attachment.usage_scope || draftScopeFingerprint(attachment.usage_scope) !== requestScope) {
          throw new ChatPathAttachmentError('attachment_reselect_required', 'This selection belongs to a different draft. Select the files again for this draft.');
        }
      }
      const snapshots = validated.map((attachment) => {
        if (attachment.reference_mode !== 'snapshot') {
          throw new ChatPathAttachmentError('attachment_reference_mode_invalid', 'Only fixed-copy selections can be captured here.');
        }
        if (attachment.is_dir) {
          throw new ChatPathAttachmentError('attachment_snapshot_folder_unsupported', 'Folders stay live references; select files for a fixed copy.');
        }
        if (attachment.changed_since_selection) {
          throw new ChatPathAttachmentError('attachment_changed', 'The selected file changed after it was chosen. Select it again for a fixed copy.');
        }
        // The signed identity is the authority from here on. Re-deriving it
        // from the path would let a replacement between the proof check and
        // the capture substitute bytes under a freshly computed identity.
        const verifiedIdentity = attachment.target_identity;
        if (!verifiedIdentity) {
          throw new ChatPathAttachmentError('attachment_reselect_required', 'This selection has no current native selection proof. Select the files again to capture fixed copies.');
        }
        // The whole tuple is compared, not device/inode alone: a re-created
        // file recycles the inode number and would otherwise look unchanged.
        const currentIdentity = localPathIdentity(attachment.accessible_path);
        if (!identityMatches(currentIdentity, verifiedIdentity)) {
          throw new ChatPathAttachmentError('attachment_changed', 'The selected file is no longer the object that was selected. Select it again for a fixed copy.');
        }
        return {
          source_path: attachment.accessible_path,
          name: attachment.name,
          media_type: attachment.media_type,
          size: attachment.size,
          selection_attachment_id: attachment.attachment_id,
          expected_identity: {
            device: verifiedIdentity.device,
            inode: verifiedIdentity.inode,
            size: verifiedIdentity.size,
            mtime_ns: verifiedIdentity.mtime_ns,
            ctime_ns: verifiedIdentity.ctime_ns,
          },
        };
      });
      const stored = await attachmentStore.stagePathSnapshots(req.body?.scope_token, snapshots);
      return res.json({ ok: true, attachments: stored });
    } catch (error) {
      return pathError(error);
    }
  });

  // Electron main notifies the server when a native selection is released.
  // The notice must carry an HMAC signature from the shared local secret;
  // unsigned browser callers cannot revoke anything.
  router.post('/path-selection-revocations', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!selectionAuthority?.secret) {
      return res.status(503).json({
        ok: false,
        error_code: 'draft_attachment_unavailable',
        error: 'Synchronized draft attachments are unavailable.',
      });
    }
    const ids = Array.isArray(req.body?.attachment_ids)
      ? [...new Set(req.body.attachment_ids.map((value) => String(value || '').trim()).filter(Boolean))]
      : [];
    if (!ids.length) {
      return res.status(400).json({ ok: false, error_code: 'revocation_payload_invalid' });
    }
    const sorted = [...ids].sort();
    if (!verifySelectionNotice(selectionAuthority.secret, 'revoke_selections', sorted, req.body?.signature)) {
      return res.status(403).json({ ok: false, error_code: 'revocation_signature_invalid' });
    }
    try {
      const revoked = selectionRevocations.revoke(sorted);
      return res.json({ ok: true, revoked, persisted: true });
    } catch {
      // Nothing is confirmed unless the revocation survives a restart.
      return res.status(503).json({ ok: false, error_code: 'revocation_persist_failed' });
    }
  });

  router.post('/attachments/content', (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    if (!attachmentStore) {
      return res.status(503).json({
        ok: false,
        error_code: 'draft_attachment_unavailable',
        error: 'Synchronized draft attachments are unavailable.',
      });
    }
    try {
      const result = attachmentStore.read(req.body?.scope_token, req.body?.attachment_id);
      return res.type(result.attachment.media_type).send(result.buffer);
    } catch (error) {
      return draftRouterError(res, error, 'draft_attachment_read_failed');
    }
  });

  return router;
}
