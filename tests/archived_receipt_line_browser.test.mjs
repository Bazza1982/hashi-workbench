// Real-Chromium checks for the folded archived HChat receipt.
//
// The component tests can only see `hidden` and DOM order; they cannot see that
// the folded receipt still left a timestamp on its own row, or that a long
// sender label wrapped to three lines on a phone. These checks paint the real
// ChatTranscript with the real design-system CSS and measure the boxes.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createArchivedReceiptBrowserFixture } from './helpers/archivedReceiptBrowserFixture.mjs';

let browser;
let fixture;
before(async () => {
  fixture = await createArchivedReceiptBrowserFixture();
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

const READ_LAYOUT = () => {
  const round = value => Math.round(value * 10) / 10;
  const box = (element) => {
    const rect = element.getBoundingClientRect();
    return { width: round(rect.width), height: round(rect.height), top: round(rect.top) };
  };
  const bar = document.querySelector('[data-hchat-reply-archived="true"]');
  const label = bar.querySelector('.chat-archived-receipt-label');
  const message = bar.closest('.msg');
  const barStyle = getComputedStyle(bar);
  const messageStyle = getComputedStyle(message);
  const content = document.querySelector('.msg-content');
  return {
    bar: box(bar),
    label: box(label),
    message: box(message),
    lineHeight: round(Number.parseFloat(barStyle.lineHeight)),
    verticalPadding: round(Number.parseFloat(messageStyle.paddingTop)
      + Number.parseFloat(messageStyle.paddingBottom)),
    labelText: label.textContent,
    labelScrollWidth: label.scrollWidth,
    labelClientWidth: label.clientWidth,
    inlineTime: bar.querySelector('.chat-archived-receipt-time')?.textContent || null,
    footerTime: message.querySelector('.msg-footer .msg-time')?.textContent || null,
    bodyHidden: content.hidden,
    bodyText: content.textContent,
  };
};

async function open({ theme, width, height = 900, author }) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${fixture.base}/?theme=${theme}&author=${author}&lang=en`);
  await page.waitForFunction(() => window.fixtureReady === true);
  await page.waitForSelector('[data-hchat-reply-archived="true"]');
  return { context, page, errors };
}

const CASES = [
  { theme: 'dark', width: 1024, author: 'KQS' },
  { theme: 'dark', width: 320, author: 'workbench-maintenance' },
  { theme: 'telegram', width: 320, author: 'workbench-maintenance' },
];

for (const { theme, width, author } of CASES) {
  test(`a folded archived receipt paints one line (${theme}, ${width}px, ${author})`, async () => {
    const { context, page, errors } = await open({ theme, width, author });
    try {
      const layout = await page.evaluate(READ_LAYOUT);
      assert.equal(errors.length, 0, `no page errors: ${errors.join(' | ')}`);
      assert.equal(layout.bodyHidden, true, 'the peer reply starts folded');
      assert.equal(layout.footerTime, null, 'a folded receipt paints no second timestamp row');
      assert.ok(layout.inlineTime, 'the folded row still carries its timestamp');
      assert.ok(layout.bar.height <= layout.lineHeight + 1,
        `the folded bar is one text row (bar ${layout.bar.height}px, line ${layout.lineHeight}px)`);
      assert.ok(layout.message.height <= layout.bar.height + layout.verticalPadding + 12,
        `the bubble adds only its padding to that row (bubble ${layout.message.height}px, bar ${layout.bar.height}px, padding ${layout.verticalPadding}px)`);
      if (width <= 320) {
        assert.equal(layout.labelText, 'workbench-maintenance@LAB · Archived receipt · no action needed',
          'the full sender survives in the DOM even when the row is narrow');
        assert.ok(layout.labelScrollWidth > layout.labelClientWidth,
          `the long sender label is ellipsised instead of wrapped (${layout.labelScrollWidth}px in ${layout.labelClientWidth}px)`);
      }

      await page.click('[data-hchat-reply-archived="true"]');
      const opened = await page.evaluate(READ_LAYOUT);
      assert.equal(opened.bodyHidden, false, 'one click reveals the peer reply');
      assert.match(opened.bodyText, /The peer answered this in HChat/u);
      assert.ok(opened.footerTime, 'the opened receipt regains its footer timestamp');
      assert.equal(opened.inlineTime, null, 'the opened row does not repeat the time');

      await page.click('[data-hchat-reply-archived="true"]');
      assert.equal((await page.evaluate(READ_LAYOUT)).bodyHidden, true, 'a second click folds it back');
    } finally {
      await context.close();
    }
  });
}

// The short-window layout hides the author row to buy a fifth message. The
// archived receipt keeps its only way into the body in that row, so the rule
// must spare it: at 700px the toggle still carries a box and still opens.
test('a short window keeps the archived receipt toggle clickable', async () => {
  const { context, page, errors } = await open({ theme: 'telegram', width: 390, height: 700, author: 'workbench-maintenance@LAB' });
  try {
    const box = await page.locator('[data-hchat-reply-archived="true"]').boundingBox();
    assert.ok(box && box.height > 0, `the receipt toggle keeps a clickable box (${box?.height}px tall at 700px)`);
    await page.click('[data-hchat-reply-archived="true"]');
    const opened = await page.evaluate(READ_LAYOUT);
    assert.equal(opened.bodyHidden, false, 'the receipt body opens at 700px');
    assert.deepEqual(errors, [], 'the short window logs no page errors');
  } finally {
    await context.close();
  }
});
