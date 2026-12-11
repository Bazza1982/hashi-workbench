import express from 'express';
import { ChatSearchError, searchError } from './chat_search_source.js';

/** Same-origin JSON, using the existing HASHI owner/HMAC authority. No extra
 * pairing, users, CORS grants, arbitrary paths, or client-supplied credentials. */
export function createChatSearchRouter({ service }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Pragma', 'no-cache');
    if (req.method !== 'POST' || ['cross-site', 'same-site'].includes(req.get('sec-fetch-site'))
        || req.get('x-hashi-chat-search') !== '1' || !req.is('application/json')) {
      return res.status(403).json({ ok: false, error_code: 'search_forbidden' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
        || Buffer.byteLength(JSON.stringify(req.body)) > 4096) {
      return res.status(400).json({ ok: false, error_code: 'search_request_invalid' });
    }
    return next();
  });
  const route = (path, fields, operation) => router.post(path, async (req, res) => {
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', cancel);
    try {
      if (fields && Object.keys(req.body).some(key => !fields.includes(key))) throw searchError('search_request_invalid');
      const payload = await operation(req.body, controller.signal);
      if (!controller.signal.aborted) res.json(payload);
    } catch (error) {
      if (controller.signal.aborted) return;
      const known = error instanceof ChatSearchError;
      const status = known && Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 503;
      const code = known ? error.code : 'search_unavailable';
      service.log('request_failed', { error_code: code, status }, true);
      if (status === 429) res.set('Retry-After', '1');
      res.status(status).json({ ok: false, error_code: code });
    } finally { res.off('close', cancel); }
  });
  const scope = ['connection_id', 'search_id'];
  route('/query', null, (body, signal) => service.start(body, signal));
  route('/continue', scope, (body, signal) => service.advance(body.connection_id, body.search_id, signal));
  route('/page', [...scope, 'offset'], body => service.page(body.connection_id, body.search_id, body.offset ?? 0));
  route('/context', [...scope, 'result_id'], (body, signal) => service.context(body.connection_id, body.search_id, body.result_id, signal));
  route('/cancel', scope, body => {
    service.get(body.connection_id, body.search_id);
    service.dispose(body.search_id);
    return { ok: true };
  });
  return router;
}
