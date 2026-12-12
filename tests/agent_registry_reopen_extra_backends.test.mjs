// A finished create-agent form must not hand its extra backends to the next
// Agent: opening the form again starts from the default backend only.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import express from 'express';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const RESOLVE_DIR = fileURLToPath(new URL('./fixtures/', import.meta.url));

const ENTRY = `
import { createRoot } from 'react-dom/client';
import AgentRegistry from '../../src/features/agent-registry/AgentRegistry.jsx';

const CATALOGUE = {
  'her-v3': { available: true, models: ['her-v3-1'], efforts: ['medium'], creation: { mode: 'model', models: ['her-v3-1'] } },
  'codex-cli': { available: true, models: ['gpt-5'], efforts: ['medium'], creation: { mode: 'model', models: ['gpt-5'] } },
  'deepseek-api': { available: true, models: ['deepseek-chat'], efforts: ['medium'], creation: { mode: 'model', models: ['deepseek-chat'] } },
};

createRoot(document.getElementById('root')).render(
  <AgentRegistry
    agents={[]}
    agentLifecycle={new Map()}
    backendCatalogue={CATALOGUE}
    selected={[]}
    language="en"
    ui={{}}
  />,
);
`;

let server;
let browser;
let base = '';

before(async () => {
  const built = await build({
    stdin: { contents: ENTRY, resolveDir: RESOLVE_DIR, loader: 'jsx', sourcefile: 'reopenFixture.jsx' },
    bundle: true,
    write: false,
    jsx: 'automatic',
    outdir: 'fixture-build',
    entryNames: 'bundle',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.BASE_URL': '"/"' },
  });
  const bundle = built.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const app = express();
  app.get('/bundle.js', (req, res) => res.type('text/javascript').send(bundle));
  app.get('/', (req, res) => res.type('text/html').send(
    '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '</head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>',
  ));
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
});

async function openPage() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/api/capabilities', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await page.route('**/api/agents', (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"agents":[]}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"agent":{"id":"agent-new"}}' });
  });
  await page.route('**/api/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  return page;
}

async function openCreateForm(page) {
  await page.locator('.agent-registry-add').click();
  await page.locator('.agent-create-dialog').waitFor({ state: 'visible' });
}

test('a reopened create form starts from the default backend, not the last selection', async () => {
  const page = await openPage();
  await page.goto(base);
  await openCreateForm(page);

  for (const backend of ['codex-cli', 'deepseek-api']) {
    const chip = page.locator(`[data-backend-choice="${backend}"] input`);
    await chip.check();
    assert.equal(await chip.isChecked(), true, `${backend} should be checked before creating`);
  }

  await page.locator('.agent-create-dialog input[type="text"]').first().fill('scratch-agent');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.locator('.agent-create-dialog').waitFor({ state: 'hidden' });

  await openCreateForm(page);
  for (const backend of ['codex-cli', 'deepseek-api']) {
    assert.equal(
      await page.locator(`[data-backend-choice="${backend}"] input`).isChecked(),
      false,
      `${backend} must not carry over into the next Agent`,
    );
  }
  const locked = page.locator('[data-backend-default="true"] input');
  assert.equal(await locked.isChecked(), true, 'the default backend stays checked');
  assert.equal(await locked.isDisabled(), true, 'the default backend stays locked');
  await page.close();
});
