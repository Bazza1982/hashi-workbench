const CACHE_PREFIX = 'hashi-workbench-static-';
const BUILD = new URL(self.location.href).searchParams.get('build') || 'v1';
const CACHE_NAME = `${CACHE_PREFIX}${BUILD}`;
const SHELL_URL = new URL('./', self.registration.scope).href;
const OFFLINE_URL = new URL('offline.html', self.registration.scope).href;
const PRIVATE_PATH = /\/(?:api|auth|oauth|access|transcript|attachments?|canvas(?:\/|$)|minato(?:\/|$))/i;
const STATIC_PATH = /\/(?:assets|icons)\/[^?#]+\.(?:js|css|woff2?|png|svg|ico|webp)$/i;

function isSafeStaticRequest(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  return url.origin === self.location.origin && !PRIVATE_PATH.test(url.pathname) && STATIC_PATH.test(url.pathname);
}

function responseMayBeCached(response, request = null) {
  if (!response?.ok || response.redirected || !['basic', 'cors'].includes(response.type)) return false;
  if (request) {
    const pathname = new URL(request.url || request).pathname;
    const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const valid = /\.js$/i.test(pathname) ? /^(?:application|text)\/(?:javascript|ecmascript)$/.test(mime)
      : /\.css$/i.test(pathname) ? mime === 'text/css'
      : /\.woff2?$/i.test(pathname) ? /^(?:font\/woff2?|application\/(?:font-woff|x-font-woff))$/.test(mime)
      : /\.svg$/i.test(pathname) ? mime === 'image/svg+xml'
      : /^image\//.test(mime);
    if (!valid) return false;
  }
  const policy = response.headers.get('cache-control') || '';
  // The Workbench server deliberately marks its shell and hashed assets
  // no-store so normal HTTP caches do not serve stale UI. This private,
  // versioned Cache API is the explicit offline shell, so no-store/no-cache
  // do not apply here. Private responses and cookies remain excluded.
  return !/private/i.test(policy) && !response.headers.get('set-cookie');
}

function shellAssetUrls(html) {
  const urls = new Set();
  for (const match of String(html || '').matchAll(/(?:src|href)=["']([^"']+)["']/gi)) {
    try {
      const request = new Request(new URL(match[1], SHELL_URL).href);
      if (isSafeStaticRequest(request)) urls.add(request.url);
    } catch {}
  }
  return [...urls];
}

async function isShellResponse(response) {
  if (!responseMayBeCached(response)
      || !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') || '')) return false;
  try {
    const html = await response.clone().text();
    return /<title>\s*HASHI Workbench\s*<\/title>/i.test(html)
      && /<div\b[^>]*\bid=["']root["']/i.test(html)
      && shellAssetUrls(html).some(url => /\.js(?:[?#]|$)/i.test(url));
  } catch { return false; }
}

async function cacheShellAndAssets(cache) {
  const shell = await fetch(new Request(SHELL_URL, { cache: 'reload' }));
  if (!await isShellResponse(shell)) return;
  await cache.put(SHELL_URL, shell.clone());
  let html = '';
  try { html = await shell.clone().text(); } catch { return; }
  await Promise.allSettled(shellAssetUrls(html).map(async (url) => {
    const request = new Request(url, { cache: 'reload' });
    const response = await fetch(request);
    if (responseMayBeCached(response, request)) await cache.put(request, response.clone());
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then(async (cache) => {
    try { await cache.add(new Request(OFFLINE_URL, { cache: 'reload' })); } catch {}
    try { await cacheShellAndAssets(cache); } catch {}
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    caches.keys().then((names) => Promise.all(names
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name)))),
    self.clients.claim(),
  ]));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || PRIVATE_PATH.test(url.pathname)) return;
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (await isShellResponse(response)) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(SHELL_URL, response.clone());
        }
        return response;
      } catch {
        return (await caches.match(SHELL_URL)) || (await caches.match(OFFLINE_URL));
      }
    })());
    return;
  }
  if (!isSafeStaticRequest(request)) return;
  event.respondWith(caches.match(request).then(async (cached) => {
    if (cached) return cached;
    const response = await fetch(request);
    if (responseMayBeCached(response, request)) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    }
    return response;
  }));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification.data?.url || self.registration.scope;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
    const existing = clients.find((client) => client.url.startsWith(self.registration.scope));
    if (existing) {
      await existing.navigate(target);
      return existing.focus();
    }
    return self.clients.openWindow(target);
  }));
});
