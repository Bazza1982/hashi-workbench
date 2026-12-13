// Real Chromium: the composer attachments become one row of real thumbnails that
// open a lightbox, and the shell chrome folds away on short windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createChatCompactBrowserFixture } from './helpers/chatCompactBrowserFixture.mjs';

let fixture;
let browser;

test.before(async () => {
  fixture = await createChatCompactBrowserFixture();
  browser = await chromium.launch();
});

test.after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function openPage(path, viewport) {
  const page = await browser.newPage({ viewport });
  await page.goto(fixture.base + path);
  await page.waitForFunction(() => window.fixture?.ready);
  return page;
}

const box = async (page, selector) => page.locator(selector).first().boundingBox();

test('three image attachments take one row of 72x56 thumbnails, not a chip strip', async () => {
  const page = await openPage('/?case=tray', { width: 1440, height: 700 });
  try {
    assert.equal(await page.locator('[data-testid="attachment-tile"]').count(), 3);
    const tray = await box(page, '[data-testid="attachment-tray"]');
    assert.ok(tray.height <= 76, 'tray height ' + tray.height + ' stays under the 76px budget');

    for (const tile of await page.locator('[data-testid="attachment-tile"]').all()) {
      const size = await tile.boundingBox();
      assert.ok(Math.abs(size.width - 72) <= 1, 'tile width ' + size.width);
      assert.ok(Math.abs(size.height - 56) <= 1, 'tile height ' + size.height);
    }

    await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="attachment-tile"] img')).every((img) => img.complete && img.naturalWidth > 0));
    const images = await page.locator('[data-testid="attachment-tile"] img').evaluateAll(
      (nodes) => nodes.map((node) => ({ src: node.getAttribute('src') || '', width: node.naturalWidth })),
    );
    assert.equal(images.length, 3);
    for (const image of images) {
      assert.ok(image.src.startsWith('data:image'), 'the tile draws a real image, got ' + image.src);
      assert.ok(image.width > 0, 'the image actually decoded');
    }

    const text = await page.locator('[data-testid="attachment-tray"]').innerText();
    assert.ok(!/Uploaded attachments sync/i.test(text), 'the sync sentence is gone');
    assert.ok(!/garden\.png/i.test(text), 'file names moved to the tooltip');
    assert.equal(await page.locator('[data-testid="attachment-open"]').first().getAttribute('title'), 'garden.png');
  } finally {
    await page.close();
  }
});

test('a thumbnail opens the lightbox, arrows and Escape work and delete removes the file', async () => {
  const page = await openPage('/?case=tray', { width: 1440, height: 700 });
  try {
    await page.locator('[data-testid="attachment-open"]').first().click();
    await page.locator('[data-testid="attachment-lightbox"]').waitFor();
    assert.equal(await page.locator('[data-testid="attachment-lightbox"]').getAttribute('aria-label'), 'garden.png');
    assert.ok(await page.locator('.attachment-lightbox-image').evaluate((node) => node.naturalWidth) > 0);

    await page.keyboard.press('ArrowRight');
    assert.match(await page.locator('.attachment-lightbox-count').innerText(), /2\s*\/\s*3/);

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="attachment-lightbox"]'));

    await page.locator('[data-testid="attachment-open"]').first().click();
    await page.locator('[data-testid="attachment-lightbox"]').waitFor();
    await page.locator('[data-testid="attachment-lightbox-delete"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="attachment-tile"]').length === 2);
    await page.keyboard.press('Escape');

    await page.locator('[data-testid="attachment-open"]').nth(1).click();
    await page.locator('[data-testid="attachment-lightbox"]').waitFor();
    await page.mouse.click(4, 4);
    await page.waitForFunction(() => !document.querySelector('[data-testid="attachment-lightbox"]'));
  } finally {
    await page.close();
  }
});

test('a short window folds the shell chrome into one thin row that opens on demand', async () => {
  const page = await openPage('/?case=shell', { width: 1440, height: 560 });
  try {
    const toggle = page.locator('[data-testid="header-details-toggle"]');
    assert.ok(await toggle.isVisible(), 'the fold toggle is visible on a short window');
    const header = await box(page, 'header.wb-head');
    assert.ok(header.height <= 64, 'folded header height ' + header.height);
    const foldDisplay = () => page.evaluate(() => {
      const node = document.querySelector('header.wb-head .header-right');
      return node ? getComputedStyle(node).display : 'missing';
    });
    assert.equal(await foldDisplay(), 'none', 'toolbar folded away');
    assert.equal(await page.locator('header.wb-head .tagline-jp').count(), 0, 'the retired tagline is gone');

    await toggle.click();
    await page.waitForFunction(() => document.querySelector('header.wb-head')?.dataset.details === 'open');
    assert.notEqual(await foldDisplay(), 'none', 'the toolbar comes back');
    const expanded = await box(page, 'header.wb-head');
    assert.ok(expanded.height > header.height, 'expanding gives the toolbar back');

    const controls = page.locator('.panel-header .runtime-controls');
    assert.equal(await controls.isVisible(), false, 'the runtime row starts folded');
    await page.locator('[data-testid="runtime-controls-toggle"]').click();
    assert.equal(await controls.isVisible(), true, 'clicking the controls toggle expands the sibling runtime row');
  } finally {
    await page.close();
  }
});

test('a normal desktop window keeps the whole header and hides both fold toggles', async () => {
  const page = await openPage('/?case=shell', { width: 1440, height: 900 });
  try {
    assert.equal(await page.locator('[data-testid="header-details-toggle"]').count(), 0);
    assert.equal(await page.locator('[data-testid="runtime-controls-toggle"]').count(), 0);
    const tallDisplay = await page.evaluate(() => {
      const node = document.querySelector('header.wb-head .header-right');
      return node ? getComputedStyle(node).display : 'missing';
    });
    assert.notEqual(tallDisplay, 'none', 'a normal desktop window keeps the toolbar');
    assert.equal(await page.locator('.panel-header .runtime-controls').isVisible(), true);
  } finally {
    await page.close();
  }
});

test('a phone keeps the thumbnails at 72px without side-scrolling the page', async () => {
  const page = await openPage('/?case=tray', { width: 390, height: 844 });
  try {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, 'page overflow ' + overflow);
    const tile = await box(page, '[data-testid="attachment-tile"]');
    assert.ok(Math.abs(tile.width - 72) <= 1, 'phone tile width ' + tile.width);
    const tray = await box(page, '[data-testid="attachment-tray"]');
    assert.ok(tray.height <= 76, 'phone tray height ' + tray.height);
  } finally {
    await page.close();
  }
});

test('.app.is-regular coarse pointer keeps remove buttons circular, images unstretched, and no draft-sync spacer row', async () => {
  const context = await browser.newContext({ viewport: { width: 960, height: 700 }, hasTouch: true });
  const page = await context.newPage();
  try {
    await page.goto(fixture.base + '/?case=regular');
    await page.waitForFunction(() => window.fixture?.ready);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="attachment-tile"] img')).every((img) => img.complete && img.naturalWidth > 0));

    const tray = await box(page, '[data-testid="attachment-tray"]');
    const composer = await box(page, '[data-testid="composer-input"]');
    assert.ok(tray.height <= 76, 'regular tray height ' + tray.height + ' <= 76');
    assert.ok(Math.abs(tray.x - composer.x) <= 2, 'tray left-aligns with composer: ' + tray.x + ' vs ' + composer.x);

    // Remove buttons stay a crisp 20x20 circle even under .app.is-regular coarse pointer.
    for (const btn of await page.locator('[data-testid="attachment-remove"]').all()) {
      const rect = await btn.boundingBox();
      assert.ok(Math.abs(rect.width - rect.height) <= 1, 'remove button circular: ' + rect.width + 'x' + rect.height);
      assert.ok(rect.width >= 18 && rect.width <= 22, 'remove button width ' + rect.width);
    }

    // Thumbnails use object-fit: cover inside a rounded opener button without aspect-ratio stretching.
    const thumbs = await page.locator('.attachment-tile-open').evaluateAll((nodes) => nodes.map((btn) => {
      const img = btn.querySelector('img');
      const btnStyle = getComputedStyle(btn);
      const imgStyle = img ? getComputedStyle(img) : null;
      return {
        borderRadius: parseFloat(btnStyle.borderRadius) || 0,
        objectFit: imgStyle?.objectFit || '',
        naturalWidth: img?.naturalWidth || 0,
        naturalHeight: img?.naturalHeight || 0,
      };
    }));
    assert.equal(thumbs.length, 3);
    for (const thumb of thumbs) {
      assert.ok(thumb.borderRadius >= 6, 'tile border-radius ' + thumb.borderRadius);
      assert.equal(thumb.objectFit, 'cover', 'thumbnail uses object-fit: cover');
      assert.ok(thumb.naturalWidth > 0 && thumb.naturalHeight > 0, 'image decoded');
    }

    // No standalone Syncing draft... row between tray and composer.
    const panelText = await page.locator('.panel').innerText();
    assert.ok(!/Syncing draft/i.test(panelText), 'no Syncing draft text in panel');
    assert.equal(await page.locator('.composer-draft-status').count(), 0, 'no standalone draft-status row');
    assert.ok(composer.y - (tray.y + tray.height) <= 20, 'tray sits directly above composer without spacer row');

    // Lightbox icon buttons also stay circular under .app.is-regular coarse pointer.
    await page.locator('[data-testid="attachment-open"]').first().click();
    await page.locator('[data-testid="attachment-lightbox"]').waitFor();
    for (const selector of ['[data-testid="attachment-lightbox-delete"]', '[data-testid="attachment-lightbox-close"]', '[data-testid="attachment-lightbox-next"]']) {
      const rect = await box(page, selector);
      assert.ok(Math.abs(rect.width - rect.height) <= 1, selector + ' stays circular: ' + rect.width + 'x' + rect.height);
    }
  } finally {
    await context.close();
  }
});

test('shrinking a desktop window to 560px folds the chrome without a reload', async () => {
  const page = await openPage('/?case=shell', { width: 1440, height: 900 });
  try {
    const header = page.locator('header.wb-head');
    assert.equal(await header.getAttribute('data-details'), 'open');
    assert.equal(await page.locator('[data-testid="header-details-toggle"]').count(), 0);

    await page.setViewportSize({ width: 1440, height: 560 });
    await page.waitForFunction(() => document.querySelector('header.wb-head')?.dataset.details === 'closed');
    const folded = await box(page, 'header.wb-head');
    assert.ok(folded.height <= 64, 'folded header height after resize ' + folded.height);
    assert.equal(await page.locator('header.wb-head .header-right').evaluate((n) => getComputedStyle(n).display), 'none');

    // A short window still opens on demand, and that choice survives a resize
    // that stays inside the same regime.
    await page.locator('[data-testid="header-details-toggle"]').click();
    await page.waitForFunction(() => document.querySelector('header.wb-head')?.dataset.details === 'open');
    await page.setViewportSize({ width: 1440, height: 600 });
    assert.equal(await header.getAttribute('data-details'), 'open', 'the manual expansion survives a resize inside the short regime');
  } finally {
    await page.close();
  }
});

test('the lightbox keeps the keyboard inside and hands focus back to the tray', async () => {
  const page = await openPage('/?case=tray', { width: 1440, height: 700 });
  try {
    await page.locator('[data-testid="attachment-open"]').first().click();
    const dialog = page.locator('[data-testid="attachment-lightbox"]');
    await dialog.waitFor();
    const inside = () => page.evaluate(() => {
      const root = document.querySelector('[data-testid="attachment-lightbox"]');
      return Boolean(root && root.contains(document.activeElement));
    });
    for (let i = 0; i < 6; i += 1) await page.keyboard.press('Tab');
    assert.equal(await inside(), true, 'Tab stays inside the dialog instead of reaching the tray behind it');
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+Tab');
    assert.equal(await inside(), true, 'Shift+Tab stays inside the dialog too');

    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    const restored = await page.evaluate(() => ({
      testid: document.activeElement?.getAttribute('data-testid') || '',
      label: document.activeElement?.getAttribute('aria-label') || '',
    }));
    assert.equal(restored.testid, 'attachment-open', 'Escape returns focus to the thumbnail that opened the preview');
    assert.equal(restored.label, 'garden.png');

    // Deleting the previewed file hands focus to a neighbour, never to the mask.
    await page.locator('[data-testid="attachment-open"]').nth(1).click();
    await dialog.waitFor();
    await page.locator('[data-testid="attachment-lightbox-delete"]').click();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    const afterDelete = await page.evaluate(() => ({
      testid: document.activeElement?.getAttribute('data-testid') || '',
      inTray: Boolean(document.querySelector('[data-testid="attachment-tray"]')?.contains(document.activeElement)),
    }));
    assert.equal(afterDelete.testid, 'attachment-open', 'focus lands on a neighbouring thumbnail after a delete');
    assert.equal(afterDelete.inTray, true);
    assert.equal(await page.locator('[data-testid="attachment-tile"]').count(), 2);
  } finally {
    await page.close();
  }
});

test('paging inside the preview still hands the keyboard back to the thumbnail that opened it', async () => {
  const page = await openPage('/?case=tray', { width: 1440, height: 700 });
  try {
    const trigger = page.locator('[data-testid="attachment-open"]').first();
    assert.equal(await trigger.getAttribute('title'), 'garden.png');
    await trigger.click();
    await page.locator('[data-testid="attachment-lightbox"]').waitFor();
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.attachment-lightbox-image')?.alt === 'harbour.png');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="attachment-lightbox"]'));
    const focused = await page.evaluate(() => {
      const node = document.activeElement;
      const tile = node?.closest?.('[data-attachment-id]');
      return { title: node?.getAttribute?.('title') || '', id: tile?.dataset?.attachmentId || '' };
    });
    assert.equal(focused.title, 'garden.png', 'focus returns to the thumbnail that opened the preview');
    assert.notEqual(focused.id, '', 'the focus target is still a thumbnail in the tray');
  } finally {
    await page.close();
  }
});

test('mobile chat grid places .attachment-tray full-width right above the composer with unclipped circular remove buttons', async () => {
  const page = await openPage('/?case=mobile-chat', { width: 390, height: 844 });
  try {
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="attachment-tile"] img')).every((img) => img.complete && img.naturalWidth > 0));

    const panel = await box(page, '[data-testid="mobile-chat-panel"]');
    const header = await box(page, '[data-testid="mobile-chat-header"]');
    const tray = await box(page, '[data-testid="attachment-tray"]');
    const composer = await box(page, '[data-testid="composer-input"]');

    // Full width of the mobile panel (minus horizontal padding), NOT trapped in the 48px col 1 cell.
    assert.ok(tray.width >= panel.width - 40, 'mobile tray spans full width: ' + tray.width + ' vs panel ' + panel.width);
    // Positioned right above the composer, well below the top header.
    assert.ok(tray.y > header.y + header.height + 200, 'mobile tray sits near bottom above composer, not at top-left: tray.y=' + tray.y);
    assert.ok(tray.y + tray.height <= composer.y + 1, 'mobile tray sits above composer: tray bottom=' + (tray.y + tray.height) + ' composer.y=' + composer.y);
    assert.ok(composer.y - (tray.y + tray.height) <= 16, 'mobile tray sits directly above composer: gap=' + (composer.y - (tray.y + tray.height)));

    // All 3 thumbnails are 72x56 and fully visible horizontally.
    const tiles = await page.locator('[data-testid="attachment-tile"]').all();
    assert.equal(tiles.length, 3);
    for (const tile of tiles) {
      const rect = await tile.boundingBox();
      assert.ok(Math.abs(rect.width - 72) <= 1, 'mobile tile width ' + rect.width);
      assert.ok(Math.abs(rect.height - 56) <= 1, 'mobile tile height ' + rect.height);
      assert.ok(rect.x + rect.width <= tray.x + tray.width + 1, 'tile fits horizontally inside tray');
    }

    // All 3 circular × remove buttons stay 22x22 and unclipped inside tray bounds.
    const removes = await page.locator('[data-testid="attachment-remove"]').all();
    assert.equal(removes.length, 3);
    for (const btn of removes) {
      const rect = await btn.boundingBox();
      assert.ok(Math.abs(rect.width - 22) <= 1 && Math.abs(rect.height - 22) <= 1, 'mobile remove button 22x22: ' + rect.width + 'x' + rect.height);
      assert.ok(rect.y >= tray.y - 1, 'remove button top is not clipped by tray top: btn.y=' + rect.y + ' tray.y=' + tray.y);
      assert.ok(rect.x + rect.width <= tray.x + tray.width + 1, 'remove button right is not clipped by tray right');
    }

    // Clicking × removes a thumbnail cleanly.
    await page.locator('[data-testid="attachment-remove"]').first().click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="attachment-tile"]').length === 2);

    // Short / keyboard-open mobile height (<= 600px) keeps the tray unclipped above the composer.
    await page.setViewportSize({ width: 390, height: 540 });
    const shortTray = await box(page, '[data-testid="attachment-tray"]');
    const shortComposer = await box(page, '[data-testid="composer-input"]');
    assert.ok(shortTray.height >= 64, 'short-height mobile tray stays unclipped: height=' + shortTray.height);
    assert.ok(shortTray.y + shortTray.height <= shortComposer.y + 1, 'short-height mobile tray stays above composer');
  } finally {
    await page.close();
  }
});
