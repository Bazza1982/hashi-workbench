
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';

let browser, server, address;

before(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./remoteDesktopFullscreen.fixture.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
  server = createServer((req, res) => {
    if (req.url === '/bundle.js') { res.setHeader('content-type', 'text/javascript'); res.end(js); }
    else if (req.url === '/bundle.css') { res.setHeader('content-type', 'text/css'); res.end(css); }
    else {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<style>html,body{margin:0;height:100%}#root{display:flex;height:100vh}</style>' +
        '<link rel="stylesheet" href="/bundle.css"><div id="root"></div>' +
        '<script type="module" src="/bundle.js"></script>');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  address = 'http://127.0.0.1:' + server.address().port;
  const engine = process.env.HASHI_WORKBENCH_DESKTOP_TEST_BROWSER === 'webkit' ? webkit : chromium;
  browser = await engine.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  await new Promise(resolve => server ? server.close(resolve) : resolve());
});

async function openAt(width, height, touch) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(address + '/?fourDisplays');
  await page.locator('.vd-mode').waitFor();
  await page.waitForTimeout(400);
  return { context, page, errors };
}

const box = async (page, selector) => page.evaluate(sel => {
  const element = document.querySelector(sel);
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}, selector);

test('844x390 landscape keeps the control chrome under a quarter of the screen', async () => {
  const { context, page, errors } = await openAt(844, 390, true);
  try {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0,
      'landscape must not scroll sideways');
    assert.equal(await page.locator('.vd-mode.is-touch').count(), 1, 'a phone is the touch layout');

    const heading = await box(page, '.vd-heading');
    const row = await box(page, '.vd-touch-controls');
    assert.ok(heading.height <= 44, 'the heading row stays one line, got ' + heading.height);
    assert.ok(row.height >= 36 && row.height <= 42, 'the touch row stays a finger-sized strip (36-42px), got ' + row.height);
    assert.ok(row.x >= 0 && row.x + row.width <= 844 + 0.5, 'the touch row stays inside the frame');

    // Area actually taken by chrome (heading + touch row) versus the screen.
    const share = (heading.height * 844 + row.height * 844) / (844 * 390);
    assert.ok(share < 0.25, 'chrome must not eat the picture, got ' + share.toFixed(3));

    const summary = await page.evaluate(() => {
      const element = document.querySelector('.vd-display-picker>summary');
      if (!element) return null;
      const style = getComputedStyle(element);
      return { height: element.getBoundingClientRect().height, scroll: element.scrollHeight,
        client: element.clientHeight, whiteSpace: style.whiteSpace };
    });
    assert.ok(summary, 'the display picker is present on a phone');
    assert.equal(summary.whiteSpace, 'nowrap', 'the display label never wraps');
    assert.ok(summary.scroll <= summary.client + 2,
      'the label is a single line that fits, scroll ' + summary.scroll + ' box ' + summary.client);
    assert.ok(parseFloat(await page.locator('.vd-display-picker>summary>small').evaluate(el => getComputedStyle(el).fontSize)) <= 10,
      'the display count is a caption, not a second line of chrome');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('390x844 portrait keeps its layout and never scrolls sideways', async () => {
  const { context, page, errors } = await openAt(390, 844, true);
  try {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0,
      'portrait must not scroll sideways');
    const heading = await box(page, '.vd-heading');
    const row = await box(page, '.vd-touch-controls');
    assert.ok(heading.height >= 30, 'portrait heading keeps its existing height, got ' + heading.height);
    assert.ok(row.height <= 48, 'portrait touch row does not grow, got ' + row.height);
    assert.ok(row.x >= 0 && row.x + row.width <= 390 + 0.5, 'the touch row stays inside the frame');
    const surface = await box(page, '.vd-surface');
    assert.ok(surface.height >= 844 * 0.55, 'the picture keeps the bulk of the screen, got ' + surface.height);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('a fine pointer keeps the desk-sized controls', async () => {
  const { context, page } = await openAt(1280, 900, false);
  try {
    assert.equal(await page.locator('.vd-mode.is-touch').count(), 0, 'a mouse is not the touch layout');
    const heading = await box(page, '.vd-heading');
    assert.ok(heading.height >= 34, 'desktop heading keeps its height, got ' + heading.height);
    const button = await page.locator('.vd-heading>button').first().evaluate(el => el.getBoundingClientRect().width);
    assert.ok(button >= 40, 'desktop icon buttons keep their 44px target, got ' + button);
  } finally { await context.close(); }
});

test('the status line is a hairline of text, and an empty one reserves nothing', async () => {
  const { context, page } = await openAt(844, 390, true);
  try {
    const measured = await page.evaluate(() => {
      const mode = document.querySelector('.vd-mode');
      const host = document.createElement('div');
      host.className = 'vd-stage-notices';
      const line = document.createElement('div');
      line.className = 'vd-hint';
      line.setAttribute('role', 'status');
      line.textContent = 'Shortcut sent.';
      host.appendChild(line);
      mode.appendChild(host);
      const style = getComputedStyle(host);
      const first = { height: host.getBoundingClientRect().height, border: style.borderTopWidth,
        background: style.backgroundColor, fontSize: style.fontSize, whiteSpace: style.whiteSpace };
      line.remove();
      const empty = { display: getComputedStyle(host).display, height: host.getBoundingClientRect().height };
      host.remove();
      return { first, empty };
    });
    assert.equal(measured.first.border, '0px', 'the status line carries no box');
    assert.equal(measured.first.background, 'rgba(0, 0, 0, 0)', 'the status line carries no fill');
    assert.ok(measured.first.height <= 14, 'the status line is one thin row, got ' + measured.first.height);
    assert.equal(measured.first.whiteSpace, 'nowrap', 'the status line never wraps');
    assert.equal(measured.empty.display, 'none', 'an empty notice reserves no row');
    assert.equal(measured.empty.height, 0, 'an empty notice has no height');
  } finally { await context.close(); }
});
