import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { attachTranslateMediaWsProxy } from './translate_media_ws_proxy.js';

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  }));
  return server.address().port;
}

function makeQuery(overrides = {}) {
  const params = new URLSearchParams({
    connection_id: 'spark',
    connection_key: 'ck-spark-1',
    call_id: 'call_1',
    instance_id: 'SPARK',
    instance_generation: '1',
    agent_id: 'lanlan',
    session_id: 'ses_1',
    context_generation: '1',
    ...overrides,
  });
  return params.toString();
}

test('translate media WS proxy relays binary PCM frames with HMAC auth and cleans up on close', async (t) => {
  const seenUpgrades = [];
  const upstreamClosed = new Promise((resolve) => {
    var done = resolve;
    t._resolveClosed = done;
  });
  const upstreamWss = new WebSocketServer({ noServer: true });
  const upstreamServer = http.createServer();
  upstreamServer.on('upgrade', (req, socket, head) => {
    seenUpgrades.push({ url: req.url, headers: req.headers });
    upstreamWss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data, isBinary) => {
        assert.equal(isBinary, true);
        ws.send(Buffer.concat([Buffer.from('TTS:'), Buffer.from(data)]), { binary: true });
      });
      ws.on('close', () => t._resolveClosed());
    });
  });
  const upPort = await listen(t, upstreamServer);

  const wbServer = http.createServer();
  const proxy = attachTranslateMediaWsProxy({
    server: wbServer,
    registry: {
      get: (id) => (id === 'spark' ? { id: 'spark', enabled: true, remote_url: `http://127.0.0.1:${upPort}` } : null),
      sharedToken: () => 'shared-secret-token',
    },
    gateway: { fromInstance: 'WORKBENCH' },
    connectionKeyFor: () => 'ck-spark-1',
  });
  t.after(() => proxy.close());
  const wbPort = await listen(t, wbServer);

  const ws = new WebSocket(`ws://127.0.0.1:${wbPort}/api/translate/media?${makeQuery()}`, {
    headers: { origin: `http://127.0.0.1:${wbPort}` },
  });
  t.after(() => { try { ws.terminate(); } catch {} });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  const replyPromise = new Promise((resolve) => ws.once('message', (data, isBinary) => resolve({ data, isBinary })));
  const pcm = Buffer.from([1, 2, 3, 4, 5, 6]);
  ws.send(pcm, { binary: true });
  const reply = await replyPromise;
  assert.equal(reply.isBinary, true);
  assert.deepEqual(Buffer.from(reply.data), Buffer.concat([Buffer.from('TTS:'), pcm]));

  assert.equal(seenUpgrades.length, 1);
  assert.match(seenUpgrades[0].url, /^\/workbench\/v1\/proxy\/api\/v1\/translate\/calls\/call_1\/media\?/);
  assert.ok(seenUpgrades[0].headers['x-hashi-digest'], 'HMAC digest header must be attached');

  ws.close();
  await upstreamClosed;
});

test('translate media WS proxy rejects cross-site, bad connection_key, and upstream 409 before 101', async (t) => {
  const upstreamServer = http.createServer();
  upstreamServer.on('upgrade', (_req, socket) => {
    socket.write('HTTP/1.1 409 Conflict\r\nContent-Type: application/json\r\nContent-Length: 19\r\n\r\n{"ok":false,"x":1}');
    socket.destroy();
  });
  const upPort = await listen(t, upstreamServer);

  const wbServer = http.createServer();
  const proxy = attachTranslateMediaWsProxy({
    server: wbServer,
    registry: {
      get: (id) => (id === 'spark' ? { id: 'spark', enabled: true, remote_url: `http://127.0.0.1:${upPort}` } : null),
      sharedToken: () => 'shared-secret-token',
    },
    gateway: { fromInstance: 'WORKBENCH' },
    connectionKeyFor: () => 'ck-spark-1',
  });
  t.after(() => proxy.close());
  const wbPort = await listen(t, wbServer);

  const handshakeStatus = (qs, headers = {}) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${wbPort}/api/translate/media?${qs}`, { headers });
    ws.on('error', () => {});
    ws.once('unexpected-response', (_req, res) => {
      const code = res.statusCode;
      res.resume();
      ws.terminate();
      resolve(code);
    });
    ws.once('open', () => { ws.close(); resolve(101); });
  });

  const sameOrigin = { origin: `http://127.0.0.1:${wbPort}` };
  assert.equal(await handshakeStatus(makeQuery(), { ...sameOrigin, 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await handshakeStatus(makeQuery(), {}), 403); // missing Origin rejected
  assert.equal(await handshakeStatus(makeQuery(), { origin: 'http://evil.example.com' }), 403); // foreign Origin rejected
  assert.equal(await handshakeStatus(makeQuery(), {
    origin: 'https://example.test',
    'x-forwarded-host': 'example.test:443',
    'x-forwarded-proto': 'https',
  }), 409); // default :443 normalized -> passes origin check and hits upstream 409
  assert.equal(await handshakeStatus(makeQuery({ connection_key: 'wrong' }), sameOrigin), 409);
  assert.equal(await handshakeStatus(makeQuery(), sameOrigin), 409);
});
