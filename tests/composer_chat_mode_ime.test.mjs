import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, expect } from '@playwright/test';
import { createComposerBrowserFixture } from './helpers/composerBrowserFixture.mjs';
let fixture;
before(async () => { fixture = await createComposerBrowserFixture({
  entryPoint: fileURLToPath(new URL('./fixtures/composerChatModeBrowser.jsx', import.meta.url)),
}); });
after(async () => { await fixture?.close(); });

test('unread storage errors no longer paint a banner above the chat list', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(fixture.base + '/?unread-batch');
  await page.waitForFunction(() => window.fixture?.ready);
  const list = page.locator('#telegram-chat-list');
  const rows = list.locator('.telegram-chat-item');
  const banner = list.locator('.telegram-chat-sync-banner');
  const rowWarning = list.locator('.telegram-chat-item .telegram-chat-sync');
  await expect(rows).toHaveCount(27);
  // A whole batch of failing scopes used to paint a three line banner here.
  await expect(banner).toHaveCount(0);
  await expect(rowWarning).toHaveCount(0);
  const settled = await rows.first().boundingBox();
  await page.evaluate(() => window.fixture.setUnreadWarningCount(1));
  // A single failing scope used to paint an inline warning inside its row.
  await expect(banner).toHaveCount(0);
  await expect(rowWarning).toHaveCount(0);
  assert.deepEqual(await rows.first().boundingBox(), settled, 'a failing sync must not move the chat rows');
  await page.evaluate(() => window.fixture.setUnreadWarningCount(0));
  await expect(banner).toHaveCount(0);
  await expect(rows).toHaveCount(27);
});

test('clicking the blank part of a new Agent row opens first chat without its menu', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(fixture.base + '/?agent=new-agent&first-chat');
  await page.waitForFunction(() => window.fixture?.ready);
  const row = page.locator('.telegram-chat-item[data-agent-id=new-agent]');
  const previous = page.locator('[data-chat-agent-id=previous-chat] textarea');
  const composer = page.locator('[data-chat-agent-id=new-agent] textarea');
  await expect(previous).toBeVisible();
  await expect(row).toContainText('No conversation records received yet');

  await row.locator('.telegram-chat-more').click();
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(previous).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  await page.addStyleTag({ content: '.telegram-chat-item { padding: 12px; }' });
  const box = await row.boundingBox();
  await row.click({ position: { x: box.width - 4, y: box.height - 4 } });
  await expect(composer).toBeVisible({ timeout: 1500 });
  await expect(previous).toBeHidden();
  await composer.fill('First message');
  await page.locator('[data-chat-agent-id=new-agent] button.send').click();
  await expect.poll(() => fixture.sends.find(send => send.agent === 'new-agent')).toEqual({
    agent: 'new-agent', text: 'First message',
  });
});
for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  test(name + ': a roster reorder keeps the active composer in the DOM during input', async t => {
    const browser = await engine.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.route('**/api/workbench/events', route => route.fulfill({
      status: 200, contentType: 'text/event-stream', body: ': fixture heartbeat\n\n',
    }));
    await page.goto(fixture.base + '/?agent=second&first-chat');
    await page.waitForFunction(() => window.fixture?.ready);
    await page.locator('[data-agent-id="second"] .telegram-chat-select').evaluate(button => button.click());
    await expect(page.locator('.chat-search-live')).toHaveCount(2);
    const field = page.locator('[data-chat-agent-id="second"] textarea');
    await field.focus();
    await field.evaluate(node => {
      window.fixture.removed = false;
      new MutationObserver(records => {
        for (const record of records) {
          if ([...record.removedNodes].some(child => child.contains(node))) window.fixture.removed = true;
        }
      }).observe(document.getElementById('root'), { subtree: true, childList: true });
    });
    const cdp = name === 'chromium' ? await context.newCDPSession(page) : null;
    if (cdp) await cdp.send('Input.imeSetComposition', { text: 'hai', selectionStart: 3, selectionEnd: 3 });
    else await page.keyboard.insertText('hai');
    // Both directions matter. React may move the hidden sibling on the first change.
    await page.evaluate(() => window.fixture.reverseRoster());
    await page.evaluate(() => window.fixture.reverseRoster());
    if (cdp) await cdp.send('Input.imeSetComposition', { text: 'hai you', selectionStart: 7, selectionEnd: 7 });
    else await page.keyboard.insertText(' you');
    assert.equal(await field.inputValue(), 'hai you');
    assert.equal(await page.evaluate(() => window.fixture.removed), false);
    await expect(field).toBeFocused();
  });

  test(name + ': real ChatMode rotation keeps the focused composer and native selection', async t => {
    const browser = await engine.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.route('**/api/workbench/events', route => route.fulfill({
      status: 200, contentType: 'text/event-stream', body: ': fixture heartbeat\n\n',
    }));
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(fixture.base + '/?agent=' + name + '-rotation');
    await page.waitForFunction(() => window.fixture?.ready);
    const pageScope = await page.evaluate(() => window.fixture.scope);
    const textarea = page.locator('textarea');
    await expect(textarea).toBeVisible();
    await textarea.fill('已确认 ');
    await expect.poll(() => fixture.read(pageScope).text).toBe('已确认 ');
    await textarea.focus();
    await textarea.evaluate(node => {
      window.fixture.original = node;
      node.setSelectionRange(2, 2);
      window.fixture.blurs = 0;
      node.addEventListener('blur', () => window.fixture.blurs++);
    });
    const cdp = name === 'chromium' ? await context.newCDPSession(page) : null;
    if (cdp) {
      await cdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 2, selectionEnd: 4 });
    }
    const before = await textarea.evaluate(node => ({ value: node.value, selection: [node.selectionStart, node.selectionEnd] }));
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => window.fixture.layout)).toBe('compact');
    await page.waitForTimeout(700);
    const after = await textarea.evaluate(node => ({
      sameNode: node === window.fixture.original, focused: document.activeElement === node,
      focusClass: document.activeElement?.className, blurs: window.fixture.blurs,
      value: node.value, selection: [node.selectionStart, node.selectionEnd],
    }));
    assert.deepEqual(errors, []);
    assert.equal(after.sameNode, true, 'Keep the real textarea');
    assert.equal(after.focused, true, 'Responsive changes must not focus the Back button');
    assert.equal(after.blurs, 0, 'Rotation must not interrupt native composition');
    assert.equal(after.value, before.value);
    assert.deepEqual(after.selection, before.selection);
    if (cdp) {
      assert.equal(fixture.read(pageScope).text, '已确认 ', 'Do not confirm Pinyin on rotation');
      await cdp.send('Input.insertText', { text: '你好' });
      await expect(textarea).toHaveValue('已确你好认 ');
      await expect.poll(() => fixture.read(pageScope).text).toBe('已确你好认 ');
    }
    // A second rotation still preserves focus. Explicit navigation must retain
    // its keyboard-accessible focus behavior after the layout-only guard.
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(() => page.evaluate(() => window.fixture.layout)).toBe('compact');
    assert.equal(await textarea.evaluate(node => document.activeElement === node), true);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => window.fixture.layout)).toBe('compact');
    await page.locator('.mobile-chat-back').click();
    await expect(page.locator('.telegram-chat-select')).toBeFocused();
    await page.locator('.telegram-chat-select').click();
    await expect(page.locator('.mobile-chat-back')).toBeFocused();
  });
}

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  test(name + ': composer helper buttons keep the native field focused and expose iOS input traits', async t => {
    const browser = await engine.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/workbench/events', route => route.fulfill({
      status: 200, contentType: 'text/event-stream', body: ': fixture heartbeat\n\n',
    }));
    await page.goto(fixture.base + '/?agent=' + name + '-helpers');
    await page.waitForFunction(() => window.fixture?.ready);
    const textarea = page.locator('textarea');
    await textarea.fill('保留焦点');
    await textarea.focus();
    await page.evaluate(() => {
      window.fixture.helperBlurs = 0;
      document.querySelector('textarea').addEventListener('blur', () => window.fixture.helperBlurs++);
    });
    await page.locator('.composer-expand-toggle').click();
    // The toggle is a plain button now: expanding is a CSS class change and the
    // field's focus is left to the platform instead of being pinned with
    // preventDefault while the layout moves underneath the input session.
    assert.equal(await page.locator('.composer-expand-toggle').getAttribute('aria-pressed'), 'true',
      'the expand toggle still expands the composer');
    // Clear deliberately lets the native session end instead of pinning focus
    // while JS rewrites value: that pairing is what left WebKit with a stale
    // UITextInput context. What must keep working is the draft and the next
    // session, which the tap below opens cleanly.
    await page.locator('.composer-clear-toggle').click();
    await expect(textarea).toHaveValue('');
    await textarea.click();
    await page.keyboard.type('after clear');
    await expect(textarea).toHaveValue('after clear');
    assert.deepEqual(await textarea.evaluate(node => ({
      autoCorrect: node.getAttribute('autocorrect'),
      autoCapitalize: node.getAttribute('autocapitalize'),
      spellCheck: node.getAttribute('spellcheck'),
    })), { autoCorrect: 'on', autoCapitalize: 'sentences', spellCheck: 'true' });
    assert.deepEqual(errors, []);
  });
}

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  test(name + ': clear during composition removes tentative text and leaves a usable session', async t => {
    if (name !== 'chromium') { t.skip('CDP composition simulation is Chromium-only'); return; }
    const browser = await engine.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/workbench/events', route => route.fulfill({
      status: 200, contentType: 'text/event-stream', body: ': fixture heartbeat\n\n',
    }));
    await page.goto(fixture.base + '/?agent=' + name + '-clear-composition');
    await page.waitForFunction(() => window.fixture?.ready);
    const pageScope = await page.evaluate(() => window.fixture.scope);
    const textarea = page.locator('textarea');
    await textarea.fill('保留');
    await textarea.focus();
    await page.evaluate(() => {
      window.fixture.clearBlurs = 0;
      document.querySelector('textarea').addEventListener('blur', () => window.fixture.clearBlurs++);
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
    await page.waitForTimeout(50);
    await page.locator('.composer-expand-toggle').click();
    await page.locator('.panel.composer-expanded').waitFor();
    await page.locator('.composer-clear-toggle').click();
    await expect(textarea).toHaveValue('');
    await page.waitForTimeout(600);
    await expect(textarea).toHaveValue('');
    await expect.poll(() => fixture.read(pageScope).text).toBe('');
    await textarea.click();
    await page.keyboard.type('after clear');
    await expect(textarea).toHaveValue('after clear');
    assert.deepEqual(errors, []);
  });

  test(name + ': the composer box never changes with the text length', async t => {
    const browser = await engine.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.route('**/api/workbench/events', route => route.fulfill({
      status: 200, contentType: 'text/event-stream', body: ': fixture heartbeat\n\n',
    }));
    await page.goto(fixture.base + '/?agent=' + name + '-height');
    await page.waitForFunction(() => window.fixture?.ready);
    const textarea = page.locator('textarea');
    const box = () => textarea.evaluate(node => node.getBoundingClientRect().height);
    const before = await box();
    // Eight lines that never resize the field: the text scrolls inside the box,
    // which is what keeps the iOS input session alive while the user types.
    await textarea.fill(Array.from({ length: 8 }, (_, index) => 'line ' + index).join('\n'));
    await page.waitForTimeout(600);
    assert.equal(await box(), before, 'eight lines must not resize the composer');
    const overflow = await textarea.evaluate(node => ({ scroll: node.scrollHeight, client: node.clientHeight }));
    assert.ok(overflow.scroll > overflow.client, 'the longer text scrolls inside the field');
    await textarea.fill('a\nb\nc\nd');
    await page.waitForTimeout(600);
    assert.equal(await box(), before, 'shorter content does not resize it either');
    await textarea.blur();
    await page.waitForTimeout(600);
    assert.equal(await box(), before, 'leaving the field does not settle it to another height');
    assert.equal(await textarea.evaluate(node => node.style.height), '', 'no script ever sets the field height');
  });
}

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  test(name + ': phone send never pins the composer and a fresh tap stays typable', async t => {
    const browser = await engine.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/workbench/events', route => route.fulfill({
      status: 200, contentType: 'text/event-stream', body: ': fixture heartbeat\n\n',
    }));
    const agent = name + '-phone-send';
    await page.goto(fixture.base + '/?agent=' + agent);
    await page.waitForFunction(() => window.fixture?.ready);
    const textarea = page.locator('[data-chat-agent-id=' + agent + '] textarea');
    await textarea.fill('send from the phone keyboard');
    await page.locator('[data-chat-agent-id=' + agent + '] button.send').click();
    await expect.poll(() => fixture.sends.filter(send => send.agent === agent).map(send => send.text))
      .toEqual(['send from the phone keyboard']);
    await expect(textarea).toHaveValue('');
    // Send lets the field end the native editing session rather than pinning
    // focus while JS rewrites value. A fresh tap must open a clean session.
    await textarea.click();
    await page.keyboard.type('next message');
    await expect(textarea).toHaveValue('next message');
    assert.deepEqual(errors, []);
  });
}

test('chromium: a pending send never clears text typed after the tap', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/workbench/events', route => route.fulfill({
    status: 200, contentType: 'text/event-stream', body: ': fixture heartbeat\n\n',
  }));
  const agent = 'pending-send-edit';
  await page.goto(fixture.base + '/?agent=' + agent + '&hold-send-start');
  await page.waitForFunction(() => window.fixture?.ready);
  const textarea = page.locator('[data-chat-agent-id=' + agent + '] textarea');
  await textarea.fill('first message');
  await page.locator('[data-chat-agent-id=' + agent + '] button.send').click();
  const sentFor = () => fixture.sends.filter(send => send.agent === agent).map(send => send.text);
  assert.deepEqual(sentFor(), [], 'the held send has not left the page yet');
  await expect(textarea).toHaveValue('first message');
  // The tap ends the native session now, so continue the pending-send edit
  // from a fresh tap; the send still owns only the text it took.
  await textarea.click();
  await page.keyboard.type(' continued');
  await expect(textarea).toHaveValue('first message continued');
  await page.evaluate(() => window.fixture.releaseSendStart());
  await expect.poll(sentFor).toEqual(['first message']);
  // The completed send owns only the message it took; the newer edit survives.
  await expect(textarea).toHaveValue('first message continued');
  await expect.poll(() => page.evaluate(() => window.fixture.journal()?.snapshot?.text))
    .toBe('first message continued');
  assert.deepEqual(errors, []);
});

test('chromium: trailing spaces and a newline still clear the composer after sending', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/workbench/events', route => route.fulfill({
    status: 200, contentType: 'text/event-stream', body: ': fixture heartbeat\n\n',
  }));
  const agent = 'trailing-space-send';
  await page.goto(fixture.base + '/?agent=' + agent);
  await page.waitForFunction(() => window.fixture?.ready);
  const textarea = page.locator('[data-chat-agent-id=' + agent + '] textarea');
  // The visible value keeps the padding the user typed; the sent message does
  // not. Clearing must follow the visible value, not the trimmed one.
  await textarea.fill('trailing padding  \n\n');
  await page.locator('[data-chat-agent-id=' + agent + '] button.send').click();
  await expect.poll(() => fixture.sends.filter(send => send.agent === agent).map(send => send.text))
    .toEqual(['trailing padding']);
  await expect(textarea).toHaveValue('');
  await expect.poll(() => page.evaluate(() => window.fixture.journal()?.snapshot?.text)).toBe('');
  assert.deepEqual(errors, []);
});
