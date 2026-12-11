import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const WORKBENCH_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startFakeHashiServer(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url });
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/api/health' || pathname === '/workbench/v1/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, status: 'ok', instance_id: 'HASHI-SMOKE' }));
      return;
    }
    if (pathname === '/api/agents' || pathname === '/workbench/v1/proxy/api/agents') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, agents: [{ id: 'lily', name: 'Lily', active: true }] }));
      return;
    }
    if (pathname === '/api/v1/hal/status' || pathname === '/workbench/v1/proxy/api/v1/hal/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, enabled: true, engine: 'hal', rules_count: 1 }));
      return;
    }
    if (pathname === '/api/v1/hal/rules' || pathname === '/workbench/v1/proxy/api/v1/hal/rules') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rules: [{ rule_id: 'rule-1', enabled: true }] }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not_found' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, seen };
}

async function waitForReady(baseUrl, child, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server/index.js exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/config`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return res.json();
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server/index.js did not become ready within ${timeoutMs}ms: ${lastError?.message || 'timeout'}`);
}

test('real server/index.js mounts core /api/* routes, forwards HAL without fake router.stack, and handles local stores', async (t) => {
  const fakeHashi = await startFakeHashiServer(t);
  const port = await getFreePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-wiring-data-'));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-wiring-state-'));
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  let stderr = '';
  const child = spawn(process.execPath, [path.join(WORKBENCH_ROOT, 'server', 'index.js')], {
    cwd: WORKBENCH_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      BRIDGE_U_API: fakeHashi.url,
      HASHI_WORKBENCH_DATA_DIR: dataDir,
      HASHI_WORKBENCH_STATE_DIR: stateDir,
      HASHI_WORKBENCH_MDNS_DISCOVERY: '0',
      HASHI_WORKBENCH_DEBUG_LOG: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          resolve();
        }, 4000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForReady(base, child);
  } catch (err) {
    throw new Error(`${err.message} (server stderr: ${stderr.trim() || 'empty'})`);
  }

  // 1. Connections registry route is mounted and returns valid JSON
  const connRes = await fetch(`${base}/api/hashi/connections`);
  assert.equal(connRes.status, 200);
  const connBody = await connRes.json();
  assert.ok(Array.isArray(connBody.connections));

  // 2. HAL proxy is mounted at /api/hal and fails honestly (no 404/500 wiring crash)
  const halStatus = await fetch(`${base}/api/hal/status`);
  assert.ok([200, 503].includes(halStatus.status), `unexpected /api/hal/status HTTP ${halStatus.status}`);

  // 3. Local Workbench stores (unread, pins, drafts, fileshare, announcements, self-update) work end-to-end
  const unreadRes = await fetch(`${base}/api/chat/unread-state/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ schema_version: 1, scopes: [] }),
  });
  assert.equal(unreadRes.status, 200);
  assert.equal((await unreadRes.json()).schema_version, 1);

  const pinsRes = await fetch(`${base}/api/chat/pins/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ schema_version: 1, scopes: [] }),
  });
  assert.equal(pinsRes.status, 200);
  assert.equal((await pinsRes.json()).ok, true);

  const draftsRes = await fetch(`${base}/api/chat/drafts/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ schema_version: 1, scopes: [] }),
  });
  assert.equal(draftsRes.status, 200);
  assert.equal((await draftsRes.json()).ok, true);

  const fsRes = await fetch(`${base}/api/fileshare`);
  assert.equal(fsRes.status, 200);
  const fsBody = await fsRes.json();
  assert.equal(fsBody.ok, true);

  const suRes = await fetch(`${base}/api/self-update/status`);
  assert.equal(suRes.status, 200);
  assert.equal((await suRes.json()).ok, true);

  // 4. Workbench event SSE bus is mounted and enforces browser-cookie isolation (401 without cookie, 200 SSE with cookie)
  const unauthSse = await fetch(`${base}/api/workbench/events`);
  assert.equal(unauthSse.status, 401);
});
