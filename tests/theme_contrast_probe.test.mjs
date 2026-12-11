// The multi-theme audit is only evidence if the probe can see the two shapes it
// used to walk past: a label painted beside an icon (the button has an element
// child, so a leaf-only walk skips it) and a surface painted with color-mix(),
// which Chromium computes as `color(srgb ...)` rather than `rgb()`.
//
// Both samples below are genuinely white-on-white. A probe that reads the
// element's *own* background sees 1:1; a probe that misses either shape measures
// the dark stage behind it and reports ~18:1, which is exactly the false pass
// the review reproduced with its own samples.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import { surfaceContrast } from './helpers/contrastProbe.mjs';

const PAGE = `<!doctype html><meta charset="utf-8">
<style>
  html, body { margin: 0; background: #ffffff; }
  .app { display: flex; width: 100%; height: 100vh; flex-direction: column; gap: 8px; padding: 12px; }
  .stage { background: #101418; padding: 16px; display: flex; flex-direction: column; gap: 8px; }
  .mixed { background: color-mix(in srgb, #ffffff 100%, transparent); color: #ffffff; border: 0; padding: 8px; }
  .icon-text { display: inline-flex; align-items: center; gap: 6px; border: 0; padding: 8px;
    background: color-mix(in srgb, #ffffff 100%, transparent); color: #ffffff; }
  .readable { background: #101418; color: #f2f4f8; border: 0; padding: 8px; }
</style>
<div class="app theme-dark">
  <div class="stage">
    <button class="mixed" type="button">mixed surface label</button>
    <button class="icon-text" type="button"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <rect width="12" height="12" fill="currentColor"></rect></svg>HASHI4</button>
    <button class="readable" type="button">readable label</button>
  </div>
</div>`;

let browser;
let server;
let base;
before(async () => {
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await browser?.close();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
});

test('the probe sees white-on-white beside an icon and on a color-mix surface', async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  try {
    await page.goto(base);
    const state = await page.evaluate(surfaceContrast, 4.5);
    assert.ok(!state.error, state.error);
    const byText = Object.fromEntries(state.failures.map((row) => [row.text, row]));
    assert.ok(byText['mixed surface label'],
      `a color-mix() surface must be measured, not skipped: ${JSON.stringify(state.failures)}`);
    assert.equal(byText['mixed surface label'].ratio, 1);
    assert.equal(byText['mixed surface label'].background, 'rgb(255, 255, 255)');
    assert.ok(byText.HASHI4,
      `a label painted beside an icon must be measured, not skipped: ${JSON.stringify(state.failures)}`);
    assert.equal(byText.HASHI4.ratio, 1);
    assert.equal(state.failures.length, 2, `only the two white-on-white labels are defects: ${JSON.stringify(state.failures)}`);
  } finally {
    await page.close();
  }
});
