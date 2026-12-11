// Multi-theme contrast audit of the surfaces the visual report named, measured
// in a real browser against the real markup and design-system CSS (only the
// network is stubbed). Dark, Light (bright) and FC (nintendo) are the three
// themes the report covered, and each surface is opened the way a person opens
// it: the header with the Remote diagnostics popover, Chat Mode with a selected
// conversation row, the Operations Console, System Settings, the file library
// with its Filters and Collection dialogs, the Canvas node inspector and the
// Remote Desktop floating dock.
//
// The probe reads each label's *own* painted background, parses color-mix()
// surfaces and measures labels that sit beside an icon - see
// tests/theme_contrast_probe.test.mjs for the two white-on-white samples it is
// proven to catch.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { surfaceContrast } from './helpers/contrastProbe.mjs';
import { createDiagnosticsChipFixture } from './helpers/diagnosticsChipBrowserFixture.mjs';
import { createChatPanelLayoutBrowserFixture } from './helpers/chatPanelLayoutBrowserFixture.mjs';
import { createMinatoConsoleBrowserFixture } from './helpers/minatoConsoleBrowserFixture.mjs';
import {
  createCanvasBrowserFixture,
  createFileLibraryBrowserFixture,
  createRemoteDesktopBrowserFixture,
  createSettingsBrowserFixture,
  mountTheme,
} from './helpers/themeSurfaceFixtures.mjs';

const THEMES = ['dark', 'bright', 'nintendo'];
const THRESHOLD = 4.5;
const VIEWPORT = { width: 1440, height: 900 };

let browser;
let fixtures;
before(async () => {
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  const [diagnostics, chat, console, settings, library, canvas, desktop] = await Promise.all([
    createDiagnosticsChipFixture(),
    createChatPanelLayoutBrowserFixture(),
    createMinatoConsoleBrowserFixture(),
    createSettingsBrowserFixture(),
    createFileLibraryBrowserFixture(),
    createCanvasBrowserFixture(),
    createRemoteDesktopBrowserFixture(),
  ]);
  fixtures = { diagnostics, chat, console, settings, library, canvas, desktop };
});
after(async () => {
  await browser?.close();
  await Promise.all(Object.values(fixtures || {}).map((fixture) => fixture?.close()));
});

async function open(url, readySelector) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  if (readySelector) await page.locator(readySelector).first().waitFor({ state: 'visible' });
  return { context, page, errors };
}

// Every surface is measured the same way: the theme must be the one we asked
// for, at least one label must have been measured (so an empty page cannot pass
// silently), and no label may fall below the threshold.
async function measure(page, theme, surface, t) {
  const state = await page.evaluate(surfaceContrast, THRESHOLD);
  assert.ok(!state.error, state.error);
  assert.match(state.themeClass, new RegExp(`theme-${theme}`), `${theme} ${surface}: the page paints the requested theme`);
  assert.ok(state.measured > 0, `${theme} ${surface}: no labels were measured`);
  assert.deepEqual(state.failures, [],
    `${theme} ${surface}: ${state.failures.length} labels fall below ${THRESHOLD}:1 ${JSON.stringify(state.failures)}`);
  t?.diagnostic(`${theme} ${surface}: ${state.measured} labels measured, all >= ${THRESHOLD}:1`);
  return state;
}

// Three of these surfaces were mounted without the product entry's stylesheets,
// so `--ui-surface-app`, `--ui-text-primary` and `--ui-accent` were empty and
// every theme painted the same hard-coded fallback - a passing probe proved
// nothing there. These assertions read the tokens and a real control's computed
// colours in all three themes: each token must resolve, and both the tokens and
// the painted colours must differ per theme.
const THEME_TOKENS = ['--ui-surface-app', '--ui-text-primary', '--ui-accent'];

async function paintedTheme(page, selector) {
  return page.evaluate(([tokenNames, target]) => {
    const root = document.querySelector('.app');
    const element = document.querySelector(target);
    if (!element) return { missing: target };
    const rootStyle = getComputedStyle(root);
    const style = getComputedStyle(element);
    return {
      themeClass: root.className,
      tokens: Object.fromEntries(tokenNames.map((name) => [name, rootStyle.getPropertyValue(name).trim()])),
      colors: [style.color, style.backgroundColor, style.borderTopColor].join(' | '),
    };
  }, [THEME_TOKENS, selector]);
}

async function assertProductThemePainting(page, theme, surface, selector, t) {
  const byTheme = new Map();
  for (const name of THEMES) {
    await mountTheme(page, name);
    const state = await paintedTheme(page, selector);
    assert.ok(!state.missing, `${name} ${surface}: ${state.missing} is not on the page`);
    assert.match(state.themeClass, new RegExp(`theme-${name}`), `${name} ${surface}: paints the requested theme`);
    for (const token of THEME_TOKENS) {
      assert.ok(state.tokens[token],
        `${name} ${surface}: ${token} is empty - the fixture is not loading the product stylesheets`);
    }
    byTheme.set(name, state);
  }
  const surfaceApp = THEMES.map((name) => byTheme.get(name).tokens['--ui-surface-app']);
  assert.equal(new Set(surfaceApp).size, THEMES.length,
    `${surface}: --ui-surface-app must differ per theme, got ${JSON.stringify(surfaceApp)}`);
  const colors = THEMES.map((name) => [name, byTheme.get(name).colors]);
  assert.equal(new Set(colors.map(([, value]) => value)).size, THEMES.length,
    `${surface} ${selector}: painted colours must differ per theme, got ${JSON.stringify(colors)}`);
  t?.diagnostic(`${surface} ${selector}: ` + THEMES.map((name) => {
    const state = byTheme.get(name);
    return `${name} surface-app ${state.tokens['--ui-surface-app']} accent ${state.tokens['--ui-accent']} painted ${state.colors}`;
  }).join(' | '));
  await mountTheme(page, theme);
  return byTheme;
}

for (const theme of THEMES) {
  // The report: "the currently selected item (e.g. HASHI4) is white on white".
  test(`${theme}: the diagnostics popover and its selected target stay readable`, async (t) => {
    const { context, page, errors } = await open(`${fixtures.diagnostics.base}/?theme=${theme}`);
    try {
      await page.waitForFunction(() => window.fixture?.ready === true);
      await page.locator('.hashi-diagnostics-toggle').click();
      await page.locator('.hashi-diagnostics-panel').waitFor({ state: 'visible' });
      const state = await measure(page, theme, 'the diagnostics popover', t);
      assert.ok(state.selected, 'a diagnostics target is selected');
      assert.ok(state.selected.ratio >= THRESHOLD,
        `${theme}: selected target label ${state.selected.color} on ${state.selected.background} is ${state.selected.ratio}:1`);
      assert.notEqual(state.selected.color.toLowerCase(), state.selected.background.toLowerCase(),
        `${theme}: the selected target paints its label the same colour as its surface`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  // The chat list is where the retro palettes painted muted text on the accent
  // selected surface, so the selected row is measured, not just the page.
  test(`${theme}: every chat label, selected rows included, stays readable`, async (t) => {
    const { context, page, errors } = await open(
      `${fixtures.chat.base}/?collapse=none&theme=${theme}&lang=en`,
      '.telegram-chat-row, .telegram-chat-item, [data-conversation-id]',
    );
    try {
      await page.waitForFunction(() => window.fixtureReady === true);
      await measure(page, theme, 'the chat panel', t);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  // Operations Console (Minato): three operating panels on the real page.
  test(`${theme}: the Operations Console panels and decisions stay readable`, async (t) => {
    const { context, page, errors } = await open(
      `${fixtures.console.base}/?lang=en&theme=${theme}`,
      '[data-minato-console="operations"]',
    );
    try {
      await page.locator('.minato-canvas').first().waitFor({ state: 'visible' });
      await measure(page, theme, 'the Operations Console', t);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  // System Settings: every control, switch and hint in one panel.
  test(`${theme}: every System Settings control and hint stays readable`, async (t) => {
    const { context, page, errors } = await open(`${fixtures.settings.base}/?mode=loopback`);
    try {
      await page.waitForFunction(() => window.fixture?.ready === true);
      await page.locator('.system-settings-panel').waitFor({ state: 'visible' });
      await mountTheme(page, theme);
      await measure(page, theme, 'System Settings', t);
      await assertProductThemePainting(page, theme, 'System Settings', '.system-settings-panel', t);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  // File library: the selected sidebar view uses a color-mix() surface, and the
  // Filters / Collection dialogs are the two popovers the report asked for.
  test(`${theme}: the file library, its Filters and Collection dialogs stay readable`, async (t) => {
    const { context, page, errors } = await open(`${fixtures.library.base}/?language=en`, '.file-library-results');
    try {
      await mountTheme(page, theme);
      await page.locator('.file-library-sidebar [aria-current="true"]').first().waitFor({ state: 'visible' });
      await measure(page, theme, 'the file library', t);
      await page.getByRole('button', { name: 'Filters', exact: true }).click();
      const filters = page.getByRole('dialog');
      await filters.waitFor({ state: 'visible' });
      await measure(page, theme, 'the Filters dialog', t);
      await assertProductThemePainting(page, theme, 'the Filters dialog', 'dialog[open]', t);
      await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
      await filters.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: 'Collection settings', exact: true }).click();
      const collection = page.getByRole('dialog');
      await collection.waitFor({ state: 'visible' });
      await measure(page, theme, 'the Collection settings dialog', t);
      await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
      await collection.waitFor({ state: 'detached' });
      await assertProductThemePainting(page, theme, 'the file library', '.file-library-sidebar [aria-current="true"]', t);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  // Canvas: a seeded workflow block, selected so the node inspector (the node
  // editing panel) is open and measured.
  test(`${theme}: the Canvas node inspector stays readable`, async (t) => {
    const { context, page, errors } = await open(`${fixtures.canvas.base}/?theme=${theme}`, '.react-flow__node');
    try {
      await page.locator('.react-flow__node').first().click();
      await page.locator('.canvas-inspector').waitFor({ state: 'visible' });
      await measure(page, theme, 'the Canvas node inspector', t);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  // Remote Desktop: the floating dock is painted with color-mix() surfaces, and
  // "More" opens a second panel of the same kind.
  test(`${theme}: the Remote Desktop floating dock stays readable`, async (t) => {
    const { context, page, errors } = await open(`${fixtures.desktop.base}`, '.vd-surface img');
    try {
      await mountTheme(page, theme);
      const reveal = page.locator('.vd-fullscreen-handle');
      await reveal.waitFor({ state: 'visible', timeout: 5000 });
      if (await reveal.getAttribute('aria-expanded') !== 'true') await reveal.click();
      await page.locator('.vd-dock-panel').waitFor({ state: 'visible' });
      await measure(page, theme, 'the Remote Desktop dock', t);
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.locator('.vd-dock-extra').waitFor({ state: 'visible' });
      await measure(page, theme, 'the Remote Desktop dock (More)', t);
      await assertProductThemePainting(page, theme, 'the Remote Desktop dock', '.vd-dock-panel', t);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}
