// The create-agent dialog as a reviewer sees it: the default backend is locked
// and checked, two extras are chosen, and the real design-system stylesheets are
// loaded so the picture is the shipped surface rather than a bare DOM tree.
//
// Set SCREENSHOT_DIR to also write the two reviewer screenshots (desktop 1440x900
// and phone 390x844). They are evidence only and never committed.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import express from 'express';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHOT_DIR = process.env.SCREENSHOT_DIR || '';

const ENTRY = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import AllowedBackendsField from './src/features/agent-registry/AllowedBackendsField.jsx';

const TEXT = {
  allowedBackends: '其它允许后端',
  allowedBackendsHint: '选中后端后，该后端下所有可用模型均对该智能体开放。',
  allowedBackendsDefault: '默认',
};

function Dialog() {
  const [extras, setExtras] = useState(['codex-cli', 'deepseek-api']);
  window.__state = () => ({ backend: 'her-v3', extras });
  return (
    <div
      className="agent-create-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="agent-create-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(8, 12, 10, 0.45)',
        padding: '16px',
      }}
    >
      <div
        data-dialog-surface
        style={{
          background: 'var(--ui-surface, #ffffff)',
          color: 'var(--ui-text, #111111)',
          borderRadius: '12px',
          padding: '20px',
          maxWidth: '480px',
          width: '100%',
          maxHeight: 'min(85vh, 640px)',
          overflowY: 'auto',
        }}
      >
        <h3 id="agent-create-title" style={{ marginTop: 0 }}>创建智能体</h3>
        <label className="agent-create-field" style={{ display: 'block', marginBottom: '10px' }}>
          名称
          <input defaultValue="素材小助手" style={{ display: 'block', width: '100%', marginTop: '4px' }} />
        </label>
        <label className="agent-create-field" style={{ display: 'block', marginBottom: '10px' }}>
          后端
          <select data-default-backend defaultValue="her-v3" style={{ display: 'block', width: '100%', marginTop: '4px' }}>
            <option value="her-v3">her-v3</option>
            <option value="codex-cli">codex-cli</option>
            <option value="deepseek-api">deepseek-api</option>
          </select>
        </label>
        <AllowedBackendsField
          backends={['her-v3', 'codex-cli', 'deepseek-api']}
          defaultBackend="her-v3"
          selected={extras}
          text={TEXT}
          onChange={setExtras}
        />
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '14px' }}>
          <button type="button">取消</button>
          <button type="button" data-submit>创建</button>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Dialog />);
`;

const PAGE = [
  '<!doctype html><html><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<link rel="stylesheet" href="/ds/tokens.generated.css">',
  '<link rel="stylesheet" href="/ds/components.generated.css">',
  '<link rel="stylesheet" href="/src/styles.css">',
  '<link rel="stylesheet" href="/ds/patterns/agent-registry.css">',
  '</head><body class="theme-teams"><div id="root"></div>',
  '<script type="module" src="/bundle.js"></script></body></html>',
].join('');

async function bundle() {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: ROOT, loader: 'jsx', sourcefile: 'dialog.jsx' },
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    loader: { '.js': 'jsx' },
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

let base = '';
let closeServer = () => {};

before(async () => {
  const code = await bundle();
  const app = express();
  app.use('/ds', express.static(path.join(ROOT, 'src/design-system')));
  app.use('/src', express.static(path.join(ROOT, 'src')));
  app.get('/bundle.js', (req, res) => res.type('text/javascript').send(code));
  app.get('/', (req, res) => res.type('text/html').send(PAGE));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  closeServer = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
});

after(async () => {
  await closeServer();
});

async function openDialog(page) {
  await page.goto(`${base}/`, { waitUntil: 'load' });
  await page.waitForSelector('[data-allowed-backends]');
  await page.waitForFunction(() => document.styleSheets.length >= 4);
}

test('the create dialog locks the default backend and keeps two extras chosen', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await openDialog(page);

  const locked = page.locator('[data-backend-choice="her-v3"]');
  assert.equal(await locked.getAttribute('data-backend-default'), 'true');
  assert.equal(await locked.locator('input').isChecked(), true);
  assert.equal(await locked.locator('input').isDisabled(), true);

  for (const backend of ['codex-cli', 'deepseek-api']) {
    const chip = page.locator(`[data-backend-choice="${backend}"] input`);
    assert.equal(await chip.isChecked(), true, `${backend} should start chosen`);
    assert.equal(await chip.isDisabled(), false, `${backend} should stay toggleable`);
  }
  assert.equal(await page.locator('[data-backend-choice] input:checked').count(), 3);
  assert.equal(await page.locator('[data-allowed-backends] legend').innerText(), '其它允许后端');
  await browser.close();
});

test('the dialog fits a 390 wide phone without sideways scroll', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await openDialog(page);

  const surface = page.locator('[data-dialog-surface]');
  const box = await surface.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(box.width <= viewport.width - 24, `surface ${box.width} wider than the phone`);
  assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, 'surface leaves the viewport');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
  assert.equal(await page.locator('[data-backend-choice] input:checked').count(), 3);
  await browser.close();
});

test('the reviewer screenshots show a locked default and two chosen extras', async (t) => {
  if (!SHOT_DIR) {
    t.skip('SCREENSHOT_DIR not set');
    return;
  }
  mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch();
  for (const [name, viewport, touch] of [
    ['_agent_create_allowed_backends_desktop.png', { width: 1440, height: 900 }, false],
    ['_agent_create_allowed_backends_mobile.png', { width: 390, height: 844 }, true],
  ]) {
    const page = await browser.newPage({ viewport, hasTouch: touch });
    await openDialog(page);
    const file = path.join(SHOT_DIR, name);
    await page.screenshot({ path: file, fullPage: false });
    assert.equal(await page.locator('[data-backend-choice] input:checked').count(), 3);
    console.log('screenshot: ' + file);
    await page.close();
  }
  await browser.close();
});
