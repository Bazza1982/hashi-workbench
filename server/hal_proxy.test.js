import assert from 'node:assert/strict';
import test from 'node:test';

import { createHalProxyRouter } from './hal_proxy.js';

/**
 * HAL proxy contract: Workbench owns no HAL engine; every route is a thin
 * authenticated forward to the connected HASHI instance's /api/v1/hal/*.
 * Failure modes (no connection, gateway down, upstream error, oversized body)
 * must be truthful and must never leak into other Workbench features.
 */
function makeHarness({
  connectionId = 'conn-1',
  upstream = null,
  upstreamError = null,
  probeResult = null,
  probeError = null,
  verifiedInstanceId = 'hashi-test',
  verifiedInstanceIdError = null,
  listConnections,
  getCanvasDocument,
} = {}) {
  const calls = [];
  const gateway = {
    request: async (target, init, requestedConnectionId) => {
      calls.push({ target, init, requestedConnectionId });
      if (upstreamError) throw upstreamError;
      const response = {
        ok: upstream.ok,
        status: upstream.status,
        text: async () => upstream.body,
      };
      return response;
    },
    probe: async (requestedConnectionId) => {
      if (probeError) throw probeError;
      return probeResult ?? { online: true, authenticated: true, instance: { instance_id: 'HASHI-TEST' } };
    },
    verifiedInstanceId: async (requestedConnectionId) => {
      if (verifiedInstanceIdError) throw verifiedInstanceIdError;
      return typeof verifiedInstanceId === 'function' ? verifiedInstanceId(requestedConnectionId) : verifiedInstanceId;
    },
  };
  const router = createHalProxyRouter({
    gateway,
    getActiveConnection: () => connectionId,
    listConnections: listConnections || (() => []),
    getCanvasDocument,
    debugLog: { record: () => {} },
  });
  return { router, calls };
}

test('rule receipts use the verified owning instance regardless of active selection', async () => {
  const { router, calls } = makeHarness({
    connectionId: 'other',
    upstream: { ok: true, status: 200, body: '{"ok":true,"run":{}}' },
    listConnections: () => [{ id: 'owner', enabled: true }],
    verifiedInstanceId: (id) => id,
  });
  const requested = await dispatch(router, {
    method: 'GET', path: '/runs/exec', query: { instance_id: 'OWNER' },
  });
  assert.equal(requested.status, 200);
  assert.equal(calls[0].requestedConnectionId, 'owner');
  const mismatch = await dispatch(router, {
    method: 'GET', path: '/runs/exec', query: { instance_id: 'missing' },
  });
  assert.equal(mismatch.status, 409);
  assert.equal(calls.length, 1);
});

for (const active of ['unrelated-offline', null]) {
  test(`cold-start bound receipts resolve a verified alias with active=${active}`, async () => {
    const { router, calls } = makeHarness({
      connectionId: active,
      upstream: { ok: true, status: 200, body: '{"ok":true,"run":{}}' },
      listConnections: () => [
        { id: 'unrelated-offline', enabled: true },
        { id: 'saved-alias', enabled: true },
        { id: 'wrong-instance', enabled: true },
      ],
      verifiedInstanceId: async (id) => {
        if (id === 'unrelated-offline') throw new Error('offline');
        return id === 'saved-alias' ? 'owner' : 'other';
      },
    });
    for (const path of ['/runs', '/runs/exec']) {
      assert.equal((await dispatch(router, {
        method: 'GET', path, query: { instance_id: 'OWNER' },
      })).status, 200);
    }
    assert.equal((await dispatch(router, {
      method: 'GET', path: '/runs/exec', query: { instance_id: 'MISSING' },
    })).status, 409);
    assert.deepEqual(calls.map((call) => call.requestedConnectionId), ['saved-alias', 'saved-alias']);
  });
}

// Minimal express-style runner: invoke router against fake req/res objects.
async function dispatch(router, { method, path, body = null, query = {} }) {
  const result = { status: 0, body: null };
  const layers = router.stack;
  let handled = false;
  for (const layer of layers) {
    if (!layer.route) continue;
    const { methods: routeMethods, path: routePath } = layer.route;
    if (!routeMethods || !routeMethods[method.toLowerCase()]) continue;
    const pathSegments = path.split('/').filter(Boolean);
    const routeSegments = routePath.split('/').filter(Boolean);
    if (routeSegments.length !== pathSegments.length) continue;
    const params = {};
    let matches = true;
    for (let i = 0; i < routeSegments.length; i += 1) {
      if (routeSegments[i].startsWith(':')) {
        params[routeSegments[i].slice(1)] = decodeURIComponent(pathSegments[i]);
      } else if (routeSegments[i] !== pathSegments[i]) {
        matches = false;
        break;
      }
    }
    if (!matches) continue;
    const req = {
      method,
      params,
      body: body ?? {},
      query,
      headers: { 'content-type': 'application/json' },
    };
    let settled;
    const done = new Promise((resolve) => { settled = resolve; });
    const res = {
      statusCode: 0,
      headers: {},
      status(code) { this.statusCode = code; return this; },
      json(payload) { result.body = payload; result.status = this.statusCode || 200; settled(); return this; },
      end() { settled(); return this; },
      set() { return this; },
    };
    // Express 4 does not await an async handler's returned promise, so wait
    // for the response to be written before inspecting the result.
    await layer.handle(req, res, () => {});
    await done;
    handled = true;
    break;
  }
  assert.ok(handled, `no route handled ${method} ${path}`);
  return result;
}

test('proxies status to the connected HASHI instance', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: JSON.stringify({ ok: true, enabled_rule_count: 2 }) },
  });
  const result = await dispatch(router, { method: 'GET', path: '/status' });
  assert.equal(result.status, 200);
  assert.equal(result.body.enabled_rule_count, 2);
  assert.equal(calls[0].target, '/api/v1/hal/status');
  assert.equal(calls[0].requestedConnectionId, 'conn-1');
});

test('returns 503 when no HASHI connection is active', async () => {
  const { router, calls } = makeHarness({ connectionId: null });
  const result = await dispatch(router, { method: 'GET', path: '/status' });
  assert.equal(result.status, 503);
  assert.equal(result.body.error_code, 'hal_hashi_unavailable');
  assert.equal(calls.length, 0);
});

test('returns 502 when the gateway is unreachable', async () => {
  const { router } = makeHarness({ upstreamError: new Error('ECONNREFUSED') });
  const result = await dispatch(router, { method: 'GET', path: '/status' });
  assert.equal(result.status, 502);
  assert.equal(result.body.error_code, 'hal_gateway_unreachable');
});

test('passes upstream errors through untouched', async () => {
  const { router } = makeHarness({
    upstream: { ok: false, status: 409, body: JSON.stringify({ ok: false, detail: 'rule revision conflict; refresh before saving' }) },
  });
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules',
    body: { name: 'n', script: 'x' },
  });
  assert.equal(result.status, 409);
  assert.match(result.body.detail, /revision conflict/);
});

test('forwards rule CRUD with path params', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: JSON.stringify({ ok: true, rule: { rule_id: 'r1' } }) },
  });
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules/r1/enable',
    body: { hal_instance_id: 'hashi-test' },
  });
  assert.equal(result.status, 200);
  assert.equal(calls[0].target, '/api/v1/hal/rules/r1/enable');
  assert.equal(calls[0].init.method, 'POST');
  // The binding is consumed for identity verification, never forwarded.
  assert.equal(calls[0].init.body.includes('hal_instance_id'), false);
});

test('rejects oversized rule bodies before forwarding', async () => {
  const { router, calls } = makeHarness();
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules',
    body: { name: 'n', script: 'x'.repeat(200 * 1024) },
  });
  assert.equal(result.status, 413);
  assert.equal(calls.length, 0);
});

test('reports the active connection instance identity', async () => {
  const { router } = makeHarness();
  const result = await dispatch(router, { method: 'GET', path: '/connection' });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.instance_id, 'HASHI-TEST');
});

test('returns 503 for /connection when no connection is active', async () => {
  const { router } = makeHarness({ connectionId: null });
  const result = await dispatch(router, { method: 'GET', path: '/connection' });
  assert.equal(result.status, 503);
  assert.equal(result.body.error_code, 'hal_hashi_unavailable');
});

test('returns 502 for /connection when probing the gateway fails', async () => {
  const { router } = makeHarness({ probeError: new Error('EACCES') });
  const result = await dispatch(router, { method: 'GET', path: '/connection' });
  assert.equal(result.status, 502);
  assert.equal(result.body.error_code, 'hal_gateway_unreachable');
});

// --- Round 2 B1: server-side instance identity verification -----------------

test('write forwards when the declared instance matches, and strips hal_instance_id', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: JSON.stringify({ ok: true }) },
  });
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules',
    body: { name: 'n', script: 'x', hal_instance_id: 'HASHI-TEST' },
  });
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.body.includes('hal_instance_id'), false);
});

test('write is rejected with 409 when the declared instance does not match', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: JSON.stringify({ ok: true }) },
  });
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules',
    body: { name: 'n', script: 'x', hal_instance_id: 'OTHER-INSTANCE' },
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.error_code, 'hal_instance_mismatch');
  assert.equal(calls.length, 0);
});

test('enable is rejected when bound to another instance', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: JSON.stringify({ ok: true }) },
  });
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules/r1/enable',
    body: { hal_instance_id: 'OTHER-INSTANCE' },
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.error_code, 'hal_instance_mismatch');
  assert.equal(calls.length, 0);
});

test('write is refused when the connection identity cannot be verified', async () => {
  const { router, calls } = makeHarness({
    verifiedInstanceIdError: new Error('EACCES'),
  });
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules/r1/disable',
    body: { hal_instance_id: 'hashi-test' },
  });
  assert.equal(result.status, 503);
  assert.equal(result.body.error_code, 'hal_hashi_identity_unavailable');
  assert.equal(calls.length, 0);
});

test('first save (no binding yet) is allowed after identity verification', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: JSON.stringify({ ok: true }) },
  });
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules',
    body: { name: 'n', script: 'x' },
  });
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
});

test('first-create response returns the server-verified instance identity', async () => {
  const { router } = makeHarness({
    upstream: {
      ok: true,
      status: 200,
      body: JSON.stringify({ ok: true, rule: { rule_id: 'r-new', revision: 1 } }),
    },
  });
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules',
    body: { name: 'n', script: 'x' },
  });
  assert.equal(result.status, 200);
  // The Canvas must persist THIS identity, never a stale Inspector cache.
  assert.equal(result.body.hal_instance_id, 'hashi-test');
  assert.equal(result.body.instance_id, 'hashi-test');
  assert.equal(result.body.rule.rule_id, 'r-new');
});

test('update with an existing rule_id but no instance binding is refused', async () => {
  const { router, calls } = makeHarness();
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules',
    body: { rule_id: 'r1', name: 'n', script: 'x' },
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.error_code, 'hal_instance_id_required');
  assert.equal(calls.length, 0);
});

test('enable on an existing rule requires the instance binding', async () => {
  const { router, calls } = makeHarness();
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules/r1/enable',
    body: {},
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.error_code, 'hal_instance_id_required');
  assert.equal(calls.length, 0);
});

test('forwards the rule_id filter on the runs listing', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: JSON.stringify({ ok: true, runs: [] }) },
  });
  const result = await dispatch(router, { method: 'GET', path: '/runs', query: { limit: '8', rule_id: 'r1' } });
  assert.equal(result.status, 200);
  // HASHI filters by rule inside the query, before the limit, so its history
  // cannot be crowded out by other rules' runs.
  assert.equal(calls[0].target, '/api/v1/hal/runs?limit=8&rule_id=r1');
});

test('a runs listing without a rule filter keeps the previous upstream call', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: JSON.stringify({ ok: true, runs: [] }) },
  });
  await dispatch(router, { method: 'GET', path: '/runs', query: { limit: '8' } });
  assert.equal(calls[0].target, '/api/v1/hal/runs?limit=8');
});

test('mismatched instance cannot enable a rule on another instance', async () => {
  const { router, calls } = makeHarness();
  const result = await dispatch(router, {
    method: 'POST',
    path: '/rules/r1/disable',
    body: { hal_instance_id: 'OTHER-INSTANCE' },
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.error_code, 'hal_instance_mismatch');
  assert.equal(calls.length, 0);
});


test('deleting a Canvas node rule forwards DELETE with its Canvas guard', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: '{"ok":true,"deleted":true}' },
  });
  const result = await dispatch(router, {
    method: 'DELETE',
    path: '/rules/hl-1',
    query: { canvas_id: 'canvas-1', instance_id: 'hashi-test' },
  });
  assert.equal(result.status, 200);
  assert.equal(calls[0].init.method, 'DELETE');
  assert.equal(calls[0].target, '/api/v1/hal/rules/hl-1?canvas_id=canvas-1');
});

test('deleting a rule from a mismatched instance is refused before forwarding', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: '{"ok":true}' },
    verifiedInstanceId: 'other-instance',
  });
  const result = await dispatch(router, {
    method: 'DELETE',
    path: '/rules/hl-1',
    query: { canvas_id: 'canvas-1', instance_id: 'hashi-test' },
  });
  assert.equal(result.status, 409);
  assert.equal(calls.length, 0);
});

test('opening a Canvas activates it on the connected HASHI instance', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: '{"ok":true,"active_canvas_id":"canvas-1"}' },
  });
  const result = await dispatch(router, {
    method: 'POST', path: '/canvases/canvas-1/activate', body: {},
  });
  assert.equal(result.status, 200);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].target, '/api/v1/hal/canvases/canvas-1/activate');
});

test('activation uses saved rule bindings and ignores a stale browser payload', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: '{"ok":true}' },
    getCanvasDocument: (id) => {
      assert.equal(id, 'canvas-1');
      return { nodes: [
        { id: 'node-a', type: 'hal', data: { hal_rule_id: 'hl-1' } },
        { id: 'node-b', type: 'hal', data: {} },
        { id: 'node-c', type: 'note', data: { hal_rule_id: 'hl-other' } },
      ] };
    },
  });
  const result = await dispatch(router, {
    method: 'POST',
    path: '/canvases/canvas-1/activate',
    body: { bindings: { 'node-b': 'stale-binding' } },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(calls[0].init.body), { bindings: { 'node-a': 'hl-1' } });
});

test('activation opens the default Canvas before its first saved edit', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: '{"ok":true}' },
    getCanvasDocument: (id, options) => {
      assert.equal(id, 'default');
      assert.deepEqual(options, { allowMissing: true });
      return { nodes: [] };
    },
  });
  const result = await dispatch(router, {
    method: 'POST', path: '/canvases/default/activate',
  });
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(calls[0].init.body), { bindings: {} });
});

test('activation without a node list sends no claims', async () => {
  const { router, calls } = makeHarness({
    upstream: { ok: true, status: 200, body: '{"ok":true}' },
  });
  await dispatch(router, {
    method: 'POST', path: '/canvases/canvas-1/activate', body: { nodes: 'not-a-list' },
  });
  assert.deepEqual(JSON.parse(calls[0].init.body), {});
});


test('server-side rule deletion treats a missing rule as already deleted', async () => {
  const { deleteHalRule } = await import('./hal_proxy.js');
  const calls = [];
  await deleteHalRule({
    gateway: {
      request: async (target, init, connectionId) => {
        calls.push({ target, init, connectionId });
        return { ok: false, status: 404, text: async () => '{"error_code":"not_found"}' };
      },
    },
    getActiveConnection: () => 'conn-1',
    ruleId: 'hl-1',
    canvasId: 'canvas-1',
  });
  assert.equal(calls[0].target, '/api/v1/hal/rules/hl-1?canvas_id=canvas-1');
  assert.equal(calls[0].init.method, 'DELETE');
});

test('server-side rule deletion surfaces a real upstream refusal', async () => {
  const { deleteHalRule } = await import('./hal_proxy.js');
  await assert.rejects(
    deleteHalRule({
      gateway: {
        request: async () => ({
          ok: false, status: 409, text: async () => '{"error_code":"hal_store_error"}',
        }),
      },
      getActiveConnection: () => 'conn-1',
      ruleId: 'hl-1',
      canvasId: 'canvas-1',
    }),
    (error) => error.status === 409 && error.message === 'hal_store_error',
  );
});
