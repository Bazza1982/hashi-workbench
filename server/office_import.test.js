import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { createArtefactRouter } from './artefact_routes.js';
import {
  ArtefactStore,
  artefactPreviewDescriptor,
  serializeArtefactContext,
} from './artefact_store.js';
import { createOfficeImportRouter } from './office_import_routes.js';
import { OfficeImportService } from './office_import_service.js';
import { inspectOfficePackage, OfficePackageError } from './office_package_inspector.js';
import { OfficeSourceStore } from './office_source_store.js';
import {
  createCompressionBombXlsmFixture,
  createDtdXlsmFixture,
  createSyntheticXlsmFixture,
  markZipEntriesEncrypted,
  replaceFirstZipEntryName,
  replaceZipEntryName,
} from './office_test_fixture.js';
import { importOfficeWorkbook } from './office_workbook_importer.js';
import { validateNexcelEnvelope } from '../shared/nexcel_workbook_contract.js';
import { NEXCEL_LAYOUT_EXTENSION_KEY } from '../shared/nexcel_workbook_dimensions.js';

function temporaryState(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-office-import-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

async function officeRouteFixture(t) {
  const stateDir = temporaryState(t);
  const artefactStore = new ArtefactStore({ stateDir });
  const sourceStore = new OfficeSourceStore({ stateDir });
  const service = new OfficeImportService({ artefactStore, sourceStore });
  const events = [];
  const debugLog = {
    record(event, details) { events.push({ event, details }); },
  };
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/artefact-imports/office', createOfficeImportRouter({ service, debugLog }));
  app.use('/api/artefacts', createArtefactRouter({ store: artefactStore, sourceStore }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    events,
    sourceStore,
  };
}

test('synthetic XLSM inspection inventories active features and every sheet without executing or fetching', async () => {
  const bytes = await createSyntheticXlsmFixture();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('network tripwire'); };
  try {
    const inspection = await inspectOfficePackage(bytes, {
      filename: 'synthetic.xlsm',
      mediaType: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    });
    assert.equal(inspection.format, 'xlsm');
    assert.deepEqual(inspection.sheets.map((sheet) => sheet.visibility), ['visible', 'hidden', 'very_hidden']);
    assert.equal(inspection.featureInventory.vba_project_present, true);
    assert.equal(inspection.featureInventory.activex_count, 1);
    assert.equal(inspection.featureInventory.embedded_object_count, 1);
    assert.equal(inspection.featureInventory.external_link_count, 1);
    assert.equal(inspection.featureInventory.calculation_chain_present, true);
    assert.equal(inspection.featureInventory.drawing_count, 1);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('synthetic XLSM imports to a valid multi-worksheet Nexcel v2 envelope with inert formulas and structural inventory', async () => {
  const bytes = await createSyntheticXlsmFixture();
  const inspection = await inspectOfficePackage(bytes, {
    filename: 'synthetic.xlsm',
    mediaType: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  });
  const envelope = importOfficeWorkbook(bytes, inspection, { now: () => '2026-08-12T00:00:00.000Z' });
  const report = validateNexcelEnvelope(envelope);
  assert.equal(report.valid, true, JSON.stringify(report.diagnostics));
  assert.equal(envelope.envelope_version, 2);
  assert.deepEqual(envelope.workbook.worksheets.map((sheet) => sheet.name), ['Visible', 'Hidden', 'VeryHidden']);
  assert.deepEqual(envelope.workbook.worksheets.map((sheet) => sheet.visibility), ['visible', 'hidden', 'very_hidden']);
  assert.ok(envelope.workbook.worksheets.every((sheet) => sheet.review_exposure === 'shown'));
  const visible = envelope.workbook.worksheets[0];
  assert.equal(visible.merged_ranges[0].source_a1, 'A1:B1');
  assert.equal(visible.drawings[0].fidelity, 'inventory_only');
  const formulas = visible.table.rows.flatMap((row) => Object.values(row.cells)).filter((cell) => cell.kind === 'formula');
  assert.equal(formulas.length, 2);
  assert.equal(formulas[0].formula, 'SUM(A2:A3)');
  assert.equal(formulas[0].cache_status, 'source_cached');
  assert.equal(formulas[1].cache_status, 'missing');
  assert.match(formulas[1].formula, /^WEBSERVICE/u);
  const serialized = JSON.stringify(envelope);
  assert.equal(serialized.includes('SYNTHETIC-INERT-VBA-PRESENCE-MARKER'), false);
  assert.equal(serialized.includes('external.invalid'), false);
  assert.ok(envelope.workbook.import_report.diagnostics.some((item) => item.code === 'nexcel.import.vba_present'));
  assert.ok(envelope.workbook.import_report.diagnostics.some((item) => item.code === 'nexcel.import.active_formula_reference'));
  assert.equal(envelope.workbook.import_report.feature_inventory.defined_name_count, 1);
  assert.equal(envelope.workbook.import_report.feature_inventory.protection_count, 2);
  assert.equal(envelope.workbook.import_report.feature_inventory.row_dimension_count, 2);
  assert.equal(envelope.workbook.import_report.feature_inventory.column_dimension_count, 4);
  assert.deepEqual(envelope.workbook.extensions[NEXCEL_LAYOUT_EXTENSION_KEY], {
    maximum_digit_width_px: 6,
  });
  assert.deepEqual(visible.table.fields.map((field) => field.width), [22, 14, 12, 16]);
  assert.deepEqual(visible.table.rows.slice(0, 2).map((row) => row.height), [24, 18]);
});

test('Office package preflight rejects canonical path traversal before parsing values', async () => {
  const bytes = await createSyntheticXlsmFixture();
  const unsafe = replaceZipEntryName(bytes, 'xl/calcChain.xml', '../calcChain.xml');
  await assert.rejects(
    inspectOfficePackage(unsafe, { filename: 'synthetic.xlsm' }),
    (error) => error instanceof OfficePackageError && error.code === 'office_import_path_invalid',
  );
});

test('Office package preflight rejects encrypted, compression-bomb, DTD and local-header-confusion fixtures', async () => {
  const bytes = await createSyntheticXlsmFixture();
  await assert.rejects(
    inspectOfficePackage(markZipEntriesEncrypted(bytes), { filename: 'encrypted.xlsm' }),
    (error) => error instanceof OfficePackageError && error.code === 'office_import_encrypted_package',
  );
  await assert.rejects(
    inspectOfficePackage(await createCompressionBombXlsmFixture(), { filename: 'bomb.xlsm' }),
    (error) => error instanceof OfficePackageError && error.code === 'office_import_zip_limit_exceeded',
  );
  await assert.rejects(
    inspectOfficePackage(await createDtdXlsmFixture(), { filename: 'entity.xlsm' }),
    (error) => error instanceof OfficePackageError && error.code === 'office_import_xml_entity_forbidden',
  );
  await assert.rejects(
    inspectOfficePackage(
      replaceFirstZipEntryName(bytes, 'xl/calcChain.xml', 'xl/calcChaim.xml'),
      { filename: 'confused.xlsm' },
    ),
    (error) => error instanceof OfficePackageError && error.code === 'office_import_corrupt_package',
  );
});

test('macro sheets are inventoried as non-executable gaps and excluded from the ordinary worksheet projection', async () => {
  const bytes = await createSyntheticXlsmFixture({ macroSheet: true });
  const inspection = await inspectOfficePackage(bytes, { filename: 'macro-sheet.xlsm' });
  assert.equal(inspection.featureInventory.macro_sheet_count, 1);
  assert.equal(inspection.sheets.length, 3);
  assert.ok(inspection.diagnostics.some((item) => item.code === 'nexcel.import.macro_sheet_present'));
  const envelope = importOfficeWorkbook(bytes, inspection);
  assert.deepEqual(envelope.workbook.worksheets.map((sheet) => sheet.name), ['Visible', 'Hidden', 'VeryHidden']);
});

test('preview requires active-content acknowledgement and commit preserves byte-exact original outside the artefact', async (t) => {
  const stateDir = temporaryState(t);
  const artefactStore = new ArtefactStore({ stateDir, now: () => '2026-08-12T00:00:00.000Z' });
  const sourceStore = new OfficeSourceStore({ stateDir, now: () => Date.parse('2026-08-12T00:00:00.000Z') });
  const service = new OfficeImportService({ artefactStore, sourceStore, now: () => '2026-08-12T00:00:00.000Z' });
  const bytes = await createSyntheticXlsmFixture();
  const preview = await service.preview({
    bytes,
    filename: 'synthetic.xlsm',
    mediaType: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  });
  assert.equal(preview.status, 'review_required');
  assert.equal(artefactStore.list().length, 0);
  assert.throws(
    () => service.commit(preview.staging_id, { title: 'Synthetic import' }),
    (error) => error instanceof OfficePackageError && error.code === 'office_import_review_required',
  );
  const acknowledged = preview.diagnostics.filter((item) => item.review_disposition === 'required').map((item) => item.diagnostic_id);
  const committed = service.commit(preview.staging_id, {
    title: 'Synthetic import',
    acknowledgedDiagnosticIds: acknowledged,
  });
  assert.equal(committed.record.source_files.length, 1);
  assert.equal(Buffer.compare(sourceStore.read(committed.source.source_id).bytes, Buffer.from(bytes)), 0);
  const storedEnvelope = JSON.parse(committed.record.payload.content);
  assert.equal(storedEnvelope.workbook.import_report.source_sha256, committed.source.sha256);
  assert.equal(fs.existsSync(sourceStore.stagePaths(preview.staging_id).directory), false);
  const context = serializeArtefactContext(committed.record);
  assert.match(context, /Worksheet 2: Hidden \| source_visibility=hidden/u);
  assert.match(context, /Synthetic hidden heading/u);
  assert.match(context, /Hidden value/u);
  assert.match(context, /Worksheet 3: VeryHidden \| source_visibility=very_hidden/u);
  assert.match(context, /=SUM\(A2:A3\) \[cache_status=source_cached; cached=3\]/u);
  assert.match(context, /active formula reference redacted/u);
  assert.doesNotMatch(context, /formula\.invalid/u);
  assert.match(context, /ORIGINAL SOURCE AVAILABLE/u);
  assert.doesNotMatch(context, /SYNTHETIC-INERT-VBA-PRESENCE-MARKER|external\.invalid/u);
  const artefactPreview = artefactPreviewDescriptor(committed.record);
  assert.equal(artefactPreview.sheet_count, 3);
  assert.equal(artefactPreview.row_count, 7);
  assert.match(artefactPreview.excerpt, /Hidden \(hidden\)/u);
});

test('staging cleanup removes expired previews and never removes referenced original blobs', async (t) => {
  const stateDir = temporaryState(t);
  let now = Date.parse('2026-08-12T00:00:00.000Z');
  const artefactStore = new ArtefactStore({ stateDir, now: () => new Date(now).toISOString() });
  const sourceStore = new OfficeSourceStore({ stateDir, now: () => now, stagingTtlMs: 1_000 });
  const service = new OfficeImportService({ artefactStore, sourceStore, now: () => new Date(now).toISOString() });
  const bytes = await createSyntheticXlsmFixture();
  const expired = await service.preview({ bytes, filename: 'expired.xlsm' });
  now += 2_000;
  assert.deepEqual(sourceStore.cleanupStaging(), { removed: 1 });
  assert.equal(fs.existsSync(sourceStore.stagePaths(expired.staging_id).directory), false);
  now += 1;
  const preview = await service.preview({ bytes, filename: 'kept.xlsm' });
  const acknowledgements = preview.diagnostics.filter((item) => item.review_disposition === 'required').map((item) => item.diagnostic_id);
  const committed = service.commit(preview.staging_id, { acknowledgedDiagnosticIds: acknowledgements });
  now += 100_000;
  sourceStore.cleanupStaging();
  assert.equal(Buffer.compare(sourceStore.read(committed.source.source_id).bytes, Buffer.from(bytes)), 0);
});

test('source lifecycle blocks disk overflow, rolls failed commits back and refuses to purge referenced originals', async (t) => {
  const bytes = await createSyntheticXlsmFixture({ activeFeatures: false });
  const constrainedState = temporaryState(t);
  const constrainedArtefacts = new ArtefactStore({ stateDir: constrainedState });
  const constrainedSources = new OfficeSourceStore({ stateDir: constrainedState, diskBudgetBytes: bytes.length - 1 });
  const constrainedService = new OfficeImportService({ artefactStore: constrainedArtefacts, sourceStore: constrainedSources });
  const constrainedPreview = await constrainedService.preview({ bytes, filename: 'budget.xlsm' });
  const constrainedAcknowledgements = constrainedPreview.diagnostics.filter((item) => item.review_disposition === 'required').map((item) => item.diagnostic_id);
  assert.throws(
    () => constrainedService.commit(constrainedPreview.staging_id, { acknowledgedDiagnosticIds: constrainedAcknowledgements }),
    (error) => error instanceof OfficePackageError && error.code === 'office_source_disk_budget_exceeded',
  );
  assert.equal(constrainedArtefacts.list().length, 0);
  assert.equal(constrainedSources.usedBlobBytes(), 0);

  const stateDir = temporaryState(t);
  const sourceStore = new OfficeSourceStore({ stateDir });
  const failingService = new OfficeImportService({
    artefactStore: { create() { throw new Error('synthetic commit failure'); } },
    sourceStore,
  });
  const preview = await failingService.preview({ bytes, filename: 'rollback.xlsm' });
  const acknowledgements = preview.diagnostics.filter((item) => item.review_disposition === 'required').map((item) => item.diagnostic_id);
  assert.throws(() => failingService.commit(preview.staging_id, { acknowledgedDiagnosticIds: acknowledgements }), /synthetic commit failure/u);
  assert.equal(sourceStore.usedBlobBytes(), 0);

  const artefactStore = new ArtefactStore({ stateDir });
  const service = new OfficeImportService({ artefactStore, sourceStore });
  const retry = await service.preview({ bytes, filename: 'retained.xlsm' });
  const retryAcknowledgements = retry.diagnostics.filter((item) => item.review_disposition === 'required').map((item) => item.diagnostic_id);
  const committed = service.commit(retry.staging_id, { acknowledgedDiagnosticIds: retryAcknowledgements });
  assert.throws(
    () => sourceStore.purgeUnreferenced(committed.source.source_id),
    (error) => error instanceof OfficePackageError && error.code === 'office_source_still_referenced',
  );
  sourceStore.removeReference(committed.source.source_id, committed.record.artefact_id);
  assert.deepEqual(sourceStore.purgeUnreferenced(committed.source.source_id), {
    source_id: committed.source.source_id,
    purged: true,
  });
});

test('import implementation contains no execution, subprocess or remote-resolution path', () => {
  const files = [
    'office_package_inspector.js',
    'office_workbook_importer.js',
    'office_import_service.js',
  ].map((name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8')).join('\n');
  assert.doesNotMatch(files, /\b(?:eval|Function)\s*\(/u);
  assert.doesNotMatch(files, /\b(?:exec|spawn|fork|execFile|fetch)\s*\(/u);
  assert.doesNotMatch(files, /node:(?:child_process|vm|http|https|net|tls)/u);
});

test('local Office import API accepts XLSM MIME, requires review, commits once and serves byte-exact source', async (t) => {
  const fixture = await officeRouteFixture(t);
  const bytes = await createSyntheticXlsmFixture();
  const capabilities = await fetch(`${fixture.origin}/api/artefact-imports/office/capabilities`).then((response) => response.json());
  assert.ok(capabilities.accepted_formats.includes('xlsm'));
  assert.ok(capabilities.accepted_media_types.includes('application/vnd.ms-excel.sheet.macroEnabled.12'));

  const form = new FormData();
  form.append('file', new Blob([bytes], {
    type: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  }), 'synthetic.xlsm');
  const previewResponse = await fetch(`${fixture.origin}/api/artefact-imports/office/preview`, {
    method: 'POST',
    body: form,
  });
  assert.equal(previewResponse.status, 201);
  const previewBody = await previewResponse.json();
  assert.equal(previewBody.preview.source.media_type, 'application/vnd.ms-excel.sheet.macroEnabled.12');
  assert.deepEqual(
    previewBody.preview.candidate.worksheets.map((worksheet) => worksheet.visibility),
    ['visible', 'hidden', 'very_hidden'],
  );

  const commitUrl = `${fixture.origin}/api/artefact-imports/office/${encodeURIComponent(previewBody.preview.staging_id)}/commit`;
  const unacknowledged = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Imported XLSM' }),
  });
  assert.equal(unacknowledged.status, 409);
  assert.equal((await unacknowledged.json()).error_code, 'office_import_review_required');

  const acknowledgedIds = previewBody.preview.diagnostics
    .filter((diagnostic) => diagnostic.review_disposition === 'required')
    .map((diagnostic) => diagnostic.diagnostic_id);
  const committedResponse = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Imported XLSM',
      acknowledged_diagnostic_ids: acknowledgedIds,
    }),
  });
  assert.equal(committedResponse.status, 201);
  const committed = await committedResponse.json();
  assert.equal(committed.artefact.type, 'kasumi.nexcel');
  assert.equal(committed.artefact.source_files.length, 1);

  const source = committed.artefact.source_files[0];
  const sourceResponse = await fetch(
    `${fixture.origin}/api/artefacts/${encodeURIComponent(committed.artefact.artefact_id)}/sources/${encodeURIComponent(source.source_id)}`,
  );
  assert.equal(sourceResponse.status, 200);
  assert.equal(sourceResponse.headers.get('content-type'), 'application/vnd.ms-excel.sheet.macroEnabled.12');
  assert.equal(Buffer.compare(Buffer.from(await sourceResponse.arrayBuffer()), Buffer.from(bytes)), 0);
  assert.doesNotMatch(JSON.stringify(fixture.events), /SYNTHETIC-INERT-VBA-PRESENCE-MARKER|external\.invalid/u);

  const branchResponse = await fetch(
    `${fixture.origin}/api/artefacts/${encodeURIComponent(committed.artefact.artefact_id)}/branches`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Imported XLSM branch' }),
    },
  );
  assert.equal(branchResponse.status, 201);
  const branch = await branchResponse.json();
  assert.deepEqual(branch.artefact.source_files, committed.artefact.source_files);
  const digest = source.source_id.replace(/^source:sha256:/u, '');
  assert.deepEqual(
    fixture.sourceStore.readIndex().sources[digest].artefact_ids,
    [branch.artefact.artefact_id, committed.artefact.artefact_id].sort(),
  );

  const secondCommit = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ acknowledged_diagnostic_ids: acknowledgedIds }),
  });
  assert.equal(secondCommit.status, 404);
});

test('Office import API rejects foreign origins before accepting an upload', async (t) => {
  const fixture = await officeRouteFixture(t);
  const response = await fetch(`${fixture.origin}/api/artefact-imports/office/capabilities`, {
    headers: { Origin: 'https://example.com' },
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error_code, 'artefact_origin_denied');
});
