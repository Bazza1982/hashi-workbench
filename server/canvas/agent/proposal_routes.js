import crypto from 'node:crypto';
import express from 'express';

import { CANVAS_AGENT_OPERATION_CONTRACT } from './operation_service.js';
import { createLocalWorkbenchRequestGuard } from '../../local_workbench_request.js';

const OWNER_CONTEXT = Object.freeze({
  caller: Object.freeze({
    principal_type: 'human',
    principal_id: 'local-owner',
    assurance: 'authenticated_host',
    scopes: Object.freeze(['canvas.apply', 'canvas.propose', 'canvas.read']),
    transport: 'workbench_owner_ui',
  }),
});

function proposalError(error, response) {
  return response.status(Number(error?.status) || 400).json({
    ok: false,
    error_code: error?.code || 'canvas_proposal_error',
    error: String(error?.message || error),
    details: error?.details || undefined,
  });
}

export function createCanvasProposalRouter({
  proposalService,
  proposals,
  debugLog,
  guard = null,
} = {}) {
  if (!proposalService || !proposals) {
    throw new TypeError('createCanvasProposalRouter requires proposalService and proposals');
  }
  const router = express.Router();
  // The browser mount keeps the local-owner guard. The Agent gateway mount
  // passes its own already-authenticated guard instead.
  router.use(guard || createLocalWorkbenchRequestGuard({ maximumBodyBytes: 256 * 1024, surface: 'canvas' }));

  router.get('/canvas/:canvasId', (req, res) => {
    try {
      return res.json({
        ok: true,
        proposals: proposals.listForCanvas(req.params.canvasId),
      });
    } catch (error) {
      return proposalError(error, res);
    }
  });

  router.get('/:proposalId', (req, res) => {
    try {
      const proposal = proposals.get(req.params.proposalId);
      const internal = proposals.getInternal(req.params.proposalId);
      return res.json({
        ok: true,
        proposal,
        preview_document: internal.compiled_document || null,
      });
    } catch (error) {
      return proposalError(error, res);
    }
  });

  router.post('/:proposalId/apply', (req, res) => {
    try {
      if (req.body?.confirmed !== true) {
        return res.status(400).json({
          ok: false,
          error_code: 'CANVAS_CONFIRMATION_REQUIRED',
          error: 'Explicit owner confirmation is required.',
        });
      }
      const result = proposalService.apply({
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        proposal_id: req.params.proposalId,
        expected_revision: req.body?.expected_revision,
        idempotency_key: String(
          req.body?.idempotency_key || `owner-apply-${crypto.randomUUID()}`,
        ).slice(0, 160),
        confirmed: true,
      }, OWNER_CONTEXT, { localOwner: true });
      return res.json({ ok: true, ...result });
    } catch (error) {
      debugLog?.record?.('canvas.agent.proposal.owner_apply_failed', {
        proposal_id: String(req.params.proposalId || '').slice(0, 96),
        error_code: error?.code || 'CANVAS_PROPOSAL_ERROR',
      }, { severity: 'warning' });
      return proposalError(error, res);
    }
  });

  router.post('/:proposalId/rebase', (req, res) => {
    try {
      const result = proposalService.rebase({
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        proposal_id: req.params.proposalId,
        compatibility_mode: req.body?.compatibility_mode === true,
      }, OWNER_CONTEXT, { localOwner: true });
      return res.json({ ok: true, ...result });
    } catch (error) {
      return proposalError(error, res);
    }
  });

  router.post('/:proposalId/discard', (req, res) => {
    try {
      const result = proposalService.discard({
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        proposal_id: req.params.proposalId,
      }, OWNER_CONTEXT, { localOwner: true });
      return res.json({ ok: true, ...result });
    } catch (error) {
      return proposalError(error, res);
    }
  });

  return router;
}
