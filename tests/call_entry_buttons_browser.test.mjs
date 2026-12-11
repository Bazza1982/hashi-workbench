import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createCallEntryButtonsFixture } from './helpers/callEntryButtonsBrowserFixture.mjs';

let fixture;
before(async () => { fixture = await createCallEntryButtonsFixture(); });
after(async () => { await fixture?.close(); });

const DESKTOP = { viewport: { width: 1280, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

async function open(browser, query, options = DESKTOP) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${fixture.base}/?${query}`);
  await page.waitForFunction(() => window.fixture?.ready === true);
  return { context, page, errors };
}

const buttons = page => page.locator('.call-entry-buttons .live-call-button');
const actions = async page => page.evaluate(() => window.__actions.splice(0));

test('a wired, idle header entry starts the call; a busy one says so; only an unwired one opens setup', async () => {
  const browser = await chromium.launch();
  try {
    // Wired and idle: the header button starts the product, no setup panel.
    {
      const { context, page, errors } = await open(browser, 'scenario=idle');
      try {
        assert.equal(await buttons(page).count(), 3, 'three fixed entries render');
        await buttons(page).nth(0).click();
        assert.deepEqual(await actions(page), ['phone-start'],
          'a ready Phone entry starts the call instead of opening its setup panel');
        assert.equal(await page.locator('.call-entry-busy').count(), 0, 'no busy hint when the call starts');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }

    // Wired but busy (media gate closed): no setup panel, an explicit busy hint.
    {
      const { context, page, errors } = await open(browser, 'scenario=busy');
      try {
        await buttons(page).nth(0).click();
        assert.deepEqual(await actions(page), [],
          'a busy wired entry neither starts media nor opens its setup panel');
        const hint = page.locator('.call-entry-busy');
        assert.equal(await hint.count(), 1, 'a busy wired entry explains why nothing started');
        assert.equal((await hint.textContent()).trim(),
          'Another call or recording is using audio. Finish it, then start again.');
        await hint.waitFor({ state: 'visible' });
        const box = await hint.boundingBox();
        const viewport = page.viewportSize();
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 0.5
          && box.y + box.height <= viewport.height + 0.5, 'the busy hint is painted inside the header viewport');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }

    // Wired but the composer is recording: same busy answer, never the setup panel.
    {
      const { context, page } = await open(browser, 'scenario=idle&disabled=1');
      try {
        await buttons(page).nth(1).click();
        assert.deepEqual(await actions(page), [],
          'a recording in progress keeps the entry from starting interpretation or opening setup');
        assert.equal(await page.locator('.call-entry-busy').count(), 1, 'the busy reason is shown while recording');
      } finally { await context.close(); }
    }

    // Unwired: the setup panel is still the answer.
    {
      const { context, page, errors } = await open(browser, 'scenario=unwired');
      try {
        await buttons(page).nth(0).click();
        assert.deepEqual(await actions(page), ['settings:phone'],
          'an unwired Phone entry still opens its own setup panel');
        assert.equal(await page.locator('.call-entry-busy').count(), 0, 'setup is not reported as busy');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }

    // Phone layout: the busy hint stays inside the viewport there too.
    {
      const { context, page } = await open(browser, 'scenario=busy', PHONE);
      try {
        await buttons(page).nth(2).click();
        assert.deepEqual(await actions(page), [], 'a busy video entry opens nothing');
        const box = await page.locator('.call-entry-busy').boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= 390.5, 'the busy hint does not run off a 390px phone');
      } finally { await context.close(); }
    }

    // The composer notice the menu hands its refusal to: painted inside the
    // composer field, above the input, on both a phone and a desktop column.
    for (const viewport of [PHONE, DESKTOP]) {
      const { context, page } = await open(browser, 'scenario=composer', viewport);
      try {
        const note = page.locator('.chat-call-entry-note');
        assert.equal(await note.count(), 1, 'the composer notice renders once');
        assert.equal((await note.textContent()).trim(),
          'Another call or recording is using audio. Finish it, then start again.');
        assert.equal(await note.getAttribute('role'), 'status');
        const box = await note.boundingBox();
        const field = await page.locator('.composer-field').boundingBox();
        const input = await page.locator('.composer-field textarea').boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= viewport.viewport.width + 0.5,
          'the composer notice stays inside the width it is shown in');
        assert.ok(box.y >= 0, 'the composer notice is not clipped above the panel');
        assert.ok(box.y + box.height <= input.y + 0.5,
          'the composer notice sits above the input instead of covering it');
        assert.ok(Math.abs((box.x + box.width) - (field.x + field.width)) <= 1,
          'the composer notice keeps the composer field\'s inline edge');
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});
