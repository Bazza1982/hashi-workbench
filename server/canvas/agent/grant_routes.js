import express from 'express';

import { createLocalWorkbenchRequestGuard } from '../../local_workbench_request.js';

function grantError(error, response) {
  return response.status(Number(error?.status) || 400).json({
    ok: false,
    error_code: error?.code || 'canvas_grant_error',
    error: String(error?.message || error),
    details: error?.details || undefined,
  });
}

export function createCanvasGrantRouter({
  grants,
  canvasService,
  getAgentMap,
  debugLog,
  guard = null,
} = {}) {
  if (!grants || !canvasService) {
    throw new TypeError('createCanvasGrantRouter requires grants and canvasService');
  }
  const router = express.Router();
  // The browser mount keeps the local-owner guard. The Agent gateway mount
  // passes its own already-authenticated guard instead.
  router.use(guard || createLocalWorkbenchRequestGuard({ maximumBodyBytes: 256 * 1024, surface: 'canvas' }));

  router.get('/', (req, res) => {
    try {
      return res.json({
        ok: true,
        grants: grants.list({
          canvas_id: req.query.canvas_id
            ? String(req.query.canvas_id)
            : undefined,
          principal_id: req.query.principal_id
            ? String(req.query.principal_id)
            : undefined,
        }),
      });
    } catch (error) {
      return grantError(error, res);
    }
  });

  router.post('/', (req, res) => {
    try {
      const principalId = String(req.body?.principal_id || '').trim();
      const principalType = String(req.body?.principal_type || 'agent');
      if (principalType === 'agent') {
        const agents = typeof getAgentMap === 'function' ? getAgentMap() : null;
        if (!agents?.has(principalId)) {
          return res.status(404).json({
            ok: false,
            error_code: 'canvas_agent_not_found',
            error: 'The selected Agent is not configured.',
          });
        }
      }
      canvasService.get(String(req.body?.canvas_id || ''));
      const grant = grants.issue({
        principal_type: principalType,
        principal_id: principalId,
        canvas_id: req.body?.canvas_id,
        scope: req.body?.scope,
        operations: req.body?.operations,
        expires_at: req.body?.expires_at,
        issued_by: 'local-owner',
      });
      debugLog?.record?.('canvas.agent.grant.issued', {
        grant_id: grant.grant_id,
        canvas_id: grant.canvas_id,
        principal_type: grant.principal_type,
        principal_id: grant.principal_id,
        scope: grant.scope.kind,
        operation_count: grant.operations.length,
        expires_at: grant.expires_at,
      });
      return res.status(201).json({ ok: true, grant });
    } catch (error) {
      return grantError(error, res);
    }
  });

  router.delete('/:grantId', (req, res) => {
    try {
      const grant = grants.revoke(req.params.grantId, { revoked_by: 'local-owner' });
      debugLog?.record?.('canvas.agent.grant.revoked', {
        grant_id: grant.grant_id,
        canvas_id: grant.canvas_id,
        principal_type: grant.principal_type,
        principal_id: grant.principal_id,
      });
      return res.json({ ok: true, grant });
    } catch (error) {
      return grantError(error, res);
    }
  });

  return router;
}
