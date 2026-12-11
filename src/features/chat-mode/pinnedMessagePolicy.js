import { messagePreviewText } from '../chat-panel/messagePolicy.js';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { validateChatPin } from '../../../shared/chat_pin_contract.js';
import {
  readNamespacedStorageValue,
  removeNamespacedStorageValues,
  writeNamespacedStorageValue,
} from '../workbench-runtime/namespacedStorage.js';

export const PINNED_CHAT_MESSAGE_STORAGE_KEY = 'hashi.chat.pinned-message.v2';
export const LEGACY_PINNED_CHAT_MESSAGE_STORAGE_KEY = 'hashi.chat.pinned-message.v1';

const PINNED_CHAT_MESSAGE_SCHEMA_VERSION = 2;
const MAX_IDENTIFIER_CHARACTERS = 240;
const MAX_MESSAGE_IDENTIFIER_CHARACTERS = 2048;
const MAX_MESSAGE_CHARACTERS = 1_000_000;
const MAX_PINNED_AGENTS = 256;

function boundedText(value, maximum) {
  return String(value ?? '').trim().slice(0, maximum);
}

function storageOrNull(storage) {
  if (storage) return storage;
  try {
    return globalThis.sessionStorage || null;
  } catch {
    return null;
  }
}

function discardLegacy(target) {
  try { removeNamespacedStorageValues(target, LEGACY_PINNED_CHAT_MESSAGE_STORAGE_KEY); }
  catch { /* Storage can deny removals independently. */ }
}

export function normalizePinnedChatMessage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const messageKey = boundedText(value.messageKey, MAX_MESSAGE_IDENTIFIER_CHARACTERS);
  const messageRef = boundedText(
    value.messageRef || value.messageKey,
    MAX_MESSAGE_IDENTIFIER_CHARACTERS,
  );
  const sourceAgentId = boundedText(value.sourceAgentId, MAX_IDENTIFIER_CHARACTERS);
  const sourceAgentName = boundedText(value.sourceAgentName, MAX_IDENTIFIER_CHARACTERS);
  const sourceSessionId = boundedText(value.sourceSessionId, MAX_MESSAGE_IDENTIFIER_CHARACTERS);
  const role = boundedText(value.role, 40);
  const timestamp = boundedText(value.timestamp, 80);
  const pinnedAt = boundedText(value.pinnedAt, 80);
  const content = String(value.content ?? '');
  if (!messageKey || !messageRef || !sourceAgentId || !sourceAgentName || !content.trim()) return null;
  if (content.length > MAX_MESSAGE_CHARACTERS) return null;

  return {
    messageKey,
    messageRef,
    sourceAgentId,
    sourceAgentName,
    sourceSessionId,
    role,
    timestamp,
    pinnedAt,
    content,
  };
}

export function stablePinnedMessageRef(message) {
  const direct = boundedText(
    message?.canonicalMessageRef
      || message?.messageRef
      || message?.logicalId
      || message?.logicalAnswerId,
    MAX_MESSAGE_IDENTIFIER_CHARACTERS,
  );
  if (direct) return direct;
  const identity = JSON.stringify([
    String(message?.sessionId || ''),
    String(message?.requestId || message?.activityRequestId || ''),
    String(message?.runId || ''),
    String(message?.role || ''),
    String(message?.timestamp || ''),
    messagePreviewText(message),
  ]);
  const fingerprint = fingerprintText(identity);
  return `legacy:${fingerprint}`;
}

function normalizePinnedChatMessages(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || value.schemaVersion !== PINNED_CHAT_MESSAGE_SCHEMA_VERSION
      || !value.pins || typeof value.pins !== 'object' || Array.isArray(value.pins)) return null;
  const entries = Object.entries(value.pins);
  const valid = [];
  for (const [rawAgentId, rawMessage] of entries) {
    const agentId = boundedText(rawAgentId, MAX_IDENTIFIER_CHARACTERS);
    const normalized = normalizePinnedChatMessage(rawMessage);
    if (!agentId || !normalized || normalized.sourceAgentId !== agentId) continue;
    valid.push([agentId, normalized]);
  }
  if (valid.length > MAX_PINNED_AGENTS) {
    valid.sort(([, left], [, right]) => right.pinnedAt.localeCompare(left.pinnedAt));
    valid.length = MAX_PINNED_AGENTS;
  }
  return Object.fromEntries(valid);
}

export function createPinnedChatMessage({
  agent,
  message,
  messageKey,
  now = new Date(),
}) {
  const content = messagePreviewText(message);
  return normalizePinnedChatMessage({
    messageKey,
    messageRef: stablePinnedMessageRef(message),
    sourceAgentId: agent?.id,
    sourceAgentName: agent?.displayName || agent?.name || agent?.id,
    sourceSessionId: message?.sessionId,
    role: message?.role,
    timestamp: message?.timestamp,
    pinnedAt: now.toISOString(),
    content,
  });
}

export function pinnedChatMessageToRemote(value) {
  const message = normalizePinnedChatMessage(value);
  if (!message) return null;
  try {
    return validateChatPin({
      message_ref: message.messageRef,
      message_key: message.messageKey,
      source_agent_id: message.sourceAgentId,
      source_agent_name: message.sourceAgentName,
      source_session_id: message.sourceSessionId,
      role: message.role,
      timestamp: message.timestamp,
      pinned_at: message.pinnedAt,
      content: message.content,
    });
  } catch {
    return null;
  }
}

export function pinnedChatMessageFromRemote(value) {
  let remote;
  try { remote = validateChatPin(value); }
  catch { return null; }
  return normalizePinnedChatMessage({
    messageRef: remote.message_ref,
    messageKey: remote.message_key,
    sourceAgentId: remote.source_agent_id,
    sourceAgentName: remote.source_agent_name,
    sourceSessionId: remote.source_session_id,
    role: remote.role,
    timestamp: remote.timestamp,
    pinnedAt: remote.pinned_at,
    content: remote.content,
  });
}

export function isPinnedChatMessage(pinnedMessage, agentId, messageKey) {
  return Boolean(
    pinnedMessage
    && pinnedMessage.sourceAgentId === String(agentId || '')
    && pinnedMessage.messageKey === String(messageKey || ''),
  );
}

export function readPinnedChatMessages(storage) {
  const target = storageOrNull(storage);
  if (!target?.getItem) return {};
  discardLegacy(target);
  try {
    const raw = readNamespacedStorageValue(target, PINNED_CHAT_MESSAGE_STORAGE_KEY);
    if (!raw) return {};
    const normalized = normalizePinnedChatMessages(JSON.parse(raw));
    if (!normalized) removeNamespacedStorageValues(target, PINNED_CHAT_MESSAGE_STORAGE_KEY);
    return normalized || {};
  } catch {
    try { removeNamespacedStorageValues(target, PINNED_CHAT_MESSAGE_STORAGE_KEY); }
    catch { /* Storage can be blocked independently for reads and writes. */ }
    return {};
  }
}

export function readPinnedChatMessage(agentId, storage) {
  const id = boundedText(agentId, MAX_IDENTIFIER_CHARACTERS);
  return id ? readPinnedChatMessages(storage)[id] || null : null;
}

export function writePinnedChatMessage(agentId, message, storage) {
  const target = storageOrNull(storage);
  const id = boundedText(agentId, MAX_IDENTIFIER_CHARACTERS);
  if (!id || !target?.setItem || !target?.removeItem) return false;
  discardLegacy(target);
  try {
    const pins = readPinnedChatMessages(target);
    if (message === null) {
      delete pins[id];
    } else {
      const normalized = normalizePinnedChatMessage(message);
      if (!normalized || normalized.sourceAgentId !== id) return false;
      pins[id] = normalized;
    }
    if (!Object.keys(pins).length) {
      removeNamespacedStorageValues(target, PINNED_CHAT_MESSAGE_STORAGE_KEY);
      return true;
    }
    writeNamespacedStorageValue(target, PINNED_CHAT_MESSAGE_STORAGE_KEY, JSON.stringify({
      schemaVersion: PINNED_CHAT_MESSAGE_SCHEMA_VERSION,
      pins,
    }));
    return true;
  } catch {
    return false;
  }
}
