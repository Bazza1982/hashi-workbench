/**
 * Workbench composer draft synchronization contract shared by the browser
 * and the Workbench service. Draft text and attachment metadata are private
 * user content and must never be placed in URLs, SSE events, telemetry, or
 * debug logs.
 */

export const CHAT_DRAFT_SCHEMA_VERSION = 1;
export const CHAT_DRAFT_SCOPE_SCHEMA = 'workbench-chat-draft-scope/v1';
export const CHAT_DRAFT_SESSION_SCOPE_SCHEMA = 'workbench-chat-draft-scope/v2';
export const MAX_DRAFT_TEXT_LENGTH = 100_000;
export const MAX_CHAT_DRAFT_SYNC_SCOPES = 128;
export const MAX_CHAT_DRAFT_SCOPES = 2048;
export const DEFAULT_DRAFT_EXPIRY_DAYS = 30;
export const CHAT_DRAFT_EVENT_NAME = 'workbench.chat_draft.changed';
export const MAX_CHAT_DRAFT_ATTACHMENTS = 16;
export const MAX_CHAT_DRAFT_ATTACHMENT_BYTES = 64 * 1024 * 1024;
export const MAX_CHAT_DRAFT_TOTAL_ATTACHMENT_BYTES = 64 * 1024 * 1024;
export const MAX_CHAT_DRAFT_ATTACHMENT_STORE_BYTES = 512 * 1024 * 1024;

const FINGERPRINT = /^[a-f0-9]{16}$/u;
const ATTACHMENT_ID = /^draft-att-[a-f0-9-]{36}$/u;

export function validChatDraftId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 2048;
}

export function chatDraftRevision(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function fingerprintText(text) {
  if (typeof text !== 'string') return '0000000000000000';
  let a = 2166136261;
  let b = 2246822507;
  for (let i = 0; i < text.length; i += 1) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b ^ text.charCodeAt(i), 3266489909);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

function scopeError() {
  const error = new Error('draft_scope_invalid');
  error.code = 'draft_scope_invalid';
  return error;
}

/** Create an origin-independent Workbench service draft scope token. */
export function createDraftScopeToken({
  accountId = '',
  connectionId,
  endpointFingerprint = '',
  agentId,
  sessionId = '',
} = {}) {
  if (
    (accountId !== '' && !validChatDraftId(accountId)) ||
    !validChatDraftId(connectionId) ||
    !validChatDraftId(agentId) ||
    (sessionId !== '' && !validChatDraftId(sessionId)) ||
    !(endpointFingerprint === '' || FINGERPRINT.test(endpointFingerprint))
  ) {
    throw scopeError();
  }
  return JSON.stringify([
    sessionId ? CHAT_DRAFT_SESSION_SCOPE_SCHEMA : CHAT_DRAFT_SCOPE_SCHEMA,
    accountId,
    connectionId,
    endpointFingerprint,
    agentId,
    ...(sessionId ? [sessionId] : []),
  ]);
}

export function validateDraftScopeToken(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 8192) {
    throw scopeError();
  }
  let parts;
  try {
    parts = JSON.parse(value);
  } catch {
    throw scopeError();
  }
  if (!Array.isArray(parts) || !((parts.length === 5 && parts[0] === CHAT_DRAFT_SCOPE_SCHEMA)
      || (parts.length === 6 && parts[0] === CHAT_DRAFT_SESSION_SCOPE_SCHEMA && validChatDraftId(parts[5])))) {
    throw scopeError();
  }
  const canonical = createDraftScopeToken({
    accountId: parts[1],
    connectionId: parts[2],
    endpointFingerprint: parts[3],
    agentId: parts[4],
    sessionId: parts[5] || '',
  });
  if (canonical !== value) throw scopeError();
  return canonical;
}

export function draftScopeFingerprint(scopeToken) {
  return fingerprintText(scopeToken);
}

export function normalizeDraftEventFingerprints(value) {
  if (
    !Array.isArray(value)
    || value.length < 1
    || value.length > MAX_CHAT_DRAFT_SYNC_SCOPES
    || value.some((item) => typeof item !== 'string' || !FINGERPRINT.test(item))
  ) {
    throw new TypeError('draft_event_fingerprints_invalid');
  }
  return Object.freeze([...new Set(value)]);
}

export function parseChatDraftChangedEvent(event) {
  if (typeof event?.data !== 'string' || event.data.length > 8192) return null;
  try {
    const value = JSON.parse(event.data);
    const allowed = new Set([
      'type',
      'event_id',
      'timestamp',
      'revision',
      'scope_fingerprints',
    ]);
    if (
      !value
      || typeof value !== 'object'
      || Array.isArray(value)
      || Object.keys(value).some((key) => !allowed.has(key))
      || value.type !== CHAT_DRAFT_EVENT_NAME
      || !Number.isSafeInteger(value.revision)
      || value.revision < 1
    ) return null;
    return Object.freeze({
      type: value.type,
      revision: value.revision,
      scope_fingerprints: normalizeDraftEventFingerprints(value.scope_fingerprints),
    });
  } catch {
    return null;
  }
}

export function validateDraftAttachmentId(value) {
  if (typeof value !== 'string' || !ATTACHMENT_ID.test(value)) {
    const err = new Error('draft_attachment_id_invalid');
    err.code = 'draft_attachment_id_invalid';
    throw err;
  }
  return value;
}

export function validateDraftAttachmentIds(value, { optional = false } = {}) {
  if (value === undefined && optional) return null;
  if (!Array.isArray(value) || value.length > MAX_CHAT_DRAFT_ATTACHMENTS) {
    const err = new Error('draft_attachments_invalid');
    err.code = 'draft_attachments_invalid';
    throw err;
  }
  const ids = value.map(validateDraftAttachmentId);
  if (new Set(ids).size !== ids.length) {
    const err = new Error('draft_attachments_invalid');
    err.code = 'draft_attachments_invalid';
    throw err;
  }
  return ids;
}

export function validateDraftMutation(mutation) {
  if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation)) {
    const err = new Error('draft_mutation_invalid');
    err.code = 'draft_mutation_invalid';
    throw err;
  }
  if (!Number.isSafeInteger(mutation.base_revision) || mutation.base_revision < 0) {
    const err = new Error('draft_base_revision_invalid');
    err.code = 'draft_base_revision_invalid';
    throw err;
  }
  if (
    typeof mutation.client_mutation_id !== 'string' ||
    !/^[a-zA-Z0-9_.-]{1,128}$/.test(mutation.client_mutation_id)
  ) {
    const err = new Error('draft_client_mutation_id_invalid');
    err.code = 'draft_client_mutation_id_invalid';
    throw err;
  }
  if (typeof mutation.text !== 'string' || mutation.text.length > MAX_DRAFT_TEXT_LENGTH) {
    const err = new Error('draft_text_invalid');
    err.code = 'draft_text_invalid';
    throw err;
  }
  if (
    mutation.editor_client_id !== undefined &&
    (typeof mutation.editor_client_id !== 'string' ||
      !/^[a-zA-Z0-9_.-]{1,128}$/.test(mutation.editor_client_id))
  ) {
    const err = new Error('draft_editor_client_id_invalid');
    err.code = 'draft_editor_client_id_invalid';
    throw err;
  }
  if (mutation.revive_deleted !== undefined && typeof mutation.revive_deleted !== 'boolean') {
    const err = new Error('draft_revive_deleted_invalid');
    err.code = 'draft_revive_deleted_invalid';
    throw err;
  }
  const attachmentIds = validateDraftAttachmentIds(mutation.attachment_ids, { optional: true });
  const deviceEdit = validateDraftDeviceEdit(mutation);
  return {
    ...(deviceEdit || {}),
    base_revision: mutation.base_revision,
    client_mutation_id: mutation.client_mutation_id,
    text: mutation.text,
    editor_client_id: mutation.editor_client_id || null,
    attachment_ids: attachmentIds,
    revive_deleted: mutation.revive_deleted === true,
  };
}

// Device is an opaque, persistent Workbench browser-installation identity,
// never an authorization principal. The order is captured at the edit event,
// not when a network request or acknowledgement arrives.
export const MAX_DRAFT_DEVICE_EDITORS = 128;

export function validateDraftDeviceEdit(value) {
  const fields = ['device_id', 'edit_order', 'edit_id'];
  if (fields.every(key => value?.[key] === undefined || value?.[key] === null)) return null;
  if (
    typeof value?.device_id !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(value.device_id)
    || !Number.isSafeInteger(value.edit_order) || value.edit_order < 1
    || typeof value.edit_id !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(value.edit_id)
  ) {
    const error = new Error('draft_device_edit_invalid');
    error.code = 'draft_device_edit_invalid';
    throw error;
  }
  return { device_id: value.device_id, edit_order: value.edit_order, edit_id: value.edit_id };
}

export function compareDraftDeviceEdits(left, right) {
  const order = (left?.edit_order || 0) - (right?.edit_order || 0);
  if (order) return Math.sign(order);
  const a = left?.edit_id || '';
  const b = right?.edit_id || '';
  return a === b ? 0 : a < b ? -1 : 1;
}
