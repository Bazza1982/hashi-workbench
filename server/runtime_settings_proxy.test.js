import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  registerRuntimeSettingsRoutes,
  preparePatchBody,
  prepareResetBody,
  isSameOriginRequest,
} from './runtime_settings_proxy.js';

const SAME_ORIGIN = { 'sec-fetch-site': 'same-origin' };

// One shared server for the whole file (house style, cf. live_voice_proxy.test.js):
// the process must exit right after the last assertion, so each fake response is
// fully consumed and the server closes in test.after. Every response body here is
// read in full by the caller, so no keep-alive socket can park the process open.
let callLog = [];
let activeConnection = () => ({ id: 'hashi4', scope: 'scope4' });
let upstream = () => ({
  status: 200,
  payload: { ok: true, revision: 'r1', groups: [], settings: [] },
  fail: null,
});

const app = express();
registerRuntimeSettingsRoutes(app, {
  gateway: {
    request: async (path, init, connectionId) => {
      callLog.push({ path, init, connectionId });
      const next = upstream();
      if (next.fail) throw next.fail;
      return new Response(JSON.stringify(next.payload), {
        status: next.status,
        headers: { 'content-type': 'application/json' },
      });
    },
  },
  connectionForRequest: (req) => activeConnection(req),
  adminTokenFor: () => 'admin-token',
});

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

test.after(() => new Promise((resolve) => {
  server.close(resolve);
}));

test.beforeEach(() => {
  callLog = [];
  activeConnection = () => ({ id: 'hashi4', scope: 'scope4' });
  upstream = () => ({
    status: 200,
    payload: { ok: true, revision: 'r1', groups: [], settings: [] },
    fail: null,
  });
});

test('same-origin detection refuses cross-site fetches only', () => {
  assert.equal(isSameOriginRequest({ headers: SAME_ORIGIN }), true);
  assert.equal(isSameOriginRequest({ headers: {} }), true);
  assert.equal(isSameOriginRequest({ headers: { 'sec-fetch-site': 'none' } }), true);
  assert.equal(isSameOriginRequest({ headers: { 'sec-fetch-site': 'cross-site' } }), false);
  assert.equal(isSameOriginRequest({ headers: { 'sec-fetch-site': 'same-site' } }), false);
});

test('GET forwards to /api/v1/settings on the named connection and echoes the snapshot', async () => {
  const snapshot = { ok: true, revision: 'rev-1', groups: [{ id: 'g' }], settings: [] };
  upstream = () => ({ status: 200, payload: snapshot, fail: null });
  const response = await fetch(`${origin}/api/runtime-settings`, { headers: SAME_ORIGIN });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), snapshot);
  assert.equal(callLog.length, 1);
  assert.equal(callLog[0].path, '/api/v1/settings');
  assert.equal(callLog[0].init.method, 'GET');
  assert.equal(callLog[0].connectionId, 'hashi4');
  assert.equal(callLog[0].init.headers['X-Workbench-Token'], 'admin-token');
});

test('PATCH validates the body, then forwards expected_revision and updates', async () => {
  upstream = () => ({ status: 200, payload: { ok: true, revision: 'rev-2' }, fail: null });
  const response = await fetch(`${origin}/api/runtime-settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: JSON.stringify({ expected_revision: 'rev-1', updates: { 'agent.max_turns': 12 } }),
  });
  assert.equal(response.status, 200);
  const call = callLog.at(-1);
  assert.equal(call.path, '/api/v1/settings');
  assert.equal(call.init.method, 'PATCH');
  assert.deepEqual(JSON.parse(call.init.body), {
    expected_revision: 'rev-1',
    updates: { 'agent.max_turns': 12 },
  });
});

test('reset forwards scope, target and expected_revision', async () => {
  upstream = () => ({ status: 200, payload: { ok: true, revision: 'rev-3' }, fail: null });
  const response = await fetch(`${origin}/api/runtime-settings/reset`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: JSON.stringify({ expected_revision: 'rev-2', scope: 'group', target: 'g1' }),
  });
  assert.equal(response.status, 200);
  const call = callLog.at(-1);
  assert.equal(call.path, '/api/v1/settings/reset');
  assert.equal(call.init.method, 'POST');
  assert.deepEqual(JSON.parse(call.init.body), {
    expected_revision: 'rev-2', scope: 'group', target: 'g1',
  });
});

test('cross-site requests are refused before any gateway call', async () => {
  const response = await fetch(`${origin}/api/runtime-settings`, {
    headers: { 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { ok: false, error_code: 'runtime_settings_origin_denied' });
  assert.equal(callLog.length, 0);
});

test('invalid mutation bodies answer 400 without touching the gateway', async () => {
  const patch = await fetch(`${origin}/api/runtime-settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: JSON.stringify({ expected_revision: 'r', updates: { k: 'not-a-number' } }),
  });
  assert.equal(patch.status, 400);
  assert.equal((await patch.json()).error_code, 'runtime_settings_body_invalid');

  const empty = await fetch(`${origin}/api/runtime-settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: JSON.stringify({ updates: {} }),
  });
  assert.equal(empty.status, 400);

  const malformed = await fetch(`${origin}/api/runtime-settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: '{not json',
  });
  assert.equal(malformed.status, 400);

  const badScope = await fetch(`${origin}/api/runtime-settings/reset`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: JSON.stringify({ scope: 'everywhere' }),
  });
  assert.equal(badScope.status, 400);
  assert.equal((await badScope.json()).error_code, 'runtime_settings_reset_scope_invalid');

  const missingTarget = await fetch(`${origin}/api/runtime-settings/reset`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: JSON.stringify({ scope: 'key' }),
  });
  assert.equal(missingTarget.status, 400);
  assert.equal(callLog.length, 0, 'rejected bodies never reach the gateway');
});

test('oversized mutation bodies are refused with 413', async () => {
  const response = await fetch(`${origin}/api/runtime-settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: JSON.stringify({ expected_revision: null, updates: { k: 1, pad: 'x'.repeat(32 * 1024) } }),
  });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error_code, 'runtime_settings_body_limit');
  assert.equal(callLog.length, 0);
});

test('upstream 409 revision conflict passes through with its error contract', async () => {
  upstream = () => ({
    status: 409,
    payload: { ok: false, error: 'settings changed', code: 'settings_revision_conflict' },
    fail: null,
  });
  const response = await fetch(`${origin}/api/runtime-settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: JSON.stringify({ expected_revision: 'old', updates: { k: 1 } }),
  });
  assert.equal(response.status, 409);
  const payload = await response.json();
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'settings_revision_conflict');
  assert.equal(payload.error, 'settings changed');
});

test('an old HASHI without the settings routes answers 404 gracefully', async () => {
  upstream = () => ({ status: 404, payload: { ok: false, error_code: 'settings_unsupported' }, fail: null });
  const response = await fetch(`${origin}/api/runtime-settings`, { headers: SAME_ORIGIN });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error_code, 'settings_unsupported');
});

test('an offline instance answers a controlled 503', async () => {
  activeConnection = () => {
    throw Object.assign(new Error('offline'), { code: 'hashi_connection_unavailable', status: 503 });
  };
  const response = await fetch(`${origin}/api/runtime-settings`, { headers: SAME_ORIGIN });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error_code, 'hashi_connection_unavailable');
  assert.equal(callLog.length, 0);
});

test('a gateway transport failure is translated, not leaked', async () => {
  // The fake gateway rejects inside request(); the proxy must still answer a
  // controlled 503 instead of leaking the transport error.
  upstream = () => ({
    status: 200,
    payload: null,
    fail: Object.assign(new Error('timeout'), { code: 'ABORT_ERR' }),
  });
  const response = await fetch(`${origin}/api/runtime-settings`, { headers: SAME_ORIGIN });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error_code, 'runtime_settings_backend_unavailable');
});

test('body preparation rejects shapes the routes must never forward', () => {
  assert.throws(() => preparePatchBody(null));
  assert.throws(() => preparePatchBody({ updates: { k: 1, bad: 'x' } }));
  assert.throws(() => preparePatchBody({ expected_revision: 5, updates: { k: 1 } }));
  assert.deepEqual(preparePatchBody({ expected_revision: null, updates: { k: 1.5 } }), {
    expected_revision: null, updates: { k: 1.5 },
  });
  // scope 'all' drops any stray target instead of forwarding it.
  assert.deepEqual(prepareResetBody({ scope: 'all', target: 'ignored' }), {
    expected_revision: null, scope: 'all',
  });
  assert.throws(() => prepareResetBody({ scope: 'key' }), /target/);
});