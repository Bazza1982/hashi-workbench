import crypto from 'node:crypto';
import path from 'node:path';

import { validateNexcelEnvelope } from '../shared/nexcel_workbook_contract.js';
import { OfficePackageError, inspectOfficePackage } from './office_package_inspector.js';
import { importOfficeWorkbook } from './office_workbook_importer.js';

export const OFFICE_IMPORT_CAPABILITY = Object.freeze({
  capability: 'kasumi.nexcel.office-import',
  capability_version: '1.0.0',
  accepted_formats: ['xlsx', 'xlsm'],
  accepted_media_types: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel.sheet.macroEnabled.12',
  ],
  output_envelope_versions: [2],
  workbook_contract_versions: ['1.0.0'],
  diagnostic_version: '1.0.0',
  commit_modes: ['create_new'],
});

function safeTitle(value, fallback) {
  const title = String(value ?? fallback ?? '').replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  if (!title || title.length > 240) throw new OfficePackageError('office_import_title_invalid', 'Imported artefact title is invalid.', 400);
  return title;
}

function defaultTitle(filename) {
  const base = path.basename(String(filename || 'Imported workbook').replaceAll('\\', '/'));
  return base.replace(/\.(?:xlsx|xlsm)$/iu, '').slice(0, 240) || 'Imported workbook';
}

function publicDiagnostic(item) {
  return {
    diagnostic_id: item.diagnostic_id,
    code: item.code,
    severity: item.severity,
    review_disposition: item.review_disposition,
    scope: item.scope,
    ...(Number.isSafeInteger(item.count) ? { count: item.count } : {}),
    ...(item.remediation_code ? { remediation_code: item.remediation_code } : {}),
  };
}

export class OfficeImportService {
  constructor({ artefactStore, sourceStore, inspect = inspectOfficePackage, importWorkbook = importOfficeWorkbook, now = () => new Date().toISOString() } = {}) {
    if (!artefactStore || !sourceStore) throw new TypeError('OfficeImportService requires artefact and source stores.');
    this.artefactStore = artefactStore;
    this.sourceStore = sourceStore;
    this.inspect = inspect;
    this.importWorkbook = importWorkbook;
    this.now = now;
  }

  capability() {
    return OFFICE_IMPORT_CAPABILITY;
  }

  async preview({ bytes, filename, mediaType }) {
    const extension = path.extname(String(filename || '')).toLowerCase();
    if (!['.xlsx', '.xlsm'].includes(extension)) throw new OfficePackageError('workbench_import_format_unsupported', 'Only XLSX and XLSM workbook imports are supported.', 415);
    let stagedId = null;
    try {
      const inspection = await this.inspect(bytes, { filename, mediaType });
      const candidate = this.importWorkbook(bytes, inspection, { now: this.now });
      const stage = this.sourceStore.stage({ bytes, filename, mediaType: inspection.mediaType, candidate, inspection });
      stagedId = stage.staging_id;
      const report = candidate.workbook.import_report;
      return {
        staging_id: stage.staging_id,
        expires_at: stage.expires_at,
        source: {
          media_type: stage.media_type,
          size_bytes: stage.size_bytes,
          sha256: `sha256:${stage.sha256}`,
          display_name: stage.display_name,
        },
        candidate: {
          envelope_version: 2,
          workbook_contract_version: candidate.workbook.contract_version,
          worksheet_count: candidate.workbook.worksheets.length,
          worksheets: candidate.workbook.worksheets.map((worksheet) => ({
            worksheet_id: worksheet.worksheet_id,
            name: worksheet.name,
            position: worksheet.position,
            visibility: worksheet.visibility,
            review_exposure: worksheet.review_exposure,
            row_count: worksheet.table.rows.length,
            column_count: worksheet.table.fields.length,
          })),
        },
        feature_inventory: report.feature_inventory,
        diagnostics: report.diagnostics.map(publicDiagnostic),
        diagnostics_truncated: report.diagnostics_truncated,
        status: report.status,
        commit_eligible: report.status !== 'blocked',
      };
    } catch (error) {
      if (stagedId) {
        try { this.sourceStore.cancel(stagedId); } catch {}
      }
      throw error;
    }
  }

  commit(stagingId, { title, acknowledgedDiagnosticIds = [], actor = 'human' } = {}) {
    const stage = this.sourceStore.readStage(stagingId);
    const report = validateNexcelEnvelope(stage.candidate);
    if (!report.valid || !report.writable || !report.envelope || report.legacy) throw new OfficePackageError('office_import_contract_invalid', 'Staged workbook no longer satisfies the canonical contract.', 409, {
      diagnostics: report.diagnostics.map((item) => ({ code: item.code, json_pointer: item.json_pointer })).slice(0, 50),
      diagnostics_truncated: report.truncated,
    });
    const importReport = report.envelope.workbook.import_report;
    if (importReport.status === 'blocked' || importReport.diagnostics.some((item) => item.severity === 'error')) throw new OfficePackageError('office_import_blocked', 'Workbook import contains blocking diagnostics.', 422);
    const acknowledgements = new Set(Array.isArray(acknowledgedDiagnosticIds) ? acknowledgedDiagnosticIds.map(String) : []);
    const required = importReport.diagnostics.filter((item) => item.review_disposition === 'required');
    const missing = required.filter((item) => !acknowledgements.has(item.diagnostic_id));
    if (missing.length > 0) throw new OfficePackageError('office_import_review_required', 'Required workbook diagnostics must be acknowledged before commit.', 409, {
      required_diagnostic_ids: missing.map((item) => item.diagnostic_id),
    });
    const promoted = this.sourceStore.promote(stagingId);
    const artefactId = `art-${crypto.randomUUID()}`;
    const artefactTitle = safeTitle(title, defaultTitle(stage.display_name));
    let referenceAdded = false;
    try {
      this.sourceStore.addReference(promoted.source, artefactId);
      referenceAdded = true;
      const record = this.artefactStore.create({
        artefact_id: artefactId,
        type: 'kasumi.nexcel',
        provider_id: 'kasumi',
        title: artefactTitle,
        payload: { content: JSON.stringify(report.envelope) },
        source_files: [promoted.source],
        actor: String(actor || 'human').slice(0, 160),
      });
      this.sourceStore.cancel(stagingId);
      return { record, source: promoted.source };
    } catch (error) {
      if (referenceAdded) {
        try { this.sourceStore.removeReference(promoted.source.source_id, artefactId, { purge: promoted.created }); } catch {}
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
