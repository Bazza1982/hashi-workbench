import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

let browser;
let server;
let address;

before(async () => {
  // The panel, its hook and the copy, bundled together and served as a page.
  const bundle = await build({
    stdin: {
      loader: 'jsx',
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { SystemSettingsPanel } from './SystemSettings.jsx';
        import { useDiagLogGate } from './diagLogGate.js';

        function Harness() {
          // Polling and StrictMode are opt-in for a test: the panel must behave
          // the same either way, and both are how the app actually runs.
          const diag = useDiagLogGate({ refreshMs: window.__diagRefreshMs ?? 0 });
          return (
            <SystemSettingsPanel
              language="en"
              panelId="probe"
              refreshMode="manual"
              onRefreshModeChange={() => {}}
              desktop={{ enabled: false, loading: false, setEnabled: () => {} }}
              sharedToken={{ loading: false }}
              diag={diag}
              herProviders={{ providers: [], loading: false }}
            />
          );
        }

        const tree = <Harness />;
        createRoot(document.getElementById('root')).render(
          window.__strictMode ? <React.StrictMode>{tree}</React.StrictMode> : tree,
        );
      `,
      sourcefile: 'diag-panel-harness.jsx',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"' },
  });

  const script = bundle.outputFiles[0].text;
  server = createServer((request, response) => {
    if (request.url === '/app.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' });
      response.end(script);
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><html><body><div id="root"></div><script src="/app.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
});

async function openPage(t, { gate = 'off', postStatus = 200 } = {}) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route('**/api/diag/gate', async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      if (postStatus !== 200) {
        return route.fulfill({
          status: postStatus,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'workbench_page_required' }),
        });
      }
      const enabled = JSON.parse(request.postData() || '{}').enabled === true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          enabled,
          remaining_seconds: enabled ? 3600 : null,
          can_toggle: true,
          can_read: enabled,
          access: { current_origin: 'http://127.0.0.1:5176', logs_path: '/api/diag/logs' },
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        enabled: gate === 'on',
        remaining_seconds: gate === 'on' ? 1800 : null,
        can_toggle: true,
        can_read: gate === 'on',
        access: { current_origin: 'http://127.0.0.1:5176', logs_path: '/api/diag/logs' },
      }),
    });
  });
  await page.goto(address);
  return page;
}

test('the panel is one switch with one sentence, whatever entry served it', async (t) => {
  const page = await openPage(t);
  const panel = page.locator('.system-settings-panel');
  await panel.getByRole('switch', { name: 'Remote diagnostics logs' }).waitFor();
  assert.equal(await panel.getByText('Off.').count(), 1);
  assert.match(await panel.innerText(), /One switch: while it is on/i);
  // Nothing from the retired protocol: no sign-in, no handle, no candidate list.
  const diagField = panel.locator('.system-settings-desktop-field', {
    has: panel.getByRole('switch', { name: 'Remote diagnostics logs' }),
  });
  assert.equal(await diagField.locator('input[type="password"]').count(), 0, 'no sign-in form');
  assert.equal(await panel.getByText(/192\.168\.0\.211/).count(), 0, 'no candidate addresses');
});

test('flipping it posts once to the same-origin route, and the logs become reachable', async (t) => {
  const page = await openPage(t);
  const panel = page.locator('.system-settings-panel');
  const switchControl = panel.getByRole('switch', { name: 'Remote diagnostics logs' });
  await switchControl.waitFor();

  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/diag/gate')) posts.push(request.postData());
  });

  await switchControl.click();
  await panel.getByRole('link', { name: 'Open the logs' }).waitFor();
  assert.deepEqual(posts, ['{"enabled":true}']);
  assert.equal(await panel.getByRole('link', { name: 'Open the logs' }).getAttribute('href'), 'http://127.0.0.1:5176/api/diag/logs');
  assert.match(await panel.getByText(/On - shuts itself off in 60 min\./).count() ? 'ok' : 'off', /ok/);
});

test('a refused flip says so and leaves the switch off', async (t) => {
  const page = await openPage(t, { postStatus: 403 });
  const panel = page.locator('.system-settings-panel');
  const switchControl = panel.getByRole('switch', { name: 'Remote diagnostics logs' });
  await switchControl.waitFor();
  await switchControl.click();
  await panel.getByText('The switch did not answer. Try again.').waitFor();
  assert.equal(await switchControl.isChecked(), false);
});

function gateBody(enabled) {
  return {
    ok: true,
    enabled,
    remaining_seconds: enabled ? 3600 : null,
    can_toggle: true,
    can_read: enabled,
    access: { current_origin: 'http://127.0.0.1:5176', logs_path: '/api/diag/logs' },
  };
}

async function until(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('condition did not become true in time');
}

test('a read already in flight when the switch is flipped cannot paint it back off', async (t) => {
  // The panel polls while the window is open, so a read can leave before the
  // click and land after the flip was confirmed. Its answer describes the state
  // it saw, not the state now: showing it would hide the log link the operator
  // was just told is there.
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => { window.__diagRefreshMs = 300; });
  let enabled = false;
  let reads = 0;
  await page.route('**/api/diag/gate', async (route) => {
    if (route.request().method() === 'POST') {
      enabled = JSON.parse(route.request().postData() || '{}').enabled === true;
      return route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify(gateBody(enabled)),
      });
    }
    reads += 1;
    const seen = enabled;
    const index = reads;
    if (index === 1) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(gateBody(seen)) });
    }
    if (index === 2) {
      // The read that left before the flip: slow, honest about what it saw, and
      // the only one that can land afterwards.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(gateBody(seen)) });
    }
    // Later polls never answer, so nothing can quietly repair the damage and
    // hide the regression.
    return new Promise(() => {});
  });

  await page.goto(address);
  const panel = page.locator('.system-settings-panel');
  const switchControl = panel.getByRole('switch', { name: 'Remote diagnostics logs' });
  await panel.getByText('Off.').waitFor();

  await until(() => reads >= 2);            // a poll is in flight, still answering "off"
  await switchControl.click();              // confirmed on by the server
  await panel.getByRole('link', { name: 'Open the logs' }).waitFor();

  await page.waitForTimeout(1600);          // let the stale read land
  assert.equal(await switchControl.isChecked(), true, 'the confirmed flip must survive the stale read');
  assert.equal(await panel.getByRole('link', { name: 'Open the logs' }).count(), 1);
});

test('a StrictMode remount keeps reading instead of staying on "Reading the switch state..."', async (t) => {
  // React StrictMode runs setup, cleanup, setup on mount. A guard that is only
  // disarmed in the cleanup stays disarmed after the remount, so every answer is
  // thrown away and the panel never leaves the reading state.
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => { window.__strictMode = true; });
  await page.route('**/api/diag/gate', async (route) => {
    if (route.request().method() === 'POST') {
      const enabled = JSON.parse(route.request().postData() || '{}').enabled === true;
      return route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify(gateBody(enabled)),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(gateBody(false)) });
  });

  await page.goto(address);
  const panel = page.locator('.system-settings-panel');
  const switchControl = panel.getByRole('switch', { name: 'Remote diagnostics logs' });
  await switchControl.waitFor();
  await panel.getByText('Off.').waitFor();
  assert.equal(await switchControl.isEnabled(), true);
});
