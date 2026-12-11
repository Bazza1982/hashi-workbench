import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

import { halScriptRoutes, retargetHalScript } from '../shared/canvas_hal_workflow.js';
import { CanvasStore } from '../server/canvas_store.js';
import { CanvasService } from '../server/canvas/canvas_service.js';
import { createCanvasRouter } from '../server/canvas_routes.js';
import { createWorkbenchEventRouter } from '../server/canvas/agent/event_routes.js';

test('two browser contexts share a Canvas, recover events and preserve conflicting HAL drafts', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-canvas-sync-'));
  t.after(() => fs.rmSync(stateDir, { force: true, recursive: true }));
  const store = new CanvasStore({ stateDir });
  const canvas = new CanvasService({ store });
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./fixtures/canvasSyncBrowser.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css')).text;
  const app = express();
  app.use(express.json());
  app.use('/api/canvases', createCanvasRouter({ store: canvas }));
  app.use('/api/workbench/events', createWorkbenchEventRouter({
    events: canvas.events, sessionToken: crypto.randomBytes(32).toString('hex'),
  }));
  app.use('/api/hal', (_req, res) => res.status(503).json({ ok: false }));
  app.get('/bundle.js', (_req, res) => res.type('js').send(js));
  app.get('/bundle.css', (_req, res) => res.type('css').send(css));
  app.get('/', (_req, res) => res.type('html').send(
    '<!doctype html><style>html,body,#root{height:100%;margin:0}</style>'
    + '<link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>',
  ));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const a = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const b = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const responses = [];
  const errors = [];
  a.on('response', (response) => responses.push([response.request().method(), response.status(), new URL(response.url()).pathname]));
  a.on('pageerror', (error) => errors.push(error.message));
  a.setDefaultTimeout(10_000);
  b.setDefaultTimeout(10_000);
  const switcher = (page) => page.locator('.canvas-switcher-trigger');
  const title = (page) => page.locator('.canvas-switcher-title');
  const open = async (page) => {
    await page.goto(origin);
    await expect(switcher(page)).toBeEnabled();
  };

  let releaseActivation;
  const activationGate = new Promise((resolve) => { releaseActivation = resolve; });
  t.after(releaseActivation);
  await a.route('**/api/hal/canvases/default/activate', async (route) => {
    await activationGate;
    await route.continue();
  });
  await open(a);
  await open(b);
  await switcher(b).click();
  await switcher(a).click();
  const create = a.getByRole('menuitem', { name: /^New Canvas$/i });
  await expect(create).toBeVisible();
  const [selectionResponse] = await Promise.all([
    a.waitForResponse((res) => res.request().method() === 'PUT' && res.url().endsWith('/selection/recent')),
    create.click({ timeout: 4000 }),
  ]).catch(async (error) => {
    throw new Error(JSON.stringify({ responses, errors, body: await a.locator('body').innerText() }), { cause: error });
  });
  assert.equal(selectionResponse.status(), 200);
  const canvasId = new CanvasStore({ stateDir }).recentSelection();
  assert.notEqual(canvasId, 'default');
  releaseActivation();
  await expect(a.getByText('Automation activation could not be confirmed. You can still edit the canvas.')).toBeVisible();
  await expect(b.locator('.canvas-switcher-item')).toHaveCount(1);

  await open(b);
  const rename = a.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/commands'));
  await switcher(a).click();
  await a.getByRole('menuitem', { name: /^Rename/i }).click();
  const dialog = a.getByRole('dialog');
  await dialog.getByRole('textbox').fill('Shared HAL Canvas');
  await dialog.getByRole('button', { name: /rename/i }).click();
  assert.equal((await rename).status(), 200);
  await expect(title(b)).toHaveText('Shared HAL Canvas');

  const seed = store.get(canvasId).document;
  canvas.apply(canvasId, {
    request_id: 'seed-hal', expected_revision: seed.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'hal-source', type: 'hal', position: { x: 20, y: 25 },
          data: { title: 'HAL Relay', text: 'Initial script' },
        },
      },
    },
  });
  const editor = async (page) => {
    await page.locator('.react-flow__node[data-id="hal-source"]').click();
    const field = page.getByTestId('canvas-hal-editor');
    await expect(field).toHaveValue('Initial script');
    return field;
  };
  const [fieldA, fieldB] = await Promise.all([editor(a), editor(b)]);
  const connect = (page, detail) => page.evaluate((id) => {
    window.dispatchEvent(new CustomEvent('test-connection', { detail: id }));
  }, detail);
  await connect(a, 'np-first');
  await expect(fieldA).toHaveValue('Initial script');
  await connect(a, 'np-second');
  await connect(b, 'np-first');
  await expect(fieldB).toHaveValue('Initial script');
  await connect(b, '');

  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await b.route('**/api/canvases/*/commands', async (route) => {
    await held;
    await route.continue();
  });
  await fieldB.fill('B unsaved script');
  await fieldB.blur();
  await fieldA.fill('A saved script');
  const saved = a.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/commands'));
  await fieldA.blur();
  assert.equal((await saved).status(), 200);
  await expect(fieldB).toHaveValue('B unsaved script');
  const conflict = b.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/commands'));
  release();
  assert.equal((await conflict).status(), 409);
  await expect(b.locator('.canvas-save-state')).toContainText('Another window');
  await expect(fieldB).toHaveValue('B unsaved script');
  assert.equal(store.get(canvasId).document.nodes[0].data.text, 'A saved script');

  const documentUrl = `**/api/canvases/${canvasId}`;
  await b.route(documentUrl, (route) => route.fulfill({
    status: 503, json: { error_code: 'canvas_internal_error' },
  }));
  const reloadFailed = b.waitForResponse((res) => res.url().endsWith(`/canvases/${canvasId}`) && res.status() === 503);
  await b.getByRole('button', { name: /^Reload Canvas$/i }).click();
  await reloadFailed;
  await expect(b.getByRole('button', { name: /^Save copy$/i })).toBeVisible({ timeout: 3000 });
  await expect(fieldB).toHaveValue('B unsaved script');
  await b.unroute(documentUrl);
  await b.getByRole('button', { name: /^Reload Canvas$/i }).click();
  await expect(fieldB).toHaveValue('A saved script');

  await b.context().setOffline(true);
  await expect.poll(() => b.evaluate(() => navigator.onLine)).toBe(false);
  await fieldA.fill('After reconnect');
  const written = a.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/commands'));
  await fieldA.blur();
  assert.equal((await written).status(), 200);
  await b.context().setOffline(false);
  await expect(fieldB).toHaveValue('After reconnect', { timeout: 15_000 });

  await b.unroute('**/api/canvases/*/commands');
  let releaseDraft;
  const heldDraft = new Promise((resolve) => { releaseDraft = resolve; });
  await b.route('**/api/canvases/*/commands', async (route) => {
    await heldDraft;
    await route.continue();
  });
  await fieldB.fill('Recover the script of the deleted node');
  await fieldB.blur();
  const remove = await a.request.post(`${origin}/api/canvases/${canvasId}/commands`, {
    data: {
      request_id: 'delete-from-other-device', expected_revision: store.get(canvasId).document.revision,
      command: { type: 'delete_nodes', payload: { node_ids: ['hal-source'] } },
    },
  });
  assert.equal(remove.status(), 200);
  const deletedConflict = b.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/commands'));
  releaseDraft();
  assert.equal((await deletedConflict).status(), 409);
  await expect(b.locator('.canvas-save-state')).toContainText('Another window');
  await expect(b.locator('.react-flow__node[data-id="hal-source"]')).toHaveCount(0);
  const copied = b.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/copies'));
  await b.getByRole('button', { name: /^Save copy$/i }).click();
  const copyResponse = await copied;
  assert.equal(copyResponse.status(), 201);
  const copyId = (await copyResponse.json()).document.id;
  const recovered = store.get(copyId).document.nodes.find((node) => node.id === 'hal-source');
  assert.equal(recovered?.data.text, 'Recover the script of the deleted node');
  assert.equal(store.get(canvasId).document.nodes.length, 0);

  const recoveredTitle = store.get(copyId).document.title;
  await switcher(b).click();
  await b.getByRole('menuitem', { name: recoveredTitle }).click();
  await expect(title(b)).toHaveText(recoveredTitle);

  const activation = b.waitForResponse((res) => res.request().method() === 'POST'
    && res.url().endsWith('/activate') && !res.url().endsWith('/' + copyId + '/activate'));
  const duplicate = b.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/copies'));
  await switcher(b).click();
  await b.getByRole('menuitem', { name: /^Duplicate$/ }).click();
  const duplicateResponse = await duplicate;
  assert.equal(duplicateResponse.status(), 201);
  const { document: duplicated } = await duplicateResponse.json();
  assert.equal(new URL((await activation).url()).pathname, '/api/hal/canvases/' + duplicated.id + '/activate');
  assert.equal(duplicated.nodes.find((node) => node.id === 'hal-source').data.text, recovered.data.text);
});

test('an open Canvas shows HAL truth, marks it unconfirmed when HAL drops, and converges on refresh', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-canvas-hal-sync-'));
  t.after(() => fs.rmSync(stateDir, { force: true, recursive: true }));
  const store = new CanvasStore({ stateDir });
  const canvas = new CanvasService({ store });
  const created = canvas.create({ title: 'HAL board' });
  canvas.apply(created.id, {
    request_id: 'seed-hal-node',
    expected_revision: created.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'hal-1',
          type: 'hal',
          position: { x: 40, y: 40 },
          data: {
            title: 'HAL Relay',
            text: 'if @a #turn_finish then @b $prompt "go".',
            hal_rule_id: 'r1',
          },
        },
      },
    },
  });
  store.rememberSelection(created.id);

  let halDown = false;
  let statusDown = false;
  let halEnabled = true;
  let activeCanvas = created.id;
  const halRule = () => ({
    rule_id: 'r1', revision: 1, enabled: halEnabled, canvas_id: created.id,
    node_id: 'hal-1', node_verified: true, name: 'HAL Relay',
    script: 'if @a #turn_finish then @b $prompt "go".',
  });

  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./fixtures/canvasSyncBrowser.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css')).text;
  const app = express();
  app.use(express.json());
  app.use('/api/canvases', createCanvasRouter({ store: canvas }));
  app.use('/api/workbench/events', createWorkbenchEventRouter({
    events: canvas.events, sessionToken: crypto.randomBytes(32).toString('hex'),
  }));
  app.post('/api/hal/canvases/:canvasId/activate', (req, res) => res.json({
    ok: true, active_canvas_id: req.params.canvasId, canvas: { canvas_id: req.params.canvasId },
  }));
  app.get('/api/hal/rules', (_req, res) => (halDown
    ? res.status(503).json({ ok: false, error_code: 'hal_hashi_unavailable' })
    : res.json({ ok: true, rules: [halRule()] })));
  app.get('/api/hal/status', (_req, res) => (halDown || statusDown
    ? res.status(503).json({ ok: false, error_code: 'hal_hashi_unavailable' })
    : res.json({ ok: true, active_canvas_id: activeCanvas, enabled_rule_count: halEnabled ? 1 : 0 })));
  app.use('/api/hal', (_req, res) => res.status(503).json({ ok: false }));
  app.get('/bundle.js', (_req, res) => res.type('js').send(js));
  app.get('/bundle.css', (_req, res) => res.type('css').send(css));
  app.get('/', (_req, res) => res.type('html').send(
    '<!doctype html><style>html,body,#root{height:100%;margin:0}</style>'
    + '<link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>',
  ));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(origin);
    const badge = page.locator('[data-testid="hal-node-state"]');
    // HAL reports the rule as enabled on the active Canvas.
    await expect(badge).toHaveAttribute('data-hal-state', 'enabled');
    await expect(badge).toHaveText(/enabled/i);
    await expect(page.getByTestId('hal-workflow-unverified')).toHaveCount(0);

    // Rules readable but the status read failed: the rule is known, yet whether
    // HASHI would dispatch it is not. That must read as "not checked".
    statusDown = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(badge).toHaveAttribute('data-hal-state', 'unverified');
    statusDown = false;

    // A confirmed "no active Canvas" is a different answer: the rule is enabled
    // but cannot run, which is not the same as plain "enabled".
    activeCanvas = null;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(badge).toHaveAttribute('data-hal-state', 'enabled_no_canvas');
    await expect(badge).toHaveText(/no active Canvas/i);
    activeCanvas = created.id;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(badge).toHaveAttribute('data-hal-state', 'enabled');

    // A change made on the HASHI side reaches the open Canvas on the next
    // reconciliation (here: the window regaining focus, as the poll would).
    halEnabled = false;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(badge).toHaveAttribute('data-hal-state', 'disabled');
    await expect(badge).toHaveText(/disabled/i);

    // HAL unreachable: the board must say "not checked", not keep claiming a
    // state it can no longer confirm.
    halDown = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(badge).toHaveAttribute('data-hal-state', 'unverified');
    await expect(badge).toHaveText(/not checked/i);
    const notice = page.getByTestId('hal-workflow-unverified');
    await expect(notice).toBeVisible();

    // Manual refresh converges without touching the document or the rule.
    halDown = false;
    halEnabled = true;
    const before = store.get(created.id).document.revision;
    await notice.getByRole('button', { name: /Refresh workflow/i }).click();
    await expect(badge).toHaveAttribute('data-hal-state', 'enabled');
    await expect(page.getByTestId('hal-workflow-unverified')).toHaveCount(0);
    assert.equal(store.get(created.id).document.revision, before, 'refresh never writes the Canvas');
    assert.equal(store.get(created.id).document.nodes[0].data.text,
      'if @a #turn_finish then @b $prompt "go".', 'the script is untouched');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});


test('a Canvas connection is the HAL route: saving it moves dispatch, and HAL saves are shown, not overwritten', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-canvas-hal-routes-'));
  t.after(() => fs.rmSync(stateDir, { force: true, recursive: true }));
  const store = new CanvasStore({ stateDir });
  const canvas = new CanvasService({ store });
  const created = canvas.create({ title: 'HAL routes' });
  let revision = created.revision;
  const apply = (request_id, command) => {
    revision = canvas.apply(created.id, { request_id, expected_revision: revision, command }).document.revision;
  };
  apply('seed-hal', {
    type: 'create_node',
    payload: {
      node: {
        id: 'hal-1',
        type: 'hal',
        position: { x: 40, y: 40 },
        data: {
          title: 'HAL Relay',
          text: 'if @a #turn_finish then @alice $prompt "canvas copy".',
          hal_rule_id: 'r1',
          hal_instance_id: 'HASHI5',
        },
      },
    },
  });
  for (const [id, agentId] of [
    ['alice-node', 'alice'], ['bob-node', 'bob'], ['carol-node', 'carol'],
  ]) {
    apply('seed-' + id, {
      type: 'create_node',
      payload: { node: { id, type: 'agent', position: { x: 320, y: 40 }, data: { agent_id: agentId } } },
    });
  }
  apply('seed-route', {
    type: 'create_edge',
    payload: { edge: { id: 'route-alice', source: 'hal-1', target: 'alice-node', relation: 'sent_to' } },
  });
  store.rememberSelection(created.id);

  let rule = {
    rule_id: 'r1',
    revision: 1,
    enabled: true,
    canvas_id: created.id,
    node_id: 'hal-1',
    node_verified: true,
    name: 'HAL Relay',
    script: 'if @a #turn_finish then @alice $prompt "hal side".',
  };
  const ruleWrites = [];

  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./fixtures/canvasSyncBrowser.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css')).text;
  const app = express();
  app.use(express.json());
  app.use('/api/canvases', createCanvasRouter({
    store: canvas,
    listHalRules: async () => [{ ...rule }],
    retargetHalRule: async (item) => {
      ruleWrites.push(item);
      const planned = retargetHalScript(rule.script, {
        fromTarget: item.from_target,
        toTarget: item.to_agent_id,
      });
      if (!planned.ok) {
        const error = new Error(`hal_route_${planned.reason}`);
        error.status = 409;
        throw error;
      }
      const wasEnabled = rule.enabled;
      rule = { ...rule, script: planned.script, revision: rule.revision + 1, enabled: false };
      if (wasEnabled) rule.enabled = true;
      return {
        rule_id: rule.rule_id,
        revision: rule.revision,
        enabled: rule.enabled,
        changed: planned.changed,
        warning: '',
      };
    },
  }));
  app.use('/api/workbench/events', createWorkbenchEventRouter({
    events: canvas.events, sessionToken: crypto.randomBytes(32).toString('hex'),
  }));
  app.get('/api/hal/connection', (_req, res) => res.json({ ok: true, online: true, instance_id: 'HASHI5' }));
  app.post('/api/hal/canvases/:canvasId/activate', (req, res) => res.json({
    ok: true, active_canvas_id: req.params.canvasId, canvas: { canvas_id: req.params.canvasId },
  }));
  app.get('/api/hal/rules', (_req, res) => res.json({ ok: true, rules: [{ ...rule }] }));
  app.get('/api/hal/status', (_req, res) => res.json({
    ok: true, active_canvas_id: created.id, enabled_rule_count: rule.enabled ? 1 : 0,
  }));
  app.post('/api/hal/rules/:ruleId/enable', (req, res) => {
    rule = { ...rule, enabled: true };
    res.json({ ok: true, rule: { ...rule } });
  });
  app.post('/api/hal/rules/:ruleId/disable', (req, res) => {
    rule = { ...rule, enabled: false };
    res.json({ ok: true, rule: { ...rule } });
  });
  app.get('/api/hal/runs', (_req, res) => res.json({ ok: true, runs: [] }));
  app.use('/api/hal', (_req, res) => res.status(503).json({ ok: false }));
  app.get('/bundle.js', (_req, res) => res.type('js').send(js));
  app.get('/bundle.css', (_req, res) => res.type('css').send(css));
  app.get('/', (_req, res) => res.type('html').send(
    '<!doctype html><style>html,body,#root{height:100%;margin:0}</style>'
    + '<link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>',
  ));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const a = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const b = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  a.setDefaultTimeout(10_000);
  b.setDefaultTimeout(10_000);
  const errors = [];
  a.on('pageerror', (error) => errors.push(error.message));
  b.on('pageerror', (error) => errors.push(error.message));
  const nodeText = (page) => page.locator('.react-flow__node[data-id="hal-1"] .canvas-node-content');
  const edgeCount = (page) => page.locator('.react-flow__edge').count();
  const focus = (page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  try {
    await a.goto(origin);
    await b.goto(origin);
    await expect(nodeText(a)).toContainText('@alice');
    await expect.poll(() => edgeCount(a)).toBe(1);

    // Removing the only connection that carries the rule's route is refused:
    // HAL would keep dispatching to an Agent the board no longer shows.
    const refusedCut = await a.request.post(origin + '/api/canvases/' + created.id + '/commands', {
      data: {
        request_id: 'cut-live-route',
        expected_revision: store.get(created.id).document.revision,
        command: { type: 'delete_edges', payload: { edge_ids: ['route-alice'] } },
      },
    });
    assert.equal(refusedCut.status(), 409);
    assert.equal((await refusedCut.json()).error_code, 'hal_route_in_use');

    // Saving a connection to another Agent moves the rule HAL dispatches on.
    const wired = await a.request.post(origin + '/api/canvases/' + created.id + '/commands', {
      data: {
        request_id: 'route-to-bob',
        expected_revision: store.get(created.id).document.revision,
        command: {
          type: 'create_edge',
          payload: { edge: { id: 'route-bob', source: 'hal-1', target: 'bob-node', relation: 'sent_to' } },
        },
      },
    });
    assert.equal(wired.status(), 200);
    const wiredBody = await wired.json();
    assert.deepEqual(wiredBody.hal_routes, [{
      rule_id: 'r1', edge_id: 'route-bob', enabled: true, warning: '',
    }]);
    assert.equal(ruleWrites.length, 1);
    assert.equal(ruleWrites[0].from_target, '@alice');
    assert.equal(ruleWrites[0].to_agent_id, 'bob');
    assert.equal(rule.enabled, true, 'a running rule keeps running after the move');
    // HAL dispatches along the saved script, and that script names Bob.
    const routes = halScriptRoutes(rule.script);
    assert.equal(routes.length, 1);
    assert.equal(routes[0].baseName, 'bob');
    // The second window receives the new connection without a reload.
    await expect.poll(() => edgeCount(b)).toBe(2);
    // The board's script follows the rule that now dispatches to Bob.
    await expect(nodeText(b)).toContainText('@bob');
    // The old Alice connection is no longer the route and can now be removed.
    const oldEdge = await a.request.post(origin + '/api/canvases/' + created.id + '/commands', {
      data: {
        request_id: 'drop-alice',
        expected_revision: store.get(created.id).document.revision,
        command: { type: 'delete_edges', payload: { edge_ids: ['route-alice'] } },
      },
    });
    assert.equal(oldEdge.status(), 200);
    await expect.poll(() => edgeCount(a)).toBe(1);
    await expect.poll(() => edgeCount(b)).toBe(1);

    // HAL saves a different route from its own side. Both windows must show
    // the new target, and the stale Canvas copy must not be presented as it.
    rule = {
      ...rule,
      revision: rule.revision + 1,
      enabled: false,
      script: 'if @a #turn_finish then @carol $prompt "hal side".',
    };
    await focus(a);
    await focus(b);
    await expect(nodeText(a)).toContainText('@carol');
    await expect(nodeText(b)).toContainText('@carol');
    // The Bob connection is no longer the route HAL dispatches on. It stays on
    // the board — it is the user's own drawing, not something to delete behind
    // their back — but it must read as history, and only the Carol line may
    // look like the live path.
    await expect.poll(() => a.locator('.react-flow__edge.canvas-hal-route-stale').count()).toBe(1);
    await expect.poll(() => b.locator('.react-flow__edge.canvas-hal-route-stale').count()).toBe(1);
    await expect.poll(() => edgeCount(a)).toBe(2);
    assert.equal(
      await a.locator('.react-flow__edge.canvas-hal-route-stale .react-flow__edge-text').first()
        .textContent(),
      'Not the live route',
    );
    assert.equal(
      await a.locator('.react-flow__edge:not(.canvas-hal-route-stale) .react-flow__edge-path').count(),
      1,
      'exactly one live route line',
    );
    // The Canvas document still holds its old copy; opening the node shows it.
    await a.locator('.react-flow__node[data-id="hal-1"]').click();
    const panelA = a.getByTestId('canvas-hal-panel');
    await expect(a.getByTestId('canvas-hal-editor')).toHaveValue(
      'if @a #turn_finish then @alice $prompt "canvas copy".',
    );
    await expect(panelA.getByTestId('hal-script-ahead')).toBeVisible();
    // Enabling must not write that stale copy back over HAL's saved script.
    const writesBefore = ruleWrites.length;
    const revisionBefore = rule.revision;
    await panelA.getByRole('button', { name: 'Enable' }).click();
    await expect.poll(() => rule.enabled).toBe(true);
    assert.equal(ruleWrites.length, writesBefore, 'no rule write happened');
    assert.equal(rule.revision, revisionBefore, 'the stored script was not replaced');
    assert.ok(rule.script.includes('@carol'));

    // A local edit is a draft, on the board and in the editor, and HAL moving
    // again does not destroy it.
    await b.locator('.react-flow__node[data-id="hal-1"]').click();
    const editorB = b.getByTestId('canvas-hal-editor');
    await editorB.fill('if @a #turn_finish then @bob $prompt "local draft".');
    await editorB.blur();
    await expect(b.getByTestId('hal-script-source')).toHaveAttribute('data-hal-script-source', 'draft');
    await expect(nodeText(b)).toContainText('local draft');
    rule = {
      ...rule,
      revision: rule.revision + 1,
      enabled: false,
      script: 'if @a #turn_finish then @dave $prompt "hal side again".',
    };
    await focus(a);
    await focus(b);
    // The draft belongs to the shared document: both windows keep showing it,
    // marked as a draft, while HAL's newer script stays the one that runs.
    await expect(nodeText(b)).toContainText('local draft');
    await expect(nodeText(a)).toContainText('local draft');
    await expect.poll(() => a.getByTestId('hal-script-source').count()).toBe(1);
    assert.equal(store.get(created.id).document.nodes.find((n) => n.id === 'hal-1').data.text,
      'if @a #turn_finish then @bob $prompt "local draft".', 'the Canvas draft is preserved');
    assert.ok(rule.script.includes('@dave'), 'HAL kept its own saved script');
    assert.deepEqual(errors, []);
  } finally {
    await a.close();
    await b.close();
  }
});
