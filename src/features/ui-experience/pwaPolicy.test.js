import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { activateWaitingWorker, pwaRegistrationAllowed } from './pwaRegistration.js';

test('service worker registration is production-only and excluded from Electron', () => {
  const navigatorRef = { serviceWorker: {} };
  assert.equal(pwaRegistrationAllowed({ production: false, navigatorRef }), false);
  assert.equal(pwaRegistrationAllowed({ production: true, navigatorRef, electronBridge: {} }), false);
  assert.equal(pwaRegistrationAllowed({ production: true, navigatorRef, electronBridge: null }), true);
  assert.equal(pwaRegistrationAllowed({ production: true, navigatorRef: {}, electronBridge: null }), false);
});

test('updates activate only after an explicit waiting-worker message', () => {
  const messages = [];
  assert.equal(activateWaitingWorker(null), false);
  assert.equal(activateWaitingWorker({ waiting: { postMessage: (message) => messages.push(message) } }), true);
  assert.deepEqual(messages, [{ type: 'SKIP_WAITING' }]);
});

test('service worker installs an offline shell and serves it without caching private routes', async () => {
  const source = fs.readFileSync(new URL('../../../public/workbench-sw.js', import.meta.url), 'utf8');
  const listeners = {};
  const entries = new Map();
  let online = true;
  const fetchCalls = [];
  const scope = 'https://workbench.test/workbench/';
  const makeResponse = (body, headers = {}) => ({
    ok: true,
    type: 'basic',
    headers: new Headers(headers),
    clone() { return makeResponse(body, headers); },
    async text() { return body; },
  });
  const requestUrl = (request) => new URL(request.url || request).href;
  const fetchImpl = async (request) => {
    const url = requestUrl(request);
    fetchCalls.push(url);
    if (!online) throw new Error('offline');
    if (url === `${scope}offline.html`) return makeResponse('<p>offline</p>');
    if (url === scope) return makeResponse('<html><title>HASHI Workbench</title><div id="root"></div><script src="/workbench/assets/app.js"></script><link href="/workbench/assets/app.css"></html>', { 'cache-control': 'no-store', 'content-type': 'text/html' });
    if (url.endsWith('/assets/app.js') || url.endsWith('/assets/app.css')) return makeResponse(url, { 'cache-control': 'no-cache', 'content-type': url.endsWith('.js') ? 'application/javascript' : 'text/css' });
    return makeResponse('navigation', { 'cache-control': 'no-store' });
  };
  const cache = {
    async add(request) { entries.set(requestUrl(request), await fetchImpl(request)); },
    async put(request, response) { entries.set(requestUrl(request), response); },
    async match(request) { return entries.get(requestUrl(request)); },
  };
  const caches = {
    async open() { return cache; },
    async match(request) { return cache.match(request); },
    async keys() { return ['hashi-workbench-static-test']; },
    async delete() { return true; },
  };
  class FakeRequest {
    constructor(input, init = {}) {
      this.url = requestUrl(input);
      this.method = init.method || input?.method || 'GET';
      this.mode = init.mode || input?.mode || 'same-origin';
    }
  }
  const self = {
    location: new URL(`${scope}workbench-sw.js?build=test`),
    registration: { scope },
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => null },
    addEventListener(type, handler) { listeners[type] = handler; },
    skipWaiting() {},
  };
  vm.runInNewContext(source, {
    self, caches, fetch: fetchImpl, Request: FakeRequest, URL, Headers, Promise, console,
  }, { filename: 'workbench-sw.js' });

  let installPromise;
  listeners.install({ waitUntil(value) { installPromise = Promise.resolve(value); } });
  await installPromise;
  assert.ok(entries.has(`${scope}offline.html`));
  assert.ok(entries.has(scope));
  assert.ok(entries.has(`${scope}assets/app.js`));
  assert.ok(entries.has(`${scope}assets/app.css`));

  online = false;
  let navigationPromise;
  listeners.fetch({
    request: new FakeRequest(`${scope}chat`, { mode: 'navigate' }),
    respondWith(value) { navigationPromise = Promise.resolve(value); },
  });
  const cachedShell = await navigationPromise;
  assert.equal(await cachedShell.text(), '<html><title>HASHI Workbench</title><div id="root"></div><script src="/workbench/assets/app.js"></script><link href="/workbench/assets/app.css"></html>');

  let privateIntercepted = false;
  listeners.fetch({
    request: new FakeRequest(`${scope}api/config`),
    respondWith() { privateIntercepted = true; },
  });
  assert.equal(privateIntercepted, false);
  for (const url of [`${scope}api/config`, `${scope}auth/login`, `${scope}attachments/private`, 'https://elsewhere.test/']) {
    listeners.fetch({
      request: new FakeRequest(url, { mode: 'navigate' }),
      respondWith() { privateIntercepted = true; },
    });
    assert.equal(privateIntercepted, false, `must not cache private navigation: ${url}`);
  }
  online = true;
  listeners.fetch({
    request: new FakeRequest(`${scope}not-html`, { mode: 'navigate' }),
    respondWith(value) { navigationPromise = Promise.resolve(value); },
  });
  await navigationPromise;
  assert.ok((await entries.get(scope).text()).startsWith('<html>'), 'non-HTML must not replace the offline shell');
  assert.equal(fetchCalls.some((url) => url.includes('/api/')), false);
});
