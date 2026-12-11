import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

import { CanvasStore } from '../server/canvas_store.js';
import { CanvasService } from '../server/canvas/canvas_service.js';
import { createCanvasRouter } from '../server/canvas_routes.js';
import { createWorkbenchEventRouter } from '../server/canvas/agent/event_routes.js';
import { surfaceContrast } from './helpers/contrastProbe.mjs';

/**
 * Canvas notices used to be permanent and unclosable: one "Layout tidied."
 * pushed the drawing area down for the rest of the session. This checks the two
 * halves of the fix in a real Chromium against the real router and the real
 * design-system CSS: a status notice expires by itself and can be dismissed,
 * a failure waits to be dismissed, and neither of them moves the board.
 */
const THEMES = ['dark', 'bright', 'nintendo'];
const TIDY_STATUS = /Layout tidied\.|Layout is already tidy\./;
const TIDY_FAILURE = 'Could not tidy the layout.';

function seedCanvas(canvas, store) {
  [['seed-a', 0, 0], ['seed-b', 12, 9]].forEach(([id, x, y]) => {
    const { document } = store.get('default');
    canvas.apply('default', {
      request_id: `seed-${id}`,
      expected_revision: document.revision,
      command: {
        type: 'create_node',
        payload: {
          node: { id, type: 'note', position: { x, y }, data: { title: id } },
        },
      },
    });
  });
}

test('Canvas notices close themselves, can be dismissed, and never move the board', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-canvas-notice-'));
  t.after(() => fs.rmSync(stateDir, { force: true, recursive: true }));
  const store = new CanvasStore({ stateDir });
  const canvas = new CanvasService({ store });
  seedCanvas(canvas, store);

  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./fixtures/canvasThemeBrowser.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css')).text;

  let tidyFails = false;
  const app = express();
  app.use(express.json());
  app.post('/__tidy-fail', (req, res) => { tidyFails = Boolean(req.body?.fail); res.json({ tidyFails }); });
  app.use((req, res, next) => {
    if (tidyFails && req.method === 'POST' && /\/api\/canvases\/[^/]+\/layout\/tidy$/.test(req.path)) {
      res.status(500).json({ error: 'tidy_unavailable' });
      return;
    }
    next();
  });
  app.use('/api/canvases', createCanvasRouter({ store: canvas }));
  app.use('/api/workbench/events', createWorkbenchEventRouter({
    events: canvas.events, sessionToken: crypto.randomBytes(32).toString('hex'),
  }));
  app.use('/api/hal', (_req, res) => res.status(503).json({ ok: false }));
  app.get('/bundle.js', (_req, res) => res.type('js').send(js));
  app.get('/bundle.css', (_req, res) => res.type('css').send(css));
  app.get('/', (_req, res) => res.type('html').send(
    '<!doctype html><style>html,body,#root{height:100%;margin:0}</style>'
    + '<link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>',
  ));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + server.address().port;

  const browser = await chromium.launch();
  t.after(() => browser.close());

  const setTidyFailure = (page, fail) => page.evaluate(async (value) => {
    await fetch('/__tidy-fail', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fail: value }),
    });
  }, fail);

  const tidy = async (page) => {
    await page.locator('.canvas-view-menu .canvas-file-menu-trigger').click();
    await page.locator('.canvas-view-menu-panel button', { hasText: 'Tidy layout' }).click();
  };

  for (const theme of THEMES) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(10_000);
    await page.goto(`${origin}/?theme=${theme}`);
    await expect(page.locator('.canvas-switcher-trigger')).toBeEnabled();
    await expect(page.locator('.react-flow')).toBeVisible();

    const board = page.locator('.react-flow');
    const before = await board.boundingBox();

    // A success notice: closable, and it does not take a row away from the board.
    await tidy(page);
    const statusFrame = page.locator('.canvas-notice-frame', { hasText: TIDY_STATUS });
    await expect(statusFrame).toHaveCount(1);
    assert.equal(await statusFrame.getAttribute('data-notice-kind'), 'status', `${theme}: a tidy result is a status notice`);

    const stackPosition = await page.locator('.canvas-notice-stack').evaluate(
      (element) => getComputedStyle(element).position,
    );
    assert.equal(stackPosition, 'absolute', `${theme}: notices float instead of pushing the board`);
    const during = await board.boundingBox();
    assert.ok(
      Math.abs(during.height - before.height) <= 1 && Math.abs(during.y - before.y) <= 1,
      `${theme}: the board geometry changed while a notice was shown (${JSON.stringify(before)} -> ${JSON.stringify(during)})`,
    );

    const dismiss = statusFrame.locator('button.canvas-notice-dismiss');
    await expect(dismiss).toBeVisible();
    assert.equal(await dismiss.textContent(), '×', `${theme}: the close control is the shared glyph`);
    assert.equal(await dismiss.getAttribute('aria-label'), 'Close', `${theme}: the close control is named`);

    const probe = await page.evaluate(surfaceContrast, 4.5);
    const dismissFailures = (probe.failures || []).filter((failure) => failure.element.includes('notice-dismiss'));
    assert.deepEqual(dismissFailures, [], `${theme}: the close control must stay readable`);
    assert.ok(probe.measured >= 5, `${theme}: the contrast probe really measured the page: ` + JSON.stringify(probe));

    await dismiss.click();
    await expect(page.locator('.canvas-notice-frame', { hasText: TIDY_STATUS })).toHaveCount(0);
    const after = await board.boundingBox();
    assert.ok(Math.abs(after.height - before.height) <= 1, `${theme}: dismissing must not resize the board`);

    // A second success notice goes away on its own within the documented window.
    await tidy(page);
    const expiring = page.locator('.canvas-notice-frame', { hasText: TIDY_STATUS });
    await expect(expiring).toHaveCount(1);
    await expect(expiring).toHaveCount(0, { timeout: 7000 });

    // A failure waits for the reader instead of disappearing under them.
    await setTidyFailure(page, true);
    await tidy(page);
    const failureFrame = page.locator('.canvas-notice-frame', { hasText: TIDY_FAILURE });
    await expect(failureFrame).toHaveCount(1);
    assert.equal(await failureFrame.getAttribute('data-notice-kind'), 'alert', `${theme}: a failure is an alert`);
    await page.waitForTimeout(5200);
    await expect(failureFrame).toHaveCount(1);
    await failureFrame.locator('button.canvas-notice-dismiss').click();
    await expect(page.locator('.canvas-notice-frame', { hasText: TIDY_FAILURE })).toHaveCount(0);
    await setTidyFailure(page, false);

    if (theme === 'dark') {
      // The same result produced twice on screen is a second notice: it must get
      // its own window instead of being cleared by the first one's timer.
      await tidy(page);
      const repeated = page.locator('.canvas-notice-frame', { hasText: TIDY_STATUS });
      await expect(repeated).toHaveCount(1);
      const firstShownAt = Date.now();
      await page.waitForTimeout(3000);
      await tidy(page);
      await expect(page.locator('.canvas-notice-frame', { hasText: TIDY_STATUS })).toHaveCount(1);
      const secondShownAt = Date.now();
      // Wait past the moment the first notice's timer would have fired.
      await page.waitForTimeout(Math.max(0, 5200 - (Date.now() - firstShownAt)));
      await expect(page.locator('.canvas-notice-frame', { hasText: TIDY_STATUS })).toHaveCount(1);
      assert.ok(
        Date.now() - secondShownAt < 4500,
        `the repeated notice was still inside its own window when checked (${Date.now() - secondShownAt}ms)`,
      );
      await expect(page.locator('.canvas-notice-frame', { hasText: TIDY_STATUS })).toHaveCount(0, { timeout: 6000 });
    }

    assert.deepEqual(errors, [], `${theme}: no page errors`);
    await page.close();
  }
});
