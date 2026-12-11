import http from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { DemoError, MAX_BODY_BYTES, errorDTO, matchRoute, validateBody } from '../../shared/demo_protocol.js';
import { HashiDemoClient } from './hashiClient.js';
import { readVisitor, visitorCookie, clearVisitorCookie } from './cookie.js';
import { makeDemoObserver } from './observability.js';
import { readDemoProfile } from './profile.js';

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
function headers(res) {
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'");
}
function json(res, status, value) { const text = JSON.stringify(value); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(text); }
async function readBody(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '') || req.headers['content-encoding']) throw new DemoError('demo_invalid_request');
  if (Number(req.headers['content-length'] || 0) > MAX_BODY_BYTES) throw new DemoError('demo_message_too_large');
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > MAX_BODY_BYTES) throw new DemoError('demo_message_too_large'); chunks.push(chunk); }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new DemoError('demo_invalid_request'); }
}
async function readBinaryBody(req, maximum) {
  if (req.headers['content-encoding'] || !/^application\/octet-stream$/i.test(req.headers['content-type'] || '')) throw new DemoError('demo_invalid_request');
  if (Number(req.headers['content-length'] || 0) > maximum) throw new DemoError('demo_message_too_large');
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > maximum) throw new DemoError('demo_message_too_large'); chunks.push(chunk); }
  if (!bytes) throw new DemoError('demo_invalid_request');
  return Buffer.concat(chunks);
}
function browserGuard(req, config, write) {
  if (req.headers.host !== config.publicHost) throw new DemoError('demo_origin_denied');
  if (req.headers.origin && req.headers.origin !== config.publicOrigin) throw new DemoError('demo_origin_denied');
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new DemoError('demo_origin_denied');
  if (write && (req.headers.origin !== config.publicOrigin || req.headers['x-hashi-demo-client'] !== 'browser-v1')) throw new DemoError('demo_origin_denied');
}

/** Lightweight public edge only: no identity database, model calls or execution queue. */
export function createDemoServer(config, { client = new HashiDemoClient(config), observe = makeDemoObserver() } = {}) {
  let active = 0, tokens = 120, refilled = Date.now();
  const streams = new Map();
  const server = http.createServer(async (req, res) => {
    const started = performance.now(), abort = new AbortController();
    req.on('aborted', () => abort.abort()); res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    headers(res);
    let counted = false, streamKey = null;
    try {
      browserGuard(req, config, false);
      if (active >= config.maxActive) throw new DemoError('demo_busy', 5);
      active++; counted = true;
      if (req.method === 'GET' && req.url === '/healthz') { json(res, 200, { ok: true }); return; }
      if (req.method === 'GET' && req.url === '/readyz') { await client.capabilities(); json(res, 200, { ok: true }); return; }
      if (req.method === 'GET' && req.url === '/profile.json') { json(res, 200, await readDemoProfile(config)); return; }
      if (req.url?.startsWith('/api/')) {
        const route = matchRoute(req.method, req.url);
        browserGuard(req, config, route.write);
        const visitor = readVisitor(req.headers.cookie || '');
        if (!visitor && !['config', 'bootstrap'].includes(route.name)) throw new DemoError('demo_identity_required');
        let csrf;
        if (route.write && visitor) {
          csrf = req.headers['x-hashi-demo-csrf'];
          if (typeof csrf !== 'string' || !/^[A-Za-z0-9._~-]{16,256}$/.test(csrf)) throw new DemoError('demo_csrf_denied');
        }
        if (route.write) {
          const now = Date.now(); tokens = Math.min(120, tokens + (now - refilled) * 0.06); refilled = now;
          if (tokens < 1) throw new DemoError('demo_rate_limited', 2); tokens--;
        }
        let body, rawBody;
        if (route.binary) {
          const capabilities = await client.capabilities();
          rawBody = await readBinaryBody(req, capabilities.limits.max_attachment_bytes);
        } else if (route.write) body = validateBody(route.name, await readBody(req));
        if (route.name === 'events') {
          const key = createHash('sha256').update(visitor).digest('hex');
          if ((streams.get(key) || 0) >= config.maxStreamsPerVisitor) throw new DemoError('demo_busy', 5);
          streams.set(key, (streams.get(key) || 0) + 1); streamKey = key;
        }
        const result = await client.request(route, { visitor, csrf, body, rawBody, signal: abort.signal });
        if (abort.signal.aborted) return;
        if (['bootstrap', 'me'].includes(route.name)) {
          const value = result.visitorToken || visitor;
          res.setHeader('Set-Cookie', visitorCookie(value, result.data.expires_at));
        }
        if (route.name === 'end') res.setHeader('Set-Cookie', clearVisitorCookie());
        json(res, result.status, result.data); return;
      }
      // Only build output; no SPA catch-all, directory listing, source, .env or arbitrary path proxy.
      if (!['GET', 'HEAD'].includes(req.method)) throw new DemoError('demo_object_not_found');
      const target = req.url === '/' || req.url === '/demo.html' ? 'demo.html' : req.url?.slice(1);
      if (target !== 'demo.html' && !/^assets\/[A-Za-z0-9_-]+\.(js|css|woff2|svg)$/.test(target || '')) throw new DemoError('demo_object_not_found');
      const root = await realpath(config.dist), file = await realpath(path.join(root, target));
      if (!file.startsWith(root + path.sep) || !(await stat(file)).isFile()) throw new DemoError('demo_object_not_found');
      res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
      if (target !== 'demo.html') res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      if (req.method === 'HEAD') res.end(); else await pipeline(createReadStream(file), res);
    } catch (error) {
      if (!abort.signal.aborted && !res.headersSent && !res.destroyed) {
        const e = error instanceof DemoError ? error : error?.code === 'ENOENT' ? new DemoError('demo_object_not_found') : new DemoError();
        if (e.status === 401 || e.status === 410) res.setHeader('Set-Cookie', clearVisitorCookie());
        if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter));
        json(res, e.status, errorDTO(e));
      }
    } finally {
      if (counted) active--;
      if (streamKey) { const n = streams.get(streamKey) - 1; if (n) streams.set(streamKey, n); else streams.delete(streamKey); }
      observe({ event: 'request', status: res.statusCode, durationMs: performance.now() - started });
    }
  });
  // A bounded 10 MiB upload must remain usable on ordinary upstream links. Byte and
  // concurrency limits remain the primary admission bounds; the deadline prevents hangs.
  server.requestTimeout = 60000; server.headersTimeout = 10000; server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 32;
  return server;
}
