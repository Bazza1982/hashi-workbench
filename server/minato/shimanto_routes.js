import express from 'express';

import { createLocalWorkbenchRequestGuard } from '../local_workbench_request.js';

function respondError(error, res) {
  const status = Number(error?.status) || 400;
  return res.status(status >= 400 && status <= 599 ? status : 400).json({
    ok: false,
    error_code: error?.code || 'SHIMANTO_REQUEST_FAILED',
  });
}

export function createShimantoRouter({ store } = {}) {
  if (!store) throw new TypeError('Shimanto router requires a store');
  const router = express.Router();
  router.use(createLocalWorkbenchRequestGuard({ maximumBodyBytes: 256 * 1024 }));
  router.get('/groups', (req, res) => {
    try {
      return res.json({
        ok: true,
        revision: store.revision(),
        groups: store.list({ project: String(req.query?.project || '').slice(0, 240) }),
      });
    } catch (error) { return respondError(error, res); }
  });
  router.get('/proposals', (req, res) => {
    try {
      return res.json({
        ok: true,
        proposals: store.listProposals({
          project: String(req.query?.project || '').slice(0, 240),
          status: String(req.query?.status || '').slice(0, 40),
        }),
      });
    } catch (error) { return respondError(error, res); }
  });
  return router;
}
