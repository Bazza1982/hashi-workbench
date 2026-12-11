import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import express from 'express';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));

let browser;
let server;
let origin;
let workdir;

before(async () => {
  workdir = await mkdtemp(path.join(tmpdir(), 'fileshare-pdf-url-'));
  await build({
    entryPoints: [path.join(here, 'fileSharePdfUrl.fixture.jsx')],
    bundle: true,
    splitting: true,
    format: 'esm',
    outdir: path.join(workdir, 'bundle'),
    entryNames: 'entry',
    chunkNames: 'chunk-[hash]',
    jsx: 'automatic',
    loader: { '.jsx': 'jsx' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });
  await writeFile(
    path.join(workdir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/bundle/entry.css"></head><body><div id="root"></div><script type="module" src="/bundle/entry.js"></script></body></html>',
  );

  const app = express();
  app.use('/bundle', express.static(path.join(workdir, 'bundle')));
  // pdf.js worker, cmaps, fonts and wasm, laid out the way the vite plugin does.
  app.use('/fileshare-pdf-assets', express.static(path.join(pdfRoot, 'build')));
  app.use('/fileshare-pdf-assets', express.static(pdfRoot));
  app.get('/content/shared-report.pdf', (_req, res) => res.type('application/pdf').send(pdfBytes()));
  app.use((_req, res) => res.sendFile(path.join(workdir, 'index.html')));

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
  await rm(workdir, { recursive: true, force: true });
});

test('a url-only pdf renders its pages instead of crashing the viewer', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(origin + '/');

  // The regression threw before the request was made, so nothing was drawn.
  await page.waitForFunction(
    () => document.querySelector('.fileshare-pdf-page')?.hasAttribute('data-pdf-rendered'),
    null,
    { timeout: 20000 },
  );
  assert.equal(await page.locator('section.fileshare-pdf canvas').count(), 1, 'the first page is drawn from the url');
  assert.match(await page.locator('.fileshare-preview-pages').innerText(), /Page 1 \/ 2/, 'the pager knows both pages');

  await page.getByRole('button', { name: 'Next page' }).click();
  await page.waitForFunction(
    () => /Page 2 \/ 2/.test(document.querySelector('.fileshare-preview-pages')?.textContent || ''),
    null,
    { timeout: 20000 },
  );
  assert.deepEqual(errors, [], 'the viewer loaded without an uncaught error');
  await page.close();
});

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
