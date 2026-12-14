// The microphone is a click-to-record toggle: one click starts the recording,
// the status bar offers Send and Cancel, and the second click (or Send) finishes
// through the real SafeVoice chain. A real Chromium with a fake capture device
// checks the controls and the absence of stale feedback after completion.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createVoiceStatusBrowserFixture } from './helpers/voiceStatusBrowserFixture.mjs';

const PREVIEW = process.env.WORKBENCH_MIC_PREVIEW;
const DESKTOP = { viewport: { width: 1280, height: 900 }, permissions: ['microphone'] };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  deviceScaleFactor: 3, permissions: ['microphone'] };

let fixture;
before(async () => { fixture = await createVoiceStatusBrowserFixture(); });
after(async () => { await fixture?.close(); });

async function open(browser, query, options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(fixture.base + '/' + query);
  await page.waitForFunction(() => window.fixture?.ready === true);
  await page.waitForSelector('.panel .composer-field textarea');
  return { context, page, errors };
}

const statusText = page => page.evaluate(() => document.querySelector('.voice-recorder-status')?.textContent || '');
const statusButtons = page => page.evaluate(() => [...document.querySelectorAll('.voice-recorder-status button')]
  .map(button => button.textContent.trim()));

test('desktop: one click records, the status offers Send and Cancel, the second click sends', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const { context, page, errors } = await open(browser, '', DESKTOP);
  t.after(() => context.close());

  const mic = page.locator('.panel .voice-recorder-button');
  assert.equal(await mic.getAttribute('aria-pressed'), 'false');
  await mic.click();
  await page.waitForFunction(() => /Recording/.test(document.querySelector('.voice-recorder-status')?.textContent || ''), null, { timeout: 15000 });
  assert.equal(await mic.getAttribute('aria-pressed'), 'true', 'the first click starts the recording');
  assert.doesNotMatch(await mic.getAttribute('title'), /Hold/i, 'the tooltip no longer asks for a hold');
  assert.equal(await page.evaluate(() => window.fixture.sends), 0, 'starting never sends');

  const buttons = await statusButtons(page);
  assert.ok(buttons.includes('Send recording'), 'the status offers Send: ' + buttons.join('|'));
  assert.ok(buttons.includes('Cancel recording'), 'the status offers Cancel: ' + buttons.join('|'));
  await page.waitForTimeout(900);
  if (PREVIEW) await page.screenshot({ path: PREVIEW });

  await mic.click();
  await page.waitForFunction(() => window.fixture.sends > 0, null, { timeout: 20000 });
  assert.equal(await mic.getAttribute('aria-pressed'), 'false');
  await page.locator('.voice-recorder-status').waitFor({ state: 'detached', timeout: 2500 });
  assert.deepEqual(errors, []);
});

test('desktop: Cancel discards the recording instead of sending it', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const { context, page, errors } = await open(browser, '', DESKTOP);
  t.after(() => context.close());

  await page.locator('.panel .voice-recorder-button').click();
  await page.waitForFunction(() => /Recording/.test(document.querySelector('.voice-recorder-status')?.textContent || ''), null, { timeout: 15000 });
  await page.waitForTimeout(600);
  const cancel = page.locator('.voice-recorder-status button', { hasText: 'Cancel recording' });
  await cancel.click();
  await page.locator('.voice-recorder-status').waitFor({ state: 'detached', timeout: 2500 });
  assert.equal(await page.evaluate(() => window.fixture.sends), 0, 'Cancel never sends');
  assert.doesNotMatch(await statusText(page), /Recording sent/);
  assert.deepEqual(errors, []);
});

test('phone: the same click works on a 390x844 screen without overflowing', async t => {
  const browser = await chromium.launch({ headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const { context, page, errors } = await open(browser, '', PHONE);
  t.after(() => context.close());

  await page.locator('.panel .voice-recorder-button').click();
  await page.waitForFunction(() => /Recording/.test(document.querySelector('.voice-recorder-status')?.textContent || ''), null, { timeout: 15000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, 'the status bar does not widen the page: ' + overflow);
  const buttons = await statusButtons(page);
  assert.ok(buttons.includes('Send recording') && buttons.includes('Cancel recording'), buttons.join('|'));
  await page.locator('.voice-recorder-status button', { hasText: 'Cancel recording' }).click();
  assert.deepEqual(errors, []);
});

test('queue hints expire without ending the request on desktop and phone', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  for (const options of [DESKTOP, PHONE]) {
    const { context, page, errors } = await open(browser, '?queued', options);
    t.after(() => context.close());
    const hint = page.locator('.chat-queue-notice');
    await hint.waitFor({ state: 'visible', timeout: 2000 });
    await hint.waitFor({ state: 'detached', timeout: 4500 });
    assert.equal(await page.locator('.chat-runtime-notice').isVisible(), true);
    assert.deepEqual(errors, []);
  }
});
