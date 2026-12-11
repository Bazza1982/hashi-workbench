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
import { CANVAS_HISTORY_LIMIT } from '../server/canvas/canvas_history.js';

/**
 * The evicted-undo notice used to be permanent: once the undo stack was trimmed
 * (a routine memory bound, exactly like every editor undo depth) the Canvas kept
 * a banner with no dismiss control at the top of the board forever. The server
 * keeps recording `truncated`; the Canvas must stay quiet about it.
 */
const BANNER_EN = 'Undo history was trimmed';
const BANNER_ZH_CN = '为符合 Canvas 容量上限，撤销历史已裁剪。';

function seedTruncatedHistory(canvas, store, canvasId) {
  for (let index = 0; index <= CANVAS_HISTORY_LIMIT; index += 1) {
    const { document } = store.get(canvasId);
    canvas.apply(canvasId, {
      request_id: `seed-${index}`,
      expected_revision: document.revision,
      command: {
        type: 'create_node',
        payload: {
          node: {
            id: `seed-${index}`,
            type: 'note',
            position: { x: index, y: index },
            data: { title: `note ${index}` },
          },
        },
      },
    });
  }
  return store.get(canvasId).history;
}

test('a trimmed undo history no longer paints a permanent banner over the Canvas', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-canvas-trim-'));
  t.after(() => fs.rmSync(stateDir, { force: true, recursive: true }));
  const store = new CanvasStore({ stateDir });
  const canvas = new CanvasService({ store });

  const history = seedTruncatedHistory(canvas, store, 'default');
  assert.equal(history.truncated, true, 'the server must still report a trimmed undo history');

  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./fixtures/canvasThemeBrowser.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css')).text;
  const app = express();
  app.use(express.json());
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10_000);

  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const [loaded] = await Promise.all([
    page.waitForResponse((res) => res.request().method() === 'GET' && res.url().endsWith('/api/canvases/default')),
    page.goto(origin),
  ]);
  const body = await loaded.json();
  assert.equal(body.history?.truncated, true, 'the Canvas under test really received a trimmed history');

  const switcher = page.locator('.canvas-switcher-trigger');
  await expect(switcher).toBeEnabled();

  const notices = await page.locator('.canvas-notice').allInnerTexts();
  assert.equal(
    notices.some((text) => text.includes(BANNER_EN) || text.includes(BANNER_ZH_CN)),
    false,
    'a trimmed undo history must not add a notice to the Canvas, found ' + JSON.stringify(notices),
  );
  const bodyText = await page.locator('body').innerText();
  assert.equal(bodyText.includes(BANNER_EN), false, 'no English trimmed-history banner');
  assert.equal(bodyText.includes(BANNER_ZH_CN), false, 'no Chinese trimmed-history banner');
  assert.deepEqual(errors, []);
});