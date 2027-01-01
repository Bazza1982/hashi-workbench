import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createComposerBrowserFixture } from './helpers/composerBrowserFixture.mjs';

// A background conversation commits (stateMap replaced, only another Agent's
// slice changed) used to re-render the active AgentPanel and its composer. On
// iOS that render storm during Pinyin composition is what the incident log
// recorded. This pins the isolation: zero composer renders for those commits,
// while a real change to the active conversation still paints.
let fixture;
before(async () => {
  fixture = await createComposerBrowserFixture({
    entryPoint: fileURLToPath(new URL('./fixtures/composerChatModeBrowser.jsx', import.meta.url)),
  });
});
after(async () => { await fixture?.close(); });

test('background conversation commits never re-render the composing composer', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/workbench/events', route => route.fulfill({
    status: 200, contentType: 'text/event-stream', body: ': fixture heartbeat\n\n',
  }));
  await page.goto(fixture.base + '/?agent=isolation');
  await page.waitForFunction(() => window.fixture?.ready);
  const field = page.locator('textarea');
  await expect(field).toBeVisible();
  await field.focus();
  await page.evaluate(() => {
    const textarea = document.querySelector('textarea');
    window.__initialTextarea = textarea;
    window.__valueWrites = 0;
    const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    Object.defineProperty(textarea, 'value', {
      configurable: true,
      get() { return desc.get.call(this); },
      set(next) { window.__valueWrites += 1; desc.set.call(this, next); },
    });
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => field.inputValue()).toBe('nihao');

  // The real shower: 30 separate background commits, each replacing the whole
  // stateMap the way a reception commit does.
  for (let round = 0; round < 30; round += 1) await page.evaluate(() => window.fixture.commitBackground(1));
  await expect.poll(() => page.evaluate(() => Object.keys(window.fixture.stateMap).length)).toBe(3);

  const stateAfterStorm = await page.evaluate(() => {
    const textarea = document.querySelector('textarea');
    return {
      sameNode: textarea === window.__initialTextarea,
      focused: document.activeElement === textarea,
      writes: window.__valueWrites,
      selectionStart: textarea.selectionStart,
      selectionEnd: textarea.selectionEnd,
    };
  });
  assert.equal(stateAfterStorm.sameNode, true, 'background commits keep the textarea node stable');
  assert.equal(stateAfterStorm.focused, true, 'background commits keep focus on the textarea');
  assert.equal(stateAfterStorm.writes, 0, 'background commits must never write textarea.value');
  assert.equal(await field.inputValue(), 'nihao', 'the composition survives the storm');
  assert.deepEqual(errors, []);

  // Isolation must not freeze the panel: its own conversation still paints.
  await cdp.send('Input.insertText', { text: '你好' });
  await page.evaluate(() => window.fixture.commitActive('fresh reply from the active Agent'));
  await expect(page.getByText('fresh reply from the active Agent').first()).toBeVisible();
  assert.equal(await page.evaluate(() => window.__valueWrites), 0, 'active reply must not write textarea.value');
});
