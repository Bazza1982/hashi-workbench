import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';

import express from 'express';

import { createRebootStatusRouter } from './reboot_status_routes.js';
import { observeRebootConnection } from './reboot_connection_observation.js';
import { legacyBridgeRequest } from './hashi_legacy_bridge.js';

/**
 * The reboot status entry is read exactly when the Remote is restarting, so
 * these are entry tests: a real Express app, the real router, and only the
 * upstream replaced.
 */
async function fixture(t, {
  send,
  timeoutMs = 150,
  connections = { hashi8: { id: 'hashi8', enabled: true } },
  observe = async (payload) => payload,
} = {}) {
  const calls = [];
  const recorded = [];
  const app = express();
  app.use('/api/runtime', createRebootStatusRouter({
    connectionFor(id) {
      const connection = connections[String(id).toLowerCase()];
      if (!connection) {
        throw Object.assign(new Error('HASHI connection was not found.'), {
          code: 'hashi_connection_not_found', status: 404,
        });
      }
      return connection;
    },
    sendFor(connection) {
      return async (path, options) => {
        calls.push({ path, options, connection: connection?.id ?? null });
        return send(path, options, connection);
      };
    },
    observe,
    timeoutMs,
    record: (name, fields, options) => recorded.push({ name, fields, severity: options?.severity }),
    sendError(res, error) {
      const status = Number(error?.status) || 500;
      return res.status(status).json({
        ok: false,
        error_code: error?.code || 'hashi_connection_failed',
        error: String(error?.message || error),
      });
    },
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/runtime/reboot/operations`;
  return {
    calls,
    recorded,
    get: (query = '?connection_id=hashi8') => fetch(`${base}${query}`, { signal: AbortSignal.timeout(10_000) }),
    getOne: (id = 'op-1', query = '?agent_id=kurage&after_sequence=0&connection_id=hashi8') => fetch(
      `${base}/${id}${query}`, { signal: AbortSignal.timeout(10_000) },
    ),
  };
}

/** A body that sends a prefix and then holds the socket open forever. */
function stalledBody(prefix = '{"ok":true,"operations":[') {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode(prefix)); },
  });
}

test('a healthy reboot status is passed through unchanged', async (t) => {
  const payload = { ok: true, operations: [{ operation_id: 'op-1', status: 'running' }] };
  const { get, recorded } = await fixture(t, { send: async () => Response.json(payload) });
  const response = await get();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), payload);
  assert.equal(recorded.length, 0, 'a healthy answer must not be logged as a failure');
});

test('a business 4xx from the Remote is preserved, not rewritten as unavailable', async (t) => {
  const { get } = await fixture(t, {
    send: async () => Response.json({ ok: false, error_code: 'reboot_operation_unknown' }, { status: 404 }),
  });
  const response = await get();
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error_code, 'reboot_operation_unknown');
});

test('an HTML gateway page during a restart answers a controlled 503', async (t) => {
  const { get, recorded } = await fixture(t, {
    send: async () => new Response('<html>502 Bad Gateway</html>', {
      status: 502, headers: { 'Content-Type': 'text/html' },
    }),
  });
  const response = await get();
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error_code, 'reboot_status_unavailable');
  assert.equal(body.reason, 'unreadable');
  assert.equal(body.upstream_status, 502);
  assert.doesNotMatch(JSON.stringify(body), /stack|TypeError|undefined/u);
  assert.equal(recorded.at(-1).name, 'runtime.reboot.status_unreadable');
  assert.equal(recorded.at(-1).severity, 'warning');
});

test('a JSON upstream error answers 503 instead of forwarding the 500', async (t) => {
  const { get } = await fixture(t, {
    // This is the shape the proxy used to forward verbatim as an internal 500.
    send: async () => Response.json({ ok: false, error: 'upstream unavailable' }, { status: 500 }),
  });
  const response = await get();
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error_code, 'reboot_status_unavailable');
  assert.equal(body.reason, 'upstream_unavailable');
  assert.equal(body.upstream_status, 500);
});

test('a Remote that never answers the query is answered inside the deadline', async (t) => {
  const started = Date.now();
  const { get, recorded } = await fixture(t, {
    // A transport that ignores the abort signal entirely.
    send: () => new Promise(() => {}),
  });
  const response = await get();
  const elapsed = Date.now() - started;
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.reason, 'query_timeout');
  // There was no answer at all, so there is no upstream status to report.
  assert.equal('upstream_status' in body, false);
  assert.ok(elapsed < 5_000, `the entry must answer promptly, took ${elapsed}ms`);
  assert.equal(recorded.at(-1).fields.outcome, 'timeout');
});

test('headers plus a half-sent body is answered inside the same deadline', async (t) => {
  const started = Date.now();
  const { get } = await fixture(t, {
    // The old deadline stopped at the headers, so this used to hang until the
    // socket died: a restart window with no answer at all.
    send: async () => new Response(stalledBody(), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }),
  });
  const response = await get();
  const elapsed = Date.now() - started;
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reason, 'query_timeout');
  assert.ok(elapsed < 5_000, `a stalled body must not hold the caller, took ${elapsed}ms`);
});

test('a gateway-reported transport failure travels as its controlled 503', async (t) => {
  const { get } = await fixture(t, {
    send: async () => {
      // What the gateway throws when the Remote refuses or drops the socket.
      throw Object.assign(new Error('The HASHI Remote did not answer.'), {
        code: 'hashi_gateway_unreachable', status: 503,
      });
    },
  });
  const response = await get();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error_code, 'hashi_gateway_unreachable');
});

test('an unknown connection is a business 404, not a hang', async (t) => {
  const { get } = await fixture(t, { send: async () => Response.json({ ok: true }) });
  const response = await get('?connection_id=missing');
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error_code, 'hashi_connection_not_found');
});

test('the per-operation entry passes a matching operation through and validates the query', async (t) => {
  const payload = { ok: true, operation: { operation_id: 'op-1', status: 'running' } };
  const { getOne, calls } = await fixture(t, { send: async () => Response.json(payload) });
  const response = await getOne();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), payload);
  assert.match(calls[0].path, /\/api\/runtime\/reboot\/operations\/op-1\?agent_id=kurage&after_sequence=0$/u);

  const invalid = await getOne('op-1', '?agent_id=&after_sequence=0');
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error_code, 'reboot_operation_query_invalid');
});

/**
 * A completed receipt is followed by a health reading, and the two are one
 * query. A Remote that sent the health headers and then stalled mid-body used
 * to hold the entry open long past its deadline: the receipt had answered, the
 * budget had been released, and the caller heard nothing at all.
 */
test('a completed receipt is answered when the health body stalls', async (t) => {
  const started = Date.now();
  const receipt = {
    ok: true,
    operations: [{
      operation_id: 'op-9', action: 'reboot', mode: 'min', status: 'completed', targets: [],
    }],
  };
  const { get } = await fixture(t, {
    timeoutMs: 300,
    observe: observeRebootConnection,
    send: async (path) => (path === '/api/health'
      ? new Response(stalledBody('{"ok":true,"ready":'), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
      : Response.json(receipt)),
  });
  const response = await get();
  const elapsed = Date.now() - started;
  assert.equal(response.status, 200);
  const body = await response.json();
  // The receipt is preserved; only the recovery is left unconfirmed.
  assert.equal(body.operations[0].operation_id, 'op-9');
  assert.equal(body.operations[0].connection_restored, false);
  assert.ok(elapsed < 3_000, `the entry must answer inside its budget, took ${elapsed}ms`);
});

test('a health reading that finished still confirms the recovery', async (t) => {
  const receipt = {
    ok: true,
    operations: [{
      operation_id: 'op-9', action: 'reboot', mode: 'min', status: 'completed', targets: [],
    }],
  };
  const { get } = await fixture(t, {
    timeoutMs: 300,
    observe: observeRebootConnection,
    send: async (path) => (path === '/api/health'
      ? Response.json({ ok: true, ready: true, instance_id: 'hashi8' })
      : Response.json(receipt)),
  });
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).operations[0].connection_restored, true);
});

test('a dropped socket on the unscoped legacy bridge is a controlled 503', async (t) => {
  const offline = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8775'), {
    code: 'ECONNREFUSED',
  });
  const { getOne, recorded } = await fixture(t, {
    // No connection id: this is the legacy fallback the per-operation route
    // has always allowed, and it used to answer 500 hashi_connection_failed.
    send: async (path, options) => legacyBridgeRequest({
      baseUrl: 'http://127.0.0.1:8775', apiPath: path, options,
      fetchImpl: async () => { throw offline; },
    }),
  });
  const response = await getOne('op-1', '?agent_id=kurage&after_sequence=0');
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error_code, 'hashi_gateway_unreachable');
  assert.doesNotMatch(JSON.stringify(body), /stack|ECONNREFUSED|TypeError/u);
  assert.equal(recorded.at(-1).name, 'runtime.reboot.operation_read_failed');
});

test('the legacy bridge keeps business 4xx and normal answers untouched', async (t) => {
  let answer = () => Response.json({ ok: false, error_code: 'reboot_operation_unknown' },
    { status: 404 });
  const { getOne } = await fixture(t, {
    send: async (path, options) => legacyBridgeRequest({
      baseUrl: 'http://127.0.0.1:8775', apiPath: path, options, fetchImpl: async () => answer(),
    }),
  });
  const notFound = await getOne('op-1', '?agent_id=kurage&after_sequence=0');
  assert.equal(notFound.status, 404);
  assert.equal((await notFound.json()).error_code, 'reboot_operation_unknown');

  const payload = { ok: true, operation: { operation_id: 'op-1', status: 'running' } };
  answer = () => Response.json(payload);
  const healthy = await getOne('op-1', '?agent_id=kurage&after_sequence=0');
  assert.equal(healthy.status, 200);
  assert.deepEqual(await healthy.json(), payload);
});
test('the legacy fallback in the server is the guarded bridge, not a bare fetch', async () => {
  // The per-operation entry reaches the legacy bridge through index.js, so the
  // wrapper only helps if that is where the fallback goes.
  const source = await readFile(new URL('./index.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function bridgeRequest(');
  const end = source.indexOf('function deletionConnectionScope');
  assert.ok(start >= 0 && end > start, 'the bridge fallback is where the entry expects it');
  const fallback = source.slice(start, end);
  assert.match(fallback, /legacyBridgeRequest\(\{/u);
  assert.doesNotMatch(fallback, /return fetchImpl\(/u);
});