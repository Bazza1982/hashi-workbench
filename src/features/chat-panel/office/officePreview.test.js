import assert from 'node:assert/strict';
import test from 'node:test';

import JSZip from 'jszip';
import * as XLSX from 'xlsx';

import { attachmentOfficeKind, attachmentPreviewKind, isCsvAttachment } from '../attachmentViewerPolicy.js';
import { ATTACHMENT_OFFICE_MAX_BYTES, OfficePreviewError, fetchOfficeBytes } from './officeBytes.js';
import { docxToHtml } from './parseDocx.js';
import { csvToSheets, sheetToSheets } from './parseSheet.js';
import { slidesFromPptx } from './parseSlides.js';

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly report</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Revenue </w:t></w:r><w:r><w:t>rises</w:t></w:r></w:p>
</w:body></w:document>`;

function slideXml(lines) {
  const paragraphs = lines
    .map((line) => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${paragraphs}</p:spTree></p:cSld></p:sld>`;
}

async function buildDocx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', ROOT_RELS);
  zip.file('word/document.xml', DOCUMENT);
  return zip.generateAsync({ type: 'arraybuffer' });
}

function buildWorkbook() {
  const book = XLSX.utils.book_new();
  const summary = XLSX.utils.aoa_to_sheet([['Region', 'Revenue'], ['North', 120], ['South', 90]]);
  const detail = XLSX.utils.aoa_to_sheet([['Line', 'Amount'], ['Rent', 40]]);
  XLSX.utils.book_append_sheet(book, summary, 'Summary');
  XLSX.utils.book_append_sheet(book, detail, 'Detail');
  return XLSX.write(book, { bookType: 'xlsx', type: 'array' });
}

async function buildPptx() {
  const zip = new JSZip();
  zip.file('ppt/slides/slide1.xml', slideXml(['Launch plan', 'Q1 &amp; Q2', 'Owner: Yun']));
  zip.file('ppt/slides/slide10.xml', slideXml(['Last slide']));
  zip.file('ppt/slides/slide2.xml', slideXml(['Numbers', 'Revenue up 12%']));
  zip.file('ppt/slides/notesSlide1.xml', slideXml(['notes are not slides']));
  return zip.generateAsync({ type: 'arraybuffer' });
}

function bytesOf(arrayBuffer) {
  return Buffer.from(new Uint8Array(arrayBuffer));
}

test('office attachments get their own preview kind', () => {
  assert.equal(attachmentOfficeKind({ filename: 'report.docx' }), 'docx');
  assert.equal(attachmentPreviewKind({ filename: 'report.docx' }), 'docx');
  assert.equal(attachmentPreviewKind({ filename: 'book.XLSX' }), 'sheet');
  assert.equal(attachmentPreviewKind({ filename: 'legacy.xls' }), 'sheet');
  assert.equal(attachmentPreviewKind({ filename: 'deck.pptx' }), 'slides');
  assert.equal(
    attachmentPreviewKind({ mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
    'docx',
  );
});

test('office detection never steals an existing kind', () => {
  // A .csv is a table, not a <pre> of comma-separated text: the sheet viewer
  // renders the same rows and keeps the raw text out of the chat bubble.
  assert.equal(attachmentPreviewKind({ filename: 'rows.csv' }), 'sheet');
  assert.equal(attachmentPreviewKind({ mime_type: 'text/csv', filename: 'export' }), 'sheet');
  assert.equal(attachmentPreviewKind({ filename: 'sheet.pdf' }), 'pdf');
  assert.equal(attachmentPreviewKind({ mime_type: 'image/png', filename: 'shot.png' }), 'image');
  assert.equal(attachmentPreviewKind({ filename: 'notes.txt' }), 'text');
  assert.equal(attachmentPreviewKind({ filename: 'blob.exe' }), 'unsupported');
  assert.equal(attachmentOfficeKind({}), '');
});

test('a real docx becomes safe html', async () => {
  const buffer = await buildDocx();
  const result = await docxToHtml(buffer);
  assert.match(result.html, /Quarterly report/);
  assert.match(result.html, /Revenue rises/);
  assert.match(result.html, /<h1/);
  assert.equal(result.empty, false);
});

test('a workbook keeps every sheet in readable rows', () => {
  const sheets = sheetToSheets(buildWorkbook());
  assert.deepEqual(sheets.map((sheet) => sheet.name), ['Summary', 'Detail']);
  assert.deepEqual(sheets[0].rows[0], ['Region', 'Revenue']);
  assert.deepEqual(sheets[0].rows[2], ['South', '90']);
  assert.deepEqual(sheets[1].rows[1], ['Rent', '40']);
});

test('slides are unpacked in numeric order and decoded', async () => {
  const slides = await slidesFromPptx(await buildPptx());
  assert.deepEqual(slides.map((slide) => slide.number), [1, 2, 10]);
  assert.deepEqual(slides[0].lines, ['Launch plan', 'Q1 & Q2', 'Owner: Yun']);
  assert.deepEqual(slides[2].lines, ['Last slide']);
});

test('a corrupt document fails instead of rendering nothing', async () => {
  await assert.rejects(() => slidesFromPptx(new ArrayBuffer(64)), /Error|end of data|Corrupted/i);
  await assert.rejects(() => docxToHtml(new ArrayBuffer(64)));
});

test('fetch refuses an oversized file before and after download', async () => {
  const huge = { ok: true, headers: { get: () => String(ATTACHMENT_OFFICE_MAX_BYTES + 1) }, arrayBuffer: async () => new ArrayBuffer(8) };
  await assert.rejects(() => fetchOfficeBytes('/x', { fetchImpl: async () => huge }),
    (error) => error instanceof OfficePreviewError && error.code === 'office_too_large');

  const bigBody = { ok: true, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(ATTACHMENT_OFFICE_MAX_BYTES + 2) };
  await assert.rejects(() => fetchOfficeBytes('/x', { fetchImpl: async () => bigBody }),
    (error) => error.code === 'office_too_large');
});

test('fetch reports an unreadable document instead of throwing raw errors', async () => {
  await assert.rejects(() => fetchOfficeBytes('/x', { fetchImpl: async () => ({ ok: false, status: 404 }) }),
    (error) => error.code === 'office_fetch_failed');
  await assert.rejects(() => fetchOfficeBytes('/x', { fetchImpl: async () => { throw new Error('boom'); } }),
    (error) => error.code === 'office_fetch_failed');
  await assert.rejects(() => fetchOfficeBytes('/x', { fetchImpl: async () => ({ ok: true, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) }) }),
    (error) => error.code === 'office_fetch_failed');
});

test('a small document is fetched with a declared length', async () => {
  const payload = new Uint8Array([1, 2, 3, 4]).buffer;
  const seen = [];
  const buffer = await fetchOfficeBytes('/api/x', {
    fetchImpl: async (url, init) => {
      seen.push({ url, credentials: init && init.credentials });
      return { ok: true, headers: { get: () => '4' }, arrayBuffer: async () => payload };
    },
  });
  assert.equal(buffer.byteLength, 4);
  assert.deepEqual(seen, [{ url: '/api/x', credentials: 'same-origin' }]);
});

test('the ceiling is the documented twenty megabytes', () => {
  assert.equal(ATTACHMENT_OFFICE_MAX_BYTES, 20 * 1024 * 1024);
});

void bytesOf;

test('a plain text file named .xlsx is refused instead of shown as a sheet', () => {
  const bytes = Buffer.from('this is not a workbook\njust prose, with a comma\n', 'utf8');
  assert.throws(() => sheetToSheets(bytes), (error) => error.code === 'office_parse_failed');
});

test('a zip without a workbook part is refused', async () => {
  const zip = new JSZip();
  zip.file('hello.txt', 'not a workbook');
  const bytes = Buffer.from(new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' })));
  assert.throws(() => sheetToSheets(bytes), (error) => error.code === 'office_parse_failed');
});

test('a csv becomes a table and quoted fields survive', () => {
  const csv = Buffer.from('Region,Note\n"South, coastal","say ""hi"""\n', 'utf8');
  const sheets = csvToSheets(csv);
  assert.deepEqual(sheets[0].rows[0], ['Region', 'Note']);
  assert.deepEqual(sheets[0].rows[1], ['South, coastal', 'say "hi"']);
});

test('csv text is only a sheet when the attachment declares it', () => {
  const csv = Buffer.from('a,b\n1,2\n', 'utf8');
  assert.deepEqual(sheetToSheets(csv, { csv: true })[0].rows, [['a', 'b'], ['1', '2']]);
  assert.throws(() => sheetToSheets(csv), (error) => error.code === 'office_parse_failed');
});

test('the read stops at the ceiling and cancels the body', async () => {
  const chunks = [];
  for (let index = 0; index < 8; index += 1) chunks.push(new Uint8Array(8).fill(index + 1));
  let delivered = 0;
  let cancelled = '';
  const body = new ReadableStream({
    pull(controller) {
      if (delivered >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[delivered]);
      delivered += 1;
    },
    cancel(reason) {
      cancelled = String(reason || '');
    },
  });
  const response = { ok: true, headers: { get: () => null }, body };
  await assert.rejects(
    fetchOfficeBytes('/big', { fetchImpl: async () => response, limit: 24 }),
    (error) => error.code === 'office_too_large',
  );
  assert.equal(cancelled, 'office_too_large');
  assert.ok(delivered < chunks.length, `the body kept streaming after the ceiling (${delivered} chunks)`);
});

test('an aborted read is reported as aborted, not as a failure', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    fetchOfficeBytes('/x', {
      fetchImpl: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); },
      signal: controller.signal,
    }),
    (error) => error.code === 'office_aborted',
  );
});

test('slides follow the deck order, not the file names', async () => {
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>`);
  zip.file('ppt/slides/slide1.xml', slideXml(['Opened first in the deck']));
  zip.file('ppt/slides/slide2.xml', slideXml(['Cover slide']));
  const bytes = await zip.generateAsync({ type: 'arraybuffer' });
  const slides = await slidesFromPptx(bytes);
  assert.deepEqual(slides.map((slide) => slide.lines[0]), ['Cover slide', 'Opened first in the deck']);
});

test('a separator inside quotes is data, not structure', () => {
  const buffer = new TextEncoder().encode('Account;"Name, City"\n1001;"Ada, London"\n').buffer;
  const sheets = sheetToSheets(buffer, { csv: true });
  assert.deepEqual(sheets[0].rows[0], ['Account', 'Name, City']);
  assert.deepEqual(sheets[0].rows[1], ['1001', 'Ada, London']);
});

test('an attachment that only declares text/csv still previews as a sheet', () => {
  assert.equal(attachmentPreviewKind({ mime_type: 'text/csv', filename: 'export' }), 'sheet');
  assert.equal(isCsvAttachment({ mime_type: 'text/csv', filename: 'export' }), true);
  assert.equal(isCsvAttachment({ mime_type: 'application/csv', filename: 'export' }), true);
  assert.equal(isCsvAttachment({ mime_type: 'application/octet-stream', filename: 'Export.CSV' }), true);
  assert.equal(isCsvAttachment({ mime_type: 'application/octet-stream', filename: 'export.bin' }), false);
  assert.equal(sheetToSheets(new TextEncoder().encode('a;b\n1;2\n').buffer, { csv: true })[0].rows[1][1], '2');
});

test('a deck renders only the slides it lists, numbered in deck order', async () => {
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>`);
  zip.file('ppt/slides/slide1.xml', slideXml(['Opened first in the deck']));
  zip.file('ppt/slides/slide2.xml', slideXml(['Cover slide']));
  // A leftover part that the deck never lists must not be rendered.
  zip.file('ppt/slides/slide3.xml', slideXml(['Leftover part']));
  const slides = await slidesFromPptx(await zip.generateAsync({ type: 'arraybuffer' }));
  assert.deepEqual(slides.map((slide) => slide.lines[0]), ['Cover slide', 'Opened first in the deck']);
  assert.deepEqual(slides.map((slide) => slide.number), [1, 2]);
});

test('a quoted field that spans lines still identifies the separator', () => {
  const text = '"Account\nID";Amount\n"a; b";10\n';
  const buffer = new TextEncoder().encode(text).buffer;
  const sheets = sheetToSheets(buffer, { csv: true });
  assert.equal(sheets[0].rows[0].length, 2);
  assert.equal(sheets[0].rows[0][1].trim(), 'Amount');
  assert.deepEqual(sheets[0].rows[1], ['a; b', '10']);
});

test('a deck that spells its namespaces with other prefixes keeps its own list', async () => {
  const zip = new JSZip();
  // Same namespace URIs, different prefixes, declared on the root element.
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<deck:presentation xmlns:deck="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><deck:sldIdLst><deck:sldId id="257" rel:id="rId2"/><deck:sldId id="256" rel:id="rId1"/></deck:sldIdLst></deck:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>`);
  zip.file('ppt/slides/slide1.xml', slideXml(['Opened first in the deck']));
  zip.file('ppt/slides/slide2.xml', slideXml(['Cover slide']));
  zip.file('ppt/slides/slide3.xml', slideXml(['Leftover part']));
  const slides = await slidesFromPptx(await zip.generateAsync({ type: 'arraybuffer' }));
  assert.deepEqual(slides.map((slide) => slide.lines[0]), ['Cover slide', 'Opened first in the deck']);
  assert.deepEqual(slides.map((slide) => slide.number), [1, 2]);
});
