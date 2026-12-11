// The reported defect, on the device that exposes it: the automatic-upgrade
// window declares a numeric keypad (`inputMode="numeric"`), whose digits have no
// colon, while the form only parsed "HH:MM" - so four digits became an empty
// value, the real route answered `auto_window_invalid`, and the stored window
// stayed as it was. Here the panel runs its own hook against the real
// `/api/self-update/auto` route in a Pixel 7 viewport: replacing an existing
// window with keypad digits must save, and the value must read back as HH:MM.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, devices } from '@playwright/test';
import { createSettingsBrowserFixture } from './helpers/themeSurfaceFixtures.mjs';

const AUTO_URL = '/api/self-update/auto';
const PIXEL_7 = devices['Pixel 7'] || {
  viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true,
};

let browser;
let fixture;

before(async () => {
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  fixture = await createSettingsBrowserFixture({ autoWindow: true });
});

after(async () => {
  await browser?.close();
  await fixture?.close();
});

const WINDOW = () => ({
  start: document.getElementById('system-settings-auto-start')?.value ?? null,
  end: document.getElementById('system-settings-auto-end')?.value ?? null,
  enabled: document.querySelector('.system-settings-auto-update input[type="checkbox"]')?.checked === true,
  panelText: document.querySelector('.system-settings-auto-update')?.innerText || '',
});

async function open() {
  const context = await browser.newContext({ ...PIXEL_7 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${fixture.base}/?mode=loopback&lang=zh-CN&auto=real`);
  await page.waitForFunction(() => window.fixture?.ready === true);
  await page.locator('#system-settings-auto-start').waitFor({ state: 'visible' });
  // The window is read through the product's own hook, so wait for its read to
  // land before touching the form.
  await page.waitForFunction(() => {
    const box = document.querySelector('.system-settings-auto-update input[type="checkbox"]');
    return Boolean(box) && box.disabled === false;
  });
  return { context, page, errors };
}

test('keypad digits replace the window and read back as HH:MM', async () => {
  const { context, page, errors } = await open();
  try {
    const start = page.locator('#system-settings-auto-start');
    const end = page.locator('#system-settings-auto-end');
    const save = page.locator('.system-settings-auto-update-window button');
    assert.equal(await start.getAttribute('inputmode'), 'numeric', 'the field still declares the numeric keypad');
    assert.equal(await start.isDisabled(), true, 'the window starts switched off');

    await page.locator('.system-settings-auto-update input[type="checkbox"]').click();
    assert.equal(await start.isDisabled(), false, 'the fields become editable with the switch on');

    // Exactly what that keypad can produce: four digits, no colon.
    await start.fill('2330');
    await end.fill('0130');
    const [request, response] = await Promise.all([
      page.waitForRequest((req) => req.method() === 'PUT' && req.url().endsWith(AUTO_URL)),
      page.waitForResponse((res) => res.request().method() === 'PUT' && res.url().endsWith(AUTO_URL)),
      save.click(),
    ]);
    assert.deepEqual(request.postDataJSON(), { enabled: true, start: '2330', end: '0130' });
    assert.equal(response.status(), 200, 'the real route accepted four digits');

    await page.waitForFunction(() => document.getElementById('system-settings-auto-start')?.value === '23:30');
    const shown = await page.evaluate(WINDOW);
    assert.equal(shown.start, '23:30', 'left the field, it reads as HH:MM');
    assert.equal(shown.end, '01:30');
    assert.doesNotMatch(shown.panelText, /\b(?:AM|PM)\b/u, 'no AM/PM after a keypad entry');

    // A reload is a fresh read of what the route actually stored.
    await page.reload();
    await page.waitForFunction(() => window.fixture?.ready === true);
    await page.waitForFunction(() => document.getElementById('system-settings-auto-start')?.value === '23:30');
    const reloaded = await page.evaluate(WINDOW);
    assert.equal(reloaded.enabled, true);
    assert.equal(reloaded.end, '01:30');

    // The stored shape is still the existing HHMM protocol.
    const stored = await (await fetch(`${fixture.base}${AUTO_URL}`)).json();
    assert.equal(stored.start, '2330');
    assert.equal(stored.end, '0130');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
