import assert from 'node:assert/strict';
import test from 'node:test';

import express from 'express';

import {
  KasumiMcpClient,
  kasumiResourceCandidates,
  kasumiRpcEndpoint,
} from './kasumi_mcp_client.js';

async function withServer(handler, run) {
  const app = express();
  app.use(express.json());
  app.post('/api/mcp/v1/rpc', handler);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const address = server.address();
    await run(`http://127.0.0.1:${address.port}/api/mcp/v1`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('Kasumi MCP endpoint normalization targets the current streamable JSON-RPC route', () => {
  assert.equal(
    kasumiRpcEndpoint('http://127.0.0.1:4400/api/mcp/v1'),
    'http://127.0.0.1:4400/api/mcp/v1/rpc',
  );
  assert.equal(
    kasumiRpcEndpoint('http://127.0.0.1:4400/api/mcp/v1/rpc/'),
    'http://127.0.0.1:4400/api/mcp/v1/rpc',
  );
});

test('Kasumi MCP client initializes once, preserves its session, and parses resource content', async () => {
  const calls = [];
  await withServer((req, res) => {
    calls.push({ body: req.body, session: req.get('mcp-session-id') || null });
    if (req.body?.method === 'initialize') {
      res.set('Mcp-Session-Id', 'session-one');
      return res.json({
        jsonrpc: '2.0',
        id: req.body.id,
        result: { protocolVersion: '2024-11-05', serverInfo: { name: 'kasumi-mcp-server' } },
      });
    }
    if (req.body?.method === 'notifications/initialized') return res.status(202).end();
    assert.equal(req.get('mcp-session-id'), 'session-one');
    return res.json({
      jsonrpc: '2.0',
      id: req.body.id,
      result: {
        contents: [{
          uri: req.body.params.uri,
          mimeType: 'application/json',
          text: JSON.stringify({ source: 'kasumi-test' }),
        }],
      },
    });
  }, async (baseUrl) => {
    const client = new KasumiMcpClient({ baseUrl });
    const first = await client.readResource('kasumi://nexcel/sheet/1/raw');
    const second = await client.readResource('kasumi://wordo/document/1/raw');
    assert.deepEqual(first.data, { source: 'kasumi-test' });
    assert.equal(second.mime_type, 'application/json');
  });
  assert.deepEqual(calls.map((call) => call.body.method), [
    'initialize',
    'notifications/initialized',
    'resources/read',
    'resources/read',
  ]);
});

test('Kasumi MCP client reinitializes a stale session once and unwraps text tool results', async () => {
  let initializeCount = 0;
  let toolCount = 0;
  await withServer((req, res) => {
    if (req.body?.method === 'initialize') {
      initializeCount += 1;
      res.set('Mcp-Session-Id', `session-${initializeCount}`);
      return res.json({
        jsonrpc: '2.0',
        id: req.body.id,
        result: { protocolVersion: '2024-11-05' },
      });
    }
    if (req.body?.method === 'notifications/initialized') return res.status(202).end();
    toolCount += 1;
    if (toolCount === 1) {
      return res.json({
        jsonrpc: '2.0',
        id: req.body.id,
        error: { code: -32600, message: 'Client must send initialize before tools/call' },
      });
    }
    assert.equal(req.get('mcp-session-id'), 'session-2');
    return res.json({
      jsonrpc: '2.0',
      id: req.body.id,
      result: { content: [{ type: 'text', text: JSON.stringify({ delegated: true }) }] },
    });
  }, async (baseUrl) => {
    const client = new KasumiMcpClient({ baseUrl });
    assert.deepEqual(await client.callTool('nexcel_analyse_sheet', { sheetId: '1' }), {
      delegated: true,
    });
  });
  assert.equal(initializeCount, 2);
  assert.equal(toolCount, 2);
});

test('Kasumi resource candidates use the latest sheet and document URI shapes', () => {
  assert.deepEqual(kasumiResourceCandidates({ kasumi_module: 'nexcel', kasumi_id: '1' }), [
    'kasumi://nexcel/sheet/1/raw',
    'kasumi://nexcel/sheet/1/columns',
  ]);
  assert.deepEqual(kasumiResourceCandidates({ kasumi_module: 'wordo', kasumi_id: '1' }), [
    'kasumi://wordo/document/1/raw',
    'kasumi://wordo/document/1/markdown',
  ]);
});
