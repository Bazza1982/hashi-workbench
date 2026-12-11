// /hashideploy fetches, verifies and prepares before it answers, so Workbench
// asks for 120 s. Waiting longer here is not enough: the Remote paces the
// relayed route with its own budget, so the same request has to declare the
// deadline it needs, or the command is cut at the route default and the
// composer reports a timeout it cannot tell apart from a dropped socket.
//
// This drives the real proxy route through the real gateway client against a
// Remote that applies HASHI's rule -- declared budget clamped to a ceiling,
// route default otherwise -- with both windows shortened so that crossing the
// default is observable without a 30 s wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { handleCommandUIProxy } from './command_ui_proxy.js';
import { HASHI_GATEWAY_BUDGET_HEADER, HashiGatewayClient } from './hashi_connections.js';

const DEFAULT_WINDOW_MS = 200;
const MAX_WINDOW_MS = 1_200;
const COMMAND_WORK_MS = 500;
const connection = { id: 'test', display_name: 'REMOTE', remote_url: 'http://127.0.0.1:0', enabled: true };

function commandBody(command, op = 'open') {
  return {
    command,
    command_ui: {
      version: 1, op, client_id: 'clientabcdefghijkl', request_id: 'requestabcdefghijk',
      connection_id: 'test', ui_locale: 'zh-CN',
    },
  };
}

function responseSink() {
  return { statusCode: 200, headers: {},
    status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[key] = value; return this; },
    json(payload) { this.payload = payload; return this; } };
}

function request(payload) {
  return { body: payload, params: { agentId: 'agent' }, headers: {
    'content-type': 'application/json', 'x-hashi-command-ui': '1', 'sec-fetch-site': 'same-origin',
  } };
}

async function remoteFixture(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    const declared = Number(req.headers[HASHI_GATEWAY_BUDGET_HEADER]);
    const window = Number.isFinite(declared) && declared > 0
      ? Math.min(declared, MAX_WINDOW_MS)
      : DEFAULT_WINDOW_MS;
    seen.push({ declared: req.headers[HASHI_GATEWAY_BUDGET_HEADER] ?? null, window });
    setTimeout(() => {
      if (COMMAND_WORK_MS > window) {
        // HASHI answers its own deadline with an unconfirmed failure, not a menu.
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'workbench_gateway_timeout', effect: 'unconfirmed' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, command_ui_version: 1, commands: [] }));
    }, COMMAND_WORK_MS);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  connection.remote_url = `http://127.0.0.1:${server.address().port}`;
  return seen;
}

function gatewayFor(connection) {
  const registry = {
    env: {},
    active: () => connection,
    get: () => connection,
    sharedToken: () => 'synthetic-shared-token',
    adminToken: () => '',
  };
  return { registry, gateway: new HashiGatewayClient({ registry, fromInstance: 'WB', timeoutMs: 5_000 }) };
}

test('a long command crosses the Remote default budget and comes back with a receipt', async (t) => {
  const seen = await remoteFixture(t);
  const { registry, gateway } = gatewayFor(connection);

  const res = responseSink();
  const started = Date.now();
  await handleCommandUIProxy(request(commandBody('/hashideploy')), res, { registry, gateway });
  const elapsed = Date.now() - started;

  assert.equal(res.statusCode, 200, 'the receipt arrives instead of a timeout');
  assert.equal(res.payload.ok, true);
  assert.ok(elapsed >= COMMAND_WORK_MS, `the wait crossed the Remote default (${elapsed} ms)`);
  assert.equal(seen[0].declared, '120000', 'the request declares the deadline it asked for');
  assert.ok(seen[0].window > DEFAULT_WINDOW_MS, 'the Remote paced it with the declared budget');
});

test('an ordinary command keeps the Remote default and is still cut there', async (t) => {
  const seen = await remoteFixture(t);
  const { registry, gateway } = gatewayFor(connection);

  const res = responseSink();
  await handleCommandUIProxy(request(commandBody('/model')), res, { registry, gateway });

  assert.notEqual(res.statusCode, 200, 'no widened window was bought for a light command');
  assert.equal(seen[0].declared, null, 'nothing is declared when the call keeps the default');
  assert.equal(seen[0].window, DEFAULT_WINDOW_MS);
});

test('the declared budget travels on the request that needs it, not on the connection', async (t) => {
  const seen = await remoteFixture(t);
  const { registry, gateway } = gatewayFor(connection);

  await handleCommandUIProxy(request(commandBody('/hashideploy')), responseSink(), { registry, gateway });
  await handleCommandUIProxy(request(commandBody('/model')), responseSink(), { registry, gateway });

  assert.deepEqual(seen.map((entry) => entry.declared), ['120000', null]);
});
