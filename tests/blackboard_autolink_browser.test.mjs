// Real Chromium: a bare blackboard path typed by an Agent has to arrive as a real
// anchor with the relative href the interception knows, on desktop and on a phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createBlackboardAutolinkBrowserFixture } from './helpers/blackboardAutolinkBrowserFixture.mjs';

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
];

const BARE = '/blackboard/hashi4/bb_0b6bf35989b04695';

test('a bare blackboard path becomes one anchor that keeps the instance it names', async (t) => {
  const fixture = await createBlackboardAutolinkBrowserFixture();
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await fixture.close(); });

  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto(fixture.base + '/');
    await page.waitForFunction(() => window.fixtureReady === true);
    await page.waitForSelector('[data-message-key="bare-path"] a', { state: 'attached' });

    const bare = await page.locator('[data-message-key="bare-path"] a[data-blackboard-link]').evaluateAll(
      (nodes) => nodes.map((node) => ({ href: node.getAttribute('href'), text: node.textContent })));
    assert.equal(bare.length, 1, viewport.name + ': exactly one link for one path');
    assert.ok(bare[0].href.includes(BARE), viewport.name + ': href keeps the path, got ' + bare[0].href);
    assert.ok(!/^https?:/u.test(bare[0].href), viewport.name + ': the href stays relative (no host is baked in)');
    assert.equal(bare[0].text.trim(), BARE);

    const markdown = await page.locator('[data-message-key="markdown-link"] a').count();
    const nested = await page.locator('[data-message-key="markdown-link"] a a').count();
    assert.equal(markdown, 1, viewport.name + ': the hand-written link stays one anchor');
    assert.equal(nested, 0, viewport.name + ': a link is never wrapped twice');

    const codeLinks = await page.locator('[data-message-key="fenced-code"] pre a').count();
    const codeText = await page.locator('[data-message-key="fenced-code"] pre').textContent();
    assert.equal(codeLinks, 0, viewport.name + ': fenced code keeps its literal example');
    assert.ok(codeText.includes('/blackboard/inst-a/bb_3'), viewport.name + ': the example text is still there');

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    assert.equal(overflow, false, viewport.name + ': no sideways scroll');
    assert.deepEqual(errors, [], viewport.name + ': no page errors');
    await context.close();
  }
});

test('updating one message from a plain link to a board link keeps the transcript mounted', async (t) => {
  const fixture = await createBlackboardAutolinkBrowserFixture();
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await fixture.close(); });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(fixture.base + '/');
  await page.waitForFunction(() => window.fixtureReady === true);
  await page.waitForSelector('[data-message-key="markdown-link"] a', { state: 'attached' });

  // The same message ref keeps its identity while the link changes: MessageLink now
  // renders with a different board condition on the same mount, so the hooks have to
  // run in the same order or React drops the whole transcript.
  await page.evaluate(() => window.fixtureSetLinkMarkdown('[打开外部](https://example.test/x)'));
  await page.waitForSelector('[data-message-key="markdown-link"] a[href="https://example.test/x"]', { state: 'attached' });
  await page.evaluate(() => window.fixtureSetLinkMarkdown('[打开黑板](/blackboard/inst-a/bb_2)'));
  await page.waitForSelector('[data-message-key="markdown-link"] a[data-blackboard-link]', { state: 'attached' });

  const board = await page.locator('[data-message-key="markdown-link"] a[data-blackboard-link]').evaluateAll(
    (nodes) => nodes.map((node) => node.getAttribute('href')));
  assert.deepEqual(board, ['/blackboard/inst-a/bb_2'], 'the board link replaces the plain one');
  assert.equal(await page.locator('[data-message-key]').count(), 3, 'every message is still rendered');
  assert.deepEqual(errors, [], 'no render error (Rendered fewer hooks than expected)');
  await context.close();
});

test('the whole path decides the link, never a prefix of it', async (t) => {
  const fixture = await createBlackboardAutolinkBrowserFixture();
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await fixture.close(); });

  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto(fixture.base + '/');
    await page.waitForFunction(() => window.fixtureReady === true);

    // A percent escape is part of the id: the policy decodes it, so the anchor has
    // to name board-next rather than the shorter id the scan would stop at.
    await page.evaluate(() => window.fixtureSetBareText('打开 /blackboard/review/board%2Dnext 看看'));
    await page.waitForFunction(() => {
      const path = document.querySelector('[data-message-key="bare-path"]');
      return !!path && path.querySelectorAll('a[data-blackboard-link]').length === 1;
    });
    const escaped = await page
      .locator('[data-message-key="bare-path"] a[data-blackboard-link]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')));
    assert.deepEqual(escaped, ['/blackboard/review/board-next'], viewport.name + ': the escaped id is decoded, got ' + escaped.join(','));

    // The same route inside a longer path is a different route: nothing to link.
    await page.evaluate(() => window.fixtureSetBareText('见 /docs/blackboard/review/board 说明'));
    await page.waitForFunction(() => {
      const path = document.querySelector('[data-message-key="bare-path"]');
      return !!path && path.querySelectorAll('a[data-blackboard-link]').length === 0;
    });
    const inline = await page
      .locator('[data-message-key="bare-path"]')
      .evaluate((node) => ({
        links: node.querySelectorAll('a[data-blackboard-link]').length,
        text: node.textContent || '',
      }));
    assert.equal(inline.links, 0, viewport.name + ': a longer route stays plain text');
    assert.ok(inline.text.includes('/docs/blackboard/review/board'), viewport.name + ': the longer path is still readable');

    await page.evaluate(() => window.fixtureSetBareText('打开 /blackboard/review/board%2Dnext/说明 看看'));
    await page.waitForFunction(() => (document.querySelector('[data-message-key="bare-path"]')?.textContent || '').includes('说明'));
    const nonAscii = await page.locator('[data-message-key="bare-path"]').evaluate((node) => ({
      links: node.querySelectorAll('a[data-blackboard-link]').length,
      text: node.textContent,
    }));
    assert.equal(nonAscii.links, 0, viewport.name + ': a non-ASCII sub-path stays plain text');
    assert.ok(nonAscii.text.includes('/说明'), viewport.name + ': the non-ASCII segment is still readable');

    await page.evaluate(() => window.fixtureSetBareText('打开 /blackboard/review/board%2Dnext//archive 看看'));
    await page.waitForFunction(() => (document.querySelector('[data-message-key="bare-path"]')?.textContent || '').includes('//archive'));
    const doubled = await page.locator('[data-message-key="bare-path"]').evaluate((node) => ({
      links: node.querySelectorAll('a[data-blackboard-link]').length,
      text: node.textContent,
    }));
    assert.equal(doubled.links, 0, viewport.name + ': a doubled slash stays plain text');
    assert.deepEqual(errors, [], viewport.name + ': no render error');
    await context.close();
  }
});
