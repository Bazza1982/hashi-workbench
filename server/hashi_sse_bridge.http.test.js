import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { HashiSseBridge } from './hashi_sse_bridge.js';

function startHttpServer(t, handler) {
  const server = http.createServer(handler);
  const sockets = new Set();
  server.on('connection', (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
  });
  t.after(() => new Promise((resolve) => {
    for (const sock of sockets) sock.destroy();
    server.close(() => resolve());
  }));
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function waitFor(predicate, timeoutMs = 5_000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      const value = predicate();
      if (value) return resolve(value);
      if (Date.now() >= deadline) return reject(new Error(`condition timed out after ${timeoutMs}ms`));
      setTimeout(check, intervalMs);
    };
    check();
  });
}

test('real HTTP SSE: slow headers + delayed ready connect cleanly and keepalive comments prevent stall timeout', async (t) => {
  const published = [];
  let keepaliveTimer = null;
  let requests = 0;
  const { url } = await startHttpServer(t, (req, res) => {
    requests += 1;
    // Delay headers slightly to exercise slow upstream handshake
    setTimeout(() => {
      if (res.writableEnded) return;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.flushHeaders();
      setTimeout(() => {
        if (res.writableEnded) return;
        res.write('event: ready\ndata: {"ok":true,"instance_id":"HASHI-REAL-1"}\n\n');
        res.write('event: change\ndata: {"agent_id":"lily","kind":"final"}\n\n');
        keepaliveTimer = setInterval(() => {
          if (!res.writableEnded) res.write(': keepalive\n\n');
        }, 70);
      }, 60);
    }, 60);
    req.on('close', () => {
      if (keepaliveTimer) clearInterval(keepaliveTimer);
    });
  });
  t.after(() => { if (keepaliveTimer) clearInterval(keepaliveTimer); });

  const registry = {
    active: () => ({ id: 'HASHI-REAL-1', remote_url: url, instance_id: 'HASHI-REAL-1' }),
    sharedToken: () => 'test-shared-token',
  };
  const bridge = new HashiSseBridge({
    registry,
    events: { publish: (ev) => published.push(ev) },
    reconnectBaseMs: 60,
    reconnectMaxMs: 300,
    headersTimeoutMs: 400,
    readyTimeoutMs: 1000,
    stallTimeoutMs: 220,
  });
  t.after(() => bridge.stop());

  bridge.start();
  await waitFor(() => bridge.publicState().state === 'connected');
  await waitFor(() => published.some((e) => e.type === 'hashi.agent_event' || e.agent_id === 'lily' || e.type === 'hashi.sse_state'));

  // Both the headers and stall deadlines pass on the original socket.
  await new Promise((r) => setTimeout(r, 550));
  assert.equal(bridge.publicState().state, 'connected');
  assert.equal(requests, 1, 'the bridge should keep the original HTTP response open');
});

test('real HTTP SSE: HTTP 500 and abrupt TCP reset trigger exponential backoff instead of request storm', async (t) => {
  const attemptTimes = [];
  const { url } = await startHttpServer(t, (req, res) => {
    attemptTimes.push(Date.now());
    if (attemptTimes.length === 1) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'upstream_500' }));
      return;
    }
    if (attemptTimes.length === 2) {
      // Abrupt TCP reset before response completes
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('event: ready\ndata: {"ok":true,"instance_id":"HASHI-BACKOFF"}\n\n');
  });

  const bridge = new HashiSseBridge({
    registry: {
      active: () => ({ id: 'HASHI-BACKOFF', remote_url: url, instance_id: 'HASHI-BACKOFF' }),
      sharedToken: () => 'tok',
    },
    events: { publish: () => {} },
    reconnectBaseMs: 80,
    reconnectMaxMs: 500,
    readyTimeoutMs: 500,
    stallTimeoutMs: 1000,
  });
  t.after(() => bridge.stop());

  bridge.start();
  await waitFor(() => bridge.publicState().state === 'connected', 4000);
  assert.equal(attemptTimes.length, 3);
  const gap1 = attemptTimes[1] - attemptTimes[0];
  const gap2 = attemptTimes[2] - attemptTimes[1];
  assert.ok(gap1 >= 55, `first backoff gap too tight (${gap1}ms)`);
  assert.ok(gap2 >= gap1, `expected exponential backoff gap2 (${gap2}ms) >= gap1 (${gap1}ms)`);
});

test('real HTTP SSE: switching active connection closes the old upstream socket immediately', async (t) => {
  let oldClosed = false;
  const server1 = await startHttpServer(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('event: ready\ndata: {"ok":true,"instance_id":"HASHI-OLD"}\n\n');
    req.on('close', () => { oldClosed = true; });
  });
  const server2 = await startHttpServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('event: ready\ndata: {"ok":true,"instance_id":"HASHI-NEW"}\n\n');
  });

  let activeConn = { id: 'HASHI-OLD', remote_url: server1.url, instance_id: 'HASHI-OLD' };
  const bridge = new HashiSseBridge({
    registry: {
      active: () => activeConn,
      sharedToken: () => 'tok',
    },
    events: { publish: () => {} },
    reconnectBaseMs: 60,
    reconnectMaxMs: 300,
    readyTimeoutMs: 1000,
    stallTimeoutMs: 2000,
  });
  t.after(() => bridge.stop());

  bridge.start();
  await waitFor(() => bridge.publicState().state === 'connected' && bridge.publicState().connection_id === 'HASHI-OLD');

  activeConn = { id: 'HASHI-NEW', remote_url: server2.url, instance_id: 'HASHI-NEW' };
  bridge.syncActiveConnection({ force: true });

  await waitFor(() => oldClosed, 3000);
  await waitFor(() => bridge.publicState().state === 'connected' && bridge.publicState().connection_id === 'HASHI-NEW', 3000);
  assert.equal(oldClosed, true);
});
