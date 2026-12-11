// Narrow-sidebar regression for the Agent workzone list: the "Main" slot label
// is a fixed pill, so a long folder path used to squeeze the pill below its own
// text width and paint the label on top of the path. These checks measure the
// painted boxes of the real insights panel with the real design-system CSS.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import {
  createWorkzoneLayoutBrowserFixture,
  LONG_WORKZONE_PATH,
  SHORT_WORKZONE_PATH,
} from './helpers/workzoneLayoutBrowserFixture.mjs';

const NARROW_PANEL = 300;
const WIDE_PANEL = 520;

let browser;
let fixture;
before(async () => {
  fixture = await createWorkzoneLayoutBrowserFixture();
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
      left: round(rect.left), top: round(rect.top), right: round(rect.right), bottom: round(rect.bottom),
      width: round(rect.width), height: round(rect.height),
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
      scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
    };
  };
  const rows = [...document.querySelectorAll('.chat-insights-list.is-workzone li')].map((li) => {
    const pill = li.querySelector('.chat-insights-workzone-kind');
    const path = li.querySelector('.chat-insights-workzone-path');
    const pillBox = box(pill);
    const pathBox = box(path);
    const headingBox = box(pill.parentElement);
    return {
      isMain: li.classList.contains('is-main'),
      label: pill.textContent.trim(),
      path: path.textContent,
      pill: pillBox,
      heading: headingBox,
      pathBox,
      labelFitsHeading: pillBox.right <= headingBox.right + 0.5,
      row: box(li),
      overlapping: pillBox.right > pathBox.left + 0.5 && pillBox.left < pathBox.right - 0.5
        && pillBox.bottom > pathBox.top + 0.5 && pillBox.top < pathBox.bottom - 0.5,
      sameLine: Math.abs(pillBox.top - pathBox.top) <= 1,
    };
  });
  return { rows, panel: box(document.querySelector('.chat-insights')) };
};

const BUTTON_HITS = () => [...document.querySelectorAll('.chat-insights-list.is-workzone li.is-main .chat-insights-actions button')]
  .map((button) => {
    const rect = button.getBoundingClientRect();
    const painted = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      text: button.textContent.trim(),
      disabled: button.disabled,
      reachable: painted === button || button.contains(painted),
      insideRow: rect.bottom <= button.closest('li').getBoundingClientRect().bottom + 0.5,
      width: Math.round(rect.width), height: Math.round(rect.height),
    };
  });

async function openPanel({ width, scenario }) {
  fixture.setScenario(scenario);
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(fixture.base + '/?width=' + width);
  await page.waitForFunction(() => window.fixture?.ready === true);
  await page.waitForSelector('.chat-insights-workzone-path', { timeout: 15000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return { context, page, errors };
}

function assertRowReadable(row, expectation) {
  assert.ok(!row.overlapping,
    `the slot label must not paint on top of the path: ${JSON.stringify(row)}`);
  assert.ok(row.labelFitsHeading,
    `the label pill must stay inside its own box: ${JSON.stringify({ pill: row.pill, heading: row.heading })}`);
  assert.ok(row.pill.scrollWidth <= row.pill.clientWidth + 1,
    `the label text must fit its pill: ${JSON.stringify(row.pill)}`);
  assert.ok(row.pill.height <= 24, `the label stays on one line: ${JSON.stringify(row.pill)}`);
  assert.equal(row.path, expectation.path, 'the full path text is preserved');
  assert.ok(row.pathBox.scrollHeight <= row.pathBox.clientHeight + 1,
    `the path is not clipped vertically: ${JSON.stringify(row.pathBox)}`);
  assert.ok(row.pathBox.width > 0 && row.pathBox.height > 0, 'the path occupies its own painted box');
  assert.ok(row.pathBox.right <= row.row.right + 0.5,
    `the path stays inside its row: ${JSON.stringify({ path: row.pathBox, row: row.row })}`);
}

test('narrow panel: the long main path wraps instead of crushing the "Main" label', async (t) => {
  const { context, page, errors } = await openPanel({ width: NARROW_PANEL, scenario: 'long' });
  t.after(() => context.close());
  const { rows, panel } = await page.evaluate(READ_LAYOUT);

  assert.equal(rows.length, 2, 'the fixture paints the main slot and one secondary slot');
  const main = rows.find(row => row.isMain);
  assert.equal(main.label, '主工作区');
  assertRowReadable(main, { path: LONG_WORKZONE_PATH });
  assert.equal(main.sameLine, false, 'a path that cannot share the line moves to its own line');
  assert.ok(main.pathBox.height > 24, `the long path wraps onto several lines: ${JSON.stringify(main.pathBox)}`);
  for (const row of rows.filter(item => !item.isMain)) assertRowReadable(row, { path: SHORT_WORKZONE_PATH });
  assert.ok(panel.scrollWidth <= panel.clientWidth + 1,
    `the panel never scrolls sideways: ${JSON.stringify(panel)}`);
  assert.deepEqual(errors, []);
});

test('narrow panel: a short path keeps the label and the path on one line', async (t) => {
  const { context, page, errors } = await openPanel({ width: NARROW_PANEL, scenario: 'short' });
  t.after(() => context.close());
  const { rows } = await page.evaluate(READ_LAYOUT);
  const main = rows.find(row => row.isMain);
  assertRowReadable(main, { path: SHORT_WORKZONE_PATH });
  assert.equal(main.sameLine, true, 'short paths still share the line with their label');
  assert.ok(main.pathBox.left >= main.pill.right + 4,
    `the path starts after the label with its gap: ${JSON.stringify({ pill: main.pill, path: main.pathBox })}`);
  assert.deepEqual(errors, []);
});

test('wide panel: the long path is readable and never overlaps the label', async (t) => {
  const { context, page, errors } = await openPanel({ width: WIDE_PANEL, scenario: 'long' });
  t.after(() => context.close());
  const { rows } = await page.evaluate(READ_LAYOUT);
  const main = rows.find(row => row.isMain);
  assertRowReadable(main, { path: LONG_WORKZONE_PATH });
  assert.ok(main.pathBox.width > NARROW_PANEL,
    `the path gets more room in a wider panel: ${JSON.stringify(main.pathBox)}`);
  assert.deepEqual(errors, []);
});

test('narrow panel: edit and remove stay visible, reachable and open the editor', async (t) => {
  const { context, page, errors } = await openPanel({ width: NARROW_PANEL, scenario: 'long' });
  t.after(() => context.close());

  const buttons = await page.evaluate(BUTTON_HITS);
  assert.deepEqual(buttons.map(button => button.text), ['编辑', '移除']);
  for (const button of buttons) {
    assert.equal(button.disabled, false, `the ${button.text} action stays enabled`);
    assert.ok(button.reachable, `the ${button.text} action is not covered by another box: ${JSON.stringify(button)}`);
    assert.ok(button.insideRow, `the ${button.text} action stays inside its row: ${JSON.stringify(button)}`);
    assert.ok(button.width >= 24 && button.height >= 20, `the ${button.text} action keeps a clickable size: ${JSON.stringify(button)}`);
  }

  await page.locator('.chat-insights-list.is-workzone li.is-main .chat-insights-actions button').first().click();
  const dialog = page.locator('.insights-confirm-surface.is-workzone-management');
  await dialog.waitFor({ timeout: 10000 });
  assert.equal(await dialog.locator('h2').textContent(), '编辑工作区');
  assert.equal(await dialog.locator('.workzone-management-fields input').inputValue(), LONG_WORKZONE_PATH);

  await dialog.getByRole('button', { name: '取消' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  assert.deepEqual(errors, []);
});
