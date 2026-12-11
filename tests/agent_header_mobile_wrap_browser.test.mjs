// A phone header must not squeeze the agent name to make room for five icons.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createAgentHeaderBrowserFixture } from './helpers/agentHeaderBrowserFixture.mjs';

let fixture;
let browser;
before(async () => {
  fixture = await createAgentHeaderBrowserFixture();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

const DESKTOP = { viewport: { width: 1280, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };
const QUERY = '?name=Angie%EF%BC%88%E5%B0%8F%E8%93%89%EF%BC%89&agent=angie';

async function measure(options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(fixture.base + '/' + QUERY, { waitUntil: 'load' });
  await page.waitForFunction(() => window.fixture?.ready);
  const box = await page.evaluate(() => {
    const rect = selector => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const name = document.querySelector('.agent-name-button');
    return {
      title: rect('.panel-heading-row > .title'),
      calls: rect('.call-entry-buttons'),
      more: rect('.chat-agent-more-button'),
      row: rect('.panel-heading-row'),
      identity: rect('.chat-agent-identity'),
      calls_buttons: document.querySelectorAll('.chat-search-button, .call-entry-buttons button, .chat-agent-more-button').length,
      nameText: name?.textContent || '',
      nameClientWidth: name?.clientWidth || 0,
      nameScrollWidth: name?.scrollWidth || 0,
      viewport: window.innerWidth,
      pageScrollWidth: document.documentElement.scrollWidth,
    };
  });
  await context.close();
  assert.deepEqual(errors, [], 'the header must render without page errors');
  return box;
}

test('a phone gives the agent name its own line, with the icons underneath', async () => {
  const m = await measure(PHONE);
  assert.ok(m.title && m.calls && m.more, 'the header parts must exist');
  assert.ok(m.calls_buttons >= 5, 'the five header actions must be rendered, got ' + m.calls_buttons);
  assert.equal(m.nameText, 'Angie（小蓉）');
  assert.ok(m.nameScrollWidth <= m.nameClientWidth + 1,
    'the name must not be truncated, got ' + m.nameScrollWidth + ' > ' + m.nameClientWidth);
  assert.ok(m.calls.top >= m.title.bottom - 1,
    'the action icons must sit below the identity, got '+m.calls.top+' < '+m.title.bottom);
  assert.ok(m.more.top >= m.title.bottom - 1,
    'the more button must sit below the identity, got '+m.more.top+' < '+m.title.bottom);
  assert.ok(m.pageScrollWidth <= m.viewport + 1,
    'the header must not overflow sideways, got '+m.pageScrollWidth+' > '+m.viewport);
  assert.ok(m.calls.left >= 0 && m.calls.right <= m.viewport + 1, 'the icons stay inside the screen');
});

test('a desktop keeps the identity and the icons on the one line', async () => {
  const m = await measure(DESKTOP);
  assert.ok(m.title && m.calls && m.more, 'the header parts must exist');
  assert.ok(m.calls.top < m.title.bottom, 'the icons share the identity row on a wide screen');
  const centered = Math.abs(((m.calls.top + m.calls.bottom) / 2) - ((m.title.top + m.title.bottom) / 2));
  assert.ok(centered <= 12, 'the icons stay vertically aligned with the identity, drift '+centered);
  assert.ok(m.row.height <= 64, 'the desktop row stays a single line, got '+m.row.height);
});