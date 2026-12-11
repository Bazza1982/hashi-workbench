// Every setting must be editable at every entry point, and a page that is only
// showing a cached view must say so instead of silently greying everything out.
//
// Measured in a real Chromium against the real System Settings panel, served
// from one process bound to all interfaces so the same page can be opened as
// the loopback page and as the LAN page. (A Cloudflare tunnel origin cannot be
// produced on this machine; the tunnel-only gate â€” the diagnostics switch
// needing a verified Access identity â€” is the same switch the LAN case proves.)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let fixture;
let browser;

function lanAddress() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && /^192\.168\.|^10\./.test(entry.address)) {
        return entry.address;
      }
    }
  }
  return '';
}

before(async () => {
  const built = await build({
    entryPoints: [path.join(repo, 'tests/fixtures/settingsEditableBrowser.jsx')],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: { '.css': 'text', '.png': 'dataurl', '.jpg': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.BASE_URL': '"/"' },
  });
  const bundle = built.outputFiles.find(file => file.path.endsWith('.js')).text;
  const app = express();
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  // The embedded group-source panel asks the roster API; answer so the panel
  // reaches its rendered state instead of waiting on a dead endpoint.
  app.use('/api', (_req, res) => res.json({
    ok: true, source: 'workbench', revision: 1, can_manage: false,
    groups: [], layout: { groups: [] }, connections: [],
  }));
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8">'
    + '<div id="root"></div><script type="module" src="/bundle.js"></script>'));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '0.0.0.0', () => resolve(listener));
  });
  fixture = {
    port: server.address().port,
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
  browser = await chromium.launch(
    process.env.WB_BROWSER_EXECUTABLE ? { executablePath: process.env.WB_BROWSER_EXECUTABLE } : {},
  );
});

after(async () => {
  await browser?.close();
  await fixture?.close();
});

const MATRIX = () => {
  const byId = (id) => document.getElementById(id);
  const clear = [...document.querySelectorAll('button')]
    .find((button) => /^(Clear|æ¸…é™¤)$/u.test((button.textContent || '').trim()));
  const disabled = (el) => (el ? el.disabled === true : null);
  return {
    pageErrors: window.fixture.pageErrors || [],
    notice: Boolean(document.querySelector('.system-settings-readonly-notice')),
    refreshMode: disabled(byId('settings-panel-refresh-mode')),
    tokenInput: disabled(byId('system-settings-shared-token-input')),
    tokenClear: disabled(clear),
    adminTokenInput: disabled(byId('system-settings-admin-token-input')),
    adminTokenClear: disabled((() => {
      const block = byId('system-settings-admin-token-input')?.closest('.system-settings-shared-token');
      return [...(block?.querySelectorAll('button') || [])]
        .find((button) => /^(Clear|æ¸…é™¤)$/u.test((button.textContent || '').trim()));
    })()),
    retryCount: document.querySelectorAll('.system-settings-block-retry').length,
    blockError: (document.querySelector('.system-settings-block-error')?.textContent || '').trim().slice(0, 200),
    desktopSwitch: disabled(document.querySelector('.system-settings-desktop-field input[role="switch"]')),
    diagSwitch: disabled([...document.querySelectorAll('input[role="switch"]')][1]),
    autoUpdateStart: disabled(byId('system-settings-auto-start')),
    diagLoginForm: Boolean(document.querySelector('.system-settings-diag-login')),
    text: (document.querySelector('.system-settings-panel')?.textContent || '').slice(0, 600),
  };
};

async function open(base, mode) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`${base}/?mode=${mode}`);
  await page.waitForFunction(() => window.fixture?.ready === true);
  await page.evaluate((list) => { window.fixture.pageErrors = list; }, errors);
  const matrix = await page.evaluate(MATRIX);
  return { context, page, matrix: { ...matrix, errors } };
}

test('the loopback page can edit every setting and never throws', async () => {
  const { context, matrix } = await open(`http://127.0.0.1:${fixture.port}`, 'loopback');
  try {
    assert.deepEqual(matrix.errors, [], 'the panel renders without a runtime error');
    assert.equal(matrix.notice, false);
    for (const [name, value] of Object.entries({
      refreshMode: matrix.refreshMode,
      tokenInput: matrix.tokenInput,
      tokenClear: matrix.tokenClear,
      adminTokenInput: matrix.adminTokenInput,
      adminTokenClear: matrix.adminTokenClear,
      desktopSwitch: matrix.desktopSwitch,
      diagSwitch: matrix.diagSwitch,
      autoUpdateStart: matrix.autoUpdateStart,
    })) {
      assert.equal(value, false, `${name} is editable on the loopback page`);
    }
  } finally {
    await context.close();
  }
});

test('the LAN page keeps every Workbench-local setting editable', async () => {
  const lan = lanAddress();
  assert.ok(lan, 'a LAN address exists to open the page from');
  const { context, matrix } = await open(`http://${lan}:${fixture.port}`, 'lan');
  try {
    assert.deepEqual(matrix.errors, []);
    for (const [name, value] of Object.entries({
      refreshMode: matrix.refreshMode,
      tokenInput: matrix.tokenInput,
      tokenClear: matrix.tokenClear,
      adminTokenInput: matrix.adminTokenInput,
      adminTokenClear: matrix.adminTokenClear,
      desktopSwitch: matrix.desktopSwitch,
      autoUpdateStart: matrix.autoUpdateStart,
    })) {
      assert.equal(value, false, `${name} is editable on the LAN page`);
    }
    // The diagnostics switch belongs to the page on every entry: it is editable
    // here too, and no sign-in form stands in front of it.
    assert.equal(matrix.diagSwitch, false, 'the LAN page can flip the switch');
    assert.equal(matrix.diagLoginForm, false, 'the LAN page needs no sign-in for the switch');
  } finally {
    await context.close();
  }
});

test('a cached (offline or signed-out) view says why and still saves', async () => {
  const { context, matrix } = await open(`http://127.0.0.1:${fixture.port}`, 'offline');
  try {
    assert.deepEqual(matrix.errors, []);
    assert.equal(matrix.notice, true, 'the reason is shown instead of a silent grey page');
    assert.match(matrix.text, /cached view/u);
    assert.equal(matrix.tokenInput, false);
    assert.equal(matrix.refreshMode, false);
    assert.equal(matrix.autoUpdateStart, false);
  } finally {
    await context.close();
  }
});

// --- both token rows are editable and reachable on every entry --------------

const TOKEN = 'A1b2C3d4E5f6G7h8J9k0L1m2N3p4Q5r6S7t8U9v0W1x2Y3z4';

async function typingMatrix(page) {
  return page.evaluate((token) => {
    const setValue = (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    const save = (input) => {
      const block = input?.closest('.system-settings-shared-token');
      return [...(block?.querySelectorAll('button') || [])]
        .find((button) => /^(Save and verify|Save|ä¿å­˜å¹¶éªŒè¯|ä¿å­˜)$/u.test((button.textContent || '').trim()));
    };
    const shared = document.getElementById('system-settings-shared-token-input');
    const admin = document.getElementById('system-settings-admin-token-input');
    setValue(shared, token);
    setValue(admin, token);
    return {
      sharedEditable: shared.disabled === false,
      adminEditable: admin.disabled === false,
      sharedSaveEnabled: save(shared)?.disabled === false,
      adminSaveEnabled: save(admin)?.disabled === false,
    };
  }, TOKEN);
}

for (const entry of ['loopback', 'lan']) {
  test(`both token rows accept input and reach Save on the ${entry} page`, async () => {
    const base = entry === 'loopback' ? `http://127.0.0.1:${fixture.port}` : `http://${lanAddress()}:${fixture.port}`;
    if (entry === 'lan' && !lanAddress()) return; // no non-loopback interface on this host
    const { context, page } = await open(base, entry);
    try {
      const typed = await typingMatrix(page);
      assert.deepEqual(typed, {
        sharedEditable: true, adminEditable: true, sharedSaveEnabled: true, adminSaveEnabled: true,
      }, `${entry}: both credentials can be edited and saved`);
    } finally {
      await context.close();
    }
  });
}

test('a read that never answered offers a retry in both blocks instead of greying them out', async () => {
  const { context, page, matrix } = await open(`http://127.0.0.1:${fixture.port}`, 'readfailed');
  const fullText = await page.evaluate(() => document.querySelector('.system-settings-panel')?.textContent || '');
  try {
    assert.deepEqual(matrix.errors, []);
    assert.equal(matrix.retryCount, 2, 'Shared Token and Instance admin token each offer a retry');
    assert.match(matrix.blockError, /did not answer in time/u);
    assert.equal(matrix.tokenInput, false, 'the Shared Token field is not disabled by the failed read');
    assert.doesNotMatch(fullText, /No HASHI connection is configured yet/u,
      'a failed read is not reported as "nothing is configured"');
    assert.equal((fullText.match(/did not answer in time/gu) || []).length, 2, 'both blocks say the read timed out, in their own block');
  } finally {
    await context.close();
  }
});
