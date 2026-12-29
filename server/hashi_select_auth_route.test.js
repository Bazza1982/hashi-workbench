import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Selection is the entry where an operator learns a credential is wrong. These
// tests drive the real route (server/index.js) against a simulated local Remote
// so a blanket "503 connection unavailable" cannot come back.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'route-exchange-shared-token';

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (!value || typeof value !== 'object' || JSON.isRawJSON(value)) return JSON.stringify(value);
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

function signedResponse(body, nonce) {
  const digest = createHmac('sha256', TOKEN).update(`${nonce}\n${canonical(body)}`).digest('hex');
  return Response.json({ ...body, response_auth: { scheme: 'hashi-shared-response-v1', request_nonce: nonce, digest } });
}

const relayPeer = () => ({
  instance_id: 'studio',
  status: 'unverified',
  recovery: 'unverified',
  forward: null,
  reverse: null,
  route: {
    schema_version: 1, route: 'exchange_relay', relay_state: 'ok', quality: 'nominal',
    switch_back_pending: false, samples_remaining: 0, reason: 'lan_unavailable_relay_fallback',
  },
});

/** A stand-in for the local HASHI Remote loopback endpoints. */
async function startLocalRemote(t, { directoryStatus = 200, forwardStatus = 200 } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    seen.push(`${req.method} ${url.pathname}`);
    if (url.pathname === '/exchange/connectivity/status') {
      if (directoryStatus !== 200) {
        res.writeHead(directoryStatus, { 'Content-Type': 'text/plain' });
        res.end('denied');
        return;
      }
      const nonce = String(req.headers['x-hashi-nonce'] || '');
      const body = {
        schema_version: 1, available: true, peers: [relayPeer()],
        response_auth: (() => {
          const payload = { schema_version: 1, available: true, peers: [relayPeer()] };
          const digest = createHmac('sha256', TOKEN)
            .update(`${nonce}\n${canonical(payload)}`).digest('hex');
          return { scheme: 'hashi-shared-response-v1', request_nonce: nonce, digest };
        })(),
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }
    if (url.pathname === '/exchange/relay/forward') {
      res.writeHead(forwardStatus, { 'Content-Type': 'text/plain' });
      res.end('denied');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"ok":false}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

async function bootWorkbench(t, { localUrl, sharedToken = TOKEN }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-select-auth-'));
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'connections.json'), JSON.stringify({
    schema_version: 1,
    active_connection: 'hashi-local',
    connections: [
      { id: 'hashi-local', display_name: 'LOCAL', remote_url: localUrl },
      { id: 'studio', display_name: 'STUDIO', remote_url: localUrl, transport: 'exchange' },
    ],
  }));
  const reserve = http.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise((resolve) => reserve.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    PORT: String(port),
    BRIDGE_U_API: '',
    HASHI_REMOTE_URL: '',
    HASHI_WORKBENCH_STATE_DIR: stateDir,
    HASHI_WORKBENCH_DATA_DIR: path.join(root, 'data'),
    HASHI_WORKBENCH_OBSERVABILITY_DIR: path.join(root, 'logs'),
  };
  for (const name of ['HASHI_WORKBENCH_CONNECTIONS_JSON', 'HASHI_WORKBENCH_CONNECTIONS_FILE',
    'HASHI_WORKBENCH_CONNECTION_ADMIN_TOKENS_JSON']) delete env[name];
  if (sharedToken) env.HASHI_REMOTE_SHARED_TOKEN = sharedToken;
  else delete env.HASHI_REMOTE_SHARED_TOKEN;
  let output = '';
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const deadline = Date.now() + 30_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(output);
    try {
      if ((await fetch(`${origin}/api/hashi/connections`)).ok) { ready = true; break; }
    } catch { /* still booting */ }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(ready, true, output);
  return { origin, output: () => output };
}

async function select(origin, id) {
  const response = await fetch(`${origin}/api/hashi/connections/${id}/select`, { method: 'POST' });
  return { status: response.status, body: await response.json() };
}

test('selecting keeps a directory credential refusal as 401, never 503', async (t) => {
  const remote = await startLocalRemote(t, { directoryStatus: 401 });
  const app = await bootWorkbench(t, { localUrl: remote.url });
  const refused = await select(app.origin, 'studio');
  assert.equal(refused.status, 401, app.output());
  assert.equal(refused.body.error_code, 'hashi_exchange_relay_unauthorized');
});

test('selecting keeps a relay forward refusal as 403, never 503', async (t) => {
  const remote = await startLocalRemote(t, { directoryStatus: 200, forwardStatus: 403 });
  const app = await bootWorkbench(t, { localUrl: remote.url });
  const refused = await select(app.origin, 'studio');
  assert.equal(refused.status, 403, app.output());
  assert.equal(refused.body.error_code, 'hashi_exchange_relay_forbidden');
});

test('selecting without a shared token answers 401, never 503', async (t) => {
  const remote = await startLocalRemote(t, { directoryStatus: 200, forwardStatus: 200 });
  const app = await bootWorkbench(t, { localUrl: remote.url, sharedToken: '' });
  const refused = await select(app.origin, 'studio');
  assert.equal(refused.status, 401, app.output());
  assert.equal(refused.body.error_code, 'hashi_shared_token_missing');
});
