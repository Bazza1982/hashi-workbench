import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

/**
 * The Control Panel is one component with three surfaces, and each claim is a
 * layout claim:
 *  - desktop and iPad: a grouped navigation rail beside the Agent cards;
 *  - phone: the same grouped rows as a drill-down list with a way back;
 *  - both themes: the rail paints with the theme's own surfaces.
 */

let server;
let origin;
let browser;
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
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
});

async function open({ width, height, mobile = false, theme = 'bright', readOnly = false, stale = false, conflict = false }) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/?theme=${theme}${mobile ? '&mobile=1' : ''}${readOnly ? '&readOnly=1' : ''}${stale ? '&stale=1' : ''}${conflict ? '&conflict=1' : ''}`, { waitUntil: 'load' });
  await page.waitForSelector('[data-testid="control-panel"]');
  return { context, page, errors };
}

const boxes = (page) => page.evaluate(() => {
  const rect = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x) };
  };
  return {
    shell: rect('.control-panel-shell'),
    rail: rect('.control-panel-nav'),
    main: rect('.control-panel-main'),
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    rows: [...document.querySelectorAll('.control-panel-nav-row')].map((el) => ({
      id: el.getAttribute('data-testid'), h: Math.round(el.getBoundingClientRect().height),
      text: el.textContent.trim(),
    })),
  };
});

test('a desktop rail sits beside the Agent cards with both groups and no refresh button', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 800 });
  try {
    const measured = await boxes(page);
    assert.ok(measured.rail, 'the rail exists');
    assert.ok(measured.rail.w >= 200 && measured.rail.w <= 360, `rail width ${measured.rail.w}`);
    assert.ok(measured.main.w > measured.rail.w, 'the content column takes the rest');
    assert.equal(measured.rail.x <= measured.main.x, true, 'rail first');
    assert.equal(measured.overflow <= 0, true, 'no sideways scroll');
    const ids = measured.rows.map((row) => row.id);
    assert.deepEqual(ids, [
      'control-panel-nav-agents', 'control-panel-nav-groups', 'control-panel-nav-manage', 'control-panel-nav-commands',
      'control-panel-nav-system', 'control-panel-nav-profile', 'control-panel-nav-announcements',
    ]);
    assert.equal(measured.rows.every((row) => row.h >= 32 && row.h <= 56), true, 'even rows');
    assert.equal(await page.locator('[data-testid="control-panel-refresh-entry"]').count(), 0);
    assert.equal(await page.locator('.control-panel-nav-row small').count(), 0, 'no hint lines');
    assert.equal(await page.locator('.control-panel-agent-card').count() > 0, true, 'Agent cards are the default content');
    assert.equal(await page.locator('.control-panel-nav-label').allTextContents().then((t) => t.join('|')), 'Workspace|Preferences');
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.join(shots, 'desktop-1280x800.png') });
  } finally { await context.close(); }
});

test('an iPad width keeps the same two-column rail instead of stretching the list', async () => {
  const { context, page } = await open({ width: 1024, height: 768 });
  try {
    const measured = await boxes(page);
    assert.ok(measured.rail && measured.rail.w >= 200, 'rail on iPad');
    assert.ok(measured.main.w >= 400, `main width ${measured.main.w}`);
    assert.equal(measured.overflow <= 0, true, 'no sideways scroll');
    assert.equal(measured.rows.length, 7);
  } finally { await context.close(); }
});

test('the Groups row opens the roster editor inside the panel', async () => {
  const { context, page } = await open({ width: 1280, height: 800 });
  try {
    await page.locator('[data-testid="control-panel-nav-groups"]').click();
    await page.waitForSelector('[data-testid="control-panel-groups"]');
    assert.equal(await page.locator('[data-testid="control-panel-groups"]').isVisible(), true);
    await page.waitForSelector('.roster-editor');
    assert.equal(await page.locator('.roster-editor').isVisible(), true, 'the real roster editor is on screen');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.roster-editor', { state: 'detached' });
    await page.locator('[data-testid="control-panel-nav-agents"]').click();
    assert.equal(await page.locator('[data-testid="control-panel-groups"]').count(), 0);
    assert.equal(await page.locator('.control-panel-agent-card').count() > 0, true);
  } finally { await context.close(); }
});

test('a phone lists the same grouped rows with chevrons and drills down with a way back', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844, mobile: true });
  try {
    const rows = await page.evaluate(() => [...document.querySelectorAll('.control-panel-nav-row')].map((el) => ({
      id: el.getAttribute('data-testid'), h: Math.round(el.getBoundingClientRect().height),
    })));
    assert.equal(rows.length, 7);
    assert.equal(rows.every((row) => row.h >= 44), true, 'comfortable touch targets');
    assert.equal(await page.locator('.control-panel-nav-chevron').count(), 7);
    assert.equal(await page.locator('.control-panel-nav-row small').count(), 0);
    assert.equal(await page.locator('[data-testid="control-panel-menu-refresh"]').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 0), true);
    await page.locator('[data-testid="control-panel-menu-groups"]').click();
    await page.waitForSelector('[data-testid="control-panel-groups"]');
    await page.waitForSelector('.roster-editor');
    assert.equal(await page.locator('.roster-editor').isVisible(), true, 'the roster editor opens from the phone row');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.roster-editor', { state: 'detached' });
    assert.equal(await page.locator('[data-testid="control-panel-back"]').isVisible(), true);
    await page.locator('[data-testid="control-panel-back"]').click();
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
    await page.locator('[data-testid="control-panel-menu-agents"]').click();
    assert.equal(await page.locator('.control-panel-agent-card').count() > 0, true, 'Agent cards one tap away');
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.join(shots, 'phone-390x844.png') });
  } finally { await context.close(); }
});

test('both themes paint the rail with their own surfaces', async () => {
  const paint = async (theme) => {
    const { context, page } = await open({ width: 1280, height: 800, theme });
    try {
      return await page.evaluate(() => {
        const card = document.querySelector('.control-panel-nav-card');
        const row = document.querySelector('.control-panel-nav-row');
        const styles = getComputedStyle(card);
        return {
          surface: styles.backgroundColor,
          ink: getComputedStyle(row).color,
          app: getComputedStyle(document.querySelector('.app')).backgroundColor,
        };
      });
    } finally { await context.close(); }
  };
  const bright = await paint('bright');
  const dark = await paint('dark');
  assert.notEqual(bright.app, dark.app, 'the app surface follows the theme');
  assert.notEqual(bright.surface, dark.surface, 'the rail card follows the theme');
  assert.notEqual(bright.ink, dark.ink, 'the row ink follows the theme');
});

test('a desktop navigation row swaps the main column and marks itself current', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 800 });
  try {
    await page.locator('[data-testid="control-panel-nav-system"]').click();
    await page.waitForSelector('[data-testid="control-panel-surface-system"]');
    assert.match(await page.locator('.control-panel-main').innerText(), /SYSTEM-BODY/);
    assert.equal(await page.locator('[data-testid="control-panel-nav-system"]').getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('.control-panel-drawer').count(), 0, 'no drawer covers the panel');
    assert.equal(await page.locator('.control-panel-agent-card').count(), 0, 'the Agent cards leave the column');
    await page.locator('[data-testid="control-panel-nav-announcements"]').click();
    await page.waitForSelector('[data-testid="control-panel-surface-announcements"]');
    assert.match(await page.locator('.control-panel-main').innerText(), /ANNOUNCEMENTS-BODY/);
    await page.locator('[data-testid="control-panel-nav-agents"]').click();
    assert.equal(await page.locator('.control-panel-agent-card').count() > 0, true);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('a phone row opens its own page with a way back', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844, mobile: true });
  try {
    await page.locator('[data-testid="control-panel-menu-system"]').click();
    await page.waitForSelector('[data-testid="control-panel-surface-system"]');
    assert.match(await page.locator('.control-panel-mobile-body').innerText(), /SYSTEM-BODY/);
    assert.equal(await page.locator('[data-testid="control-panel-back"]').isVisible(), true);
    assert.equal(await page.locator('.control-panel-drawer').count(), 0);
    assert.equal(await page.locator('[data-testid="control-panel-mobile-menu"]').count(), 0);
    await page.locator('[data-testid="control-panel-back"]').click();
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('an offline control panel disables the Groups row on both surfaces', async () => {
  for (const mobile of [false, true]) {
    const { context, page, errors } = await open({
      width: mobile ? 390 : 1280, height: mobile ? 844 : 800, mobile, readOnly: true,
    });
    try {
      const id = mobile ? 'control-panel-menu-groups' : 'control-panel-nav-groups';
      const row = page.locator(`[data-testid="${id}"]`);
      await row.waitFor();
      assert.equal(await row.isDisabled(), true, `${mobile ? 'phone' : 'desktop'} Groups row is disabled`);
      assert.equal(await row.getAttribute('aria-disabled'), 'true');
      await row.click({ force: true }).catch(() => {});
      assert.equal(await page.locator('.roster-editor').count(), 0, 'no dead roster editor opens');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

test('a stale roster keeps the Groups row closed on both surfaces', async () => {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844, mobile: true }]) {
    const { context, page, errors } = await open({ ...viewport, stale: true });
    try {
      const selector = viewport.mobile ? '[data-testid="control-panel-menu-groups"]' : '[data-testid="control-panel-nav-groups"]';
      const row = page.locator(selector);
      assert.equal(await row.count(), 1, 'the Groups row is still listed for a stale roster');
      assert.equal(await row.isDisabled(), true, 'a stale roster disables the Groups row');
      await row.click({ force: true }).catch(() => {});
      assert.equal(await page.locator('.roster-editor').count(), 0, 'no editor opens on a stale roster');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

test('the real command surface sits in the column with no overlay, so the rail stays clickable', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 800 });
  try {
    await page.locator('[data-testid="control-panel-nav-commands"]').click();
    await page.waitForSelector('[data-testid="control-panel-surface-commands"]');
    assert.equal(await page.locator('.command-panel-backdrop').count(), 0, 'the command panel is not an overlay');
    assert.equal(await page.locator('.command-panel.is-embedded').count(), 1, 'the real command panel renders inline');
    await page.locator('[data-testid="control-panel-nav-agents"]').click();
    assert.equal(await page.locator('.control-panel-agent-card').count() > 0, true, 'the rail receives clicks while commands are shown');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('on a phone the command page keeps the back button reachable', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844, mobile: true });
  try {
    await page.locator('[data-testid="control-panel-menu-commands"]').click();
    await page.waitForSelector('[data-testid="control-panel-surface-commands"]');
    assert.equal(await page.locator('.command-panel-backdrop').count(), 0, 'the command panel is not an overlay on a phone');
    assert.equal(await page.locator('.command-panel.is-embedded').count(), 1);
    await page.locator('[data-testid="control-panel-back"]').click();
    await page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('closing the embedded command panel returns to the section that was open', async () => {
  const desktop = await open({ width: 1280, height: 800 });
  try {
    await desktop.page.locator('[data-testid="control-panel-nav-commands"]').click();
    await desktop.page.waitForSelector('[data-testid="control-panel-surface-commands"]');
    await desktop.page.locator('.command-panel header button[aria-label]').click();
    await desktop.page.waitForSelector('[data-testid="control-panel-nav-agents"].is-active');
    assert.equal(await desktop.page.locator('[data-testid="control-panel-surface-commands"]').count(), 0, 'the command surface is gone once it closes');
    assert.equal(await desktop.page.locator('.control-panel-surface').count(), 0, 'closing does not leave an empty surface');
    assert.deepEqual(desktop.errors, []);
  } finally { await desktop.context.close(); }

  const phone = await open({ width: 390, height: 844, mobile: true });
  try {
    await phone.page.locator('[data-testid="control-panel-menu-commands"]').click();
    await phone.page.waitForSelector('[data-testid="control-panel-surface-commands"]');
    await phone.page.locator('.command-panel header button[aria-label]').click();
    await phone.page.waitForSelector('[data-testid="control-panel-mobile-menu"]');
    assert.equal(await phone.page.locator('[data-testid="control-panel-surface-commands"]').count(), 0, 'the phone leaves the command page when the panel closes');
    assert.deepEqual(phone.errors, []);
  } finally { await phone.context.close(); }
});
for (const surface of [
  { name: 'desktop', width: 1280, height: 800, mobile: false, row: 'control-panel-nav-groups' },
  { name: 'phone', width: 390, height: 844, mobile: true, row: 'control-panel-menu-groups' },
]) {
test(`a save in flight keeps the roster draft and the conflict recovery options (${surface.name})`, async () => {
  const { context, page, errors } = await open({ width: surface.width, height: surface.height, mobile: surface.mobile, conflict: true });
  try {
    await page.locator(`[data-testid="${surface.row}"]`).click();
    await page.waitForSelector('.roster-editor');
    await page.locator('.roster-editor-create input').fill('Draft group');
    await page.locator('.roster-editor-create button').click();
    const draftHasGroup = () => page.evaluate(() => [...document.querySelectorAll('.roster-editor input')].some((el) => el.value === 'Draft group'));
    assert.equal(await draftHasGroup(), true, 'the new group joins the draft');
    const save = page.locator('.roster-editor-footer button[data-ui-variant="primary"]');
    await save.click();
    await page.waitForFunction(() => document.querySelector('.roster-editor')
      && document.querySelector('.roster-editor-footer button[data-ui-variant="primary"]')?.disabled === true);
    assert.equal(await page.locator('.roster-editor').isVisible(), true, 'the editor stays open while the write is pending');
    assert.equal(await draftHasGroup(), true, 'the draft is still on screen while saving');
    await page.locator('.roster-editor-alert').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.roster-editor').isVisible(), true, 'the editor survives the conflict answer');
    assert.equal(await page.locator('.roster-editor-alert-actions button').count(), 2, 'reload and reapply stay offered after the conflict');
    assert.equal(await save.isDisabled(), true, 'the conflict keeps duplicate saves disabled');
    assert.equal(await draftHasGroup(), true, 'the draft survives the conflict answer');
    assert.equal(await page.evaluate(() => window.__rosterSaveCalls), 1, 'one save was submitted');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
}
