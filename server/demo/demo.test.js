import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDemoServer } from './server.js';
import { loadDemoConfig } from './config.js';
import { visitorCookie, readVisitor } from './cookie.js';
import { HashiDemoClient } from './hashiClient.js';
import { makeDemoObserver } from './observability.js';
import { fixtureConfig, startFakeHashi } from '../../tests/demo-e2e/fakeHashi.js';
import { projectConfig, projectResponse, matchRoute } from '../../shared/demo_protocol.js';

async function setup(t, { profile } = {}) {
  const fake = await startFakeHashi(), logs = [], dist = await mkdtemp(path.join(os.tmpdir(), 'hashi-demo-'));
  await writeFile(path.join(dist, 'demo.html'), '<!doctype html><title>Demo test</title>');
  await writeFile(path.join(dist, '.env'), 'SECRET_DISK_MARKER');
  const profilePath = profile === undefined ? undefined : path.join(dist, 'site-profile.json');
  if (profilePath) await writeFile(profilePath, JSON.stringify(profile));
  const config = { publicOrigin: 'https://demo.example.test', publicHost: 'demo.example.test', apiOrigin: fake.origin, token: fake.token,
    dist, profilePath, profileRequired: Boolean(profilePath), maxActive: 256, maxStreamsPerVisitor: 3, upstreamTimeoutMs: 1000 };
  const client = new HashiDemoClient(config), server = createDemoServer(config, { client, observe: makeDemoObserver(s => logs.push(s)) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fake.close(); await rm(dist, { recursive: true, force: true }); });
  function request(target, { method = 'GET', body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body);
      const req = http.request({ host: '127.0.0.1', port: server.address().port, path: target, method,
        headers: { Host: config.publicHost, ...(method === 'GET' ? {} : { Origin: config.publicOrigin, 'X-Hashi-Demo-Client': 'browser-v1', 'Content-Type': 'application/json' }), ...(payload === undefined ? {} : { 'Content-Length': Buffer.byteLength(payload) }), ...headers } }, res => {
        let text = ''; res.on('data', b => text += b); res.on('end', () => { let data; try { data = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, data, text }); });
      }); req.on('error', reject); req.end(payload);
    });
  }
  async function visitor() { const r = await request('/api/demo/bootstrap', { method: 'POST', body: { locale: 'en' } }); assert.equal(r.status, 201); return { ...r.data, cookie: r.headers['set-cookie'][0].split(';')[0] }; }
  return { fake, logs, config, client, server, request, visitor, dist, profilePath };
}

test('configuration rejects unsafe origins, placeholder tokens and non-loopback listeners', () => {
  const env = { HASHI_DEMO_API_ORIGIN: 'http://127.0.0.1:9001', HASHI_DEMO_PUBLIC_ORIGIN: 'https://demo.example.test', HASHI_DEMO_SERVICE_TOKEN: 'a'.repeat(43) };
  assert.equal(loadDemoConfig(env).host, '127.0.0.1');
  for (const patch of [{ HASHI_DEMO_API_ORIGIN: 'http://example.test' }, { HASHI_DEMO_PUBLIC_ORIGIN: 'http://example.test' },
    { HASHI_DEMO_SERVICE_TOKEN: 'replace'.repeat(10) }, { HASHI_DEMO_HOST: '0.0.0.0' },
    { HASHI_DEMO_PUBLIC_ORIGIN: 'https://user:pass@demo.example.test' }, { HASHI_DEMO_PROFILE: 'relative-profile.json' }])
    assert.throws(() => loadDemoConfig({ ...env, ...patch }));
});
test('Profile endpoint serves the default and reloads a Site Profile without rebuilding', async t => {
  const defaults = await setup(t);
  const defaultProfile = await defaults.request('/profile.json');
  assert.equal(defaultProfile.status, 200);
  assert.equal(defaultProfile.data.id, 'hashi-demo');
  assert.equal(defaultProfile.data.copy['zh-CN'].welcome, '您好，想了解些什么？');

  const custom = await setup(t, { profile: {
    version: 1, id: 'barry-li-q-and-a', brand: { primary: 'Barry Li', accent: 'Q&A' },
    copy: { en: { title: 'Barry Li Q&A', welcome: 'How can I help?' } },
  } });
  const first = await custom.request('/profile.json');
  assert.equal(first.status, 200);
  assert.equal(first.data.brand.primary, 'Barry Li');
  assert.equal(first.data.copy.en.title, 'Barry Li Q&A');

  await writeFile(custom.profilePath, JSON.stringify({
    version: 1, id: 'climate-questions', brand: { primary: 'Climate', accent: 'Questions' },
    copy: { en: { title: 'Climate Questions', welcome: 'Ask about climate change.' } },
  }));
  const updated = await custom.request('/profile.json');
  assert.equal(updated.status, 200);
  assert.equal(updated.data.id, 'climate-questions');
  assert.equal(updated.data.copy.en.welcome, 'Ask about climate change.');
});
test('invalid configured Profile content is unavailable without disclosure', async t => {
  const s = await setup(t, { profile: {
    version: 1, id: 'barry-li-q-and-a', copy: { en: { unknown_copy_key: 'PRIVATE_PROFILE_TEXT' } },
  } });
  const response = await s.request('/profile.json');
  assert.equal(response.status, 503);
  assert(!response.text.includes('PRIVATE_PROFILE_TEXT'));
});
test('Shared Demo v2 advertises bounded uploads and recognizes the attachment lifecycle', () => {
  const config = projectConfig({ ...fixtureConfig, version: 2,
    capabilities: { ...fixtureConfig.capabilities, uploads: true },
    limits: { ...fixtureConfig.limits, max_attachments_per_message: 4,
      max_attachment_bytes: 10 * 1024 * 1024, max_total_attachment_bytes_per_message: 20 * 1024 * 1024 } });
  assert.equal(config.version, 2); assert.equal(config.capabilities.uploads, true);
  assert.equal(matchRoute('POST', '/api/demo/sessions/session_a/attachments').name, 'stageAttachment');
  assert.equal(matchRoute('PUT', '/api/demo/sessions/session_a/attachments/attachment_a/content').name, 'uploadAttachment');
  assert.equal(matchRoute('POST', '/api/demo/sessions/session_a/attachments/attachment_a/commit').name, 'commitAttachment');
});
test('cookie uses remaining lifetime and rejects duplicate or malformed visitor values', () => {
  const token = 'a'.repeat(43), now = Date.now(), cookie = visitorCookie(token, new Date(now + 3500).toISOString(), now);
  assert.match(cookie, /Secure; HttpOnly; SameSite=Lax; Max-Age=3$/); assert.doesNotMatch(cookie, /Domain=/);
  assert.throws(() => visitorCookie(token, new Date(now - 1).toISOString(), now));
  assert.throws(() => readVisitor(`__Host-hashi-demo=${token}; __Host-hashi-demo=${token}`));
});
test('public page/config/health allocate no visitor, normal routes and source files are inaccessible', async t => {
  const s = await setup(t);
  for (const p of ['/', '/healthz', '/api/demo/config']) assert.equal((await s.request(p)).status, 200);
  for (const p of ['/api/agents', '/api/admin/add-agent', '/api/v1/sessions', '/api/hashi/connections', '/api/mcp', '/api/canvas', '/api/demo/me/extra', '/.env', '/state/a', '/src/demo-main.jsx', '/assets/../.env', '/%2e%2e/.env'])
    assert.equal((await s.request(p)).status, 404, p);
  assert.equal(s.fake.leases.size, 0); assert(s.fake.calls.every(c => c.path === '/api/demo/config'));
});
test('bootstrap sets HttpOnly cookie and strips private fields and header injection', async t => {
  const s = await setup(t);
  const a = await s.visitor();
  assert.equal(a.visitor_token, undefined); assert.match(a.cookie, /^__Host-hashi-demo=/);
  const r = await s.request('/api/demo/me', { headers: { Cookie: a.cookie, 'X-Hashi-Demo-Service-Token': 'FORGED', 'X-Hashi-Demo-Visitor': 'FORGED', 'CF-Connecting-IP': '1.2.3.4' } });
  assert.equal(r.status, 200); assert.equal(r.data.lease_epoch, a.lease_epoch);
  const call = s.fake.calls.at(-1); assert.equal(call.headers['x-hashi-demo-service-token'], s.fake.token);
  assert.equal(call.headers['x-hashi-demo-visitor'], a.cookie.split('=')[1]); assert.equal(call.headers['cf-connecting-ip'], undefined);
  assert.equal(r.headers['cache-control'], 'no-store'); assert(!s.logs.join('').includes(s.fake.token));
});
test('Origin, CSRF, schema and body size reject writes before backend execution', async t => {
  const s = await setup(t), a = await s.visitor(), path = `/api/demo/sessions/${a.sessions[0].id}/runs`;
  const base = { method: 'POST', body: { idempotency_key: 'abcdefghijklmnop', text: 'hello', attachments: [] }, headers: { Cookie: a.cookie, 'X-Hashi-Demo-CSRF': a.csrf_token } };
  const before = s.fake.calls.length;
  assert.equal((await s.request(path, { ...base, headers: { ...base.headers, Origin: 'https://evil.example.test' } })).status, 403);
  assert.equal((await s.request(path, { ...base, headers: { Cookie: a.cookie } })).status, 403);
  assert.equal((await s.request(path, { ...base, body: { ...base.body, model: 'bad' } })).status, 400);
  assert.equal((await s.request(path, { ...base, body: { ...base.body, text: '🙂'.repeat(4001) } })).status, 413);
  assert.equal((await s.request(path, { ...base, body: { ...base.body, text: ' '.repeat(33000) } })).status, 413);
  assert.equal(s.fake.calls.length, before);
  assert.equal((await s.request(path, { ...base, body: { ...base.body, text: '🙂'.repeat(4000) } })).status, 202);
});
test('same-IP visitors remain distinct; exchanged session/run IDs are rejected', async t => {
  const s = await setup(t), a = await s.visitor(), b = await s.visitor();
  assert.notEqual(a.lease_epoch, b.lease_epoch); assert.notEqual(a.agent.id, b.agent.id);
  assert.equal((await s.request(`/api/demo/sessions/${b.sessions[0].id}/snapshot`, { headers: { Cookie: a.cookie } })).status, 404);
});
test('same message retry uses one run, different payload returns conflict', async t => {
  const s = await setup(t), a = await s.visitor(), p = `/api/demo/sessions/${a.sessions[0].id}/runs`;
  const options = { method: 'POST', headers: { Cookie: a.cookie, 'X-Hashi-Demo-CSRF': a.csrf_token }, body: { idempotency_key: 'abcdefghijklmnop', text: '/reboot is ordinary text', attachments: [] } };
  const one = await s.request(p, options), two = await s.request(p, options);
  assert.equal(one.status, 202); assert.equal(one.data.run_id, two.data.run_id); assert.equal(two.data.replayed, true);
  assert.equal((await s.request(p, { ...options, body: { ...options.body, text: 'different' } })).status, 409);
});
test('attachment bytes stay on the bounded binary route and the Run receives only their id', async t => {
  const s = await setup(t), a = await s.visitor(), sid = a.sessions[0].id;
  const bytes = Buffer.from('\x89PNG\r\n\x1a\ndemo');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const common = { Cookie: a.cookie, 'X-Hashi-Demo-CSRF': a.csrf_token };
  const staged = await s.request(`/api/demo/sessions/${sid}/attachments`, { method: 'POST', headers: common,
    body: { filename: 'demo.png', media_type: 'image/png', size_bytes: bytes.length, sha256 } });
  assert.equal(staged.status, 201); const aid = staged.data.attachment.attachment_id;
  assert.equal(staged.text.includes(sha256), false);
  const uploaded = await s.request(`/api/demo/sessions/${sid}/attachments/${aid}/content`, { method: 'PUT', body: bytes,
    headers: { ...common, 'Content-Type': 'application/octet-stream' } });
  assert.equal(uploaded.status, 200); assert.equal(uploaded.data.attachment.uploaded, true);
  assert.equal((await s.request(`/api/demo/sessions/${sid}/attachments/${aid}/commit`, { method: 'POST', body: {}, headers: common })).status, 200);
  const run = await s.request(`/api/demo/sessions/${sid}/runs`, { method: 'POST', headers: common,
    body: { idempotency_key: 'attachmentrun0001', text: '', attachments: [{ attachment_id: aid }] } });
  assert.equal(run.status, 202);
  const message = [...s.fake.leases.values()][0].sessions[0].messages[0];
  assert.deepEqual(message.attachments.map(item => item.attachment_id), [aid]);
});
test('end and expiry clear cookie and never restore another identity', async t => {
  const s = await setup(t), a = await s.visitor();
  const ended = await s.request('/api/demo/me', { method: 'DELETE', body: {}, headers: { Cookie: a.cookie, 'X-Hashi-Demo-CSRF': a.csrf_token } });
  assert.equal(ended.status, 202); assert.match(ended.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal((await s.request('/api/demo/me', { headers: { Cookie: a.cookie } })).status, 401);
  const b = await s.visitor(); s.fake.leases.values().next().value.expires = new Date(0).toISOString();
  const expired = await s.request('/api/demo/me', { headers: { Cookie: b.cookie } });
  assert.equal(expired.status, 410); assert.match(expired.headers['set-cookie'][0], /Max-Age=0/);
});
test('normal/unsafe backend config fails closed; redirects never forward credentials', async t => {
  const s = await setup(t); s.fake.knobs.config.capabilities.tools = true;
  assert.equal((await s.request('/api/demo/config')).status, 503); assert.equal(s.fake.leases.size, 0);
  let redirected = false; const trap = http.createServer((req, res) => { redirected = true; res.end('{}'); });
  await new Promise(resolve => trap.listen(0, '127.0.0.1', resolve)); t.after(() => trap.close());
  s.fake.knobs.inject = (req, res) => { res.writeHead(302, { Location: `http://127.0.0.1:${trap.address().port}` }); res.end(); return true; };
  assert.equal((await s.request('/api/demo/config')).status, 503); assert.equal(redirected, false);
});
test('DTO whitelist drops diagnostics; unsafe event categories and overlarge pages fail', () => {
  const d = { ok: true, session_id: 's', lease_epoch: 'l', cursor: 'c', messages: [{ message_id: 'm', role: 'assistant', text: 'safe', private: 'PRIVATE' }], activity: null, has_more: false, debug: 'PRIVATE' };
  assert(!JSON.stringify(projectResponse('snapshot', d)).includes('PRIVATE'));
  assert.throws(() => projectResponse('events', { ...d, events: [{ event_id: 'e', sequence: 1, lease_epoch: 'l', session_id: 's', kind: 'tool.call' }] }));
  assert.throws(() => projectResponse('snapshot', { ...d, messages: Array(101).fill(d.messages[0]) }));
  assert.throws(() => matchRoute('GET', '/api/demo/config?upstream=http://evil'));
});
test('observer never emits arbitrary fields or credential/body markers', () => {
  const lines = [], observe = makeDemoObserver(x => lines.push(x));
  observe({ event: 'request', status: 200, durationMs: 1, text: 'SENSITIVE', token: 'SENSITIVE', error: 'SENSITIVE' });
  assert(!lines.join('').includes('SENSITIVE'));
});

test('malformed or excessive upstream JSON is rejected without disclosing its contents', async t => {
  const s = await setup(t);
  s.fake.knobs.inject = (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('PRIVATE_UPSTREAM_BODY_NOT_JSON'); return true; };
  const r = await s.request('/api/demo/config'); assert.equal(r.status, 503); assert(!r.text.includes('PRIVATE_UPSTREAM_BODY'));
  s.fake.knobs.inject = (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ x: 'a'.repeat(1048577) })); return true; };
  assert.equal((await s.request('/api/demo/config')).status, 503);
});
test('long-poll disconnect aborts upstream and stream slots remain bounded', async t => {
  const s = await setup(t), a = await s.visitor(); let entered = 0, disconnected = 0;
  s.fake.knobs.inject = (req, res) => {
    if (!req.url.includes('/events')) return false;
    entered++; res.on('close', () => disconnected++); return true;
  };
  const open = () => { const req = http.request({ host: '127.0.0.1', port: s.server.address().port,
    path: `/api/demo/sessions/${a.sessions[0].id}/events?cursor=start&wait_seconds=20`,
    headers: { Host: s.config.publicHost, Cookie: a.cookie } }); req.on('error', () => {}); req.end(); return req; };
  const pending = [open(), open(), open()];
  for (let i = 0; i < 40 && entered < 3; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(entered, 3);
  const busy = await s.request(`/api/demo/sessions/${a.sessions[0].id}/events`, { headers: { Cookie: a.cookie } });
  assert.equal(busy.status, 429);
  for (const req of pending) req.destroy();
  for (let i = 0; i < 40 && disconnected < 3; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(disconnected, 3);
});
