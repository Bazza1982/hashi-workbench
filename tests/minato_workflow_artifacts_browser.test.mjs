// A Workflow run detail is the operator's only view of what a run did. The
// artefact list is an optional side channel: when it fails, the run status,
// steps, approvals and runner result must still be readable. Measured in a real
// browser against the real renderer.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createWorkflowRunArtifactsBrowserFixture } from './helpers/workflowRunArtifactsBrowserFixture.mjs';

const RUN_ID = 'wr-00000000-0000-4000-8000-000000000001';
const NEXT_RUN_ID = 'wr-00000000-0000-4000-8000-000000000002';

let browser;
let fixture;
before(async () => {
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  fixture = await createWorkflowRunArtifactsBrowserFixture();
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function openInspection({ failArtifacts = false, holdArtifacts = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  if (holdArtifacts) {
    // Registered but never fulfilled: the artefact read is still in flight the
    // whole time the run detail is on screen.
    await page.route('**/api/workflow-runs/*/artifacts', () => {});
  }
  if (failArtifacts) {
    await page.route('**/api/workflow-runs/*/artifacts', (route) => route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ ok: false, error_code: 'artefacts_unavailable' }),
    }));
  }
  await page.goto(fixture.base);
  await page.locator('button', { hasText: 'Inspect' }).first().click();
  await page.waitForSelector('.minato-workflow-run-details');
  return page;
}

test('a failing artefact list still renders the exact run details', async () => {
  const page = await openInspection({ failArtifacts: true });
  try {
    const details = page.locator('.minato-workflow-run-details');
    const identity = await details.locator('.minato-workflow-run-identity').innerText();
    assert.match(identity, new RegExp(RUN_ID), 'the run identity is readable');
    assert.match(identity, /paused/, 'the run status is readable');

    const sections = await details.innerText();
    assert.match(sections, /draft/, 'the steps are readable');
    assert.match(sections, /owner-gate/, 'the pending approval is readable');
    assert.match(sections, /Exact runner result/, 'the runner result section is offered');
    assert.equal(await details.locator('.minato-workflow-run-result summary').count(), 1);

    const notice = details.locator('.minato-notice[role="alert"]');
    assert.equal(await notice.count(), 1, 'the operator is told the artefact list failed');
    assert.match(await notice.innerText(), /artefact list could not be read/i);
    assert.doesNotMatch(sections, /No artefacts were recorded/, 'a failed read is not an empty run');
    assert.equal(await page.locator('.minato-workflow-run-artifacts li').count(), 0);
  } finally {
    await page.close();
  }
});

test('a healthy artefact list still lists the artefacts', async () => {
  const page = await openInspection();
  try {
    const details = page.locator('.minato-workflow-run-details');
    assert.equal(await details.locator('.minato-notice[role="alert"]').count(), 0,
      'a working read raises no warning');
    assert.equal(await details.locator('.minato-workflow-run-artifacts li').count(), 1);
    assert.match(await details.locator('.minato-workflow-run-artifacts').innerText(), /register\.md/);
  } finally {
    await page.close();
  }
});

test('a pending artefact read never holds back the run detail', async () => {
  const page = await openInspection({ holdArtifacts: true });
  try {
    const details = page.locator('.minato-workflow-run-details');
    const identity = await details.locator('.minato-workflow-run-identity').innerText();
    assert.match(identity, new RegExp(RUN_ID), 'the run identity arrives on its own');
    assert.match(identity, /paused/, 'the run status arrives on its own');

    const sections = await details.innerText();
    assert.match(sections, /draft/, 'the steps arrive on their own');
    assert.match(sections, /owner-gate/, 'the pending approval arrives on its own');
    assert.match(sections, /Reading the artefact list/, 'the pending artefact read says so');
    assert.doesNotMatch(sections, /No artefacts were recorded/,
      'a pending read is not reported as an empty run');
    assert.equal(await details.locator('.minato-workflow-run-artifacts li').count(), 0);
  } finally {
    await page.close();
  }
});


async function waitUntil(condition, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(message);
}

test('a failed run detail cancels its hung artefact read, so the next run still opens', async () => {
  const failing = await createWorkflowRunArtifactsBrowserFixture({
    failDetails: [RUN_ID],
    hangArtifacts: [RUN_ID],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(failing.base);
    await page.locator('button', { hasText: 'Inspect' }).first().click();
    const alert = page.locator('.minato-notice[role="alert"]');
    await alert.waitFor();
    assert.match(await alert.innerText(), /could not be loaded/i, 'the failed run detail says so');

    const artefactRead = () => failing.requests.find(
      (record) => record.kind === 'artifacts' && record.runId === RUN_ID,
    );
    await waitUntil(() => artefactRead(), 5000, 'the artefact read starts alongside the run detail');
    await waitUntil(() => artefactRead().closedAt, 3000,
      'a failed run detail cancels the artefact read instead of leaving it in flight');

    // The operator closes the failed panel, then opens the next run.
    await page.locator('button', { hasText: 'Hide details' }).first().click();
    assert.equal(await alert.count(), 0, 'closing the failed panel clears the failure');
    await page.locator('button', { hasText: 'Inspect' }).nth(1).click();
    await page.waitForSelector('.minato-workflow-run-details');
    const identity = await page.locator('.minato-workflow-run-identity').innerText();
    assert.match(identity, new RegExp(NEXT_RUN_ID), 'the next run opens its own detail');
    assert.equal(await page.locator('.minato-workflow-run-artifacts li').count(), 1,
      'the next run reads its own artefact list');
  } finally {
    await page.close();
    await failing.close();
  }
});