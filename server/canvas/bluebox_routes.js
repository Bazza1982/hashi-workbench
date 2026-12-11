import express from 'express';

import { createLocalWorkbenchRequestGuard } from '../local_workbench_request.js';
import { CANVAS_LIMITS } from '../canvas_store.js';

function blueboxError(error, response) {
  return response.status(Number(error?.status) || 500).json({
    ok: false,
    error_code: error?.code || 'bluebox_internal_error',
    error: error?.status ? String(error.message || error) : 'Bluebox operation failed.',
    ...(error?.details && Object.keys(error.details).length ? { details: error.details } : {}),
  });
}

export function createCanvasBlueboxRouter({ service } = {}) {
  if (!service) throw new TypeError('createCanvasBlueboxRouter requires service');
  const router = express.Router();
  router.use(createLocalWorkbenchRequestGuard({ maximumBodyBytes: CANVAS_LIMITS.documentBytes, surface: 'canvas' }));

  router.get('/', (_request, response) => {
    try {
      return response.json({ ok: true, ...service.list() });
    } catch (error) {
      return blueboxError(error, response);
    }
  });

  router.post('/package', (request, response) => {
    try {
      const result = service.package(request.body || {});
      return response.status(result.idempotent ? 200 : 201).json({ ok: true, ...result });
    } catch (error) {
      return blueboxError(error, response);
    }
  });

  router.post('/import', (request, response) => {
    try {
      const previewOnly = request.body?.preview === true || request.body?.mode === 'preview';
      const result = previewOnly
        ? service.previewImport(request.body || {})
        : service.importPortable(request.body || {});
      return response.status(previewOnly || result.idempotent || result.mode === 'insert' ? 200 : 201)
        .json({ ok: true, ...result });
    } catch (error) {
      return blueboxError(error, response);
    }
  });

  router.post('/:blueboxRef/versions', (request, response) => {
    try {
      const result = service.saveVersion({
        ...(request.body || {}),
        bluebox_ref: request.params.blueboxRef,
      });
      return response.status(result.idempotent ? 200 : 201).json({ ok: true, ...result });
    } catch (error) {
      return blueboxError(error, response);
    }
  });

  router.get('/:blueboxRef/export', (request, response) => {
    try {
      const result = service.exportPortable({
        bluebox_ref: request.params.blueboxRef,
        ...(request.query.version ? { version: Number(request.query.version) } : {}),
        ...(request.query.locale_hint ? { locale_hint: request.query.locale_hint } : {}),
      });
      return response.json({ ok: true, ...result });
    } catch (error) {
      return blueboxError(error, response);
    }
  });

  router.post('/:blueboxRef/export', (request, response) => {
    try {
      const result = service.exportPortable({
        ...(request.body || {}),
        bluebox_ref: request.params.blueboxRef,
      });
      return response.json({ ok: true, ...result });
    } catch (error) {
      return blueboxError(error, response);
    }
  });

  router.get('/:blueboxRef', (request, response) => {
    try {
      const args = {
        bluebox_ref: request.params.blueboxRef,
        ...(request.query.version ? { version: Number(request.query.version) } : {}),
      };
      const result = request.query.history === 'true'
        ? service.history(args)
        : service.read(args);
      return response.json({ ok: true, ...result });
    } catch (error) {
      return blueboxError(error, response);
    }
  });

  return router;
}
