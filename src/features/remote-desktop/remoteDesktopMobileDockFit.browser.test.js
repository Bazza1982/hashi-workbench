import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

let browser;
let server;
let base;

before(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./remoteDesktopFullscreen.fixture.jsx', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    loader: { '.jsx': 'jsx' },
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    outdir: 'out',
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
  server = createServer((req, res) => {
    const path = (req.url || '/').split('?')[0];
    if (path === '/bundle.js') {
      res.setHeader('content-type', 'text/javascript');
      res.end(js);
      return;
    }
    if (path === '/bundle.css') {
      res.setHeader('content-type', 'text/css');
      res.end(css);
      return;
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(
      '<!doctype html><html><head><meta charset="utf-8">'
        + '<link rel="stylesheet" href="/bundle.css"></head>'
        + '<body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>',
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await new Promise(resolve => server?.close(resolve));
});

/** The dock ships expanded in the fixture; wait until its action row is laid out. */
async function openDock(page) {
  await page.waitForSelector('.vd-dock-actions > button', { state: 'visible', timeout: 30000 });
}

async function typeButtonMetrics(page) {
  const box = await page.locator('.vd-dock-actions > button').first().boundingBox();
  assert.ok(box, 'the text button must have a box');
  return box;
}

async function overflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

function controlHeight(page) {
  return page.evaluate(() => {
    const dock = document.querySelector('.vd-dock');
    return dock ? getComputedStyle(dock).getPropertyValue('--vd-ctl-h').trim() : '';
  });
}

test('390x844 portrait: the text button hugs its label instead of filling half the screen', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await page.goto(`${base}/?mobile`);
    await openDock(page);
    const box = await typeButtonMetrics(page);
    assert.ok(box.width <= 195, `the text button takes ${box.width}px of a 390px screen: more than half`);
    assert.ok(box.height >= 36 && box.height <= 40, `touch height must stay 36-40px, got ${box.height}`);
    assert.ok((await overflow(page)) <= 1, 'the portrait dock must not overflow sideways');
    assert.equal(await controlHeight(page), '38px');
  } finally {
    await page.close();
  }
});

test('844x390 landscape: buttons keep fingertip size while the panel stays a small corner', async () => {
  const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  try {
    await page.goto(`${base}/?mobile`);
    await openDock(page);
    const box = await typeButtonMetrics(page);
    assert.ok(box.width <= 422, `the text button takes ${box.width}px of an 844px screen: more than half`);
    assert.ok(box.height >= 36 && box.height <= 40, `touch height must stay 36-40px, got ${box.height}`);
    const panel = await page.locator('.vd-dock-panel').boundingBox();
    assert.ok(panel, 'the panel must have a box');
    const share = (panel.width * panel.height) / (844 * 390);
    assert.ok(share <= 0.25, `the dock covers ${(share * 100).toFixed(1)}% of the screen`);
    assert.ok((await overflow(page)) <= 1, 'the landscape dock must not overflow sideways');
  } finally {
    await page.close();
  }
});

test('a short fine-pointer desktop window is not dressed as a phone', async () => {
  const tall = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const short = await browser.newPage({ viewport: { width: 1280, height: 480 } });
  try {
    await tall.goto(`${base}/`);
    await short.goto(`${base}/`);
    await openDock(tall);
    await openDock(short);
    const tallCtl = await controlHeight(tall);
    const shortCtl = await controlHeight(short);
    assert.equal(tallCtl, '36px', 'the desktop control height is unchanged by this work');
    assert.equal(
      shortCtl,
      tallCtl,
      'a 480px-tall desktop window with a fine pointer must keep the desktop control height, not the phone one',
    );
    const tallPanel = await tall.locator('.vd-dock-panel').boundingBox();
    const shortPanel = await short.locator('.vd-dock-panel').boundingBox();
    assert.equal(Math.round(shortPanel.width), Math.round(tallPanel.width), 'desktop panel width must not change');
  } finally {
    await tall.close();
    await short.close();
  }
});

test('a chinese phone shows the same compact control in its own words', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await page.goto(`${base}/?mobile&language=zh-CN`);
    await openDock(page);
    const label = (await page.locator('.vd-dock-actions > button').first().textContent()) || '';
    assert.match(label.trim(), /^输入文字$/, `the chinese text button reads ${label}`);
    const box = await typeButtonMetrics(page);
    assert.ok(box.width <= 195, `the chinese text button takes ${box.width}px of a 390px screen`);
    assert.ok((await overflow(page)) <= 1, 'the chinese portrait dock must not overflow sideways');
  } finally {
    await page.close();
  }
});
