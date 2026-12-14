import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPcmExchangeRouter } from './pcm_exchange_routes.js';

async function fixture(t, reply) {
  const calls = [];
  const app = express();
  app.use('/api', createPcmExchangeRouter({
    connectionForRequest(req) {
      if (req.get('x-workbench-connection-id') !== 'test-node'
          || req.get('x-workbench-connection-scope') !== 'current-scope') {
        throw Object.assign(new Error('connection changed'), { status: 409, code: 'hashi_connection_changed' });
      }
      return { id: 'test-node' };
    },
    instanceIdForConnection: () => 'verified-instance',
    bridgeForConnection(connection) {
      return async (path, options) => {
        calls.push({ connection, path, options });
        return reply(path, options);
      };
    },
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { calls, base: 'http://127.0.0.1:' + server.address().port + '/api/agents/agent.one/pcm/exchange',
    headers: { 'X-Workbench-Connection-Id': 'test-node', 'X-Workbench-Connection-Scope': 'current-scope' } };
}

test('PCM export forwards repeated include values and verified instance and delivers bytes unchanged', async t => {
  const original = '{\n  "format": "hashi.pcm.openai-compatible", "messages": []\n}\n';
  const f = await fixture(t, () => new Response(original, { headers: { 'Content-Type': 'application/json' } }));
  const response = await fetch(f.base + '/export?download=1&include=memory&include=memory_plus&include=persona&instance_id=claimed', {
    headers: { ...f.headers, Authorization: 'Bearer synthetic-caller' },
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), original);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="hashi-pcm-export.json"');
  const upstream = new URL(f.calls[0].path, 'http://fixture.invalid');
  assert.equal(upstream.pathname, '/api/agents/agent.one/pcm/exchange/export');
  assert.deepEqual(upstream.searchParams.getAll('include'), ['memory', 'memory_plus', 'persona']);
  assert.equal(upstream.searchParams.get('instance_id'), 'verified-instance');
  assert.equal(f.calls[0].options.headers.authorization, 'Bearer synthetic-caller');
});

test('PCM does not forward after the active connection changes', async t => {
  const f = await fixture(t, () => { throw new Error('connection fence failed'); });
  const response = await fetch(f.base + '/import', {
    method: 'POST',
    headers: { ...f.headers, 'X-Workbench-Connection-Scope': 'outdated', 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'draft', expected_revision: 'old', plan_token: 'token' }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'hashi_connection_changed');
  assert.deepEqual(f.calls, []);
});

test('PCM preview and import forward upload bytes and preserve structured refusals', async t => {
  const f = await fixture(t, path => path.endsWith('/import')
    ? Response.json({ ok: false, error_code: 'pcm_too_large' }, { status: 413 })
    : Response.json({ ok: true, revision: 'current', plan_token: 'preview_token' }));
  const headers = { ...f.headers, 'Content-Type': 'application/json', 'X-Workbench-Session': 'synthetic-session' };
  const input = { filename: 'archive.zip', data_base64: 'Ynl0ZXM=' };
  const preview = await fetch(f.base + '/preview', { method: 'POST', headers, body: JSON.stringify(input) });
  assert.equal((await preview.json()).plan_token, 'preview_token');
  const confirmation = { ...input, expected_revision: 'current', plan_token: 'preview_token' };
  const imported = await fetch(f.base + '/import', { method: 'POST', headers, body: JSON.stringify(confirmation) });
  assert.equal(imported.status, 413);
  assert.equal((await imported.json()).error_code, 'pcm_too_large');
  assert.deepEqual(f.calls.map(call => JSON.parse(call.options.body)), [input, confirmation]);
  assert.equal(f.calls[1].options.headers['x-workbench-session'], 'synthetic-session');
  assert.equal(f.calls[1].options.headers.authorization, undefined);
});
