// Real-Chromium checks for the desktop panel arrangement in Chat Mode.
//
// The component tests can only see `hidden` and inline track values; they cannot
// see which grid column the conversation actually lands in. These checks paint
// the real Chat Mode with the real design-system CSS and measure the boxes, so
// "the collapsed panel's zero-width track stole the conversation" is caught.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createChatPanelLayoutBrowserFixture } from './helpers/chatPanelLayoutBrowserFixture.mjs';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 420, height: 820 };
const GAP = 8;
// Mirrors CHAT_PANEL_RAIL_WIDTH: a collapsed panel keeps a lane for its handle.
const RAIL = 16;

let browser;
let fixture;
before(async () => {
  fixture = await createChatPanelLayoutBrowserFixture();
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

const READ_LAYOUT = () => {
  const round = value => Math.round(value * 10) / 10;
  const box = (element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: round(rect.left), right: round(rect.right), top: round(rect.top),
      width: round(rect.width), height: round(rect.height),
    };
  };
  const grid = document.querySelector('main.telegram-layout');
  const sidebar = document.getElementById('chat-mode-sidebar');
  const conversation = document.querySelector('section.telegram-main');
  const insights = document.querySelector('.chat-insights');
  const separator = document.querySelector('[data-chat-panel-separator="left"]');
  const rail = document.querySelector('[data-panel-toggle][data-panel-toggle-state="collapsed"]');
  const markerOf = (element) => {
    if (!element) return null;
    const style = getComputedStyle(element, '::after');
    return { color: style.backgroundColor, width: style.width };
  };
  return {
    grid: box(grid),
    conversation: box(conversation),
    sidebar: sidebar
      ? { ...box(sidebar), hidden: sidebar.hasAttribute('hidden') }
      : null,
    insights: insights ? box(insights) : null,
    separator: separator
      ? { ...box(separator), hitTest: document.elementFromPoint(
        separator.getBoundingClientRect().left + separator.getBoundingClientRect().width / 2,
        separator.getBoundingClientRect().top + separator.getBoundingClientRect().height / 2,
      ) === separator }
      : null,
    rail: rail ? { ...box(rail), side: rail.getAttribute('data-panel-toggle') } : null,
    marker: markerOf(separator),
    panelAttr: grid.getAttribute('data-panel-layout'),
    desktopControls: document.querySelectorAll('[data-panel-toggle]').length,
  };
};

async function open({ collapse, viewport }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${fixture.base}/?collapse=${collapse}`);
  await page.waitForFunction(() => window.fixtureReady === true);
  await page.waitForSelector('main.telegram-layout');
  const layout = await page.evaluate(READ_LAYOUT);
  return { context, page, layout, errors };
}

test('collapsing the chat list keeps the conversation in the middle column', async () => {
  const { context, layout, errors } = await open({ collapse: 'left', viewport: DESKTOP });
  try {
    assert.equal(errors.length, 0, `no page errors: ${errors.join(' | ')}`);
    assert.equal(layout.panelAttr, 'desktop');
    assert.equal(layout.sidebar.hidden, true, 'the collapsed chat list is not painted');
    // The conversation takes the freed column, leaving only the rail lane the
    // collapsed panel keeps for its own expand handle.
    assert.ok(Math.abs(layout.conversation.left - (layout.grid.left + RAIL + GAP)) <= 1,
      `conversation starts after the rail (left=${layout.conversation.left}, grid=${layout.grid.left})`);
    assert.equal(layout.rail.side, 'left', 'the collapsed side leaves its rail behind');
    assert.equal(Math.round(layout.rail.width), RAIL);
    assert.ok(layout.rail.right <= layout.conversation.left - GAP + 1,
      'the rail never covers the conversation');
    assert.ok(layout.conversation.width > layout.grid.width * 0.6,
      `conversation keeps the freed space (width=${layout.conversation.width}, grid=${layout.grid.width})`);
    assert.ok(layout.conversation.right < layout.grid.right + 1,
      'the conversation does not overflow the grid');
  } finally {
    await context.close();
  }
});

test('collapsing both side panels widens the conversation instead of squeezing it', async () => {
  const { context, layout, errors } = await open({ collapse: 'both', viewport: DESKTOP });
  try {
    assert.equal(errors.length, 0, `no page errors: ${errors.join(' | ')}`);
    assert.ok(layout.conversation.width >= layout.grid.width - (GAP * 4) - (RAIL * 2),
      `conversation takes the whole row (width=${layout.conversation.width}, grid=${layout.grid.width})`);
    assert.ok(Math.abs(layout.conversation.left - (layout.grid.left + RAIL + GAP)) <= 1,
      'the conversation starts after the left rail');
    assert.ok(Math.abs(layout.conversation.top - layout.grid.top) <= 1,
      'the rails never push the conversation onto a second row');
    assert.equal(layout.separator, null, 'a fully collapsed layout exposes no drag handle');
  } finally {
    await context.close();
  }
});

test('an untouched profile keeps the approved three-column layout', async () => {
  const { context, layout, errors } = await open({ collapse: 'none', viewport: DESKTOP });
  try {
    assert.equal(errors.length, 0, `no page errors: ${errors.join(' | ')}`);
    assert.equal(layout.sidebar.hidden, false);
    assert.ok(Math.abs(layout.sidebar.left - layout.grid.left) <= 1,
      'the chat list stays in the first column');
    assert.ok(Math.abs(layout.conversation.left - (layout.sidebar.right + GAP)) <= 1,
      `the conversation follows the chat list (${layout.conversation.left} vs ${layout.sidebar.right} + ${GAP})`);
    assert.ok(layout.insights && Math.abs(layout.insights.right - layout.grid.right) <= 1,
      'the Agent overview stays in the last column');
    assert.ok(Math.abs(layout.conversation.right - (layout.insights.left - GAP)) <= 1,
      'the conversation ends where the overview starts');
  } finally {
    await context.close();
  }
});

test('the drag handle is visible before the pointer reaches it', async () => {
  const { context, page, layout } = await open({ collapse: 'none', viewport: DESKTOP });
  try {
    assert.ok(layout.separator, 'the chat-list separator exists');
    assert.equal(layout.separator.hitTest, true, 'the handle is the topmost element at its centre');
    assert.notEqual(layout.marker.color, 'rgba(0, 0, 0, 0)', 'the handle has a resting marker');
    assert.notEqual(layout.marker.color, 'transparent', 'the handle has a resting marker');
    const restingWidth = Number.parseFloat(layout.marker.width);
    assert.ok(restingWidth >= 1, `the resting marker is drawn (${layout.marker.width})`);

    await page.hover('[data-chat-panel-separator="left"]');
    const hovered = await page.evaluate(() => getComputedStyle(
      document.querySelector('[data-chat-panel-separator="left"]'), '::after',
    ).backgroundColor);
    assert.notEqual(hovered, layout.marker.color, 'hovering still changes the marker');
  } finally {
    await context.close();
  }
});

test('tablet widths keep the approved three-column layout and no controls', async () => {
  const { context, layout, errors } = await open({ collapse: 'none', viewport: { width: 1000, height: 900 } });
  try {
    assert.equal(errors.length, 0, `no page errors: ${errors.join(' | ')}`);
    assert.equal(layout.panelAttr, null, 'no desktop panel mode on a tablet');
    assert.equal(layout.sidebar.hidden, false);
    assert.ok(Math.abs(layout.sidebar.left - layout.grid.left) <= 1, 'the chat list stays first');
    assert.ok(layout.conversation.left > layout.sidebar.right, 'the conversation follows the chat list');
    assert.equal(layout.separator, null, 'no drag handle on a tablet');
    assert.equal(layout.desktopControls, 0, 'no panel toggle on a tablet');
  } finally {
    await context.close();
  }
});

test('a saved desktop collapse never hides the phone layout', async () => {
  const { context, layout, errors } = await open({ collapse: 'left', viewport: PHONE });
  try {
    assert.equal(errors.length, 0, `no page errors: ${errors.join(' | ')}`);
    assert.equal(layout.panelAttr, null, 'no desktop panel mode on a phone');
    assert.equal(layout.sidebar.hidden, false, 'the saved collapse does not hide the phone chat list');
    assert.ok(layout.sidebar.width > 0, 'the phone chat list is painted');
    assert.equal(layout.separator, null, 'no drag handle on a phone');
    assert.equal(layout.desktopControls, 0, 'no panel toggle on a phone');
  } finally {
    await context.close();
  }
});
