import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit, expect } from '@playwright/test';
import { ChatDraftStore } from '../../server/chat_draft_store.js';
import { compareDraftDeviceEdits } from '../../shared/chat_draft_contract.js';
import { createComposerBrowserFixture } from './composerBrowserFixture.mjs';
import { createDraftDisconnectErrors } from './draftDisconnectErrors.mjs';

export function registerComposerDraftBrowserSuite(engines = ['chromium', 'webkit']) {let fixture;
const browsers = new Map();
before(async () => {
  fixture = await createComposerBrowserFixture();
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    browsers.set(name, await engine.launch({ headless: true }));
  }
});
after(async () => {
  for (const browser of browsers.values()) await browser.close();
  await fixture?.close();
});
let nextAgent = 0;
async function tabs(t, browserName) {
  const context = await browsers.get(browserName).newContext({ serviceWorkers: 'block' });
  const errors = createDraftDisconnectErrors(browserName, fixture.base + '/api/chat/drafts/sync');
  context.on('request', request => errors.request(request));
  context.on('requestfailed', request => errors.failed(request));
  context.on('page', page => {
    page.setDefaultTimeout(10_000);
    page.on('pageerror', error => errors.pageError(page, error));
  });
  t.after(async () => { await context.close(); assert.deepEqual(errors.unexpected(), []); });
  const url = fixture.base + '/?agent=case-' + (++nextAgent);
  const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all([a.goto(url), b.goto(url)]);
  await Promise.all([a, b].map(page => page.waitForFunction(() => window.fixture?.ready)));
  const { scope, key } = await a.evaluate(() => ({ scope: window.fixture.scope, key: window.fixture.key }));
  assert.equal(await b.evaluate(() => window.fixture.key), key);
  assert.equal(await a.evaluate(() => localStorage.getItem('workbench.draft-device.v1')),
    await b.evaluate(() => localStorage.getItem('workbench.draft-device.v1')),
    'Independent IndexedDB transactions converge to one browser identity');
  return { a, b, context, scope, key, url, errors };
}
const edit = (page, text) => page.locator('textarea').fill(text);
const visible = (page, text) => expect(page.locator('textarea')).toHaveValue(text);
const saved = (scope, text) => expect.poll(() => fixture.read(scope).text || '', { timeout: 10_000 }).toBe(text);
async function noConflict(...pages) {
  for (const page of pages) await expect(page.locator('.composer-draft-conflict')).toHaveCount(0);
}
function reopened(scope) {
  return new ChatDraftStore({ stateDir: fixture.directory, attachmentStore: fixture.store.attachmentStore })
    .sync({ schema_version: 1, scopes: [{ scope_token: scope }] }).scopes[0];
}

for (const engine of engines) {
  for (const stage of ['save', 'clear']) {
  test(engine + ': stalled draft ' + stage + ' releases the send fence and permits later drafts', { timeout: 30_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await b.close();
    await a.clock.install();
    const clear = fixture.holdNextSave(stage === 'save' ? 'Sent before its draft clear stalls' : '');
    t.after(() => clear.release());
    await edit(a, 'Sent before its draft clear stalls');
    if (stage === 'save') await clear.seen;
    else await saved(scope, 'Sent before its draft clear stalls');
    const sentBefore = fixture.sends.length;
    await a.locator('button.send').click();
    await clear.seen;
    await expect.poll(() => fixture.sends.length).toBe(sentBefore + 1);
    if (stage === 'clear') assert.equal(fixture.read(scope).deleted, true, 'The clear committed but its HTTP acknowledgement is stalled');
    await a.clock.fastForward(30_000);
    let pull;
    // The already queued pre-send save and clear may still be receiving their
    // normal acknowledgements after the first request times out.
    await expect.poll(async () => {
      pull = await a.evaluate(() => Promise.race([
        window.fixture.pull(),
        new Promise(resolve => setTimeout(() => resolve({ stalled: true }), 300)),
      ]));
      return pull.stalled !== true && pull.deferred !== true;
    }, { timeout: 2_000 }).toBe(true);
    assert.notEqual(pull.stalled, true, 'The scope queue must resume after a bounded draft request wait');
    assert.notEqual(pull.deferred, true, 'The accepted send must release its refresh fence');
    assert.equal(fixture.read(scope).deleted, true);
    await visible(a, '');
    await edit(a, 'A later unsent draft');
    await saved(scope, 'A later unsent draft');
    clear.release();
    await visible(a, 'A later unsent draft');
    assert.equal(fixture.sends.length, sentBefore + 1, 'Draft timeout never resends the message');
    await noConflict(a);
  });
  }
  test(engine + ': fresh input before initial tombstone hydration saves without a false conflict', { timeout: 30_000 }, async t => {
    const { a, b, scope, url } = await tabs(t, engine);
    await b.close();
    await edit(a, 'Previously sent');
    await saved(scope, 'Previously sent');
    await a.locator('button.send').click();
    await expect.poll(() => reopened(scope).deleted).toBe(true);
    await a.close();
    const context = await browsers.get(engine).newContext({ serviceWorkers: 'block' });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    t.after(async () => {
      release();
      // Drain the held real response before disposing its request context.
      // Runtime route failures must still reject; do not ignore them.
      await context.unrouteAll({ behavior: 'wait' });
      await context.close();
    });
    let sawPull;
    const pulled = new Promise(resolve => { sawPull = resolve; });
    await context.route('**/api/chat/drafts/sync', async route => {
      if (route.request().postDataJSON().scopes.some(s => s.mutation)) return route.continue();
      const response = await route.fetch();
      sawPull();
      await gate;
      await route.fulfill({ response });
    });
    const page = await context.newPage();
    await page.goto(url);
    await pulled;
    await edit(page, 'New input before hydration');
    release();
    await saved(scope, 'New input before hydration');
    await noConflict(page);
    await page.reload();
    await visible(page, 'New input before hydration');
    await noConflict(page);
  });
  for (const refresh of ['none', 'refreshDrafts', 'pull']) {
    test(engine + ': send-pull regression: ' + refresh + ' cannot refill or clear a pending send', { timeout: 30_000 }, async t => {
      const { a, b, scope, url } = await tabs(t, engine);
      // Only one mounted editor participates until acknowledgement. The old
      // server draft must not become a conflicting edit in a fresh profile.
      await b.close();
      await edit(a, 'Send this draft exactly once');
      await saved(scope, 'Send this draft exactly once');
      const sentBefore = fixture.sends.length;
      const send = fixture.holdNextSend();
      t.after(() => send.release());
      await a.locator('button.send').click();
      await send.seen;
      await visible(a, '');
      if (refresh !== 'none') await a.evaluate(method => window.fixture[method](), refresh);
      await visible(a, '');
      assert.notEqual(fixture.read(scope).deleted, true, 'No deletion before the send acknowledgement');
      assert.equal(fixture.read(scope).text, 'Send this draft exactly once');
      const response = a.waitForResponse(r => r.url().endsWith('/fixture/send'));
      send.release();
      await response;
      await expect.poll(() => reopened(scope).deleted).toBe(true);
      await a.reload();
      await visible(a, '');
      const otherProfile = await browsers.get(engine).newContext({ serviceWorkers: 'block' });
      t.after(() => otherProfile.close());
      const c = await otherProfile.newPage();
      await c.goto(url);
      await c.waitForFunction(() => window.fixture?.ready);
      await edit(c, 'Next unsent message');
      await saved(scope, 'Next unsent message');
      await noConflict(a, c);
      assert.equal(fixture.sends.length, sentBefore + 1, 'Refresh never resends the message');
    });
  }
  test(engine + ': send-pull regression: failed send restores its draft after both refresh paths', { timeout: 30_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await b.close();
    await edit(a, 'Recover a failed send');
    await saved(scope, 'Recover a failed send');
    const send = fixture.holdNextSend({ status: 503 });
    t.after(() => send.release());
    await a.locator('button.send').click();
    await send.seen;
    await a.evaluate(async () => { await window.fixture.refreshDrafts(); await window.fixture.pull(); });
    await visible(a, '');
    assert.notEqual(fixture.read(scope).deleted, true);
    send.release();
    await visible(a, 'Recover a failed send');
    await saved(scope, 'Recover a failed send');
    await a.reload();
    await visible(a, 'Recover a failed send');
    await noConflict(a);
  });
  test(engine + ': failed send recovery never overwrites an active Chinese composition', { timeout: 30_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await b.close();
    await edit(a, 'First message that will fail');
    await saved(scope, 'First message that will fail');
    const send = fixture.holdNextSend({ status: 503 });
    t.after(() => send.release());
    await a.locator('button.send').click();
    await send.seen;
    await visible(a, '');
    const composer = a.locator('textarea');
    await composer.focus();
    if (engine === 'chromium') {
      const cdp = await a.context().newCDPSession(a);
      await cdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
    } else {
      await composer.evaluate(node => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
        setValue.call(node, 'nihao');
        node.dispatchEvent(new InputEvent('input', {
          bubbles: true, data: 'nihao', inputType: 'insertCompositionText', isComposing: true,
        }));
      });
    }
    await visible(a, 'nihao');
    const failedResponse = a.waitForResponse(r => r.url().endsWith('/fixture/send'));
    send.release();
    await failedResponse;
    await a.waitForTimeout(300);
    await visible(a, 'nihao');
  });
  test(engine + ': continuous Chinese composition preserves previously confirmed characters across reload', { timeout: 30_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await b.close();
    await edit(a, 'older');
    await saved(scope, 'older');
    const composer = a.locator('textarea');
    await composer.focus();
    await composer.press('End');
    if (engine === 'chromium') {
      const cdp = await a.context().newCDPSession(a);
      await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
      await cdp.send('Input.insertText', { text: '你' });
      await visible(a, 'older你');
      await a.waitForTimeout(70);
      await cdp.send('Input.imeSetComposition', { text: 'hao', selectionStart: 3, selectionEnd: 3 });
      await visible(a, 'older你hao');
    } else {
      await composer.evaluate(node => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
        setValue.call(node, 'olderni');
        node.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'ni', inputType: 'insertCompositionText', isComposing: true }));
        setValue.call(node, 'older你');
        node.dispatchEvent(new InputEvent('input', { bubbles: true, data: '你', inputType: 'insertText', isComposing: false }));
        node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' }));
      });
      await a.waitForTimeout(70);
      await composer.evaluate(node => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
        setValue.call(node, 'older你hao');
        node.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'hao', inputType: 'insertCompositionText', isComposing: true }));
      });
    }
    await a.reload();
    await visible(a, 'older你');
  });
  test(engine + ': cross-tab Replace overwrites remote draft and Send A preserves newer B', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await edit(a, 'Draft A');
    await saved(scope, 'Draft A');
    await a.locator('textarea').blur();
    await edit(b, 'Draft B');
    await saved(scope, 'Draft B');
    const banner = a.locator('.composer-draft-available');
    await expect(banner).toBeVisible();
    // Clicking Replace (second button) promotes Draft A over Draft B on the server.
    await banner.locator('button').nth(1).click();
    await expect(banner).toHaveCount(0);
    await saved(scope, 'Draft A');
    // Now B saves Draft B2; A sends Draft A without deleting Draft B2 on the server.
    await edit(b, 'Draft B2');
    await saved(scope, 'Draft B2');
    await expect(banner).toBeVisible();
    const sentBefore = fixture.sends.length;
    await a.locator('button.send').click();
    await expect.poll(() => fixture.sends.length, { timeout: 10_000 }).toBe(sentBefore + 1);
    assert.equal(fixture.sends.at(-1).text, 'Draft A');
    await a.waitForTimeout(500);
    assert.equal(reopened(scope).text, 'Draft B2', 'sending Draft A must not delete newer Draft B2');
  });
  test(engine + ': separate-device send A clears visible A without overwriting or deleting server B', { timeout: 45_000 }, async t => {
    const { a, b, scope, url } = await tabs(t, engine);
    await b.close();
    await edit(a, 'Device A draft');
    await saved(scope, 'Device A draft');
    await a.reload();
    await visible(a, 'Device A draft');
    await a.locator('textarea').focus();
    // Separate browser storage environment (Device B) saves a newer draft B.
    const deviceB = await browsers.get(engine).newContext({ serviceWorkers: 'block' });
    t.after(() => deviceB.close());
    const pageB = await deviceB.newPage();
    await pageB.goto(url);
    await pageB.waitForFunction(() => window.fixture?.ready);
    await edit(pageB, 'Device B newer draft');
    await saved(scope, 'Device B newer draft');
    // Device A pulls B, keeps visible A, blurs, then sends A.
    await a.evaluate(() => window.fixture.pull());
    await expect(a.locator('.composer-draft-available')).toBeVisible();
    await visible(a, 'Device A draft');
    await a.locator('textarea').blur();
    const sentBefore = fixture.sends.length;
    await a.locator('button.send').click();
    await expect.poll(() => fixture.sends.length, { timeout: 10_000 }).toBe(sentBefore + 1);
    assert.equal(fixture.sends.at(-1).text, 'Device A draft');
    await visible(a, '');
    await a.waitForTimeout(500);
    assert.equal(reopened(scope).text, 'Device B newer draft', 'sending A must keep Device B draft on server');
  });
  test(engine + ': failed send of A while tab B saved B recovers A across reload without marking B synced as A', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await edit(a, 'Draft A');
    await saved(scope, 'Draft A');
    await a.locator('textarea').blur();
    await edit(b, 'Draft B');
    await saved(scope, 'Draft B');
    await expect(a.locator('.composer-draft-available')).toBeVisible();
    const send = fixture.holdNextSend({ status: 503 });
    t.after(() => send.release());
    await a.locator('button.send').click();
    await send.seen;
    send.release();
    await visible(a, 'Draft A');
    assert.equal(reopened(scope).text, 'Draft B', 'failed send of A must keep Draft B intact on server');
    await a.reload();
    await visible(a, 'Draft A');
    await a.evaluate(() => window.fixture.pull());
    await a.waitForTimeout(800);
    await visible(a, 'Draft A');
    assert.equal(reopened(scope).text, 'Draft B', 'reloading recovered A must not auto-upload A over server Draft B');
    await expect(a.locator('.composer-draft-conflict')).toBeVisible();
  });
  test(engine + ': newer saved edit retires stale remote offer so sending it clears the server draft', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await edit(a, 'Draft A');
    await saved(scope, 'Draft A');
    await a.locator('textarea').blur();
    await edit(b, 'Draft B');
    await saved(scope, 'Draft B');
    await expect(a.locator('.composer-draft-available')).toBeVisible();
    // Tab A types Draft C directly without clicking Restore/Replace.
    await edit(a, 'Draft C');
    await saved(scope, 'Draft C');
    await expect(a.locator('.composer-draft-available')).toHaveCount(0);
    const sentBefore = fixture.sends.length;
    await a.locator('button.send').click();
    await expect.poll(() => fixture.sends.length, { timeout: 10_000 }).toBe(sentBefore + 1);
    assert.equal(fixture.sends.at(-1).text, 'Draft C');
    await expect.poll(() => reopened(scope).deleted, { timeout: 10_000 }).toBe(true);
    await a.reload();
    await visible(a, '');
  });
  test(engine + ': sending new edit within 150ms of stale remote offer clears server draft without waiting for debounce', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await edit(a, 'Draft A');
    await saved(scope, 'Draft A');
    await a.locator('textarea').blur();
    await edit(b, 'Draft B');
    await saved(scope, 'Draft B');
    await expect(a.locator('.composer-draft-available')).toBeVisible();
    await edit(a, 'Draft C fast');
    await a.waitForTimeout(150);
    const sentBefore = fixture.sends.length;
    await a.locator('button.send').click();
    await expect.poll(() => fixture.sends.length, { timeout: 10_000 }).toBe(sentBefore + 1);
    assert.equal(fixture.sends.at(-1).text, 'Draft C fast');
    await expect.poll(() => reopened(scope).deleted, { timeout: 10_000 }).toBe(true);
    await a.reload();
    await visible(a, '');
  });
  test(engine + ': cross-device failed send of A while Device B saved B keeps B on server across reload', { timeout: 45_000 }, async t => {
    const { a, b, scope, url } = await tabs(t, engine);
    await b.close();
    await edit(a, 'Device A draft');
    await saved(scope, 'Device A draft');
    await a.reload();
    await visible(a, 'Device A draft');
    await a.locator('textarea').focus();
    const deviceB = await browsers.get(engine).newContext({ serviceWorkers: 'block' });
    t.after(() => deviceB.close());
    const pageB = await deviceB.newPage();
    await pageB.goto(url);
    await pageB.waitForFunction(() => window.fixture?.ready);
    await edit(pageB, 'Device B newer draft');
    await saved(scope, 'Device B newer draft');
    await a.evaluate(() => window.fixture.pull());
    await expect(a.locator('.composer-draft-available')).toBeVisible();
    await a.locator('textarea').blur();
    const send = fixture.holdNextSend({ status: 503 });
    t.after(() => send.release());
    await a.locator('button.send').click();
    await send.seen;
    send.release();
    await visible(a, 'Device A draft');
    await a.reload();
    await visible(a, 'Device A draft');
    await a.evaluate(() => window.fixture.pull());
    await a.waitForTimeout(800);
    await visible(a, 'Device A draft');
    assert.equal(reopened(scope).text, 'Device B newer draft', 'cross-device failed-send reload must not auto-upload A over B');
    await expect(a.locator('.composer-draft-conflict')).toBeVisible();
  });
  test(engine + ': aborted second Chinese composition still syncs previously confirmed text to server', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await b.close();
    await edit(a, 'Draft A');
    await saved(scope, 'Draft A');
    const composer = a.locator('textarea');
    await composer.focus();
    await composer.press('End');
    if (engine === 'chromium') {
      const cdp = await a.context().newCDPSession(a);
      await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
      await cdp.send('Input.insertText', { text: '你' });
      await visible(a, 'Draft A你');
      await a.waitForTimeout(70);
      await cdp.send('Input.imeSetComposition', { text: 'hao', selectionStart: 3, selectionEnd: 3 });
      await composer.blur();
    } else {
      await composer.evaluate(node => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
        setValue.call(node, 'Draft Ani');
        node.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'ni', inputType: 'insertCompositionText', isComposing: true }));
        setValue.call(node, 'Draft A你');
        node.dispatchEvent(new InputEvent('input', { bubbles: true, data: '你', inputType: 'insertText', isComposing: false }));
        node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' }));
      });
      await a.waitForTimeout(70);
      await composer.evaluate(node => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
        setValue.call(node, 'Draft A你hao');
        node.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'hao', inputType: 'insertCompositionText', isComposing: true }));
        node.blur();
        node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'hao' }));
      });
    }
    await saved(scope, 'Draft A你');
    assert.equal(reopened(scope).text, 'Draft A你');
  });
  test(engine + ': simultaneous same-draft edits converge in actual storage-event order', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await Promise.all([edit(a, 'Concurrent edit A'), edit(b, 'Concurrent edit B')]);
    await expect.poll(() => a.evaluate(() => Boolean(window.__lastRecordedDraftEdit))).toBe(true);
    await expect.poll(() => b.evaluate(() => Boolean(window.__lastRecordedDraftEdit))).toBe(true);
    const edits = await Promise.all([a, b].map(page => page.evaluate(() => window.__lastRecordedDraftEdit)));
    const newest = compareDraftDeviceEdits(edits[0], edits[1]) > 0 ? edits[0] : edits[1];
    await saved(scope, newest.snapshot.text);
    assert.equal(reopened(scope).text, newest.snapshot.text);
    await a.reload();
    await b.reload();
    await visible(a, newest.snapshot.text);
    await visible(b, newest.snapshot.text);
    await noConflict(a, b);
  });
  test(engine + ': delayed save ACK cannot overwrite another tab or return after refresh', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    const pending = fixture.holdNextSave('Saved A with ACK held');
    t.after(() => pending.release());
    const request = a.waitForRequest(r => r.url().endsWith('/api/chat/drafts/sync') &&
      r.postDataJSON().scopes.some(s => s.mutation?.text === 'Saved A with ACK held'));
    await edit(a, 'Saved A with ACK held');
    await pending.seen;
    const heldRequest = await request;
    await edit(b, 'Newer edit B');
    // Background updates never auto-overwrite an edited composer; Tab A keeps
    // its live text while offering the newer snapshot, and reload converges.
    await visible(a, 'Saved A with ACK held');
    const response = heldRequest.response();
    pending.release();
    const acknowledgement = await response;
    assert.ok(acknowledgement, 'The held save actually receives its HTTP acknowledgement');
    assert.equal(acknowledgement.status(), 200);
    assert.equal(await acknowledgement.finished(), null);
    await saved(scope, 'Newer edit B');
    await a.reload();
    await visible(a, 'Newer edit B');
    await saved(scope, 'Newer edit B');
    assert.equal(reopened(scope).text, 'Newer edit B');
    await noConflict(a, b);
  });
  test(engine + ': failed local draft write never claims the new draft was saved', { timeout: 45_000 }, async t => {
    const { a, b, scope, errors } = await tabs(t, engine);
    await b.close();
    await edit(a, 'Saved baseline');
    await saved(scope, 'Saved baseline');
    const outage = fixture.failDraftSync(scope, 'unavailable');
    errors.expectFault(scope, outage);
    t.after(() => outage.recover());
    await a.evaluate(() => {
      window.originalDraftSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith('workbench.draft-') || key.startsWith('workbench.composer-draft.')) {
          throw new DOMException('fixture quota', 'QuotaExceededError');
        }
        return window.originalDraftSet.call(this, key, value);
      };
    });
    await edit(a, 'Unsaved draft because storage failed');
    await expect(a.locator('.composer-draft-status')).toContainText('Could not save this draft on this device');
    assert.equal(fixture.read(scope).text, 'Saved baseline');
    await a.evaluate(() => { Storage.prototype.setItem = window.originalDraftSet; });
    outage.recover();
    await edit(a, 'Recovered draft');
    await saved(scope, 'Recovered draft');
    const saveWarning = a.locator('.composer-draft-status').filter({ hasText: 'Could not save this draft' });
    await expect(saveWarning).toHaveCount(0);
  });
  test(engine + ': long offline draft survives reopening and reconnect', { timeout: 45_000 }, async t => {
    const { a, b, context, scope, url, errors } = await tabs(t, engine);
    await b.close();
    await edit(a, 'Saved baseline');
    await saved(scope, 'Saved baseline');
    const outage = fixture.failDraftSync(scope, 'unavailable');
    errors.expectFault(scope, outage);
    t.after(() => outage.recover());
    const longText = '中文草稿αβ\n'.repeat(2200) + 'END';
    assert.ok(longText.length > 10_000);
    await edit(a, longText);
    await expect.poll(() => a.evaluate(() => window.fixture.journal()?.snapshot?.text?.length || 0))
      .toBe(longText.length);
    await expect.poll(() => outage.mutations).toBeGreaterThan(0);
    await a.close();
    const reopenedPage = await context.newPage();
    const rejected = reopenedPage.waitForResponse(response => response.url().endsWith('/api/chat/drafts/sync')
      && response.status() === 503).then(response => response.finished());
    await reopenedPage.goto(url);
    await visible(reopenedPage, longText);
    assert.equal(fixture.read(scope).text, 'Saved baseline');
    // Observe this new document's outage before reloading it; otherwise WebKit
    // may cancel its first pull before the fixture can deliver the 503.
    await rejected;
    await reopenedPage.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    outage.recover();
    await reopenedPage.reload();
    await visible(reopenedPage, longText);
    await saved(scope, longText);
    assert.equal(reopened(scope).text, longText);
    await noConflict(reopenedPage);
  });
  for (const faultMode of ['unavailable', 'disconnect']) {
    test(engine + ': pending journal survives ' + faultMode + ', refresh and closing both tabs before save', { timeout: 45_000 }, async t => {
      const { a, b, context, scope, url, errors } = await tabs(t, engine);
      await edit(a, 'Saved baseline');
      await saved(scope, 'Saved baseline');
      const outage = fixture.failDraftSync(scope, faultMode);
      errors.expectFault(scope, outage);
      t.after(() => outage.recover());
      await edit(a, 'Unsaved edit before tab closure');
      await visible(b, 'Unsaved edit before tab closure');
      await expect.poll(() => outage.mutations).toBeGreaterThan(0);
      await a.reload();
      await visible(a, 'Unsaved edit before tab closure');
      await a.close();
      await b.close();
      const recovered = await context.newPage();
      // Observe this document's actual outage, not a cumulative request count
      // from the two tabs already closed. Otherwise recovery/reload can cancel
      // its first pull before the fixture has ever rejected that request.
      const rejected = faultMode === 'disconnect'
        ? recovered.waitForEvent('requestfailed', request => request.url().endsWith('/api/chat/drafts/sync'))
        : recovered.waitForResponse(response => response.url().endsWith('/api/chat/drafts/sync') && response.status() === 503)
          .then(response => response.finished());
      await recovered.goto(url);
      await visible(recovered, 'Unsaved edit before tab closure');
      assert.equal(fixture.read(scope).text, 'Saved baseline', 'Offline recovery must come from the browser journal');
      await rejected;
      await recovered.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
      outage.recover();
      await recovered.reload();
      await visible(recovered, 'Unsaved edit before tab closure');
      await saved(scope, 'Unsaved edit before tab closure');
      assert.equal(reopened(scope).text, 'Unsaved edit before tab closure');
      await noConflict(recovered);
    });
  }
  test(engine + ': send clearing waits for its real ACK and cannot erase a newer tab edit', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await edit(a, 'First sent draft');
    await saved(scope, 'First sent draft');
    const send = fixture.holdNextSend();
    t.after(() => send.release());
    await a.locator('button.send').click();
    assert.equal((await send.seen).text, 'First sent draft');
    await visible(a, '');
    await edit(b, 'Newer draft during send');
    await saved(scope, 'Newer draft during send');
    const response = a.waitForResponse(r => r.url().endsWith('/fixture/send'));
    send.release();
    await response;
    await visible(b, 'Newer draft during send');
    assert.equal(reopened(scope).text, 'Newer draft during send');
    await b.locator('button.send').click();
    await expect.poll(() => fixture.read(scope).deleted).toBe(true);
    await visible(b, '');
    assert.equal(reopened(scope).deleted, true);
    await noConflict(a, b);
  });
  test(engine + ': delayed pre-send save cannot turn the temporary blank into an edit', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    const save = fixture.holdNextSave('Send before debounce');
    const send = fixture.holdNextSend();
    t.after(() => { save.release(); send.release(); });
    const request = a.waitForRequest(r => r.url().endsWith('/api/chat/drafts/sync') &&
      r.postDataJSON().scopes.some(s => s.mutation?.text === 'Send before debounce'));
    await edit(a, 'Send before debounce');
    await a.locator('button.send').click();
    await Promise.all([save.seen, send.seen]);
    await visible(a, '');
    const ack = (await request).response();
    save.release();
    const acknowledgement = await ack;
    assert.ok(acknowledgement, 'The pre-send save ACK reaches the actual browser');
    assert.equal(acknowledgement.status(), 200);
    assert.equal(await acknowledgement.finished(), null);
    await visible(a, '');
    assert.equal(fixture.read(scope).text, 'Send before debounce', 'Transient blank retains durable recovery');
    send.release();
    await expect.poll(() => fixture.read(scope).deleted).toBe(true);
    await visible(a, '');
    await visible(b, '');
    await noConflict(a, b);
  });
  test(engine + ': a hidden tab cannot resurrect a same-text attachment removal on reentry', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await edit(a, 'Same text in both tabs');
    await saved(scope, 'Same text in both tabs');
    await a.locator('input[type=file]').setInputFiles({
      name: 'removed-while-hidden.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic hidden-tab removal'),
    });
    await expect.poll(() => fixture.read(scope).attachments?.length || 0).toBe(1);
    await expect(b.getByRole('button', { name: 'removed-while-hidden.txt', exact: true })).toBeVisible();
    await a.locator('[data-draft-visibility]').click();
    await expect(a.locator('textarea')).toBeHidden();
    await b.getByRole('button', { name: /Remove.*removed-while-hidden\.txt/ }).click();
    await expect.poll(() => fixture.read(scope).attachments?.length || 0).toBe(0);
    await expect.poll(() => b.evaluate(() => window.fixture.journal()?.pending)).toBe(false);
    const removedOrder = await b.evaluate(() => window.fixture.journal().edit_order);
    const pull = a.waitForRequest(r => r.url().endsWith('/api/chat/drafts/sync') &&
      r.postDataJSON().scopes.some(s => s.scope_token === scope && !s.mutation));
    await a.locator('[data-draft-visibility]').click();
    const response = await (await pull).response();
    assert.ok(response);
    assert.equal(await response.finished(), null);
    await expect(a.getByRole('button', { name: 'removed-while-hidden.txt', exact: true })).toHaveCount(0);
    assert.equal(fixture.read(scope).attachments.length, 0);
    assert.equal(await a.evaluate(() => window.fixture.journal().edit_order), removedOrder,
      'Reentry is not a new attachment edit');
    await a.reload();
    await visible(a, 'Same text in both tabs');
    await expect(a.getByRole('button', { name: 'removed-while-hidden.txt', exact: true })).toHaveCount(0);
    assert.equal(reopened(scope).attachments.length, 0);
    await noConflict(a, b);
  });

  test(engine + ': uploaded attachments survive cross-tab edits, refresh and tab closure', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await edit(a, 'Draft with attachment');
    await saved(scope, 'Draft with attachment');
    await a.locator('input[type=file]').setInputFiles({
      name: 'retained.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic attachment retained across edits'),
    });
    await expect.poll(() => fixture.read(scope).attachments?.length || 0).toBe(1);
    const [attachment] = fixture.read(scope).attachments;
    await expect(b.getByRole('button', { name: 'retained.txt', exact: true })).toBeVisible();
    await edit(b, 'B edited without removing the attachment');
    await saved(scope, 'B edited without removing the attachment');
    assert.equal(fixture.read(scope).attachments[0].attachment_id, attachment.attachment_id);
    await b.reload();
    await visible(b, 'B edited without removing the attachment');
    await expect(b.getByRole('button', { name: 'retained.txt', exact: true })).toBeVisible();
    await a.close();
    await edit(b, 'Still attached after closing A');
    await saved(scope, 'Still attached after closing A');
    assert.equal(reopened(scope).attachments[0].attachment_id, attachment.attachment_id);
    const content = await b.request.post(fixture.base + '/api/chat/drafts/attachments/content', {
      data: { scope_token: scope, attachment_id: attachment.attachment_id },
    });
    assert.equal(content.status(), 200);
    assert.equal(await content.text(), 'Synthetic attachment retained across edits');
    await b.getByRole('button', { name: /Remove.*retained\.txt/ }).click();
    await expect.poll(() => fixture.read(scope).attachments?.length || 0).toBe(0);
    await b.reload();
    await visible(b, 'Still attached after closing A');
    await expect(b.getByRole('button', { name: 'retained.txt', exact: true })).toHaveCount(0);
    assert.equal(reopened(scope).attachments.length, 0, 'Explicit removal survives refresh without resurrection');
    await noConflict(b);
  });
}

// A server draft that answers after the person already tapped the composer used
// to be written into the field mid-session, which drops the iOS candidate bar and
// autocorrection. It is now held until the field gives up focus.
for (const engine of engines) {
  async function lateAdoption(t) {
    const agent = 'late-adoption-' + (++nextAgent);
    // A real second device leaves the draft on the server.
    const seederContext = await browsers.get(engine).newContext({ serviceWorkers: 'block' });
    const seeder = await seederContext.newPage();
    await seeder.goto(fixture.base + '/?agent=' + agent);
    await seeder.waitForFunction(() => window.fixture?.ready);
    const { scope } = await seeder.evaluate(() => ({ scope: window.fixture.scope }));
    await seeder.locator('textarea').fill('Draft left on the other device');
    await expect.poll(() => fixture.read(scope).text || '', { timeout: 10_000 })
      .toBe('Draft left on the other device');
    await seederContext.close();

    // The next visitor has no local journal: the server copy is the only draft.
    const context = await browsers.get(engine).newContext({ serviceWorkers: 'block' });
    await context.addInitScript(() => {
      window.__valueWrites = 0;
      const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
      Object.defineProperty(HTMLTextAreaElement.prototype, 'value', {
        configurable: true,
        get() { return descriptor.get.call(this); },
        set(next) { window.__valueWrites += 1; return descriptor.set.call(this, next); },
      });
    });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let arrived;
    const pulled = new Promise(resolve => { arrived = resolve; });
    await context.route('**/api/chat/drafts/sync', async route => {
      // The composer's own saves are mutations; only the read is held here.
      if (route.request().postDataJSON().scopes?.some(item => item.mutation)) return route.continue();
      const response = await route.fetch();
      arrived();
      await gate;
      await route.fulfill({ response });
    });
    t.after(async () => { release(); await context.unrouteAll({ behavior: 'wait' }); await context.close(); });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(fixture.base + '/?agent=' + agent);
    await page.waitForFunction(() => window.fixture?.ready);
    await pulled;
    return { page, errors, release, scope };
  }

  test(engine + ': a draft answering behind a held pull never rewrites the focused field or auto-adopts on blur', { timeout: 40_000 }, async t => {
    const { page, errors, release } = await lateAdoption(t);
    const composer = page.locator('textarea');
    await composer.click();
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA',
      'the person holds the field when the draft answers');
    release();
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => window.__valueWrites), 0,
      'a draft that answers while the field owns the keyboard must not write its value');
    await expect(composer).toHaveValue('');
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA',
      'the input session keeps the field');
    // Blur must never auto-adopt; the user explicitly chooses to restore via the banner.
    await composer.blur();
    await page.waitForTimeout(400);
    await expect(composer).toHaveValue('');
    const banner = page.locator('.composer-draft-available');
    await expect(banner).toBeVisible();
    await banner.locator('button').first().click();
    await expect(composer).toHaveValue('Draft left on the other device');
    assert.deepEqual(errors, []);
  });

  test(engine + ': a newer draft from another tab never rewrites an edited field', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    await edit(a, 'Text the person is still typing');
    await saved(scope, 'Text the person is still typing');
    // Count every value write the page makes from here on.
    await a.evaluate(() => {
      window.__writes = 0;
      const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
      Object.defineProperty(HTMLTextAreaElement.prototype, 'value', {
        configurable: true,
        get() { return descriptor.get.call(this); },
        set(next) { window.__writes += 1; return descriptor.set.call(this, next); },
      });
    });
    assert.equal(await a.evaluate(() => document.activeElement?.tagName), 'TEXTAREA',
      'the person still holds the field when the other tab saves');
    await edit(b, 'Newer draft from the other tab');
    await saved(scope, 'Newer draft from the other tab');
    await a.waitForTimeout(1500);
    assert.equal(await a.evaluate(() => window.__writes), 0,
      'a newer draft must not be written into a field the person is typing in');
    await expect(a.locator('textarea')).toHaveValue('Text the person is still typing');
    assert.equal(await a.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
    // Blur must not overwrite either; explicit restore adopts the newer snapshot.
    await a.evaluate(() => document.activeElement?.blur());
    await a.waitForTimeout(400);
    await expect(a.locator('textarea')).toHaveValue('Text the person is still typing');
    const banner = a.locator('.composer-draft-available');
    await expect(banner).toBeVisible();
    await banner.locator('button').first().click();
    await expect(a.locator('textarea')).toHaveValue('Newer draft from the other tab');
  });

  test(engine + ': typing then deleting back to empty does not resurrect a remote draft', { timeout: 40_000 }, async t => {
    const { page, errors, release } = await lateAdoption(t);
    const composer = page.locator('textarea');
    await composer.click();
    release();
    await page.waitForTimeout(1000);
    await expect(composer).toHaveValue('');
    await page.keyboard.type('x');
    await expect(composer).toHaveValue('x');
    await page.keyboard.press('Backspace');
    await expect(composer).toHaveValue('');
    await composer.blur();
    await page.waitForTimeout(800);
    await expect(composer).toHaveValue('');
    assert.deepEqual(errors, []);
  });

  test(engine + ': text typed while a remote draft arrives is never replaced by it', { timeout: 40_000 }, async t => {
    const { page, errors, release } = await lateAdoption(t);
    const composer = page.locator('textarea');
    await composer.click();
    release();
    await page.waitForTimeout(1000);
    await page.keyboard.type('mine');
    await expect(composer).toHaveValue('mine');
    await composer.blur();
    await page.waitForTimeout(800);
    await expect(composer).toHaveValue('mine');
    assert.deepEqual(errors, []);
  });

  test(engine + ': pressing Send submits the text the person saw, not a remote draft', { timeout: 45_000 }, async t => {
    const { a, b, scope } = await tabs(t, engine);
    const composer = a.locator('textarea');
    await edit(a, 'my own message');
    await saved(scope, 'my own message');
    await a.evaluate(() => {
      window.__wrote = [];
      const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
      Object.defineProperty(HTMLTextAreaElement.prototype, 'value', {
        configurable: true,
        get() { return descriptor.get.call(this); },
        set(next) { window.__wrote.push(next); return descriptor.set.call(this, next); },
      });
    });
    assert.equal(await a.evaluate(() => document.activeElement?.tagName), 'TEXTAREA',
      'the person holds the field when the draft arrives');
    await edit(b, 'Remote draft from the other tab');
    await saved(scope, 'Remote draft from the other tab');
    await a.waitForTimeout(1500);
    assert.deepEqual(await a.evaluate(() => window.__wrote), [],
      'the remote draft stays out of the field the person is writing in');
    await expect(composer).toHaveValue('my own message');
    const sentBefore = fixture.sends.length;
    await a.locator('button.send').click();
    await expect.poll(() => fixture.sends.length, { timeout: 10_000 }).toBe(sentBefore + 1);
    assert.equal(fixture.sends.at(-1).text, 'my own message',
      'the press must send what was on screen, not a remote draft');
    assert.deepEqual(await a.evaluate(() => window.__wrote.includes('Remote draft from the other tab')), false,
      'the remote draft must never be written into the field');
    await expect(composer).toHaveValue('');
  });
}
if (engines.includes('chromium')) test('outage diagnostic allowance requires the injected fault and its failed request', () => {
  const syncUrl = 'http://127.0.0.1:12345/api/chat/drafts/sync';
  const page = {};
  const scope = 'synthetic-scope';
  const diagnostic = new Error('Fetch API cannot load ' + syncUrl + ' due to access control checks.');
  function scenario({ browser = 'webkit', expected = true, failed = true, active = true, activeAtRequest = true,
    requestScope = scope, requestUrl = syncUrl, errorPage = page, error = diagnostic, mode = 'disconnect' } = {}) {
    const guard = createDraftDisconnectErrors(browser, syncUrl);
    const fault = { mode, active: activeAtRequest };
    if (expected) guard.expectFault(scope, fault);
    const request = { method: () => 'POST', url: () => requestUrl,
      postDataJSON: () => ({ scopes: [{ scope_token: requestScope }] }),
      frame: () => ({ page: () => page }) };
    guard.request(request);
    fault.active = active;
    guard.pageError(errorPage, error); // WebKit may deliver pageerror before requestfailed.
    if (failed) guard.failed(request);
    return guard;
  }
  assert.deepEqual(scenario().unexpected(), []);
  assert.deepEqual(scenario({ active: false }).unexpected(), [],
    'A late native diagnostic remains attributable to its failed injected request after recovery');
  assert.deepEqual(scenario({ mode: 'unavailable' }).unexpected(), []);
  const splitNativeError = new Error('/127.0.0.1:12345/api/chat/drafts/sync due to access control checks.');
  splitNativeError.stack = diagnostic.message + '\n    at callSyncEndpoint';
  assert.deepEqual(scenario({ error: splitNativeError }).unexpected(), [],
    'WebKit serialization splitting a URL still requires a matching failed request');
  assert.equal(scenario({ error: splitNativeError, failed: false }).unexpected().length, 1);
  assert.equal(scenario({ mode: 'unavailable', failed: false }).unexpected().length, 1,
    'A received 503 is not itself a failed request or permission to ignore an error');
  assert.throws(() => scenario({ mode: 'unconfigured' }), /Only an injected draft outage/);
  for (const variation of [
    { browser: 'chromium' }, { expected: false }, { failed: false }, { activeAtRequest: false },
    { requestScope: 'another-agent' }, { requestUrl: syncUrl + '?other=1' },
    { errorPage: {} }, { error: new Error('Unrelated script failure') },
    { error: new Error('Fetch API cannot load http://example.invalid/api/chat/drafts/sync due to access control checks.') },
  ]) assert.equal(scenario(variation).unexpected().length, 1, JSON.stringify(variation));
  const duplicate = scenario();
  duplicate.pageError(page, diagnostic);
  assert.equal(duplicate.unexpected().length, 1, 'One failed request cannot excuse two page errors');
});

}
