import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createDiagnosticsChipFixture } from './helpers/diagnosticsChipBrowserFixture.mjs';

const exportBody = {
  format: 'hashi.pcm.openai-compatible', version: '1.0',
  source: { redactions: 1, omissions: ['wiki/old draft.md · unavailable in the source'] },
  messages: [{ role: 'user', content: 'Prefer concise release notes.\nKeep review checklists in Memory+.' }],
};
const plan = {
  ok: true, target: 'atlas', revision: 'reviewed-revision', plan_token: 'reviewed-plan',
  counts: { add: 1, duplicate: 1, conflict: 0, blocked: 1 },
  items: [
    { index: 0, action: 'add', title: 'Project preferences' },
    { index: 1, action: 'duplicate', reason: 'already_in_memory' },
    { index: 2, action: 'blocked', reason: 'external_instructions_not_applied' },
  ],
  additions: [{ index: 0, text: 'Keep release notes short.' }],
  origin_notes: ['Merged two archive entries.'],
};
let browser, server;
before(async () => {
  browser = await chromium.launch();
  server = await createDiagnosticsChipFixture({
    entryPoint: fileURLToPath(new URL('./fixtures/memoryPortabilityBrowser.jsx', import.meta.url)),
  });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function settings(t, mobile, respond) {
  const context = await browser.newContext(mobile
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const requests = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: value => { window.fixtureClipboard = value; return Promise.resolve(); } },
    });
  });
  await page.route('**/api/agents/*/pcm/exchange/**', route => {
    const request = route.request();
    const details = {
      url: new URL(request.url()), headers: request.headers(),
      body: request.method() === 'POST' ? request.postDataJSON() : null,
    };
    requests.push(details);
    return respond(route, details);
  });
  await page.goto(server.base + (mobile ? '/?mobile=1' : '/'));
  await page.getByTestId(mobile ? 'control-panel-menu-system' : 'control-panel-system-entry').click();
  const panel = page.getByRole('region', { name: 'Memory Portability' });
  await expect(panel).toBeVisible();
  return { page, panel, requests, errors };
}

async function checkViewport(page, panel, expected) {
  assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), expected);
  const bounds = await panel.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right, innerWidth, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
  });
  assert.ok(bounds.left >= -1 && bounds.right <= bounds.innerWidth + 1, JSON.stringify(bounds));
  assert.ok(bounds.scrollWidth <= bounds.clientWidth + 1, JSON.stringify(bounds));
}

async function capture(page, anchor, name, block = 'nearest') {
  if (!process.env.WB_PCM_SCREENSHOTS) return;
  await anchor.evaluate((element, alignment) => element.scrollIntoView({ block: alignment }), block);
  await page.screenshot({ path: join(process.env.WB_PCM_SCREENSHOTS, name), animations: 'disabled', scale: 'css' });
}

test('desktop Settings previews, downloads and copies the same explicitly scoped export', async t => {
  const raw = JSON.stringify(exportBody, null, 2) + '\n';
  const { page, panel, requests, errors } = await settings(t, false, route =>
    route.fulfill({ contentType: 'application/json', body: raw }));
  await panel.getByRole('button', { name: 'Export Memory' }).click();
  await panel.getByRole('button', { name: 'Preview export' }).click();
  await expect(panel.getByRole('heading', { name: 'Export preview' })).toBeVisible();
  assert.equal(requests[0].url.searchParams.get('download'), '1');
  assert.deepEqual(requests[0].url.searchParams.getAll('include'), ['memory', 'memory_plus']);
  await expect(panel.getByText('Redactions')).toBeVisible();
  await expect(panel.getByText('wiki/old draft.md', { exact: false })).toBeVisible();

  await panel.getByText('Advanced export scope').click();
  await expect(panel.getByText('HCC is a temporary context cache', { exact: false })).toBeVisible();
  await panel.getByLabel('Include Agent persona').check();
  await expect(panel.getByRole('button', { name: 'Download JSON' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Preview export' }).click();
  await expect(panel.getByRole('button', { name: 'Download JSON' })).toBeVisible();
  assert.deepEqual(requests[1].url.searchParams.getAll('include'), ['memory', 'memory_plus', 'persona']);
  await panel.getByText('Advanced export scope').click();
  await panel.getByText('Review export text').click();
  await checkViewport(page, panel, [1280, 900]);
  await capture(page, panel.getByRole('heading', { name: 'Memory Portability' }), 'pcm-settings-desktop-1280x900.png', 'start');
  await panel.getByRole('button', { name: 'Copy as Text' }).click();
  await expect(panel.getByText('Copied to clipboard.')).toBeVisible();
  assert.equal(await page.evaluate(() => window.fixtureClipboard), exportBody.messages[0].content);
  const [download] = await Promise.all([
    page.waitForEvent('download'), panel.getByRole('button', { name: 'Download JSON' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'hashi-pcm-export.json');
  assert.equal(await readFile(await download.path(), 'utf8'), raw);
  assert.equal(requests.length, 2, 'copy and download use the reviewed snapshot');
  assert.deepEqual(errors, []);
});

test('mobile Settings previews paste, fences target and input, and reports applied and skipped counts', async t => {
  const { page, panel, requests, errors } = await settings(t, true, (route, detail) => {
    if (detail.url.pathname.endsWith('/preview')) return route.fulfill({
      json: { ...plan, target: detail.url.pathname.split('/')[3] },
    });
    return route.fulfill({ json: { ok: true, applied: 1, duplicates: 1, blocked: 1, revision: 'after-import' } });
  });
  await expect(panel.getByText('HASHI Lab')).toBeVisible();
  await panel.getByLabel('Or paste memory text').fill('Keep release notes short.');
  await expect(panel.getByRole('button', { name: 'Confirm import' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Preview import' }).click();
  await expect(panel.getByRole('button', { name: 'Confirm import' })).toBeVisible();
  await expect(panel.getByText('Atlas · HASHI Lab')).toBeVisible();
  assert.deepEqual(requests[0].body, { content: 'Keep release notes short.' });
  assert.equal(requests[0].headers['x-workbench-connection-id'], 'lab');
  assert.match(requests[0].headers['x-workbench-connection-scope'], /^[a-f0-9]+$/);
  await checkViewport(page, panel, [390, 844]);
  await capture(page, panel.getByRole('button', { name: 'Confirm import' }), 'pcm-settings-mobile-390x844.png');
  await panel.getByLabel('Or paste memory text').fill('Different pending text');
  await expect(panel.getByRole('button', { name: 'Confirm import' })).toHaveCount(0);
  await panel.getByLabel('Target Agent').selectOption('rio');
  await expect(panel.getByLabel('Or paste memory text')).toHaveValue('');
  await panel.getByLabel('Or paste memory text').fill('Other workspace context');
  await panel.getByRole('button', { name: 'Preview import' }).click();
  await expect(panel.getByRole('button', { name: 'Confirm import' })).toBeVisible();
  await panel.getByRole('button', { name: 'Confirm import' }).click();
  await expect(panel.getByRole('heading', { name: 'Import result' })).toBeVisible();
  const result = panel.getByRole('status').filter({ hasText: 'Import result' });
  await expect(result.getByText('Imported', { exact: true })).toBeVisible();
  await expect(result.getByText('Duplicates', { exact: true })).toBeVisible();
  await expect(result.getByText('Blocked', { exact: true })).toBeVisible();
  await panel.getByText('Review details').click();
  await expect(panel.getByText('Project preferences')).toBeVisible();
  await expect(panel.getByText('Already in memory')).toBeVisible();
  assert.match(requests[2].url.pathname, /\/agents\/rio\/pcm\/exchange\/import$/);
  assert.deepEqual(requests[2].body, {
    content: 'Other workspace context', expected_revision: 'reviewed-revision', plan_token: 'reviewed-plan',
  });
  assert.equal(requests.filter(item => item.url.pathname.endsWith('/import')).length, 1);
  assert.deepEqual(errors, []);
});

test('Settings carries file bytes and reports stale preview and 413 without a completion receipt', async t => {
  let refusal = 413;
  const { panel, requests, errors } = await settings(t, false, (route, detail) => {
    if (detail.url.pathname.endsWith('/preview')) return route.fulfill({ json: plan });
    return route.fulfill({ status: refusal, json: { ok: false, error_code: refusal === 413 ? 'pcm_too_large' : 'pcm_conflict' } });
  });
  const archive = Buffer.from('UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', 'base64');
  await panel.locator('input[type=file]').setInputFiles({
    name: 'conversations.zip', mimeType: 'application/zip', buffer: archive,
  });
  await panel.getByRole('button', { name: 'Preview import' }).click();
  await expect(panel.getByRole('button', { name: 'Confirm import' })).toBeVisible();
  assert.deepEqual(requests[0].body, { filename: 'conversations.zip', data_base64: archive.toString('base64') });
  await panel.getByRole('button', { name: 'Confirm import' }).click();
  await expect(panel.getByRole('alert')).toContainText('too large');
  await expect(panel.getByRole('heading', { name: 'Import result' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Confirm import' })).toHaveCount(0);
  refusal = 409;
  await panel.getByRole('button', { name: 'Preview import' }).click();
  await expect(panel.getByRole('button', { name: 'Confirm import' })).toBeVisible();
  await panel.getByRole('button', { name: 'Confirm import' }).click();
  await expect(panel.getByRole('alert')).toContainText('Preview again');
  await expect(panel.getByRole('heading', { name: 'Import result' })).toHaveCount(0);
  assert.deepEqual(errors, []);
});


test('Settings accepts a Markdown file and previews its unchanged bytes', async t => {
  const { panel, requests, errors } = await settings(t, false, route => route.fulfill({ json: plan }));
  await expect(panel.getByText('Bring your memory. Take it with you.', { exact: true })).toBeVisible();
  const picker = panel.locator('input[type=file]');
  await expect(picker).toHaveAttribute('accept', '.json,.zip,.md,.txt');
  const bytes = Buffer.from('# Project notes\n\n- Review on Tuesday.\n', 'utf8');
  await picker.setInputFiles({ name: 'project.md', mimeType: 'text/markdown', buffer: bytes });
  await panel.getByRole('button', { name: 'Preview import' }).click();
  await expect(panel.getByRole('heading', { name: 'Import preview' })).toBeVisible();
  assert.deepEqual(requests.map(request => request.body), [
    { filename: 'project.md', data_base64: bytes.toString('base64') },
  ]);
  assert.deepEqual(errors, []);
});
