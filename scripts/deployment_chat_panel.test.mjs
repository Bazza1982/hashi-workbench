import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { verifyCurrentChatPanel } from './deployment_chat_panel.mjs';

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });
const panel = (attributes = '', content = '') => `<div class="chat-search-live" ${attributes}><section class="panel"><div class="chat" ${content}></div><div class="composer-field"><textarea></textarea></div></section></div>`;
async function fixture(markup, check) {
  const page = await browser.newPage();
  try {
    await page.setContent(`<style>.chat { min-height:20px }</style><div class="telegram-layout">${markup}</div>`);
    await check(page);
  } finally { await page.close(); }
}

// Successful visibility checks include Chromium's first selector initialization.
// Keep short deadlines only for the intentionally missing/hidden elements below.
test('retained inactive first panel does not hide the active chat from deployment verification', async () => {
  await fixture(panel('hidden') + panel(), page => verifyCurrentChatPanel(page, { timeout: 5_000 }));
});
test('an active first panel remains valid', async () => {
  await fixture(panel() + panel('hidden'), page => verifyCurrentChatPanel(page, { timeout: 5_000 }));
});
test('a genuinely hidden current chat fails', async () => {
  await fixture(panel('', 'style="display:none"'), page => assert.rejects(verifyCurrentChatPanel(page, { timeout: 250 })));
});
test('no active panel fails instead of selecting a retained one', async () => {
  await fixture(panel('hidden'), page => assert.rejects(verifyCurrentChatPanel(page, { timeout: 250 })));
});
test('two active panels fail the uniqueness contract', async () => {
  await fixture(panel() + panel(), page => assert.rejects(verifyCurrentChatPanel(page, { timeout: 250 })));
});
test('a hidden composer cannot be supplied by a different panel', async () => {
  await fixture(panel('hidden') + panel(), async page => {
    await page.locator('.chat-search-live:not([hidden]) textarea').evaluate(e => { e.style.display = 'none'; });
    await assert.rejects(verifyCurrentChatPanel(page, { timeout: 250 }));
  });
});
test('active panel changes are resolved again after viewport and navigation-like re-entry', async () => {
  await fixture(panel() + panel('hidden'), async page => {
    await verifyCurrentChatPanel(page, { timeout: 5_000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.chat-search-live').evaluateAll(es => { es[0].hidden = true; es[1].hidden = false; });
    await verifyCurrentChatPanel(page, { timeout: 5_000 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await verifyCurrentChatPanel(page, { timeout: 5_000 });
  });
});
