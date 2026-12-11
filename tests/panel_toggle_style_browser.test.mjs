// The desktop panel toggles belong to the panels they collapse: an expanded
// panel carries a quiet icon in its own header corner, and a collapsed panel
// leaves a slim rail in its grid lane that brings it back. Measured in a real
// browser against the real Chat Mode markup and the real design-system CSS, so
// alignment, reachability and theme colours are the painted ones.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createChatPanelLayoutBrowserFixture } from './helpers/chatPanelLayoutBrowserFixture.mjs';

// Mirrors CHAT_PANEL_RAIL_WIDTH / CHAT_PANEL_GAP: the rail lane and one grid gap.
const RAIL = 16;
const GAP = 8;
const DESKTOP = { width: 1440, height: 900 };
// dark, light and the FC palette the card names.
const THEMES = ['dark', 'bright', 'nintendo'];

let browser;
let fixture;
before(async () => {
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  fixture = await createChatPanelLayoutBrowserFixture();
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

const READ = () => {
  const round = (value) => Math.round(value * 10) / 10;
  const box = (element) => {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {
      left: round(rect.left), right: round(rect.right), top: round(rect.top),
      bottom: round(rect.bottom), width: round(rect.width), height: round(rect.height),
    };
  };
  const describe = (element) => {
    if (!element) return null;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const centre = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      side: element.getAttribute('data-panel-toggle'),
      state: element.getAttribute('data-panel-toggle-state'),
      label: element.getAttribute('aria-label'),
      expanded: element.getAttribute('aria-expanded'),
      controls: element.getAttribute('aria-controls'),
      glyph: element.textContent.trim(),
      className: element.className,
      rect: box(element),
      color: style.color,
      background: style.backgroundColor,
      radius: style.borderTopLeftRadius,
      cursor: style.cursor,
      hittable: Boolean(centre && (centre === element || element.contains(centre))),
    };
  };
  const sidebar = document.getElementById('chat-mode-sidebar');
  const insights = document.querySelector('.chat-insights');
  const conversation = document.querySelector('section.telegram-main');
  const grid = document.querySelector('main.telegram-layout');
  return {
    grid: box(grid),
    sidebar: sidebar ? { ...box(sidebar), hidden: sidebar.hasAttribute('hidden') } : null,
    insights: insights ? { ...box(insights), hidden: insights.hasAttribute('hidden') } : null,
    conversation: box(conversation),
    sidebarHeader: box(document.querySelector('.telegram-sidebar-header')),
    insightsHeader: box(document.querySelector('.chat-insights-header')),
    toggles: [...document.querySelectorAll('[data-panel-toggle]')].map(describe),
    tokens: {
      surfaceSidebar: getComputedStyle(document.querySelector('.app')).getPropertyValue('--ui-surface-sidebar').trim(),
      radius: getComputedStyle(document.querySelector('.app')).getPropertyValue('--ui-radius-control').trim(),
    },
  };
};

async function open({ collapse = 'none', theme = 'dark', viewport = DESKTOP } = {}) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${fixture.base}/?collapse=${collapse}&theme=${theme}`);
  await page.waitForSelector('main.telegram-layout');
  await page.waitForFunction(() => document.querySelectorAll('[data-panel-toggle]').length > 0
    || document.querySelector('main.telegram-layout').getAttribute('data-panel-layout') === null);
  const layout = await page.evaluate(READ);
  return { context, page, layout, errors };
}

const contrastInPage = (selectorA, selectorB) => `(() => {
  const parse = (value) => {
    const match = String(value).match(/rgba?\\(([^)]+)\\)/);
    return match ? match[1].split(',').map((v) => Number(v.trim())) : null;
  };
  const lum = ([r, g, b]) => {
    const channel = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const a = parse(getComputedStyle(document.querySelector('${selectorA}')).color);
  const b = parse(getComputedStyle(document.querySelector('${selectorB}')).backgroundColor);
  if (!a || !b) return null;
  const la = lum(a); const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
})()`;

for (const theme of THEMES) {
  test(`each expanded panel carries its own quiet toggle in ${theme}`, async () => {
    const { context, page, layout, errors } = await open({ theme });
    try {
      assert.deepEqual(errors, []);
      assert.equal(layout.toggles.length, 2, 'one control per side panel, no third copy anywhere');

      const [left, right] = layout.toggles;
      assert.equal(left.side, 'left');
      assert.equal(right.side, 'right');
      assert.equal(left.state, 'expanded');
      assert.equal(right.state, 'expanded');

      // Inside the panel it collapses, in that panel's own header corner.
      assert.match(left.className, /is-inline/);
      assert.match(right.className, /is-inline/);
      assert.ok(left.rect.left >= layout.sidebar.left && left.rect.right <= layout.sidebar.right,
        'the chat-list toggle sits inside the chat list');
      assert.ok(right.rect.left >= layout.insights.left && right.rect.right <= layout.insights.right,
        'the overview toggle sits inside the overview');
      assert.ok(left.rect.top >= layout.sidebarHeader.top && left.rect.bottom <= layout.sidebarHeader.bottom,
        'the chat-list toggle lives in the panel header, not over the message list');
      assert.ok(right.rect.top >= layout.insightsHeader.top && right.rect.bottom <= layout.insightsHeader.bottom,
        'the overview toggle lives in the panel header');

      // Hugging the panel's inner edge: the side the panel folds toward.
      assert.ok(layout.sidebar.right - left.rect.right <= 16,
        `the chat-list toggle sits ${layout.sidebar.right - left.rect.right}px from the inner edge`);
      assert.ok(Math.abs(layout.insightsHeader.right - right.rect.right) <= 1,
        'the overview toggle is flush with the overview header trailing edge');

      // A quiet icon button, not a framed control: one 24px square, no fill.
      for (const toggle of [left, right]) {
        assert.equal(Math.round(toggle.rect.width), 24);
        assert.equal(Math.round(toggle.rect.height), 24);
        assert.equal(toggle.background, 'rgba(0, 0, 0, 0)', 'it paints no chrome at rest');
        assert.equal(toggle.radius, layout.tokens.radius, 'it uses the theme control radius');
        assert.equal(toggle.cursor, 'pointer');
        assert.equal(toggle.hittable, true);
      }

      // The accessible state travels with the control.
      assert.equal(left.expanded, 'true');
      assert.equal(left.controls, 'chat-mode-sidebar');
      assert.equal(left.glyph, '‹');
      assert.equal(right.expanded, 'true');
      assert.equal(right.controls, 'chat-agent-overview');
      assert.equal(right.glyph, '›');

      // Legible against the panel surface in every palette.
      const contrast = await page.evaluate(contrastInPage('.chat-panel-toggle.is-left', '#chat-mode-sidebar'));
      assert.ok(contrast >= 3, `the resting glyph stays legible (contrast ${contrast})`);
    } finally {
      await context.close();
    }
  });
}

test('collapsing a panel moves its control into the rail it leaves behind', async () => {
  const { context, page, layout } = await open({ collapse: 'left' });
  try {
    assert.equal(layout.sidebar.hidden, true, 'the chat list is gone');
    const rail = layout.toggles.find((toggle) => toggle.side === 'left');
    assert.ok(rail, 'the chat list still owns a control');
    assert.equal(rail.state, 'collapsed');
    assert.match(rail.className, /is-rail/);
    assert.equal(rail.expanded, 'false');
    assert.equal(rail.controls, 'chat-mode-sidebar');
    assert.equal(rail.glyph, '›', 'a collapsed panel points back out');

    // The rail owns its lane at the very edge and never covers the conversation.
    assert.equal(Math.round(rail.rect.width), RAIL);
    assert.equal(Math.round(rail.rect.height), Math.round(layout.grid.height));
    assert.ok(Math.abs(rail.rect.left - layout.grid.left) <= 1, 'the rail starts at the grid edge');
    assert.ok(rail.rect.right <= layout.conversation.left - GAP + 1,
      `the rail stops before the conversation (${rail.rect.right} vs ${layout.conversation.left})`);
    assert.equal(rail.hittable, true, 'nothing paints over the rail');

    // One click and the panel is back, with its inline control.
    await page.click('[data-panel-toggle="left"]');
    await page.waitForFunction(() => !document.getElementById('chat-mode-sidebar').hasAttribute('hidden'));
    const after = await page.evaluate(READ);
    assert.equal(after.sidebar.hidden, false);
    const restored = after.toggles.find((toggle) => toggle.side === 'left');
    assert.equal(restored.state, 'expanded');
    assert.match(restored.className, /is-inline/);
    assert.equal(restored.expanded, 'true');
  } finally {
    await context.close();
  }
});

test('the right rail mirrors the same behaviour from the opposite edge', async () => {
  const { context, page, layout } = await open({ collapse: 'right' });
  try {
    assert.equal(layout.insights.hidden, true);
    const rail = layout.toggles.find((toggle) => toggle.side === 'right');
    assert.equal(rail.state, 'collapsed');
    assert.equal(rail.glyph, '‹');
    assert.equal(Math.round(rail.rect.width), RAIL);
    assert.ok(Math.abs(rail.rect.right - layout.grid.right) <= 1, 'the rail ends at the grid edge');
    assert.ok(rail.rect.left >= layout.conversation.right + GAP - 1,
      'the rail starts after the conversation');
    assert.equal(rail.hittable, true);

    await page.click('[data-panel-toggle="right"]');
    await page.waitForFunction(() => !document.querySelector('.chat-insights').hasAttribute('hidden'));
    const restored = (await page.evaluate(READ)).toggles.find((toggle) => toggle.side === 'right');
    assert.equal(restored.state, 'expanded');
    assert.equal(restored.expanded, 'true');
  } finally {
    await context.close();
  }
});

test('both rails leave the conversation in one full-height row between them', async () => {
  const { context, page, layout } = await open({ collapse: 'both' });
  try {
    assert.equal(layout.toggles.length, 2, 'each side keeps exactly one rail');
    const left = layout.toggles.find((toggle) => toggle.side === 'left');
    const right = layout.toggles.find((toggle) => toggle.side === 'right');
    assert.equal(left.state, 'collapsed');
    assert.equal(right.state, 'collapsed');

    // The conversation stays the first row: no rail may push it down.
    assert.ok(Math.abs(layout.conversation.top - layout.grid.top) <= 1,
      `the conversation starts at the grid top (${layout.conversation.top} vs ${layout.grid.top})`);
    assert.ok(Math.abs(layout.conversation.height - layout.grid.height) <= 1,
      'the conversation keeps the full row height');
    assert.ok(left.rect.right <= layout.conversation.left - GAP + 1);
    assert.ok(right.rect.left >= layout.conversation.right + GAP - 1);

    // And both come back independently.
    await page.click('[data-panel-toggle="left"]');
    await page.click('[data-panel-toggle="right"]');
    await page.waitForFunction(() => !document.getElementById('chat-mode-sidebar').hasAttribute('hidden')
      && !document.querySelector('.chat-insights').hasAttribute('hidden'));
    const restored = await page.evaluate(READ);
    assert.deepEqual(restored.toggles.map((toggle) => toggle.state), ['expanded', 'expanded']);
  } finally {
    await context.close();
  }
});

test('the rail reveals itself on hover and on keyboard focus', async () => {
  const { context, page } = await open({ collapse: 'left' });
  try {
    const glyph = '.chat-panel-toggle.is-left .chat-panel-toggle-glyph';
    const rest = await page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).backgroundColor, glyph);
    await page.hover('[data-panel-toggle="left"]');
    await page.waitForTimeout(320);
    const hovered = await page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).backgroundColor, glyph);
    assert.notEqual(hovered, rest, 'hovering paints the handle surface');
    assert.notEqual(hovered, 'rgba(0, 0, 0, 0)');

    await page.mouse.move(700, 700);
    await page.waitForTimeout(320);
    // Keyboard focus, the way a keyboard user reaches it.
    let focused = false;
    for (let attempt = 0; attempt < 12 && !focused; attempt += 1) {
      await page.keyboard.press('Tab');
      focused = await page.evaluate(() => document.activeElement?.getAttribute('data-panel-toggle') === 'left');
    }
    assert.equal(focused, true, 'the rail is reachable with Tab');
    // The handle animates its surface; let the transition settle before reading.
    await page.waitForTimeout(320);
    const ring = await page.evaluate((selector) => {
      const style = getComputedStyle(document.querySelector(selector));
      return {
        outline: style.outlineStyle, width: style.outlineWidth, offset: style.outlineOffset,
        background: style.backgroundColor,
      };
    }, glyph);
    assert.equal(ring.outline, 'solid', 'keyboard focus draws the shared ring on the handle');
    assert.equal(ring.width, '2px');
    assert.notEqual(ring.background, 'rgba(0, 0, 0, 0)', 'the focused handle is visible too');
  } finally {
    await context.close();
  }
});

// The control for a side moves between the panel header and the edge rail, so
// the pressed button unmounts. Keyboard focus has to travel with it: one Tab to
// the control, then Enter folds and unfolds without reaching for the mouse.
for (const side of ['left', 'right']) {
  test(`the keyboard keeps its place while the ${side} panel folds and unfolds`, async () => {
    const { context, page } = await open();
    try {
      let focused = false;
      for (let attempt = 0; attempt < 16 && !focused; attempt += 1) {
        await page.keyboard.press('Tab');
        focused = await page.evaluate(
          (value) => document.activeElement?.getAttribute('data-panel-toggle') === value, side,
        );
      }
      assert.equal(focused, true, `the ${side} toggle is reachable with Tab`);

      const read = () => page.evaluate((value) => {
        const toggle = document.querySelector(`[data-panel-toggle="${value}"]`);
        return {
          focus: document.activeElement === toggle,
          state: toggle?.getAttribute('data-panel-toggle-state') || null,
          panelHidden: value === 'left'
            ? document.getElementById('chat-mode-sidebar').hasAttribute('hidden')
            : document.querySelector('.chat-insights').hasAttribute('hidden'),
        };
      }, side);

      // Fold: the same Enter that collapses the panel must leave the replacement
      // control focused, with no Tab or click in between.
      await page.keyboard.press('Enter');
      await page.waitForFunction((value) => (
        document.activeElement?.getAttribute('data-panel-toggle') === value
        && document.activeElement?.getAttribute('data-panel-toggle-state') === 'collapsed'
      ), side);
      const collapsed = await read();
      assert.equal(collapsed.focus, true, 'focus follows the control into the rail');
      assert.equal(collapsed.state, 'collapsed');
      assert.equal(collapsed.panelHidden, true, 'the panel folded');

      // Unfold with the very next Enter.
      await page.keyboard.press('Enter');
      await page.waitForFunction((value) => (
        document.activeElement?.getAttribute('data-panel-toggle') === value
        && document.activeElement?.getAttribute('data-panel-toggle-state') === 'expanded'
      ), side);
      const expanded = await read();
      assert.equal(expanded.focus, true, 'focus follows the control back into the panel header');
      assert.equal(expanded.state, 'expanded');
      assert.equal(expanded.panelHidden, false, 'the panel came back');
    } finally {
      await context.close();
    }
  });
}

for (const width of [1000, 420]) {
  test(`no panel control exists at ${width}px`, async () => {
    const { context, page, layout } = await open({
      collapse: 'both',
      viewport: { width, height: 900 },
    });
    try {
      assert.equal(layout.grid === null, false);
      assert.equal(layout.toggles.length, 0, 'tablet and phone layouts never grow a panel toggle');
      const panelAttr = await page.evaluate(() => document.querySelector('main.telegram-layout')
        .getAttribute('data-panel-layout'));
      assert.equal(panelAttr, null);
    } finally {
      await context.close();
    }
  });
}