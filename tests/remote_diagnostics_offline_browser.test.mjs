// A saved instance that only ever times out (a powered-off PC, a stopped WSL)
// must not sit in the live list promising a retry, and any non-active instance
// must be ignorable for good and restorable with one click. Measured in a real
// browser against the real panel markup and design-system CSS, in the dark and
// light themes, with the ignore/restore round trip hitting the same PATCH the
// product uses.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import {
  createRemoteDiagnosticsBrowserFixture,
  mountTheme,
} from './helpers/themeSurfaceFixtures.mjs';

const DESKTOP = { width: 1440, height: 900 };
const THEMES = ['dark', 'bright'];

let browser;
let fixture;
before(async () => {
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  fixture = await createRemoteDiagnosticsBrowserFixture();
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

// One measurement pass so every assertion reads the same layout frame.
const READ = () => {
  const round = (value) => Math.round(value * 10) / 10;
  const rect = (element) => {
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return { left: round(box.left), right: round(box.right), width: round(box.width), height: round(box.height) };
  };
  const describeRow = (row) => {
    const card = row.querySelector('.hashi-diagnostics-target');
    const action = row.querySelector('[data-ui-action]');
    return {
      name: row.querySelector('.hashi-diagnostics-target-name')?.textContent || '',
      status: row.querySelector('.hashi-diagnostics-target-status')?.textContent || '',
      action: action?.getAttribute('data-ui-action') || '',
      actionLabel: action?.textContent || '',
      card: rect(card),
      actionBox: rect(action),
    };
  };
  const container = document.querySelector('.hashi-diagnostics-targets');
  // Two folded sections: a merely unreachable instance stays under "saved · not
  // connected", a user-ignored one gets its own list (only it carries the way
  // back). Read them separately so a mix-up fails loudly.
  const foldedGroups = [...document.querySelectorAll('details.hashi-diagnostics-offline')];
  const folded = foldedGroups[0] || null;
  const ignoredGroup = foldedGroups[1] || null;
  const panel = document.querySelector('.hashi-diagnostics-panel');
  const panelStyle = panel ? getComputedStyle(panel) : null;
  return {
    live: [...(container?.children || [])]
      .filter((element) => element.classList.contains('hashi-diagnostics-target-row'))
      .map(describeRow),
    folded: [...(folded?.querySelectorAll('.hashi-diagnostics-target-row') || [])].map(describeRow),
    foldedLabel: folded?.querySelector('summary')?.textContent || '',
    foldedClosed: folded ? !folded.open : null,
    ignored: [...(ignoredGroup?.querySelectorAll('.hashi-diagnostics-target-row') || [])].map(describeRow),
    ignoredLabel: ignoredGroup?.querySelector('summary')?.textContent || '',
    ignoredClosed: ignoredGroup ? !ignoredGroup.open : null,
    panel: panelStyle && { background: panelStyle.backgroundColor, color: panelStyle.color, rect: rect(panel) },
    overflow: container ? container.scrollWidth - container.clientWidth : 0,
  };
};

// Both folded groups must be opened before their rows are clickable; a row now
// lives in whichever section matches why it is hidden, so open them all.
async function openFolded(page) {
  // Idempotent: clicking a summary on an already-open group would close it.
  const summaries = await page.$$('.hashi-diagnostics-offline > summary');
  for (const summary of summaries) {
    const open = await summary.evaluate((node) => node.parentElement?.open === true);
    if (!open) await summary.click();
  }
}

// A row action can sit inside a collapsed folded group (and a re-render can
// re-collapse it), so reveal the section before clicking instead of relying on
// an earlier open.
async function clickWhenVisible(page, locator) {
  if (!(await locator.isVisible())) await openFolded(page);
  await locator.click();
}

async function open(theme) {
  const context = await browser.newContext({ viewport: DESKTOP });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${fixture.base}/?language=zh-CN`);
  await page.waitForFunction(() => window.fixture?.ready === true);
  await mountTheme(page, theme);
  await page.click('.hashi-diagnostics-toggle');
  await page.waitForSelector('.hashi-diagnostics-panel');
  return { context, page, errors };
}

test('a timed-out instance folds away in every theme and can be ignored and restored', async () => {
  const backgrounds = [];
  for (const theme of THEMES) {
    const { context, page, errors } = await open(theme);
    try {
      const labels = await page.evaluate(() => ({
        ignore: window.fixture.ui.remoteDiagnosticsIgnore,
        resume: window.fixture.ui.remoteDiagnosticsResume,
        disabled: window.fixture.ui.backendConnectionDisabled,
      }));
      const summary = await page.evaluate(READ);

      // The dead instance and the ignored one are folded; only live instances
      // keep a card in the list.
      assert.deepEqual(summary.live.map((row) => row.name), ['HASHI4', 'HASHI6'], `${theme}: live list`);
      assert.deepEqual(summary.folded.map((row) => row.name), ['HASHI1'], `${theme}: not-connected list`);
      assert.deepEqual(summary.ignored.map((row) => row.name), ['HASHI5'], `${theme}: ignored list`);
      assert.equal(summary.foldedClosed, true, `${theme}: the not-connected section starts collapsed`);
      assert.equal(summary.ignoredClosed, true, `${theme}: the ignored section starts collapsed`);
      assert.match(summary.foldedLabel, /1/u, `${theme}: the not-connected section counts its own row`);
      assert.match(summary.ignoredLabel, /1/u, `${theme}: the ignored section counts its own row`);

      // Actions: the running backend never offers one, a dead instance offers
      // ignore, an ignored instance offers restore.
      const actionOf = (name) => (
        [...summary.live, ...summary.folded, ...summary.ignored].find((row) => row.name === name)?.action || ''
      );
      assert.equal(actionOf('HASHI4'), '', `${theme}: the active backend cannot be ignored`);
      assert.equal(actionOf('HASHI1'), 'ignore-instance', `${theme}: a timed-out instance can be ignored`);
      assert.equal(actionOf('HASHI5'), 'resume-instance', `${theme}: an ignored instance can be restored`);

      await openFolded(page);
      const opened = await page.evaluate(READ);
      for (const row of [...opened.live, ...opened.folded, ...opened.ignored]) {
        if (!row.action) continue;
        // The action trails the card without pushing past the panel edge.
        assert.ok(row.actionBox.left >= row.card.right - 0.5, `${theme}: ${row.name} keeps the action clear of the card`);
        assert.ok(row.actionBox.right <= opened.panel.rect.right, `${theme}: ${row.name} action stays inside the panel`);
        assert.ok(row.actionBox.width > 24, `${theme}: ${row.name} action is clickable`);
      }
      assert.equal(opened.overflow <= 1, true, `${theme}: the target list has no horizontal overflow`);

      assert.equal(labels.ignore.length > 0 && labels.resume.length > 0 && labels.disabled.length > 0, true);
      assert.deepEqual(errors, [], `${theme}: no page errors`);
      backgrounds.push(opened.panel.background);
      assert.notEqual(opened.panel.background, 'rgba(0, 0, 0, 0)', `${theme}: the panel paints a surface`);
    } finally {
      await context.close();
    }
  }
  // The two themes paint different surfaces, so these measurements were taken
  // against the real theme tokens rather than one hard-coded fallback.
  assert.notEqual(backgrounds[0], backgrounds[1], 'dark and light paint different panels');
});

test('ignoring an instance folds it away and restoring puts it back', async () => {
  const { context, page, errors } = await open('dark');
  try {
    const labels = await page.evaluate(() => ({
      ignore: window.fixture.ui.remoteDiagnosticsIgnore,
      resume: window.fixture.ui.remoteDiagnosticsResume,
      disabled: window.fixture.ui.backendConnectionDisabled,
      ignored: window.fixture.ui.remoteDiagnosticsIgnored,
    }));
    const ignore = page.locator('.hashi-diagnostics-target-row')
      .filter({ has: page.locator('[data-target="hashi6"]') })
      .locator('[data-ui-action="ignore-instance"]');
    assert.equal(await ignore.textContent(), labels.ignore);
    await ignore.click();
    await page.waitForFunction(
      () => document.querySelector('[data-target="hashi6"]')
        ?.closest('.hashi-diagnostics-target-row')
        ?.querySelector('[data-ui-action="resume-instance"]') !== null,
    );
    const after = await page.evaluate(READ);
    assert.deepEqual(after.live.map((row) => row.name), ['HASHI4'], 'the ignored instance left the live list');
    // Ignoring moves that row into the ignore section; the merely-unreachable
    // one keeps the not-connected section, so the two lists are asserted apart.
    assert.deepEqual(after.folded.map((row) => row.name), ['HASHI1']);
    assert.deepEqual(after.ignored.map((row) => row.name).sort(), ['HASHI5', 'HASHI6']);
    const ignoredRow = after.ignored.find((row) => row.name === 'HASHI6');
    assert.equal(ignoredRow.status, labels.disabled, 'the ignored instance says it is disabled');
    assert.equal(ignoredRow.action, 'resume-instance');
    assert.equal(ignoredRow.actionLabel, labels.resume);
    assert.match(await page.locator('.hashi-diagnostics-note').first().textContent(), new RegExp(labels.ignored.slice(0, 6)));

    // Restoring lives in the folded section, exactly where the card says: the
    // ignored instance is found again by expanding it.
    if (!(await page.evaluate(() => document.querySelector('details.hashi-diagnostics-offline')?.open === true))) {
      await openFolded(page);
    }
    await page.locator('.hashi-diagnostics-target-row')
      .filter({ has: page.locator('[data-target="hashi6"]') })
      .locator('[data-ui-action="resume-instance"]')
      .click();
    await page.waitForFunction(
      () => document.querySelector('.hashi-diagnostics-targets > .hashi-diagnostics-target-row [data-target="hashi6"]') !== null,
    );
    const restored = await page.evaluate(READ);
    assert.deepEqual(restored.live.map((row) => row.name).sort(), ['HASHI4', 'HASHI6'], 'monitoring resumed');
    assert.deepEqual(restored.folded.map((row) => row.name), ['HASHI1']);
    assert.deepEqual(restored.ignored.map((row) => row.name), ['HASHI5']);

    const patches = await (await fetch(`${fixture.base}/__patches`)).json();
    assert.deepEqual(patches, [
      { id: 'hashi6', body: { enabled: false } },
      { id: 'hashi6', body: { enabled: true } },
    ]);
    assert.deepEqual(errors, [], 'no page errors');
  } finally {
    await context.close();
  }
});

test('ignoring the timed-out instance on screen stops reporting its fault', async () => {
  for (const theme of THEMES) {
    const { context, page, errors } = await open(theme);
    try {
      const labels = await page.evaluate(() => ({
        ignored: window.fixture.ui.remoteDiagnosticsIgnored,
        detail: window.fixture.ui.remoteDiagnosticsIgnoredDetail,
      }));
      const read = () => page.evaluate(() => {
        const panel = document.querySelector('.hashi-diagnostics-panel');
        return {
          red: panel.classList.contains('is-red'),
          unknown: panel.classList.contains('is-unknown'),
          rows: document.querySelectorAll('.hashi-diagnostics-rows li').length,
          deep: document.querySelectorAll('[data-ui-action="deep-diagnostics"]').length,
          text: panel.textContent,
        };
      });

      // The reviewer's order: pick the timed-out target inside the folded list
      // first, then ignore the instance the panel is showing.
      await openFolded(page);
      await page.click('[data-target="hashi1"]');
      const before = await read();
      assert.equal(before.red, true, `${theme}: a monitored timeout is reported`);
      assert.ok(before.rows > 0, `${theme}: the monitored timeout lists its failures`);

      await page.locator('.hashi-diagnostics-target-row')
        .filter({ has: page.locator('[data-target="hashi1"]') })
        .locator('[data-ui-action="ignore-instance"]')
        .click();
      await page.waitForFunction(() => document.querySelector('[data-target="hashi1"]')
        ?.closest('.hashi-diagnostics-target-row')
        ?.querySelector('[data-ui-action="resume-instance"]') !== null);

      const after = await read();
      assert.equal(after.red, false, `${theme}: the ignored instance stops reporting red`);
      assert.equal(after.unknown, true, `${theme}: the ignored instance shows a neutral state`);
      assert.equal(after.rows, 0, `${theme}: no timeout rows survive the ignore`);
      assert.equal(after.deep, 0, `${theme}: an ignored instance is not re-probed`);
      assert.ok(after.text.includes(labels.detail), `${theme}: the panel explains the ignored state`);
      assert.ok(after.text.includes(labels.ignored), `${theme}: the ignore notice is shown`);
      assert.deepEqual(errors, [], `${theme}: no page errors`);

      // The restore entry stays available in the folded list.
      const resume = await page.locator('.hashi-diagnostics-target-row')
        .filter({ has: page.locator('[data-target="hashi1"]') })
        .locator('[data-ui-action="resume-instance"]')
        .count();
      assert.equal(resume, 1, `${theme}: the folded row keeps the way back`);
    } finally {
      await context.close();
    }
  }
});

test('a deep run released after the ignore never re-reports the timeout', async () => {
  const { context, page, errors } = await open('dark');
  try {
    const labels = await page.evaluate(() => ({
      run: window.fixture.ui.remoteDiagnosticsRun,
      ignored: window.fixture.ui.remoteDiagnosticsIgnored,
      resumed: window.fixture.ui.remoteDiagnosticsResumed,
    }));
    const read = () => page.evaluate(() => {
      const panel = document.querySelector('.hashi-diagnostics-panel');
      return {
        red: panel.classList.contains('is-red'),
        unknown: panel.classList.contains('is-unknown'),
        rows: document.querySelectorAll('.hashi-diagnostics-rows li').length,
        error: document.querySelector('.hashi-diagnostics-note.is-error')?.textContent || '',
        deep: document.querySelectorAll('[data-ui-action="deep-diagnostics"]').length,
        text: panel.textContent,
      };
    });
    const rowAction = (action) => page.locator('.hashi-diagnostics-target-row')
      .filter({ has: page.locator('[data-target="hashi1"]') })
      .locator(`[data-ui-action="${action}"]`);

    // The reviewer's order: pick the timed-out instance, start its deep run and
    // ignore the target while the answer is still on the wire.
    await openFolded(page);
    await page.click('[data-target="hashi1"]');
    await fetch(`${fixture.base}/__diagnostics/hold`, { method: 'POST' });
    await page.click('[data-ui-action="deep-diagnostics"]');
    await page.waitForFunction(
      (run) => document.querySelector('.hashi-diagnostics-panel').textContent.includes(run),
      labels.run,
    );

    await clickWhenVisible(page, rowAction('ignore-instance'));
    await page.waitForFunction(() => document.querySelector('[data-target="hashi1"]')
      ?.closest('.hashi-diagnostics-target-row')
      ?.querySelector('[data-ui-action="resume-instance"]') !== null);
    const ignored = await read();
    assert.equal(ignored.unknown, true, 'the ignored detail is neutral');
    // Measured before the answer lands: the ignore retires the run's busy state
    // at once instead of leaving it announced for ever.
    const runRetired = !ignored.text.includes(labels.run);
    assert.ok(ignored.text.includes(labels.ignored), 'the ignore is acknowledged');

    // The answer issued before the ignore lands as a 503 timeout now.
    const released = await (await fetch(`${fixture.base}/__diagnostics/release`, { method: 'POST' })).json();
    assert.equal(released.released, 1, 'the held answer was on the wire');
    await page.waitForTimeout(200);
    const after = await read();
    assert.equal(after.red, false, 'a late timeout never repaints the ignored detail red');
    assert.equal(after.unknown, true);
    assert.equal(after.rows, 0, 'a late answer never restores the fault rows');
    assert.equal(after.error, '', 'a late failure is not reported for an ignored instance');
    assert.ok(after.text.includes(labels.ignored), 'the ignore receipt survives the late answer');
    assert.equal(runRetired, true, 'the pending run is retired with the ignore');
    assert.equal(after.deep, 0, 'no deep run is offered while ignored');

    // The folded row keeps the one-click way back.
    await clickWhenVisible(page, rowAction('resume-instance'));
    await page.waitForFunction(() => document.querySelector('[data-target="hashi1"]')
      ?.closest('.hashi-diagnostics-target-row')
      ?.querySelector('[data-ui-action="ignore-instance"]') !== null);
    const restored = await read();
    assert.ok(restored.text.includes(labels.resumed), 'resuming is acknowledged');
    assert.deepEqual(errors, [], 'no page errors');
  } finally {
    await context.close();
  }
});

test('a recheck released after the ignore leaves both actions usable again', async () => {
  const { context, page, errors } = await open('dark');
  try {
    const labels = await page.evaluate(() => ({
      run: window.fixture.ui.remoteDiagnosticsRun,
      ignored: window.fixture.ui.remoteDiagnosticsIgnored,
      resumed: window.fixture.ui.remoteDiagnosticsResumed,
    }));
    // Busy is announced by the note only: a pending recheck never shows the
    // "Run diagnostics" label, so read the note and the footer buttons.
    const read = () => page.evaluate((run) => {
      const panel = document.querySelector('.hashi-diagnostics-panel');
      const footer = panel.querySelector('footer.hashi-diagnostics-actions');
      const deep = panel.querySelector('[data-ui-action="deep-diagnostics"]');
      return {
        unknown: panel.classList.contains('is-unknown'),
        rows: document.querySelectorAll('.hashi-diagnostics-rows li').length,
        error: panel.querySelector('.hashi-diagnostics-note.is-error')?.textContent || '',
        footer: Boolean(footer),
        recheckDisabled: footer ? footer.querySelector('button').disabled : null,
        deepDisabled: deep ? deep.disabled : null,
        busy: [...panel.querySelectorAll('p[role="status"]')].some((note) => note.textContent === run),
        text: panel.textContent,
      };
    }, labels.run);
    const rowAction = (action) => page.locator('.hashi-diagnostics-target-row')
      .filter({ has: page.locator('[data-target="hashi1"]') })
      .locator(`[data-ui-action="${action}"]`);

    // The reviewer's order: pick the timed-out instance and start the
    // lightweight recheck, which is held on the wire by the fixture.
    await openFolded(page);
    await page.click('[data-target="hashi1"]');
    await fetch(`${fixture.base}/__diagnostics/hold-recheck`, { method: 'POST' });
    await page.click('.hashi-diagnostics-actions button');
    await page.waitForFunction(
      (run) => [...document.querySelectorAll('.hashi-diagnostics-panel p[role="status"]')]
        .some((note) => note.textContent === run),
      labels.run,
    );
    const pending = await read();
    assert.equal(pending.recheckDisabled, true, 'the pending recheck disables the recheck button');
    assert.equal(pending.deepDisabled, true, 'the pending recheck disables the deep run');

    await clickWhenVisible(page, rowAction('ignore-instance'));
    await page.waitForFunction(() => document.querySelector('[data-target="hashi1"]')
      ?.closest('.hashi-diagnostics-target-row')
      ?.querySelector('[data-ui-action="resume-instance"]') !== null);
    const ignored = await read();
    assert.equal(ignored.unknown, true, 'the ignored detail is neutral');
    assert.equal(ignored.busy, false, 'the ignore retires the recheck busy state at once');
    assert.ok(ignored.text.includes(labels.ignored), 'the ignore is acknowledged');

    // The recheck answer lands after the ignore and is dropped.
    const released = await (await fetch(`${fixture.base}/__diagnostics/release`, { method: 'POST' })).json();
    assert.equal(released.released, 1, 'the held recheck answer was on the wire');
    await page.waitForTimeout(200);
    const after = await read();
    assert.equal(after.unknown, true, 'a late recheck failure never repaints the detail');
    assert.equal(after.rows, 0, 'a late recheck failure never restores the fault rows');
    assert.equal(after.error, '', 'a late recheck failure is not reported');
    assert.equal(after.busy, false, 'the late answer cannot re-hold the panel');
    assert.equal(after.footer, false, 'an ignored instance offers no actions');

    // Resuming puts both actions back in working order.
    await clickWhenVisible(page, rowAction('resume-instance'));
    await page.waitForFunction(() => document.querySelector('[data-target="hashi1"]')
      ?.closest('.hashi-diagnostics-target-row')
      ?.querySelector('[data-ui-action="ignore-instance"]') !== null);
    const restored = await read();
    assert.ok(restored.text.includes(labels.resumed), 'resuming is acknowledged');
    assert.equal(restored.recheckDisabled, false, 'the recheck is usable after resuming');
    assert.equal(restored.deepDisabled, false, 'the deep run is usable after resuming');

    // And a second recheck really runs instead of coalescing onto the dead one.
    await fetch(`${fixture.base}/__diagnostics/hold-recheck`, { method: 'POST' });
    await page.click('.hashi-diagnostics-actions button');
    await page.waitForFunction(
      (run) => [...document.querySelectorAll('.hashi-diagnostics-panel p[role="status"]')]
        .some((note) => note.textContent === run),
      labels.run,
    );
    const rerun = await (await fetch(`${fixture.base}/__diagnostics/release`, { method: 'POST' })).json();
    assert.equal(rerun.released, 1, 'the resumed instance issues a fresh recheck');
    await page.waitForFunction(() => {
      const panel = document.querySelector('.hashi-diagnostics-panel');
      const footer = panel.querySelector('footer.hashi-diagnostics-actions');
      return footer ? footer.querySelector('button').disabled === false : false;
    });
    assert.deepEqual(errors, [], 'no page errors');
  } finally {
    await context.close();
  }
});

test('a late recheck answer never frees the next recheck: ignore/resume survives two interleaved runs', async () => {
  const { context, page, errors } = await open('dark');
  try {
    const labels = await page.evaluate(() => ({
      run: window.fixture.ui.remoteDiagnosticsRun,
      ignored: window.fixture.ui.remoteDiagnosticsIgnored,
      resumed: window.fixture.ui.remoteDiagnosticsResumed,
    }));
    const read = () => page.evaluate((run) => {
      const panel = document.querySelector('.hashi-diagnostics-panel');
      const footer = panel.querySelector('footer.hashi-diagnostics-actions');
      const deep = panel.querySelector('[data-ui-action="deep-diagnostics"]');
      return {
        unknown: panel.classList.contains('is-unknown'),
        rows: document.querySelectorAll('.hashi-diagnostics-rows li').length,
        error: panel.querySelector('.hashi-diagnostics-note.is-error')?.textContent || '',
        footer: Boolean(footer),
        recheckDisabled: footer ? footer.querySelector('button').disabled : null,
        deepDisabled: deep ? deep.disabled : null,
        busy: [...panel.querySelectorAll('p[role="status"]')].some((note) => note.textContent === run),
        text: panel.textContent,
      };
    }, labels.run);
    const rowAction = (action) => page.locator('.hashi-diagnostics-target-row')
      .filter({ has: page.locator('[data-target="hashi1"]') })
      .locator(`[data-ui-action="${action}"]`);
    const busyWait = () => page.waitForFunction(
      (run) => [...document.querySelectorAll('.hashi-diagnostics-panel p[role="status"]')]
        .some((note) => note.textContent === run),
      labels.run,
    );
    const release = async (route) => {
      const answer = await (await fetch(`${fixture.base}/__diagnostics/${route}`, { method: 'POST' })).json();
      return answer.released;
    };

    await openFolded(page);
    await page.click('[data-target="hashi1"]');

    // Check A starts and is held on the wire.
    await fetch(`${fixture.base}/__diagnostics/hold-recheck`, { method: 'POST' });
    await page.click('.hashi-diagnostics-actions button');
    await busyWait();
    const aPending = await read();
    assert.equal(aPending.recheckDisabled, true, 'check A holds the recheck action');

    await clickWhenVisible(page, rowAction('ignore-instance'));
    await page.waitForFunction(() => document.querySelector('[data-target="hashi1"]')
      ?.closest('.hashi-diagnostics-target-row')
      ?.querySelector('[data-ui-action="resume-instance"]') !== null);
    const ignoredOnce = await read();
    assert.equal(ignoredOnce.busy, false, 'ignoring check A releases the panel');
    assert.ok(ignoredOnce.text.includes(labels.ignored), 'the ignore is acknowledged');

    await clickWhenVisible(page, rowAction('resume-instance'));
    await page.waitForFunction(() => document.querySelector('[data-target="hashi1"]')
      ?.closest('.hashi-diagnostics-target-row')
      ?.querySelector('[data-ui-action="ignore-instance"]') !== null);
    const resumedOnce = await read();
    assert.equal(resumedOnce.recheckDisabled, false, 'the recheck is usable again after resuming');

    // Check B starts while A is still unanswered.
    await fetch(`${fixture.base}/__diagnostics/hold-recheck`, { method: 'POST' });
    await page.click('.hashi-diagnostics-actions button');
    await busyWait();
    assert.equal((await read()).busy, true, 'check B holds the panel');

    // A's late 503 lands while B is on the wire: it must not free B's marker.
    assert.equal(await release('release-one'), 1, "check A's answer was on the wire");
    await page.waitForTimeout(200);
    assert.equal((await read()).busy, true, 'the retired answer never releases the run that replaced it');

    // The second ignore must still be able to release the panel.
    await clickWhenVisible(page, rowAction('ignore-instance'));
    await page.waitForFunction(() => document.querySelector('[data-target="hashi1"]')
      ?.closest('.hashi-diagnostics-target-row')
      ?.querySelector('[data-ui-action="resume-instance"]') !== null);
    const ignoredTwice = await read();
    assert.equal(ignoredTwice.busy, false, 'the second ignore releases the recheck it retired');
    assert.equal(ignoredTwice.unknown, true, 'the ignored detail stays neutral');

    // B's own answer is dropped and leaves the panel alone.
    assert.equal(await release('release'), 1, "check B's answer was on the wire");
    await page.waitForTimeout(200);
    const afterBoth = await read();
    assert.equal(afterBoth.unknown, true, 'a late second answer never repaints the detail');
    assert.equal(afterBoth.rows, 0, 'a late second answer never restores the fault rows');
    assert.equal(afterBoth.error, '', 'a late second answer is not reported');
    assert.equal(afterBoth.busy, false, 'the late answer cannot re-hold the panel');

    // Resuming leaves both actions usable, and a fresh run really goes out.
    await clickWhenVisible(page, rowAction('resume-instance'));
    await page.waitForFunction(() => document.querySelector('[data-target="hashi1"]')
      ?.closest('.hashi-diagnostics-target-row')
      ?.querySelector('[data-ui-action="ignore-instance"]') !== null);
    const restored = await read();
    assert.ok(restored.text.includes(labels.resumed), 'resuming is acknowledged');
    assert.equal(restored.recheckDisabled, false, 'the recheck is usable after the second resume');
    assert.equal(restored.deepDisabled, false, 'the deep run is usable after the second resume');

    await fetch(`${fixture.base}/__diagnostics/hold-recheck`, { method: 'POST' });
    await page.click('.hashi-diagnostics-actions button');
    await busyWait();
    assert.equal(await release('release-one'), 1, 'the resumed instance issues a fresh recheck');
    await page.waitForFunction(() => {
      const panel = document.querySelector('.hashi-diagnostics-panel');
      const footer = panel.querySelector('footer.hashi-diagnostics-actions');
      return footer ? footer.querySelector('button').disabled === false : false;
    });
    assert.deepEqual(errors, [], 'no page errors');
  } finally {
    await context.close();
  }
});

// Removing is a different promise from ignoring: the saved record is deleted
// outright, so the row leaves every group, and nothing is left merely disabled.
test('a saved instance can be removed outright instead of ignored', async () => {
  const { context, page, errors } = await open('dark');
  try {
    const labels = await page.evaluate(() => ({
      remove: window.fixture.ui.remoteDiagnosticsRemove,
      removed: window.fixture.ui.remoteDiagnosticsRemoved,
      ignore: window.fixture.ui.remoteDiagnosticsIgnore,
      resume: window.fixture.ui.remoteDiagnosticsResume,
    }));
    const row = page.locator('.hashi-diagnostics-target-row')
      .filter({ has: page.locator('[data-target="hashi5"]') });
    // hashi5 is saved and ignored, so it offers both resume and remove.
    assert.equal(await row.locator('[data-ui-action="resume-instance"]').textContent(), labels.resume);
    const remove = row.locator('[data-remove="hashi5"]');
    assert.equal(await remove.textContent(), labels.remove);
    assert.notEqual(labels.remove, labels.ignore, 'removing says something else than ignoring');
    // The instance this Workbench runs on is never offered for removal.
    assert.equal(await page.locator('[data-target="hashi4"]').locator('xpath=..').locator('[data-remove]').count(), 0);
    await clickWhenVisible(page, remove);
    await page.waitForFunction(
      (expected) => document.querySelector('.hashi-diagnostics-note[role="status"]')?.textContent === expected,
      labels.removed,
    );
    assert.deepEqual(await (await fetch(`${fixture.base}/__deletions`)).json(), ['hashi5']);
    assert.equal(await page.locator('[data-target="hashi5"]').count(), 0, 'the row is gone, not folded away');
    assert.deepEqual(errors, []);
    await page.screenshot({
      path: 'D:\\Projects\\.nonproduction\\lane2\\_diag_remove_preview.png',
      fullPage: false,
    });
  } finally {
    await context.close();
  }
});
