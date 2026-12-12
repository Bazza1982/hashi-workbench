// Real-Chromium checks for Supervision mode M1.
//
// Two properties that unit tests cannot see: a write receipt that arrives for
// instance A after the operator moved to B must not consume the read sequence
// B's own surface is checked against (the page would otherwise sit on
// "loading" forever), and the console must fit a phone viewport.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createSupervisionBrowserFixture } from './helpers/supervisionBrowserFixture.mjs';

let browser;
let fixture;

before(async () => {
  fixture = await createSupervisionBrowserFixture();
  const channel = process.env.WB_BROWSER_CHANNEL;
  browser = await chromium.launch(channel ? { channel } : {});
});

after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function open(viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(fixture.origin + '/');
  return { context, page, errors };
}

const ready = (page) => page.waitForSelector('[data-supervision-state="ready"]', { timeout: 10000 });

async function switchTo(page, instance) {
  await page.evaluate((name) => window.__mount(name), instance);
}

test('a receipt for A that lands after the move to B does not strand B', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 900 });
  try {
    await ready(page);
    // The overview names the instance the console is bound to, which is the
    // cheapest proof of *which* snapshot the page is showing.
    assert.match(await page.textContent('main[data-supervision-state="ready"]'), /本机实例: A/);

    // The write on A is held, then the operator moves to B while B's own read is
    // still in flight: exactly the window the review reproduced.
    await fixture.holdWrite();
    await page.locator('li.supervision-row[data-supervision-switch="administration"]').locator('button.supervision-switch').click();
    await page.waitForFunction(() => true);

    await fixture.holdState('B');
    await switchTo(page, 'B');
    await page.waitForTimeout(150);

    // Release the receipt first: it belongs to A, so its follow-up read must not
    // invalidate the read B started.
    await fixture.release('write');
    // Deterministic invariant instead of a sleep race: a receipt that belongs to
    // A must not start another read at all once the operator is on B.
    await page.waitForTimeout(800);
    assert.deepEqual(fixture.reads, ['A', 'B'], 'the stale receipt starts no further read');
    await fixture.release('state:B');

    await page.waitForTimeout(500);
    await ready(page);
    const text = await page.textContent('main[data-supervision-state="ready"]');
    assert.match(text, /本机实例: B/, 'B renders its own snapshot');
    assert.doesNotMatch(text, /本机实例: A/, 'A snapshot never renders under B');
    assert.deepEqual(errors, []);

    const writes = fixture.writes.filter((entry) => entry.instance === 'A');
    assert.equal(writes.length, 1, 'the held write did go to A');
  } finally {
    await context.close();
  }
});

test('returning to A ignores the receipt from its previous save', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  const first = fixture.writes.length + 1;
  const second = first + 1;
  const switches = page.locator('.supervision-switch');
  const viewIs = (instance) => page.waitForFunction(
    (name) => document.querySelector('main[data-supervision-state="ready"]')?.textContent.includes(`本机实例: ${name}`),
    instance,
  );
  try {
    await fixture.holdWrite(first);
    await fixture.holdWrite(second);
    await viewIs('A');
    const originalWrite = page.waitForRequest((req) => req.url().includes('/switches?instance=A'));
    await switches.nth(0).click();
    await originalWrite;

    await switchTo(page, 'B');
    await viewIs('B');
    await switchTo(page, 'A');
    await viewIs('A');
    const currentWrite = page.waitForRequest((req) => req.url().includes('/switches?instance=A'));
    await switches.nth(1).click();
    await currentWrite;
    assert.equal(await page.locator('.supervision-switch[disabled]').count(), 3);

    const firstResponse = page.waitForResponse((res) => res.request().postDataJSON()?.administration === false);
    await fixture.release(`write:${first}`);
    await (await firstResponse).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    assert.equal(await page.locator('.supervision-switch[disabled]').count(), 3,
      'the first save cannot unlock the second');
    assert.equal(await switches.nth(0).getAttribute('aria-pressed'), 'true',
      'the obsolete response cannot repaint the current snapshot');
    await fixture.release(`write:${second}`);
    await page.waitForSelector('.supervision-switch[disabled]', { state: 'detached' });
    assert.equal(await switches.nth(1).getAttribute('aria-pressed'), 'false');
    assert.deepEqual(errors, []);
  } finally {
    await fixture.release(`write:${first}`);
    await fixture.release(`write:${second}`);
    await context.close();
  }
});

test('the console fits a phone viewport without sideways scroll', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      titleVisible: Boolean(document.querySelector('.supervision-title')),
    }));
    assert.ok(metrics.titleVisible, 'the mode renders its heading');
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1,
      `no horizontal overflow: ${metrics.scrollWidth} <= ${metrics.clientWidth}`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a phone can pair, dispatch and leave using the shipped styles', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  const role = (value) => page.waitForSelector(`main[data-supervision-role="${value}"]`);
  // One page now: the management surface lives behind a single summary.
  const openManage = async () => {
    const details = page.locator('[data-supervision-manage]');
    if (!(await details.evaluate((node) => node.open))) {
      await page.locator('[data-supervision-manage] > summary').click();
    }
  };
  const fits = async () => {
    const dimensions = await page.locator('main.supervision-mode').evaluate((main) => ({
      page: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      panel: main.scrollWidth,
      width: main.clientWidth,
    }));
    assert.ok(dimensions.page <= dimensions.viewport + 1);
    assert.ok(dimensions.panel <= dimensions.width + 1);
  };
  try {
    await role('administrator');
    await openManage();
    await page.getByRole('button', { name: '生成邀请码' }).click();
    const invitation = page.locator('[data-supervision-invitation] code');
    await invitation.waitFor();
    const code = await invitation.textContent();

    await switchTo(page, 'M');
    await role('standalone');
    await openManage();
    const form = page.locator('.supervision-form');
    assert.equal(await form.evaluate((node) => getComputedStyle(node).display), 'grid');
    await page.getByRole('textbox', { name: '管理员地址' }).fill('https://fixture.invalid:8766');
    await page.getByRole('textbox', { name: '邀请码' }).fill(code);
    await fits();
    await page.getByRole('button', { name: '配对', exact: true }).click();
    await role('managed');

    await switchTo(page, 'A');
    await role('administrator');
    await openManage();
    await page.getByRole('checkbox', { name: 'M', exact: true }).check();
    await page.getByRole('textbox', { name: '模型 默认模型' }).fill('fixture-model');
    await fits();
    const dispatched = page.waitForResponse((res) => res.url().includes('/dispatch?instance=A') && res.ok());
    await page.getByRole('button', { name: '下发', exact: true }).click();
    await dispatched;
    await openManage();
    await page.locator('[data-supervision-receipt="set"]').filter({ hasText: 'model' }).waitFor();

    await switchTo(page, 'M');
    await role('managed');
    assert.match(await page.locator('[data-supervision-managed-sections]').textContent(), /model/);
    assert.equal(await page.locator('[data-supervision-locked]').textContent(), 'model.local');
    await page.getByText('09:00–17:00', { exact: true }).waitFor();
    assert.equal(await page.getByText('未上报', { exact: true }).count(), 2);
    assert.equal(await page.locator('[data-supervision-manage]').count(), 0);
    // Managed instances read their administrator's reports; they get no report panel of their own.
    assert.equal(await page.locator('[data-supervision-panel="activity"]').count(), 0);
    await fits();
    await page.getByRole('button', { name: '退出管理', exact: true }).click();
    await role('standalone');
    await switchTo(page, 'A');
    await role('administrator');
    await openManage();
    assert.equal(await page.getByRole('checkbox', { name: 'M', exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the management tabs stay mounted and a save lock does not follow the operator', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    // [P1] The management surface used to throw when it was opened (canInvite
    // was never wired). It now lives behind one summary on the same page.
    const openManage = async () => {
      const details = page.locator('[data-supervision-manage]');
      if (!(await details.evaluate((node) => node.open))) {
        await page.locator('[data-supervision-manage] > summary').click();
      }
    };
    await openManage();
    await page.waitForSelector('[data-supervision-ops="administrator"]', { timeout: 5000 });
    await page.waitForSelector('[data-supervision-ops="administrator"]', { timeout: 5000 });
    assert.deepEqual(errors, [], 'opening the management tabs throws nothing');

    // [P2] A save lock belongs to the instance that started it.
    await fixture.holdWrite();
    await page.locator('.supervision-switch').first().click();
    await page.waitForFunction(
      () => document.querySelectorAll('.supervision-switch[disabled]').length > 0,
      null,
      { timeout: 5000 }
    );
    // While A's save is still in flight, the operator moves to B: B must not inherit
    // A's save lock (its own GET renders three usable switches).
    await switchTo(page, 'B');
    await ready(page);
    await page.waitForTimeout(200);
    const locked = await page.locator('.supervision-switch[disabled]').count();
    assert.equal(locked, 0, 'B does not inherit the save lock held by A');
    await fixture.release('write');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
test('the Chinese page names every fleet switch and labels the header counts', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    const names = await page.$$eval('.supervision-chips .supervision-row-name', (els) => els.map((el) => el.textContent.trim()));
    assert.deepEqual(names, ['管理权限', '远程控制', '集中监管']);
    assert.ok(!names.some((name) => ['administration', 'control', 'supervision'].includes(name)));

    const counts = (await page.textContent('[data-supervision-counts]')).trim();
    // The fixture mounts one managed instance with every switch on, so the numbers come
    // from the fixture; what matters is that each group is labelled in Chinese. The
    // status payload carries no peer rows, so no dispatch group is claimed.
    assert.equal(counts, '开关 3/3 · 受管 1');
    assert.match(counts, /^开关 \d+\/\d+ · 受管 \d+$/);
    assert.ok(!/Switches|Managed|Dispatch|Peer|\u5bf9\u7aef/.test(counts));

    const dimensions = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    assert.ok(dimensions.page <= dimensions.viewport + 1, `page ${dimensions.page} overflows ${dimensions.viewport}`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the header only counts peer rows the backend actually reported', async () => {
  const peers = [{ id: 'p-1', name: 'Remote one' }, { id: 'p-2', name: 'Remote two' }];
  const seeded = await fetch(`${fixture.origin}/__test/peers?instance=A`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ peers }),
  });
  assert.equal(seeded.ok, true);
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    const counts = (await page.textContent('[data-supervision-counts]')).trim();
    assert.equal(counts, '\u5f00\u5173 3/3 \u00b7 \u53d7\u7ba1 1 \u00b7 \u5bf9\u7aef 2');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a successful dispatch never invents a peer count', async () => {
  const cleared = await fetch(`${fixture.origin}/__test/peers?instance=A`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ peers: null }),
  });
  assert.equal(cleared.ok, true);
  const paired = await fetch(`${fixture.origin}/__test/managed?instance=A`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ instance: 'M', role: 'managed' }),
  });
  assert.equal(paired.ok, true);
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    const role = (value) => page.waitForSelector(`main[data-supervision-role="${value}"]`);
    // One page now: the management surface lives behind a single summary.
  const openManage = async () => {
    const details = page.locator('[data-supervision-manage]');
    if (!(await details.evaluate((node) => node.open))) {
      await page.locator('[data-supervision-manage] > summary').click();
    }
  };
    await role('administrator');
    await openManage();
    await page.getByRole('checkbox', { name: 'M', exact: true }).check();
    await page.getByRole('textbox', { name: '模型 默认模型' }).fill('fixture-model');
    const dispatched = page.waitForResponse((res) => res.url().includes('/dispatch?instance=A'));
    await page.getByRole('button', { name: '下发', exact: true }).click();
    const response = await dispatched;
    assert.equal(response.status(), 200);
    assert.deepEqual((await response.json()).receipts, { M: { ok: true, applied: ['model'] } });
    await openManage();
    await page.locator('[data-supervision-receipt="set"]').filter({ hasText: 'model' }).waitFor();
    const counts = (await page.locator('[data-supervision-counts]').textContent()).trim();
    assert.equal(counts, '开关 3/3 · 受管 2');
    assert.ok(!/对端|分发|Dispatch|Peer|Managed/.test(counts), counts);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a phone reads a report from the summary and never scrolls sideways', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    await page.waitForSelector('[data-supervision-panel="activity"]');
    assert.equal((await page.textContent('[data-report="daily"] .supervision-row-title')).trim(), '日报（24 小时）');
    await page.click('[data-report-open="daily"]');
    await page.waitForSelector('[data-report-state="ready"]');
    assert.equal((await page.textContent('[data-report-fact="events"]')).trim(), '20');
    assert.equal((await page.textContent('[data-report-fact="queued"]')).trim(), '1');
    // No entry lists alert rows any more: the summary cannot window policy
    // events, so aggregate counters never become one (see the alert-entry test).
    assert.equal(await page.locator('[data-violation-kind]').count(), 0);
    assert.deepEqual(fixture.summaries.at(-1), { instance: 'A', window: '86400' });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, 'the report must not scroll sideways, got ' + overflow);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('an instance that refuses reports says so instead of showing zeros', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 800 });
  try {
    await ready(page);
    await switchTo(page, 'B');
    await ready(page);
    await page.click('[data-report-open="weekly"]');
    await page.waitForSelector('[data-report-state="unauthorised"]');
    const shown = await page.textContent('[data-report-state="unauthorised"]');
    assert.ok(shown.includes('不允许'), shown);
    assert.equal(await page.locator('[data-report-fact]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// The summary carries ordinary activity beside policy deviations, so the alert
// entry has to name the source it draws from and leave task traffic out. The
// weekly report has to show the receipt coverage HASHI reports, and both must
// follow the instance the console is bound to.
test('the alert entry names its policy source and never lists ordinary activity', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    await page.waitForSelector('[data-supervision-panel="activity"]');
    await page.click('[data-report-open="violations"]');
    await page.waitForSelector('[data-report-state="ready"]');

    // The fixture answers with local lifetime counters (state_modified included)
    // and reports for the window: none of that is a windowed policy event, so the
    // entry must say the source is missing rather than count any of it.
    const source = (await page.textContent('[data-report-policy-source="unavailable"]')).trim();
    assert.ok(source.length > 8, source);
    assert.equal(await page.locator('[data-report-violations="unavailable"]').count(), 1);
    assert.equal(await page.locator('[data-violation-kind]').count(), 0);
    // No counters at all on the alert entry: aggregate event_counts is not an alert.
    assert.equal(await page.locator('[data-report-fact]').count(), 0);

    const body = await page.textContent('[data-report-state="ready"]');
    for (const label of ['state_modified', 'clock_skew', 'task.completed', 'agent.started', 'task.failed', 'instance.online']) {
      assert.ok(!body.includes(label), label + ' must never be listed as a policy alert');
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a counted zero keeps its window and an unreported coverage says so', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    // Z counted nothing: the window still has to be named, next to the zero.
    await switchTo(page, 'Z');
    await ready(page);
    await page.click('[data-report-open="weekly"]');
    await page.waitForSelector('[data-report-coverage]');
    assert.equal((await page.textContent('[data-coverage="counted"]')).trim(), '0');
    assert.equal((await page.textContent('[data-coverage="window"]')).trim(), '最近 7 天');
    assert.equal(await page.locator('[data-coverage="oldest"]').count(), 0);

    // U never mentions coverage at all, which must not read as a counted zero.
    await switchTo(page, 'U');
    await ready(page);
    await page.click('[data-report-open="weekly"]');
    await page.waitForSelector('[data-report-coverage="unreported"]');
    assert.equal(await page.locator('[data-coverage="counted"]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the weekly report shows the receipt coverage and follows the instance', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 800 });
  try {
    await ready(page);
    await page.click('[data-report-open="weekly"]');
    await page.waitForSelector('[data-report-coverage]');
    assert.equal(fixture.summaries.at(-1).window, '604800');
    assert.equal((await page.textContent('[data-coverage="counted"]')).trim(), '3');
    assert.equal((await page.textContent('[data-coverage="window"]')).trim(), '最近 7 天');
    const oldest = (await page.textContent('[data-coverage="oldest"]')).trim();
    assert.ok(oldest.includes('2026'), 'the earliest received event must be dated, got ' + oldest);

    // B refuses reports: the coverage must not survive the switch.
    await switchTo(page, 'B');
    await ready(page);
    await page.click('[data-report-open="weekly"]');
    await page.waitForSelector('[data-report-state="unauthorised"]');
    assert.equal(await page.locator('[data-report-coverage]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// The alert entry reads the occurrence-time policy list and nothing else.
test('the alert entry lists windowed policy events and never ordinary activity', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    await switchTo(page, 'P');
    await page.click('[data-report-open="violations"]');
    await page.waitForSelector('[data-report-violations="listed"]');
    const kinds = await page.$$eval('[data-report-alert]', (nodes) => nodes.map((node) => node.getAttribute('data-report-alert')));
    assert.deepEqual(kinds, ['state_modified', 'clock_skew']);
    const body = await page.textContent('[data-report-violations]');
    for (const label of ['task.completed', 'agent.started']) {
      assert.ok(!body.includes(label), label + ' must never be listed as a policy alert');
    }
    const instants = await page.$$eval('[data-report-alert-at]', (nodes) => nodes.map((node) => node.textContent.trim()));
    assert.equal(instants.length, 2);
    assert.ok(instants.every((value) => value.length > 4), 'each alert shows its own instant');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

// A refusal must not read like a broken link.
test('a report refused with 401 reads as unauthorised, not as a broken link', async () => {
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    await switchTo(page, 'D');
    await page.click('[data-report-open="daily"]');
    await page.waitForSelector('[data-report-state="unauthorised"]');
    const text = (await page.textContent('[data-report-state="unauthorised"]')).trim();
    assert.ok(text.length > 0, 'the refusal says something');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the console is drawn with the product theme, not bare markup', async () => {
  const { context, page, errors } = await open({ width: 1280, height: 800 });
  try {
    await ready(page);
    const look = await page.evaluate(() => {
      const app = document.querySelector('.app');
      const toggles = Array.from(document.querySelectorAll('.supervision-chips .supervision-switch'));
      return {
        sheets: document.styleSheets.length,
        appThemed: Boolean(app && app.classList.contains('theme-teams')),
        htmlThemed: document.documentElement.className.includes('theme-teams'),
        surface: app ? getComputedStyle(app).getPropertyValue('--ui-surface-app').trim() : '',
        panel: app ? getComputedStyle(app).getPropertyValue('--ui-surface-panel').trim() : '',
        ink: app ? getComputedStyle(app).getPropertyValue('--ui-text-primary').trim() : '',
        painted: app ? getComputedStyle(app).backgroundColor : 'rgba(0, 0, 0, 0)',
        chips: toggles.length,
        toggles: toggles.map((node) => ({
          state: node.getAttribute('aria-checked') ?? node.getAttribute('aria-pressed'),
          text: node.textContent.trim().replace(/\s+/gu, ' '),
          track: Boolean(node.querySelector('.supervision-switch-track')),
        })),
      };
    });
    assert.ok(look.sheets >= 4, `all product stylesheets load, got ${look.sheets}`);
    assert.equal(look.appThemed, true, 'the panel mounts under .app.theme-teams, the way App.jsx mounts a theme');
    assert.equal(look.htmlThemed, false, 'the document root carries no theme class of its own');
    // The Teams values themselves, not whatever the dark default resolves to: a chain without
    // theme-tokens.css yields the base tokens and passes a mere "length > 0" check.
    assert.equal(look.surface, '#F5F5F7', `the teams surface token is the real one, got "${look.surface}"`);
    assert.equal(look.panel, '#FFFFFF', `the teams panel token is the real one, got "${look.panel}"`);
    assert.equal(look.ink, '#242424', `the teams text token is the real one, got "${look.ink}"`);
    assert.notEqual(look.painted, 'rgba(0, 0, 0, 0)', 'the themed surface is painted');
    assert.ok(look.chips > 0, 'the switches render');
    for (const toggle of look.toggles) {
      assert.ok(toggle.track, 'every switch draws a single track');
      assert.equal(/\b(On|Off)\b/u.test(toggle.text), false, `no On/Off wording, got "${toggle.text}"`);
      assert.ok(['true', 'false'].includes(toggle.state), 'each switch reports its state');
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a managed board announces each read-only switch as a read-only switch', async () => {
  // The fixture reports `managed` as soon as the administrator paired this instance;
  // the hook stands in for that pairing so this case only has to read the panel.
  const paired = await fetch(`${fixture.origin}/__test/managed?instance=A`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ instance: 'M', role: 'managed' }),
  });
  assert.equal(paired.ok, true, 'the fixture can put M under management');
  const { context, page, errors } = await open({ width: 390, height: 844 });
  try {
    await ready(page);
    await switchTo(page, 'M');
    await page.waitForSelector('main[data-supervision-role="managed"]');
    const switches = await page.evaluate(() => Array.from(
      document.querySelectorAll('.supervision-chips .supervision-switch'),
    ).map((node) => ({
      role: node.getAttribute('role'),
      checked: node.getAttribute('aria-checked'),
      readOnly: node.getAttribute('aria-readonly'),
      interactive: node.tagName === 'BUTTON',
      name: node.textContent.trim().replace(/\s+/gu, ' '),
    })));
    assert.equal(switches.length, 3, 'the managed board shows its three switches');
    for (const entry of switches) {
      assert.equal(entry.interactive, false, `${entry.name} is read-only, not a control`);
      assert.equal(entry.role, 'switch', `${entry.name} is announced as a switch`);
      assert.equal(entry.readOnly, 'true', `${entry.name} is announced as read-only`);
      assert.ok(['true', 'false'].includes(entry.checked), `${entry.name} exposes its on/off state`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
