import { fingerprintText } from './chat_draft_contract.js';

/**
 * Workbench-owned pinned-message synchronization contract. Pin bodies are
 * private user content: events and diagnostics may carry only scope
 * fingerprints and revisions.
 */
export const CHAT_PIN_SCHEMA_VERSION = 1;
export const CHAT_PIN_SCOPE_SCHEMA = 'workbench-chat-pin-scope/v1';
export const CHAT_PIN_EVENT_NAME = 'workbench.chat_pin.changed';
export const MAX_CHAT_PIN_SYNC_SCOPES = 128;
export const MAX_CHAT_PIN_SCOPES = 2048;
export const MAX_CHAT_PIN_CONTENT_LENGTH = 1_000_000;

const FINGERPRINT = /^[a-f0-9]{16}$/u;
const MUTATION_ID = /^[a-zA-Z0-9_.-]{1,128}$/u;

function scopeError() {
  const error = new Error('chat_pin_scope_invalid');
  error.code = 'chat_pin_scope_invalid';
  return error;
}

function mutationError() {
  const error = new Error('chat_pin_mutation_invalid');
  error.code = 'chat_pin_mutation_invalid';
  return error;
}

export function validChatPinId(value, maximum = 2048) {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum;
}

export function createChatPinScopeToken({
  connectionId,
  endpointFingerprint = '',
  agentId,
} = {}) {
  if (
    !validChatPinId(connectionId)
    || !validChatPinId(agentId)
    || !(endpointFingerprint === '' || FINGERPRINT.test(endpointFingerprint))
  ) throw scopeError();
  return JSON.stringify([
    CHAT_PIN_SCOPE_SCHEMA,
    connectionId,
    endpointFingerprint,
    agentId,
  ]);
}

export function validateChatPinScopeToken(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 8192) throw scopeError();
  let parts;
  try { parts = JSON.parse(value); } catch { throw scopeError(); }
  if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== CHAT_PIN_SCOPE_SCHEMA) {
    throw scopeError();
  }
  const canonical = createChatPinScopeToken({
    connectionId: parts[1],
    endpointFingerprint: parts[2],
    agentId: parts[3],
  });
  if (canonical !== value) throw scopeError();
  return canonical;
}

export function chatPinScopeParts(value) {
  const scopeToken = validateChatPinScopeToken(value);
  const parts = JSON.parse(scopeToken);
  return Object.freeze({
    scopeToken,
    connectionId: parts[1],
    endpointFingerprint: parts[2],
    agentId: parts[3],
  });
}

export function chatPinScopeFingerprint(scopeToken) {
  return fingerprintText(validateChatPinScopeToken(scopeToken));
}

export function normalizeChatPinEventFingerprints(value) {
  if (!Array.isArray(value)
      || value.length < 1
      || value.length > MAX_CHAT_PIN_SYNC_SCOPES
      || value.some((item) => typeof item !== 'string' || !FINGERPRINT.test(item))) {
    throw new TypeError('chat_pin_event_fingerprints_invalid');
  }
  return Object.freeze([...new Set(value)]);
}

function requiredText(value, maximum) {
  if (typeof value !== 'string' || value.length < 1 || value.length > maximum) {
    throw mutationError();
  }
  return value;
}

function optionalText(value, maximum) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > maximum) throw mutationError();
  return value;
}

export function validateChatPin(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw mutationError();
  const allowed = new Set([
    'message_ref',
    'message_key',
    'source_agent_id',
    'source_agent_name',
    'source_session_id',
    'role',
    'timestamp',
    'pinned_at',
    'content',
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw mutationError();
  return Object.freeze({
    message_ref: requiredText(value.message_ref, 2048),
    message_key: requiredText(value.message_key, 2048),
    source_agent_id: requiredText(value.source_agent_id, 2048),
    source_agent_name: requiredText(value.source_agent_name, 240),
    source_session_id: optionalText(value.source_session_id, 2048),
    role: optionalText(value.role, 40),
    timestamp: optionalText(value.timestamp, 80),
    pinned_at: requiredText(value.pinned_at, 80),
    content: requiredText(value.content, MAX_CHAT_PIN_CONTENT_LENGTH),
  });
}

export function validateChatPinMutation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw mutationError();
  const allowed = new Set([
    'base_revision',
    'client_mutation_id',
    'pin',
    'adopt_if_empty',
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))
      || !Number.isSafeInteger(value.base_revision) || value.base_revision < 0
      || typeof value.client_mutation_id !== 'string' || !MUTATION_ID.test(value.client_mutation_id)
      || !Object.hasOwn(value, 'pin')
      || (value.adopt_if_empty !== undefined && typeof value.adopt_if_empty !== 'boolean')) {
    throw mutationError();
  }
  return Object.freeze({
    base_revision: value.base_revision,
    client_mutation_id: value.client_mutation_id,
    pin: value.pin === null ? null : validateChatPin(value.pin),
    adopt_if_empty: value.adopt_if_empty === true,
  });
}

export function parseChatPinChangedEvent(event) {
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
      !value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !allowed.has(key))
      || value.type !== CHAT_PIN_EVENT_NAME
      || !Number.isSafeInteger(value.revision) || value.revision < 1
    ) return null;
    const scopeFingerprints = normalizeChatPinEventFingerprints(value.scope_fingerprints);
    return Object.freeze({
      type: value.type,
      revision: value.revision,
      scope_fingerprints: scopeFingerprints,
    });
  } catch {
    return null;
  }
}
