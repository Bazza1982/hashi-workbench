import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';

/**
 * Reviewer findings on PR #144, kept as executable regressions:
 *  1. a `both`-filled transform animation leaves a computed transform behind on
 *     the shell, which captures every descendant `position: fixed` overlay;
 *  2. the drawer "Manage" menu must stay inside the visible band of the drawer
 *     body even when neither side of the trigger has room for the full menu;
 *  3. legacy surface aliases must resolve against the active theme, not :root.
 */

const THEMES = ['dark', 'bright', 'cli', 'apple2', 'nintendo', 'win32', 'atm',
  'whatsapp', 'wechat', 'telegram', 'teams', 'jp-green'];

let server;
let origin;
const browsers = new Map();
const unavailable = new Map();

before(async () => {
  const bundle = await build({
    entryPoints: ['tests/fixtures/overlayContainmentBrowser.js'],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('js').send(js));
  app.get('/bundle.css', (_req, res) => res.type('css').send(css));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/bundle.css"></head>'
    + '<body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>'));
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    try {
      browsers.set(name, await engine.launch({ headless: true }));
    } catch (error) {
      // CI installs WebKit only for compatibility boundaries: skip, never pass.
      unavailable.set(name, error.message.split('\n')[0]);
    }
  }
  assert.ok(browsers.size > 0, 'no browser engine available: ' + JSON.stringify([...unavailable]));
});

after(async () => {
  for (const browser of browsers.values()) await browser.close();
  if (server) { server.close(); server.closeAllConnections(); }
});

async function open(t, browserName, viewport) {
  const context = await browsers.get(browserName).newContext({ viewport });
  const page = await context.newPage();
  t.after(() => context.close());
  await page.goto(origin + '/');
  await page.waitForFunction(() => window.harnessReady === true);
  return page;
}

async function settle(page) {
  await page.waitForFunction(() => document.getAnimations()
    .every(animation => animation.playState === 'finished' || animation.playState === 'idle'));
  await page.waitForTimeout(50);
}

for (const engine of ['chromium', 'webkit']) {
  const skipMissing = (t) => {
    if (browsers.has(engine)) return false;
    t.skip(engine + ' is not installed here: ' + (unavailable.get(engine) || 'unknown'));
    return true;
  };
  test(engine + ': the shell keeps no transform, so the drawer backdrop covers the viewport', async t => {
    if (skipMissing(t)) return;
    const page = await open(t, engine, { width: 1280, height: 900 });
    await settle(page);
    const snap = await page.evaluate(() => window.harness.snapshot());
    assert.equal(snap.screenTransform, 'none',
      'computed transform must be the `none` keyword, not an interpolated identity matrix');
    assert.equal(snap.appTransform, 'none');
    assert.equal(snap.backdrop.top, 0, 'backdrop must start at the top edge of the viewport');
    assert.equal(snap.backdrop.height, 900, 'backdrop must cover the full viewport height');
    assert.equal(snap.topElementAtTopEdge, 'control-panel-drawer-backdrop',
      'a click on the top edge must hit the drawer backdrop, not the header underneath');
  });

  for (const height of [550, 480]) {
    test(engine + ': every last-row menu action stays reachable at 1280x' + height, async t => {
      if (skipMissing(t)) return;
      const page = await open(t, engine, { width: 1280, height });
      await settle(page);
      // A middle row of a short drawer: neither side of the trigger has room
      // for the whole menu, which is the case the review measured as clipped.
      const snap = await page.evaluate(() => {
        window.harness.centerLastCard();
        return window.harness.openLastMenu();
      });
      const band = snap.band;
      assert.ok(snap.menu, 'menu rendered');
      assert.ok(snap.menu.top >= band.top - 1,
        'menu top ' + snap.menu.top + ' must not be clipped above band top ' + band.top);
      assert.ok(snap.menu.bottom <= band.bottom + 1,
        'menu bottom ' + snap.menu.bottom + ' must not be clipped below band bottom ' + band.bottom);
      if (!snap.menuMaxHeight) {
        assert.ok(snap.lastButton.bottom <= band.bottom + 1 && snap.lastButton.top >= band.top - 1,
          'an uncapped menu must show its delete action without scrolling');
      } else {
        assert.ok(snap.menu.bottom - snap.menu.top <= band.bottom - band.top + 1,
          'a capped menu must be capped to the room that actually exists');
      }
      // When both sides are short the menu scrolls inside itself; every action
      // must still be reachable, and none may be cut by the drawer body.
      const revealed = await page.evaluate(() => window.harness.revealActions());
      assert.equal(revealed.length, 5, 'the whole menu is rendered');
      for (const [index, button] of revealed.entries()) {
        assert.ok(button.top >= band.top - 1 && button.bottom <= band.bottom + 1,
          'action ' + index + ' is not reachable inside the band: ' + JSON.stringify(button));
      }
      assert.ok(snap.body.scrollHeight <= snap.body.clientHeight + 1,
        'the open menu must not add scrollable overflow to the drawer body');
    });
  }

  test(engine + ': legacy surface aliases follow the active theme', async t => {
    if (skipMissing(t)) return;
    const page = await open(t, engine, { width: 1280, height: 900 });
    await settle(page);
    for (const theme of THEMES) {
      const probe = await page.evaluate(value => {
        window.harness.setTheme(value);
        return window.harness.themeProbe();
      }, theme);
      assert.equal(probe.profileBackground, probe.probeBackground,
        theme + ': --ui-surface-raised must resolve to the theme surface, not the root one');
      assert.notEqual(probe.profileBackground, 'rgba(0, 0, 0, 0)',
        theme + ': the profile card must not lose its background');
    }
  });
}
