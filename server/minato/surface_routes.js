import express from 'express';

function requestedProject(query) {
  const value = query?.project;
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 240) {
    const error = new Error('project query is invalid');
    error.status = 400;
    error.code = 'MINATO_PROJECT_INVALID';
    throw error;
  }
  return value.trim();
}

export function createMinatoSurfaceRouter({ service } = {}) {
  if (!service || typeof service.getManifest !== 'function') {
    throw new TypeError('Minato surface router requires a service');
  }
  const router = express.Router();
  router.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const manifest = await service.getManifest({
        project: requestedProject(req.query),
        correlationId: req.hashiCorrelationId,
      });
      return res.json(manifest);
    } catch (error) {
      const status = Number(error?.status) || 500;
      return res.status(status >= 400 && status <= 599 ? status : 500).json({
        error: {
          code: error?.code || 'MINATO_SURFACE_UNAVAILABLE',
        },
      });
    }
  });
  return router;
}
