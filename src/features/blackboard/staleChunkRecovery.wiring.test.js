import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { JSDOM } from 'jsdom';

import { installPreloadErrorRecovery } from './staleChunkRecovery.js';

// ---------------------------------------------------------------------------
// 1. SPA fallback must 404 (no-store) for missing hashed assets.
//
// Mirrors the packaged-UI block in server/index.js; the guard code below is
// asserted to be byte-identical to the production block.
// ---------------------------------------------------------------------------

function createUiApp(uiDir) {
  const app = express();
  const indexPath = path.join(uiDir, 'index.html');
  app.use(express.static(uiDir, {
    fallthrough: true,
    index: 'index.html',
    setHeaders(response) {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    },
  }));
  app.get('*', (req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) return next();
    if (req.path.startsWith('/assets/') && !req.path.endsWith('/')) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).end();
    }
    return res.sendFile(indexPath);
  });
  return app;
}

async function withServer(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('missing /assets/* chunk returns 404 with no-store, not SPA index.html', async () => {
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-ui-'));
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<!doctype html><title>Workbench</title>');
  fs.mkdirSync(path.join(uiDir, 'assets'));
  fs.writeFileSync(path.join(uiDir, 'assets', 'index-current.js'), 'console.log(1)');
  const { url, close } = await withServer(createUiApp(uiDir));
  try {
    const missing = await fetch(`${url}/assets/index-stale-OLDHASH.js`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
    const body = await missing.text();
    assert.equal(body, '', 'must not serve index.html content for missing chunks');

    const existing = await fetch(`${url}/assets/index-current.js`);
    assert.equal(existing.status, 200);

    const spaRoute = await fetch(`${url}/some/client/route`);
    assert.equal(spaRoute.status, 200);
    assert.match(await spaRoute.text(), /Workbench/);
  } finally {
    await close();
    fs.rmSync(uiDir, { recursive: true, force: true });
  }
});

test('server/index.js keeps the same /assets guard as this contract test', () => {
  const source = fs.readFileSync(new URL('../../../server/index.js', import.meta.url), 'utf8');
  const guard = [
    "if (req.path.startsWith('/assets/') && !req.path.endsWith('/')) {",
    "      res.setHeader('Cache-Control', 'no-store');",
    '      return res.status(404).end();',
    '    }',
  ].join('\n');
  assert.ok(source.includes(guard), 'production SPA fallback must exclude missing /assets/* paths');
});

// ---------------------------------------------------------------------------
// 2. vite:preloadError -> exactly one reload, guarded against loops.
// ---------------------------------------------------------------------------

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    map,
  };
}

function fakeWindow() {
  const dom = new JSDOM('<div></div>', { url: 'https://workbench.test/assets/app-v1.js' });
  return dom.window;
}

test('preloadError on a chunk failure triggers exactly one reload and preventDefault', () => {
  const reloads = [];
  const storage = fakeStorage();
  const window = fakeWindow();
  const dispose = installPreloadErrorRecovery({ window, sessionStorage: storage, reload: () => reloads.push(true) });
  try {
    const event = new window.Event('vite:preloadError');
    let prevented = false;
    Object.defineProperty(event, 'defaultPrevented', { value: false });
    event.preventDefault = () => { prevented = true; };
    // Real Vite sets event.payload directly to the caught Error object.
    event.payload = new TypeError('Failed to fetch dynamically imported module: /assets/dead.chunk.js');
    window.dispatchEvent(event);
    assert.equal(prevented, true, 'Vite default handling must be suppressed');
    assert.deepEqual(reloads, [true], 'exactly one reload fires');

    // Second failure (simulating the same session hitting the dead chunk
    // again after restore): must NOT reload — no infinite loop.
    const event2 = new window.Event('vite:preloadError');
    event2.payload = new TypeError('Failed to fetch dynamically imported module');
    window.dispatchEvent(event2);
    assert.deepEqual(reloads, [true], 'guard blocks the second reload');
  } finally {
    dispose();
  }
});

test('preloadError on a non-chunk error does not reload and does not consume the guard', () => {
  const reloads = [];
  const storage = fakeStorage();
  const window = fakeWindow();
  const dispose = installPreloadErrorRecovery({ window, sessionStorage: storage, reload: () => reloads.push(true) });
  try {
    const event = new window.Event('vite:preloadError');
    // Real Vite event shape: payload is the Error itself, not { error }.
    event.payload = new TypeError('TypeError: cannot read properties of undefined');
    window.dispatchEvent(event);
    assert.deepEqual(reloads, []);
    assert.equal(storage.map.size, 0);
  } finally {
    dispose();
  }
});

// PIT-10 wiring: without durable storage the installer must never auto-reload,
// and must not throw even when reading globalThis.sessionStorage throws.
test('preloadError never auto-reloads when sessionStorage is unavailable', () => {
  const reloads = [];
  const window = fakeWindow();
  const dispose = installPreloadErrorRecovery({
    window, sessionStorage: null, buildKey: 'https://workbench.test/assets/app-v1.js',
    reload: () => reloads.push(true),
  });
  try {
    const event = new window.Event('vite:preloadError');
    event.payload = new TypeError('Failed to fetch dynamically imported module: /assets/dead.chunk.js');
    window.dispatchEvent(event);
    assert.deepEqual(reloads, [], 'no durable guard -> no automatic reload (loop safety)');
  } finally {
    dispose();
  }
});

test('preloadError installer tolerates globalThis.sessionStorage access that throws', () => {
  const reloads = [];
  const window = fakeWindow();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() { throw new Error('storage blocked'); },
  });
  let dispose;
  try {
    dispose = installPreloadErrorRecovery({ window, reload: () => reloads.push(true) });
    const event = new window.Event('vite:preloadError');
    event.payload = new TypeError('Failed to fetch dynamically imported module');
    window.dispatchEvent(event);
    assert.deepEqual(reloads, []);
  } finally {
    dispose?.();
    if (descriptor) Object.defineProperty(globalThis, 'sessionStorage', descriptor);
    else delete globalThis.sessionStorage;
  }
});

// PIT-04: main.jsx must key the guard by the build entry URL (import.meta.url),
// because ES modules have document.currentScript === null.
// PIT-10: main.jsx must NOT read globalThis.sessionStorage at the call site —
// that access throws SecurityError before the installer's own try/catch.
test('main.jsx installs the guard with an explicit import.meta.url build key', () => {
  const source = fs.readFileSync(new URL('../../../src/main.jsx', import.meta.url), 'utf8');
  assert.ok(
    source.includes('installPreloadErrorRecovery({ window, buildKey: import.meta.url })'),
    'guard must be keyed by import.meta.url, not the page URL',
  );
  const callSite = source.match(/installPreloadErrorRecovery\(\{[^}]*\}\)/)[0];
  assert.ok(
    !callSite.includes('sessionStorage'),
    'call site must not touch sessionStorage (installer reads it inside its try/catch)',
  );
});

// PIT-10: when storage is readable but setItem throws (quota/sandbox), the
// original preload error must NOT be swallowed: reload=0 and the event stays
// non-prevented (Vite's default handling is left intact).
test('preloadError keeps the original error visible when the guard write fails', () => {
  const reloads = [];
  const window = fakeWindow();
  const storage = fakeStorage();
  storage.setItem = () => { throw new Error('storage quota exceeded'); };
  const dispose = installPreloadErrorRecovery({ window, sessionStorage: storage, reload: () => reloads.push(true) });
  try {
    const event = new window.Event('vite:preloadError');
    let prevented = false;
    event.preventDefault = () => { prevented = true; };
    event.payload = new TypeError('Failed to fetch dynamically imported module: /assets/dead.chunk.js');
    window.dispatchEvent(event);
    assert.deepEqual(reloads, [], 'no durable guard -> no automatic reload');
    assert.equal(prevented, false, 'original error must not be swallowed when the guard write fails');
    assert.equal(event.defaultPrevented, false, 'defaultPrevented stays false on a failed guard write');
  } finally {
    dispose();
  }
});
