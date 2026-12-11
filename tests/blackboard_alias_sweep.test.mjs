import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';

import { chromium } from '@playwright/test';

import { createBlackboardBrowserFixture } from './helpers/blackboardBrowserFixture.mjs';

// Card 83afa12b (round 3 review): the phone entry hands BlackboardMode the
// Workbench *connection* name ("build-host"), while the boards of that
// connection report the HASHI instance behind it ("inst-a"). A sweep that
// compares the two by string refuses every row, so nothing is deleted and the
// boards stay on the server. This drives the real component and the real client
// with the connection name the entry passes, against a proxy-shaped stub.
let fixture;
let browser;

before(async () => {
  fixture = await createBlackboardBrowserFixture();
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  await fixture.close();
});

test('390x844: the sweep is pinned to the verified instance, never the connection alias', async (t) => {
  fixture.resetBoards();
  fixture.seedBoards(2, 'inst-a');
  fixture.alias('build-host', 'inst-a');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  t.after(() => fixture.resetBoards());

  await page.goto(`${fixture.base}/blackboard?instance=build-host`);
  await page.waitForSelector('.blackboard-history li a', { timeout: 20000 });
  assert.equal(
    await page.locator('.blackboard-history li a').count(),
    2,
    'the connection shows the boards of the instance behind it'
  );

  const before = fixture.deletes.length;
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('[data-blackboard-action="erase-all"]');
  await page.waitForSelector('[data-blackboard-welcome="true"]', { timeout: 20000 });

  assert.equal(fixture.deletes.length - before, 2, 'one confirm clears every board of the connection');
  assert.equal(fixture.boardsRemaining('inst-a'), 0, 'the server holds no board of that instance afterwards');
  const asked = fixture.deletesByInstance.slice(-2).map((entry) => entry.instance);
  assert.deepEqual(
    asked,
    ['inst-a', 'inst-a'],
    `every delete names the verified instance, got ${JSON.stringify(asked)}`
  );
  assert.equal(
    await page.locator('[data-blackboard-history-state="failed"]').count(),
    0,
    'a confirmed sweep must not end on the erase failure notice'
  );
});
