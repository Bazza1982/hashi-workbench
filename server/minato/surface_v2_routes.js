import express from 'express';

const OWNER = Object.freeze({
  principal_type: 'human', principal_id: 'local-owner', assurance: 'authenticated_host',
  scopes: Object.freeze(['*']), transport: 'workbench_owner_ui',
});

export function createMinatoSurfaceV2Router({ service } = {}) {
  if (!service) throw new TypeError('Minato surface v2 router requires a service');
  const router = express.Router();
  router.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const project = req.query?.project === undefined ? '' : String(req.query.project);
      if (project.length > 240) return res.status(400).json({ error: { code: 'MINATO_PROJECT_INVALID' } });
      return res.json(await service.getManifest({
        project: project.trim(), caller: OWNER, correlationId: req.hashiCorrelationId,
      }));
    } catch (error) {
      return res.status(Number(error?.status) || 500).json({
        error: { code: error?.code || 'MINATO_SURFACE_UNAVAILABLE' },
      });
    }
  });
  return router;
}
