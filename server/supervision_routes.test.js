import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { createSupervisionRouter } from './supervision_routes.js';

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

const CONNECTIONS = [
  { id: 'conn-1', display_name: 'Alpha' },
  { id: 'conn-2', display_name: 'Beta' },
];

async function startServer(overrides = {}) {
  const calls = [];
  const gateway = overrides.gateway || {
    request: async (path, init, connectionId) => {
      calls.push({ path, init, connectionId });
      if (path.includes('/refuse')) return jsonResponse(403, { ok: false, error_code: 'supervision_forbidden' });
      if (path.includes('/html')) return jsonResponse(200, '<html>nope</html>');
      return jsonResponse(200, { ok: true, role: 'administrator', switches: { administration: true } });
    },
  };
  const app = express();
  app.use('/api/v1/supervision', createSupervisionRouter({
    gateway,
    getActiveConnection: () => ({ id: 'conn-1', display_name: 'Alpha' }),
    listConnections: () => CONNECTIONS,
  }));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/supervision`;
  return { base, calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('the snapshot is read from the instance the page names', async () => {
  const { base, calls, close } = await startServer();
  try {
    const res = await fetch(`${base}/?instance=Beta`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.role, 'administrator');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, '/api/v1/supervision');
    assert.equal(calls[0].connectionId, 'conn-2');
  } finally {
    await close();
  }
});

test('a request without an instance is refused instead of guessing the active one', async () => {
  const { base, calls, close } = await startServer();
  try {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error_code, 'supervision_instance_required');
    assert.equal(calls.length, 0);
  } finally {
    await close();
  }
});

test('an instance the Workbench does not know is a conflict, not the active one', async () => {
  const { base, calls, close } = await startServer();
  try {
    const res = await fetch(`${base}/?instance=nobody`);
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error_code, 'supervision_instance_unknown');
    assert.equal(calls.length, 0);
  } finally {
    await close();
  }
});

test('a switch write reaches HASHI with the instance removed from the body', async () => {
  const { base, calls, close } = await startServer();
  try {
    const res = await fetch(`${base}/switches?instance=Alpha`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instance: 'Alpha', switches: { control: true }, revision: 4 }),
    });
    assert.equal(res.status, 200);
    assert.equal(calls[0].path, '/api/v1/supervision/switches');
    assert.equal(calls[0].init.method, 'POST');
    const sent = JSON.parse(calls[0].init.body);
    assert.deepEqual(sent, { switches: { control: true }, revision: 4 });
  } finally {
    await close();
  }
});

test('a refusal from HASHI keeps its status and wording', async () => {
  const gateway = { request: async () => jsonResponse(403, { ok: false, error_code: 'supervision_forbidden', detail: 'administration switch is off' }) };
  const { base, close } = await startServer({ gateway });
  try {
    const res = await fetch(`${base}/invite?instance=Alpha`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).detail, 'administration switch is off');
  } finally {
    await close();
  }
});

test('a non-JSON upstream body is reported as invalid instead of passed through', async () => {
  const gateway = { request: async () => jsonResponse(200, '<html>nope</html>') };
  const { base, close } = await startServer({ gateway });
  try {
    const res = await fetch(`${base}/?instance=Alpha`);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error_code, 'supervision_response_invalid');
  } finally {
    await close();
  }
});

test('a transport failure is distinguishable from a refusal', async () => {
  const gateway = { request: async () => { throw new Error('ECONNREFUSED'); } };
  const { base, close } = await startServer({ gateway });
  try {
    const res = await fetch(`${base}/?instance=Alpha`);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error_code, 'supervision_backend_unreachable');
  } finally {
    await close();
  }
});
test('a report reads one window of the summary from the instance the page names', async () => {
  const { base, calls, close } = await startServer();
  try {
    const res = await fetch(`${base}/summary?instance=Beta&window=604800`);
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, '/api/v1/supervision/summary?window=604800');
    assert.equal(calls[0].connectionId, 'conn-2');
  } finally {
    await close();
  }
});

test('a report without a window asks for the daily default instead of inventing one', async () => {
  const { base, calls, close } = await startServer();
  try {
    const res = await fetch(`${base}/summary?instance=Beta`);
    assert.equal(res.status, 200);
    assert.equal(calls[0].path, '/api/v1/supervision/summary');
  } finally {
    await close();
  }
});

test('a window HASHI refuses keeps its status and wording', async () => {
  const { base, calls, close } = await startServer({
    gateway: { request: async (path, init, connectionId) => { calls.push({ path, init, connectionId }); return jsonResponse(400, { ok: false, error_code: 'supervision_window_invalid' }); } },
  });
  try {
    const res = await fetch(`${base}/summary?instance=Beta&window=10`);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error_code, 'supervision_window_invalid');
    assert.equal(calls[0].path, '/api/v1/supervision/summary?window=10');
  } finally {
    await close();
  }
});

test('a report without an instance is refused before anything is forwarded', async () => {
  const { base, calls, close } = await startServer();
  try {
    const res = await fetch(`${base}/summary?window=86400`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error_code, 'supervision_instance_required');
    assert.equal(calls.length, 0);
  } finally {
    await close();
  }
});
