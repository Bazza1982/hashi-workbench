import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');

export const USER_PROFILE_SCHEMA_VERSION = 1;
export const USER_PROFILE_AVATAR_MODES = Object.freeze(['initials', 'system', 'custom', 'none']);
export const USER_PROFILE_DISPLAY_NAME_MAX = 80;
export const USER_PROFILE_MAX_FILE_BYTES = 32 * 1024 * 1024;

const PROFILE_REVISION = /^user-profile-avatar-(\d+)\.webp$/u;

export class UserProfileError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'UserProfileError';
    this.code = code;
    this.status = status;
  }
}

function fail(code, message, status = 400) {
  throw new UserProfileError(code, message, status);
}

function atomicJsonWrite(filePath, payload, io) {
  io.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = filePath + '.tmp-' + process.pid + '-' + crypto.randomUUID();
  let fd;
  try {
    fd = io.openSync(temporary, 'wx', 0o600);
    io.writeFileSync(fd, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    io.fsyncSync(fd);
    io.closeSync(fd);
    fd = undefined;
    io.renameSync(temporary, filePath);
    try { io.chmodSync(filePath, 0o600); } catch { /* Windows permissions differ. */ }
  } finally {
    if (fd !== undefined) { try { io.closeSync(fd); } catch {} }
    try { io.rmSync(temporary, { force: true }); } catch {}
  }
}

function atomicBytesWrite(filePath, bytes, io) {
  io.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = filePath + '.tmp-' + process.pid + '-' + crypto.randomUUID();
  let fd;
  try {
    fd = io.openSync(temporary, 'wx', 0o600);
    io.writeFileSync(fd, bytes);
    io.fsyncSync(fd);
    io.closeSync(fd);
    fd = undefined;
    io.renameSync(temporary, filePath);
    try { io.chmodSync(filePath, 0o600); } catch { /* Windows permissions differ. */ }
  } finally {
    if (fd !== undefined) { try { io.closeSync(fd); } catch {} }
    try { io.rmSync(temporary, { force: true }); } catch {}
  }
}

function cleanDisplayName(value) {
  if (typeof value !== 'string') fail('profile_display_name_invalid', 'Display name must be text.');
  const name = value.trim();
  if ([...name].length > USER_PROFILE_DISPLAY_NAME_MAX) {
    fail('profile_display_name_invalid', 'Display name is too long.');
  }
  if (/[\u0000-\u001f\u007f]/u.test(name)) {
    fail('profile_display_name_invalid', 'Display name contains invalid characters.');
  }
  return name;
}

function revision(value, code = 'profile_revision_invalid') {
  if (!Number.isSafeInteger(value) || value < 0) fail(code, 'Profile revision is invalid.');
  return value;
}

function emptyProfile() {
  return {
    schema_version: USER_PROFILE_SCHEMA_VERSION,
    revision: 0,
    display_name: '',
    avatar: { mode: 'initials', system_avatar_id: null, custom_revision: null },
  };
}

function avatarRecord(value, { stored = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (stored) fail('profile_storage_corrupt', 'Stored user profile avatar is invalid.', 503);
    fail('profile_avatar_invalid', 'Avatar selection is invalid.');
  }
  const mode = String(value.mode || '').trim();
  if (!USER_PROFILE_AVATAR_MODES.includes(mode)) {
    if (stored) fail('profile_storage_corrupt', 'Stored user profile avatar mode is invalid.', 503);
    fail('profile_avatar_invalid', 'Avatar selection is invalid.');
  }
  const systemAvatarId = value.system_avatar_id == null ? null : String(value.system_avatar_id).trim();
  if (systemAvatarId && !/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(systemAvatarId)) {
    if (stored) fail('profile_storage_corrupt', 'Stored user profile avatar id is invalid.', 503);
    fail('profile_avatar_invalid', 'Avatar selection is invalid.');
  }
  const customRevision = value.custom_revision == null ? null : revision(value.custom_revision, 'profile_storage_corrupt');
  if (mode === 'system' && !systemAvatarId) {
    if (stored) fail('profile_storage_corrupt', 'Stored user profile is missing its avatar id.', 503);
    fail('profile_avatar_invalid', 'Avatar selection is invalid.');
  }
  if (mode === 'custom' && customRevision == null) {
    if (stored) fail('profile_storage_corrupt', 'Stored user profile is missing its photo revision.', 503);
    fail('profile_avatar_invalid', 'Avatar selection is invalid.');
  }
  return {
    mode,
    system_avatar_id: mode === 'system' ? systemAvatarId : null,
    custom_revision: mode === 'custom' ? customRevision : null,
  };
}

function normalizeStored(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || raw.schema_version !== USER_PROFILE_SCHEMA_VERSION) {
    fail('profile_storage_corrupt', 'Stored user profile is invalid.', 503);
  }
  return {
    schema_version: USER_PROFILE_SCHEMA_VERSION,
    revision: revision(raw.revision, 'profile_storage_corrupt'),
    display_name: cleanDisplayName(raw.display_name),
    avatar: avatarRecord(raw.avatar, { stored: true }),
  };
}

function findAvatar(catalogue, id) {
  return (Array.isArray(catalogue?.avatars) ? catalogue.avatars : [])
    .find((avatar) => avatar?.id === id) || null;
}

function publicProfile(stored, catalogue) {
  const avatar = stored.avatar;
  if (avatar.mode === 'system') {
    const bundled = findAvatar(catalogue, avatar.system_avatar_id);
    if (bundled) {
      return {
        schema_version: USER_PROFILE_SCHEMA_VERSION,
        revision: stored.revision,
        display_name: stored.display_name,
        avatar: {
          mode: 'system',
          system_avatar_id: bundled.id,
          system_avatar_url: bundled.url,
          custom_revision: null,
        },
      };
    }
    // The manifest may have changed after the profile was saved. Show a safe
    // presentation fallback without writing it back.
    return {
      schema_version: USER_PROFILE_SCHEMA_VERSION,
      revision: stored.revision,
      display_name: stored.display_name,
      avatar: { mode: 'initials', system_avatar_id: null, system_avatar_url: null, custom_revision: null },
    };
  }
  return {
    schema_version: USER_PROFILE_SCHEMA_VERSION,
    revision: stored.revision,
    display_name: stored.display_name,
    avatar: {
      mode: avatar.mode,
      system_avatar_id: null,
      system_avatar_url: null,
      custom_revision: avatar.custom_revision,
    },
  };
}

export class UserProfileStore {
  constructor({
    env = process.env,
    stateDir,
    filePath,
    customRoot,
    avatarStore,
    io = fs,
  } = {}) {
    this.io = io;
    this.avatarStore = avatarStore;
    const root = path.resolve(stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR);
    this.filePath = filePath || path.join(root, 'user-profile.json');
    this.customRoot = customRoot || path.join(root, 'user-profile-avatars');
  }

  catalogue() {
    if (!this.avatarStore || typeof this.avatarStore.catalogue !== 'function') {
      fail('profile_avatar_catalogue_unavailable', 'Avatar catalogue is unavailable.', 503);
    }
    return this.avatarStore.catalogue();
  }

  load() {
    let raw;
    try {
      if (this.io.statSync(this.filePath).size > USER_PROFILE_MAX_FILE_BYTES) {
        fail('profile_storage_corrupt', 'Stored user profile is too large.', 503);
      }
      raw = JSON.parse(this.io.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return emptyProfile();
      if (error instanceof UserProfileError) throw error;
      fail('profile_storage_unreadable', 'Stored user profile could not be read.', 503);
    }
    return normalizeStored(raw);
  }

  get() {
    return publicProfile(this.load(), this.catalogue());
  }

  expectedRevision(body) {
    return revision(body?.expected_revision, 'profile_revision_required');
  }

  next(current, body) {
    const displayName = Object.hasOwn(body || {}, 'display_name')
      ? cleanDisplayName(body.display_name) : current.display_name;
    let avatar = current.avatar;
    if (Object.hasOwn(body || {}, 'avatar')) {
      avatar = avatarRecord(body.avatar);
      if (avatar.mode === 'custom') {
        fail('profile_custom_requires_upload', 'Upload a photo before selecting it.');
      }
      if (avatar.mode === 'system' && !findAvatar(this.catalogue(), avatar.system_avatar_id)) {
        fail('profile_avatar_invalid', 'Select an available bundled avatar.');
      }
    }
    const changed = displayName !== current.display_name
      || JSON.stringify(avatar) !== JSON.stringify(current.avatar);
    if (!changed) return current;
    if (current.revision === Number.MAX_SAFE_INTEGER) fail('profile_revision_exhausted', 'Profile revision limit reached.', 503);
    return {
      schema_version: USER_PROFILE_SCHEMA_VERSION,
      revision: current.revision + 1,
      display_name: displayName,
      avatar,
    };
  }

  put(body = {}) {
    const current = this.load();
    if (this.expectedRevision(body) !== current.revision) {
      fail('profile_revision_conflict', 'User Profile changed on another device.', 409);
    }
    const next = this.next(current, body);
    if (next === current) return publicProfile(current, this.catalogue());
    atomicJsonWrite(this.filePath, next, this.io);
    return publicProfile(next, this.catalogue());
  }

  customFilePath(customRevision) {
    const value = revision(customRevision, 'profile_custom_missing');
    return path.join(this.customRoot, 'user-profile-avatar-' + value + '.webp');
  }

  setCustom(bytes, expectedRevision) {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) fail('profile_avatar_invalid', 'Avatar photo is invalid.');
    const current = this.load();
    if (expectedRevision !== current.revision) fail('profile_revision_conflict', 'User Profile changed on another device.', 409);
    if (current.revision === Number.MAX_SAFE_INTEGER) fail('profile_revision_exhausted', 'Profile revision limit reached.', 503);
    const nextRevision = current.revision + 1;
    const filePath = this.customFilePath(nextRevision);
    atomicBytesWrite(filePath, bytes, this.io);
    const next = {
      schema_version: USER_PROFILE_SCHEMA_VERSION,
      revision: nextRevision,
      display_name: current.display_name,
      avatar: { mode: 'custom', system_avatar_id: null, custom_revision: nextRevision },
    };
    try {
      atomicJsonWrite(this.filePath, next, this.io);
    } catch (error) {
      try { this.io.rmSync(filePath, { force: true }); } catch {}
      throw error;
    }
    return publicProfile(next, this.catalogue());
  }

  readCustom(customRevision) {
    const current = this.load();
    if (current.avatar.mode !== 'custom' || current.avatar.custom_revision !== customRevision) return null;
    try {
      return this.io.readFileSync(this.customFilePath(customRevision));
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      fail('profile_avatar_unreadable', 'Avatar photo could not be read.', 500);
      return null;
    }
  }

  cleanupOrphanedCustomFiles() {
    const current = this.load();
    let entries;
    try { entries = this.io.readdirSync(this.customRoot); } catch (error) {
      if (error?.code === 'ENOENT') return;
      return;
    }
    for (const entry of entries) {
      const match = PROFILE_REVISION.exec(entry);
      if (!match || Number(match[1]) === current.avatar.custom_revision) continue;
      try { this.io.rmSync(path.join(this.customRoot, entry), { force: true }); } catch {}
    }
  }
}
