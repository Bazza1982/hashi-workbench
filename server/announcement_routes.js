import express from 'express';
import { isLocalWorkbenchRequest } from './local_workbench_request.js';
import { AnnouncementError } from './announcement_store.js';

function respondError(error, res) {
  const known = error instanceof AnnouncementError;
  return res.status(known ? error.status : 500).json({
    ok: false,
    error_code: known ? error.code : 'announcement_internal_error',
    error: known ? error.message : 'Announcements could not be saved.',
  });
}

export function createAnnouncementRouter({ store, isAllowed = isLocalWorkbenchRequest } = {}) {
  if (!store) throw new TypeError('AnnouncementStore is required.');
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    if (!isAllowed(req)) return res.status(403).json({ ok: false, error_code: 'announcement_origin_denied' });
    return next();
  });
  router.get('/', (_req, res) => {
    try { return res.json({ ok: true, board: store.get() }); }
    catch (error) { return respondError(error, res); }
  });
  router.put('/', (req, res) => {
    try { return res.json({ ok: true, board: store.put(req.body || {}) }); }
    catch (error) { return respondError(error, res); }
  });
  return router;
}
