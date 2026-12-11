// The Operations Console (Minato) is three operating panels: decisions waiting
// for a person, the Canvas automation gate, and real issues. Desktop shows each
// decision in full; a phone shows a compact banner with the same buttons and
// opens the detail on tap. Measured in a real browser against the real page and
// the real design-system CSS.
//
// "Decisions" means both kinds: Canvas approval gates read from the surface
// manifest, and the Agent's own runtime permission requests and run questions,
// which the console reads from the same endpoints the chat panel uses.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createMinatoConsoleBrowserFixture } from './helpers/minatoConsoleBrowserFixture.mjs';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

let browser;
let fixture;
before(async () => {
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  fixture = await createMinatoConsoleBrowserFixture();
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function openConsole(viewport, lang = 'en') {
  // Each test measures the calls its own page made.
  fixture.calls.length = 0;
  const page = await browser.newPage({ viewport });
  await page.goto(`${fixture.base}/?lang=${lang}&theme=dark`);
  await page.waitForSelector('[data-minato-console="operations"]');
  await page.waitForSelector('.minato-canvas');
  return page;
}

async function waitForCall(pathPart, timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const found = fixture.calls.find((call) => call.path.includes(pathPart));
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

async function waitForAct(timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const found = fixture.calls.find((call) => call.body?.command_ui?.op === 'act');
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

const boxOf = async (locator) => {
  const box = await locator.boundingBox();
  return box ? {
    top: Math.round(box.y), right: Math.round(box.x + box.width),
    bottom: Math.round(box.y + box.height), left: Math.round(box.x),
    width: Math.round(box.width), height: Math.round(box.height),
  } : null;
};

// Canvas gates come from the manifest; Agent decisions are the rows the console
// reads per Agent session. They share the banner markup on purpose.
const CANVAS_GATES = '.minato-approval:not(.minato-decision)';

test('the console is three panels and no placeholder boxes', async () => {
  const page = await openConsole(DESKTOP);
  try {
    const panels = await page.$$eval('[data-minato-panel]', (nodes) => nodes.map((node) => node.dataset.minatoPanel));
    assert.deepEqual(panels, ['approvals', 'canvas-controls', 'issues']);

    const removedViews = ['current_objective', 'shimanto_chapters', 'workflow_runs', 'workflow_library', 'agent_party'];
    const renderedRetired = await page.$$eval(
      removedViews.map((kind) => `[data-minato-view="${kind}"]`).join(','),
      (nodes) => nodes.length,
    );
    assert.equal(renderedRetired, 0, 'the retired boxes must not be drawn at all');

    const emptyViews = await page.$$eval('.minato-view', (nodes) => nodes.filter(
      (node) => !node.querySelector('.minato-item'),
    ).length);
    assert.equal(emptyViews, 0, 'no empty card may survive in the console');

    assert.equal(await page.locator('#minato-project-select').count(), 0, 'project dropdown is gone');
    assert.equal(await page.locator('#minato-profile-select').count(), 0, 'surface dropdown is gone');
    assert.equal(await page.locator('.minato-surface-dialog').count(), 0, 'surface setup dialog is gone');
    const setupButtons = await page.$$eval('.minato-command-bar button', (nodes) => nodes.map((node) => node.textContent.trim()));
    assert.deepEqual(setupButtons, ['Refresh'], 'the command bar keeps only refresh');
    assert.equal(await page.locator('.ticker-footer').count(), 0, 'no rolling footer on the console');
  } finally {
    await page.close();
  }
});

test('desktop decisions show their content and record a real decision', async () => {
  const page = await openConsole(DESKTOP);
  try {
    const approvals = page.locator(CANVAS_GATES);
    assert.equal(await approvals.count(), 2);
    const firstDetail = await boxOf(page.locator('.minato-approval-detail').first());
    assert.ok(firstDetail.height > 0, 'the desktop row shows the question without a tap');
    const question = await page.locator('.minato-approval-question').first().textContent();
    assert.match(question, /Ship release 12 to production now\?/);
    const proposal = await page.locator('.minato-approval-proposal').first().textContent();
    assert.match(proposal, /Deploy release 12 to production/,
      'the proposal the human is approving is on the row, not only its title');

    await approvals.first().locator('button', { hasText: 'Approve' }).click();
    const decision = await waitForCall('/approvals/node-7/decision');
    assert.ok(decision, 'approving must reach the Canvas approval endpoint');
    assert.equal(decision.body.outcome, 'approve');
    assert.equal(decision.body.confirmed, true, 'the console click is the explicit confirmation');
  } finally {
    await page.close();
  }
});

test('an Agent permission request is decided through the bridge menu it was shown', async () => {
  const page = await openConsole(DESKTOP);
  try {
    const row = page.locator('.minato-decision[data-kind="permission"]');
    await row.waitFor();
    assert.equal(await row.count(), 1);

    const body = await row.textContent();
    assert.match(body, /Package the nightly build/, 'the request purpose is readable in the queue');
    assert.match(body, /nightly/);

    await row.locator('button', { hasText: 'Approve for 30 minutes' }).click();
    const acted = await waitForAct();
    const opened = fixture.calls.find((call) => call.body?.command_ui?.op === 'open');
    assert.ok(opened, 'the console reads the decision menu before pressing it');
    assert.match(opened.body.command, /^\/safety prompt a{32}$/);
    assert.equal(opened.body.command_ui.session_id, 'sess-kqs', 'the read keeps the request session');
    assert.ok(acted, 'pressing an approve button records a decision');
    assert.equal(acted.body.command_ui.button_id, 'button_fixture_approve_0001',
      'the pressed button is the one the bridge issued');
    assert.equal(acted.body.command_ui.connection_key, 'connection-fixture');
  } finally {
    await page.close();
  }
});

test('a run question is answered with the option the human picked', async () => {
  const page = await openConsole(DESKTOP);
  try {
    const row = page.locator('.minato-decision[data-kind="question"]');
    await row.waitFor();
    assert.match(await row.textContent(), /Ship the hotfix before the weekend\?/);

    await row.locator('button', { hasText: 'Ship it' }).click();
    const answer = await waitForCall('/answer');
    assert.ok(answer, 'picking an option answers the question');
    assert.equal(answer.body.option_id, 'ship');
    assert.ok(answer.body.idempotency_key, 'the answer carries its idempotency key');
    await page.waitForFunction(() => document.querySelectorAll('.minato-decision[data-kind="question"]').length === 0);
  } finally {
    await page.close();
  }
});

test('a decision is refused when the Canvas moved to another proposal', async () => {
  const page = await openConsole(DESKTOP);
  try {
    const gate = page.locator(CANVAS_GATES).first();
    await page.waitForFunction(() => document.querySelectorAll('.minato-approval-proposal').length > 0);
    assert.match(await page.locator('.minato-approval-proposal').first().textContent(), /Deploy release 12/);

    // A requester replaces the proposal while the row is on screen.
    await page.evaluate(async () => {
      await fetch('/__drift', { method: 'POST' });
    });

    await gate.locator('button', { hasText: 'Approve' }).click();
    await page.waitForFunction(
      () => /changed/.test(document.querySelector('.minato-notice.is-error')?.textContent || ''),
      undefined,
      { timeout: 5000 },
    );
    const decisions = fixture.calls.filter((call) => call.path.includes('/approvals/node-7/decision'));
    assert.equal(decisions.length, 0, 'nothing may be recorded against a proposal nobody read');

    // The console reloads the surface, so the replacement is now what it shows.
    await page.waitForFunction(
      () => /Deploy release 13/.test(document.querySelector('.minato-approval-proposal')?.textContent || ''),
      undefined,
      { timeout: 5000 },
    );
    await gate.locator('button', { hasText: 'Approve' }).click();
    const recorded = await waitForCall('/approvals/node-7/decision');
    assert.ok(recorded, 'the decision now binds to the proposal on screen');
    assert.equal(recorded.body.outcome, 'approve');
    assert.equal(recorded.body.expected_revision, 4, 'the decision travels with the Canvas revision it read');
  } finally {
    await page.close();
  }
});

test('the Canvas gate switches every rule of one Canvas and nothing else', async () => {
  const page = await openConsole(DESKTOP);
  try {
    const rows = page.locator('.minato-canvas');
    assert.equal(await rows.count(), 2);
    assert.match(await rows.first().textContent(), /1\/2 rules running/);
    assert.match(await rows.nth(1).textContent(), /1\/1 rules running/);

    await rows.first().locator('button', { hasText: 'Stop all' }).click();
    const stop = await (async () => {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const found = fixture.calls.find((call) => call.path.endsWith('/disable'));
        if (found) return found;
        await page.waitForTimeout(100);
      }
      return null;
    })();
    assert.ok(stop, 'stopping a Canvas must reach HAL');
    assert.match(stop.path, /\/api\/hal\/rules\/r1\/disable$/, 'only the enabled rule is switched');
    assert.equal(stop.body.hal_instance_id, 'inst-fixture', 'HAL needs the verified instance id');
    await page.waitForFunction(() => document.querySelector('.minato-console-notice')?.textContent?.includes('Stopped 1 rule'));
  } finally {
    await page.close();
  }
});

test('issues are readable in full, deduplicated, dismissible and dispatchable', async () => {
  const page = await openConsole(DESKTOP);
  try {
    const rows = page.locator('.minato-issue');
    assert.equal(await rows.count(), 2, 'the duplicate report collapses to one row');

    const summary = await page.evaluate(() => window.__fixtureIssueSummary);
    const shown = await rows.first().locator('.minato-issue-summary').textContent();
    assert.equal(shown.trim(), summary, 'the whole message is rendered, not an ellipsis');
    const box = await boxOf(rows.first());
    const text = await boxOf(rows.first().locator('.minato-issue-summary'));
    assert.ok(text.height <= box.height, 'the row grows to the text instead of clipping it');

    const firstRow = rows.first();
    await firstRow.locator('select').selectOption('yun');
    const dispatched = await page.evaluate(() => window.__dispatched);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].agentId, 'yun');
    assert.match(dispatched[0].body, /gateway_lost_events/);
    assert.ok(dispatched[0].body.includes(summary), 'the Agent receives the full context');

    await rows.first().locator('button', { hasText: 'Ignore' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.minato-issue').length === 1);
    const remaining = await page.locator('.minato-issue-head code').first().textContent();
    assert.equal(remaining, 'agent_telegram_unavailable');
  } finally {
    await page.close();
  }
});

test('a decision that is still waiting finishes loading when another one joins the queue', async () => {
  const requestA = 'a'.repeat(32);
  // A's menu is held open before the page loads, so the queue grows while the
  // first request is genuinely mid-read rather than mid-render.
  fixture.state.menuHold.add(requestA);
  const page = await openConsole(DESKTOP);
  try {
    const rows = page.locator('.minato-decision[data-kind="permission"]');
    await rows.first().waitFor();
    assert.ok(await waitForCall('/command'), 'the console is reading the menu');
    assert.match(await rows.first().textContent(), /Reading the decision/);

    // A second Agent decision arrives while A's menu request is still in flight.
    await page.evaluate(() => fetch('/__add-request', { method: 'POST' }));
    await page.locator('.minato-command-bar button', { hasText: 'Refresh' }).click();
    await page.waitForFunction(
      () => document.querySelectorAll('.minato-decision[data-kind="permission"]').length === 2,
      undefined,
      { timeout: 5000 },
    );

    // A's menu becomes readable after the queue has already changed.
    await page.evaluate(async (id) => {
      await fetch('/__release-menu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
    }, requestA);

    await page.waitForFunction(() => [...document.querySelectorAll('.minato-decision[data-kind="permission"]')]
      .some((row) => /Package the nightly build/.test(row.textContent)
        && /Approve for 30 minutes/.test(row.textContent)), undefined, { timeout: 5000 });

    const opens = fixture.calls.filter((call) => call.body?.command_ui?.op === 'open'
      && String(call.body?.command || '').includes(requestA));
    assert.equal(opens.length, 1, 'the reading request is finished, not restarted by the queue change');

    // The row that outlived the queue change is still decidable.
    const rowA = rows.filter({ hasText: 'Package the nightly build' });
    await rowA.locator('button', { hasText: 'Approve for 30 minutes' }).click();
    const acted = await waitForAct();
    assert.ok(acted, 'a row that survived a queue change still records its decision');
    assert.equal(acted.body.command_ui.button_id, 'button_fixture_approve_0001');
  } finally {
    for (const release of fixture.state.menuReleases.values()) release();
    fixture.state.menuReleases.clear();
    fixture.state.menuHold.clear();
    fixture.state.yunPermission = false;
    await page.close();
  }
});

test('the phone keeps each decision to one banner with its buttons on the right', async () => {
  const page = await openConsole(PHONE);
  try {
    await page.locator('.minato-decision[data-kind="permission"]').waitFor();
    const overflow = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      console: (() => {
        const node = document.querySelector('.minato-console');
        return node.scrollWidth - node.clientWidth;
      })(),
    }));
    assert.ok(overflow.document <= 1, `the page must not scroll sideways (${overflow.document}px)`);
    assert.ok(overflow.console <= 1, `the console must not overflow (${overflow.console}px)`);

    const collapsed = await page.$$eval('.minato-approval', (nodes) => nodes.map((node) => {
      const detail = node.querySelector('.minato-approval-detail');
      const buttons = [...node.querySelectorAll('.minato-approval-actions button')];
      return {
        kind: node.dataset.kind || 'canvas',
        expanded: node.dataset.expanded,
        detailHeight: Math.round(detail.getBoundingClientRect().height),
        buttonRight: Math.round(Math.max(...buttons.map((button) => button.getBoundingClientRect().right))),
        rowRight: Math.round(node.getBoundingClientRect().right),
      };
    }));
    for (const row of collapsed) {
      assert.equal(row.expanded, 'false', `a phone ${row.kind} row starts folded`);
      assert.equal(row.detailHeight, 0, `the ${row.kind} detail waits for a tap`);
      assert.ok(row.buttonRight <= row.rowRight, `the ${row.kind} buttons stay inside the banner`);
    }

    await page.locator('.minato-approval-toggle').first().click();
    await page.waitForFunction(() => document.querySelector('.minato-approval')?.dataset.expanded === 'true');
    const opened = await boxOf(page.locator('.minato-approval-detail').first());
    assert.ok(opened.height > 0, 'tapping the banner opens the detail');

    const canvasButtons = await page.$$eval('.minato-canvas', (nodes) => nodes.map((node) => {
      const panel = node.getBoundingClientRect();
      return [...node.querySelectorAll('button')]
        .every((button) => button.getBoundingClientRect().right <= panel.right);
    }));
    assert.ok(canvasButtons.every(Boolean), 'Canvas buttons stay inside their row on a phone');
  } finally {
    await page.close();
  }
});

test('a menu that failed to read once is retried without a reload', async () => {
  const requestA = 'a'.repeat(32);
  // Only the first read of A's menu fails; the retry is what has to make the row
  // decidable again, with no reload and no second click by the person.
  fixture.state.menuFailures.set(requestA, 1);
  const page = await openConsole(DESKTOP);
  try {
    const row = page.locator('.minato-decision[data-kind="permission"]');
    await row.waitFor();
    await page.waitForFunction(() => /Decision unavailable/.test(
      document.querySelector('.minato-decision[data-kind="permission"]')?.textContent || '',
    ), undefined, { timeout: 10000 });

    await page.waitForFunction(() => [...document.querySelectorAll('.minato-decision[data-kind="permission"] button')]
      .some((button) => /Approve for 30 minutes/.test(button.textContent)), undefined, { timeout: 15000 });

    const opens = fixture.calls.filter((call) => call.body?.command_ui?.op === 'open'
      && String(call.body?.command || '').includes(requestA));
    assert.equal(opens.length, 2, 'the failed read is retried exactly once, not polled');

    await row.locator('button', { hasText: 'Approve for 30 minutes' }).click();
    const acted = await waitForAct();
    assert.ok(acted, 'the recovered row records its decision through the menu it was shown');
    assert.equal(acted.body.command_ui.button_id, 'button_fixture_approve_0001');
  } finally {
    fixture.state.menuFailures.clear();
    await page.close();
  }
});

test('a slow Agent does not withhold the decisions the other sessions have', async () => {
  // One session keeps answering for longer than a poll interval. The other
  // session's permission request is already known and must still be published.
  fixture.state.questionDelay.set('sess-yun', 6200);
  const page = await openConsole(DESKTOP);
  try {
    const started = Date.now();
    await page.waitForFunction(() => [...document.querySelectorAll('.minato-decision[data-kind="permission"]')]
      .some((row) => /Package the nightly build/.test(row.textContent)), undefined, { timeout: 4000 });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 4000, `a healthy session publishes on its own (${elapsed}ms)`);

    // The slow session spans more than one poll interval: the healthy row has to
    // survive those rounds instead of blinking out and never coming back.
    await page.waitForTimeout(6500);
    const rows = page.locator('.minato-decision[data-kind="permission"]');
    assert.equal(await rows.count(), 1);
    assert.match(await rows.first().textContent(), /Package the nightly build/);
  } finally {
    fixture.state.questionDelay.delete('sess-yun');
    await page.close();
  }
});

test('a confirmed decision frees the queue while another session still reads', async () => {
  // One session is slow to answer its run-question read, so any refresh spans it.
  // Once the server holds the first decision, the person must be able to submit
  // the next one immediately: the click may not be dropped while the refresh that
  // follows the first decision is still waiting for that session.
  // An earlier test answered the run question; a queue needs both decisions.
  const previousQuestion = fixture.state.question;
  fixture.state.question = true;
  fixture.state.questionDelay.set('sess-yun', 6200);
  const page = await openConsole(DESKTOP);
  try {
    const permission = page.locator('.minato-decision[data-kind="permission"]');
    await permission.waitFor();
    const question = page.locator('.minato-decision[data-kind="question"]');
    await question.waitFor();

    await permission.locator('button', { hasText: 'Approve for 30 minutes' }).click();
    const acted = await waitForAct();
    assert.ok(acted, 'the first decision reaches the server');

    // The row the server already accepted leaves at once. Waiting for the refresh
    // would mean waiting for the slowest Agent.
    await page.waitForFunction(
      () => document.querySelectorAll('.minato-decision[data-kind="permission"]').length === 0,
      undefined,
      { timeout: 1500 },
    );

    // The other decision is still on screen and still has to be submittable.
    await question.locator('button', { hasText: 'Ship it' }).click();
    const answer = await waitForCall('/answer', 3000);
    assert.ok(answer, 'the second decision is sent while the slow session still reads');
    assert.equal(answer.body.option_id, 'ship');
    assert.ok(answer.body.idempotency_key, 'the answer still carries its idempotency key');
  } finally {
    fixture.state.questionDelay.delete('sess-yun');
    fixture.state.question = previousQuestion;
    await page.close();
  }
});

test('ignoring an issue tells the workbench which occurrence it was', async () => {
  const page = await openConsole(DESKTOP);
  try {
    const rows = page.locator('.minato-issue');
    assert.equal(await rows.count(), 2);

    await rows.first().locator('button', { hasText: 'Ignore' }).click();
    const recorded = await waitForCall('/api/system/issues/dismiss');
    assert.ok(recorded, 'the workbench records the dismissal instead of only hiding it in this tab');
    assert.equal(recorded.body.code, 'gateway_lost_events');
    assert.equal(recorded.body.component, 'gateway');
    assert.deepEqual(recorded.body.agents, []);
    // The occurrence is named by the fingerprint the workbench handed out. The
    // page must not let the server derive one: a stale row would then silence
    // whatever the same code reports at click time.
    assert.equal(recorded.body.instance, 'issue-0d6b1c2f8a4e5d7b9c0a1e2f3d4b5c6a7e8f9d0b',
      'the click names the occurrence the page was showing');

    await page.waitForFunction(() => document.querySelectorAll('.minato-issue').length === 1);
  } finally {
    await page.close();
  }
});

test('a report naming many Agents is dismissed by the fingerprint it was given', async () => {
  // Sixteen names like the reviewer's: the identity used to run to 397
  // characters, which the response, the page's own list and the request each
  // clipped, so the fingerprinted occurrence could never be matched again.
  const agents = Array.from({ length: 16 }, (_, index) => `agent-${String(index).padStart(2, '0')}-long-name`);
  const first = 'issue-3f1c5a7e9b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a';
  const second = 'issue-9b7d5f3e1c2a4b6d8f0e9c7a5b3d1f2e4c6a8b0d';
  const report = (instance) => [{
    code: 'agent_startup_failed',
    component: 'agents',
    severity: 'warning',
    summary: 'Sixteen Agents failed to start after the upgrade.',
    affected_agents: agents,
    instance,
  }];
  fixture.state.issues = report(first);

  const page = await openConsole(DESKTOP);
  try {
    await page.waitForSelector('.minato-issue');
    assert.equal(await page.locator('.minato-issue').count(), 1);

    // Wait for the answer, not just for the request: reloading while the POST is
    // still in flight would abort it, and the page would take its own hide back.
    const answered = page.waitForResponse((response) => response.url().includes('/api/system/issues/dismiss'));
    await page.locator('.minato-issue').first().locator('button', { hasText: 'Ignore' }).click();
    assert.equal((await answered).status(), 200);
    const recorded = await waitForCall('/api/system/issues/dismiss');
    assert.ok(recorded, 'a report naming many Agents is dismissible');
    assert.equal(recorded.body.instance, first,
      'the page hands back the exact fingerprint it was given, not a clipped copy');
    await page.waitForFunction(() => document.querySelectorAll('.minato-issue').length === 0);

    // A refresh keeps it hidden: still the same occurrence.
    await page.reload();
    await page.waitForSelector('[data-minato-console="operations"]');
    await page.waitForFunction(() => document.querySelectorAll('.minato-issue').length === 0);

    // The Agents fail again: the workbench hands out a new fingerprint, so the
    // report is back on screen instead of being silenced by the old dismissal.
    await page.evaluate(async (issues) => {
      await fetch('/__set-issues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issues }),
      });
    }, report(second));
    await page.reload();
    await page.waitForSelector('.minato-issue');
    assert.equal(await page.locator('.minato-issue').count(), 1,
      'a later startup failure shows again');
  } finally {
    fixture.state.issues = null;
    await page.close();
  }
});

test('an occurrence that lapsed is dropped quietly instead of failing the click', async () => {
  const page = await openConsole(DESKTOP);
  try {
    await page.waitForSelector('.minato-issue');
    fixture.state.dismissStatus = 409;

    await page.locator('.minato-issue').first().locator('button', { hasText: 'Ignore' }).click();
    const recorded = await waitForCall('/api/system/issues/dismiss');
    assert.equal(recorded.body.instance, 'issue-0d6b1c2f8a4e5d7b9c0a1e2f3d4b5c6a7e8f9d0b',
      'the click still names the occurrence it pointed at');

    // The occurrence is over, so the row leaves; nothing was recorded, and the
    // workbench said so — which is not a failed click.
    await page.waitForFunction(() => document.querySelectorAll('.minato-issue').length === 1);
    const notices = await page.locator('.minato-console-notice').count();
    const notice = notices ? await page.locator('.minato-console-notice').textContent() : '';
    assert.ok(!/Could not ignore/.test(notice || ''),
      'a lapsed occurrence must not read as a failure to ignore');

    // Nothing was recorded, so the local hide must not outlive the occurrence
    // either: a key the workbench no longer honours could only hide a later
    // report of the same code.
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.minato-issue').length === 2);
  } finally {
    fixture.state.dismissStatus = 200;
    await page.close();
  }
});

test('an issue the workbench never recorded comes back with the reason', async () => {
  const page = await openConsole(DESKTOP);
  try {
    await page.waitForSelector('.minato-issue');
    fixture.state.dismissStatus = 503;

    await page.locator('.minato-issue').first().locator('button', { hasText: 'Ignore' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.minato-issue').length === 2);
    const notice = await page.locator('.minato-console-notice').textContent();
    assert.match(notice, /Could not ignore this issue/,
      'a dismissal the workbench did not record must not look like it worked');
  } finally {
    fixture.state.dismissStatus = 200;
    await page.close();
  }
});


test('announcements sit in their own full-width panel, clear of the issues panel', async () => {
  fixture.state.announcements = ['Bridge notice one', 'Bridge notice two'];
  fixture.state.issues = [];
  const page = await openConsole({ width: 1280, height: 800 });
  try {
    const announcements = page.locator('[data-minato-panel="announcements"]');
    await announcements.waitFor();
    assert.equal(await announcements.locator('h2').innerText(), 'Announcements');
    assert.equal(await announcements.locator('.minato-panel-count').innerText(), '2');
    assert.deepEqual(
      await announcements.locator('li').allInnerTexts(),
      ['Bridge notice one', 'Bridge notice two'],
    );

    const issues = page.locator('[data-minato-panel="issues"]');
    assert.equal(await issues.locator('.minato-announcement-list').count(), 0);
    assert.equal(await issues.locator('li').count(), 0);
    assert.equal(await issues.locator('.minato-panel-count').innerText(), '0');
    assert.match(await issues.innerText(), /No open issues\./);
    assert.doesNotMatch(await issues.innerText(), /Bridge notice/);

    const [top, bottom] = [await announcements.boundingBox(), await issues.boundingBox()];
    assert.ok(top.y + top.height <= bottom.y + 1, 'the announcements end before the issues begin');
    assert.ok(Math.abs(top.width - bottom.width) <= 1, 'both panels share the console row width');
    assert.ok(top.x + top.width <= 1281, 'the panel stays inside the viewport');
  } finally {
    fixture.state.announcements = [];
    fixture.state.issues = null;
    await page.close();
  }
});

test('a phone shows the announcements separately, in the console language', async () => {
  fixture.state.announcements = ['桥接公告'];
  fixture.state.issues = [];
  const page = await openConsole({ width: 390, height: 844 }, 'zh-CN');
  try {
    const announcements = page.locator('[data-minato-panel="announcements"]');
    await announcements.waitFor();
    assert.equal(await announcements.locator('h2').innerText(), '公告');
    assert.equal(await announcements.locator('.minato-panel-count').innerText(), '1');
    assert.equal(await announcements.locator('li').first().innerText(), '桥接公告');

    const issues = page.locator('[data-minato-panel="issues"]');
    assert.doesNotMatch(await issues.innerText(), /桥接公告/);

    const [top, bottom] = [await announcements.boundingBox(), await issues.boundingBox()];
    assert.ok(top.y + top.height <= bottom.y + 1);
    assert.ok(top.x >= 0 && top.x + top.width <= 391, 'the panel fits the phone width');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `no sideways scroll on a phone (overflow ${overflow}px)`);
  } finally {
    fixture.state.announcements = [];
    fixture.state.issues = null;
    await page.close();
  }
});

test('a console with no announcements renders no announcements panel at all', async () => {
  fixture.state.announcements = [];
  fixture.state.issues = [];
  const page = await openConsole({ width: 1280, height: 800 });
  try {
    assert.equal(await page.locator('[data-minato-panel="announcements"]').count(), 0);
    assert.equal(await page.locator('[data-minato-panel="issues"]').count(), 1);
  } finally {
    fixture.state.issues = null;
    await page.close();
  }
});
