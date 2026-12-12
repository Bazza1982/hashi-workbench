// Real Chromium at 1440x700: three composer thumbnails must stay deletable while
// the conversation keeps at least five whole rows and the input stays complete.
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
    viewport: window.innerHeight,
  };
}

test('1440x700 keeps five whole messages with three deletable thumbnails', async () => {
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
  const after = await page.evaluate(geometryScript);
  console.log('AFTER ' + JSON.stringify(after));
  assert.equal(await page.locator('[data-testid="attachment-tile"]').count(), 3, 'three thumbnails');
  assert.ok(after.overflowX <= 0, 'no horizontal overflow: ' + after.overflowX);
  assert.ok(after.whole >= 5, 'whole messages ' + after.whole + ' of ' + after.rows);
  assert.ok(after.trayHeight >= 60, 'tray height ' + after.trayHeight);
  assert.ok(after.removeClickable, 'first thumbnail delete is clickable');
  assert.ok(after.inputHeight >= 24 && after.inputBottom <= after.viewport, 'composer intact');
  await page.locator('[data-testid="attachment-remove"]').first().click();
  assert.equal(await page.locator('[data-testid="attachment-tile"]').count(), 2, 'delete removes one');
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
