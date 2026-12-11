import express from 'express';

import { CanvasStoreError } from './canvas_store.js';
import { createLocalWorkbenchRequestGuard } from './local_workbench_request.js';
import { WorkflowRunError } from './workflow_run_store.js';
import { WorkflowGatewayError } from './workflow_gateway.js';

function errorResponse(error, res) {
  if (error instanceof WorkflowRunError || error instanceof WorkflowGatewayError
      || error instanceof CanvasStoreError) {
    return res.status(error.status).json({
      ok: false,
      error_code: error.code,
      error: error.message,
      ...(error.details || {}),
    });
  }
  return res.status(500).json({
    ok: false,
    error_code: 'workflow_run_internal_error',
    error: 'Workflow run operation failed.',
  });
}

export function createWorkflowRunRouter({ store, captureTarget = null, debugLog = null } = {}) {
  if (!store) throw new TypeError('store is required');
  const router = express.Router();
  router.use(createLocalWorkbenchRequestGuard({ maximumBodyBytes: 64 * 1024 }));

  router.post('/', async (req, res) => {
    try {
      const body = req.body || {};
      const invocationTarget = body.mode === 'live'
        ? await captureTarget?.(req)
        : null;
      if (body.mode === 'live' && !invocationTarget) {
        throw new WorkflowRunError(
          'workflow_target_required',
          'Live workflow execution requires a verified HASHI target.',
          409,
        );
      }
      const result = await store.submit({
        ...body,
        invocation_target: invocationTarget,
      });
      debugLog?.record('workflow.run.submitted', {
        run_id: result.run_id,
        submission_id: result.submission_id,
        package_sha256: result.package_sha256,
        mode: result.mode,
        reused: result.reused,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(result.reused ? 200 : 202).json(result);
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/', (req, res) => {
    try {
      return res.json({
        ok: true,
        runs: store.list({
          limit: req.query.limit,
          canvasId: req.query.canvas_id,
        }),
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/:runId', (req, res) => {
    try {
      return res.json(store.get(req.params.runId));
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/:runId/events', (req, res) => {
    try {
      return res.json(store.events(req.params.runId, {
        after: req.query.after,
        limit: req.query.limit,
      }));
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/:runId/artifacts', (req, res) => {
    try {
      return res.json(store.artifacts(req.params.runId));
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/:runId/approvals/:approvalId/:outcome(approve|reject)', (req, res) => {
    try {
      const result = store.decide(req.params.runId, req.params.approvalId, req.params.outcome);
      debugLog?.record('workflow.approval.decided', {
        run_id: req.params.runId,
        approval_id: req.params.approvalId,
        outcome: req.params.outcome,
        reused: result.reused,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(result.reused ? 200 : 201).json(result);
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/:runId/:action(pause|resume|stop)', (req, res) => {
    try {
      const result = store.control(req.params.runId, req.params.action, {
        reason: req.body?.reason,
      });
      debugLog?.record(`workflow.run.${req.params.action}.requested`, {
        run_id: result.run_id,
        package_sha256: result.package_sha256,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(202).json(result);
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  return router;
}
