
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

async function openAt(width, height, touch, extraQuery = '') {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(address + '/?fourDisplays' + extraQuery);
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

test('the phone buttons hug their labels instead of splitting the panel into bricks', async () => {
  const { context, page, errors } = await openAt(844, 390, true);
  try {
    const rows = await page.evaluate(() => {
      const rect = (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
      const touch = [...document.querySelectorAll('.vd-touch-controls button')].map(rect);
      const acts = [...document.querySelectorAll('.vd-dock-actions>button')].map(rect);
      const panel = rect(document.querySelector('.vd-dock-panel'));
      const summary = document.querySelector('.vd-display-picker>summary');
      const overlaps = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
      const all = [...touch, ...acts];
      let overlapsFound = 0;
      for (let i = 0; i < all.length; i += 1) {
        for (let j = i + 1; j < all.length; j += 1) if (overlaps(all[i], all[j])) overlapsFound += 1;
      }
      return {
        touch, acts, panel, overlapsFound,
        summary: { ...rect(summary), lines: summary.scrollHeight, box: summary.clientHeight },
      };
    });
    for (const button of rows.touch) {
      assert.ok(button.w <= 100, 'a phone mouse button hugs its label, got ' + button.w);
      assert.ok(button.h >= 36 && button.h <= 40, 'a phone mouse button keeps a 36-40px target, got ' + button.h);
    }
    for (const button of rows.acts) assert.ok(button.w <= 120, 'the action row no longer spans the panel, got ' + button.w);
    assert.equal(rows.overlapsFound, 0, 'no two phone controls overlap');
    const gaps = rows.touch.slice(1).map((button, index) => button.x - (rows.touch[index].x + rows.touch[index].w));
    for (const gap of gaps) assert.ok(gap >= 5.5 && gap <= 8.5, 'neighbouring buttons keep a 6-8px gap, got ' + gap);
    assert.ok(rows.panel.w <= 410, 'the dock no longer spends 440px on empty columns, got ' + rows.panel.w);
    assert.ok(rows.panel.w * rows.panel.h < 844 * 390 * 0.25, 'the dock covers less than a quarter of the landscape screen');
    assert.ok(rows.summary.w >= 88, 'the display name keeps a readable width, got ' + rows.summary.w);
    assert.ok(Math.abs(rows.summary.lines - rows.summary.box) <= 1,
      'the display name stays on one line, got ' + rows.summary.lines + ' in ' + rows.summary.box);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('a desk keeps the equal-width quick row', async () => {
  const { context, page } = await openAt(1280, 900, false);
  try {
    const widths = await page.locator('.vd-quick-actions>button')
      .evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().width)));
    assert.ok(widths.length >= 5, 'the desk quick row is still there');
    assert.equal(new Set(widths).size, 1, 'desk quick buttons keep their equal columns, got ' + JSON.stringify(widths));
  } finally { await context.close(); }
});

test('a short desktop window keeps the desk-sized dock', async () => {
  const { context, page, errors } = await openAt(1280, 480, false);
  try {
    const dock = await page.evaluate(() => {
      const panel = document.querySelector('.vd-dock-panel').getBoundingClientRect();
      const quick = [...document.querySelectorAll('.vd-quick-actions>button')]
        .map(button => Math.round(button.getBoundingClientRect().width));
      return { width: Math.round(panel.width), quick };
    });
    assert.equal(await page.locator('.vd-mode.is-touch').count(), 0, 'a desk is not the touch layout');
    assert.equal(dock.width, 440, 'a desk keeps the panel width it always had, got ' + dock.width);
    assert.ok(dock.quick.length >= 5 && new Set(dock.quick).size === 1,
      'the desk quick row keeps equal columns, got ' + JSON.stringify(dock.quick));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('a chinese phone shows the compact dock without english leftovers', async () => {
  const { context, page, errors } = await openAt(844, 390, true, '&mobile&language=zh-CN');
  try {
    const dock = await page.evaluate(() => {
      const panel = document.querySelector('.vd-dock-panel');
      const rect = panel.getBoundingClientRect();
      return {
        panel: { w: Math.round(rect.width), h: Math.round(rect.height) },
        labels: [...document.querySelectorAll('.vd-touch-controls button')].map(button => button.textContent.trim()),
        actions: [...document.querySelectorAll('.vd-dock-actions>button')].map(button => button.textContent.trim()),
      };
    });
    assert.deepEqual(dock.labels, ['左键', '右键', '拖拽'], 'the mouse row speaks chinese, got ' + JSON.stringify(dock.labels));
    assert.ok(dock.actions.every(label => /[\u4e00-\u9fff]/.test(label)),
      'the action row speaks chinese, got ' + JSON.stringify(dock.actions));
    assert.ok(dock.panel.w <= 410, 'the chinese dock stays narrow, got ' + dock.panel.w);
    assert.ok(dock.panel.w * dock.panel.h < 844 * 390 * 0.25, 'the chinese dock covers less than a quarter of the screen');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
