import express from 'express';

import { isLocalWorkbenchRequest } from './artefact_routes.js';
import { PreviewAssetStoreError } from './preview_asset_store.js';

function errorResponse(error, req, res, debugLog) {
  const known = error instanceof PreviewAssetStoreError;
  const status = known ? error.status : 500;
  const errorCode = known ? error.code : 'preview_asset_internal_error';
  debugLog?.record('preview.asset.request_failed', {
    asset_ref: String(req.params?.assetRef || '').slice(0, 80),
    error_code: errorCode,
    exception_type: String(error?.name || 'Error').slice(0, 80),
  }, {
    correlationId: req.hashiCorrelationId,
    severity: status >= 500 ? 'error' : 'warning',
  });
  return res.status(status).json({
    ok: false,
    error_code: errorCode,
    error: known ? error.message : 'Preview asset request failed.',
  });
}

/**
 * Read-only local HTTP projection for generated preview derivatives.
 *
 * The route resolves opaque IDs through PreviewAssetStore; it never joins a
 * request value to a filesystem path and never serves original artefact bytes.
 */
export function createPreviewAssetRouter({
  assetStore,
  debugLog,
  previewService,
} = {}) {
  if (!assetStore || !previewService) {
    throw new Error('preview_asset_router_configuration_invalid');
  }
  const router = express.Router();

  router.use((req, res, next) => {
    if (!isLocalWorkbenchRequest(req)) {
      return res.status(403).json({
        ok: false,
        error_code: 'preview_asset_origin_denied',
        error: 'Preview assets are available only to the local Workbench.',
      });
    }
    res.set('Cross-Origin-Resource-Policy', 'same-origin');
    res.set('X-Content-Type-Options', 'nosniff');
    return next();
  });

  router.get('/capabilities', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    return res.json({ ok: true, preview: previewService.capabilities() });
  });

  router.get('/:assetRef', (req, res) => {
    try {
      const asset = assetStore.read(req.params.assetRef);
      const etag = `"${asset.manifest.sha256}"`;
      res.set('Cache-Control', 'private, max-age=31536000, immutable');
      res.set('Content-Security-Policy', "default-src 'none'; sandbox");
      res.set('ETag', etag);
      if (String(req.get('if-none-match') || '') === etag) return res.status(304).end();
      res.type(asset.manifest.media_type);
      res.set('Content-Length', String(asset.bytes.length));
      return res.send(asset.bytes);
    } catch (error) {
      return errorResponse(error, req, res, debugLog);
    }
  });

  return router;
}
