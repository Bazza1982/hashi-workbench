import express from 'express';
import multer from 'multer';

import { ArtefactStoreError, artefactHandle } from './artefact_store.js';
import { isLocalWorkbenchRequest } from './artefact_routes.js';
import { OFFICE_IMPORT_LIMITS, OfficePackageError } from './office_package_inspector.js';

function publicRecord(record) {
  return {
    artefact_id: record.artefact_id,
    type: record.type,
    provider_id: record.provider_id,
    title: record.title,
    revision: record.revision,
    access: record.access,
    capabilities: record.capabilities,
    source_artefact_ids: record.source_artefact_ids,
    source_files: record.source_files,
    preview: record.preview,
    created_at: record.created_at,
    updated_at: record.updated_at,
    created_by: record.created_by,
    updated_by: record.updated_by,
    payload: record.payload,
  };
}

function respondError(error, req, res, debugLog) {
  const known = error instanceof OfficePackageError || error instanceof ArtefactStoreError;
  const status = known ? error.status : 500;
  const code = known ? error.code : 'word_import_internal_error';
  debugLog?.record('word_import.failed', {
    operation: String(req.route?.path || req.path).slice(0, 160),
    error_code: code,
    exception_type: String(error?.name || 'Error').slice(0, 80),
  }, { correlationId: req.hashiCorrelationId, severity: status >= 500 ? 'error' : 'warning' });
  return res.status(status).json({
    ok: false,
    error_code: code,
    error: known ? error.message : 'Word document import failed.',
    ...(known && error.details ? error.details : {}),
  });
}

export function createWordImportRouter({ service, debugLog } = {}) {
  if (!service) throw new TypeError('Word import router requires a service.');
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      files: 1,
      fileSize: OFFICE_IMPORT_LIMITS.uploadBytes,
      fields: 8,
      fieldSize: 16 * 1024,
    },
  });

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    if (!isLocalWorkbenchRequest(req)) {
      return res.status(403).json({
        ok: false,
        error_code: 'artefact_origin_denied',
        error: 'Word import requests must come from the local Workbench.',
      });
    }
    return next();
  });

  router.get('/capabilities', (_req, res) => res.json({ ok: true, ...service.capability() }));

  router.post('/preview', upload.single('file'), async (req, res) => {
    try {
      if (!req.file?.buffer?.length) {
        throw new OfficePackageError('word_import_file_required', 'A DOCX Word document is required.', 400);
      }
      const preview = await service.preview({
        bytes: req.file.buffer,
        filename: req.file.originalname,
        mediaType: req.file.mimetype || req.get('content-type'),
      });
      debugLog?.record('word_import.previewed', {
        source_digest_prefix: preview.source.sha256.slice(7, 19),
        source_size_bytes: preview.source.size_bytes,
        source_media_type: preview.source.media_type,
        diagnostic_codes: preview.diagnostics.map((item) => item.code).slice(0, 100),
      }, { correlationId: req.hashiCorrelationId });
      return res.status(201).json({ ok: true, preview });
    } catch (error) {
      return respondError(error, req, res, debugLog);
    }
  });

  router.post('/:stagingId/commit', (req, res) => {
    try {
      const result = service.commit(req.params.stagingId, {
        title: req.body?.title,
        content: req.body?.content,
        acknowledgedDiagnosticIds: req.body?.acknowledged_diagnostic_ids,
        actor: String(req.body?.actor || 'human').slice(0, 160),
      });
      debugLog?.record('word_import.committed', {
        artefact_id: result.record.artefact_id,
        revision: result.record.revision,
        source_digest_prefix: result.source.sha256.slice(7, 19),
        source_size_bytes: result.source.size_bytes,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(201).json({
        ok: true,
        artefact: publicRecord(result.record),
        handle: artefactHandle(result.record),
      });
    } catch (error) {
      return respondError(error, req, res, debugLog);
    }
  });

  router.delete('/:stagingId', (req, res) => {
    try {
      return res.json({ ok: true, ...service.cancel(req.params.stagingId) });
    } catch (error) {
      return respondError(error, req, res, debugLog);
    }
  });

  router.use((error, req, res, next) => {
    if (error instanceof multer.MulterError) {
      const converted = new OfficePackageError(
        error.code === 'LIMIT_FILE_SIZE' ? 'word_import_size_invalid' : 'word_import_multipart_invalid',
        error.code === 'LIMIT_FILE_SIZE'
          ? 'Word source size is outside the supported limit.'
          : 'Word upload request is invalid.',
        error.code === 'LIMIT_FILE_SIZE' ? 413 : 400,
      );
      return respondError(converted, req, res, debugLog);
    }
    if (error) return respondError(error, req, res, debugLog);
    return next();
  });

  return router;
}
