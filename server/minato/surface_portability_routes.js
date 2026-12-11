import express from 'express';

import {
  MINATO_SURFACE_PACKAGE_MAX_BYTES,
} from '../../shared/minato_surface_package_contract.js';
import { createLocalWorkbenchRequestGuard } from '../local_workbench_request.js';

const OWNER = Object.freeze({
  principal_type: 'human', principal_id: 'local-owner', assurance: 'authenticated_host',
  scopes: Object.freeze(['*']), transport: 'workbench_owner_ui',
});

function routeError(error, res) {
  const status = Number(error?.status) || 400;
  return res.status(status >= 400 && status <= 599 ? status : 400).json({
    ok: false,
    error_code: String(error?.code || 'MINATO_SURFACE_PORTABILITY_FAILED').slice(0, 120),
  });
}

function projectValue(value) {
  if (Array.isArray(value) || (value && typeof value === 'object')) {
    const error = new Error('Minato project is invalid.');
    error.code = 'MINATO_PROJECT_INVALID';
    error.status = 400;
    throw error;
  }
  const project = String(value || '').trim();
  if (project.length > 240) {
    const error = new Error('Minato project is invalid.');
    error.code = 'MINATO_PROJECT_INVALID';
    error.status = 400;
    throw error;
  }
  return project;
}

function includeHints(value) {
  if (value === undefined || value === '') return false;
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  const error = new Error('Binding hint option is invalid.');
  error.code = 'MINATO_SURFACE_EXPORT_OPTION_INVALID';
  error.status = 400;
  throw error;
}

export function createMinatoSurfacePortabilityRouter({ service } = {}) {
  if (!service) throw new TypeError('Minato Surface portability router requires a service');
  const router = express.Router();
  router.use(createLocalWorkbenchRequestGuard({ maximumBodyBytes: MINATO_SURFACE_PACKAGE_MAX_BYTES }));

  router.get('/setup', (req, res) => {
    try {
      return res.json({
        ok: true,
        ...service.setup(projectValue(req.query?.project), {
          correlationId: req.hashiCorrelationId,
        }),
      });
    } catch (error) {
      return routeError(error, res);
    }
  });

  router.get('/export', async (req, res) => {
    try {
      const result = await service.exportSurface({
        project: projectValue(req.query?.project),
        include_binding_hints: includeHints(req.query?.include_binding_hints),
        caller: OWNER,
        correlationId: req.hashiCorrelationId,
      });
      return res.json({ ok: true, ...result });
    } catch (error) {
      return routeError(error, res);
    }
  });

  router.post('/imports', (req, res) => {
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
        || Object.keys(req.body).some((key) => !['project', 'package'].includes(key))) {
        const error = new Error('Minato Surface import request is invalid.');
        error.code = 'MINATO_SURFACE_IMPORT_INVALID';
        error.status = 400;
        throw error;
      }
      const result = service.importSurface(req.body.package, {
        project: projectValue(req.body.project),
        caller: OWNER,
        correlationId: req.hashiCorrelationId,
      });
      return res.status(201).json({ ok: true, ...result });
    } catch (error) {
      return routeError(error, res);
    }
  });

  return router;
}
