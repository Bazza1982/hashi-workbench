// Real-Chromium checks at 390x844 that Simple Mode shows an always-visible way
// into the full workbench / Canvas / Minato, that the entries are tappable and
// never overflow, and that a framed (hosted) workspace does not render a second
// hamburger next to the host page's own navigation.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createSimpleWorkspaceChromeFixture } from './helpers/simpleWorkspaceChromeFixture.mjs';
import { workspaceShowsOwnNavigation } from '../src/features/simple-mode/simpleWorkspaceChrome.js';

const PHONE = { width: 390, height: 844 };
const round = value => Math.round(value * 10) / 10;

let browser;
let fixture;
before(async () => {
  fixture = await createSimpleWorkspaceChromeFixture();
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function open(query = '') {
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto(`${fixture.base}/${query}`);
  await page.waitForSelector('[data-simple-layout-entries]');
  return { context, page };
}

test('the full workbench, Canvas and Minato are reachable on a phone and tappable', async () => {
  const { context, page } = await open();
  try {
    const entries = await page.$$eval('[data-simple-layout-entry]', (nodes) => nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        layout: node.getAttribute('data-simple-layout-entry'),
        label: node.textContent.trim(),
        height: rect.height,
        right: rect.right,
      };
    }));
    assert.deepEqual(entries.map(entry => entry.layout), ['telegram', 'canvas', 'minato']);
    for (const entry of entries) {
      assert.ok(entry.height >= 44, `${entry.layout} must be a 44px target, got ${round(entry.height)}`);
      assert.ok(entry.right <= PHONE.width + 0.5, `${entry.layout} must stay inside the phone viewport`);
      assert.ok(entry.label.length > 0, `${entry.layout} must carry a label`);
    }
    const overflow = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth, width: window.innerWidth,
    }));
    assert.ok(overflow.scroll <= overflow.width + 1, `the chrome must not scroll sideways: ${overflow.scroll} > ${overflow.width}`);
    await page.tap('[data-simple-layout-entry="canvas"]');
    assert.deepEqual(await page.evaluate(() => globalThis.__opened), ['canvas']);
  } finally {
    await context.close();
  }
});

test('a framed workspace keeps its own conversation drawer instead of losing it', async () => {
  const standalone = await open();
  try {
    assert.equal(await standalone.page.$$eval('.simple-sessions-toggle', nodes => nodes.length), 1, 'a standalone workspace keeps its drawer toggle');
  } finally {
    await standalone.context.close();
  }
  // A framed page must not draw two hamburgers: the drawer toggle yields to the
  // Simple Mode menu button, and the list is opened from that menu instead.
  const hosted = await open('?hosted=1');
  try {
    assert.equal(await hosted.page.$$eval('.simple-sessions-toggle', nodes => nodes.length), 0, 'a hosted workspace does not draw a second hamburger');
    assert.equal(await hosted.page.getAttribute('[data-simple-workspace-chrome]', 'data-simple-hosted'), 'true', 'the framed state is reported instead of silently changing the controls');
    assert.equal(await hosted.page.$$eval('[data-simple-layout-entry]', nodes => nodes.length), 3, 'the way out stays available when hosted');
  } finally {
    await hosted.context.close();
  }
  const framedMenu = await open('?hosted=1&frame=menu');
  try {
    assert.equal(await framedMenu.page.$$eval('.simple-sessions-toggle', nodes => nodes.length), 0, 'the framed page draws no second hamburger');
    assert.equal(await framedMenu.page.$$eval('.simple-menu-button', nodes => nodes.length), 1, 'the Simple Mode menu is the single icon');
    await framedMenu.page.click('.simple-menu-button');
    await framedMenu.page.click('[data-simple-menu-sessions]');
    assert.deepEqual(
      await framedMenu.page.evaluate(() => globalThis.__workspaceActions || []),
      ['sessions'],
      'the single menu still opens the conversation list',
    );
    assert.equal(await framedMenu.page.$('.simple-menu'), null, 'choosing the list closes the menu');
  } finally {
    await framedMenu.context.close();
  }
});

test('with no assistant available the way out is still on screen', async () => {
  const { context, page } = await open('?frame=empty');
  try {
    assert.equal(await page.$$eval('[data-simple-layout-entry]', nodes => nodes.length), 3, 'an empty assistant list must not remove the way out of Simple Mode');
    assert.equal(await page.$$eval('.simple-no-assistant', nodes => nodes.length), 1, 'the empty state still explains itself');
  } finally {
    await context.close();
  }
});

test('the entries take their own row and never squeeze the conversation to nothing', async () => {
  const { context, page } = await open('?frame=workspace');
  try {
    const box = await page.evaluate(() => {
      const rect = (selector) => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const r = node.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) };
      };
      return {
        chrome: rect('[data-simple-workspace-chrome]'),
        conversation: rect('[data-probe="conversation"]'),
        composer: rect('[data-probe="composer"]'),
        width: window.innerWidth,
        scroll: document.documentElement.scrollWidth,
      };
    });
    assert.ok(box.chrome && box.conversation, 'the workspace row renders both the bar and the conversation');
    assert.ok(box.conversation.width >= 300, 'the conversation keeps its width beside the entries: ' + JSON.stringify(box));
    assert.ok(box.conversation.width <= box.width, 'the conversation never grows past the viewport');
    assert.ok(box.chrome.width >= box.width - 2, 'the bar spans the row: ' + JSON.stringify(box.chrome));
    assert.ok(box.chrome.y + box.chrome.height <= box.conversation.y + 1, 'the bar sits above the conversation');
    assert.ok(box.scroll <= box.width, 'no horizontal scroll: ' + box.scroll + ' > ' + box.width);
    // The composer must be reachable without scrolling sideways: the failure
    // this guards against (conversation 0px wide) put the input beyond x=390.
    assert.ok(box.composer, 'the conversation renders its composer');
    assert.ok(box.composer.x >= 0 && box.composer.right <= box.width + 0.5,
      'the composer stays inside the phone viewport: ' + JSON.stringify(box.composer));
    const entries = await page.$$eval('[data-simple-layout-entry]', nodes => nodes.map(n => Math.round(n.getBoundingClientRect().height)));
    assert.ok(entries.length === 3 && entries.every(h => h >= 44), 'every entry stays a 44px touch target: ' + JSON.stringify(entries));
  } finally {
    await context.close();
  }
});

test('only a top-level document is treated as owning its own navigation', () => {
  assert.equal(workspaceShowsOwnNavigation(null), true);
  assert.equal(workspaceShowsOwnNavigation({ self: 1, top: 1 }), true);
  assert.equal(workspaceShowsOwnNavigation({ self: {}, top: {} }), false);
  assert.equal(workspaceShowsOwnNavigation({}), true);
});
