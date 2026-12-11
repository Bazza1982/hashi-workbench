import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';

/**
 * Two paths, measured in a real browser because they are layout claims:
 *  - desktop: the settings entries sit in the control-panel top bar at 1280,
 *    1440 and 1920 without sideways scrolling or a squeezed search field;
 *  - phone: the panel opens on the sub-menu list, every entry is a comfortable
 *    touch target, and the Agent cards stay one tap away and one tap back.
 */

let server;
let origin;
const browsers = new Map();
const unavailable = new Map();
const shots = path.join(os.tmpdir(), 'wb-control-panel-entry-shots');

before(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const bundle = await build({
    entryPoints: ['tests/fixtures/controlPanelEntriesBrowser.jsx'],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))?.text || '';
  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('js').send(js));
  app.get('/bundle.css', (_req, res) => res.type('css').send(css));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<link rel="stylesheet" href="/bundle.css"></head>'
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

async function open(t, browserName, { mobile = false, viewport, shell = false, manage = '' }) {
  const context = await browsers.get(browserName).newContext({ viewport });
  const page = await context.newPage();
  t.after(() => context.close());
  await page.goto(`${origin}/?mobile=${mobile ? 1 : 0}&shell=${shell ? 1 : 0}`
    + (manage ? `&manage=${encodeURIComponent(manage)}` : ''));
  await page.waitForSelector('[data-testid="control-panel"]');
  return page;
}

/** Where the last entry sits relative to the part of the panel a thumb can reach. */
const reach = (page, testId) => page.evaluate((id) => {
  const entry = document.querySelector(`[data-testid="${id}"]`);
  const panel = document.querySelector('[data-testid="control-panel"]');
  const entryBox = entry.getBoundingClientRect();
  const panelBox = panel.getBoundingClientRect();
  const hit = document.elementFromPoint(
    entryBox.left + entryBox.width / 2, entryBox.top + entryBox.height / 2);
  return {
    entryTop: entryBox.top, entryBottom: entryBox.bottom,
    panelTop: panelBox.top, panelBottom: panelBox.bottom,
    hitTestable: Boolean(hit) && (entry === hit || entry.contains(hit)),
  };
}, testId);

const metrics = (page) => page.evaluate(() => {
  const panel = document.querySelector('[data-testid="control-panel"]');
  const search = document.querySelector('.control-panel-search input');
  return {
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panelOverflow: panel.scrollWidth - panel.clientWidth,
    searchWidth: search ? search.getBoundingClientRect().width : 0,
    titleVisible: Boolean(document.querySelector('.control-panel-heading h1')?.offsetParent),
  };
});

for (const browserName of ['chromium', 'webkit']) {
  for (const width of [1280, 1440, 1920]) {
    test(`${browserName}: ${width}px keeps the inline settings entries inside the top bar`, async (t) => {
      if (!browsers.has(browserName)) {
        t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
        return;
      }
      const page = await open(t, browserName, { viewport: { width, height: 900 } });
      const layout = await metrics(page);

      assert.ok(layout.docOverflow <= 1 && layout.panelOverflow <= 1,
        `no horizontal scrolling at ${width}px: ${JSON.stringify(layout)}`);
      assert.ok(layout.titleVisible, 'the title must stay visible');
      assert.ok(layout.searchWidth >= 160, `the search field stays usable: ${layout.searchWidth}px`);
      for (const id of ['profile', 'system', 'announcements', 'refresh']) {
        const entry = page.locator(`[data-testid="control-panel-${id}-entry"]`);
        assert.equal(await entry.count(), 1, `${id} must be a direct entry`);
        assert.ok(await entry.isVisible(), `${id} must be visible without expanding anything`);
      }
      assert.equal(await page.locator('.control-panel-more-actions').count(), 0, 'no More disclosure left');
      await page.screenshot({ path: path.join(shots, `${browserName}-desktop-${width}.png`), fullPage: false });
    });
  }

  test(`${browserName}: a phone opens on the sub-menu list with tappable entries`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    const page = await open(t, browserName, { mobile: true, viewport: { width: 390, height: 844 } });
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');

    assert.equal(await page.locator('.control-panel-agent-card').count(), 0,
      'the first screen must not be the Agent cards');
    const layout = await metrics(page);
    assert.ok(layout.docOverflow <= 1, `no sideways scrolling on a phone: ${JSON.stringify(layout)}`);

    const entries = page.locator('.control-panel-menu-entry');
    const count = await entries.count();
    assert.ok(count >= 5, 'the menu lists the sub-menu entries');
    for (let index = 0; index < count; index += 1) {
      const box = await entries.nth(index).boundingBox();
      assert.ok(box.height >= 44, `entry ${index} must be a comfortable touch target: ${box.height}px`);
      assert.ok(box.x >= 0 && box.x + box.width <= 390, `entry ${index} must not overflow the viewport`);
    }
    await page.screenshot({ path: path.join(shots, `${browserName}-mobile-menu.png`), fullPage: false });

    await page.locator('[data-testid="control-panel-menu-agents"]').click();
    await page.waitForSelector('.control-panel-agent-card');
    assert.ok(await page.locator('.control-panel-agent-card').first().isVisible(),
      'the Agent cards stay reachable as a sub-menu entry');

    await page.locator('[data-testid="control-panel-back"]').click();
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
    assert.equal(await page.locator('.control-panel-agent-card').count(), 0, 'the path back is reversible');
  });

  test(`${browserName}: a short landscape phone can scroll to the end of the menu and use it`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    // 844×390 is a surface the mobile layout policy treats as a phone: the page
    // heading and the bottom navigation leave the panel far shorter than the
    // entry list, so the list itself has to scroll.
    const page = await open(t, browserName, {
      mobile: true, shell: true, viewport: { width: 844, height: 390 },
    });
    const menu = page.locator('[data-testid="control-panel-mobile-menu"]');
    await menu.waitFor();

    const scrollable = await menu.evaluate((element) => ({
      scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
    }));
    assert.ok(scrollable.scrollHeight > scrollable.clientHeight,
      `the entry list must scroll on a short surface: ${JSON.stringify(scrollable)}`);

    const before = await reach(page, 'control-panel-menu-refresh');
    assert.ok(before.entryBottom > before.panelBottom || before.entryTop > before.panelBottom,
      `the last entry starts outside the reachable part of the panel: ${JSON.stringify(before)}`);

    await menu.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await page.waitForFunction(() => {
      const entry = document.querySelector('[data-testid="control-panel-menu-refresh"]');
      const panel = document.querySelector('[data-testid="control-panel"]');
      return entry.getBoundingClientRect().bottom
        <= panel.getBoundingClientRect().bottom + 1;
    });
    const after = await reach(page, 'control-panel-menu-refresh');
    assert.ok(after.entryTop >= after.panelTop - 1 && after.entryBottom <= after.panelBottom + 1,
      `scrolling brings the last entry inside the panel: ${JSON.stringify(after)}`);
    assert.ok(after.hitTestable, 'the last entry is actually touchable, not clipped away');

    await page.locator('[data-testid="control-panel-menu-refresh"]').click();
    assert.equal(await page.evaluate(() => window.__refreshCount), 1,
      'the end-of-list entry runs when it is tapped');
    await page.screenshot({ path: path.join(shots, `${browserName}-mobile-landscape.png`), fullPage: false });
  });

  test(`${browserName}: a phone lists the grouping entry on the first menu screen`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    const page = await open(t, browserName, {
      mobile: true, shell: true, viewport: { width: 390, height: 844 },
    });
    const slot = page.locator('[data-testid="control-panel-menu-grouping"]');
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
    assert.equal(await slot.count(), 1, 'the phone menu must offer the grouping entry');
    const groups = slot.locator('button').first();
    assert.match((await groups.textContent()) || '', /Groups/u);
    const box = await groups.boundingBox();
    assert.ok(box.height >= 44, `the grouping entry is a comfortable touch target: ${box.height}px`);
    assert.ok(box.width >= 240, `the grouping entry spans the menu row: ${box.width}px`);
    assert.ok(box.x >= 0 && box.x + box.width <= 390, 'the grouping entry stays inside the viewport');

    await groups.click();
    await page.waitForSelector('.roster-editor');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
    assert.equal(await page.locator('.roster-editor').count(), 0,
      'closing the group editor returns to the same menu');
  });

  test(`${browserName}: a phone sub-menu entry opens its content`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    const page = await open(t, browserName, { mobile: true, viewport: { width: 390, height: 844 } });
    await page.locator('[data-testid="control-panel-menu-system"]').click();
    await page.waitForSelector('.control-panel-drawer');
    assert.match(await page.locator('.control-panel-drawer').textContent(), /SYSTEM-BODY/u);
  });

  // The phone's settings entry sends the product's plain "open the panel"
  // request. A drawer opened on top of that first screen puts its backdrop over
  // the entry list, so nothing in the menu answers a thumb. Measured in a real
  // browser: the hit test and the real tap are the evidence.
  test(`${browserName}: the phone entry point lands on the sub-menu, not under a drawer`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    const page = await open(t, browserName, {
      mobile: true, viewport: { width: 390, height: 844 }, manage: '1',
    });
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
    assert.equal(await page.locator('.control-panel-drawer').count(), 0,
      'the plain entry must not open a drawer over the first screen');
    assert.equal(await page.locator('.control-panel-drawer-backdrop').count(), 0);

    // Every entry answers its own taps: no backdrop sits on top of the menu.
    const covered = await page.evaluate(() => [...document.querySelectorAll('.control-panel-menu-entry')]
      .map((entry) => {
        const box = entry.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return hit === entry || entry.contains(hit);
      })
      .filter((ok) => !ok).length);
    assert.equal(covered, 0, 'no menu entry may be covered by an overlay');

    // And the path in and back out still works with a real tap, not a hit test.
    await page.locator('[data-testid="control-panel-menu-agents"]').click();
    await page.waitForSelector('[data-testid="control-panel-back"]');
    await page.locator('[data-testid="control-panel-back"]').click();
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
    assert.equal(await page.locator('.control-panel-agent-card').count(), 0);
  });

  test(`${browserName}: a phone drawer owns its own taps and closes from the backdrop outside it`, async (t) => {
    if (!browsers.has(browserName)) {
      t.skip(`${browserName} unavailable: ${unavailable.get(browserName)}`);
      return;
    }
    const page = await open(t, browserName, { mobile: true, viewport: { width: 390, height: 844 } });
    await page.locator('[data-testid="control-panel-menu-manage"]').click();
    const drawer = page.locator('.control-panel-drawer');
    await drawer.waitFor();
    assert.match(await drawer.textContent(), /REGISTRY-BODY/u);

    // Inside the drawer the drawer itself answers, never its backdrop.
    const ownedByDrawer = await page.evaluate(() => {
      const node = document.querySelector('.control-panel-drawer');
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return node === hit || node.contains(hit);
    });
    assert.equal(ownedByDrawer, true, 'the backdrop may not steal taps inside the drawer');

    // A tap inside keeps the drawer open…
    await page.locator('.control-panel-drawer-body').click({ position: { x: 8, y: 8 } });
    assert.equal(await page.locator('.control-panel-drawer').count(), 1,
      'a tap inside the drawer must not close it');

    // …and the backdrop itself still closes it, leaving the menu in place.
    await page.evaluate(() => {
      const backdrop = document.querySelector('.control-panel-drawer-backdrop');
      backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    await drawer.waitFor({ state: 'detached' });
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
  });
}
