import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import express from 'express';
import sharp from 'sharp';
import { createRemoteDesktopProxy } from '../../../server/remote_desktop_proxy.js';
import { attachRemoteDesktopStream } from '../../../server/remote_desktop_stream.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StandaloneDesktopInstallation, StandaloneDesktopService } from '../../../server/standalone_desktop.js';

let browser;
let server;
let address;
let liveStream;
let hardwareDesktop;
const turboProbeFailures = [];
const gatewayFrames = [];
// Frames this machine's own desktop served, and the tiers its worker can
// run: 'classic' is the stand-alone capture worker, which refuses every
// engine_mode, while 'turbo' serves Turbo Tiles but has no GPU encoder.
const localFrames = [];
let localEngines = 'classic';
let localDisplayCount = 1;

async function configureLiveDesktop(app) {
  const size = 64;
  const rect = { x: 0, y: 0, width: size, height: size };
  // Resolved per response: a test may ask for two displays after setup.
  const displayRows = () => Array.from({ length: localDisplayCount },
    (_, index) => ({ id: `display-${String.fromCharCode(97 + index)}`, ...rect, primary: index === 0 }));
  const target = { instance_id: 'HASHI-fixture', capability_id: 'desktop-a', device_id: 'device-a', user_session_id: '1' };
  const makeJpeg = (width, height, background) => sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer();
  const classic = await makeJpeg(size, size, '#303030');
  const patch = await makeJpeg(32, 32, '#e00000');
  const gpuFallbackFrame = await makeJpeg(size, size, '#0000e0');
  const connection = { id: 'hashi-fixture', enabled: true };
  const local = { id: 'local-desktop', enabled: true };
  const json = (value) => new Response(JSON.stringify({ ok: true, ...value }),
    { headers: { 'Content-Type': 'application/json' } });

  let remoteSessions = 0;
  const standalone = () => localEngines === 'standalone';
  function operation(body, remote) {
    if (operationStatus) return Response.json({ ok: false, error_code: 'desktop_unavailable', retryable: true }, { status: operationStatus });
    if (body.operation === 'targets') return json({ targets: [target] });
    if (body.operation === 'open') return json({ session_id: remote ? `remote-session-${++remoteSessions}` : 'local-session',
      binding: target, displays: displayRows(), display_revision: 'layout-a',
      ...(!remote && standalone() ? { engine_modes: ['classic', 'turbo_tiles'] } : {}),
      ...(!remote && localEngines === 'turbo' ? { engine_modes: ['classic', 'turbo_tiles', 'gpu_video'] } : {}),
    });
    if (body.operation === 'view') return json({ view_revision: 'view-a' });
    if (body.operation === 'control') return json({ controlling: body.mode !== 'release', lease_id: 'lease-a' });
    if (body.operation !== 'frame') return json({ closed: true });

    if (remote) gatewayFrames.push(body); else localFrames.push(body);
    const gpuFallback = remote && body.engine_mode === 'gpu_video';
    // The real controller answers an unsupported tier with `desktop_invalid_fields`:
    // the stand-alone capture worker refuses every engine_mode, and a binding with
    // Turbo Tiles but no GPU encoder refuses the GPU field alone.
    if (!remote && localEngines === 'classic' && body.engine_mode) {
      return Response.json({ ok: false, error_code: 'desktop_invalid_fields', retryable: false }, { status: 400 });
    }
    if (!remote && localEngines === 'turbo' && body.engine_mode === 'gpu_video') {
      return Response.json({ ok: false, error_code: 'desktop_invalid_fields', retryable: false }, { status: 400 });
    }
    const turbo = gpuFallback || body.engine_mode === 'turbo_tiles';
    if (turbo && turboProbeFailures.length) {
      const { status, error_code, retryable } = turboProbeFailures.shift();
      return Response.json({ ok: false, error_code, retryable }, { status });
    }
    const standalonePath = !remote && standalone();
    const delta = turbo && !gpuFallback && (standalonePath
      ? ['turbo-frame', 'turbo-patch'].includes(body.after_frame)
      : Boolean(body.after_frame));
    const frameId = gpuFallback ? 'gpu-fallback-frame' : !turbo ? 'classic-frame' : delta ? 'turbo-patch' : 'turbo-frame';
    const unchanged = body.after_frame === frameId;
    const payload = gpuFallback ? gpuFallbackFrame : delta ? patch : classic;
    const metadata = { frame_id: frameId, view_revision: 'view-a', display_revision: 'layout-a',
      display_ids: ['display-a'], width: size, height: size, rect, displays: displayRows(), age_ms: 0, next_poll_ms: 50 };
    if (gpuFallback) {
      metadata.engine = { requested: 'gpu_video', engine: 'turbo_tiles', fallback_reason: 'encoder_side_not_ready' };
    }
    if (turbo || standalonePath) {
      metadata.encoding = unchanged ? 'unchanged' : delta ? 'tiles' : 'keyframe';
      metadata.payload_length = unchanged ? 0 : payload.length;
      metadata.patches = unchanged ? [] : [{ x: delta ? 32 : 0, y: delta ? 32 : 0,
        width: delta ? 32 : size, height: delta ? 32 : size, offset: 0, length: payload.length, mime: 'image/jpeg' }];
    }
    return new Response(unchanged ? null : payload, { status: unchanged ? 204 : 200,
      headers: { 'Content-Type': turbo && (!standalonePath || delta) ? 'application/octet-stream' : 'image/jpeg',
        'X-Desktop-Meta': JSON.stringify(metadata) } });
  }

  const proxy = createRemoteDesktopProxy({
    registry: { get: (id) => id === connection.id ? connection : null },
    gateway: { fromInstance: 'WORKBENCH', request: async (_route, init, id) => {
      assert.equal(id, connection.id);
      return operation(JSON.parse(init.body), true);
    } },
    connectionKeyFor: () => 'a'.repeat(64),
    installation: {
      get key() { return hardwareDesktop?.installation.key ?? 'b'.repeat(64); },
      resolve: async (...args) => hardwareDesktop?.installation.resolve?.(...args) ?? { connection: local, target },
    },
    localBackend: { request: async (body, binding) => hardwareDesktop
      ? hardwareDesktop.request(body, binding) : operation(body, false) },
    enabled: true,
  });
  app.get('/api/remotedesktop/capabilities', (_req, res) => (capabilitiesStatus === 200
    ? res.json({ ok: true, transports: ['websocket', 'http'] })
    : res.status(capabilitiesStatus).json({ ok: false, error_code: 'desktop_unavailable' })));
  app.post('/api/remotedesktop/operation', express.json(), proxy);
  return proxy;
}

before(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./remoteDesktopFullscreen.fixture.jsx', import.meta.url))],
    bundle: true, write: false, outdir: 'bundle', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head>`
    + `<body><div id="root"></div><script type="module">${js}</script></body></html>`;
  const app = express();
  const proxy = await configureLiveDesktop(app);
  app.get('/', (_request, response) => response.type('html').send(html));
  server = createServer(app);
  liveStream = attachRemoteDesktopStream({ server, proxy });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${server.address().port}`;
  const channel = process.env.WB_BROWSER_CHANNEL;
  browser = await chromium.launch(channel ? { channel } : {});
});

after(async () => {
  await browser?.close();
  liveStream?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

const engineSelect = page => page.locator('select:has(option[value="turbo_tiles"])');

// The engine picker lives in the dock's expanded section, which only opens on request.
// A 503 from the desktop API is injected by flipping this before a page opens.
let capabilitiesStatus = 200;
// A non-zero value makes every desktop operation answer that status, which is
// how an unavailable local desktop component behaves.
let operationStatus = 0;

async function openPage(t, query = '') {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const pageErrors = [];
  const sockets = [];
  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('websocket', socket => sockets.push(socket));
  t.after(() => page.close());
  await page.goto(address + '/' + query);
  return { page, pageErrors, sockets };
}

async function openToolbar(t, query = '') {
  const { page, pageErrors, sockets } = await openPage(t, query);
  await page.locator('.vd-surface').waitFor({ state: 'visible' });
  await page.locator('.vd-surface').hover();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await engineSelect(page).waitFor({ state: 'visible', timeout: 5000 });
  return { page, pageErrors, sockets };
}

test('the picker lists the three real engines but enables only what the stream proves', async t => {
  const { page, pageErrors } = await openToolbar(t);
  const tiers = await engineSelect(page).locator('option').evaluateAll(options => options.map(option => ({
    value: option.value, label: option.textContent.trim(), disabled: option.disabled,
  })));
  assert.deepEqual(tiers.map(tier => tier.value), ['classic', 'turbo_tiles', 'gpu_video']);
  assert.equal(tiers[0].label, 'Classic');
  assert.equal(tiers[1].label, 'Turbo Tiles');
  assert.equal(tiers[2].label, 'GPU video (H.264/HEVC)');
  assert.equal(tiers[0].disabled, false);
  // This connection has produced no turbo frame yet, so offering it would lie.
  assert.equal(tiers[1].disabled, true);
  assert.equal(tiers[2].disabled, true);
  assert.equal(await engineSelect(page).inputValue(), 'classic');
  assert.deepEqual(pageErrors, []);
});

test('a stale tier value cannot be forced on and the HUD states its own units', async t => {
  const { page, pageErrors } = await openToolbar(t);
  await engineSelect(page).evaluate(element => {
    element.value = 'turbo_tiles';
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(100);
  assert.equal(await engineSelect(page).inputValue(), 'classic');
  // A coerced value must not also raise the "your connection lacks this" notice.
  assert.equal(await page.getByText('This connection does not support', { exact: false }).count(), 0);
  const hud = page.locator('.vd-hud');
  assert.equal(await hud.count(), 1);
  assert.match((await hud.textContent()).trim(), /^(?:(?:HTTP|WS) · Classic · )?\d+\.\d FPS · \d+ ms · \d+ KB\/s$/);
  assert.equal(await hud.getAttribute('title'), 'Measured frames per second, capture latency and bandwidth');
  assert.deepEqual(pageErrors, []);
});

test('local HTTP selects Turbo and paints its tile over the JPEG baseline', async t => {
  localEngines = 'standalone';
  capabilitiesStatus = 503;
  localFrames.length = 0;
  try {
    const { page, pageErrors } = await openToolbar(t, '?live');
    const select = engineSelect(page);
    await expect.poll(() => select.locator('option[value="turbo_tiles"]').evaluate(option => option.disabled)).toBe(false);
    assert.equal(await select.locator('option[value="gpu_video"]').evaluate(option => option.disabled), true);
    await select.selectOption('turbo_tiles');
    await page.waitForFunction(() => {
      const canvas = document.querySelector('.vd-surface canvas');
      if (!canvas || canvas.width !== 64) return false;
      const ctx = canvas.getContext('2d');
      const untouched = ctx.getImageData(4, 4, 1, 1).data;
      const updated = ctx.getImageData(48, 48, 1, 1).data;
      return untouched[0] > 30 && untouched[0] < 70 && updated[0] > 175 && updated[1] < 40;
    });
    assert.equal(await select.inputValue(), 'turbo_tiles');
    await expect(page.locator('.vd-hud')).toContainText('HTTP · Turbo Tiles');
    await page.reload();
    await page.locator('.vd-surface').hover();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await expect(select).toHaveValue('turbo_tiles');
    await expect(page.locator('.vd-hud')).toContainText('HTTP · Turbo Tiles');
    assert.ok(localFrames.some(frame => frame.engine_mode === 'turbo_tiles'
      && frame.patch_capable && frame.after_frame === 'turbo-frame'));
    assert.deepEqual(pageErrors, []);
  } finally {
    capabilitiesStatus = 200;
    localEngines = 'classic';
    localFrames.length = 0;
  }
});

test('an older endpoint keeps Turbo disabled and never reports a fallback', async t => {
  const { page, pageErrors } = await openToolbar(t, '?oldBackend');
  const select = engineSelect(page);
  await select.waitFor({ state: 'visible', timeout: 5000 });
  const disabled = await page.evaluate(() => document.querySelector('option[value="turbo_tiles"]')?.disabled);
  assert.equal(disabled, true);
  assert.equal(await select.inputValue(), 'classic');
  // A rejected negotiation is not a user-visible failure: no fallback notice.
  assert.equal(await page.getByText('Switched back to Classic', { exact: false }).count(), 0);
  assert.equal(await page.getByText('does not support', { exact: false }).count(), 0);
  assert.deepEqual(pageErrors, []);
});

test('the entry opens this machine own desktop with displays, engine tiers and the HUD, and offers no target picker', async t => {
  const { page, pageErrors } = await openToolbar(t, '?live');
  assert.equal(await page.getByRole('combobox', { name: 'Desktop target' }).count(), 0);
  const tiers = await engineSelect(page).locator('option').evaluateAll(options => options.map(option => option.value));
  assert.deepEqual(tiers, ['classic', 'turbo_tiles', 'gpu_video']);
  assert.equal(await page.locator('.vd-hud').count(), 1);
  assert.match(await page.locator('.vd-hud').innerText(), /FPS · \d+ ms · \d+ KB\/s/);
  assert.ok(await page.getByText(/^Display \d/, { exact: false }).count() >= 1);
  assert.deepEqual(pageErrors, []);
});

test('the entry keeps the display switcher, tiers and HUD usable at 390x844 without sideways scroll', async t => {
  const { page, pageErrors } = await openToolbar(t, '?live');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  assert.equal(await page.getByRole('combobox', { name: 'Desktop target' }).count(), 0);
  assert.equal(await engineSelect(page).count(), 1);
  assert.equal(await page.locator('.vd-hud').count(), 1);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `the phone layout scrolls sideways by ${overflow}px`);
  assert.deepEqual(pageErrors, []);
});

test('an unavailable local desktop surfaces a clear error and still offers no target picker', async t => {
  operationStatus = 503;
  try {
    const { page, pageErrors } = await openPage(t, '?live');
    await page.getByText('Connection failed', { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await page.getByRole('combobox', { name: 'Desktop target' }).count(), 0);
    assert.ok(await page.getByRole('button', { name: 'Back to chat' }).count() >= 1);
    assert.match(await page.locator('.vd-heading').innerText(), /Connection failed/);
    assert.deepEqual(pageErrors, []);
  } finally {
    operationStatus = 0;
  }
});
test('configured but unreachable HASHI peers never take the entry away from this machine', async t => {
  const { page, pageErrors } = await openToolbar(t, '?remotes=3');
  assert.equal(await page.getByRole('combobox', { name: 'Desktop target' }).count(), 0);
  const tiers = await engineSelect(page).locator('option').evaluateAll(options => options.map(option => option.value));
  assert.deepEqual(tiers, ['classic', 'turbo_tiles', 'gpu_video']);
  assert.equal(await page.locator('.vd-hud').count(), 1);
  assert.match(await page.locator('.vd-hud').innerText(), /FPS · \d+ ms · \d+ KB\/s/);
  assert.ok(await page.getByText(/^Display \d/, { exact: false }).count() >= 1);
  // Three enabled peers are configured in this topology. None may be contacted:
  // the entry drives this machine, and every request it makes names local-desktop.
  assert.deepEqual(await page.evaluate(() => window.desktopTest.remoteAttempts), []);
  assert.ok(await page.evaluate(() => window.desktopTest.calls.length) > 0);
  assert.deepEqual(pageErrors, []);
});

test('a local desktop that refuses still says so clearly while peers are configured', async t => {
  operationStatus = 503;
  try {
    const { page, pageErrors } = await openPage(t, '?live&remotes=3');
    await page.getByText('Connection failed', { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await page.getByRole('combobox', { name: 'Desktop target' }).count(), 0);
    assert.ok(await page.getByRole('button', { name: 'Back to chat' }).count() >= 1);
    assert.match(await page.locator('.vd-heading').innerText(), /Connection failed/);
    assert.deepEqual(await page.evaluate(() => window.desktopTest.remoteAttempts), []);
    assert.deepEqual(pageErrors, []);
  } finally {
    operationStatus = 0;
  }
});

test('a binding that cannot run Turbo Tiles is never offered the GPU tier', async t => {
  const { page, pageErrors } = await openToolbar(t, '?live');
  const select = engineSelect(page);
  await select.waitFor({ state: 'visible', timeout: 5000 });
  // The decoder probe alone must not offer a tier this binding cannot serve.
  assert.equal(await select.locator('option[value="turbo_tiles"]').evaluate(option => option.disabled), true);
  assert.equal(await select.locator('option[value="gpu_video"]').evaluate(option => option.disabled), true);
  assert.equal(await select.inputValue(), 'classic');
  assert.deepEqual(pageErrors, []);
});

test('a refused GPU tier is withdrawn and the control plane follows the stream', async t => {
  localEngines = 'turbo';
  localFrames.length = 0;
  try {
    const { page, pageErrors } = await openToolbar(t, '?live');
    const select = engineSelect(page);
    await select.waitFor({ state: 'visible', timeout: 5000 });
    const gpu = select.locator('option[value="gpu_video"]');
    assert.equal(await gpu.evaluate(option => option.disabled), false);
    await select.selectOption('gpu_video');
    // The binding refuses the GPU field and settles on Turbo Tiles: the picker
    // must follow the stream instead of claiming Classic.
    await page.waitForFunction(() => {
      const element = [...document.querySelectorAll('select')]
        .find(candidate => candidate.querySelector('option[value="turbo_tiles"]'));
      return Boolean(element) && element.value === 'turbo_tiles';
    }, null, { timeout: 10000 });
    assert.equal(await gpu.evaluate(option => option.disabled), true);
    // Nothing keeps asking the binding for the tier it rejected.
    const gpuRequests = localFrames.filter(frame => frame.engine_mode === 'gpu_video').length;
    assert.equal(gpuRequests, 1, `the refused tier was requested ${gpuRequests} times`);
    assert.deepEqual(pageErrors, []);
  } finally {
    localEngines = 'classic';
    localFrames.length = 0;
  }
});

test('a display switch keeps the tier the binding settled on', async t => {
  localEngines = 'turbo';
  localDisplayCount = 2;
  localFrames.length = 0;
  const gpuRequests = () => localFrames.filter(frame => frame.engine_mode === 'gpu_video').length;
  try {
    const { page, pageErrors } = await openToolbar(t, '?live');
    const select = engineSelect(page);
    await select.waitFor({ state: 'visible', timeout: 5000 });
    await select.selectOption('gpu_video');
    // The binding refuses the GPU field and settles on Turbo Tiles.
    await page.waitForFunction(() => {
      const element = [...document.querySelectorAll('select')]
        .find(candidate => candidate.querySelector('option[value="turbo_tiles"]'));
      return Boolean(element) && element.value === 'turbo_tiles';
    }, null, { timeout: 10000 });
    assert.equal(gpuRequests(), 1, 'the refused tier must be asked once');
    const before = localFrames.length;
    await page.getByRole('button', { name: 'Next display', exact: true }).click();
    // The switch re-bases the same stream; wait until it captures again, then
    // give a stale tier every chance to come back.
    const started = Date.now();
    while (localFrames.length === before && Date.now() - started < 10000) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(localFrames.length > before, 'the display switch never resumed capture');
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.equal(gpuRequests(), 1,
      `a display switch re-asked the refused tier: ${gpuRequests()} GPU requests`);
    assert.deepEqual(pageErrors, []);
  } finally {
    localEngines = 'classic';
    localDisplayCount = 1;
    localFrames.length = 0;
  }
});

test('the picture preset is offered next to the speed picker and remembers the choice', async t => {
  const { page } = await openToolbar(t);
  const select = page.locator('select:has(option[value="compact"])');
  await select.waitFor({ state: 'visible', timeout: 5000 });
  const options = await select.locator('option').evaluateAll(nodes => nodes.map(node => ({ value: node.value, label: node.textContent })));
  assert.deepEqual(options.map(option => option.value), ['auto', 'full', 'hd', 'compact']);
  assert.equal(options[0].label, 'Auto · fit window');
  assert.equal(options[1].label, 'Sharp · 1920×1080');
  for (const value of ['full', 'compact', 'auto']) {
    await select.selectOption(value);
    assert.equal(await select.inputValue(), value);
  }
});


function startHardwareDesktop(t, executable) {
  const fixture = fileURLToPath(new URL('../../../tests/fixtures/standalone_desktop_gpu_bridge.py', import.meta.url));
  const child = spawn(executable, ['-B', '-u', fixture], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const pending = new Map();
  const lines = createInterface({ input: child.stdout });
  let diagnostics = '';
  let sequence = 0;
  let alive = true;
  const frames = [];
  child.stderr.on('data', bytes => { diagnostics = (diagnostics + bytes).slice(-4000); });
  function fail(error) {
    alive = false;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }
  child.on('error', fail);
  child.on('exit', code => fail(new Error('GPU fixture exited ' + code + ': ' + diagnostics)));
  lines.on('line', line => {
    const { id, result, error, status } = JSON.parse(line);
    const waiter = pending.get(id);
    pending.delete(id);
    if (result?.meta) {
      frames.push([result.meta.frame_id, result.meta.width, result.meta.height, result.meta.engine]);
      if (frames.length > 100) frames.shift();
    }
    if (error) waiter?.reject(Object.assign(new Error(error), { code: error, status }));
    else waiter?.resolve(result);
  });
  t.after(() => { lines.close(); child.stdin.end(); child.kill(); });
  return {
    frames,
    epoch: 1,
    start: async () => {},
    isAlive: () => alive,
    invoke: async (_selection, operation, args, actor, session_id) => {
      assert.ok(alive, diagnostics);
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ id, operation, args, actor, session_id }) + '\n');
      });
    },
  };
}

for (const transport of ['http', 'websocket']) {
  test('local ' + transport + ' decodes the hardware H.264 frame and follows picture sizing', {
    skip: !process.env.WB_GPU_TEST_PYTHON,
  }, async t => {
    const worker = startHardwareDesktop(t, process.env.WB_GPU_TEST_PYTHON);
    hardwareDesktop = new StandaloneDesktopService({ installation: {}, worker });
    capabilitiesStatus = transport === 'http' ? 503 : 200;
    try {
      const { page, pageErrors, sockets } = await openToolbar(t, '?live');
      const engine = engineSelect(page);
      await expect.poll(() => engine.locator('option[value="gpu_video"]').evaluate(option => option.disabled)).toBe(false);
      await engine.selectOption('gpu_video');
      const canvas = page.locator('.vd-surface canvas');
      const samples = () => canvas.evaluate(node => {
        const context = node.getContext('2d');
        const red = context.getImageData(8, 8, 1, 1).data;
        const green = context.getImageData(node.width - 8, node.height - 8, 1, 1).data;
        return { width: node.width, height: node.height, colors: red[0] > 150 && red[1] < 95 && green[1] > 150 && green[0] < 95 };
      });
      const receivedGpu = width => worker.frames.some(frame => frame[1] === width && frame[3]?.engine === 'gpu_video');
      await expect.poll(() => receivedGpu(1280)).toBe(true);
      await expect.poll(samples).toEqual({ width: 1280, height: 720, colors: true });
      const picture = page.getByRole('combobox', { name: 'Picture' });
      await picture.selectOption('compact');
      await expect.poll(() => receivedGpu(960)).toBe(true);
      await expect.poll(samples).toEqual({ width: 960, height: 540, colors: true });
      await picture.selectOption('full');
      await expect.poll(() => receivedGpu(1920)).toBe(true);
      await expect.poll(samples).toEqual({ width: 1920, height: 1080, colors: true });
      await picture.selectOption('auto');
      await page.setViewportSize({ width: 1600, height: 1000 });
      await expect.poll(() => receivedGpu(1600)).toBe(true);
      await expect.poll(samples).toEqual({ width: 1600, height: 900, colors: true });
      await page.setViewportSize({ width: 3840, height: 2160 });
      await expect.poll(() => receivedGpu(3840)).toBe(true);
      await expect.poll(samples).toEqual({ width: 3840, height: 2160, colors: true });
      assert.equal(await engine.inputValue(), 'gpu_video', JSON.stringify(worker.frames.slice(-20)));
      assert.equal(sockets.length > 0, transport === 'websocket');
      assert.deepEqual(pageErrors, []);
    } finally {
      hardwareDesktop = null;
      capabilitiesStatus = 200;
    }
  });
}

test('the WebSocket toolbar keeps the Turbo selection across reload and names the actual engine', async t => {
  localEngines = 'standalone';
  try {
    const { page, pageErrors } = await openToolbar(t, '?live');
    const select = engineSelect(page);
    await expect(select.locator('option[value="turbo_tiles"]')).toBeEnabled();
    await select.selectOption('turbo_tiles');
    await expect(page.locator('.vd-hud')).toContainText('WS · Turbo Tiles');
    await page.reload();
    await page.locator('.vd-surface').hover();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await expect(select).toHaveValue('turbo_tiles');
    await expect(page.locator('.vd-hud')).toContainText('WS · Turbo Tiles');
    assert.deepEqual(pageErrors, []);
  } finally {
    localEngines = 'classic';
  }
});

test('the local viewer follows the console both ways without replaying clicks or reloading', async t => {
  const shots = await Promise.all(['#ef0000', '#00ef00'].map(background =>
    sharp({ create: { width: 64, height: 64, channels: 3, background } }).jpeg().toBuffer()));
  let active = 1;
  const clicks = [];
  const display = { id: 'screen', primary: true, x: 0, y: 0, width: 64, height: 64 };
  const worker = {
    epoch: 0,
    async probe() { return { session_id: active, user_sid: 'user-' + active, is_system: true }; },
    async start() { this.epoch++; this.alive = true; },
    isAlive() { return this.alive; },
    async close() { this.alive = false; },
    async invoke(selection, operation, args, actor, id) {
      const session = selection.session_id;
      if (operation === 'desktop_info') return { displays: [display], engine_modes: ['classic'] };
      if (operation === 'desktop_control') return { controlling: args.mode !== 'release', lease_id: args.lease_id };
      if (operation === 'desktop_frame') return {
        meta: { frame_id: 'frame-' + session, view_revision: 'rev', age_ms: 0, width: 64, height: 64, next_poll_ms: 50 },
        jpeg: shots[session - 1].toString('base64'),
      };
      if (operation === 'desktop_input') {
        if (args.event.kind === 'down') clicks.push({ id, session, frame: args.event.frame_id });
        if (args.event.kind === 'up') {
          active = 3 - active;
          this.alive = false; // The old worker exits before the next periodic probe.
        }
        return { seq: args.event.seq, injected: true };
      }
      return {};
    },
  };
  const state = mkdtempSync(join(tmpdir(), 'wb-desktop-switch-'));
  const installation = new StandaloneDesktopInstallation({ worker, platform: 'win32', env: { HASHI_WORKBENCH_STATE_DIR: state } });
  hardwareDesktop = new StandaloneDesktopService({ installation, worker });
  try {
    const { page, pageErrors } = await openPage(t, '?live');
    const picture = page.locator('.vd-surface.is-controlling .vd-image-wrap');
    const expectScreen = channel => page.waitForFunction(index => {
      const shown = document.querySelector('.vd-surface.is-controlling canvas');
      return shown?.getContext('2d').getImageData(8, 8, 1, 1).data[index] > 200;
    }, channel, { timeout: 6000 });
    await expectScreen(0);
    await picture.click();
    await expectScreen(1);
    await picture.click();
    await expectScreen(0);
    assert.deepEqual(clicks.map(c => [c.session, c.frame]), [[1, 'frame-1'], [2, 'frame-2']]);
    assert.notEqual(clicks[0].id, clicks[1].id);
    assert.deepEqual(pageErrors, []);
    await page.close();
  } finally {
    await hardwareDesktop.reset();
    hardwareDesktop = null;
    rmSync(state, { recursive: true, force: true });
  }
});
