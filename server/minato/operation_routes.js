import crypto from 'node:crypto';
import express from 'express';

import { createLocalWorkbenchRequestGuard } from '../local_workbench_request.js';

const OWNER_CONTEXT = Object.freeze({
  caller: Object.freeze({
    principal_type: 'human', principal_id: 'local-owner',
    assurance: 'authenticated_host', scopes: Object.freeze(['*']),
    transport: 'workbench_owner_ui',
  }),
});

function routeError(error, res) {
  const status = Number(error?.status) || (error?.rpcMessage === 'PERMISSION_DENIED' ? 403 : 400);
  return res.status(status >= 400 && status <= 599 ? status : 400).json({
    ok: false, error_code: error?.code || error?.rpcData?.code || 'MINATO_OPERATION_FAILED',
  });
}

export function createMinatoOperationRouter({ service } = {}) {
  if (!service) throw new TypeError('Minato operation router requires a service');
  const router = express.Router();
  router.use(createLocalWorkbenchRequestGuard({ maximumBodyBytes: 256 * 1024 }));
  router.get('/', (_req, res) => res.json({ ok: true, ...service.list(OWNER_CONTEXT) }));
  router.post('/invoke', async (req, res) => {
    try {
      return res.json(await service.invoke({
        ...req.body,
        invocation_id: String(req.body?.invocation_id || `owner-${crypto.randomUUID()}`).slice(0, 160),
      }, OWNER_CONTEXT));
    } catch (error) { return routeError(error, res); }
  });
  return router;
}
