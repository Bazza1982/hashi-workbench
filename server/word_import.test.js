import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { createArtefactRouter } from './artefact_routes.js';
import { ArtefactStore, serializeArtefactContext } from './artefact_store.js';
import { createWordImportRouter } from './word_import_routes.js';
import { WordImportService } from './word_import_service.js';
import { DOCX_MEDIA_TYPE, inspectWordPackage } from './word_package_inspector.js';
import { OfficePackageError } from './office_package_inspector.js';
import { OfficeSourceStore } from './office_source_store.js';
import { createSyntheticDocxFixture } from './word_test_fixture.js';

function temporaryState(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-word-import-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function convertedEnvelope(title = 'Imported document') {
  return {
    envelope_version: 1,
    kasumi_type: 'wordo',
    kasumi_version: '1.5.0-alpha.1',
    updated_at: '2026-08-18T12:00:00.000Z',
    document: {
      version: 1,
      documentId: 'doc_import_test',
      title,
      metadata: { title, importSource: 'docx' },
      sections: [{
        sectionId: 'sec_import_test',
        pmDocJson: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Imported body' }] }],
        },
      }],
      comments: [],
      trackChanges: [],
      savedAt: '2026-08-18T12:00:00.000Z',
    },
  };
}

async function wordRouteFixture(t) {
  const stateDir = temporaryState(t);
  const artefactStore = new ArtefactStore({ stateDir });
  const sourceStore = new OfficeSourceStore({ stateDir });
  const service = new WordImportService({ artefactStore, sourceStore });
  const events = [];
  const debugLog = { record(event, details) { events.push({ event, details }); } };
  const app = express();
  app.use(express.json({ limit: '64mb' }));
  app.use('/api/artefact-imports/word', createWordImportRouter({ service, debugLog }));
  app.use('/api/artefacts', createArtefactRouter({ store: artefactStore, sourceStore }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    artefactStore,
    events,
    origin: `http://127.0.0.1:${server.address().port}`,
    sourceStore,
  };
}

test('DOCX inspection inventories fidelity gaps without executing or fetching source content', async () => {
  const bytes = await createSyntheticDocxFixture();
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('network tripwire'); };
  try {
    const inspection = await inspectWordPackage(bytes, {
      filename: 'synthetic.docx',
      mediaType: DOCX_MEDIA_TYPE,
    });
    assert.equal(inspection.format, 'docx');
    assert.equal(inspection.status, 'review_required');
    assert.deepEqual(inspection.featureInventory, {
      header_footer_part_count: 2,
      image_part_count: 1,
      comment_count: 0,
      footnote_endnote_count: 0,
      embedded_object_count: 1,
      activex_count: 1,
      custom_xml_part_count: 1,
      external_relationship_count: 1,
      alternate_chunk_count: 1,
      tracked_change_count: 1,
      document_protection_present: true,
    });
    assert.ok(inspection.diagnostics.some((item) => item.code === 'wordo.import.external_relationship_ignored'));
    assert.ok(inspection.diagnostics.some((item) => item.code === 'wordo.import.header_footer_preview_only'));
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('DOCX inspection rejects macro-enabled packages and extension mismatches', async () => {
  await assert.rejects(
    inspectWordPackage(await createSyntheticDocxFixture({ macro: true }), {
      filename: 'synthetic.docx',
      mediaType: DOCX_MEDIA_TYPE,
    }),
    (error) => error instanceof OfficePackageError
      && error.code === 'word_import_macro_format_unsupported',
  );
  const inspection = await inspectWordPackage(
    await createSyntheticDocxFixture({ features: false }),
    { filename: 'synthetic.bin', mediaType: 'application/octet-stream' },
  );
  assert.ok(inspection.diagnostics.some((item) => (
    item.code === 'wordo.import.mime_content_mismatch'
    && item.review_disposition === 'required'
  )));
});

test('Word preview creates no artefact, requires review and preserves byte-exact DOCX on commit', async (t) => {
  const stateDir = temporaryState(t);
  const artefactStore = new ArtefactStore({ stateDir, now: () => '2026-08-18T12:00:00.000Z' });
  const sourceStore = new OfficeSourceStore({ stateDir });
  const service = new WordImportService({
    artefactStore,
    sourceStore,
    now: () => '2026-08-18T12:00:00.000Z',
  });
  const bytes = await createSyntheticDocxFixture();
  const preview = await service.preview({ bytes, filename: 'synthetic.docx', mediaType: DOCX_MEDIA_TYPE });
  assert.equal(preview.status, 'review_required');
  assert.equal(artefactStore.list().length, 0);
  assert.throws(
    () => service.commit(preview.staging_id, {
      title: 'Imported DOCX',
      content: JSON.stringify(convertedEnvelope()),
    }),
    (error) => error instanceof OfficePackageError && error.code === 'word_import_review_required',
  );

  const acknowledged = preview.diagnostics
    .filter((item) => item.review_disposition === 'required')
    .map((item) => item.diagnostic_id);
  const committed = service.commit(preview.staging_id, {
    title: 'Imported DOCX',
    content: JSON.stringify(convertedEnvelope()),
    acknowledgedDiagnosticIds: acknowledged,
  });
  assert.equal(committed.record.type, 'kasumi.wordo');
  assert.equal(committed.record.source_files.length, 1);
  assert.equal(Buffer.compare(sourceStore.read(committed.source.source_id).bytes, bytes), 0);
  const stored = JSON.parse(committed.record.payload.content);
  assert.equal(stored.document.title, 'Imported DOCX');
  assert.equal(stored.document.metadata.originalFilename, 'synthetic.docx');
  assert.equal(stored.import_report.source_sha256, committed.source.sha256);
  assert.match(serializeArtefactContext(committed.record), /ORIGINAL SOURCE AVAILABLE/u);
  assert.match(serializeArtefactContext(committed.record), /Imported body/u);
  assert.equal(fs.existsSync(sourceStore.stagePaths(preview.staging_id).directory), false);
});

test('local Word import API previews, cancels and commits a DOCX exactly once', async (t) => {
  const fixture = await wordRouteFixture(t);
  const bytes = await createSyntheticDocxFixture({ features: false });
  const capabilities = await fetch(`${fixture.origin}/api/artefact-imports/word/capabilities`)
    .then((response) => response.json());
  assert.deepEqual(capabilities.accepted_formats, ['docx']);

  const previewFile = async (name) => {
    const body = new FormData();
    body.append('file', new Blob([bytes], { type: DOCX_MEDIA_TYPE }), name);
    const response = await fetch(`${fixture.origin}/api/artefact-imports/word/preview`, {
      method: 'POST',
      body,
    });
    assert.equal(response.status, 201);
    return response.json();
  };

  const cancelledPreview = await previewFile('cancelled.docx');
  const cancelled = await fetch(
    `${fixture.origin}/api/artefact-imports/word/${encodeURIComponent(cancelledPreview.preview.staging_id)}`,
    { method: 'DELETE' },
  );
  assert.equal(cancelled.status, 200);
  assert.equal(fixture.artefactStore.list().length, 0);

  const preview = await previewFile('committed.docx');
  const commitUrl = `${fixture.origin}/api/artefact-imports/word/${encodeURIComponent(preview.preview.staging_id)}/commit`;
  const committedResponse = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Committed Word document',
      content: JSON.stringify(convertedEnvelope()),
    }),
  });
  assert.equal(committedResponse.status, 201);
  const committed = await committedResponse.json();
  assert.equal(committed.artefact.type, 'kasumi.wordo');
  const source = committed.artefact.source_files[0];
  const sourceResponse = await fetch(
    `${fixture.origin}/api/artefacts/${encodeURIComponent(committed.artefact.artefact_id)}/sources/${encodeURIComponent(source.source_id)}`,
  );
  assert.equal(sourceResponse.status, 200);
  assert.equal(sourceResponse.headers.get('content-type'), DOCX_MEDIA_TYPE);
  assert.equal(Buffer.compare(Buffer.from(await sourceResponse.arrayBuffer()), bytes), 0);

  const secondCommit = await fetch(commitUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: JSON.stringify(convertedEnvelope()) }),
  });
  assert.equal(secondCommit.status, 404);
  assert.doesNotMatch(JSON.stringify(fixture.events), /SYNTHETIC-INERT/u);
});

test('Word import API rejects foreign origins before accepting an upload', async (t) => {
  const fixture = await wordRouteFixture(t);
  const response = await fetch(`${fixture.origin}/api/artefact-imports/word/capabilities`, {
    headers: { Origin: 'https://example.com' },
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error_code, 'artefact_origin_denied');
});

test('Word import implementation has no execution, subprocess or remote-resolution path', () => {
  const source = [
    'word_package_inspector.js',
    'word_import_service.js',
  ].map((name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8')).join('\n');
  assert.doesNotMatch(source, /\b(?:eval|Function)\s*\(/u);
  assert.doesNotMatch(source, /\b(?:exec|spawn|fork|execFile|fetch)\s*\(/u);
  assert.doesNotMatch(source, /node:(?:child_process|vm|http|https|net|tls)/u);
});
