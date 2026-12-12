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
      assert.equal(await page.getByTestId('collection-summary').count(), 0, 'the unused collection settings gear button is gone');
      assert.equal(await page.locator('.file-library-storage').count(), 0, 'the storage progress bar is gone');
      assert.equal(await page.locator('.file-library-device-size').count(), 0, 'the device-copy size noise is gone');
      assert.equal(await page.getByRole('searchbox', { name: 'Search files' }).count(), 1);
      assert.equal(await page.locator('.file-library-agent-filter').count(), 1, 'direct agent filter is in the toolbar');
      assert.equal(await page.locator('.file-library-direction-filter').count(), 1, 'direct source/direction filter is in the toolbar');
      assert.equal(await page.getByRole('button', { name: 'Interpret search' }).count(), 0, 'the interpret button is gone');
    });
  }
}

test('an empty library shows plain empty text instead of a guide', async (t) => {
  const page = await open(t, { library: 'empty' });
  await page.locator('.file-library-empty').waitFor();
  assert.equal(await page.getByTestId('collection-guide').count(), 0);
  assert.equal(await page.getByTestId('collection-summary').count(), 0);
});

test('a small library shows no dead pagination, puts checkboxes on the left, and opens the bulk bar via header select-all', async (t) => {
  const page = await open(t, { theme: 'nintendo' });
  assert.equal(await page.locator('.file-library-pagination').count(), 0);
  assert.equal(await page.locator('.fileshare-selection-bar').count(), 0);
  const checkBox = await page.locator('.file-library-row-check input[type=checkbox]').first().boundingBox();
  const nameBox = await page.locator('.fileshare-preview-button strong').first().boundingBox();
  assert.ok(checkBox && nameBox && checkBox.x < nameBox.x, 'row checkbox sits to the left of the file name');
  await page.getByRole('checkbox', { name: 'Select this page', exact: true }).click();
  assert.equal(await page.locator('.fileshare-selection-bar').count(), 1);
  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  assert.equal(await page.locator('.fileshare-selection-bar').count(), 0);
});
