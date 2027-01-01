// Auto Draft Reply in a real browser, on the product's own components and its
// own Workbench routes. Two viewports: desktop and a 390x844 phone.
//
// What this proves end to end:
// - System Settings carries ONE row (badge + Configure), never a bare form;
// - the panel behind it has the switch, 3 presets, 3 fields, a test button;
// - the saved key is shown as a mask and never appears as text on the page;
// - after a turn settles an empty composer shows a ghost draft and 2-3 pills;
// - taking a draft only fills the field — nothing is ever sent;
// - typing your own text retires the draft instead of covering it.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { createAutoDraftReplyBrowserFixture } from './helpers/themeSurfaceFixtures.mjs';

const SHOTS = process.env.WB_AUTO_DRAFT_SCREENSHOTS
  || path.resolve(os.tmpdir(), 'wb-auto-draft-reply-screens');
const SUGGESTIONS = ['批准开工', '继续下一步', '贴出截图'];
const API_KEY = 'sk-live-abcdefgh1234';

let browser;
let fixture;
let store;

function completionFetch() {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    const isProbe = body.max_tokens === 1;
    return new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: isProbe ? 'pong' : JSON.stringify(SUGGESTIONS) } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}

before(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const { AutoDraftReplyStore } = await import('../server/auto_draft_reply.js');
  store = new AutoDraftReplyStore({ stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wb-auto-draft-state-')) });
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  fixture = await createAutoDraftReplyBrowserFixture({ store, fetchImpl: completionFetch() });
});

after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function open(viewport) {
  const context = await browser.newContext(viewport
    ? { viewport, isMobile: true, hasTouch: true }
    : { viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${fixture.base}/?lang=zh-CN`);
  await page.waitForFunction(() => window.fixture?.ready === true);
  return { context, page, errors };
}

async function settleTurn(page) {
  await page.evaluate(() => window.fixture.setGenerating(true));
  await page.evaluate(() => window.fixture.setGenerating(false));
}

test('System Settings shows one compact row whose panel configures the model', async () => {
  const { context, page, errors } = await open(null);
  try {
    const row = page.locator('.autodraft-entry');
    await row.waitFor({ state: 'visible' });
    assert.equal(await page.locator('.autodraft-entry').count(), 1, 'exactly one entry row');
    assert.equal(await row.locator('input').count(), 0, 'the settings list carries no bare form');
    assert.equal(await row.locator('button').count(), 1, 'one Configure button');
    assert.equal(await row.locator('[data-testid="auto-draft-badge"]').innerText(), '未配置');
    assert.equal(await page.locator('[role="dialog"]').count(), 0, 'the panel only opens on demand');

    await row.locator('[data-testid="auto-draft-configure"]').click();
    const dialog = page.locator('[role="dialog"]');
    await dialog.waitFor({ state: 'visible' });
    assert.equal(await dialog.locator('.autodraft-preset').count(), 3);
    assert.equal(await dialog.locator('input[type="checkbox"][role="switch"]').count(), 1);
    assert.equal(await dialog.locator('[data-testid="auto-draft-base-url"]').count(), 1);
    assert.equal(await dialog.locator('[data-testid="auto-draft-api-key"]').count(), 1);
    assert.equal(await dialog.locator('[data-testid="auto-draft-model"]').count(), 1);

    await dialog.locator('[data-testid="auto-draft-preset-deepseek"]').click();
    assert.equal(await dialog.locator('[data-testid="auto-draft-base-url"]').inputValue(), 'https://api.deepseek.com/v1');
    assert.equal(await dialog.locator('[data-testid="auto-draft-model"]').inputValue(), 'deepseek-chat');

    await dialog.locator('input[role="switch"]').click();
    await dialog.locator('[data-testid="auto-draft-api-key"]').fill(API_KEY);
    await dialog.locator('[data-testid="auto-draft-test"]').click();
    await dialog.locator('[data-testid="auto-draft-test-result"]').waitFor({ state: 'visible' });
    assert.equal(await dialog.locator('[data-testid="auto-draft-test-result"]').innerText(), '连接成功');

    await dialog.locator('[data-testid="auto-draft-save"]').click();
    await page.locator('[role="dialog"]').waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('[data-testid="auto-draft-badge"]')?.textContent === '已开启');

    // The key is stored server side: the reopened panel shows a mask only.
    await row.locator('[data-testid="auto-draft-configure"]').click();
    await page.locator('[role="dialog"]').waitFor({ state: 'visible' });
    const keyField = page.locator('[data-testid="auto-draft-api-key"]');
    assert.equal(await keyField.inputValue(), '');
    assert.match(await keyField.getAttribute('placeholder'), /••••1234/);
    assert.ok(!(await page.content()).includes(API_KEY), 'the plaintext key is nowhere in the page');
    await page.screenshot({ path: path.join(SHOTS, 'desktop-settings-panel.png') });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

for (const [name, viewport] of [['desktop', null], ['phone', { width: 390, height: 844 }]]) {
  test(`a settled turn drafts a reply and never sends it (${name})`, async () => {
    const { context, page, errors } = await open(viewport);
    try {
      const field = page.locator('[data-testid="composer-input"]');
      await field.waitFor({ state: 'visible' });
      assert.equal(await page.locator('[data-testid="auto-draft-pills"]').count(), 0, 'no draft before a turn settles');

      await settleTurn(page);
      await page.locator('[data-testid="auto-draft-pills"]').waitFor({ state: 'visible' });
      const pills = page.locator('[data-testid="auto-draft-pill"]');
      assert.equal(await pills.count(), 3);
      assert.equal(await field.getAttribute('placeholder'), '批准开工', 'the ghost draft is the first suggestion');
      assert.equal(await field.getAttribute('data-auto-draft-ghost'), 'true');
      // Nothing sticks out of the viewport, on either width.
      const overflow = await page.evaluate(() => {
        const right = window.innerWidth + 1;
        const rects = [...document.querySelectorAll('[data-testid="auto-draft-pill"]')]
          .map((node) => node.getBoundingClientRect());
        return {
          page: document.documentElement.scrollWidth <= right,
          pills: rects.every((rect) => rect.right <= right && rect.left >= -1),
        };
      });
      assert.deepEqual(overflow, { page: true, pills: true }, 'no horizontal overflow');
      await page.screenshot({ path: path.join(SHOTS, `${name}-ghost-draft.png`) });

      await pills.nth(1).click();
      assert.equal(await field.inputValue(), '继续下一步');
      assert.equal(await page.evaluate(() => window.fixture.sent.length), 0, 'taking a draft never sends');
      assert.equal(await page.locator('[data-testid="auto-draft-pills"]').count(), 0, 'the draft retires once taken');

      await field.fill('');
      await settleTurn(page);
      await page.locator('[data-testid="auto-draft-pills"]').waitFor({ state: 'visible' });
      await field.focus();
      await page.keyboard.press('Tab');
      assert.equal(await field.inputValue(), '批准开工', 'Tab takes the ghost draft');
      assert.equal(await page.evaluate(() => window.fixture.sent.length), 0, 'still nothing sent');

      // Typing your own words retires the draft instead of covering them.
      await field.fill('');
      await settleTurn(page);
      await page.locator('[data-testid="auto-draft-pills"]').waitFor({ state: 'visible' });
      await field.focus();
      await page.keyboard.type('我自己写的');
      assert.equal(await field.inputValue(), '我自己写的');
      assert.equal(await page.locator('[data-testid="auto-draft-pills"]').count(), 0);
      assert.ok(!(await field.getAttribute('placeholder') || '').includes('批准开工'));
      assert.equal(await page.evaluate(() => window.fixture.sent.length), 0);
      await page.screenshot({ path: path.join(SHOTS, `${name}-typing-retires-draft.png`) });
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}
