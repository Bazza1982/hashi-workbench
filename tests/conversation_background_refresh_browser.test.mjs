import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = process.env.HASHI_WORKBENCH_REFRESH_BASELINE_REF || '';
const states = new Map(), browsers = new Map();
let server, base;
before(async () => {
  const compiled = await build({
    stdin: { contents: `
      import { RequestPriorityScheduler } from './src/features/workbench-runtime/networkPriority.js';
      import { startMessagePolling } from './src/features/workbench-runtime/visiblePolling.js';
      import { installConnectionGraceFetch } from './src/features/workbench-runtime/connectionGraceFetch.js';
      let skew = 0, visibility = 'visible';
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
      const grace = installConnectionGraceFetch({ target: window });
      const scheduler = new RequestPriorityScheduler(grace.fetch, {
        environment: window, now: () => Date.now() + skew, timeoutMs: 30000,
      });
      const id = new URLSearchParams(location.search).get('case');
      const fixture = { headers: false, recoveryMs: null, recoveryStarted: null };
      let pollSequence = 0;
      const stop = startMessagePolling(async () => {
        const response = await scheduler.background('/api/transcript/' + id + '/poll',
          { headers: { 'x-pit-poll-id': id + '-poll-' + (++pollSequence) } });
        fixture.headers = true;
        const body = await response.json();
        document.querySelector('#received').textContent = body.message;
        if (body.message === 'fresh' && fixture.recoveryStarted !== null)
          fixture.recoveryMs = performance.now() - fixture.recoveryStarted;
      }, 2000, { environment: window, immediate: true });
      window.fixture = Object.assign(fixture, {
        resume() {
          visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));
          skew += 120000; fixture.recoveryStarted = performance.now();
          visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
        },
        stop() { stop(); scheduler.dispose?.(); grace.uninstall(); },
      });`, resolveDir: root, loader: 'js' },
    bundle: true, write: false, format: 'iife', platform: 'browser',
    plugins: baseline ? [{
      name: 'read-only-reviewed-baseline',
      setup(builder) {
        builder.onLoad({ filter: /(?:networkPriority|connectionGraceFetch)\.js$/ }, args => {
          const relative = args.path.slice(root.length).replaceAll('\\', '/');
          return { contents: execFileSync('git', ['show', baseline + ':' + relative], { cwd: root, encoding: 'utf8' }),
            loader: 'js', resolveDir: path.dirname(args.path) };
        });
      },
    }] : [],
  });
  const script = compiled.outputFiles[0].text;
  server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/fixture.js') {
      response.writeHead(200, { 'content-type': 'application/javascript' }); response.end(script); return;
    }
    if (url.pathname.startsWith('/api/transcript/')) {
      const id = url.pathname.split('/')[3], state = states.get(id);
      if (!state) { response.writeHead(404); response.end(); return; }
      state.requests++;
      state.requestIds.push(request.headers['x-pit-poll-id'] || '');
      request.on('aborted', () => { state.aborted++; });
      if (state.requests === 1) {
        const payload = JSON.stringify({ message: 'late' });
        if (state.phase === 'body') {
          response.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
          response.write('{"message":');
          state.release = () => { if (!response.destroyed) response.end('"late"}'); };
        } else {
          state.release = () => { if (!response.destroyed) {
            response.writeHead(200, { 'content-type': 'application/json' }); response.end(payload);
          } };
        }
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ message: 'fresh' }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    response.end('<!doctype html><div id="received">waiting</div><script src="/fixture.js"></script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]])
    browsers.set(name, await engine.launch({ headless: true }));
});
after(async () => {
  for (const browser of browsers.values()) await browser.close();
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
for (const engine of ['chromium', 'webkit']) for (const phase of ['headers', 'body']) {
  test(`${engine}: real HTTP ${phase} suspension recovers on foreground without late content or replay`, async t => {
    const id = engine + '-' + phase;
    const state = { phase, requests: 0, aborted: 0, requestIds: [], release: () => {} };
    states.set(id, state);
    const context = await browsers.get(engine).newContext({ serviceWorkers: 'block' });
    const page = await context.newPage(), errors = [], browserRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.url().includes('/api/transcript/')) browserRequests.push(request.headers()['x-pit-poll-id'] || '');
    });
    t.after(async () => {
      await page.evaluate(() => window.fixture?.stop()).catch(() => {});
      state.release(); await context.close();
    });
    await page.goto(base + '/?case=' + id);
    await page.waitForFunction(() => Boolean(window.fixture));
    for (let i = 0; i < 100 && state.requests < 1; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(state.requests, 1);
    if (phase === 'body') await page.waitForFunction(() => window.fixture.headers);
    await page.evaluate(() => window.fixture.resume());
    await page.waitForFunction(() => document.querySelector('#received').textContent === 'fresh', undefined, { timeout: 2000 });
    const latency = await page.evaluate(() => window.fixture.recoveryMs);
    assert.ok(latency < 2000, 'catch-up must finish promptly without the old response');
    state.release();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('#received').textContent(), 'fresh');
    if (state.requests !== 2) {
      const resources = await page.evaluate(() => performance.getEntriesByType('resource')
        .filter(entry => entry.name.includes('/api/transcript/'))
        .map(entry => ({ start: entry.startTime, duration: entry.duration, transfer: entry.transferSize })));
      t.diagnostic(JSON.stringify({ serverRequests: state.requests, requestIds: state.requestIds, browserRequests, aborted: state.aborted, resources }));
    }
    // Chromium may retransmit the same GET after the synthetic stalled body is
    // aborted. Count browser-issued operations as well as raw server requests;
    // distinct repeated reads still fail rather than being hidden by the fixture.
    assert.deepEqual(browserRequests, [id + '-poll-1', id + '-poll-2']);
    assert.deepEqual([...new Set(state.requestIds)], [id + '-poll-1', id + '-poll-2']);
    assert.deepEqual(errors, []);
    t.diagnostic(JSON.stringify({ engine, phase, recovery_ms: Math.round(latency), requests: state.requests }));
  });
}
