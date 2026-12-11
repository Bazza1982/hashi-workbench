import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';

/**
 * Regression for the one-click update flow, in a real browser:
 *  - a single click must send exactly one update request and never show a
 *    second confirmation;
 *  - the button disappears into progress immediately, so a repeat click
 *    cannot queue a second task;
 *  - the only remaining question (dirty worktree) is anchored inside the
 *    viewport, including while the page is scrolled far away from it.
 */

let server;
let origin;
const browsers = new Map();
const unavailable = new Map();
const shots = path.join(os.tmpdir(), 'wb-self-update-shots');

before(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const bundle = await build({
    entryPoints: ['tests/fixtures/selfUpdatePanelBrowser.jsx'],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))?.text || '';
  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('js').send(js));
  app.get('/bundle.css', (_req, res) => res.type('css').send(css));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/bundle.css"></head>'
    + '<body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    try {
      browsers.set(name, await engine.launch({ headless: true }));
    } catch (error) {
      unavailable.set(name, error.message.split('\n')[0]);
    }
  }
  assert.ok(browsers.size > 0, 'no browser engine available: ' + JSON.stringify([...unavailable]));
});

after(async () => {
  for (const browser of browsers.values()) await browser.close();
  if (server) { server.close(); server.closeAllConnections(); }
});

async function open(t, browserName, scenario, viewport = { width: 1280, height: 800 }) {
  const context = await browsers.get(browserName).newContext({ viewport });
  const page = await context.newPage();
  t.after(() => context.close());
  await page.goto(`${origin}/?scenario=${scenario}`);
  await page.waitForSelector('.self-update-deploy:not([disabled])');
  return page;
}

const startCalls = (page) => page.evaluate(
  () => window.__calls.filter((call) => call.url.includes('/api/self-update/start')),
);

for (const browserName of ['chromium', 'webkit']) {
  test(`${browserName}: one click starts exactly one update and shows no confirmation`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    const page = await open(t, browserName, 'clean');

    // Put the user at the bottom of the page, where the old in-flow block sat.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.locator('.self-update-deploy').scrollIntoViewIfNeeded();
    await page.locator('.self-update-deploy').click();

    const progress = page.locator('.self-update-progress');
    await progress.waitFor({ state: 'visible' });

    assert.equal((await startCalls(page)).length, 1, 'exactly one update request');
    assert.equal(await page.locator('[role="alertdialog"]').count(), 0, 'no second confirmation');
    assert.equal(await page.locator('.self-update-deploy').count(), 0, 'the button is gone, so no repeat click');

    // Progress must itself be inside the viewport at the click position.
    const viewport = page.viewportSize();
    const box = await progress.boundingBox();
    assert.ok(box, 'progress is laid out');
    assert.ok(box.y >= 0 && box.y + box.height <= viewport.height + 0.5,
      `progress is inside the viewport (y=${box.y}, h=${box.height}, vh=${viewport.height})`);

    await page.screenshot({ path: path.join(shots, `${browserName}-one-click-progress.png`) });
    await page.evaluate(() => window.__releaseStart());
    assert.equal((await startCalls(page)).length, 1, 'finishing adds no second request');
  });

  test(`${browserName}: a failed status read after the accepted start keeps progress`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    const page = await open(t, browserName, 'flaky-status');

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.locator('.self-update-deploy').click();
    await page.locator('.self-update-progress').waitFor({ state: 'visible' });

    // The server accepted the update; the next status reads fail.
    await page.evaluate(() => window.__releaseStart());
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.self-update-deploy').count(), 0,
      'a failed status read does not bring the deploy button back');
    assert.ok(await page.locator('.self-update-progress').isVisible(),
      'progress stays on screen while the status read fails');

    // The automatic retry reports the server's real phase, still one request.
    await page.locator('.self-update-progress', { hasText: 'Building' }).waitFor({ timeout: 8000 });
    assert.equal((await startCalls(page)).length, 1, 'no second start request');
    await page.screenshot({ path: path.join(shots, `${browserName}-accepted-recovery.png`) });
  });

  test(`${browserName}: a cancel that failed keeps the still-possible update on screen`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    const page = await open(t, browserName, 'cancel-fail');

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.locator('.self-update-deploy').click();
    await page.locator('.self-update-progress').waitFor({ state: 'visible' });
    await page.evaluate(() => window.__releaseStart());
    await page.locator('.self-update-progress', { hasText: 'Building' }).waitFor({ timeout: 8000 });

    // The cancel endpoint answers 503 and the status is unreadable from then
    // on: whether the update stopped is unknown, so the panel must not claim
    // it is idle with a live deploy button.
    await page.locator('.self-update-progress button', { hasText: 'Cancel update' }).click();
    await page.waitForTimeout(400);

    assert.equal(await page.locator('.self-update-deploy').count(), 0,
      'a failed cancel does not re-open the deploy button');
    assert.ok(await page.locator('.self-update-progress').isVisible(),
      'progress stays while the update may still be running');
    assert.ok((await page.locator('.self-update-error').textContent())
      .includes('cancel request did not reach the server'));
    assert.equal((await startCalls(page)).length, 1, 'no second update is started');
    await page.screenshot({ path: path.join(shots, `${browserName}-cancel-failed.png`) });
  });

  test(`${browserName}: the dirty-worktree choice stays inside the viewport`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    const viewport = { width: 390, height: 844 };
    const page = await open(t, browserName, 'dirty', viewport);

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.locator('.self-update-deploy').click();

    const dialog = page.locator('.self-update-overlay .self-update-dialog');
    await dialog.waitFor({ state: 'visible' });
    assert.equal((await startCalls(page)).length, 0, 'nothing starts before the user chooses');

    const box = await dialog.boundingBox();
    assert.ok(box, 'the dialog is laid out');
    assert.ok(box.x >= 0 && box.y >= 0
      && box.x + box.width <= viewport.width + 0.5
      && box.y + box.height <= viewport.height + 0.5,
    `the dialog is fully inside the viewport (${JSON.stringify(box)} in ${JSON.stringify(viewport)})`);

    await page.screenshot({ path: path.join(shots, `${browserName}-dirty-choice.png`) });

    const stash = page.locator('.self-update-dialog button', { hasText: /Stash/i });
    await stash.click();
    const calls = await startCalls(page);
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].body).mode, 'stash');
  });
}
