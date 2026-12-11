import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';
import { FileLibraryStore } from '../../../server/fileshare_library_store.js';
import { installFileLibraryRoutes, libraryFilters } from '../../../server/fileshare_library_routes.js';

let browser, server, address, root, store;
const held = { promise: null };
let active = 'lab';

const stream = text => Readable.from([Buffer.from(text)]);
const origin = (connection, filename) => ({
  instance_id: 'HASHI-' + connection, connection_id: connection, agent_id: 'alice',
  agent_identity: 'alice-' + connection, agent_name: 'Alice', session_id: 'session-' + connection,
  message_id: 'message-' + connection, attachment_id: 'attachment-' + connection,
  direction: 'received', timestamp: '2026-12-01T00:00:00Z', filename, text: 'Source ' + filename,
});
const registry = {
  active: () => (active ? { id: active } : null),
  list: () => [{ id: 'lab', display_name: 'LAB', enabled: true }, { id: 'hashi4', display_name: 'HASHI4', enabled: true }],
  get: id => ({ id, enabled: true, display_name: id.toUpperCase(), remote_url: 'http://' + id + '.invalid' }),
};

let failNext = false;

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-library-scope-ui-'));
  store = new FileLibraryStore({ root });
  await store.retain(origin('lab', 'lab-note.txt'), stream('bytes kept for LAB'));
  await store.retain(origin('hashi4', 'hashi4-note.txt'), stream('bytes kept for HASHI4'));
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./fileLibrary.fixture.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n');
  const app = express();
  // Hold exactly one library read, so a stale answer can be released after the switch.
  app.use('/api/fileshare', (req, res, next) => {
    const wait = held.promise;
    if (wait && req.path === '/') { held.promise = null; wait.then(() => next()); return; }
    // One forced failure of the root read, so a switch can be seen failing.
    if (failNext && req.path === '/') { failNext = false; res.status(503).json({ ok: false, error: 'fileshare_unavailable' }); return; }
    next();
  });
  // The list route the page actually calls, shaped like the real /api/fileshare root.
  app.get('/api/fileshare', (req, res) => res.json({
    ok: true, library_version: 1, ...store.query(libraryFilters(req.query, registry)),
    uploads: [], connections: [{ id: 'lab', name: 'LAB', enabled: true, active: active === 'lab' }, { id: 'hashi4', name: 'HASHI4', enabled: true, active: active === 'hashi4' }],
  }));
  installFileLibraryRoutes(app, {
    store, registry, gateway: null, collector: null, sourceContext: null, requireHost: () => null,
    errorResponse: (res, error) => res.status(error?.status || 500).json({ ok: false, error: error?.code || error?.message }),
  });
  // The select-all reads this route: answer it from the same store the list uses.
  app.get('/api/fileshare/library', (req, res) => {
    const state = store.query(libraryFilters(req.query, registry));
    res.json({ ok: true, files: state.files, next_offset: null, total: state.total });
  });
  app.get('/bundle.js', (_req, res) => res.type('js').send(js));
  app.get('/bundle.css', (_req, res) => res.type('css').send(css));
  app.get('*', (_req, res) => res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{height:100%;margin:0}body{font-family:system-ui}button,input,select{font:inherit}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>'));
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  address = 'http://127.0.0.1:' + server.address().port;
  const engine = process.env.HASHI_WORKBENCH_LIBRARY_TEST_BROWSER === 'webkit' ? webkit : chromium;
  browser = await engine.launch();
});

after(async () => {
  await browser?.close();
  await new Promise(resolve => (server ? server.close(resolve) : resolve()));
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test('switching the instance reloads the open library at once and drops the stale answer', async t => {
  active = 'lab';
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  t.after(async () => { assert.deepEqual(errors, []); await page.close(); });
  page.setDefaultTimeout(12000);
  await page.goto(address + '/?scope=1&connection=lab');
  await page.locator('.file-library-results').waitFor();
  await page.getByText('lab-note.txt', { exact: true }).first().waitFor();
  assert.equal(await page.getByText('hashi4-note.txt', { exact: true }).count(), 0, 'only the active instance is listed');

  // Hold the next read: it is sampled while LAB is active and can only land after the switch.
  let release;
  held.promise = new Promise(resolve => { release = resolve; });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await new Promise(resolve => setTimeout(resolve, 200));

  // The poll is ten seconds away, so anything on screen now came from the switch itself.
  active = 'hashi4';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('workbench-test:connection', { detail: 'hashi4' })));
  await page.getByText('hashi4-note.txt', { exact: true }).first().waitFor({ timeout: 5000 });

  // Release the read sampled before the switch: it must not repaint the list.
  release();
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await page.getByText('lab-note.txt', { exact: true }).count(), 0, 'the pre-switch answer never repaints the list');
  assert.equal(await page.getByText('hashi4-note.txt', { exact: true }).count(), 1, 'the new instance stays on screen');
});

test('a switch drops the selection that belonged to the instance it left', async t => {
  active = 'lab';
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  t.after(async () => { assert.deepEqual(errors, []); await page.close(); });
  page.setDefaultTimeout(12000);
  const batches = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/api/fileshare/library/batch')) batches.push(request.postData() || '');
  });
  await page.goto(address + '/?scope=1&connection=lab');
  await page.getByText('lab-note.txt', { exact: true }).first().waitFor();
  await page.getByRole('checkbox', { name: 'Select: lab-note.txt' }).check();
  await page.getByText('1 selected', { exact: true }).waitFor();

  active = 'hashi4';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('workbench-test:connection', { detail: 'hashi4' })));
  await page.getByText('hashi4-note.txt', { exact: true }).first().waitFor({ timeout: 5000 });
  assert.equal(await page.getByText('1 selected', { exact: true }).count(), 0, 'the batch bar forgets the files of the instance we left');

  await page.getByRole('checkbox', { name: 'Select: hashi4-note.txt' }).check();
  await page.getByRole('button', { name: 'Favorite', exact: true }).click();
  await page.waitForTimeout(500);
  const allowed = new Set(store.query(libraryFilters({}, registry)).files.map(row => row.file_id));
  assert.ok(batches.length >= 1, 'the batch favourite reached the route');
  for (const body of batches) {
    const ids = (JSON.parse(body).items || []).map(item => item.id);
    assert.ok(ids.length, 'the batch carries the rows it was asked to change');
    for (const id of ids) assert.ok(allowed.has(id), 'the batch only carries ids of the instance on screen');
  }
});

test('switching from a later page reloads the first page of the new instance', async t => {
  active = 'lab';
  for (let index = 0; index < 61; index += 1) {
    await store.retain({ ...origin('lab', 'lab-bulk-' + index + '.txt'), attachment_id: 'attachment-bulk-' + index, message_id: 'message-bulk-' + index }, stream('bulk ' + index));
  }
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  t.after(async () => { assert.deepEqual(errors, []); await page.close(); });
  page.setDefaultTimeout(12000);
  const reads = [];
  page.on('request', request => {
    const url = request.url();
    if (/\/api\/fileshare(\?|$)/.test(url)) reads.push(url);
  });
  await page.goto(address + '/?scope=1&connection=lab');
  await page.getByText('lab-note.txt', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await page.getByText('2 / 2', { exact: true }).waitFor();

  reads.length = 0;
  active = 'hashi4';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('workbench-test:connection', { detail: 'hashi4' })));
  await page.getByText('hashi4-note.txt', { exact: true }).first().waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.file-library-pagination').count(), 0, 'a single-file instance has no later page to be stuck on');
  assert.ok(reads.length >= 1, 'the switch issued a read of the new instance');
  for (const url of reads) {
    const offset = Number(new URL(url).searchParams.get('offset') || 0);
    assert.equal(offset, 0, 'the switch asks for the first page instead of the old offset: ' + url);
  }
});

test('a delivery dialog opened on the instance we leave cannot ship its files', async t => {
  active = 'lab';
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  t.after(async () => { assert.deepEqual(errors, []); await page.close(); });
  page.setDefaultTimeout(12000);
  await page.goto(address + '/?scope=1&connection=lab');
  await page.getByText('lab-note.txt', { exact: true }).first().waitFor();
  await page.getByRole('checkbox', { name: 'Select: lab-note.txt' }).check();
  await page.getByText('1 selected', { exact: true }).waitFor();
  await page.locator('.fileshare-selection-bar').getByRole('button', { name: 'Send to agent' }).click();
  await page.locator('dialog[open]').waitFor();

  active = 'hashi4';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('workbench-test:connection', { detail: 'hashi4' })));
  await page.getByText('hashi4-note.txt', { exact: true }).first().waitFor({ timeout: 5000 });

  assert.equal(await page.locator('dialog[open]').count(), 0, 'the delivery dialog of the instance we left is closed');
  assert.deepEqual(await page.evaluate(() => window.libraryTest.drafts), [], 'nothing is sent with the ids of the instance we left');
});

test('a select-all answered after the switch cannot repaint the old selection', async t => {
  active = 'lab';
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  t.after(async () => { assert.deepEqual(errors, []); await page.close(); });
  page.setDefaultTimeout(12000);
  await page.goto(address + '/?scope=1&connection=lab');
  await page.getByText('lab-note.txt', { exact: true }).first().waitFor();

  // Answer the select-all against LAB at once, then hold the response at the edge
  // so the page only receives it after the switch to HASHI4.
  let release;
  const heldAnswer = new Promise(resolve => { release = resolve; });
  let sampled = 0;
  await page.route('**/api/fileshare/library**', async route => {
    const response = await route.fetch();
    const body = await response.text();
    sampled += 1;
    await heldAnswer;
    await route.fulfill({ response, body });
  });
  await page.getByRole('checkbox', { name: 'Select this page', exact: true }).click();
  await page.getByRole('button', { name: 'Select all matching files' }).click();
  for (let i = 0; i < 100 && sampled === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(sampled, 1, 'the select-all was answered against the instance we are leaving');

  active = 'hashi4';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('workbench-test:connection', { detail: 'hashi4' })));
  await page.getByText('hashi4-note.txt', { exact: true }).first().waitFor({ timeout: 5000 });
  release();
  await page.waitForTimeout(800);

  assert.equal(await page.getByText('1 selected', { exact: true }).count(), 0, 'the stale select-all answer is discarded');
  assert.equal(await page.locator('.fileshare-selection-bar').count(), 0, 'the batch bar of the instance we left stays gone');
});

test('a slow answer for the new instance leaves nothing of the old list to act on', async t => {
  active = 'lab';
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  t.after(async () => { assert.deepEqual(errors, []); await page.close(); });
  page.setDefaultTimeout(12000);
  const batches = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/api/fileshare/library/batch')) batches.push(request.postData() || '');
  });
  await page.goto(address + '/?scope=1&connection=lab');
  await page.getByText('lab-note.txt', { exact: true }).first().waitFor();

  // Hold the read the switch starts: while it is in flight nothing of LAB may stay clickable.
  let release;
  held.promise = new Promise(resolve => { release = resolve; });
  active = 'hashi4';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('workbench-test:connection', { detail: 'hashi4' })));
  await new Promise(resolve => setTimeout(resolve, 400));

  assert.equal(await page.getByRole('checkbox', { name: 'Select: lab-note.txt' }).count(), 0,
    'the rows of the instance we left are gone before the new answer lands');
  assert.equal(await page.getByText('lab-note.txt', { exact: true }).count(), 0,
    'the old file is not on screen while the new instance is loading');
  assert.equal(await page.locator('.fileshare-selection-bar').count(), 0, 'no batch bar can act on the old rows');

  release();
  await page.getByText('hashi4-note.txt', { exact: true }).first().waitFor({ timeout: 8000 });
  await page.getByRole('checkbox', { name: 'Select: hashi4-note.txt' }).check();
  await page.getByText('1 selected', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Favorite', exact: true }).click();
  await page.waitForTimeout(500);
  assert.ok(batches.length >= 1, 'the batch favourite reached the route');
  const allowed = new Set(store.query(libraryFilters({}, registry)).files.filter(row => row.name === 'hashi4-note.txt').map(row => row.file_id));
  for (const body of batches) {
    for (const id of (JSON.parse(body).items || []).map(item => item.id)) {
      assert.ok(allowed.has(id), 'the batch only carries ids of the instance on screen');
    }
  }
});

test('a failing answer for the new instance leaves no old rows to act on', async t => {
  active = 'lab';
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  t.after(async () => { assert.deepEqual(errors, []); await page.close(); });
  page.setDefaultTimeout(12000);
  await page.goto(address + '/?scope=1&connection=lab');
  await page.getByText('lab-note.txt', { exact: true }).first().waitFor();

  failNext = true;
  active = 'hashi4';
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('workbench-test:connection', { detail: 'hashi4' })));
  await page.getByTestId('fileshare-sync-error').waitFor({ timeout: 8000 });

  assert.equal(await page.getByRole('checkbox', { name: 'Select: lab-note.txt' }).count(), 0,
    'a failed read for the new instance never leaves the old rows operable');
  assert.equal(await page.getByText('lab-note.txt', { exact: true }).count(), 0, 'the old file is not on screen');
  assert.equal(await page.getByText('hashi4-note.txt', { exact: true }).count(), 0, 'and nothing of the new one is invented');
  assert.equal(await page.locator('.fileshare-selection-bar').count(), 0, 'no batch bar to act on anything');
});
