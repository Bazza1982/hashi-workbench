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
  browser = await chromium.launch({ executablePath: process.env.WORKBENCH_TEST_CHROMIUM_PATH || undefined });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
});

async function open({ width, height, mobile = false, shell = false, theme = 'bright', language = 'en', readOnly = false, stale = false, conflict = false }) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/?theme=${theme}&language=${language}${shell ? '&shell=1' : ''}${mobile ? '&mobile=1' : ''}${readOnly ? '&readOnly=1' : ''}${stale ? '&stale=1' : ''}${conflict ? '&conflict=1' : ''}`, { waitUntil: 'load' });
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
      'control-panel-nav-agents', 'control-panel-nav-groups', 'control-panel-nav-commands',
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
    assert.equal(measured.rows.length, 6);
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
    assert.equal(rows.length, 6);
    assert.equal(rows.every((row) => row.h >= 44), true, 'comfortable touch targets');
    assert.equal(await page.locator('.control-panel-nav-chevron').count(), 6);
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

test('a late group save leaves the active settings page and its unsaved field intact', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 800 });
  try {
    page.setDefaultTimeout(4000);
    const groups = page.getByTestId('control-panel-nav-groups');
    await groups.click();
    await page.locator('.roster-editor-create input').fill('Research');
    await page.locator('.roster-editor-create button').click();
    await page.evaluate(() => {
      window.__saveGate = new Promise(resolve => { window.__finishSave = resolve; });
    });
    await page.locator('.roster-editor-footer button[data-ui-variant="primary"]').click();
    assert.equal(await groups.isDisabled(), true);
    const system = page.getByTestId('control-panel-nav-system');
    await system.click();
    const field = page.locator('.runtime-settings-panel input').first();
    await field.fill('77');
    await page.evaluate(() => window.__finishSave());
    await page.waitForFunction(() => window.__saved && !document.querySelector('[data-testid="control-panel-nav-groups"]').disabled);
    assert.equal(await system.getAttribute('aria-current'), 'page');
    assert.equal(await field.inputValue(), '77');
    assert.equal(await page.locator('.runtime-settings-panel [data-dirty]').count(), 1);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('an offline control panel disables groups and directory selection on both surfaces', async () => {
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
      if (mobile) await page.getByTestId('control-panel-menu-agents').click();
      assert.equal(await page.locator('.cp-pick input').first().isDisabled(), true, 'offline list is read-only');
      await page.locator('.cp-view button').last().click();
      await page.locator('.control-panel-agent-card').first().click();
      assert.equal(await page.locator('.control-panel-identity input[type=checkbox]').isDisabled(), true, 'offline details are read-only');
      await page.locator('.control-panel-identity-actions button').last().click();
      assert.equal(await page.locator('.is-focused .agent-selector > input[type=checkbox]').isDisabled(), true, 'offline management is read-only');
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

const middle = async locator => {
  const rect = await locator.boundingBox();
  assert.ok(rect);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
};

async function drag(page, source, target, touch, expectOver = true) {
  const start = await middle(source);
  const end = await middle(target);
  if (touch) {
    const session = await page.context().newCDPSession(page);
    const send = (type, ...touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
    await send('touchStart', start);
    await send('touchMove', { x: start.x + 12, y: start.y });
    for (let i = 1; i <= 8; i++) await send('touchMove', {
      x: start.x + (end.x - start.x) * i / 8, y: start.y + (end.y - start.y) * i / 8,
    });
    if (expectOver) {
      await page.waitForFunction(el => el.classList.contains('is-over'), await target.elementHandle(), { timeout: 1000 });
    } else {
      await page.locator('.roster-ghost').waitFor();
    }
    await send('touchEnd');
    await session.detach();
  } else {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 10 });
    await page.locator('.is-dragging').first().waitFor();
    await page.mouse.up();
  }
  // dnd-kit consumes the synthetic click immediately following a pointer drop.
  await page.waitForTimeout(80);
}

for (const mobile of [false, true]) {
  const viewport = mobile ? { width: 390, height: 844, mobile, shell: true, theme: 'dark' } : { width: 1280, height: 800 };
  const entry = id => 'control-panel-' + (mobile ? 'menu-' : 'nav-') + id;
  const size = mobile ? 'phone' : 'desktop';

  test(size + ' ignores a drop on a group clipped below its scroll container', async () => {
    const { context, page, errors } = await open(viewport);
    try {
      page.setDefaultTimeout(4000);
      await page.getByTestId(entry('groups')).click();
      for (let i = 1; i <= 12; i++) {
        await page.locator('.roster-editor-create input').fill('Group ' + i);
        await page.locator('.roster-editor-create button').click();
      }
      const groups = page.locator('.roster-target');
      const before = await groups.allTextContents();
      const clipped = await groups.evaluateAll(rows => {
        const bottom = rows[0].parentElement.getBoundingClientRect().bottom;
        const footer = document.querySelector('.roster-editor-footer').getBoundingClientRect().top;
        return rows.findIndex(row => {
          const rect = row.getBoundingClientRect();
          return rect.top >= bottom && rect.top + rect.height / 2 < footer && row.querySelector('.roster-grip');
        });
      });
      assert.ok(clipped > 0, 'a hidden group rectangle extends into the visible editor');
      await drag(page, groups.first().locator('.roster-grip'), groups.nth(clipped), mobile, false);
      assert.deepEqual(await groups.allTextContents(), before);
      assert.equal(await page.locator('.roster-editor-header button').isDisabled(), true);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test(size + ' drags selected members as one draft and saves only on demand', async () => {
    const { context, page, errors } = await open(viewport);
    try {
      page.setDefaultTimeout(4000);
      await page.getByTestId(entry('groups')).click();
      await page.locator('.roster-editor.is-inline').waitFor();
      assert.equal(await page.locator('.roster-modal-backdrop').count(), 0);
      const members = page.locator('.roster-editor-member');
      const core = page.locator('.roster-target[data-roster-id="core"]');
      const handle = index => members.nth(index).locator('.roster-grip');
      const ids = await members.evaluateAll(rows => rows.map(row => row.dataset.rosterId));
      await members.nth(0).locator('input').check();
      await members.nth(1).locator('input').check();
      await page.screenshot({ path: path.join(shots, size + '-drag.png') });
      await drag(page, handle(0), core, mobile);
      await page.waitForFunction(() => document.querySelectorAll('.roster-editor-member').length === 4);
      assert.equal(await core.locator('small').textContent(), '2');
      assert.equal(await page.evaluate(() => window.__rosterSaveCalls || 0), 0);
      await core.locator('.roster-target-name').click();
      assert.equal(await members.count(), 2);
      await drag(page, handle(0), members.nth(1), mobile);
      assert.equal(await members.first().getAttribute('data-roster-id'), ids[1]);
      await page.locator('.roster-editor-header button').click();
      assert.equal(await members.first().getAttribute('data-roster-id'), ids[0]);
      if (mobile) {
        const nav = await page.locator('.mobile-bottom-nav').boundingBox();
        const footer = await page.locator('.roster-editor-footer').boundingBox();
        assert.ok(footer.y + footer.height <= nav.y + 1, 'save remains above phone navigation');
      }
      await page.locator('.roster-editor-footer button[data-ui-variant="primary"]').click();
      await page.waitForFunction(() => window.__saved);
      assert.deepEqual(await page.evaluate(() => window.__saved.groups[0].member_ids), ids.slice(0, 2));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test(size + ' previews a scoped command, preserves confirmation, and edits runtime fields', async () => {
    const { context, page, errors } = await open(viewport);
    try {
      page.setDefaultTimeout(4000);
      await page.getByTestId(entry('commands')).click();
      await page.locator('.command-categories button').filter({ hasText: 'Maintenance' }).click();
      assert.equal(await page.locator('.command-panel-grid button').count(), 1);
      await page.locator('.command-panel-grid button').click();
      const run = page.locator('.command-preview button');
      await page.screenshot({ path: path.join(shots, size + '-commands.png') });
      await run.click();
      await page.locator('[role="alertdialog"] button[data-ui-variant="secondary"]').click();
      assert.deepEqual(await page.evaluate(() => window.__commands), []);
      await page.locator('.command-panel-search').fill('version');
      await page.locator('.command-panel-grid button').click();
      await run.click();
      assert.deepEqual(await page.evaluate(() => window.__commands), ['/version']);
      if (mobile) await page.getByTestId('control-panel-back').click();
      await page.getByTestId(entry('system')).click();
      const panel = page.locator('.runtime-settings-panel');
      await panel.locator('summary').first().waitFor();
      await panel.locator('summary').last().click();
      await panel.locator('input').last().fill('18');
      await page.screenshot({ path: path.join(shots, size + '-runtime.png') });
      assert.equal(await panel.locator('[data-dirty]').count(), 1);
      assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

for (const [width, height, mobile] of [[360, 740, true], [390, 844, true], [1280, 800, false]]) {
  test(`Chinese directory filters keep status and inactive visibility independent at ${width}×${height}`, async () => {
    const { page, context, errors } = await open({ width, height, mobile, shell: mobile, language: 'zh-CN' });
    try {
      page.setDefaultTimeout(4000);
      if (mobile) await page.getByTestId('control-panel-menu-agents').tap();
      await page.getByRole('button', { name: '筛选', exact: true }).click();
      const options = page.locator('.control-panel-filter-options');
      const status = options.getByRole('group', { name: '全部' });
      const toggle = options.getByRole('checkbox', { name: '在聊天列表中显示停用的智能体' });
      const label = options.locator('.control-panel-inactive-preference');
      for (const mode of ['分组显示', '全局排序']) {
        await options.getByRole('button', { name: mode }).click();
        await label.scrollIntoViewIfNeeded();
        const box = await label.boundingBox();
        assert.ok(box.y + box.height <= (await status.boundingBox()).y, mode + ' status overlaps the preference');
        if (mobile) {
          assert.equal(await toggle.isChecked(), true);
          for (const [target, expected] of [[toggle, false], [label.locator('span'), true]]) {
            await target.tap();
            assert.equal(await toggle.isChecked(), expected);
            assert.equal(await status.locator('[aria-pressed=true]').innerText(), '全部');
          }
        } else {
          const lines = await status.getByRole('button').evaluateAll(buttons => buttons.map(button => {
            const range = document.createRange();
            range.selectNodeContents(button);
            return range.getClientRects().length;
          }));
          assert.deepEqual(lines, [1, 1, 1, 1], mode + ' wraps a status label');
        }
      }
      assert.equal(await status.getByRole('button', { name: '已启用' }).count(), 1);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('directory quick drag saves only when the target group is visible', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 520 });
  try {
    page.setDefaultTimeout(4000);
    await page.getByRole('button', { name: 'Adjust groups' }).click();
    const list = page.locator('.control-panel-scroll');
    const core = list.locator('[data-group-id="core"]');
    const handle = list.locator('.control-panel-agent-drag-handle').first();
    await core.evaluate(el => {
      const list = el.parentElement;
      list.scrollTop = el.getBoundingClientRect().bottom - list.getBoundingClientRect().top + 2;
    });
    assert.ok((await middle(core)).y < (await list.boundingBox()).y);
    await drag(page, handle, core, false);
    assert.equal(await page.evaluate(() => window.__rosterSaveCalls || 0), 0);
    await list.evaluate(el => { el.scrollTop = 0; });
    await drag(page, handle, core, false);
    await page.waitForFunction(() => window.__saved);
    assert.equal(await page.evaluate(() => window.__rosterSaveCalls), 1);
    assert.equal(await page.evaluate(() => window.__saved.groups[0].member_ids.length), 1);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.locator('.control-panel-search input').fill('core');
    assert.equal(await list.locator('.control-panel-agent-card').count(), 1);
    assert.equal(await core.locator('.control-panel-agent-card').getAttribute('data-agent-id'), 'agent-0');
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await page.getByRole('button', { name: 'Sorted', exact: true }).click();
    assert.equal(await list.locator('.control-panel-agent-card').getAttribute('data-agent-id'), 'agent-0');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('one directory handles search, density, selection, management and creation', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 800 });
  try {
    page.setDefaultTimeout(4000);
    await page.locator('.cp-view button').last().click();
    await page.locator('.density-compact .control-panel-search input').fill('agent-3');
    await page.locator('.control-panel-agent-card').click();
    await page.locator('.control-panel-search input').clear();
    await page.locator('.cp-inspector input[type=checkbox]').click();
    assert.deepEqual(await page.evaluate(() => window.__selection), { id: 'agent-3', checked: true });
    await page.locator('.cp-inspector .control-panel-identity-actions button').last().click();
    const row = page.locator('.control-panel-drawer .agent-selector');
    await row.waitFor({ state: 'visible' });
    assert.equal(await row.getAttribute('data-agent-id'), 'agent-3');
    await row.locator('.agent-actions-menu .agent-telegram-btn').first().waitFor();
    assert.equal(await row.locator('.agent-actions-trigger').count(), 0, 'no second Manage click');
    await page.screenshot({ path: path.join(shots, 'manage.png') });
    await page.locator('.control-panel-drawer-heading button').click();
    assert.equal(await page.locator('.cp-inspector h3').innerText(), 'Agent 3');
    assert.equal(await page.locator('.control-panel-agent-card[aria-pressed=true]').getAttribute('data-agent-id'), 'agent-3');
    await page.locator('.cp-heading button[data-ui-variant="primary"]').click();
    await page.locator('.agent-create-dialog').waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('keyboard drag reorders groups and members, Escape cancels a move, and no save is implied', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 820 });
  try {
    page.setDefaultTimeout(4000);
    await page.getByTestId('control-panel-nav-groups').click();
    await page.locator('.roster-editor-create input').fill('Research');
    await page.locator('.roster-editor-create button').click();
    const groups = page.locator('.roster-target');
    const keyboardDrag = async (grip, finish) => {
      await grip.focus();
      await page.keyboard.press('Space');
      await page.locator('.roster-ghost').waitFor();
      await page.waitForTimeout(70);
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(70);
      await page.keyboard.press(finish);
      await page.locator('.roster-ghost').waitFor({ state: 'detached' });
    };
    await keyboardDrag(groups.first().locator('.roster-grip'), 'Escape');
    assert.match(await groups.first().innerText(), /Core/);
    await keyboardDrag(groups.first().locator('.roster-grip'), 'Space');
    assert.match(await groups.first().innerText(), /Research/);
    await groups.last().locator('.roster-target-name').click();
    const members = page.locator('.roster-editor-member');
    await keyboardDrag(members.first().locator('.roster-grip'), 'Space');
    assert.match(await members.first().innerText(), /Agent 1/);
    assert.equal(await page.evaluate(() => window.__rosterSaveCalls || 0), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('directory, group editor, commands and runtime controls fit the phone shell across themes', async () => {
  const { context, page, errors } = await open({ width: 360, height: 740, mobile: true, shell: true });
  try {
    page.setDefaultTimeout(4000);
    for (const [entry, selector] of [
      ['agents', '.control-panel-agent-card'], ['groups', '.roster-editor-footer'],
      ['commands', '.command-panel-grid button'], ['system', '.runtime-settings-field-controls'],
    ]) {
      await page.getByTestId('control-panel-menu-' + entry).click();
      await page.locator(selector).first().waitFor();
      const failed = await page.evaluate(() => {
        const root = document.querySelector('.app');
        const results = [];
        for (const theme of ['bright', 'dark', 'cli', 'apple2', 'nintendo', 'win32', 'atm', 'whatsapp', 'wechat', 'telegram', 'teams', 'jp-green']) {
          root.className = 'app is-mobile theme-' + theme;
          const nav = document.querySelector('.mobile-bottom-nav');
          const overflow = [...document.querySelectorAll('.control-panel, .cp-directory-list, .control-panel-filter-bar, .roster-editor, .roster-editor-body, .command-workspace, .runtime-settings-panel')]
            .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className);
          const blocked = [...nav.querySelectorAll('button')].some(button => {
            const r = button.getBoundingClientRect();
            return !button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
          });
          if (overflow.length || blocked) results.push({ theme, overflow, blocked });
        }
        return results;
      });
      assert.deepEqual(failed, [], entry);
      await page.getByTestId('control-panel-back').click();
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
