import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

// Card 951cf0dc: the mobile Settings page must expose the Blackboard and
// Supervision entries the desktop Layout selector already offers, and leaving
// either of them has to return the phone to the chat route (round 2 review).
// The fixture mounts the real App, so both the entries and the exits travel
// production wiring.
const bundled = await build({
  entryPoints: [fileURLToPath(new URL('./fixtures/mobileSettingsAppRouting.jsx', import.meta.url))],
  bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
  define: {
    'process.env.NODE_ENV': '"production"',
    'import.meta.env.BASE_URL': '"/"',
    'import.meta.env.MODE': '"production"',
    'import.meta.env.DEV': 'false',
    'import.meta.env.PROD': 'true',
  },
});
const js = bundled.outputFiles.find(file => file.path.endsWith('.js')).contents;
const cssFiles = bundled.outputFiles.filter(file => file.path.endsWith('.css'));
const css = cssFiles.length ? cssFiles[0].contents : Buffer.alloc(0);
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/bundle.css"></head>
<body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>`;
const server = http.createServer((req, res) => {
  if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); return; }
  if (req.url === '/bundle.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
  res.setHeader('Content-Type', 'text/html;charset=utf-8'); res.end(html);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const address = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

const CARDS = ['fileshare-navigation', 'remote-desktop-navigation', 'blackboard-navigation', 'supervision-navigation'];

async function open(viewport, waitFor = '.mobile-settings [data-testid="blackboard-navigation"]') {
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 1, isMobile: viewport.width < 600, hasTouch: viewport.width < 600,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(address + '/', { waitUntil: 'load' });
  await page.locator(waitFor).waitFor();
  return page;
}

function visibleCards(page) {
  return page.evaluate((ids) => ids.filter((id) => {
    const element = document.querySelector(`.mobile-settings [data-testid="${id}"]`);
    if (!element) return false;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }), CARDS);
}

test('the mobile settings page lists four entry cards without overlap or overflow', async () => {
  const page = await open({ width: 390, height: 844 });
  const cards = await visibleCards(page);
  assert.deepEqual(cards, CARDS);

  const labels = await page.evaluate((ids) => ids.map((id) => {
    const element = document.querySelector(`.mobile-settings [data-testid="${id}"]`);
    return element.textContent.trim();
  }), CARDS);
  ['文件共享', '远程桌面', '黑板', '监管'].forEach((title, index) => {
    assert.ok(labels[index].startsWith(title), `${CARDS[index]} should start with ${title}, got ${labels[index]}`);
  });

  const boxes = await page.evaluate((ids) => ids.map((id) => {
    const box = document.querySelector(`.mobile-settings [data-testid="${id}"]`).getBoundingClientRect();
    return { id, top: box.top, bottom: box.bottom, left: box.left, right: box.right };
  }), CARDS);
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i]; const b = boxes[j];
      const overlaps = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      assert.equal(overlaps, false, `${a.id} overlaps ${b.id}`);
    }
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `horizontal overflow ${overflow}`);
  const viewportOverflow = boxes.filter((box) => box.right > 390.5 || box.left < -0.5);
  assert.deepEqual(viewportOverflow, []);
  await page.context().close();
});

test('leaving the blackboard returns the phone to the chat route', async () => {
  const page = await open({ width: 390, height: 844 });
  await page.locator('[data-testid="blackboard-navigation"]').click();
  await page.locator('.blackboard-mode').waitFor();

  await page.locator('.blackboard-back').click();
  await page.waitForFunction(() => window.location.hash === '#wb/chats');
  await page.locator('.telegram-chat-list').waitFor();

  assert.equal(await page.evaluate(() => window.location.hash), '#wb/chats');
  assert.equal(await page.locator('.blackboard-mode').count(), 0);
  assert.deepEqual(await visibleCards(page), []);
  await page.context().close();
});

test('leaving supervision returns the phone to the chat route', async () => {
  const page = await open({ width: 390, height: 844 });
  await page.locator('[data-testid="supervision-navigation"]').click();
  await page.locator('.supervision-mode').waitFor();

  await page.locator('.supervision-exit').click();
  await page.waitForFunction(() => window.location.hash === '#wb/chats');
  await page.locator('.telegram-chat-list').waitFor();

  assert.equal(await page.evaluate(() => window.location.hash), '#wb/chats');
  assert.equal(await page.locator('.supervision-mode').count(), 0);
  assert.deepEqual(await visibleCards(page), []);
  await page.context().close();
});

test('the desktop shell keeps these cards out of the settings page', async () => {
  const page = await open({ width: 1280, height: 900 }, '.mobile-settings, .app');
  await page.evaluate(() => { window.location.hash = '#wb/settings'; });
  await page.waitForTimeout(400);
  assert.deepEqual(await visibleCards(page), []);
  await page.context().close();
});

test('phone Control Panel drill-down keeps the application routes reachable', async () => {
  const page = await open({ width: 390, height: 844 });
  try {
    for (const [index, destination] of ['chats', 'canvas', 'console', 'settings'].entries()) {
      await page.evaluate(() => { window.location.hash = '#wb/workspace'; });
      await page.getByTestId('control-panel-menu-agents').tap();
      await page.getByTestId('control-panel-back').waitFor();
      await page.locator('.mobile-bottom-nav button').nth(index).tap();
      await page.waitForFunction(tab => location.hash === '#wb/' + tab, destination);
      await page.locator('.control-panel').waitFor({ state: 'detached' });
    }
  } finally { await page.context().close(); }
});

test.after(async () => {
  await browser.close();
  server.close();
});

test('an iPad opening Workspace through the real app gets the two-column Control Panel', async () => {
  const page = await open({ width: 1024, height: 768 }, '.app');
  await page.evaluate(() => { window.location.hash = '#wb/workspace'; });
  await page.locator('.control-panel-shell').waitFor();
  assert.equal(await page.locator('.control-panel-nav').count(), 1, 'the rail sits beside the content on iPad');
  assert.equal(await page.locator('[data-testid="control-panel-mobile-menu"]').count(), 0, 'no phone menu on iPad');
  assert.equal(await page.locator('.mobile-page-heading').count(), 0,
    'the phone page heading does not stack above the two-column shell');
  assert.equal(await page.locator('.control-panel-nav-head h1').count(), 1,
    'the rail carries the single panel title on iPad');
  assert.equal(await page.locator('.mobile-page-heading h1').count(), 0,
    'the phone heading is not stacked above the two-column shell on iPad');
  assert.equal(await page.evaluate(() => window.innerWidth), 1024);
  await page.context().close();
});

test('offline read-only mode reaches the Control Panel Groups row through the real App', async () => {
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
  });
  await page.goto(address + '/', { waitUntil: 'load' });
  await page.locator('.app').waitFor();
  await page.evaluate(() => { window.location.hash = '#wb/workspace'; });
  await page.locator('[data-testid="control-panel"]').waitFor();
  const row = page.locator('[data-testid="control-panel-nav-groups"]');
  assert.equal(await row.count(), 1, 'the Groups row is listed offline');
  assert.equal(await row.isDisabled(), true,
    'the offline connection is read-only, so App must hand readOnly to the Control Panel and disable the Groups row');
  await context.close();
});
