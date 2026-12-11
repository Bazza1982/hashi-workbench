import express from 'express';
import multer from 'multer';

import { decodeAvatar } from './agent_avatar_routes.js';
import { isLocalWorkbenchRequest } from './local_workbench_request.js';
import { UserProfileError } from './user_profile_store.js';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function respondError(error, res) {
  const known = error instanceof UserProfileError;
  return res.status(known ? error.status : 500).json({
    ok: false,
    error_code: known ? error.code : 'profile_internal_error',
    error: known ? error.message : 'User Profile request failed.',
  });
}

export function createUserProfileRouter({ store, isAllowed = isLocalWorkbenchRequest } = {}) {
  if (!store) throw new TypeError('UserProfileStore is required.');
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 2, fieldSize: 128 },
  });

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    if (!isAllowed(req)) return res.status(403).json({ ok: false, error_code: 'profile_origin_denied' });
    return next();
  });

  router.get('/', (_req, res) => {
    try { return res.json({ ok: true, profile: store.get() }); }
    catch (error) { return respondError(error, res); }
  });

  router.put('/', (req, res) => {
    try { return res.json({ ok: true, profile: store.put(req.body || {}) }); }
    catch (error) { return respondError(error, res); }
  });

  router.post('/avatar', upload.single('avatar'), async (req, res) => {
    try {
      if (!req.file?.buffer?.length) {
        throw new UserProfileError('profile_avatar_required', 'An avatar photo is required.');
      }
      let webp;
      try {
        webp = await decodeAvatar(req.file.buffer);
      } catch (error) {
        throw new UserProfileError(error?.code || 'profile_avatar_invalid', error?.message || 'Avatar photo is invalid.', error?.status || 400);
      }
      const expectedRevision = Number(req.body?.expected_revision);
      const profile = store.setCustom(webp, expectedRevision);
      store.cleanupOrphanedCustomFiles();
      return res.status(201).json({ ok: true, profile });
    } catch (error) { return respondError(error, res); }
  });

  router.get('/avatar/custom', (req, res) => {
    try {
      const revision = Number(req.query?.rev);
      const bytes = store.readCustom(revision);
      if (!bytes) return res.status(404).json({ ok: false, error_code: 'profile_avatar_missing' });
      res.set('Content-Type', 'image/webp');
      return res.send(bytes);
    } catch (error) { return respondError(error, res); }
  });

  router.use((error, _req, res, next) => {
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      return respondError(new UserProfileError(
        tooLarge ? 'profile_avatar_too_large' : 'profile_avatar_upload_invalid',
        tooLarge ? 'Avatar photo is too large.' : 'Avatar upload request is invalid.',
        tooLarge ? 413 : 400,
      ), res);
    }
    return next(error);
  });

  return router;
}
