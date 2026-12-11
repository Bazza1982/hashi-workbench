// An "Ignore" and a health read both belong to the HASHI connection they were
// taken from. A read that lands after the operator switched to another HASHI
// must not be re-stamped with the new connection's identity: doing so lets a
// click on the old instance's alert silence the new instance's report of the
// same code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ALPHA_SUMMARY = 'Alpha: remote supervisor failed to start.';
const BETA_SUMMARY = 'Beta: remote supervisor failed to start.';

function issueFor(summary) {
  return {
    code: 'remote_supervisor_start_failed',
    component: 'remote',
    severity: 'warning',
    summary,
    details: { agents: ['kqs'], lifecycle_action: 'supervisor_start_failed' },
  };
}

function healthFor(instanceId, summary) {
  return {
    ok: true,
    kernel_pid: 4242,
    instance_id: instanceId,
    agents: [],
    issues: [issueFor(summary)],
  };
}

// A stand-in HASHI. Health answers can be held: `hold()` makes every /api/health
// wait until `release()`, so a read can be caught in flight while the operator
// switches connections.
async function startStub(health) {
  const state = { waiting: 0, requests: 0 };
  let hold = false;
  const pending = [];
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/workbench/v1/status')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, instance: { hashi_status: 'running' } }));
      return;
    }
    if (req.url.startsWith('/workbench/v1/proxy/api/health')) {
      state.requests += 1;
      const answer = () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(health));
      };
      if (hold) {
        state.waiting += 1;
        pending.push(() => { state.waiting -= 1; answer(); });
        return;
      }
      answer();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"ok":false}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    hold() { hold = true; },
    release() {
      hold = false;
      pending.splice(0).forEach(fn => fn());
    },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

async function waitFor(predicate, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('a health read caught in flight by a connection switch is not stamped with the new one', async t => {
  const alpha = await startStub(healthFor('alpha-kernel', ALPHA_SUMMARY));
  const beta = await startStub(healthFor('beta-kernel', BETA_SUMMARY));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-issue-source-'));
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'connections.json'), JSON.stringify({
    schema_version: 1,
    active_connection: 'alpha',
    connections: [
      { id: 'alpha', display_name: 'Alpha', remote_url: alpha.url },
      { id: 'beta', display_name: 'Beta', remote_url: beta.url },
    ],
  }));
  const reserve = http.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  let child;
  let output = '';
  t.after(async () => {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    await alpha.close();
    await beta.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const env = { ...process.env, PORT: String(port), BRIDGE_U_API: '', HASHI_REMOTE_URL: '',
    HASHI_WORKBENCH_STATE_DIR: stateDir, HASHI_WORKBENCH_DATA_DIR: path.join(root, 'data'),
    HASHI_WORKBENCH_OBSERVABILITY_DIR: path.join(root, 'logs'),
    HASHI_REMOTE_SHARED_TOKEN: 'synthetic-shared-token-0001' };
  for (const name of ['HASHI_WORKBENCH_CONNECTIONS_JSON', 'HASHI_WORKBENCH_CONNECTIONS_FILE',
    'HASHI_WORKBENCH_CONNECTION_ADMIN_TOKENS_JSON']) delete env[name];
  child = spawn(process.execPath, ['server/index.js'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const deadline = Date.now() + 20000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(output);
    try { if ((await fetch(`${origin}/api/hashi/connections`)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(ready, true, output);
  const issues = async () => {
    const response = await fetch(`${origin}/api/system/issues`);
    return { status: response.status, body: await response.json() };
  };

  const first = await issues();
  assert.equal(first.status, 200, output);
  assert.equal(first.body.issues.length, 1);
  assert.equal(first.body.issues[0].summary, ALPHA_SUMMARY);
  const alphaInstance = first.body.issues[0].instance;
  assert.match(alphaInstance, /^issue-[0-9a-f]{40}$/, alphaInstance);

  // Catch one health read in flight, then switch connections underneath it.
  alpha.hold();
  const inflight = fetch(`${origin}/api/system/issues`).then(async response => ({
    status: response.status, body: await response.json(),
  }));
  await waitFor(() => alpha.state.waiting > 0, 'the alpha health read to reach the instance');
  const selected = await fetch(`${origin}/api/hashi/connections/beta/select`, { method: 'POST' });
  assert.equal(selected.status, 200, output + await selected.text());
  alpha.release();

  const landed = await inflight;
  assert.equal(landed.status, 200, output);
  assert.equal(landed.body.issues.length, 1, 'the new selection answers for itself');
  assert.equal(landed.body.issues[0].summary, BETA_SUMMARY,
    'the read that landed after the switch must not be answered for by the old instance');
  // The fingerprint is opaque now (a fixed-length hash of the full identity), so
  // the evidence that this read belongs to beta is that it is not the occurrence
  // alpha was handed, and that beta accepts it below while refusing alpha's.
  assert.notEqual(landed.body.issues[0].instance, alphaInstance,
    'the read that landed after the switch carries its own occurrence');

  // The old instance's stamp is not honoured on the new connection, and the new
  // connection's own report can still be ignored.
  const crossed = await fetch(`${origin}/api/system/issues/dismiss`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ instance: alphaInstance, code: 'remote_supervisor_start_failed', component: 'remote' }),
  });
  assert.equal(crossed.status, 409);
  assert.equal((await crossed.json()).error_code, 'issue_occurrence_not_active');
  assert.equal((await issues()).body.issues.length, 1, 'the new connection keeps reporting its alert');

  const dismissed = await fetch(`${origin}/api/system/issues/dismiss`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      instance: landed.body.issues[0].instance,
      code: 'remote_supervisor_start_failed',
      component: 'remote',
    }),
  });
  assert.equal(dismissed.status, 200, await dismissed.text());
  assert.deepEqual((await issues()).body.issues, [], 'the occurrence the operator saw is the one that quieted');
});
