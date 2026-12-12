// A surface that opens Workbench with ?lang=... decides the language, and the
// Instance selector shows the name the instance was saved with.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { createHubLaunchHeaderFixture } from './helpers/hubLaunchHeaderFixture.mjs';

const EVIDENCE = 'D:/Projects/.nonproduction/lane2';
const FRIENDLY = 'Barry Li的虚拟机';
const UUID = 'HUB_FF26835B66954A38AC251A0E';

let fixture;
let browser;
before(async () => {
  fixture = await createHubLaunchHeaderFixture();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function open(query, viewport) {
  const page = await browser.newPage({ viewport });
  await page.goto(`${fixture.base}/${query}`);
  await page.waitForSelector('#hashi-connection-select');
  return page;
}

test('a Chinese hand-over switches the header and tidies the address', async () => {
  const page = await open('?lang=zh-CN&sharedFile=1', { width: 1440, height: 900 });
  const label = (await page.locator('label[for="hashi-connection-select"]').innerText()).trim();
  assert.equal(label, '实例');

  const options = await page.locator('#hashi-connection-select option').allInnerTexts();
  assert.ok(options.some((text) => text.includes(FRIENDLY)), `the friendly name must be offered, got ${options.join(' | ')}`);
  assert.ok(!options.join(' | ').includes(UUID), 'the internal id must not be the label');

  const state = await page.evaluate(() => window.__fixture);
  assert.equal(state.language, 'zh-CN');
  assert.equal(state.storedLanguage, 'zh-CN');
  assert.equal(new URL(page.url()).searchParams.has('lang'), false, 'lang must leave the address');
  assert.equal(new URL(page.url()).searchParams.has('sharedFile'), true, 'other parameters stay');

  fs.mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE, '_hub_lang_desktop.png') });
  await page.close();
});

test('a phone hand-over works the same and the header fits', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${fixture.base}/?lang=zh-CN`);
  // A phone folds the header, so the selector is behind the details toggle.
  const toggle = page.locator('.header-details-toggle');
  await toggle.waitFor();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await page.waitForSelector('#hashi-connection-select', { state: 'visible' });
  const state = await page.evaluate(() => window.__fixture);
  assert.equal(state.language, 'zh-CN');
  assert.equal(state.storedLanguage, 'zh-CN');
  const label = (await page.locator('label[for="hashi-connection-select"]').innerText()).trim();
  assert.equal(label, '实例');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `the phone header must not scroll sideways, overflow ${overflow}`);

  fs.mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE, '_hub_lang_mobile.png') });
  await page.close();
});

test('the English hand-over wins over an already saved Chinese preference', async () => {
  // One context, so the saved Chinese preference really is there when Workbench
  // is reopened with ?lang=en.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const seeding = await context.newPage();
  await seeding.goto(`${fixture.base}/?lang=zh-CN`);
  await seeding.waitForSelector('#hashi-connection-select');
  assert.equal(await seeding.evaluate(() => window.__fixture.storedLanguage), 'zh-CN');
  await seeding.close();

  const page = await context.newPage();
  await page.goto(`${fixture.base}/?lang=en`);
  await page.waitForSelector('#hashi-connection-select');
  const label = (await page.locator('label[for="hashi-connection-select"]').innerText()).trim();
  assert.equal(label, 'Instance');
  const state = await page.evaluate(() => window.__fixture);
  assert.equal(state.language, 'en');
  assert.equal(state.storedLanguage, 'en');
  await page.close();
});

test('a regional English tag is English, and an unknown tag changes nothing', async () => {
  const regional = await open('?lang=en-US', { width: 1440, height: 900 });
  assert.equal((await regional.evaluate(() => window.__fixture)).language, 'en');
  await regional.close();

  const unknown = await open('?lang=klingon', { width: 1440, height: 900 });
  const state = await unknown.evaluate(() => window.__fixture);
  assert.equal(state.language, 'en', 'an unsupported tag falls back to the saved or detected language');
  assert.equal(state.storedLanguage, null, 'an unsupported tag writes nothing');
  await unknown.close();
});
