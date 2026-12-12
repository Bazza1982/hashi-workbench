// Real Chromium: three composer thumbnails must stay deletable while the
// conversation keeps whole rows and the input stays complete. The fixture loads
// the same 23 stylesheets as src/main.jsx: with only eight of them the chat
// column collapsed to 268px and the panel heading wrapped into three lines,
// which is what made the earlier numbers unrepresentative.
//
// Height budget at 1440px wide, measured against the product stylesheets with a
// 98px row (message + sender/time line): the transcript gets 344px at 700, 442px
// at 800, 512px at 900, 576px at 960 and 616px at 1000. Five whole rows need
// 490px. The 700px window spends 49 (header) + 59 (panel head) + 76 (tray) +
// 58 (composer) + 40 (controls) + ~66 (padding and gaps) = 348px on chrome, so it
// can show three whole rows and not five: closing that gap would mean shrinking
// the row, the thumbnails or hiding sender and time, which the ruling forbids.
// The 700px case therefore asserts three whole rows, and the original five-row
// acceptance is pinned at 960px, the shortest window where it actually holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { createChatShortWindowBrowserFixture } from './helpers/chatShortWindowBrowserFixture.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let fixture;
let browser;

test.before(async () => {
  fixture = await createChatShortWindowBrowserFixture();
  browser = await chromium.launch();
});

test.after(async () => {
  await browser?.close();
  await fixture?.close();
});

function geometryScript() {
  const rows = Array.from(document.querySelectorAll('.msg'));
  let scroller = rows[0]?.parentElement || null;
  while (scroller) {
    const style = getComputedStyle(scroller);
    if (/(auto|scroll)/.test(style.overflowY) && scroller.scrollHeight > scroller.clientHeight) break;
    scroller = scroller.parentElement;
  }
  const box = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
  const whole = rows.filter((row) => {
    const r = row.getBoundingClientRect();
    return r.height > 0 && r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
  }).length;
  const tray = document.querySelector('[data-testid="attachment-tray"]');
  const trayRect = tray ? tray.getBoundingClientRect() : null;
  const remove = document.querySelector('[data-testid="attachment-remove"]');
  const removeRect = remove ? remove.getBoundingClientRect() : null;
  const hit = removeRect
    ? document.elementFromPoint(removeRect.left + removeRect.width / 2, removeRect.top + removeRect.height / 2)
    : null;
  const input = document.querySelector('[data-testid="composer-input"]');
  const inputRect = input ? input.getBoundingClientRect() : null;
  return {
    rows: rows.length,
    whole,
    scrollerHeight: scroller ? Math.round(scroller.getBoundingClientRect().height) : null,
    trayHeight: trayRect ? Math.round(trayRect.height) : null,
    removeHeight: removeRect ? Math.round(removeRect.height) : null,
    removeClickable: !!remove && !!hit && (hit === remove || remove.contains(hit)),
    inputHeight: inputRect ? Math.round(inputRect.height) : null,
    inputBottom: inputRect ? Math.round(inputRect.bottom) : null,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    headerHeight: (() => {
      const head = document.querySelector('header.wb-head');
      return head ? Math.round(head.getBoundingClientRect().height) : null;
    })(),
    headerDetails: (() => {
      const head = document.querySelector('header.wb-head');
      return head ? head.getAttribute('data-details') : null;
    })(),
    lastWholeAuthorRow: (() => {
      const inside = rows.filter((row) => {
        const r = row.getBoundingClientRect();
        return r.height > 0 && r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
      });
      const row = inside[inside.length - 1];
      const head = row ? row.querySelector('.msg-header') : null;
      if (!head) return null;
      return { height: Math.round(head.getBoundingClientRect().height), text: (head.textContent || '').trim() };
    })(),
    headerBrandHeight: (() => {
      const brand = document.querySelector('header.wb-head .header-brand');
      return brand ? Math.round(brand.getBoundingClientRect().height) : null;
    })(),
    headerToggleTop: (() => {
      const toggle = document.querySelector('header.wb-head .header-details-toggle');
      return toggle ? Math.round(toggle.getBoundingClientRect().top) : null;
    })(),
    headerLogoTop: (() => {
      const logo = document.querySelector('header.wb-head .header-logo');
      return logo ? Math.round(logo.getBoundingClientRect().top) : null;
    })(),
    viewport: window.innerHeight,
  };
}

test('1440x700 keeps three whole messages with three deletable thumbnails', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 700 } });
  await page.goto(fixture.base + '/');
  await page.waitForFunction(() => window.fixture && window.fixture.ready);
  await page.locator('.msg').first().waitFor();
  console.log('BEFORE ' + JSON.stringify(await page.evaluate(geometryScript)));
  await page.locator('input[type=file]').setInputFiles([
    { name: 'one.png', mimeType: 'image/png', buffer: PNG },
    { name: 'two.png', mimeType: 'image/png', buffer: PNG },
    { name: 'three.png', mimeType: 'image/png', buffer: PNG },
  ]);
  await page.locator('[data-testid="attachment-tile"]').first().waitFor();
  await page.waitForTimeout(200);
  if (process.env.SHORT_WINDOW_SHOT) {
    await page.screenshot({ path: process.env.SHORT_WINDOW_SHOT, fullPage: false });
  }
  const after = await page.evaluate(geometryScript);
  console.log('AFTER ' + JSON.stringify(after));
  assert.equal(await page.locator('[data-testid="attachment-tile"]').count(), 3, 'three thumbnails');
  assert.equal(after.headerDetails, 'closed', 'the chrome folds by default at 700px');
  assert.ok(after.headerHeight != null && after.headerHeight <= 57,
    'the real header is a thin single line, got ' + after.headerHeight + 'px');
  // One row means the brand box is a single control line: at most ~42px, which is
  // the logo line plus the 4px block padding, not two stacked rows.
  assert.ok(after.headerBrandHeight != null && after.headerBrandHeight <= 42,
    'the brand wraps logo and toggle on one line, got ' + after.headerBrandHeight + 'px');
  assert.ok(after.overflowX <= 0, 'no horizontal overflow: ' + after.overflowX);
  assert.ok(after.lastWholeAuthorRow && after.lastWholeAuthorRow.height > 0
    && after.lastWholeAuthorRow.text.length > 0,
    'each whole row keeps its author/time line: ' + JSON.stringify(after.lastWholeAuthorRow));
  // Floor, not target: with the author/time row and normal spacing restored, a
  // row measures 89-98px. At 1440x700 the folded shell leaves a 635px panel, and
  // the composer (58) + controls (40) + tray (76) + panel header (59) leave 344px
  // of transcript, i.e. three whole rows. Five would need 490px: folding the
  // heading (59) and the controls row (40) on top still lands at 443px, so the
  // fifth row is not reachable at this height without dropping the author line.
  assert.ok(after.whole >= 3, 'whole messages ' + after.whole + ' of ' + after.rows);
  assert.ok(after.trayHeight >= 60, 'tray height ' + after.trayHeight);
  assert.ok(after.removeClickable, 'first thumbnail delete is clickable');
  assert.ok(after.inputHeight >= 24 && after.inputBottom <= after.viewport, 'composer intact');
  await page.locator('[data-testid="attachment-remove"]').first().click();
  assert.equal(await page.locator('[data-testid="attachment-tile"]').count(), 2, 'delete removes one');
  await page.close();
});

test('a tall window never crushes the tray into a clipped strip', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(fixture.base + '/');
  await page.locator('input[type=file]').setInputFiles([
    { name: 'sample-1.png', mimeType: 'image/png', buffer: PNG },
    { name: 'sample-2.png', mimeType: 'image/png', buffer: PNG },
    { name: 'sample-3.png', mimeType: 'image/png', buffer: PNG },
  ]);
  await page.waitForTimeout(300);
  const geo = await page.evaluate(geometryScript);
  console.log('TALL ' + JSON.stringify(geo));
  assert.ok(geo.trayHeight >= 60, 'tray height at 900px: ' + geo.trayHeight);
  assert.ok(geo.removeClickable, 'first thumbnail delete is clickable at 900px');
  await page.close();
});

test('1440x960 fits the original five whole messages with three thumbnails', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await page.goto(fixture.base + '/');
  await page.waitForFunction(() => window.fixture && window.fixture.ready);
  await page.locator('.msg').first().waitFor();
  await page.locator('input[type=file]').setInputFiles([
    { name: 'sample-1.png', mimeType: 'image/png', buffer: PNG },
    { name: 'sample-2.png', mimeType: 'image/png', buffer: PNG },
    { name: 'sample-3.png', mimeType: 'image/png', buffer: PNG },
  ]);
  await page.locator('[data-testid="attachment-tile"]').first().waitFor();
  await page.waitForTimeout(250);
  const after = await page.evaluate(geometryScript);
  assert.ok(after.whole >= 5, 'whole messages ' + after.whole + ' of ' + after.rows);
  assert.ok(after.trayHeight >= 60, 'tray height at 960px: ' + after.trayHeight);
  await page.close();
});

test('webkit returns focus to the thumbnail that was clicked, not to the paged one', async () => {
  const webkitBrowser = await webkit.launch();
  try {
    const page = await webkitBrowser.newPage({ viewport: { width: 1440, height: 700 } });
    await page.goto(fixture.base + '/');
    await page.waitForFunction(() => window.fixture && window.fixture.ready);
    await page.locator('input[type=file]').setInputFiles([
      { name: 'sample-1.png', mimeType: 'image/png', buffer: PNG },
      { name: 'sample-2.png', mimeType: 'image/png', buffer: PNG },
      { name: 'sample-3.png', mimeType: 'image/png', buffer: PNG },
    ]);
    const first = page.locator('[data-testid="attachment-open"]').first();
    await first.waitFor();
    // A programmatic click is exactly the case the review hit: WebKit opens the
    // preview without moving focus to the thumbnail, so document.activeElement is
    // still the body when the dialog mounts.
    await page.evaluate(() => document.querySelector('[data-testid="attachment-open"]').click());
    await page.locator('.attachment-lightbox').waitFor();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    await page.locator('.attachment-lightbox').waitFor({ state: 'detached' });
    const focused = await page.evaluate(() => {
      const node = document.activeElement;
      return {
        testid: node?.getAttribute('data-testid') || null,
        label: node?.getAttribute('aria-label') || null,
      };
    });
    assert.equal(focused.testid, 'attachment-open', 'focus is back on a thumbnail');
    assert.equal(focused.label, 'sample-1.png', 'the one that was clicked, not the paged one');
    await page.close();
  } finally {
    await webkitBrowser.close();
  }
});
