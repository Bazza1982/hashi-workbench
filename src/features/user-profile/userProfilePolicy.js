import { chatIdentityInitial } from '../chat-panel/chatVisualPresentation.js';

export const USER_PROFILE_SCHEMA_VERSION = 1;
export const USER_PROFILE_AVATAR_MODES = Object.freeze(['initials', 'system', 'custom', 'none']);
export const USER_PROFILE_DISPLAY_NAME_MAX = 80;

function safeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function validRevision(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function defaultUserProfile() {
  return {
    schema_version: USER_PROFILE_SCHEMA_VERSION,
    revision: 0,
    display_name: '',
    avatar: {
      mode: 'initials',
      system_avatar_id: null,
      system_avatar_url: null,
      custom_revision: null,
    },
  };
}

export function normalizeUserProfile(value) {
  const fallback = defaultUserProfile();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const displayName = safeText(value.display_name);
  const rawAvatar = value.avatar && typeof value.avatar === 'object' && !Array.isArray(value.avatar)
    ? value.avatar : fallback.avatar;
  const mode = USER_PROFILE_AVATAR_MODES.includes(rawAvatar.mode) ? rawAvatar.mode : 'initials';
  const systemId = safeText(rawAvatar.system_avatar_id);
  const systemUrl = safeText(rawAvatar.system_avatar_url);
  const customRevision = validRevision(Number(rawAvatar.custom_revision));
  const avatar = {
    mode,
    system_avatar_id: mode === 'system' && systemId ? systemId : null,
    // Bundled images live under /avatars/, user pack images under the
    // controlled per-asset route. Any other url is not something to render.
    system_avatar_url: mode === 'system'
      && (systemUrl.startsWith('/avatars/') || systemUrl.startsWith('/api/user-avatars/'))
      ? systemUrl : null,
    custom_revision: mode === 'custom' ? customRevision : null,
  };
  if (mode === 'system' && !avatar.system_avatar_id) avatar.mode = 'initials';
  if (mode === 'custom' && avatar.custom_revision == null) avatar.mode = 'initials';
  return {
    schema_version: USER_PROFILE_SCHEMA_VERSION,
    revision: validRevision(Number(value.revision)) ?? 0,
    display_name: [...displayName].length <= USER_PROFILE_DISPLAY_NAME_MAX ? displayName : '',
    avatar,
  };
}

export function profileDisplayName(profile, fallback = 'You') {
  return safeText(profile?.display_name) || safeText(fallback) || 'You';
}

export function profileAvatarInitials(profile, fallback = 'You') {
  return chatIdentityInitial(profileDisplayName(profile, fallback));
}

export function profileAvatarImageSource(profile) {
  const avatar = profile?.avatar;
  if (!avatar || avatar.mode === 'none' || avatar.mode === 'initials') return null;
  if (avatar.mode === 'system' && avatar.system_avatar_url) return avatar.system_avatar_url;
  if (avatar.mode === 'custom' && validRevision(Number(avatar.custom_revision)) != null) {
    return '/api/user-profile/avatar/custom?rev=' + encodeURIComponent(String(avatar.custom_revision));
  }
  return null;
}

function bundledAvatarUrl(file) {
  const segments = String(file || '').split('/').filter(Boolean);
  if (!segments.length || segments.some((segment) => !/^[a-z0-9._-]+$/iu.test(segment))) return '';
  return '/avatars/' + segments.map((segment) => encodeURIComponent(segment)).join('/');
}

export function normalizeAvatarCatalogue(value) {
  if (!value || value.version !== 2 || !Array.isArray(value.packs)) {
    return { version: 2, packs: [], avatars: [] };
  }
  const avatars = [];
  const packs = value.packs.map((rawPack) => {
    const id = safeText(rawPack?.id);
    if (!id || !Array.isArray(rawPack?.avatars)) return null;
    const entries = rawPack.avatars.map((rawAvatar) => {
      const avatarId = safeText(rawAvatar?.id);
      const url = safeText(rawAvatar?.url) || bundledAvatarUrl(rawAvatar?.file);
      // Bundled images come from the UI bundle; user pack images from the
      // controlled per-asset route. Nothing else is a usable avatar.
      const allowed = url.startsWith('/avatars/') || url.startsWith('/api/user-avatars/');
      if (!avatarId || !allowed) return null;
      const entry = { id: avatarId, pack_id: id, url };
      avatars.push(entry);
      return entry;
    }).filter(Boolean);
    if (!entries.length) return null;
    return {
      id,
      labels: { ...(rawPack.labels || {}) },
      // Older payloads carry no source: everything they list is bundled.
      source: rawPack.source === 'user' ? 'user' : 'system',
      avatars: entries,
    };
  }).filter(Boolean);
  return { version: 2, packs, avatars };
}

export function avatarPackLabel(pack, language = 'en') {
  const labels = pack?.labels || {};
  return labels[language] || labels[String(language).split('-')[0]] || labels.en || pack?.id || '';
}

export function profileStorageKey() {
  return 'hashi-workbench:user-profile:v1';
}
