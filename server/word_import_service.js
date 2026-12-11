import crypto from 'node:crypto';
import path from 'node:path';

import { ARTEFACT_LIMITS } from './artefact_store.js';
import { OfficePackageError } from './office_package_inspector.js';
import { DOCX_MEDIA_TYPE, inspectWordPackage } from './word_package_inspector.js';

export const WORD_IMPORT_CAPABILITY = Object.freeze({
  capability: 'kasumi.wordo.docx-import',
  capability_version: '1.0.0',
  accepted_formats: ['docx'],
  accepted_media_types: [DOCX_MEDIA_TYPE],
  output_envelope_versions: [1],
  commit_modes: ['create_new'],
});

function safeTitle(value, fallback) {
  const title = String(value ?? fallback ?? '').replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  if (!title || title.length > ARTEFACT_LIMITS.titleCharacters) {
    throw new OfficePackageError('word_import_title_invalid', 'Imported document title is invalid.', 400);
  }
  return title;
}

function defaultTitle(filename) {
  const base = path.basename(String(filename || 'Imported document').replaceAll('\\', '/'));
  return base.replace(/\.docx$/iu, '').slice(0, ARTEFACT_LIMITS.titleCharacters) || 'Imported document';
}

function publicDiagnostic(item) {
  return {
    diagnostic_id: item.diagnostic_id,
    code: item.code,
    severity: item.severity,
    review_disposition: item.review_disposition,
    scope: item.scope,
    ...(Number.isSafeInteger(item.count) ? { count: item.count } : {}),
  };
}

function parseWordoEnvelope(content) {
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > ARTEFACT_LIMITS.payloadBytes) {
    throw new OfficePackageError('word_import_contract_invalid', 'Converted Wordo content is invalid.', 413);
  }
  let envelope;
  try {
    envelope = JSON.parse(content);
  } catch {
    throw new OfficePackageError('word_import_contract_invalid', 'Converted Wordo content is not valid JSON.', 400);
  }
  const document = envelope?.document;
  const sections = document?.sections;
  if (
    !envelope
    || typeof envelope !== 'object'
    || Array.isArray(envelope)
    || envelope.envelope_version !== 1
    || envelope.kasumi_type !== 'wordo'
    || !document
    || typeof document !== 'object'
    || Array.isArray(document)
    || !Array.isArray(sections)
    || sections.length < 1
    || sections.length > 1_024
    || sections.some((section) => (
      !section
      || typeof section !== 'object'
      || Array.isArray(section)
      || !section.pmDocJson
      || typeof section.pmDocJson !== 'object'
      || Array.isArray(section.pmDocJson)
    ))
  ) {
    throw new OfficePackageError('word_import_contract_invalid', 'Converted Wordo content does not satisfy the import contract.', 409);
  }
  return envelope;
}

export class WordImportService {
  constructor({
    artefactStore,
    sourceStore,
    inspect = inspectWordPackage,
    now = () => new Date().toISOString(),
  } = {}) {
    if (!artefactStore || !sourceStore) {
      throw new TypeError('WordImportService requires artefact and source stores.');
    }
    this.artefactStore = artefactStore;
    this.sourceStore = sourceStore;
    this.inspect = inspect;
    this.now = now;
  }

  capability() {
    return WORD_IMPORT_CAPABILITY;
  }

  async preview({ bytes, filename, mediaType }) {
    if (path.extname(String(filename || '')).toLowerCase() !== '.docx') {
      throw new OfficePackageError('workbench_import_format_unsupported', 'Only DOCX Word document imports are supported.', 415);
    }
    let stagedId = null;
    try {
      const inspection = await this.inspect(bytes, { filename, mediaType });
      const candidate = {
        kind: 'kasumi.wordo.docx-import',
        contract_version: '1.0.0',
        import_report: {
          feature_inventory: inspection.featureInventory,
          diagnostics: inspection.diagnostics.map(publicDiagnostic),
          status: inspection.status,
        },
      };
      const stage = this.sourceStore.stage({
        bytes,
        filename,
        mediaType: inspection.mediaType,
        candidate,
        inspection,
      });
      stagedId = stage.staging_id;
      return {
        staging_id: stage.staging_id,
        expires_at: stage.expires_at,
        source: {
          media_type: stage.media_type,
          size_bytes: stage.size_bytes,
          sha256: `sha256:${stage.sha256}`,
          display_name: stage.display_name,
        },
        feature_inventory: candidate.import_report.feature_inventory,
        diagnostics: candidate.import_report.diagnostics,
        status: candidate.import_report.status,
        commit_eligible: candidate.import_report.status !== 'blocked',
      };
    } catch (error) {
      if (stagedId) {
        try { this.sourceStore.cancel(stagedId); } catch {}
      }
      throw error;
    }
  }

  commit(stagingId, {
    title,
    content,
    acknowledgedDiagnosticIds = [],
    actor = 'human',
  } = {}) {
    const stage = this.sourceStore.readStage(stagingId);
    if (stage.candidate?.kind !== 'kasumi.wordo.docx-import') {
      throw new OfficePackageError('word_import_contract_invalid', 'Staged source is not a Word document import.', 409);
    }
    const report = stage.candidate.import_report;
    if (!report || report.status === 'blocked') {
      throw new OfficePackageError('word_import_blocked', 'Word document import contains blocking diagnostics.', 422);
    }
    const acknowledgements = new Set(
      Array.isArray(acknowledgedDiagnosticIds) ? acknowledgedDiagnosticIds.map(String) : [],
    );
    const missing = (report.diagnostics || []).filter((item) => (
      item.review_disposition === 'required' && !acknowledgements.has(item.diagnostic_id)
    ));
    if (missing.length > 0) {
      throw new OfficePackageError('word_import_review_required', 'Required Word import diagnostics must be acknowledged before commit.', 409, {
        required_diagnostic_ids: missing.map((item) => item.diagnostic_id),
      });
    }

    const parsed = parseWordoEnvelope(content);
    const artefactTitle = safeTitle(title, defaultTitle(stage.display_name));
    const promoted = this.sourceStore.promote(stagingId);
    const artefactId = `art-${crypto.randomUUID()}`;
    let referenceAdded = false;
    try {
      const canonicalEnvelope = {
        ...parsed,
        envelope_version: 1,
        kasumi_type: 'wordo',
        updated_at: this.now(),
        document: {
          ...parsed.document,
          title: artefactTitle,
          metadata: {
            ...(parsed.document.metadata || {}),
            title: artefactTitle,
            importSource: 'docx',
            originalFilename: stage.display_name,
          },
        },
        import_report: {
          ...report,
          source_sha256: promoted.source.sha256,
          source_media_type: promoted.source.media_type,
          source_size_bytes: promoted.source.size_bytes,
          source_display_name: promoted.source.display_name,
        },
      };
      this.sourceStore.addReference(promoted.source, artefactId);
      referenceAdded = true;
      const record = this.artefactStore.create({
        artefact_id: artefactId,
        type: 'kasumi.wordo',
        provider_id: 'kasumi',
        title: artefactTitle,
        payload: { content: JSON.stringify(canonicalEnvelope) },
        source_files: [promoted.source],
        actor: String(actor || 'human').slice(0, 160),
      });
      this.sourceStore.cancel(stagingId);
      return { record, source: promoted.source };
    } catch (error) {
      if (referenceAdded) {
        try {
          this.sourceStore.removeReference(promoted.source.source_id, artefactId, {
            purge: promoted.created,
          });
        } catch {}
      } else if (promoted.created) {
        try { this.sourceStore.rollbackPromotion(promoted.source.source_id); } catch {}
      }
      throw error;
    }
  }

  cancel(stagingId) {
    return this.sourceStore.cancel(stagingId);
  }
}
