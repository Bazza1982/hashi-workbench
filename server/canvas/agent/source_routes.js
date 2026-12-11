import express from 'express';

import {
  canvasBindingSummary,
  canvasSourceSummary,
} from './binding_store.js';
import { CANVAS_AGENT_OPERATION_CONTRACT } from './operation_service.js';
import { createLocalWorkbenchRequestGuard } from '../../local_workbench_request.js';

const OWNER_CONTEXT = Object.freeze({
  caller: Object.freeze({
    principal_type: 'human',
    principal_id: 'local-owner',
    assurance: 'authenticated_host',
    scopes: Object.freeze(['canvas.source.read', 'canvas.source.refresh']),
    transport: 'workbench_owner_ui',
  }),
});

function sourceError(error, response) {
  return response.status(Number(error?.status) || 400).json({
    ok: false,
    error_code: error?.code || 'canvas_source_error',
    error: String(error?.message || error),
    details: error?.details || undefined,
  });
}

function publicSourceResult(result) {
  return {
    ...result,
    ...(Object.hasOwn(result, 'binding')
      ? { binding: canvasBindingSummary(result.binding) }
      : {}),
    ...(Object.hasOwn(result, 'current_source')
      ? { current_source: canvasSourceSummary(result.current_source) }
      : {}),
  };
}

export function createCanvasSourceRouter({
  bindings,
  canvasService,
  sourceService,
  guard = null,
} = {}) {
  if (!bindings || !canvasService || !sourceService) {
    throw new TypeError('createCanvasSourceRouter dependencies are incomplete');
  }
  const router = express.Router();
  // The browser mount keeps the local-owner guard. The Agent gateway mount
  // passes its own already-authenticated guard instead.
  router.use(guard || createLocalWorkbenchRequestGuard({ maximumBodyBytes: 256 * 1024, surface: 'canvas' }));

  router.post('/preview', async (req, res) => {
    try {
      const result = await sourceService.preview({
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        source: req.body?.source,
        project: req.body?.project,
        locale_hint: req.body?.locale_hint,
        compatibility_mode: req.body?.compatibility_mode === true,
      }, OWNER_CONTEXT);
      return res.json({ ok: true, ...publicSourceResult(result) });
    } catch (error) {
      return sourceError(error, res);
    }
  });

  router.get('/:canvasId', (req, res) => {
    try {
      canvasService.get(req.params.canvasId);
      return res.json({
        ok: true,
        binding: canvasBindingSummary(bindings.get(req.params.canvasId)),
      });
    } catch (error) {
      return sourceError(error, res);
    }
  });

  router.post('/:canvasId/check', async (req, res) => {
    try {
      const result = await sourceService.check({
        canvas_id: req.params.canvasId,
      }, OWNER_CONTEXT, { localOwner: true });
      return res.json({ ok: true, ...publicSourceResult(result) });
    } catch (error) {
      return sourceError(error, res);
    }
  });

  router.delete('/:canvasId', (req, res) => {
    try {
      const result = sourceService.detach({
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        canvas_id: req.params.canvasId,
      }, OWNER_CONTEXT, { localOwner: true });
      return res.json({ ok: true, ...publicSourceResult(result) });
    } catch (error) {
      return sourceError(error, res);
    }
  });

  return router;
}
