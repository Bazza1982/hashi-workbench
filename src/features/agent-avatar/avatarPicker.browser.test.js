import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import express from 'express';
import sharp from 'sharp';
import { chromium } from '@playwright/test';

import { AgentAvatarStore } from '../../../server/agent_avatar_store.js';
import { createAgentAvatarRouter, createUserAvatarAssetRouter } from '../../../server/agent_avatar_routes.js';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CONNECTION = { id: 'connection-a', enabled: true, remote_url: 'https://workbench.example' };

let browser;
let server;
let surface;

async function imageBytes() {
  return sharp({ create: { width: 120, height: 120, channels: 3, background: { r: 40, g: 120, b: 90 } } })
    .webp()
    .toBuffer();
}

before(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./avatarPicker.fixture.jsx', import.meta.url))],
    bundle: true,
    write: false,
    outdir: 'bundle',
    format: 'esm',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css')).text;

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-picker-browser-'));
  const store = new AgentAvatarStore({ stateDir });
  const app = express();
  app.use(express.json({ limit: '64mb' }));
  app.use('/api', createAgentAvatarRouter({
    store,
    getConnection: () => CONNECTION,
    getInstanceIdentity: () => 'HASHI3',
    debugLog: { record: () => {} },
  }));
  app.use('/api/user-avatars', createUserAvatarAssetRouter({ store }));
  app.use('/avatars', express.static(path.join(ROOT, 'public', 'avatars')));
  app.get('/bundle.js', (_req, res) => { res.setHeader('content-type', 'text/javascript'); res.end(js); });
  app.get('/bundle.css', (_req, res) => { res.setHeader('content-type', 'text/css'); res.end(css); });
  app.get('/', (_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<link rel="stylesheet" href="/bundle.css"><div id="root"></div>' +
      '<script type="module" src="/bundle.js"></script>');
  });
  server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  surface = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

test('the picker offers three bundled packs, no overflow, and working custom packs', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  page.on('dialog', (dialog) => dialog.accept('Studio'));
  await page.goto(surface + '/');
  await page.locator('.avatar-picker-surface').waitFor();

  const tabs = page.locator('.avatar-pack-tabs > button');
  await tabs.first().waitFor();
  assert.equal(await tabs.count(), 3, 'a fresh install shows exactly the three bundled packs');
  const labels = await tabs.allTextContents();
  assert.deepEqual(labels.map((label) => label.trim()), ['Robots', 'Future women', 'Future men']);

  const overflow = await page.evaluate(() => {
    const panel = document.querySelector('.avatar-picker-surface');
    return { panel: panel.scrollWidth - panel.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  assert.ok(overflow.panel <= 1 && overflow.page <= 1, `no horizontal overflow: ${JSON.stringify(overflow)}`);

  const image = await imageBytes();
  const inputs = page.locator('.avatar-pack-tools input[type="file"]');
  await inputs.first().setInputFiles({ name: 'one.webp', mimeType: 'image/webp', buffer: image });

  const studioTab = page.locator('.avatar-pack-tabs > button', { hasText: 'Studio' });
  await studioTab.waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('.avatar-option').length === 1);
  assert.equal(await page.locator('.avatar-option-delete').count(), 1, 'a user pack offers per-image removal');

  await inputs.nth(1).setInputFiles([
    { name: 'two.webp', mimeType: 'image/webp', buffer: image },
    { name: 'three.webp', mimeType: 'image/webp', buffer: image },
  ]);
  await page.waitForFunction(() => document.querySelectorAll('.avatar-option').length === 3);

  await page.locator('.avatar-option-delete').first().click();
  await page.waitForFunction(() => document.querySelectorAll('.avatar-option').length === 2);

  await page.locator('.avatar-pack-delete').click();
  await page.waitForFunction(() => document.querySelectorAll('.avatar-pack-tabs > button').length === 3);
  const remaining = page.locator('.avatar-pack-tabs > button');
  await remaining.first().waitFor();
  assert.equal(await remaining.count(), 3, 'deleting the user pack returns to the three bundled packs');

  await page.close();
});

test('a tap on a custom avatar selects it and never deletes it', async () => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.on('dialog', (dialog) => dialog.accept('Tap Pack'));
  await page.goto(surface + '/');
  await page.locator('.avatar-picker-surface').waitFor();

  const image = await imageBytes();
  const inputs = page.locator('.avatar-pack-tools input[type=file]');
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/avatar-packs/packs',
    ),
    inputs.first().setInputFiles([
      { name: 'one.webp', mimeType: 'image/webp', buffer: image },
      { name: 'two.webp', mimeType: 'image/webp', buffer: image },
    ]),
  ]);
  const pack = (await created.json()).pack;
  await page.locator('.avatar-pack-tabs > button', { hasText: 'Tap Pack' }).waitFor({ timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelectorAll('.avatar-option').length === 2,
    null,
    { polling: 100, timeout: 15000 },
  );

  const hit = await page.evaluate(() => {
    const cell = document.querySelector('.avatar-option');
    const box = cell.getBoundingClientRect();
    const remove = cell.querySelector('.avatar-option-delete').getBoundingClientRect();
    const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { cell: box.width, remove: remove.width, centre: String((at && at.className) || '') };
  });
  assert.ok(hit.remove <= 24, 'the remove control keeps a corner-sized hit area: ' + JSON.stringify(hit));
  assert.ok(hit.remove < hit.cell - 20, 'the remove control must not span the cell: ' + JSON.stringify(hit));
  assert.ok(
    !hit.centre.includes('avatar-option-delete'),
    'the avatar centre belongs to the select button: ' + JSON.stringify(hit),
  );

  const writes = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/agents/') || url.pathname.startsWith('/api/avatar-packs/')) {
      writes.push(request.method() + ' ' + url.pathname);
    }
  });

  const centre = await page.evaluate(() => {
    const box = document.querySelector('.avatar-option').getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await Promise.all([
    page.waitForRequest(
      (request) => request.method() === 'POST'
        && new URL(request.url()).pathname.endsWith('/avatar/system'),
      { timeout: 10000 },
    ),
    page.mouse.click(centre.x, centre.y),
  ]);
  await page.waitForTimeout(300);

  assert.ok(
    writes.some((call) => call.startsWith('POST') && call.endsWith('/avatar/system')),
    'tapping the picture saves that avatar: ' + JSON.stringify(writes),
  );
  assert.ok(
    !writes.some((call) => call.startsWith('DELETE')),
    'tapping the picture must not delete it: ' + JSON.stringify(writes),
  );

  const removed = await page.request.delete(surface + '/api/avatar-packs/packs/' + encodeURIComponent(pack.id));
  assert.equal(removed.status(), 200, 'the fixture pack is removed again');
  await page.close();
});

test('a batch that partly fails still shows what was saved', async () => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.on('dialog', (dialog) => dialog.accept('Batch Pack'));
  await page.goto(surface + '/');
  await page.locator('.avatar-picker-surface').waitFor();

  const image = await imageBytes();
  const inputs = page.locator('.avatar-pack-tools input[type=file]');
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/avatar-packs/packs',
    ),
    inputs.first().setInputFiles({ name: 'one.webp', mimeType: 'image/webp', buffer: image }),
  ]);
  const pack = (await created.json()).pack;
  await page.locator('.avatar-pack-tabs > button', { hasText: 'Batch Pack' }).waitFor({ timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelectorAll('.avatar-option').length === 1,
    null,
    { polling: 100, timeout: 15000 },
  );

  await inputs.nth(1).setInputFiles([
    { name: 'two.webp', mimeType: 'image/webp', buffer: image },
    { name: 'broken.webp', mimeType: 'image/webp', buffer: Buffer.from('not an image') },
  ]);

  await page.waitForFunction(
    () => !!document.querySelector('.avatar-picker-error')
      && document.querySelectorAll('.avatar-option').length === 2,
    null,
    { polling: 100, timeout: 20000 },
  );
  const observed = await page.evaluate(() => {
    const node = document.querySelector('.avatar-picker-error');
    return {
      options: document.querySelectorAll('.avatar-option').length,
      notice: node ? node.textContent : '',
    };
  });
  assert.equal(observed.options, 2, 'the picker shows the image the batch did save: ' + JSON.stringify(observed));
  assert.match(
    observed.notice,
    /Saved 1 image/,
    'the notice reports what the batch actually saved: ' + JSON.stringify(observed),
  );

  const removed = await page.request.delete(surface + '/api/avatar-packs/packs/' + encodeURIComponent(pack.id));
  assert.equal(removed.status(), 200, 'the fixture pack is removed again');
  await page.close();
});
test('a successful retry clears the previous batch notice', async () => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.on('dialog', (dialog) => dialog.accept('Retry Pack'));
  await page.goto(surface + '/');
  await page.locator('.avatar-picker-surface').waitFor();

  const image = await imageBytes();
  const inputs = page.locator('.avatar-pack-tools input[type=file]');
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/avatar-packs/packs',
    ),
    inputs.first().setInputFiles({ name: 'one.webp', mimeType: 'image/webp', buffer: image }),
  ]);
  const pack = (await created.json()).pack;
  await page.locator('.avatar-pack-tabs > button', { hasText: 'Retry Pack' }).waitFor({ timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelectorAll('.avatar-option').length === 1,
    null,
    { polling: 100, timeout: 15000 },
  );

  await inputs.nth(1).setInputFiles([
    { name: 'two.webp', mimeType: 'image/webp', buffer: image },
    { name: 'broken.webp', mimeType: 'image/webp', buffer: Buffer.from('not an image') },
  ]);
  await page.waitForFunction(
    () => !!document.querySelector('.avatar-picker-error')
      && document.querySelectorAll('.avatar-option').length === 2,
    null,
    { polling: 100, timeout: 20000 },
  );

  await inputs.nth(1).setInputFiles({ name: 'three.webp', mimeType: 'image/webp', buffer: image });
  await page.waitForFunction(
    () => document.querySelectorAll('.avatar-option').length === 3
      && !document.querySelector('.avatar-picker-error'),
    null,
    { polling: 100, timeout: 20000 },
  );
  const observed = await page.evaluate(() => ({
    options: document.querySelectorAll('.avatar-option').length,
    notice: document.querySelector('.avatar-picker-error')?.textContent || '',
  }));
  assert.equal(observed.options, 3, 'the retried image is saved: ' + JSON.stringify(observed));
  assert.equal(observed.notice, '', 'the previous batch notice is cleared: ' + JSON.stringify(observed));

  const removed = await page.request.delete(surface + '/api/avatar-packs/packs/' + encodeURIComponent(pack.id));
  assert.equal(removed.status(), 200, 'the fixture pack is removed again');
  await page.close();
});
test('a lost reply still reports what the catalogue holds', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.on('dialog', (dialog) => dialog.accept('Lost Reply Pack'));
  await page.goto(surface + '/');
  await page.locator('.avatar-picker-surface').waitFor();

  const image = await imageBytes();
  const inputs = page.locator('.avatar-pack-tools input[type=file]');
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/avatar-packs/packs',
    ),
    inputs.first().setInputFiles({ name: 'one.webp', mimeType: 'image/webp', buffer: image }),
  ]);
  const pack = (await created.json()).pack;
  await page.locator('.avatar-pack-tabs > button', { hasText: 'Lost Reply Pack' }).waitFor({ timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelectorAll('.avatar-option').length === 1,
    null,
    { polling: 100, timeout: 15000 },
  );

  let appends = 0;
  await page.route('**/api/avatar-packs/**/avatars', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    appends += 1;
    if (appends === 2) {
      await route.fetch();
      await route.abort('failed');
      return;
    }
    await route.continue();
  });

  await inputs.nth(1).setInputFiles([
    { name: 'two.webp', mimeType: 'image/webp', buffer: image },
    { name: 'three.webp', mimeType: 'image/webp', buffer: image },
  ]);

  await page.waitForFunction(
    () => document.querySelectorAll('.avatar-option').length === 3,
    null,
    { polling: 100, timeout: 20000 },
  );
  const observed = await page.evaluate(() => {
    const node = document.querySelector('.avatar-picker-error');
    return {
      options: document.querySelectorAll('.avatar-option').length,
      notice: node ? node.textContent : '',
    };
  });
  assert.equal(observed.options, 3, 'the picker shows everything the server saved: ' + JSON.stringify(observed));
  assert.match(observed.notice, /Saved 2 of 2 image/, 'the reconciled count matches the catalogue: ' + JSON.stringify(observed));

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const removed = await page.request.delete(surface + '/api/avatar-packs/packs/' + encodeURIComponent(pack.id));
  assert.equal(removed.status(), 200, 'the fixture pack is removed again');
  await page.close();
});
test('a dropped upload connection still shows what the server saved', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err && err.message ? err.message : err)));
  page.on('dialog', (dialog) => dialog.accept('Drop Pack'));
  await page.goto(surface + '/');
  await page.locator('.avatar-picker-surface').waitFor();

  const image = await imageBytes();
  const inputs = page.locator('.avatar-pack-tools input[type=file]');
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/avatar-packs/packs',
    ),
    inputs.first().setInputFiles({ name: 'one.webp', mimeType: 'image/webp', buffer: image }),
  ]);
  const pack = (await created.json()).pack;
  await page.locator('.avatar-pack-tabs > button', { hasText: 'Drop Pack' }).waitFor({ timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelectorAll('.avatar-option').length === 1,
    null,
    { polling: 100, timeout: 15000 },
  );

  let appends = 0;
  await page.route('**/api/avatar-packs/**/avatars', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    appends += 1;
    if (appends === 2) {
      await route.abort('failed');
      return;
    }
    await route.continue();
  });

  await inputs.nth(1).setInputFiles([
    { name: 'two.webp', mimeType: 'image/webp', buffer: image },
    { name: 'three.webp', mimeType: 'image/webp', buffer: image },
  ]);

  await page.waitForFunction(
    () => !!document.querySelector('.avatar-picker-error')
      && document.querySelectorAll('.avatar-option').length === 2,
    null,
    { polling: 100, timeout: 20000 },
  );
  const observed = await page.evaluate(() => {
    const node = document.querySelector('.avatar-picker-error');
    return {
      options: document.querySelectorAll('.avatar-option').length,
      notice: node ? node.textContent : '',
    };
  });
  assert.equal(observed.options, 2, 'the picker shows the image the server kept: ' + JSON.stringify(observed));
  assert.match(observed.notice, /Saved 1 of 2 image/, 'the notice reports the reconciled count: ' + JSON.stringify(observed));
  assert.match(observed.notice, /connection dropped/, 'the notice names the interruption: ' + JSON.stringify(observed));
  assert.deepEqual(pageErrors, [], 'a dropped upload must not surface as an uncaught page error');

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const removed = await page.request.delete(surface + '/api/avatar-packs/packs/' + encodeURIComponent(pack.id));
  assert.equal(removed.status(), 200, 'the fixture pack is removed again');
  await page.close();
});

test('a dropped upload that cannot re-read the catalogue asks the user to confirm', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err && err.message ? err.message : err)));
  page.on('dialog', (dialog) => dialog.accept('Blind Pack'));
  await page.goto(surface + '/');
  await page.locator('.avatar-picker-surface').waitFor();

  const image = await imageBytes();
  const inputs = page.locator('.avatar-pack-tools input[type=file]');
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/avatar-packs/packs',
    ),
    inputs.first().setInputFiles({ name: 'one.webp', mimeType: 'image/webp', buffer: image }),
  ]);
  const pack = (await created.json()).pack;
  await page.locator('.avatar-pack-tabs > button', { hasText: 'Blind Pack' }).waitFor({ timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelectorAll('.avatar-option').length === 1,
    null,
    { polling: 100, timeout: 15000 },
  );

  let appends = 0;
  let failCatalogue = false;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST' && /\/avatars$/.test(url.pathname)) {
      appends += 1;
      if (appends === 2) {
        await route.abort('failed');
        return;
      }
      await route.continue();
      return;
    }
    if (failCatalogue && request.method() === 'GET' && url.pathname === '/api/avatar-catalogue') {
      await route.abort('failed');
      return;
    }
    await route.continue();
  });

  failCatalogue = true;
  await inputs.nth(1).setInputFiles([
    { name: 'two.webp', mimeType: 'image/webp', buffer: image },
    { name: 'three.webp', mimeType: 'image/webp', buffer: image },
  ]);

  await page.waitForFunction(
    () => {
      const node = document.querySelector('.avatar-picker-error');
      return !!node && /could not be reloaded/i.test(node.textContent);
    },
    null,
    { polling: 100, timeout: 20000 },
  );
  const notice = await page.evaluate(() => {
    const node = document.querySelector('.avatar-picker-error');
    return node ? node.textContent : '';
  });
  assert.match(notice, /could not be reloaded/i, 'the notice says the list could not be reloaded: ' + notice);
  assert.match(notice, /confirm/i, 'the notice asks the user to confirm the result: ' + notice);
  assert.deepEqual(pageErrors, [], 'the failed reload is reported, not thrown');

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const removed = await page.request.delete(surface + '/api/avatar-packs/packs/' + encodeURIComponent(pack.id));
  assert.equal(removed.status(), 200, 'the fixture pack is removed again');
  await page.close();
});
