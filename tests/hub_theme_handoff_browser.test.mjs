// End-to-end check of the ?theme= handoff and the Hub preference mirror, in a
// real browser against the product entry's own stylesheets (only the network
// is answered locally). Colours come from getComputedStyle, not from a mock.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import express from 'express';
import { chromium } from '@playwright/test';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const loader = {
  '.css': 'css', '.png': 'dataurl', '.jpg': 'dataurl', '.svg': 'dataurl',
  '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl',
};

async function bundle(entry) {
  const built = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    outdir: 'fixture-build',
    entryNames: 'bundle',
    loader,
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.BASE_URL': '"/"' },
  });
  return {
    js: built.outputFiles.find((file) => file.path.endsWith('.js')).text,
    css: built.outputFiles.find((file) => file.path.endsWith('.css'))?.text || '',
  };
}

let browser;
let server;
let page;
let base;

before(async () => {
  const theme = await bundle(path.join(repo, 'tests/fixtures/productThemeStyles.js'));
  const probe = await bundle(path.join(repo, 'tests/fixtures/themeHandoffProbe.js'));
  const app = express();
  app.get('/theme.css', (_req, res) => res.type('css').send(theme.css));
  app.get('/probe.js', (_req, res) => res.type('js').send(probe.js));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<link rel="stylesheet" href="/theme.css">'
    + '<div class="app" id="app"><main id="surface" style="height:48px;background:var(--ui-surface-app)"></main></div>'
    + '<script type="module" src="/probe.js"></script>',
  ));
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

async function probe(search) {
  await page.goto(`${base}/probe${search}`);
  await page.waitForFunction(() => globalThis.__probe);
  return page.evaluate(() => {
    const app = document.getElementById('app');
    const surface = document.getElementById('surface');
    return {
      override: globalThis.__probe.override,
      applied: globalThis.__probe.applied,
      search: globalThis.__probe.search,
      stored: globalThis.__probe.stored,
      classes: app.className,
      surfaceToken: getComputedStyle(app).getPropertyValue('--ui-surface-app').trim().toLowerCase(),
      background: getComputedStyle(surface).backgroundColor,
    };
  });
}

test('?theme=teams applies the real Teams colours and leaves the address bar clean', async () => {
  const seen = await probe('?theme=teams&keep=1');
  assert.equal(seen.override, 'teams');
  assert.match(seen.classes, /theme-teams/);
  assert.equal(seen.surfaceToken, '#f5f5f7');
  assert.equal(seen.background, 'rgb(245, 245, 247)');
  assert.equal(seen.search, '?keep=1');
  assert.equal(seen.stored, 'teams');
});

test('the legacy light value paints the bright theme', async () => {
  const seen = await probe('?theme=light');
  assert.equal(seen.override, 'bright');
  assert.match(seen.classes, /theme-bright/);
  assert.notEqual(seen.surfaceToken, '#f5f5f7');
  const [r, g, b] = seen.background.match(/\d+/g).map(Number);
  assert.ok((r + g + b) / 3 > 200, `bright surface must be light, got ${seen.background}`);
});

test('an unknown theme changes nothing and keeps the parameter', async () => {
  // A fresh context has no stored preference, so the product default is visible.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const fresh = await context.newPage();
  await fresh.goto(`${base}/probe?theme=klingon`);
  await fresh.waitForFunction(() => globalThis.__probe);
  const seen = await fresh.evaluate(() => {
    const app = document.getElementById('app');
    const surface = document.getElementById('surface');
    return {
      override: globalThis.__probe.override,
      classes: app.className,
      search: globalThis.__probe.search,
      stored: globalThis.__probe.stored,
      surfaceToken: getComputedStyle(app).getPropertyValue('--ui-surface-app').trim().toLowerCase(),
      background: getComputedStyle(surface).backgroundColor,
    };
  });
  await context.close();
  assert.equal(seen.override, null);
  assert.match(seen.classes, /theme-dark/);
  assert.equal(seen.surfaceToken, '#0e141d');
  assert.equal(seen.search, '?theme=klingon');
  assert.equal(seen.stored, null);
});

test('a standalone build answers 404 once and the reporter stops', async () => {
  const posts = [];
  await page.route('**/__hub/preferences', (route) => {
    posts.push(route.request().postData());
    route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto(`${base}/probe`);
  await page.waitForFunction(() => globalThis.__probe);
  const results = await page.evaluate(async () => {
    const first = await globalThis.__probe.reporter.report({ theme: 'cli', lang: 'ja' });
    const second = await globalThis.__probe.reporter.report({ theme: 'atm', lang: 'ko' });
    return { first, second };
  });
  assert.deepEqual(results.first, { sent: false, reason: 'not-a-hub' });
  assert.deepEqual(results.second, { sent: false, reason: 'stopped' });
  assert.equal(posts.length, 1);
  // Hub has no column for 'ja', so only the theme travels.
  assert.deepEqual(JSON.parse(posts[0]), { theme: 'cli' });
  await page.unroute('**/__hub/preferences');
});

test('applies the launch theme over an older stored one when the write refuses', async () => {
  const isolated = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await isolated.addInitScript(() => {
      // An older palette is already stored and readable, and the write of the new
      // one will throw: the launch handover still has to win.
      localStorage.setItem('workbench-theme', 'dark');
      Storage.prototype.setItem = function blockWrite() {
        throw new Error('storage blocked');
      };
    });
    await isolated.goto(`${base}/probe?theme=teams&keep=1`);
    await isolated.waitForFunction(() => globalThis.__probe);
    const seen = await isolated.evaluate(() => {
      const app = document.getElementById('app');
      const surface = document.getElementById('surface');
      return {
        applied: globalThis.__probe.applied,
        search: globalThis.__probe.search,
        stored: globalThis.__probe.stored,
        classes: [...app.classList].join(' '),
        surface: getComputedStyle(surface).getPropertyValue('--ui-surface-app').trim(),
      };
    });
    assert.equal(seen.applied, 'teams');
    assert.equal(seen.stored, 'dark');
    assert.equal(seen.search, '?keep=1');
    assert.match(seen.classes, /theme-teams/);
    assert.equal(seen.surface.toLowerCase(), '#f5f5f7');
  } finally {
    await isolated.close();
  }
});
