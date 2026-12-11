import express from 'express';
import multer from 'multer';
import sharp from 'sharp';

import {
  AgentAvatarError,
  avatarConnectionContext,
  avatarLocalConnectionContext,
} from './agent_avatar_store.js';
import { isLocalWorkbenchRequest } from './local_workbench_request.js';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const AVATAR_SIZE = 96;
const AVATAR_QUALITY = 82;
const ALLOWED_INPUT_FORMATS = new Set(['jpeg', 'png', 'webp']);

function fail(code, message, status = 400) {
  throw new AgentAvatarError(code, message, status);
}

function respondError(error, res) {
  const known = error instanceof AgentAvatarError || (typeof error?.code === 'string' && Number.isInteger(error.status));
  const status = known ? error.status : 500;
  return res.status(status).json({
    ok: false,
    error_code: known ? error.code : 'avatar_internal_error',
    error: known ? error.message : 'Avatar request failed.',
  });
}

export async function decodeAvatar(bytes) {
  try {
    const image = sharp(bytes, { failOn: 'error' });
    const metadata = await image.metadata();
    if (!metadata.format || !ALLOWED_INPUT_FORMATS.has(metadata.format)) {
      fail('avatar_image_invalid', 'Avatar image must be a JPEG, PNG or WebP image.', 400);
    }
    return await image
      .rotate()
      .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', position: 'centre' })
      .webp({ quality: AVATAR_QUALITY })
      .toBuffer();
  } catch (error) {
    if (error instanceof AgentAvatarError) throw error;
    fail('avatar_image_invalid', 'Avatar image could not be decoded.', 400);
    return null;
  }
}

/**
 * Images of user (non-bundled) avatar packs. Not a directory mount: the store
 * answers per catalogue entry, so a pack folder can never publish a file its
 * manifest did not list.
 */
export function createUserAvatarAssetRouter({ store } = {}) {
  if (!store || typeof store.userAvatarAsset !== 'function') {
    throw new TypeError('AgentAvatarStore with user pack support is required.');
  }
  const router = express.Router();
  // The pack list itself: ids, labels and image urls of the packs the user
  // added. No connection scope is involved, so a picker can show them even
  // when HASHI is offline; the bundled library keeps coming from the UI bundle.
  router.get('/', (req, res) => {
    // Same merged catalogue the image reader and the save path use: a user pack
    // that lost an id to a bundled one is not offered here either, so what the
    // picker shows is exactly what can be stored.
    const catalogue = typeof store.catalogue === 'function' ? store.catalogue() : { packs: [] };
    const packs = (Array.isArray(catalogue.packs) ? catalogue.packs : [])
      .filter((pack) => pack.source === 'user');
    res.set('Cache-Control', 'no-store');
    return res.json({
      ok: true,
      packs: packs.map((pack) => ({
        id: pack.id,
        labels: { ...pack.labels },
        source: 'user',
        avatars: pack.avatars.map((avatar) => ({
          id: avatar.id, pack_id: avatar.pack_id, url: avatar.url, source: 'user',
        })),
      })),
    });
  });
  router.get('/:packId/:file', (req, res) => {
    let bytes = null;
    try {
      bytes = store.userAvatarAsset(req.params.packId, req.params.file);
    } catch {
      bytes = null;
    }
    if (!bytes) {
      return res.status(404).json({
        ok: false, error_code: 'avatar_asset_not_found', error: 'Avatar image is not available.',
      });
    }
    res.set('Content-Type', 'image/webp');
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(bytes);
  });
  return router;
}

export function createAgentAvatarRouter({ store, getConnection, getInstanceIdentity, getCredentialFingerprint = () => '', debugLog, isAllowed = isLocalWorkbenchRequest } = {}) {
  if (!store || typeof getConnection !== 'function') {
    throw new TypeError('AgentAvatarStore and a connection resolver are required.');
  }
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 4, fieldSize: 1024 },
  });

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    if (!isAllowed(req)) {
      return res.status(403).json({
        ok: false,
        error_code: 'avatar_origin_denied',
        error: 'Avatar requests must come from this Workbench.',
      });
    }
    return next();
  });

  async function contextFor(req, { image = false } = {}) {
    const connection = getConnection();
    if (!connection) fail('avatar_connection_unsupported', 'Source identity is unavailable.', 503);
    const credential = String(getCredentialFingerprint() || '');
    const local = avatarLocalConnectionContext(connection, credential);
    const sourceId = req.get('X-Workbench-Connection-Id') || (image ? req.query.connection_id : '');
    const sourceScope = req.get('X-Workbench-Connection-Scope') || (image ? req.query.connection_scope : '');
    if (sourceId !== local.connectionId || sourceScope !== local.endpointFingerprint) {
      fail('avatar_connection_changed', 'Connection changed; reload avatars.', 409);
    }
    // A transient or unavailable HASHI never gates this local preference.
    // The bounded probe is only used to import the previously verified scope.
    let timer;
    const identity = await Promise.race([
      Promise.resolve().then(() => getInstanceIdentity?.(connection)).catch(() => null),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 300); timer.unref?.(); }),
    ]);
    clearTimeout(timer);
    const current = getConnection();
    if (current?.id !== connection.id || current?.remote_url !== connection.remote_url || current?.enabled === false
        || String(getCredentialFingerprint() || '') !== credential) {
      fail('avatar_connection_changed', 'Connection changed; reload avatars.', 409);
    }
    if (identity) {
      const verified = avatarConnectionContext(connection, identity);
      store.bindAuthenticated(local, verified);
      return verified;
    }
    return { ...local, scopeId: store.trustedScope(local.scopeId) };
  }

  const packView = (pack) => ({
    id: pack.id,
    labels: { ...pack.labels },
    source: pack.source,
    avatars: pack.avatars.map((avatar) => ({ id: avatar.id, pack_id: avatar.pack_id, url: avatar.url, source: avatar.source })),
  });

  router.post('/avatar-packs/packs', upload.single('image'), async (req, res) => {
    try {
      const webp = await decodeAvatar(req.file?.buffer);
      const pack = store.createUserPack(req.body?.name, webp);
      return res.status(201).json({ ok: true, pack: packView(pack) });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.post('/avatar-packs/packs/:packId/avatars', upload.single('image'), async (req, res) => {
    try {
      const webp = await decodeAvatar(req.file?.buffer);
      const avatar = store.addUserPackAvatar(req.params.packId, webp);
      return res.status(201).json({ ok: true, avatar: { id: avatar.id, pack_id: avatar.pack_id, url: avatar.url, source: avatar.source } });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.delete('/avatar-packs/packs/:packId', (req, res) => {
    try {
      return res.json(store.deleteUserPack(req.params.packId));
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.delete('/avatar-packs/packs/:packId/avatars/:avatarId', (req, res) => {
    try {
      return res.json(store.deleteUserPackAvatar(req.params.packId, req.params.avatarId));
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.get('/agent-avatars', async (req, res) => {
    try {
      const context = await contextFor(req);
      return res.json({ ok: true, avatars: store.listScope(context.scopeId) });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.get('/avatar-catalogue', async (req, res) => {
    try {
      const context = await contextFor(req);
      return res.json({
        ok: true,
        catalogue: store.catalogue(),
        enabled_pack_ids: store.getEnabledPacks(context.scopeId),
      });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.post('/avatar-packs', async (req, res) => {
    try {
      const context = await contextFor(req);
      const enabledPackIds = store.setEnabledPacks(context.scopeId, req.body?.enabled_pack_ids);
      try {
        debugLog?.record('avatar.packs_changed', {
          scope_summary: context.scopeId.slice(0, 19),
          pack_count: enabledPackIds.length,
        });
      } catch { /* observability is advisory */ }
      return res.json({ ok: true, enabled_pack_ids: enabledPackIds });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.post('/avatar-packs/shuffle', async (req, res) => {
    try {
      const context = await contextFor(req);
      const avatars = store.reshuffleAutomatic(context.scopeId);
      try {
        debugLog?.record('avatar.automatic_reshuffled', {
          scope_summary: context.scopeId.slice(0, 19),
          agent_count: Object.keys(avatars).length,
        });
      } catch { /* observability is advisory */ }
      return res.json({ ok: true, avatars });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.post('/agents/:agentId/avatar/ensure', async (req, res) => {
    try {
      const context = await contextFor(req);
      const avatar = store.ensureAgent(context.scopeId, req.params.agentId);
      return res.json({ ok: true, avatar });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.post('/agents/:agentId/avatar/system', async (req, res) => {
    try {
      const context = await contextFor(req);
      const avatar = store.setSystemAvatar(context.scopeId, req.params.agentId, req.body?.system_avatar_id);
      try {
        debugLog?.record('avatar.system_selected', {
          scope_summary: context.scopeId.slice(0, 19),
          agent_key: String(req.params.agentId).slice(0, 64),
          system_avatar_id: avatar.system_avatar_id,
        });
      } catch { /* observability is advisory */ }
      return res.json({ ok: true, avatar });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.post('/agents/:agentId/avatar', upload.single('avatar'), async (req, res) => {
    try {
      const context = await contextFor(req);
      if (!req.file?.buffer?.length) fail('avatar_file_required', 'An avatar image is required.', 400);
      const webp = await decodeAvatar(req.file.buffer);
      const confirmed = await contextFor(req);
      if (confirmed.scopeId !== context.scopeId) fail('avatar_connection_changed', 'Connection changed; reload avatars.', 409);
      const avatar = store.setCustom(context.scopeId, req.params.agentId, webp);
      try {
        debugLog?.record('avatar.custom_uploaded', {
          scope_summary: context.scopeId.slice(0, 19),
          agent_key: String(req.params.agentId).slice(0, 64),
          output_bytes: webp.length,
        });
      } catch { /* observability is advisory */ }
      return res.status(201).json({ ok: true, avatar });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.post('/agents/:agentId/avatar/mode', async (req, res) => {
    try {
      const context = await contextFor(req);
      const mode = String(req.body?.mode || '').trim();
      const avatar = store.setMode(context.scopeId, req.params.agentId, mode);
      try {
        debugLog?.record('avatar.mode_changed', {
          scope_summary: context.scopeId.slice(0, 19),
          agent_key: String(req.params.agentId).slice(0, 64),
          mode,
        });
      } catch { /* observability is advisory */ }
      return res.json({ ok: true, avatar });
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.get('/agents/:agentId/avatar/custom', async (req, res) => {
    try {
      const context = await contextFor(req, { image: true });
      const bytes = store.readCustom(context.scopeId, req.params.agentId);
      if (!bytes) {
        return res.status(404).json({ ok: false, error_code: 'avatar_custom_missing', error: 'No custom avatar is set.' });
      }
      res.set('Content-Type', 'image/webp');
      res.set('Cache-Control', 'no-store');
      return res.send(bytes);
    } catch (error) {
      return respondError(error, res);
    }
  });

  router.use((error, req, res, next) => {
    if (error instanceof multer.MulterError) {
      const sizeInvalid = error.code === 'LIMIT_FILE_SIZE';
      const converted = new AgentAvatarError(sizeInvalid ? 'avatar_size_invalid' : 'avatar_upload_invalid',
        sizeInvalid ? 'Avatar image is too large (maximum 5 MB).' : 'Avatar upload request is invalid.',
        sizeInvalid ? 413 : 400);
      return respondError(converted, res);
    }
    if (error) return respondError(error, res);
    return next();
  });

  return router;
}
