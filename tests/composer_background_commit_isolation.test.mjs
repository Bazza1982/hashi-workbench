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
  // A run of identical passive entries coalesces into one with a repeat count,
  // so count every render instead of every entry.
  const composerRenders = () => page.evaluate(() => window.__workbenchImeDiagnostics
    .read().filter(entry => entry.event === 'composer_render')
    .reduce((total, entry) => total + (entry.repeat || 1), 0));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => field.inputValue()).toBe('nihao');
  const before = await composerRenders();

  // The real shower: 30 separate background commits, each replacing the whole
  // stateMap the way a reception commit does.
  for (let round = 0; round < 30; round += 1) await page.evaluate(() => window.fixture.commitBackground(1));
  await expect.poll(() => page.evaluate(() => Object.keys(window.fixture.stateMap).length)).toBe(3);

  const after = await composerRenders();
  assert.equal(after, before, 'a background commit must not re-render the composing composer');
  assert.equal(await field.inputValue(), 'nihao', 'the composition survives the storm');
  assert.deepEqual(errors, []);

  // Isolation must not freeze the panel: its own conversation still paints.
  await cdp.send('Input.insertText', { text: '你好' });
  await page.evaluate(() => window.fixture.commitActive('fresh reply from the active Agent'));
  await expect(page.getByText('fresh reply from the active Agent')).toBeVisible();
  const painted = await composerRenders();
  assert.ok(painted > before, 'a change to the active conversation still re-renders the panel');
});
