import express from 'express';

const OWNER = Object.freeze({
  principal_type: 'human', principal_id: 'local-owner', assurance: 'authenticated_host',
  scopes: Object.freeze(['*']), transport: 'workbench_owner_ui',
});

export function createMinatoSurfaceV3Router({ service } = {}) {
  if (!service) throw new TypeError('Minato surface v3 router requires a service');
  const router = express.Router();
  router.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const projectValue = req.query?.project;
      if (Array.isArray(projectValue) || (projectValue && typeof projectValue === 'object')) {
        return res.status(400).json({ error: { code: 'MINATO_PROJECT_INVALID' } });
      }
      const project = projectValue === undefined ? '' : String(projectValue);
      if (project.length > 240) {
        return res.status(400).json({ error: { code: 'MINATO_PROJECT_INVALID' } });
      }
      // The console asks for the whole workspace by name instead of relying on
      // "no project" meaning "everything", which stops being true as soon as
      // exactly one project exists.
      const scopeValue = req.query?.scope;
      if (scopeValue !== undefined && scopeValue !== 'workspace') {
        return res.status(400).json({ error: { code: 'MINATO_SCOPE_INVALID' } });
      }
      return res.json(await service.getManifest({
        project: scopeValue === 'workspace' ? '' : project.trim(),
        scope: scopeValue === 'workspace' ? 'workspace' : '',
        caller: OWNER,
        correlationId: req.hashiCorrelationId,
      }));
    } catch (error) {
      return res.status(Number(error?.status) || 500).json({
        error: { code: error?.code || 'MINATO_SURFACE_UNAVAILABLE' },
      });
    }
  });
  return router;
}
