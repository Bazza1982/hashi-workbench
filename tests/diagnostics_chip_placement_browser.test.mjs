// Placement and visual-consistency checks for the diagnostics entry, measured in
// a real browser against the real header markup and design-system CSS.
//
// The entry belongs to the Backend control: on desktop it shares the metrics row
// with the Backend selector and must never be stranded on an unrelated line; on
// a phone it must read as an action of that field instead of a full-bleed button
// spanning the whole card.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { createDiagnosticsChipFixture } from './helpers/diagnosticsChipBrowserFixture.mjs';

let fixture;
let browser;
before(async () => {
  // CI installs Playwright's own Chromium; a local run may point at an
  // already-installed one instead of downloading again.
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  fixture = await createDiagnosticsChipFixture();
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };
const SMALL_PHONE = { viewport: { width: 320, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

async function open(query, options, { visible = true } = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${fixture.base}/?${query}`);
  await page.waitForFunction(() => window.fixture?.ready === true);
  await page.waitForSelector('.hashi-diagnostics-toggle', { state: visible ? 'visible' : 'attached' });
  return { context, page, errors };
}

// One measurement pass so every assertion sees the same layout frame.
const GEOMETRY = () => {
  const box = (element) => {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { left: +rect.left.toFixed(2), top: +rect.top.toFixed(2), right: +rect.right.toFixed(2),
      bottom: +rect.bottom.toFixed(2), width: +rect.width.toFixed(2), height: +rect.height.toFixed(2),
      centerY: +((rect.top + rect.bottom) / 2).toFixed(2) };
  };
  const toggle = document.querySelector('.hashi-diagnostics-toggle');
  const card = document.querySelector('.hashi-connection-chip');
  const select = card?.querySelector('select');
  const themeChip = document.querySelector('#theme-select')?.closest('.metric-chip');
  const toggleStyle = toggle ? getComputedStyle(toggle) : null;
  const selectStyle = select ? getComputedStyle(select) : null;
  const chipStyle = themeChip ? getComputedStyle(themeChip) : null;
  const metricsGap = (() => {
    const metrics = document.querySelector('.metrics');
    return metrics ? getComputedStyle(metrics).columnGap : null;
  })();
  const rowGap = card ? getComputedStyle(card).rowGap : null;
  const lines = [...document.querySelectorAll('.metrics > *')].map((element) => ({
    cls: element.className.toString(),
    ...box(element),
  }));
  return {
    toggle: box(toggle),
    card: box(card),
    select: box(select),
    toggleStyle: toggleStyle && {
      radius: toggleStyle.borderRadius, background: toggleStyle.backgroundColor,
      borderColor: toggleStyle.borderTopColor, borderWidth: toggleStyle.borderTopWidth,
      fontSize: toggleStyle.fontSize, outline: toggleStyle.outlineStyle,
    },
    selectStyle: selectStyle && {
      radius: selectStyle.borderRadius, background: selectStyle.backgroundColor,
      borderColor: selectStyle.borderTopColor,
    },
    chipStyle: chipStyle && { radius: chipStyle.borderRadius, borderColor: chipStyle.borderTopColor },
    metricsGap: metricsGap ? parseFloat(metricsGap) : null,
    rowGap: rowGap ? parseFloat(rowGap) : null,
    // Elements painting on the same visual line as the diagnostics entry.
    linePeers: toggle ? lines.filter((line) => Math.abs(line.centerY - ((toggle.getBoundingClientRect().top + toggle.getBoundingClientRect().bottom) / 2)) < 4).length : 0,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    textClipped: toggle ? toggle.scrollWidth > toggle.clientWidth + 1 : null,
  };
};

function assertNoOverflow(geometry, label) {
  assert.ok(geometry.scrollWidth <= geometry.clientWidth,
    `${label}: the header must not introduce horizontal scrolling`);
}

for (const width of [1280, 1440, 1920]) {
  for (const theme of ['telegram', 'wechat']) {
    test(`desktop ${width} keeps the diagnostics entry inside the Backend group (${theme})`, async () => {
      const { context, page, errors } = await open(`theme=${theme}&layout=telegram`, { viewport: { width, height: 900 } });
      try {
        const g = await page.evaluate(GEOMETRY);
        assert.deepEqual(errors, [], 'the header must render without page errors');
        assert.ok(g.toggle && g.card, 'the diagnostics entry and the Backend selector must both exist');

        // Same row as the selector it belongs to, spaced with the row's own gap.
        assert.ok(Math.abs(g.toggle.centerY - g.card.centerY) <= 2,
          `desktop ${width}: the entry must sit on the Backend selector's line`);
        const gap = g.toggle.left - g.card.right;
        assert.ok(Math.abs(gap - g.metricsGap) <= 1.5,
          `desktop ${width}: gap to the selector must equal the metrics gap (${g.metricsGap}px), got ${gap}px`);
        // Flanked by the header's own controls, never alone on its line.
        assert.ok(g.linePeers >= 3, `desktop ${width}: the entry must not sit alone on a line`);
        // Chip identity: same pill radius and border as the neighbouring chips.
        assert.equal(g.toggleStyle.radius, g.chipStyle.radius,
          `desktop ${width}: the entry must use the metric-chip radius`);
        assert.equal(g.toggleStyle.borderColor, g.chipStyle.borderColor,
          `desktop ${width}: the entry must use the metric-chip border colour`);
        assertNoOverflow(g, `desktop ${width}`);
      } finally {
        await context.close();
      }
    });
  }
}

for (const width of [1100, 1200]) {
  test(`narrow desktop ${width} wraps the selector and the entry together`, async () => {
    const { context, page } = await open('theme=teams&layout=telegram', { viewport: { width, height: 900 } });
    try {
      const g = await page.evaluate(GEOMETRY);
      assert.ok(Math.abs(g.toggle.centerY - g.card.centerY) <= 2,
        `narrow desktop ${width}: a narrower header must not split the entry from the selector`);
      const gap = g.toggle.left - g.card.right;
      assert.ok(Math.abs(gap - g.metricsGap) <= 1.5,
        `narrow desktop ${width}: the wrapped group must keep the row gap, got ${gap}px`);
      assertNoOverflow(g, `narrow desktop ${width}`);
    } finally {
      await context.close();
    }
  });
}

test('desktop 640 keeps the group together when the metrics row wraps', async () => {
  const { context, page } = await open('theme=telegram&layout=telegram', { viewport: { width: 640, height: 900 } });
  try {
    const g = await page.evaluate(GEOMETRY);
    assert.ok(Math.abs(g.toggle.centerY - g.card.centerY) <= 2,
      'when the metrics row wraps, the entry must wrap with the selector, not onto its own line');
    assertNoOverflow(g, 'desktop 640');
  } finally {
    await context.close();
  }
});

for (const [width, options] of [[390, PHONE], [320, SMALL_PHONE]]) {
  for (const theme of ['telegram', 'wechat']) {
    test(`phone ${width} attaches the entry to the field instead of a full-bleed row (${theme})`, async () => {
      const { context, page, errors } = await open(`theme=${theme}&layout=telegram&mobile=1`, options);
      try {
        const g = await page.evaluate(GEOMETRY);
        assert.deepEqual(errors, []);
        // Never a second full-width button: the entry is a compact action.
        assert.ok(g.toggle.width < g.card.width * 0.75,
          `phone ${width}: the entry must not span the Backend card (${g.toggle.width}px of ${g.card.width}px)`);
        assert.ok(g.toggle.width >= 44, `phone ${width}: the entry needs a real touch width, got ${g.toggle.width}px`);
        assert.ok(g.toggle.height >= 44, `phone ${width}: touch target must be at least 44px tall, got ${g.toggle.height}px`);
        // It shares the field's alignment axis: same row as the select, or its own
        // row aligned to the select's trailing edge. Never the opposite edge.
        const sameRow = Math.abs(g.toggle.centerY - g.select.centerY) <= 2;
        if (!sameRow) {
          assert.ok(Math.abs(g.toggle.right - g.select.right) <= 1,
            `phone ${width}: a wrapped entry must align with the select's trailing edge `
            + `(entry right ${g.toggle.right}, select right ${g.select.right})`);
        } else {
          const gap = g.toggle.left - g.select.right;
          assert.ok(gap >= 4 && gap <= 24,
            `phone ${width}: an inline entry must keep the card's spacing, got ${gap}px`);
        }
        // Same control surface as the select it acts on: approved tokens only.
        assert.equal(g.toggleStyle.radius, g.selectStyle.radius,
          `phone ${width}: the entry must use the field's control radius`);
        assert.equal(g.toggleStyle.background, g.selectStyle.background,
          `phone ${width}: the entry must use the field's control surface`);
        assert.equal(g.textClipped, false, `phone ${width}: the entry label must not be clipped`);
        assertNoOverflow(g, `phone ${width}`);
      } finally {
        await context.close();
      }
    });
  }
}

test('phone entry keeps the field tokens across all five approved themes', async () => {
  for (const theme of ['telegram', 'whatsapp', 'wechat', 'teams', 'jp-green']) {
    const { context, page } = await open(`theme=${theme}&layout=telegram&mobile=1`, PHONE);
    try {
      const g = await page.evaluate(GEOMETRY);
      assert.equal(g.toggleStyle.radius, g.selectStyle.radius, `${theme}: control radius must match the field`);
      assert.equal(g.toggleStyle.background, g.selectStyle.background, `${theme}: surface must match the field`);
      assert.equal(g.toggleStyle.fontSize, await page.evaluate(() => getComputedStyle(document.querySelector('.hashi-connection-chip')).fontSize),
        `${theme}: type size must match the card's own body size`);
      assertNoOverflow(g, theme);
    } finally {
      await context.close();
    }
  }
});

test('simple layout gains no diagnostics control', async () => {
  const { context, page } = await open('theme=telegram&layout=simple&simple=1', DESKTOP_VIEWPORT, { visible: false });
  try {
    // Simple hides the whole header (App.jsx), so nothing new may become visible.
    assert.equal(await page.locator('.hashi-diagnostics-toggle').isVisible(), false,
      'Simple layout must not add a diagnostics control');
    assert.equal(await page.locator('.hashi-diagnostics-wrap').count(), 1,
      'Simple layout must not duplicate the diagnostics wrapper');
  } finally {
    await context.close();
  }
});

test('the panel opens below the trigger and hands focus back when it closes', async () => {
  const { context, page } = await open('theme=telegram&layout=telegram', DESKTOP_VIEWPORT);
  try {
    const toggle = page.locator('.hashi-diagnostics-toggle');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');

    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    const panel = page.locator('.hashi-diagnostics-panel');
    await panel.waitFor({ state: 'visible' });
    const [toggleBox, panelBox] = await Promise.all([toggle.boundingBox(), panel.boundingBox()]);
    assert.ok(panelBox.y >= toggleBox.y + toggleBox.height - 0.5,
      'the panel must open below the trigger, never on top of it');
    assert.ok(panelBox.x >= 0 && panelBox.x + panelBox.width <= DESKTOP_VIEWPORT.width + 0.5,
      'the panel must stay inside the window');

    await panel.getByRole('button').first().click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.hashi-diagnostics-panel').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.className || ''),
      await toggle.getAttribute('class'),
      'closing the panel must return focus to the trigger');
  } finally {
    await context.close();
  }
});

// App.jsx sets dir="rtl" for Arabic. The entry is pinned to the field's
// trailing edge in both directions, so the panel has to hang off that same
// logical edge: a physical `right` anchors it to the wrong side in RTL and
// pushes the whole panel (close button included) off the left of the screen.
for (const [language, direction, label] of [['zh-CN', 'ltr', 'LTR'], ['ar', 'rtl', 'RTL']]) {
  test(`phone 390 ${label} keeps the open panel and its close button inside the window`, async () => {
    const { context, page, errors } = await open(`theme=telegram&layout=telegram&mobile=1&language=${language}`, PHONE);
    try {
      const toggle = page.locator('.hashi-diagnostics-toggle');
      await toggle.click();
      const panel = page.locator('.hashi-diagnostics-panel');
      await panel.waitFor({ state: 'visible' });

      const g = await page.evaluate(() => {
        const rect = (element) => {
          const box = element.getBoundingClientRect();
          return { left: +box.left.toFixed(2), right: +box.right.toFixed(2), width: +box.width.toFixed(2) };
        };
        const panelElement = document.querySelector('.hashi-diagnostics-panel');
        const toggleElement = document.querySelector('.hashi-diagnostics-toggle');
        const close = panelElement.querySelector('.hashi-diagnostics-header button');
        return {
          direction: getComputedStyle(document.querySelector('.app')).direction,
          viewport: document.documentElement.clientWidth,
          panel: rect(panelElement),
          toggle: rect(toggleElement),
          close: close ? rect(close) : null,
          closeLabel: close ? (close.textContent || '').trim() : '',
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        };
      });

      assert.deepEqual(errors, []);
      assert.equal(g.direction, direction, `${label}: the fixture must render in ${direction}`);
      assert.ok(g.panel.left >= -0.5 && g.panel.right <= g.viewport + 0.5,
        `${label}: the panel must stay inside the window (${g.panel.left}..${g.panel.right} of ${g.viewport})`);
      // Same logical edge as the entry: trailing edge in both directions.
      const panelTrailing = direction === 'rtl' ? g.panel.left : g.panel.right;
      const toggleTrailing = direction === 'rtl' ? g.toggle.left : g.toggle.right;
      assert.ok(Math.abs(panelTrailing - toggleTrailing) <= 1,
        `${label}: the panel must hang off the entry's trailing edge `
        + `(panel ${panelTrailing}, entry ${toggleTrailing})`);
      assert.ok(g.close, `${label}: the panel must offer a close button`);
      assert.ok(g.close.left >= -0.5 && g.close.right <= g.viewport + 0.5,
        `${label}: the close button must be reachable (${g.close.left}..${g.close.right} of ${g.viewport})`);
      assert.ok(g.closeLabel.length > 0, `${label}: the close button needs a label`);
      assertNoOverflow(g, `${label}: opening the panel`);

      // Closing must still hand focus back to the entry in either direction.
      await panel.getByRole('button').first().click();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await page.locator('.hashi-diagnostics-panel').count(), 0);
      assert.equal(await page.evaluate(() => document.activeElement?.classList?.contains('hashi-diagnostics-toggle') === true),
        true, `${label}: closing the panel must return focus to the trigger`);
    } finally {
      await context.close();
    }
  });
}

test('the trigger is keyboard reachable, named, and shows a focus ring', async () => {
  const { context, page } = await open('theme=telegram&layout=telegram', DESKTOP_VIEWPORT);
  try {
    // Real key presses: programmatic focus would not arm :focus-visible.
    await page.locator('body').click({ position: { x: 4, y: 4 } });
    let reached = false;
    for (let press = 0; press < 40 && !reached; press += 1) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate(() => document.activeElement?.classList?.contains('hashi-diagnostics-toggle') === true);
    }
    assert.equal(reached, true, 'Tab must be able to reach the diagnostics entry');

    const focus = await page.evaluate(() => {
      const toggle = document.querySelector('.hashi-diagnostics-toggle');
      // Themes re-map the focus tokens on .app, so resolve them in that scope.
      const scope = document.querySelector('.app');
      const probe = document.createElement('span');
      probe.style.color = 'var(--ui-focus-ring)';
      scope.appendChild(probe);
      const ring = getComputedStyle(probe).color;
      probe.remove();
      const style = getComputedStyle(toggle);
      return {
        name: (toggle.textContent || '').trim() || toggle.getAttribute('aria-label') || '',
        outlineColor: style.outlineColor,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        ring,
      };
    });
    assert.ok(focus.name.length > 0, 'the entry needs an accessible name');
    assert.equal(focus.outlineStyle, 'solid', 'keyboard focus must draw a real ring, not a blank outline');
    assert.equal(focus.outlineWidth, '2px', 'the ring width must come from the focus token');
    assert.equal(focus.outlineColor, focus.ring, 'the ring colour must be the approved focus-ring token');
  } finally {
    await context.close();
  }
});

for (const [device, query, viewport] of [
  ['desktop', 'language=zh-CN&connectivity=1', { viewport: { width: 1280, height: 900 } }],
  ['mobile', 'mobile=1&language=zh-CN&connectivity=1', PHONE],
]) {
  test(device + ' presents connection, direction and recovery in the existing panel', async () => {
    const { context, page, errors } = await open(query, viewport);
    try {
      page.setDefaultTimeout(6000);
      let requests = 0;
      let recovery = 'waiting_for_peer';
      let snapshotMode = 'normal';
      let relay = { instance_id: 'hashi7', status: 'unverified', transport: 'relay', recovery: 'idle' };
      await page.route('**/api/hashi/connectivity', route => {
        requests++;
        if (snapshotMode === 'unsupported') return route.fulfill({ status: 404 });
        if (snapshotMode === 'disabled') return route.fulfill({ json: {
          schema_version: 1, available: false, peers: [relay],
        } });
        if (snapshotMode === 'empty') return route.fulfill({ json: {
          schema_version: 1, available: true, peers: [],
        } });
        return route.fulfill({ json: { schema_version: 1, available: true, peers: [
          { instance_id: 'hashi4', status: 'one_way', transport: null, recovery,
            fault: { source: 'hashi4', target: 'hashi6', fault_instance: 'hashi6', reason_code: 'firewall_explicitly_blocked' } },
          { instance_id: 'hashi6', status: 'connected', transport: 'direct', recovery: 'idle' },
          relay,
        ] } });
      });
      const before = await page.evaluate(GEOMETRY);
      assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]),
        device === 'desktop' ? [1280, 900] : [390, 844]);
      assert.equal(requests, 0);
      await page.locator('.hashi-diagnostics-toggle').click();
      const panel = page.locator('.hashi-diagnostics-panel');
      await panel.getByText('单向异常', { exact: true }).waitFor();
      await panel.getByText('直连', { exact: true }).waitFor();
      await panel.getByText('Exchange 中继', { exact: true }).waitFor();
      const detail = panel.locator('.hashi-peer-detail');
      await detail.getByText(/HASHI4 → HASHI6.*故障设备为 HASHI6/).waitFor();
      await detail.getByText(/防火墙阻断.*入站防火墙规则/).waitFor();
      await detail.getByText('等待对端完成诊断', { exact: true }).waitFor();

      recovery = 'rechecking';
      await page.evaluate(() => window.fixture.refreshSystem());
      await detail.getByText('正在复验双向连接', { exact: true }).waitFor();
      await panel.locator('[data-target="hashi7"]').click();
      await detail.waitFor({ state: 'hidden' });
      await panel.locator('[data-target="hashi4"]').click();
      await detail.getByText('正在复验双向连接', { exact: true }).waitFor();

      const bounds = await panel.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: window.innerWidth,
          scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
      });
      assert.ok(bounds.left >= -1 && bounds.right <= bounds.width + 1, JSON.stringify(bounds));
      assert.ok(bounds.scrollWidth <= bounds.clientWidth + 1, JSON.stringify(bounds));
      const after = await page.evaluate(GEOMETRY);
      // The screenshot can scroll Settings. Compare the control to its card
      // so a viewport offset cannot look like a header layout change.
      assert.equal(after.toggle.width, before.toggle.width);
      assert.equal(after.toggle.height, before.toggle.height);
      assert.ok(Math.abs((after.toggle.left - after.card.left) - (before.toggle.left - before.card.left)) <= 1);
      assert.ok(Math.abs((after.toggle.centerY - after.card.centerY) - (before.toggle.centerY - before.card.centerY)) <= 1);
      if (process.env.WB_CONNECTIVITY_SCREENSHOTS) {
        await detail.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(process.env.WB_CONNECTIVITY_SCREENSHOTS, device + '.png'),
          animations: 'disabled', scale: 'css' });
      }
      relay = { ...relay, recovery: 'unverified', switch_back_pending: true };
      await page.evaluate(() => window.fixture.refreshSystem());
      await panel.locator('[data-target="hashi7"]').click();
      await detail.getByText('等待直连路径稳定', { exact: true }).waitFor();
      relay = { instance_id: 'hashi7', status: 'disconnected', transport: null, recovery: 'idle' };
      await page.evaluate(() => window.fixture.refreshSystem());
      await panel.getByText('未连接', { exact: true }).waitFor();
      relay = { ...relay, status: 'degraded' };
      await page.evaluate(() => window.fixture.refreshSystem());
      await panel.getByText('连接异常', { exact: true }).waitFor();

      for (const unavailable of ['unsupported', 'disabled', 'empty']) {
        snapshotMode = 'normal';
        await page.evaluate(() => window.fixture.refreshSystem());
        await panel.getByText('连接异常', { exact: true }).waitFor();
        snapshotMode = unavailable;
        await page.evaluate(() => window.fixture.refreshSystem());
        await panel.getByText('连接异常', { exact: true }).waitFor({ state: 'hidden' });
        await detail.waitFor({ state: 'hidden' });
        assert.equal(await panel.locator('[role="alert"]').count(), 0);
      }
      await panel.locator('header button').click();
      await panel.waitFor({ state: 'hidden' });
      const afterClose = requests;
      await page.evaluate(() => window.fixture.refreshSystem());
      assert.equal(requests, afterClose);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}
