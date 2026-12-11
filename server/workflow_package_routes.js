import express from 'express';

import { CanvasStoreError } from './canvas_store.js';
import { createLocalWorkbenchRequestGuard } from './local_workbench_request.js';
import { matchesNamespacedContract } from '../shared/namespaced_contract.js';
import {
  materializeWorkflowPackage,
  readWorkflowPackageDirectory,
  verifyWorkflowPackage,
} from './workflow_package.js';

export const WORKFLOW_PACKAGE_EXPORT_SCHEMA = 'hashi_workflow_package_export/v1';

function errorResponse(error, res) {
  if (error instanceof CanvasStoreError) {
    return res.status(error.status).json({
      ok: false,
      error_code: error.code,
      error: error.message,
      ...error.details,
    });
  }
  return res.status(500).json({
    ok: false,
    error_code: 'workflow_package_internal_error',
    error: 'Workflow package operation failed.',
  });
}

export function createWorkflowPackageRouter({ root, debugLog = null } = {}) {
  if (!root) throw new TypeError('root is required');
  const router = express.Router();
  router.use(createLocalWorkbenchRequestGuard({ maximumBodyBytes: 64 * 1024 * 1024 }));

  router.get('/:packageSha256/export', (req, res) => {
    try {
      const stored = readWorkflowPackageDirectory(root, req.params.packageSha256);
      const workflowPackage = {
        manifest: stored.manifest,
        files: stored.files,
        sha256sums: stored.sha256sums,
      };
      return res.json({
        ok: true,
        filename: `${stored.manifest.workflow_id}-${stored.package_sha256.slice(0, 12)}.hashiworkflow`,
        package: {
          schema: WORKFLOW_PACKAGE_EXPORT_SCHEMA,
          ...workflowPackage,
        },
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/import', (req, res) => {
    try {
      const exported = req.body?.package;
      if (!exported
          || !matchesNamespacedContract(exported.schema, WORKFLOW_PACKAGE_EXPORT_SCHEMA)) {
        throw new CanvasStoreError(
          'workflow_package_invalid',
          'Workflow package export schema is invalid.',
        );
      }
      const workflowPackage = {
        manifest: exported.manifest,
        files: exported.files,
        sha256sums: exported.sha256sums,
      };
      verifyWorkflowPackage(workflowPackage);
      const stored = materializeWorkflowPackage(workflowPackage, root);
      debugLog?.record('workflow.package.imported', {
        package_sha256: stored.package_sha256,
        reused: stored.reused,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(stored.reused ? 200 : 201).json({
        ok: true,
        package_sha256: stored.package_sha256,
        reused: stored.reused,
        manifest: exported.manifest,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  return router;
}
