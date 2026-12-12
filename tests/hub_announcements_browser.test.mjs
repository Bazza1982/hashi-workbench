// The footer ticker follows the Hub when there is one, and vanishes quietly when there is not.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createHubAnnouncementsBrowserFixture } from './helpers/hubAnnouncementsBrowserFixture.mjs';

const EVIDENCE = 'D:/Projects/.nonproduction/lane2';
const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

let fixture;
let browser;

before(async () => {
  fixture = await createHubAnnouncementsBrowserFixture();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function open(options, answer) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.route('**/__hub/announcements*', async route => {
    requests.push(route.request().url());
    const body = answer(requests.length, route.request().url());
    if (!body) {
      await route.fulfill({ status: 404, contentType: 'text/html', body: 'not a hub page' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto(fixture.base + '/');
  return { context, page, errors, requests };
}

const live = (count, url) => {
  if (url.includes('lang=zh-CN')) return { messages: [{ text: '中心广播：余额 42 分钟' }], refresh_seconds: 5 };
  return {
    messages: [
      { text: count === 1 ? 'Hub: Angie has 42 min left' : 'Hub: Angie has 30 min left', action: { use: 'workbench.feature' } },
      { text: 'Weekend top-up bonus ends Sunday' },
    ],
    refresh_seconds: 5,
  };
};

test('a hub page replaces the ticker, refreshes on its own clock and re-asks in a new language', async () => {
  const { context, page, errors, requests } = await open(DESKTOP, live);
  await page.waitForSelector('.ticker-footer', { timeout: 15000 });
  assert.equal(await page.getAttribute('[data-hub-count]', 'data-hub-count'), '2');
  const first = await page.locator('.ticker-track').innerText();
  assert.match(first, /Hub: Angie has 42 min left/);
  assert.match(first, /Weekend top-up bonus ends Sunday/);
  assert.ok(!first.includes('workbench.feature'), 'an unknown extension must not be rendered');
  assert.equal(await page.locator('.ticker-footer').count(), 1);
  assert.ok(await page.evaluate(() => getComputedStyle(document.querySelector('.ticker-footer')).display !== 'none'));
  await page.screenshot({ path: EVIDENCE + '/_hub_announcements_desktop.png' });

  await page.waitForFunction(() => document.querySelector('.ticker-track')?.innerText.includes('Hub: Angie has 30 min left'), null, { timeout: 20000 });
  assert.ok(requests.length >= 2, 'the hub clock must poll again, got ' + requests.length);

  await page.click('[data-lang="zh-CN"]');
  await page.waitForFunction(() => document.querySelector('.ticker-track')?.innerText.includes('中心广播：余额 42 分钟'), null, { timeout: 15000 });
  assert.ok(requests.some(url => url.includes('lang=zh-CN')), 'the language switch must re-ask the hub: ' + requests.join(', '));

  assert.deepEqual(errors, []);
  await context.close();
});

test('a phone shows the hub copy without sideways scroll', async () => {
  const { context, page, errors } = await open(PHONE, live);
  await page.waitForSelector('.ticker-footer', { timeout: 15000 });
  const text = await page.locator('.ticker-track').innerText();
  assert.match(text, /Hub: Angie has 42 min left/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, 'the phone must not scroll sideways, got ' + overflow);
  await page.screenshot({ path: EVIDENCE + '/_hub_announcements_mobile.png' });
  assert.deepEqual(errors, []);
  await context.close();
});

test('a standalone page answers 404: no ticker, one request, no noise', async () => {
  const { context, page, errors, requests } = await open(DESKTOP, () => null);
  await page.waitForFunction(() => document.querySelector('[data-hub-absent]')?.dataset.hubAbsent === '1', null, { timeout: 15000 });
  assert.equal(await page.locator('.ticker-footer').count(), 0);
  assert.equal(await page.getAttribute('[data-hub-count]', 'data-hub-count'), '0');
  await page.waitForTimeout(6000);
  assert.equal(requests.length, 1, 'polling must stop once the page is known not to be a hub: ' + requests.join(', '));
  assert.deepEqual(errors, []);
  await context.close();
});