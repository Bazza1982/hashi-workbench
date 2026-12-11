import express from 'express';

const ID = /^[A-Za-z0-9_.:-]{1,160}$/u;

/** Read-only discovery. All decisions remain opaque, server-issued command actions. */
export function createPermissionPromptRouter({ connectionForRequest, bridgeForConnection }) {
  const router = express.Router();
  router.get('/permission-requests/:sessionId', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const { sessionId } = req.params;
      const { agent_id: agentId, context_generation: generation, before } = req.query;
      if (!ID.test(sessionId) || typeof agentId !== 'string' || !ID.test(agentId)
          || typeof generation !== 'string' || !/^[1-9][0-9]{0,8}$/u.test(generation)
          || (before !== undefined && (typeof before !== 'string' || !ID.test(before)))) {
        return res.status(400).json({ ok: false, error_code: 'permission_scope_invalid' });
      }
      const connection = connectionForRequest(req, 'permission request');
      const bridge = bridgeForConnection(connection, 'permission request');
      const query = new URLSearchParams({ agent_id: agentId, context_generation: generation,
        ...(before ? { before } : {}) });
      const response = await bridge(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/permission-requests?${query}`,
        { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' },
      );
      return res.status(response.status).json(await response.json());
    } catch (error) {
      return res.status(Number(error.status) || 502).json({
        ok: false, error_code: error.code || 'permission_requests_unavailable',
      });
    }
  });
  return router;
}
