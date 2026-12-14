import express from 'express';
import { readBoundedResponse } from './bounded_response.js';

const ROOT = '/agents/:agentId/pcm/exchange';
const AGENT = /^[A-Za-z0-9_.:-]{1,160}$/u;
// The backend accepts 16 MiB decoded uploads. Leave room for base64 and JSON.
const uploadJson = express.json({ limit: '32mb' });
const EXPORT_NAME = 'hashi-pcm-export.json';

export function createPcmExchangeRouter({ connectionForRequest, bridgeForConnection, instanceIdForConnection }) {
  const router = express.Router();

  async function forward(req, res, operation) {
    res.set('Cache-Control', 'private, no-store');
    const agent = req.params.agentId;
    if (!AGENT.test(agent) || agent === '.' || agent === '..') {
      return res.status(400).json({ ok: false, error_code: 'invalid_target' });
    }

    try {
      const connection = connectionForRequest(req, 'Memory portability');
      const bridge = bridgeForConnection(connection, 'Memory portability');
      const headers = { Accept: 'application/json' };
      for (const name of ['authorization', 'x-workbench-session']) {
        const value = req.get(name);
        if (value?.trim()) headers[name] = value;
      }

      const query = new URLSearchParams();
      const downloading = operation === 'export' && req.query.download === '1';
      if (operation === 'export') {
        if (downloading) query.set('download', '1');
        const instance = instanceIdForConnection?.(connection);
        if (instance) query.set('instance_id', instance);
        for (const include of [].concat(req.query.include ?? [])) {
          if (typeof include === 'string') query.append('include', include);
        }
      } else {
        headers['Content-Type'] = 'application/json';
      }
      const search = query.size ? '?' + query : '';
      const response = await bridge('/api/agents/' + encodeURIComponent(agent) + '/pcm/exchange/' + operation + search, {
        method: req.method,
        headers,
        ...(req.method === 'POST' ? { body: JSON.stringify(req.body ?? null) } : {}),
        cache: 'no-store',
      });

      if (!/^application\/json(?:;|$)/iu.test(response.headers.get('content-type') || '')) {
        void response.body?.cancel().catch(() => {});
        const status = response.ok ? 502 : response.status;
        return res.status(status).json({ ok: false, error_code: status === 413 ? 'pcm_too_large' : 'pcm_unavailable' });
      }
      const bytes = await readBoundedResponse(response, { maxBytes: 64 * 1024 * 1024 });
      if (downloading && response.ok) res.set('Content-Disposition', 'attachment; filename="' + EXPORT_NAME + '"');
      return res.status(response.status).type('application/json').send(bytes);
    } catch (error) {
      const status = Number(error?.status);
      const normalizedStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
      return res.status(normalizedStatus).json({
        ok: false,
        error_code: typeof error?.code === 'string' ? error.code : 'pcm_unavailable',
      });
    }
  }

  function badBody(error, _req, res, _next) {
    const tooLarge = error.type === 'entity.too.large';
    return res.set('Cache-Control', 'private, no-store').status(tooLarge ? 413 : 400).json({
      ok: false,
      error_code: tooLarge ? 'pcm_too_large' : 'exchange_request_invalid',
    });
  }

  router.get(ROOT + '/export', (req, res) => forward(req, res, 'export'));
  router.post(ROOT + '/preview', uploadJson, (req, res) => forward(req, res, 'preview'), badBody);
  router.post(ROOT + '/import', uploadJson, (req, res) => forward(req, res, 'import'), badBody);
  return router;
}
