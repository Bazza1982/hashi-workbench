// The file library's chrome: a light sidebar, one toolbar line, an explicit
// collection switch and a guide that turns collection on in one click. Every
// case mounts the real page (real store, real router, product stylesheets) and
// reads the settings back from the server, so a passing run means the switch a
// person flips is the flag the collector honours.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createFileLibraryBrowserFixture, mountTheme } from './helpers/themeSurfaceFixtures.mjs';

const THEMES = ['dark', 'bright', 'nintendo'];
const VIEWPORTS = { desktop: { width: 1400, height: 1000 }, mobile: { width: 390, height: 844 } };
const MACHINES = [
  { id: 'hashi4', display_name: 'HASHI4', enabled: true },
  { id: 'lab', display_name: 'LAB', enabled: true },
];
let browser, fixtures;

before(async () => {
  browser = await chromium.launch({ headless: true });
  fixtures = {
    two: await createFileLibraryBrowserFixture({ connections: MACHINES }),
    empty: await createFileLibraryBrowserFixture({ files: [], connections: MACHINES }),
    onMsi: await createFileLibraryBrowserFixture({ files: [], connections: MACHINES, active: 'lab' }),
    twoTabs: await createFileLibraryBrowserFixture({ files: [], active: 'lab', connections: MACHINES }),
  };
});

after(async () => {
  await browser?.close();
  for (const fixture of Object.values(fixtures || {})) await fixture.close();
});

async function open(t, { theme = 'dark', viewport = VIEWPORTS.desktop, library = 'two' } = {}) {
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.stack || error.message));
  t.after(async () => {
    assert.deepEqual(errors, []);
    await page.close();
  });
  await page.goto(`${fixtures[library].base}/?language=en`);
  await page.locator('.file-library-results').waitFor();
  await mountTheme(page, theme);
  return page;
}

const settings = async (page) => (await page.evaluate(() => fetch('/api/fileshare/library/status').then((r) => r.json()))).settings;
const opensSettings = async (page) => {
  await page.getByTestId('collection-summary').click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible' });
  return dialog;
};

for (const theme of THEMES) {
  for (const [label, viewport] of Object.entries(VIEWPORTS)) {
    test(`${theme} ${label}: the library chrome fits the viewport without bordered blocks`, async (t) => {
      const page = await open(t, { theme, viewport });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'no horizontal overflow');
      const items = page.locator('.file-library-sidebar .file-library-nav-item');
      assert.equal(await items.count(), 8, 'browse, sources and new folder are plain rows; the low-value save-view action is gone');
      assert.deepEqual(await items.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).borderTopWidth)), Array(8).fill('0px'));
      assert.equal(await page.getByTestId('collection-summary').getAttribute('data-state'), null, 'the capsule carries no collection state');
      assert.equal(await page.getByRole('searchbox', { name: 'Search files' }).count(), 1);
      assert.equal(await page.getByRole('button', { name: 'Interpret search' }).count(), 0, 'the interpret button is gone');
    });
  }
}

test('the settings dialog offers no collection switch and saves only what a person changed', async (t) => {
  const page = await open(t, { theme: 'bright' });
  const dialog = await opensSettings(page);
  assert.equal(await dialog.getByRole('switch', { name: 'Auto-collect chat attachments' }).count(), 0, 'the cross-machine collection switch is gone');
  assert.equal(await dialog.getByRole('checkbox', { name: 'HASHI4', exact: true }).count(), 0, 'the machine picker is gone');
  const indexing = dialog.getByRole('switch', { name: 'Content indexing' });
  assert.equal(await indexing.getAttribute('aria-checked'), 'false');
  await indexing.click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const saved = await settings(page);
  assert.equal('capture_paused' in saved, false, 'the server no longer stores a collection switch');
  assert.equal('capture_connections' in saved, false, 'the server no longer stores a machine scope');
  assert.equal(saved.content_paused, false, 'the edited switch still persists');
});

test('the summary button opens settings without claiming a collection state', async (t) => {
  const page = await open(t);
  const summary = page.getByTestId('collection-summary');
  await summary.waitFor();
  assert.equal(/is-(collecting|paused)/.test(await summary.getAttribute('class')), false, 'the capsule reports no paused/collecting state');
  assert.equal(await page.getByTestId('collection-guide').count(), 0, 'no guide card asks to switch collection on');
  const dialog = await opensSettings(page);
  await dialog.waitFor();
});

test('an empty library shows plain empty text instead of a guide', async (t) => {
  const page = await open(t, { library: 'empty' });
  await page.locator('.file-library-empty').waitFor();
  assert.equal(await page.getByTestId('collection-guide').count(), 0);
  assert.equal(await page.getByTestId('collection-summary').count(), 1, 'the settings entry stays reachable on an empty library');
});

test('a small library shows no dead pagination and the bulk bar only with a selection', async (t) => {
  const page = await open(t, { theme: 'nintendo' });
  assert.equal(await page.locator('.file-library-pagination').count(), 0);
  assert.equal(await page.locator('.fileshare-selection-bar').count(), 0);
  await page.getByRole('button', { name: 'Select this page', exact: true }).click();
  assert.equal(await page.locator('.fileshare-selection-bar').count(), 1);
  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  assert.equal(await page.locator('.fileshare-selection-bar').count(), 0);
});

// The dialog holds the settings it opened with. Anything the server saves meanwhile - in
// the other browser window, or picked up by the poll - must never be read as an edit made
// here, and must never travel back from the older draft.
const otherTabSaves = (page, change) => page.evaluate(async (payload) => {
  const status = await fetch('/api/fileshare/library/status').then((response) => response.json());
  const response = await fetch('/api/fileshare/library/settings', {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ change: payload, expected_revision: status.settings.revision }),
  });
  return { status: response.status, settings: (await response.json()).settings };
}, change);

test('a settings-only save carries just the edited field', async (t) => {
  const page = await open(t, { library: 'twoTabs' });
  const sent = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && request.url().includes('/library/settings')) sent.push(request.postDataJSON());
  });
  const dialog = await opensSettings(page);
  await dialog.getByRole('spinbutton').fill('60');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(sent.length, 1);
  const [request] = sent;
  assert.deepEqual(request.change, { trash_days: 60 }, 'a settings-only save carries just the edited field');
  const saved = await settings(page);
  assert.equal(saved.trash_days, 60, 'the edit this person made is saved');
  assert.equal('capture_paused' in saved, false, 'no collection switch travels back from any draft');
});

test('a write that lands after the last refresh is still a conflict', async (t) => {
  const page = await open(t, { library: 'twoTabs' });
  const dialog = await opensSettings(page);
  const other = await otherTabSaves(page, { content_paused: true });
  assert.equal(other.status, 200);
  const before = await settings(page);
  await dialog.getByRole('spinbutton').fill('60');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByTestId('fileshare-operation-error').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('fileshare-operation-error').innerText(), /changed on another device/i);
  assert.deepEqual(await settings(page), before, 'the refused save writes nothing at all');
});
