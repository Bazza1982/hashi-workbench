import express from 'express';

import { createLocalWorkbenchRequestGuard } from '../local_workbench_request.js';

function routeError(error, res) {
  const status = Number(error?.status) || 400;
  return res.status(status >= 400 && status <= 599 ? status : 400).json({
    ok: false,
    error_code: error?.code || 'MINATO_PROFILE_REQUEST_FAILED',
  });
}

export function createMinatoProfileRouter({ store } = {}) {
  if (!store) throw new TypeError('Minato profile router requires a store');
  const router = express.Router();
  router.use(createLocalWorkbenchRequestGuard({ maximumBodyBytes: 256 * 1024 }));
  router.get('/profiles', (req, res) => {
    try {
      const project = String(req.query?.project || '').slice(0, 240);
      return res.json({ ok: true, profiles: store.listProfiles(), selected: store.selected(project) });
    } catch (error) { return routeError(error, res); }
  });
  router.get('/proposals', (req, res) => {
    try {
      return res.json({ ok: true, proposals: store.listProposals({
        project: String(req.query?.project || '').slice(0, 240),
        status: String(req.query?.status || '').slice(0, 40),
      }) });
    } catch (error) { return routeError(error, res); }
  });
  router.get('/proposals/:proposalId', (req, res) => {
    try { return res.json({ ok: true, proposal: store.getProposal(req.params.proposalId) }); }
    catch (error) { return routeError(error, res); }
  });
  return router;
}
