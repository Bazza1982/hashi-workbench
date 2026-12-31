import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { fingerprintText } from '../shared/chat_draft_contract.js';
import { normalizeWorkbenchAgentIdentity } from './agents.js';
import { writeDurableFile } from './state_file_durability.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');
const DEFAULT_MANIFEST_PATH = path.resolve(SERVER_DIR, '..', 'public', 'avatars', 'manifest.json');

export const AVATAR_SCHEMA_VERSION = 2;
export const AVATAR_MODES = Object.freeze(['auto', 'system', 'custom', 'initials', 'none']);
export const AVATAR_ROBOT_COUNT = 20;

const SCOPE = /^avatar-[a-f0-9]{64}$/u;
const AGENT_KEY_MAX = 256;
const MAX_SCOPES = 256;
const MAX_AGENTS_PER_SCOPE = 20_000;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_PACKS = 128;
const MAX_AVATARS_PER_PACK = 1_000;
const PACK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const AVATAR_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const ASSET_SEGMENT = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

// Two sources, two homes: packs the product ships live in public/avatars and
// travel with every install; packs a user adds live in the state directory and
// never do. Keeping them apart is the whole point, so nothing else is needed.
export const AVATAR_PACK_SOURCES = Object.freeze(['system', 'user']);
export const USER_AVATAR_URL_PREFIX = '/api/user-avatars';
const USER_PACK_MANIFEST = 'manifest.json';
const MAX_USER_PACKS = 64;

export class AgentAvatarError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'AgentAvatarError';
    this.code = code;
    this.status = status;
  }
}

function fail(code, message, status = 400) {
  throw new AgentAvatarError(code, message, status);
}

export function avatarIdentityKey(agent) {
  if (!agent || typeof agent !== 'object' || Array.isArray(agent)) return '';
  const normalized = normalizeWorkbenchAgentIdentity(agent);
  return normalized && typeof normalized === 'object' ? String(normalized.id || '').trim() : '';
}

function normalizeAgentKey(value) {
  let key = value;
  if (value && typeof value === 'object' && !Array.isArray(value)) key = avatarIdentityKey(value);
  key = String(key || '').trim();
  if (!key) fail('avatar_agent_invalid', 'An agent identity is required.', 400);
  if (key.length > AGENT_KEY_MAX) fail('avatar_agent_invalid', 'Agent identity is too long.', 400);
  if (/[/\\]/u.test(key)) fail('avatar_agent_invalid', 'Agent identity is invalid.', 400);
  return key;
}

function scopeId(value) {
  if (typeof value !== 'string' || !SCOPE.test(value)) fail('avatar_scope_invalid', 'Avatar scope is invalid.', 500);
  return value;
}

function emptyState() {
  return { version: AVATAR_SCHEMA_VERSION, scopes: {}, route_bindings: {} };
}

function emptyCycle() {
  return { order: [], cursor: 0, last_assigned: null };
}

function emptyScope(defaultPackIds) {
  return { cycle: emptyCycle(), enabled_pack_ids: [...defaultPackIds], agents: {} };
}

function safeJson(filePath, io) {
  try {
    return JSON.parse(io.readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    fail('avatar_state_unreadable', 'Avatar state is unreadable.', 500);
    return null;
  }
}

function atomicJsonWrite(filePath, payload, io) {
  io.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    writeDurableFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { io });
    io.renameSync(temporary, filePath);
    try { io.chmodSync(filePath, 0o600); } catch { /* Windows permissions differ. */ }
  } finally {
    try { io.rmSync(temporary, { force: true }); } catch { /* rename removed it. */ }
  }
}

function avatarAssetUrl(file) {
  return `/avatars/${file.split('/').map((segment) => encodeURIComponent(segment)).join('/')}`;
}

function userAvatarAssetUrl(packId, file) {
  return `${USER_AVATAR_URL_PREFIX}/${encodeURIComponent(packId)}/${encodeURIComponent(file)}`;
}

// A manifest entry is an avatar when the pack really holds that file. Anything
// else would put an id in the pickers that no <img> can render. Existence is
// enough: the file name already had to end in .webp to get this far. It has to
// be a plain file: a link is not the image the pack claims to ship.
function userAssetExists(io, absolutePath) {
  try {
    const stats = io.lstatSync(absolutePath);
    return Boolean(stats && stats.isFile() && stats.size > 0 && stats.size <= MAX_FILE_BYTES);
  } catch {
    return false;
  }
}

function normalizeAssetFile(value) {
  const file = String(value || '').trim();
  const segments = file.split('/');
  if (!file || file.includes('\\') || !file.endsWith('.webp') || segments.some((segment) => !ASSET_SEGMENT.test(segment))) {
    fail('avatar_manifest_invalid', 'Avatar manifest contains an invalid asset path.', 500);
  }
  return file;
}

function normalizeLabels(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('avatar_manifest_invalid', 'Avatar manifest contains invalid labels.', 500);
  }
  const labels = {};
  for (const [locale, label] of Object.entries(value)) {
    const text = String(label || '').trim();
    if (!text || text.length > 120) fail('avatar_manifest_invalid', 'Avatar manifest contains an invalid label.', 500);
    labels[locale] = text;
  }
  if (!labels.en) fail('avatar_manifest_invalid', 'Avatar manifest must include English labels.', 500);
  return labels;
}

function normalizeManifest(raw) {
  if (!raw || raw.version !== 2 || !Array.isArray(raw.packs) || raw.packs.length === 0 || raw.packs.length > MAX_PACKS) {
    fail('avatar_manifest_invalid', 'Avatar manifest is invalid.', 500);
  }
  const packs = [];
  const packById = new Map();
  const avatarById = new Map();
  const avatars = [];
  for (const rawPack of raw.packs) {
    const id = String(rawPack?.id || '').trim();
    if (!PACK_ID.test(id) || packById.has(id) || !Array.isArray(rawPack?.avatars)
        || rawPack.avatars.length === 0 || rawPack.avatars.length > MAX_AVATARS_PER_PACK) {
      fail('avatar_manifest_invalid', 'Avatar manifest contains an invalid pack.', 500);
    }
    const labels = normalizeLabels(rawPack.labels);
    const entries = rawPack.avatars.map((rawAvatar) => {
      const avatarId = String(rawAvatar?.id || '').trim();
      if (!AVATAR_ID.test(avatarId) || avatarById.has(avatarId)) {
        fail('avatar_manifest_invalid', 'Avatar manifest contains duplicate or invalid avatar ids.', 500);
      }
      const file = normalizeAssetFile(rawAvatar?.file);
      const avatar = { id: avatarId, pack_id: id, file, url: avatarAssetUrl(file), source: 'system' };
      avatarById.set(avatarId, avatar);
      avatars.push(avatar);
      return avatar;
    });
    const pack = { id, labels, avatars: entries, source: 'system' };
    packById.set(id, pack);
    packs.push(pack);
  }
  const defaultPackIds = Array.isArray(raw.default_pack_ids) ? raw.default_pack_ids.map((id) => String(id || '').trim()) : [];
  if (!defaultPackIds.length || new Set(defaultPackIds).size !== defaultPackIds.length || defaultPackIds.some((id) => !packById.has(id))) {
    fail('avatar_manifest_invalid', 'Avatar manifest has invalid default packs.', 500);
  }
  return { packs, avatars, packById, avatarById, defaultPackIds };
}

/**
 * One user pack directory -> one pack record, or null when the directory is not
 * a usable pack. User packs are user data: a broken pack is skipped, never
 * fatal, so it can never take the bundled catalogue down with it.
 */
function normalizeUserPack(directoryName, raw, directoryPath) {
  if (!raw || raw.version !== 2) return null;
  if (!Array.isArray(raw.avatars) || raw.avatars.length === 0 || raw.avatars.length > MAX_AVATARS_PER_PACK) return null;
  const id = String(raw.id || '').trim();
  if (id !== directoryName || !PACK_ID.test(id)) return null;
  const labels = normalizeLabels(raw.labels);
  const avatars = [];
  const seen = new Set();
  for (const rawAvatar of raw.avatars) {
    const avatarId = String(rawAvatar?.id || '').trim();
    if (!AVATAR_ID.test(avatarId) || seen.has(avatarId)) return null;
    const file = String(rawAvatar?.file || '').trim();
    if (!file.endsWith('.webp') || !ASSET_SEGMENT.test(file)) return null;
    seen.add(avatarId);
    avatars.push({
      id: avatarId,
      pack_id: id,
      file,
      url: userAvatarAssetUrl(id, file),
      source: 'user',
      absolutePath: path.join(directoryPath, file),
    });
  }
  return { id, labels, avatars };
}

/**
 * User packs follow the bundled ones. A user pack may never shadow a bundled
 * pack id, and a user avatar id already taken by a bundled avatar is dropped:
 * the bundled manifest is the product contract, user data only adds to it.
 */
function mergeUserPacks(manifest, userPacks) {
  for (const pack of Array.isArray(userPacks) ? userPacks : []) {
    if (manifest.packById.has(pack.id)) continue;
    const avatars = pack.avatars
      .filter((avatar) => !manifest.avatarById.has(avatar.id))
      .map(({ absolutePath, ...avatar }) => avatar);
    if (!avatars.length) continue;
    const merged = { id: pack.id, labels: pack.labels, avatars, source: 'user' };
    manifest.packs.push(merged);
    manifest.packById.set(merged.id, merged);
    for (const avatar of avatars) {
      manifest.avatars.push(avatar);
      manifest.avatarById.set(avatar.id, avatar);
    }
  }
  return manifest;
}

function normalizeEnabledPackIds(value, manifest, errorCode = 'avatar_pack_invalid') {
  if (!Array.isArray(value) || value.length === 0 || value.length > manifest.packs.length) {
    fail(errorCode, 'Select at least one valid avatar pack.', errorCode === 'avatar_state_corrupt' ? 500 : 400);
  }
  const ids = value.map((id) => String(id || '').trim());
  if (new Set(ids).size !== ids.length || ids.some((id) => !manifest.packById.has(id))) {
    fail(errorCode, 'Select at least one valid avatar pack.', errorCode === 'avatar_state_corrupt' ? 500 : 400);
  }
  return ids;
}

function reconcileStatePackIds(value, manifest) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PACKS) {
    fail('avatar_state_corrupt', 'Avatar state contains invalid avatar packs.', 500);
  }
  const ids = value.map((id) => String(id || '').trim());
  if (new Set(ids).size !== ids.length || ids.some((id) => !PACK_ID.test(id))) {
    fail('avatar_state_corrupt', 'Avatar state contains invalid avatar packs.', 500);
  }
  const retained = ids.filter((id) => manifest.packById.has(id));
  return {
    ids: retained.length ? retained : [...manifest.defaultPackIds],
    reconciled: retained.length !== ids.length,
  };
}

function fallbackAvatarId(key, manifest, packIds) {
  const ids = packIds.flatMap((packId) => manifest.packById.get(packId)?.avatars.map((avatar) => avatar.id) || []);
  if (!ids.length) fail('avatar_manifest_invalid', 'Avatar manifest has no usable default avatars.', 500);
  const slot = crypto.createHash('sha256').update(String(key)).digest().readUInt32BE(0) % ids.length;
  return ids[slot];
}

function normalizeCycle(value, manifest, reset = false) {
  const cycle = value || {};
  const order = Array.isArray(cycle.order) ? cycle.order.map((id) => String(id || '')) : [];
  if (order.some((id) => !AVATAR_ID.test(id)) || new Set(order).size !== order.length) {
    fail('avatar_state_corrupt', 'Avatar state contains an invalid cycle.', 500);
  }
  const cursor = Number.isSafeInteger(cycle.cursor) && cycle.cursor >= 0 ? cycle.cursor : 0;
  if (!(cycle.last_assigned === null || (typeof cycle.last_assigned === 'string' && AVATAR_ID.test(cycle.last_assigned)))) {
    fail('avatar_state_corrupt', 'Avatar state contains an invalid last assignment.', 500);
  }
  const catalogueChanged = order.some((id) => !manifest.avatarById.has(id))
    || (cycle.last_assigned && !manifest.avatarById.has(cycle.last_assigned));
  if (reset || catalogueChanged) return { cycle: emptyCycle(), reconciled: true };
  return { cycle: { order, cursor, last_assigned: cycle.last_assigned }, reconciled: false };
}

function normalizeCustomRevision(value) {
  if (value !== null && !(Number.isSafeInteger(value) && value >= 0)) {
    fail('avatar_state_corrupt', 'Avatar state contains an invalid custom revision.', 500);
  }
  return value;
}

function normalizeRecord(value, key, manifest, packIds, legacy = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('avatar_state_corrupt', 'Avatar state contains an invalid agent record.', 500);
  }
  const mode = String(value.mode || '').trim();
  const validModes = legacy ? ['auto', 'custom', 'initials', 'none'] : AVATAR_MODES;
  if (!validModes.includes(mode)) fail('avatar_state_corrupt', 'Avatar state contains an invalid mode.', 500);
  const storedAutomaticAvatarId = legacy ? value.system_avatar_id : value.automatic_avatar_id;
  if (typeof storedAutomaticAvatarId !== 'string' || !AVATAR_ID.test(storedAutomaticAvatarId)) {
    fail('avatar_state_corrupt', 'Avatar state contains an invalid automatic avatar id.', 500);
  }
  const automaticAvatarId = manifest.avatarById.has(storedAutomaticAvatarId)
    ? storedAutomaticAvatarId
    : fallbackAvatarId(key, manifest, packIds);
  const storedSelectedAvatarId = legacy ? null : value.selected_avatar_id;
  if (storedSelectedAvatarId !== null && (typeof storedSelectedAvatarId !== 'string' || !AVATAR_ID.test(storedSelectedAvatarId))) {
    fail('avatar_state_corrupt', 'Avatar state contains an invalid selected avatar id.', 500);
  }
  if (mode === 'system' && !storedSelectedAvatarId) {
    fail('avatar_state_corrupt', 'Avatar state is missing its selected system avatar.', 500);
  }
  const selectedAvatarId = storedSelectedAvatarId && manifest.avatarById.has(storedSelectedAvatarId)
    ? storedSelectedAvatarId
    : storedSelectedAvatarId ? automaticAvatarId : null;
  return {
    record: {
      mode,
      automatic_avatar_id: automaticAvatarId,
      selected_avatar_id: selectedAvatarId,
      custom_revision: normalizeCustomRevision(value.custom_revision),
      ...(value.explicit === true ? { explicit: true } : {}),
      ...(value.custom_origin != null ? { custom_origin: scopeId(value.custom_origin) } : {}),
    },
    reconciled: legacy || automaticAvatarId !== storedAutomaticAvatarId || selectedAvatarId !== storedSelectedAvatarId,
  };
}

function normalizeScope(rawScopeRecord, manifest, legacy = false) {
  if (!rawScopeRecord || typeof rawScopeRecord !== 'object' || Array.isArray(rawScopeRecord)) {
    fail('avatar_state_corrupt', 'Avatar state contains an invalid scope.', 500);
  }
  const packResult = legacy
    ? { ids: [...manifest.defaultPackIds], reconciled: true }
    : reconcileStatePackIds(rawScopeRecord.enabled_pack_ids, manifest);
  const enabledPackIds = packResult.ids;
  if (!rawScopeRecord.agents || typeof rawScopeRecord.agents !== 'object' || Array.isArray(rawScopeRecord.agents)) {
    fail('avatar_state_corrupt', 'Avatar state contains an invalid agent map.', 500);
  }
  if (Object.keys(rawScopeRecord.agents).length > MAX_AGENTS_PER_SCOPE) {
    fail('avatar_state_corrupt', 'Avatar state contains too many agents.', 500);
  }
  const agents = {};
  let reconciled = packResult.reconciled;
  for (const [rawKey, rawRecord] of Object.entries(rawScopeRecord.agents)) {
    const key = normalizeAgentKey(rawKey);
    const result = normalizeRecord(rawRecord, key, manifest, enabledPackIds, legacy);
    agents[key] = result.record;
    reconciled ||= result.reconciled;
  }
  const normalizedCycle = normalizeCycle(rawScopeRecord.cycle, manifest, packResult.reconciled);
  reconciled ||= normalizedCycle.reconciled;
  return {
    scope: {
      cycle: normalizedCycle.cycle,
      enabled_pack_ids: enabledPackIds,
      agents,
      ...(rawScopeRecord.explicit_packs === true ? { explicit_packs: true } : {}),
      ...(rawScopeRecord.adopted_into != null ? { adopted_into: scopeId(rawScopeRecord.adopted_into) } : {}),
    },
    reconciled,
  };
}

function normalizeState(value, manifest) {
  if (!value) return { state: emptyState(), migrated: false };
  const legacy = value.version === 1;
  if ((!legacy && value.version !== AVATAR_SCHEMA_VERSION) || !value.scopes || typeof value.scopes !== 'object'
      || Array.isArray(value.scopes) || Object.keys(value.scopes).length > MAX_SCOPES) {
    fail('avatar_state_corrupt', 'Avatar state is corrupt.', 500);
  }
  const state = emptyState();
  const bindings = value.route_bindings ?? {};
  if (typeof bindings !== 'object' || !bindings || Array.isArray(bindings) || Object.keys(bindings).length > MAX_SCOPES) {
    fail('avatar_state_corrupt', 'Avatar source bindings are corrupt.', 500);
  }
  for (const [source, target] of Object.entries(bindings)) state.route_bindings[scopeId(source)] = scopeId(target);
  let migrated = legacy;
  for (const [rawScope, rawScopeRecord] of Object.entries(value.scopes)) {
    const id = scopeId(rawScope);
    const result = normalizeScope(rawScopeRecord, manifest, legacy);
    state.scopes[id] = result.scope;
    migrated ||= result.reconciled;
  }
  return { state, migrated };
}

function publicRecord(record, manifest) {
  const systemAvatarId = record.mode === 'system' ? record.selected_avatar_id : record.automatic_avatar_id;
  const avatar = manifest.avatarById.get(systemAvatarId) || null;
  return {
    mode: record.mode,
    system_avatar_id: avatar?.id || null,
    system_avatar_url: avatar?.url || null,
    custom_revision: record.custom_revision,
  };
}

export function avatarConnectionContext(connection, verifiedInstanceId) {
  if (!connection?.id || !connection.remote_url || connection.enabled === false) {
    fail('avatar_connection_unsupported', 'This connection does not support avatars.', 503);
  }
  let endpoint;
  try {
    const parsed = new URL(connection.remote_url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search
        || parsed.hash || !['', '/'].includes(parsed.pathname)) throw new Error();
    endpoint = parsed.origin;
  } catch {
    fail('avatar_connection_unsupported', 'Source identity is unavailable.', 503);
  }
  const instanceId = String(verifiedInstanceId || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(instanceId)) {
    fail('avatar_connection_unsupported', 'Source identity is unavailable.', 503);
  }
  return {
    connectionId: connection.id,
    endpointFingerprint: fingerprintText(endpoint),
    scopeId: `avatar-${crypto.createHash('sha256').update(JSON.stringify(['agent-avatar-v2', instanceId])).digest('hex')}`,
    legacyScopeId: `avatar-${crypto.createHash('sha256').update(JSON.stringify(['agent-avatar-v1', connection.id, endpoint])).digest('hex')}`,
  };
}

// The local route key is independent of HASHI availability. A credential
// fingerprint separates local data when the configured authority changes.
export function avatarLocalConnectionContext(connection, credentialFingerprint = '') {
  const base = avatarConnectionContext(connection, 'workbench-local');
  return { ...base, scopeId: `avatar-${crypto.createHash('sha256').update(JSON.stringify([
    'agent-avatar-local-v1', base.connectionId, base.endpointFingerprint, String(credentialFingerprint || ''),
  ])).digest('hex')}` };
}

export class AgentAvatarStore {
  constructor({ env = process.env, stateDir, filePath, manifestPath, random = Math.random, now = () => Date.now(), io = fs, onChange = null } = {}) {
    this.io = io;
    this.random = typeof random === 'function' ? random : Math.random;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.manifestPath = manifestPath
      || env.HASHI_WORKBENCH_AVATAR_MANIFEST
      || (env.HASHI_WORKBENCH_UI_DIR
        ? path.join(path.resolve(env.HASHI_WORKBENCH_UI_DIR), 'avatars', 'manifest.json')
        : DEFAULT_MANIFEST_PATH);
    this.filePath = filePath || path.join(
      stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
      'avatars', 'preferences.json',
    );
    this.customRoot = path.join(path.dirname(this.filePath), 'custom');
    // User packs sit next to the preferences file, inside the user state
    // directory: never read from the repository, never part of the UI bundle.
    this.userPacksRoot = path.join(path.dirname(this.filePath), 'packs');
  }

  userPacks() {
    let entries;
    try {
      entries = this.io.readdirSync(this.userPacksRoot, { withFileTypes: true });
    } catch {
      return [];
    }
    if (!Array.isArray(entries)) return [];
    const packs = [];
    for (const entry of entries) {
      if (packs.length >= MAX_USER_PACKS) break;
      if (!entry?.isDirectory?.()) continue;
      const directoryName = String(entry.name || '');
      if (!PACK_ID.test(directoryName)) continue;
      const directoryPath = path.join(this.userPacksRoot, directoryName);
      let raw;
      try {
        raw = JSON.parse(this.io.readFileSync(path.join(directoryPath, USER_PACK_MANIFEST), 'utf8'));
      } catch {
        continue;
      }
      let pack;
      try {
        pack = normalizeUserPack(directoryName, raw, directoryPath);
      } catch {
        continue;
      }
      if (!pack) continue;
      const avatars = pack.avatars.filter((avatar) => userAssetExists(this.io, avatar.absolutePath));
      if (avatars.length) packs.push({ ...pack, avatars });
    }
    packs.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    return packs;
  }

  /**
   * One image of a user pack. The catalogue decides what exists, and the file
   * read must still resolve inside that pack's own directory, so a pack folder
   * can never publish notes, extra pages or files no manifest vouched for.
   */
  userAvatarAsset(packId, fileName) {
    const id = String(packId || '');
    const name = String(fileName || '');
    if (!PACK_ID.test(id) || !ASSET_SEGMENT.test(name)) return null;
    const pack = this.manifest().packById.get(id);
    if (!pack || pack.source !== 'user') return null;
    if (!pack.avatars.some((avatar) => avatar.pack_id === id && avatar.file === name)) return null;
    const directory = path.join(this.userPacksRoot, id);
    const absolute = path.join(directory, name);
    const relative = path.relative(directory, absolute);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    // The name check above works on the strings. Resolve the links too, so a
    // file inside the folder cannot lead the read to somewhere else on disk.
    const realpath = (target) => (typeof this.io.realpathSync === 'function'
      ? this.io.realpathSync(target)
      : fs.realpathSync(target));
    let realDirectory;
    let realFile;
    try {
      realDirectory = realpath(directory);
      realFile = realpath(absolute);
      if (!this.io.lstatSync(absolute).isFile()) return null;
    } catch {
      return null;
    }
    const resolved = path.relative(realDirectory, realFile);
    if (!resolved || resolved.startsWith('..') || path.isAbsolute(resolved)) return null;
    try {
      return this.io.readFileSync(realFile);
    } catch {
      return null;
    }
  }

  manifest() {
    return mergeUserPacks(normalizeManifest(safeJson(this.manifestPath, this.io)), this.userPacks());
  }

  manifestIds() {
    const robots = this.manifest().packById.get('robots');
    return robots ? robots.avatars.map((avatar) => avatar.id) : [];
  }

  catalogue() {
    const manifest = this.manifest();
    return {
      version: AVATAR_SCHEMA_VERSION,
      packs: manifest.packs.map((pack) => ({
        id: pack.id,
        labels: { ...pack.labels },
        source: pack.source,
        avatars: pack.avatars.map((avatar) => ({ id: avatar.id, pack_id: avatar.pack_id, url: avatar.url, source: avatar.source })),
      })),
      avatars: manifest.avatars.map((avatar) => ({ id: avatar.id, pack_id: avatar.pack_id, url: avatar.url, source: avatar.source })),
    };
  }

  load() {
    const manifest = this.manifest();
    let raw;
    try {
      if (this.io.statSync(this.filePath).size > MAX_FILE_BYTES) fail('avatar_state_corrupt', 'Avatar state is too large.', 500);
      raw = JSON.parse(this.io.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return emptyState();
      if (error instanceof AgentAvatarError) throw error;
      fail('avatar_state_unreadable', 'Avatar state is unreadable.', 500);
    }
    const { state, migrated } = normalizeState(raw, manifest);
    if (migrated) atomicJsonWrite(this.filePath, state, this.io);
    return state;
  }

  adoptLegacyScope(context) {
    const sid = scopeId(context.scopeId), legacyId = scopeId(context.legacyScopeId);
    const state = this.load();
    if (state.scopes[sid] || !state.scopes[legacyId]) return;
    if (Object.keys(state.scopes).length >= MAX_SCOPES) fail('avatar_scope_limit', 'Too many avatar scopes.', 413);
    const legacy = state.scopes[legacyId];
    // Only the currently authenticated route can carry its existing preferences.
    // Old routes remain intact; no unrelated endpoint is searched or guessed.
    for (const [key, record] of Object.entries(legacy.agents)) {
      if (record.custom_revision == null) continue;
      const bytes = this.readCustom(legacyId, key);
      if (!bytes) fail('avatar_custom_unreadable', 'Custom avatar could not be migrated.', 500);
      const target = this.customFilePath(sid, key);
      this.io.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      const temporary = `${target}.tmp-${process.pid}-${crypto.randomUUID()}`;
      try { writeDurableFile(temporary, bytes, { io: this.io }); this.io.renameSync(temporary, target); }
      finally { try { this.io.rmSync(temporary, { force: true }); } catch { /* publication removed it */ } }
    }
    state.scopes[sid] = structuredClone(legacy);
    atomicJsonWrite(this.filePath, state, this.io);
  }

  trustedScope(localScopeId) {
    const local = scopeId(localScopeId);
    return this.load().route_bindings[local] || local;
  }

  bindAuthenticated(localContext, authenticatedContext) {
    const local = scopeId(localContext.scopeId), target = scopeId(authenticatedContext.scopeId);
    this.adoptLegacyScope(authenticatedContext);
    const state = this.load();
    const provisional = state.scopes[local];
    if (state.route_bindings[local] === target && (!provisional || provisional.adopted_into)) return;
    if (provisional && !provisional.adopted_into) {
      let destination = state.scopes[target];
      if (!destination) {
        if (Object.keys(state.scopes).length >= MAX_SCOPES) fail('avatar_scope_limit', 'Too many avatar scopes.', 413);
        destination = structuredClone(provisional);
        destination.agents = {};
        delete destination.adopted_into;
        state.scopes[target] = destination;
      } else if (provisional.explicit_packs) {
        destination.enabled_pack_ids = [...provisional.enabled_pack_ids];
        destination.cycle = emptyCycle();
        destination.explicit_packs = true;
      }
      for (const [key, record] of Object.entries(provisional.agents)) {
        if (destination.agents[key] && !record.explicit) continue;
        const copy = structuredClone(record);
        if (copy.custom_revision != null) {
          if (!this.readCustom(local, key)) fail('avatar_custom_unreadable', 'Custom avatar could not be migrated.', 500);
          // Point at the unchanged original file. Publishing the preferences
          // cannot overwrite the old image if migration is interrupted.
          copy.custom_origin = copy.custom_origin || local;
        }
        destination.agents[key] = copy;
      }
      provisional.adopted_into = target;
    }
    if (!state.route_bindings[local] && Object.keys(state.route_bindings).length >= MAX_SCOPES) {
      fail('avatar_scope_limit', 'Too many avatar sources.', 413);
    }
    state.route_bindings[local] = target;
    atomicJsonWrite(this.filePath, state, this.io);
  }

  shuffle(items) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  selectedAvatarIds(manifest, packIds) {
    return packIds.flatMap((packId) => manifest.packById.get(packId).avatars.map((avatar) => avatar.id));
  }

  balancedCycle(manifest, packIds, previousLast) {
    const buckets = packIds.map((packId) => ({
      packId,
      ids: this.shuffle(manifest.packById.get(packId).avatars.map((avatar) => avatar.id)),
    }));
    const order = [];
    while (buckets.some((bucket) => bucket.ids.length)) {
      const round = this.shuffle(buckets.filter((bucket) => bucket.ids.length));
      for (const bucket of round) order.push(bucket.ids.pop());
    }
    if (previousLast && order.length > 1 && order[0] === previousLast) {
      const swap = order.findIndex((id, index) => index > 0 && id !== previousLast);
      if (swap > 0) [order[0], order[swap]] = [order[swap], order[0]];
    }
    return order;
  }

  nextSystemAvatarId(scope, manifest) {
    const ids = this.selectedAvatarIds(manifest, scope.enabled_pack_ids);
    const cycle = scope.cycle;
    const validOrder = Array.isArray(cycle.order) && cycle.order.length === ids.length
      && cycle.order.every((id) => ids.includes(id));
    if (!validOrder || !Number.isSafeInteger(cycle.cursor) || cycle.cursor < 0) {
      cycle.order = this.balancedCycle(manifest, scope.enabled_pack_ids, cycle.last_assigned);
      cycle.cursor = 0;
    }
    if (cycle.cursor >= cycle.order.length) {
      cycle.order = this.balancedCycle(manifest, scope.enabled_pack_ids, cycle.last_assigned);
      cycle.cursor = 0;
    }
    const id = cycle.order[cycle.cursor];
    cycle.cursor += 1;
    return id;
  }

  ensureScope(state, id, manifest) {
    let scope = state.scopes[id];
    if (!scope) {
      scope = emptyScope(manifest.defaultPackIds);
      state.scopes[id] = scope;
    }
    return scope;
  }

  ensureScopeRecord(state, id, key, manifest) {
    const scope = this.ensureScope(state, id, manifest);
    let record = scope.agents[key];
    if (!record) {
      if (Object.keys(scope.agents).length >= MAX_AGENTS_PER_SCOPE) fail('avatar_agent_limit', 'Too many avatars for this connection.', 413);
      const automaticAvatarId = this.nextSystemAvatarId(scope, manifest);
      record = { mode: 'auto', automatic_avatar_id: automaticAvatarId, selected_avatar_id: null, custom_revision: null };
      scope.agents[key] = record;
      scope.cycle.last_assigned = automaticAvatarId;
      atomicJsonWrite(this.filePath, state, this.io);
      try {
        this.onChange?.({ event: 'avatar.auto_assigned', scope_summary: id.slice(0, 19), agent_key: key.slice(0, 64), system_avatar_id: automaticAvatarId });
      } catch { /* advisory */ }
    }
    return record;
  }

  ensureAgent(id, agentOrKey) {
    const sid = scopeId(id);
    const key = normalizeAgentKey(agentOrKey);
    const manifest = this.manifest();
    const state = this.load();
    const record = this.ensureScopeRecord(state, sid, key, manifest);
    return publicRecord(record, manifest);
  }

  get(id, agentOrKey) {
    const sid = scopeId(id);
    const key = normalizeAgentKey(agentOrKey);
    const manifest = this.manifest();
    const scope = this.load().scopes[sid];
    const record = scope?.agents[key];
    return record ? publicRecord(record, manifest) : null;
  }

  listScope(id) {
    const sid = scopeId(id);
    const manifest = this.manifest();
    const scope = this.load().scopes[sid];
    const avatars = {};
    if (scope) for (const [key, record] of Object.entries(scope.agents)) avatars[key] = publicRecord(record, manifest);
    return avatars;
  }

  getEnabledPacks(id) {
    const sid = scopeId(id);
    const manifest = this.manifest();
    const scope = this.load().scopes[sid];
    return [...(scope?.enabled_pack_ids || manifest.defaultPackIds)];
  }

  setEnabledPacks(id, packIds) {
    const sid = scopeId(id);
    const manifest = this.manifest();
    const enabled = normalizeEnabledPackIds(packIds, manifest);
    const state = this.load();
    const scope = this.ensureScope(state, sid, manifest);
    scope.enabled_pack_ids = enabled;
    scope.explicit_packs = true;
    scope.cycle = emptyCycle();
    atomicJsonWrite(this.filePath, state, this.io);
    try { this.onChange?.({ event: 'avatar.packs_changed', scope_summary: sid.slice(0, 19), pack_count: enabled.length }); } catch { /* advisory */ }
    return [...enabled];
  }

  reshuffleAutomatic(id) {
    const sid = scopeId(id);
    const manifest = this.manifest();
    const state = this.load();
    const scope = this.ensureScope(state, sid, manifest);
    const updated = {};
    scope.cycle = emptyCycle();
    for (const [key, record] of Object.entries(scope.agents)) {
      if (record.mode !== 'auto') continue;
      const automaticAvatarId = this.nextSystemAvatarId(scope, manifest);
      record.automatic_avatar_id = automaticAvatarId;
      record.selected_avatar_id = null;
      record.explicit = true;
      scope.cycle.last_assigned = automaticAvatarId;
      updated[key] = publicRecord(record, manifest);
    }
    if (Object.keys(updated).length) atomicJsonWrite(this.filePath, state, this.io);
    try { this.onChange?.({ event: 'avatar.automatic_reshuffled', scope_summary: sid.slice(0, 19), agent_count: Object.keys(updated).length }); } catch { /* advisory */ }
    return updated;
  }

  commit(id, key, mutate) {
    const sid = scopeId(id);
    const agentKey = normalizeAgentKey(key);
    const manifest = this.manifest();
    const state = this.load();
    const record = this.ensureScopeRecord(state, sid, agentKey, manifest);
    mutate(record, manifest);
    record.explicit = true;
    atomicJsonWrite(this.filePath, state, this.io);
    return publicRecord(record, manifest);
  }

  setMode(id, agentOrKey, mode) {
    if (!['auto', 'initials', 'none'].includes(mode)) fail('avatar_mode_invalid', 'Avatar mode is invalid.', 400);
    const key = normalizeAgentKey(agentOrKey);
    this.removeCustomFile(id, key);
    return this.commit(id, key, (record) => {
      record.mode = mode;
      record.selected_avatar_id = null;
      record.custom_revision = null;
      delete record.custom_origin;
    });
  }

  setSystemAvatar(id, agentOrKey, systemAvatarId) {
    const avatarId = String(systemAvatarId || '').trim();
    const manifest = this.manifest();
    if (!manifest.avatarById.has(avatarId)) fail('avatar_system_invalid', 'Select a valid bundled avatar.', 400);
    const key = normalizeAgentKey(agentOrKey);
    this.removeCustomFile(id, key);
    return this.commit(id, key, (record) => {
      record.mode = 'system';
      record.selected_avatar_id = avatarId;
      record.custom_revision = null;
      delete record.custom_origin;
    });
  }

  setCustom(id, agentOrKey, webpBytes) {
    if (!Buffer.isBuffer(webpBytes) || webpBytes.length === 0) fail('avatar_image_invalid', 'Avatar image is invalid.', 400);
    const key = normalizeAgentKey(agentOrKey);
    const filePath = this.customFilePath(id, key);
    this.io.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    try {
      writeDurableFile(temporary, webpBytes, { io: this.io });
      this.io.renameSync(temporary, filePath);
    } finally {
      try { this.io.rmSync(temporary, { force: true }); } catch { /* renamed */ }
    }
    const revision = this.now();
    return this.commit(id, key, (record) => {
      record.mode = 'custom';
      delete record.custom_origin;
      record.custom_revision = Number.isSafeInteger(revision) ? revision : Date.now();
    });
  }

  bundledManifest() {
    return normalizeManifest(safeJson(this.manifestPath, this.io));
  }

  userPackManifestPath(packId) {
    return path.join(this.userPacksRoot, packId, USER_PACK_MANIFEST);
  }

  readUserPackRaw(packId) {
    try {
      return JSON.parse(this.io.readFileSync(this.userPackManifestPath(packId), 'utf8'));
    } catch {
      return null;
    }
  }

  writeUserPackImage(packId, fileName, webpBytes) {
    const directory = path.join(this.userPacksRoot, packId);
    this.io.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const target = path.join(directory, fileName);
    const temporary = `${target}.tmp-${process.pid}-${crypto.randomUUID()}`;
    try {
      writeDurableFile(temporary, webpBytes, { io: this.io });
      this.io.renameSync(temporary, target);
    } finally {
      try { this.io.rmSync(temporary, { force: true }); } catch { /* renamed */ }
    }
  }

  requireUserPack(packId) {
    const id = String(packId || '');
    if (this.bundledManifest().packById.has(id)) fail('avatar_pack_readonly', 'Bundled avatar packs cannot be changed.', 400);
    const raw = PACK_ID.test(id) ? this.readUserPackRaw(id) : null;
    if (!raw) fail('avatar_pack_missing', 'That avatar pack does not exist.', 404);
    return { id, raw };
  }

  /** Create a pack together with its first image: an empty pack is never offered. */
  createUserPack(label, webpBytes) {
    const name = String(label || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) fail('avatar_pack_label_required', 'Give the avatar pack a name.', 400);
    if (!Buffer.isBuffer(webpBytes) || webpBytes.length === 0) fail('avatar_image_invalid', 'Avatar image is invalid.', 400);
    if (this.userPacks().length >= MAX_USER_PACKS) fail('avatar_pack_limit', `Only ${MAX_USER_PACKS} avatar packs can be kept on this machine.`, 409);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'pack';
    const bundled = this.bundledManifest().packById;
    let id = `user-${slug}`;
    let suffix = 2;
    while (bundled.has(id) || this.readUserPackRaw(id)) { id = `user-${slug}-${suffix}`; suffix += 1; }
    const avatarId = `${id}-001`;
    this.writeUserPackImage(id, `${avatarId}.webp`, webpBytes);
    atomicJsonWrite(this.userPackManifestPath(id), {
      version: 2,
      id,
      labels: { en: name },
      avatars: [{ id: avatarId, file: `${avatarId}.webp` }],
    }, this.io);
    const pack = this.manifest().packById.get(id);
    if (!pack) fail('avatar_pack_missing', 'The avatar pack could not be created.', 500);
    return pack;
  }

  addUserPackAvatar(packId, webpBytes) {
    const { id, raw } = this.requireUserPack(packId);
    if (!Buffer.isBuffer(webpBytes) || webpBytes.length === 0) fail('avatar_image_invalid', 'Avatar image is invalid.', 400);
    const avatars = Array.isArray(raw.avatars) ? raw.avatars.slice() : [];
    if (avatars.length >= MAX_AVATARS_PER_PACK) fail('avatar_pack_full', 'That avatar pack is full.', 413);
    const taken = new Set(avatars.map((avatar) => String(avatar?.id || '')));
    let index = avatars.length + 1;
    let avatarId = `${id}-${String(index).padStart(3, '0')}`;
    while (taken.has(avatarId)) { index += 1; avatarId = `${id}-${String(index).padStart(3, '0')}`; }
    this.writeUserPackImage(id, `${avatarId}.webp`, webpBytes);
    avatars.push({ id: avatarId, file: `${avatarId}.webp` });
    atomicJsonWrite(this.userPackManifestPath(id), { ...raw, version: 2, id, avatars }, this.io);
    const pack = this.manifest().packById.get(id);
    return pack ? pack.avatars[pack.avatars.length - 1] : { id: avatarId, pack_id: id, file: `${avatarId}.webp` };
  }

  deleteUserPack(packId) {
    const { id } = this.requireUserPack(packId);
    this.io.rmSync(path.join(this.userPacksRoot, id), { recursive: true, force: true });
    return { ok: true, pack_id: id };
  }

  /** Deleting a pack's last image deletes the pack: an empty pack is never offered. */
  deleteUserPackAvatar(packId, avatarId) {
    const { id, raw } = this.requireUserPack(packId);
    const name = String(avatarId || '');
    const avatars = Array.isArray(raw.avatars) ? raw.avatars.slice() : [];
    if (!avatars.some((avatar) => String(avatar?.id || '') === name)) fail('avatar_missing', 'That avatar does not exist.', 404);
    const left = avatars.filter((avatar) => String(avatar?.id || '') !== name);
    if (left.length === 0) return this.deleteUserPack(id);
    atomicJsonWrite(this.userPackManifestPath(id), { ...raw, version: 2, id, avatars: left }, this.io);
    try { this.io.rmSync(path.join(this.userPacksRoot, id, `${name}.webp`), { force: true }); } catch { /* best effort */ }
    return { ok: true, pack_id: id, avatar_id: name };
  }

  customFilePath(id, agentOrKey) {
    const sid = scopeId(id);
    const key = normalizeAgentKey(agentOrKey);
    const directory = path.join(this.customRoot, crypto.createHash('sha256').update(sid).digest('hex').slice(0, 32));
    const filename = `${crypto.createHash('sha256').update(key).digest('hex')}.webp`;
    return path.join(directory, filename);
  }

  customExists(id, agentOrKey) {
    try {
      return this.io.statSync(this.customFilePath(id, agentOrKey)).isFile();
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      throw error;
    }
  }

  readCustom(id, agentOrKey) {
    const sid = scopeId(id), key = normalizeAgentKey(agentOrKey);
    const origin = this.load().scopes[sid]?.agents[key]?.custom_origin || sid;
    const filePath = this.customFilePath(origin, key);
    try {
      return this.io.readFileSync(filePath);
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      fail('avatar_custom_unreadable', 'Custom avatar could not be read.', 500);
      return null;
    }
  }

  removeCustomFile(id, agentOrKey) {
    const filePath = this.customFilePath(id, agentOrKey);
    try { this.io.rmSync(filePath, { force: true }); } catch (error) {
      if (error?.code !== 'ENOENT') fail('avatar_custom_unwritable', 'Custom avatar could not be removed.', 500);
    }
  }
}
