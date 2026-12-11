import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';
import express from 'express';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
const repo = path.resolve(here, '../../../..');

let server;
let browser;
let origin;
let workdir;

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
const DOCUMENT = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly report</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Revenue </w:t></w:r><w:r><w:t>rises</w:t></w:r></w:p></w:body></w:document>';

async function docxBytes() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', ROOT_RELS);
  zip.file('word/document.xml', DOCUMENT);
  return Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
}

function xlsxBytes() {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Region', 'Revenue'], ['North', 120], ['South', 90]]), 'Summary');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Line', 'Amount'], ['Rent', 40]]), 'Detail');
  return Buffer.from(XLSX.write(book, { bookType: 'xlsx', type: 'array' }));
}

function slideXml(lines) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
    + lines.map((line) => '<a:p><a:r><a:t>' + line + '</a:t></a:r></a:p>').join('')
    + '</p:spTree></p:cSld></p:sld>';
}

async function pptxBytes() {
  const zip = new JSZip();
  zip.file('ppt/slides/slide1.xml', slideXml(['Launch plan', 'Owner: Yun']));
  zip.file('ppt/slides/slide2.xml', slideXml(['Numbers', 'Revenue up 12%']));
  return Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
}

before(async () => {
  workdir = await mkdtemp(path.join(tmpdir(), 'attachment-office-'));
  await build({
    entryPoints: [path.join(here, 'attachmentOfficePreview.fixture.jsx')],
    outdir: path.join(workdir, 'bundle'),
    bundle: true,
    splitting: true,
    format: 'esm',
    entryNames: 'entry',
    chunkNames: 'chunk-[hash]',
    jsx: 'automatic',
    loader: { '.jsx': 'jsx' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });
  await writeFile(path.join(workdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/chat-panel.css"><link rel="stylesheet" href="/bundle/entry.css"></head><body><div id="root"></div><script type="module" src="/bundle/entry.js"></script></body></html>');

  const app = express();
  app.use('/bundle', express.static(path.join(workdir, 'bundle')));
  // pdf.js worker, cmaps, fonts and wasm come from the pinned reader package.
  app.use('/fileshare-pdf-assets', express.static(path.join(pdfRoot, 'build')));
  app.use('/fileshare-pdf-assets', express.static(pdfRoot));
  app.get('/chat-panel.css', (_req, res) => res.sendFile(path.join(repo, 'src/design-system/patterns/chat-panel.css')));
  app.get('/files/:name', async (req, res) => {
    const name = req.params.name;
    if (name === 'report.docx') return res.type('application/octet-stream').send(await docxBytes());
    if (name === 'book.xlsx') return res.type('application/octet-stream').send(xlsxBytes());
    if (name === 'deck.pptx') return res.type('application/octet-stream').send(await pptxBytes());
    if (name === 'corrupt.docx') return res.type('application/octet-stream').send(Buffer.from('not a zip at all'));
    if (name === 'rows.csv') return res.type('text/csv').send('Region,Revenue\nSouth,90\nNorth,120\n');
    if (name === 'export') return res.type('text/csv').send('Region,Revenue\nSouth,90\nNorth,120\n');
    if (name === 'plain.xlsx') return res.type('application/octet-stream').send(Buffer.from('just prose, with a comma\n'));
    if (name === 'doc.pdf') return res.type('application/pdf').send(pdfBytes());
    if (name === 'corrupt.pdf') return res.type('application/pdf').send(Buffer.from('this is not a pdf body'));
    // Declared larger than the attachment ceiling: the viewer must refuse it
    // before downloading and keep the download view.
    if (name === 'huge.pdf') {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': '22020096' });
      res.end(pdfBytes());
      return;
    }
    return res.status(404).end();
  });
  app.use((_req, res) => res.sendFile(path.join(workdir, 'index.html')));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (workdir) await rm(workdir, { recursive: true, force: true });
});

async function open(params, viewport) {
  const page = await browser.newPage({ viewport });
  await page.goto(origin + '/?' + params);
  return page;
}

test('a docx renders its text inside a sandboxed frame', async () => {
  const page = await open('kind=docx&file=report.docx', { width: 1440, height: 900 });
  const frame = page.locator('iframe.attachment-office-doc');
  await expect(frame).toBeVisible({ timeout: 15000 });
  const handle = await frame.elementHandle();
  const content = await handle.contentFrame();
  expect(await content.textContent('body')).toContain('Quarterly report');
  await page.close();
});

test('a workbook keeps both sheets and switches on demand', async () => {
  const page = await open('kind=sheet&file=book.xlsx', { width: 1440, height: 900 });
  const tabs = page.locator('.attachment-office-tabs button');
  await expect(tabs).toHaveCount(2, { timeout: 15000 });
  await expect(page.locator('.attachment-office-table')).toContainText('Region');
  await expect(page.locator('.attachment-office-table')).toContainText('North');
  await tabs.nth(1).click();
  await expect(page.locator('.attachment-office-table')).toContainText('Rent');
  await page.close();
});

test('slides become ordered cards on a phone screen without sideways scroll', async () => {
  const page = await open('kind=slides&file=deck.pptx', { width: 390, height: 844 });
  const slides = page.locator('.attachment-office-slide');
  await expect(slides).toHaveCount(2, { timeout: 15000 });
  await expect(slides.first()).toContainText('Launch plan');
  await expect(page.locator('.attachment-office-slide-number').first()).toHaveText('1');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, 'the phone layout must not scroll sideways: ' + overflow);
  await page.close();
});

test('a corrupt document falls back instead of showing a blank stage', async () => {
  const page = await open('kind=docx&file=corrupt.docx', { width: 1440, height: 900 });
  await expect.poll(() => page.evaluate(() => window.__officeFallback === true), { timeout: 15000 }).toBe(true);
  await expect(page.locator('iframe.attachment-office-doc')).toHaveCount(0);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  assert.deepEqual(errors, []);
  await page.close();
});

test('the chat viewer routes a docx through the office chunk and keeps save controls', async () => {
  const page = await open('mode=viewer&file=report.docx', { width: 1440, height: 900 });
  await expect(page.locator('iframe.attachment-office-doc')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.msg-attachment-viewer-stage')).toHaveCount(1);
  await expect(page.locator('.msg-attachment-viewer-actions')).toBeVisible();
  await page.close();
});

test('the chat viewer falls back to the download view for a corrupt docx', async () => {
  const page = await open('mode=viewer&file=corrupt.docx', { width: 390, height: 844 });
  await expect(page.locator('.msg-attachment-viewer-stage')).toContainText(/shared or downloaded/i, { timeout: 15000 });
  await expect(page.locator('iframe.attachment-office-doc')).toHaveCount(0);
  await page.close();
});

// A minimal two-page PDF. Hand-built (xref included) so the paging path is
// exercised against a real file instead of a stub.
function pdfBytes() {
  const streams = ['BT /F1 16 Tf 20 60 Td (First page) Tj ET', 'BT /F1 16 Tf 20 60 Td (Second page) Tj ET'];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    `<< /Length ${streams[0].length} >>\nstream\n${streams[0]}\nendstream`,
    `<< /Length ${streams[1].length} >>\nstream\n${streams[1]}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const startxref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

test('a csv attachment renders as a table on a 390px phone', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(origin + '/?mode=viewer&file=rows.csv');
  await page.waitForSelector('table.attachment-office-table');
  const rows = await page.locator('table.attachment-office-table tr').count();
  assert.ok(rows >= 2, `the table has ${rows} rows`);
  assert.equal(await page.locator('table.attachment-office-table tr').first().locator('td').first().textContent(), 'Region');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `the 390px layout overflows by ${overflow}px`);
  await page.close();
});

test('a plain text file with an xlsx name falls back instead of faking a sheet', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(origin + '/?mode=viewer&file=plain.xlsx');
  await page.waitForFunction(() => /share(?:d)? or download|not be previewed/i.test(
    document.querySelector('.msg-attachment-viewer-stage')?.textContent || ''), null, { timeout: 15000 });
  assert.equal(await page.locator('table.attachment-office-table').count(), 0);
  const text = await page.locator('.msg-attachment-viewer-stage').innerText();
  assert.match(text, /share|download/i);
  await page.close();
});

test('a pdf attachment pages inside the viewer', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(origin + '/?mode=viewer&file=doc.pdf');
  await page.waitForSelector('section.fileshare-pdf nav.fileshare-preview-pages span', { timeout: 20000 });
  const label = page.locator('section.fileshare-pdf nav.fileshare-preview-pages span');
  assert.match(await label.textContent(), /1 \/ 2/);
  await page.locator('section.fileshare-pdf button[aria-label="Next page"]').click();
  await expect(label).toContainText('2 / 2', { timeout: 10000 });
  await page.close();
});

test('a pdf pages and carries its text layer styles on a phone screen', async () => {
  const page = await open('mode=viewer&file=doc.pdf', { width: 390, height: 844 });
  await page.waitForSelector('section.fileshare-pdf nav.fileshare-preview-pages span', { timeout: 20000 });
  const label = page.locator('section.fileshare-pdf nav.fileshare-preview-pages span');
  assert.match(await label.textContent(), /1 \/ 2/);
  // The pager and text-layer rules travel with the PDF component; without them
  // the spans sit in the document flow and paint black text over the page.
  const positioned = await page.evaluate(() => {
    const layer = document.querySelector('.fileshare-pdf-text-layer');
    if (!layer) return null;
    return {
      layer: getComputedStyle(layer).position,
      span: getComputedStyle(layer.querySelector('span') || layer).position,
      pager: getComputedStyle(document.querySelector('nav.fileshare-preview-pages')).display,
    };
  });
  assert.equal(positioned?.layer, 'absolute', 'the text layer is positioned');
  assert.equal(positioned?.span, 'absolute', 'text spans are positioned');
  assert.equal(positioned?.pager, 'flex', 'the pager keeps its layout');
  await page.locator('section.fileshare-pdf button[aria-label="Next page"]').click();
  await expect(label).toContainText('2 / 2', { timeout: 10000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `the 390px layout overflows by ${overflow}px`);
  await page.close();
});

test('a pdf over the ceiling falls back to the download view', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(origin + '/?mode=viewer&file=huge.pdf');
  await page.waitForFunction(
    () => /share(?:d)? or download|not be previewed/i.test(document.querySelector('.msg-attachment-viewer-stage')?.textContent || ''),
    null,
    { timeout: 20000 },
  );
  assert.equal(await page.locator('.msg-attachment-viewer-actions').count(), 1, 'the toolbar survives the refusal');
  assert.equal(await page.locator('section.fileshare-pdf').count(), 0, 'no page was rendered');
  assert.deepEqual(errors, []);
  await page.close();
});

test('a preview chunk that answers 503 keeps the toolbar and the download view', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  // Fail the chunk that carries the PDF preview, the way a mid-deploy asset
  // request does. The viewer must not unmount along with it.
  await page.route('**/bundle/chunk-*.js', async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (body.includes('attachmentViewerPreviousPage')) {
      await route.fulfill({ status: 503, body: 'unavailable' });
      return;
    }
    await route.fulfill({ response });
  });
  await page.goto(origin + '/?mode=viewer&file=doc.pdf');
  await page.waitForFunction(
    () => /share(?:d)? or download|not be previewed/i.test(document.querySelector('.msg-attachment-viewer-stage')?.textContent || ''),
    null,
    { timeout: 20000 },
  );
  assert.equal(await page.locator('.msg-attachment-viewer-actions').count(), 1, 'the toolbar survives the failed chunk');
  assert.deepEqual(errors, []);
  await page.close();
});

test('an attachment that only declares text/csv renders as a table', async () => {
  const page = await open('mode=viewer&file=export&mime=text/csv', { width: 390, height: 844 });
  await page.waitForSelector('table.attachment-office-table tr', { timeout: 20000 });
  assert.equal(await page.locator('table.attachment-office-table tr').first().locator('td').first().textContent(), 'Region');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `the 390px layout overflows by ${overflow}px`);
  await page.close();
});

test('a label update never drops a pdf that is already on screen', async () => {
  const page = await open('mode=viewer&kind=pdf&file=doc.pdf&relabel=1', { width: 390, height: 844 });
  await page.waitForSelector('.fileshare-pdf canvas', { timeout: 20000 });
  await page.evaluate(() => window.__relabel && window.__relabel());
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.fileshare-pdf canvas').count(), 1,
    'the drawn page must survive a label update');
  assert.equal(await page.getByText('This file can be shared or downloaded.').count(), 0,
    'a label update must not send the viewer back to the download view');
  await page.close();
});

test('a pdf that cannot be parsed falls back to the download view', async () => {
  const page = await open('mode=viewer&kind=pdf&file=corrupt.pdf', { width: 390, height: 844 });
  await expect(page.getByText('This file can be shared or downloaded.'))
    .toBeVisible({ timeout: 15000 });
  await page.close();
});
