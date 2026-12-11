import express from 'express';

import {
  ARTEFACT_LIMITS,
  ArtefactStore,
  ArtefactStoreError,
  artefactHandle,
  artefactPreview,
  artefactPreviewDescriptor,
  serializeArtefactContext,
} from './artefact_store.js';
import { PREVIEW_SOURCE_LIMITS } from './preview_job_store.js';
import { PreviewServiceError } from './preview_service.js';
import { OfficePackageError } from './office_package_inspector.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const KASUMI_TYPES = Object.freeze({
  'kasumi-nexcel': 'kasumi.nexcel',
  'kasumi-wordo': 'kasumi.wordo',
});

function hostname(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) return raw.slice(1, raw.indexOf(']'));
  return raw.split(':')[0];
}

export function isLocalWorkbenchRequest(req) {
  if (!LOOPBACK_HOSTS.has(hostname(req.get('host')))) return false;
  const origin = req.get('origin');
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(hostname(parsed.host));
  } catch {
    return false;
  }
}

function bodyBytes(req) {
  try {
    return Buffer.byteLength(JSON.stringify(req.body || {}), 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function errorResponse(error, res) {
  const request = res.req;
  const debugLog = res.locals?.hashiArtefactDebugLog;
  const knownError = error instanceof ArtefactStoreError
    || error instanceof PreviewServiceError
    || error instanceof OfficePackageError;
  const errorCode = knownError ? error.code : 'artefact_internal_error';
  const status = knownError ? error.status : 500;
  if (status >= 500) {
    debugLog?.record('artefact.operation.failed', {
      method: String(request?.method || '').slice(0, 16),
      route: String(request?.route?.path || request?.path || '').slice(0, 160),
      error_code: errorCode,
      exception_type: String(error?.name || 'Error').slice(0, 80),
      system_error_code: knownError ? '' : String(error?.code || '').slice(0, 80),
    }, {
      correlationId: request?.hashiCorrelationId,
      severity: 'error',
    });
  }
  if (knownError) {
    return res.status(error.status).json({
      ok: false,
      error_code: error.code,
      error: error.message,
      ...(error.details || {}),
    });
  }
  return res.status(500).json({
    ok: false,
    error_code: 'artefact_internal_error',
    error: 'Artefact operation failed.',
  });
}

function expectedRevision(req) {
  const rawHeader = String(req.get('if-match') || '').replace(/^W\//u, '').replaceAll('"', '').trim();
  const value = req.body?.expected_revision
    ?? req.body?.expectedRevision
    ?? req.body?.payload?.expected_revision
    ?? (rawHeader || undefined);
  if (value === undefined || value === null || value === '') {
    throw new ArtefactStoreError(
      'artefact_revision_required',
      'expected_revision or If-Match is required',
      428,
    );
  }
  return value;
}

function publicRecord(record, { includePayload = true } = {}) {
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
    preview: artefactPreviewDescriptor(record),
    created_at: record.created_at,
    updated_at: record.updated_at,
    created_by: record.created_by,
    updated_by: record.updated_by,
    ...(includePayload ? { payload: record.payload } : {}),
  };
}

function compatibilityBody(record) {
  return {
    ok: true,
    data: {
      artefact: publicRecord(record, { includePayload: false }),
      content: typeof record.payload?.content === 'string' ? record.payload.content : null,
    },
  };
}

function requireKasumiType(record, type) {
  if (record.type !== type) {
    throw new ArtefactStoreError('artefact_type_mismatch', 'artefact type does not match editor', 409);
  }
  return record;
}

export function createArtefactRouter({
  debugLog,
  previewService,
  sourceStore,
  store = new ArtefactStore(),
} = {}) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.locals.hashiArtefactDebugLog = debugLog;
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    if (!isLocalWorkbenchRequest(req)) {
      return res.status(403).json({
        ok: false,
        error_code: 'artefact_origin_denied',
        error: 'Artefact requests must come from the local Workbench.',
      });
    }
    if (bodyBytes(req) > ARTEFACT_LIMITS.payloadBytes) {
      return res.status(413).json({
        ok: false,
        error_code: 'artefact_limit_exceeded',
        error: 'Artefact request is too large.',
      });
    }
    return next();
  });

  if (previewService) {
    const previewSourceBody = express.raw({
      inflate: false,
      limit: PREVIEW_SOURCE_LIMITS.imageBytes,
      type: () => true,
    });
    router.put(
      '/:artefactId/preview-source',
      previewSourceBody,
      (req, res) => {
        try {
          const result = previewService.submitImage({
            artefactId: req.params.artefactId,
            bytes: req.body,
            expectedArtefactRevision: expectedRevision(req),
            mediaType: req.get('content-type'),
            correlationId: req.hashiCorrelationId,
          });
          res.set('ETag', `"${result.record.revision}"`);
          return res.status(202).json({
            ok: true,
            artefact: publicRecord(result.record),
            handle: artefactHandle(result.record),
            preview_job: result.job,
          });
        } catch (error) {
          return errorResponse(error, res);
        }
      },
    );
  }

  for (const [routeType, artefactType] of Object.entries(KASUMI_TYPES)) {
    router.get(`/${routeType}/:artefactId`, (req, res) => {
      try {
        const record = requireKasumiType(store.read(req.params.artefactId), artefactType);
        res.set('ETag', `"${record.revision}"`);
        return res.json(compatibilityBody(record));
      } catch (error) {
        return errorResponse(error, res);
      }
    });

    router.put(`/${routeType}/:artefactId`, (req, res) => {
      try {
        const current = requireKasumiType(store.read(req.params.artefactId), artefactType);
        const input = req.body?.payload && typeof req.body.payload === 'object'
          ? req.body.payload
          : req.body || {};
        const record = store.update(current.artefact_id, {
          expected_revision: expectedRevision(req),
          title: input.title ?? current.title,
          payload: {
            ...current.payload,
            content: String(input.content ?? current.payload?.content ?? ''),
          },
          actor: String(req.body?.actor || 'kasumi-embed').slice(0, 160),
        });
        res.set('ETag', `"${record.revision}"`);
        debugLog?.record('artefact.compatibility.updated', {
          artefact_id: record.artefact_id,
          artefact_type: record.type,
          revision: record.revision,
          payload_bytes: Buffer.byteLength(record.payload.content || '', 'utf8'),
        }, { correlationId: req.hashiCorrelationId });
        return res.json(compatibilityBody(record));
      } catch (error) {
        return errorResponse(error, res);
      }
    });
  }

  router.get('/', (_req, res) => {
    try {
      return res.json({ ok: true, artefacts: store.list() });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/', (req, res) => {
    try {
      const record = store.create({
        artefact_id: req.body?.artefact_id,
        type: req.body?.type,
        provider_id: req.body?.provider_id,
        title: req.body?.title,
        preview: req.body?.preview,
        payload: req.body?.payload,
        capabilities: req.body?.capabilities,
        source_artefact_ids: req.body?.source_artefact_ids,
        actor: String(req.body?.actor || 'human').slice(0, 160),
      });
      debugLog?.record('artefact.created', {
        artefact_id: record.artefact_id,
        artefact_type: record.type,
        provider_id: record.provider_id,
        revision: record.revision,
        preview_kind: artefactPreview(record).kind,
        preview_status: artefactPreview(record).status,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(201).json({
        ok: true,
        artefact: publicRecord(record),
        handle: artefactHandle(record),
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/:artefactId', (req, res) => {
    try {
      const record = store.read(req.params.artefactId);
      res.set('ETag', `"${record.revision}"`);
      return res.json({
        ok: true,
        artefact: publicRecord(record),
        handle: artefactHandle(record),
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.patch('/:artefactId', (req, res) => {
    try {
      const record = store.update(req.params.artefactId, {
        expected_revision: expectedRevision(req),
        title: req.body?.title,
        preview: req.body?.preview,
        payload: req.body?.payload,
        source_artefact_ids: req.body?.source_artefact_ids,
        actor: String(req.body?.actor || 'human').slice(0, 160),
      });
      res.set('ETag', `"${record.revision}"`);
      const preview = artefactPreview(record);
      debugLog?.record('artefact.updated', {
        artefact_id: record.artefact_id,
        artefact_type: record.type,
        revision: record.revision,
        preview_kind: preview.kind,
        preview_status: preview.status,
      }, { correlationId: req.hashiCorrelationId });
      return res.json({ ok: true, artefact: publicRecord(record), handle: artefactHandle(record) });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.delete('/:artefactId', (req, res) => {
    try {
      const removed = store.remove(req.params.artefactId, {
        expected_revision: expectedRevision(req),
      });
      debugLog?.record('artefact.removed', removed, { correlationId: req.hashiCorrelationId });
      return res.json({ ok: true, ...removed });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/:artefactId/preview', (req, res) => {
    try {
      const record = store.read(req.params.artefactId);
      return res.json({ ok: true, revision: record.revision, preview: artefactPreview(record) });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/:artefactId/context', (req, res) => {
    try {
      const requestedRevision = req.query?.revision;
      const record = requestedRevision === undefined || requestedRevision === ''
        ? store.read(req.params.artefactId)
        : store.readRevision(req.params.artefactId, requestedRevision);
      const requestedMaximum = Number(req.query?.maximum_characters);
      const maximumCharacters = Number.isSafeInteger(requestedMaximum)
        ? Math.max(1_000, Math.min(requestedMaximum, ARTEFACT_LIMITS.contextCharacters))
        : ARTEFACT_LIMITS.contextCharacters;
      return res.json({
        ok: true,
        revision: record.revision,
        handle: artefactHandle(record),
        context: serializeArtefactContext(record, { maximumCharacters }),
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.get('/:artefactId/capabilities', (req, res) => {
    try {
      const record = store.read(req.params.artefactId);
      return res.json({
        ok: true,
        artefact_id: record.artefact_id,
        revision: record.revision,
        access: record.access,
        capabilities: record.capabilities,
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  if (sourceStore) {
    router.get('/:artefactId/sources/:sourceId', (req, res) => {
      try {
        const record = store.read(req.params.artefactId);
        const source = (record.source_files || []).find((item) => item.source_id === req.params.sourceId);
        if (!source) throw new ArtefactStoreError('office_source_not_referenced', 'Office source is not referenced by this artefact.', 404);
        const stored = sourceStore.read(source.source_id);
        if (stored.metadata.sha256 !== source.sha256 || stored.bytes.length !== source.size_bytes) {
          throw new ArtefactStoreError('office_source_tampered', 'Office source failed record verification.', 409);
        }
        const filename = source.display_name.replace(/["\\/\r\n]/gu, '_');
        res.set('Content-Type', source.media_type);
        res.set('Content-Length', String(stored.bytes.length));
        res.set('Content-Disposition', `attachment; filename="${filename}"`);
        res.set('X-Content-Type-Options', 'nosniff');
        return res.send(stored.bytes);
      } catch (error) {
        return errorResponse(error, res);
      }
    });
  }

  router.get('/:artefactId/revisions', (req, res) => {
    try {
      return res.json({ ok: true, revisions: store.revisions(req.params.artefactId) });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.post('/:artefactId/branches', (req, res) => {
    try {
      const record = store.branch(req.params.artefactId, {
        title: req.body?.title,
        actor: String(req.body?.actor || 'human').slice(0, 160),
      });
      for (const source of record.source_files || []) sourceStore?.addReference(source, record.artefact_id);
      debugLog?.record('artefact.branched', {
        artefact_id: record.artefact_id,
        source_artefact_id: req.params.artefactId,
        revision: record.revision,
      }, { correlationId: req.hashiCorrelationId });
      return res.status(201).json({
        ok: true,
        artefact: publicRecord(record),
        handle: artefactHandle(record),
      });
    } catch (error) {
      return errorResponse(error, res);
    }
  });

  router.use((error, req, res, next) => {
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({
        ok: false,
        error_code: 'preview_source_limit_exceeded',
        error: 'Preview source is outside the supported size.',
      });
    }
    if (error?.type === 'encoding.unsupported') {
      return res.status(415).json({
        ok: false,
        error_code: 'preview_source_encoding_unsupported',
        error: 'Compressed preview request bodies are not supported.',
      });
    }
    if (error) return errorResponse(error, res);
    return next();
  });

  return router;
}
