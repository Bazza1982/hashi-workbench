// The create-agent "other allowed backends" chips: the default backend is always
// checked and locked, extras toggle, and switching the default moves the lock.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import express from 'express';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const RESOLVE_DIR = fileURLToPath(new URL('./fixtures/', import.meta.url));

const ENTRY = `
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import AllowedBackendsField from '../../src/features/agent-registry/AllowedBackendsField.jsx';

const TEXT = {
  allowedBackends: 'Other allowed backends',
  allowedBackendsHint: 'Selecting a backend opens every available model behind it to this agent.',
  allowedBackendsDefault: 'Default',
};

function Harness() {
  const [backend, setBackend] = useState('her-v3');
  const [extras, setExtras] = useState([]);
  window.__state = () => ({ backend, extras });
  return (
    <div>
      <select
        data-default-backend
        value={backend}
        onChange={(event) => setBackend(event.target.value)}
      >
        <option value="her-v3">her-v3</option>
        <option value="codex-cli">codex-cli</option>
      </select>
      <AllowedBackendsField
        backends={['her-v3', 'codex-cli', 'deepseek-api']}
        defaultBackend={backend}
        selected={extras}
        text={TEXT}
        onChange={setExtras}
      />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Harness />);
`;

async function startFixture() {
  const built = await build({
    stdin: { contents: ENTRY, resolveDir: RESOLVE_DIR, loader: 'jsx', sourcefile: 'allowedBackends.jsx' },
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
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

let fixture;
let browser;

before(async () => {
  fixture = await startFixture();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await fixture?.close();
});

async function openPage() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await page.goto(fixture.base);
  await page.waitForSelector('[data-allowed-backends]');
  return page;
}

test('the default backend is checked and locked while extras toggle', async () => {
  const page = await openPage();
  const defaultValue = page.locator('[data-backend-choice="her-v3"]');
  assert.equal(await defaultValue.getAttribute('data-backend-default'), 'true');
  assert.equal(await defaultValue.locator('input').isChecked(), true);
  assert.equal(await defaultValue.locator('input').isDisabled(), true);

  const extra = page.locator('[data-backend-choice="codex-cli"]');
  assert.equal(await extra.locator('input').isChecked(), false);
  await extra.click();
  assert.deepEqual(await page.evaluate(() => window.__state()), { backend: 'her-v3', extras: ['codex-cli'] });
  await extra.click();
  assert.deepEqual(await page.evaluate(() => window.__state()), { backend: 'her-v3', extras: [] });
  await page.close();
});

test('switching the default backend moves the lock and keeps it checked', async () => {
  const page = await openPage();
  await page.locator('[data-backend-choice="deepseek-api"]').click();
  await page.locator('[data-default-backend]').selectOption('codex-cli');
  const newDefault = page.locator('[data-backend-choice="codex-cli"]');
  assert.equal(await newDefault.getAttribute('data-backend-default'), 'true');
  assert.equal(await newDefault.locator('input').isChecked(), true);
  assert.equal(await newDefault.locator('input').isDisabled(), true);
  const previous = page.locator('[data-backend-choice="her-v3"]');
  assert.equal(await previous.getAttribute('data-backend-default'), 'false');
  assert.equal(await previous.locator('input').isChecked(), false);
  assert.equal(await previous.locator('input').isDisabled(), false);
  assert.deepEqual(await page.evaluate(() => window.__state()), {
    backend: 'codex-cli',
    extras: ['deepseek-api'],
  });
  await page.close();
});

test('the chips and the hint fit a phone without sideways scrolling', async () => {
  const page = await openPage();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `no horizontal overflow, got ${overflow}`);
  const hint = await page.locator('[data-allowed-backends] p').innerText();
  assert.match(hint, /opens every available model/);
  await page.close();
});
