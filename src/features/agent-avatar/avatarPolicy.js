import { chatIdentityInitial } from '../chat-panel/chatVisualPresentation.js';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';

export const AVATAR_MODES = Object.freeze(['auto', 'system', 'custom', 'initials', 'none']);

/** Same rule as the server store: first non-empty of id then name, trimmed. */
export function agentIdentityKey(agent) {
  if (!agent || typeof agent !== 'object' || Array.isArray(agent)) return '';
  const id = String(agent.id || '').trim();
  if (id) return id;
  return String(agent.name || '').trim();
}

export function robotAvatarUrl(systemAvatarId) {
  const id = String(systemAvatarId || '').trim();
  return id ? `/avatars/robots/${encodeURIComponent(id)}.webp` : '';
}

export function customAvatarUrl(identityKey, revision, { connectionId = '', connectionScope = '' } = {}) {
  const rev = Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
  const source = connectionId && connectionScope
    ? `&connection_id=${encodeURIComponent(connectionId)}&connection_scope=${encodeURIComponent(fingerprintText(String(connectionScope).trim()))}` : '';
  return `/api/agents/${encodeURIComponent(identityKey)}/avatar/custom?rev=${rev}${source}`;
}

export function avatarInitials(label) {
  return chatIdentityInitial(label);
}

/** Resolve the image URL for a record, or null when no image should be shown. */
export function avatarImageSource(record, identityKey, context = {}) {
  if (!record) return null;
  if (record.mode === 'custom') return customAvatarUrl(identityKey, record.custom_revision, context);
  if ((record.mode === 'auto' || record.mode === 'system') && record.system_avatar_id) {
    return String(record.system_avatar_url || '').trim() || robotAvatarUrl(record.system_avatar_id);
  }
  return null;
}
