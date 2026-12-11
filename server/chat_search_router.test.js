import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { HashiGatewayClient } from './hashi_connections.js';
import { buildHashiAuthHeaders } from './hashi_gateway_auth.js';
import { createChatProjectionReader } from './chat_projection_proxy.js';
import { createChatSearchRouter } from './chat_search_router.js';
import { ChatSearchService } from './chat_search_service.js';
import { readSearchJson } from './chat_search_source.js';

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('real HTTP search uses owner/HMAC Session reads, pages beyond 200, and reads old context without runtime mutation', async t => {
  const wire = [], secret = 'synthetic-search-test-only';
  const session = { session_id: 'old-session', agent_id: 'agent-a', context_generation: 2, status: 'archived', next_message_ordinal: 302 };
  const rows = Array.from({ length: 301 }, (_, i) => ({ session_id: 'old-session', context_generation: i < 200 ? 1 : 2,
    message_id: `msg-${i + 1}`, ordinal: i + 1, role: 'assistant', visibility: 'visible',
    text: i === 25 ? 'needle older than the UI window' : 'ordinary', created_at: '2026-09-01T00:00:00Z',
    content: [{ type: 'media', local_ref: 'PRIVATE_LOCAL_REF_NEVER_SEND' }], message_context: { password: 'NEVER_SEND' } }));
  let failure;
  const upstream = await listen(t, http.createServer(async (req, res) => {
    try {
      const chunks = []; for await (const chunk of req) chunks.push(chunk); const body = Buffer.concat(chunks);
      const expected = buildHashiAuthHeaders({ sharedToken: secret, method: req.method, target: req.url,
        fromInstance: req.headers['x-hashi-from-instance'], timestamp: Number(req.headers['x-hashi-timestamp']),
        nonce: req.headers['x-hashi-nonce'], body });
      assert.equal(req.headers['x-hashi-digest'], expected['X-Hashi-Digest']);
      const url = new URL(req.url, 'http://local'); const path = url.pathname.replace('/workbench/v1/proxy', '');
      wire.push({ path, method: req.method, query: url.search });
      let result;
      if (path === '/api/agents') result = { agents: [{ name: 'agent-a' }] };
      else if (path === '/api/v1/capabilities') result = { session_api_version: '1.0' };
      else if (path === '/api/v1/sessions') result = { sessions: [session], next_cursor: null };
      else if (path === '/api/v1/sessions/old-session/messages') {
        const after = Number(url.searchParams.get('after_ordinal'));
        result = { messages: rows.filter(row => row.ordinal > after).slice(0, 200), next_cursor: null };
      } else if (path === '/api/v1/sessions/old-session') result = { session };
      else if (path === '/api/chat-projection/agent-a') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error_code: 'route_not_found' }));
        return;
      } else if (path === '/api/admin/command') {
        const envelope = JSON.parse(body); assert.equal(envelope.agent, 'agent-a');
        assert.ok(envelope.command.startsWith('__hashi_chat_projection_v1__:'));
        const operation = JSON.parse(Buffer.from(envelope.command.split(':')[1], 'base64url'));
        assert.ok(['recent', 'poll'].includes(operation.op), 'No arbitrary slash command can be executed by search');
        if (operation.version === 2) result = { ok: false, chat_projection_version: 1, error_code: 'chat_projection_request_invalid', http_status: 400 };
        else result = { ok: true, chat_projection_version: 1, projection: { session_id: 'current-session', context_generation: 1,
          messages: [], offset: 0, history_complete: true, message_cursor: 0 } };
      } else throw new Error(`unexpected upstream ${path}`);
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(result));
    } catch (error) { failure = error; res.writeHead(500); res.end('{}'); }
  }));
  const connection = { id: 'connection-a', enabled: true, remote_url: upstream };
  const registry = { env: {}, active: () => connection, get: id => id === connection.id ? connection : null, sharedToken: () => secret };
  const gateway = new HashiGatewayClient({ registry, fromInstance: 'SEARCH_TEST' });
  const logs = [];
  const service = new ChatSearchService({ registry, gateway, fetchImpl: fetch,
    readProjection: createChatProjectionReader({ registry, gateway, fetchImpl: fetch, readJson: readSearchJson }),
    debugLog: { record: (...args) => logs.push(args) } });
  t.after(() => { for (const id of service.jobs.keys()) service.dispose(id); });
  const app = express(); app.use(express.json()); app.use('/api/chat/search', createChatSearchRouter({ service }));
  const url = await listen(t, http.createServer(app));
  const request = async (path, body) => {
    const response = await fetch(`${url}/api/chat/search/${path}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hashi-Chat-Search': '1' }, body: JSON.stringify({ connection_id: connection.id, ...body }) });
    assert.equal(response.status, 200); assert.match(response.headers.get('cache-control'), /no-store/);
    return response.json();
  };
  let result = await request('query', { query: 'needle' });
  for (let i = 0; i < 20 && !result.done; i++) result = await request('continue', { search_id: result.search_id });
  if (failure) throw failure;
  assert.equal(result.found_count, 1); assert.equal(result.results[0].ordinal, 26);
  assert.ok(wire.some(call => call.query.includes('after_ordinal=200')));
  const context = await request('context', { search_id: result.search_id, result_id: result.results[0].result_id });
  assert.equal(context.context_generation, 1); assert.equal(context.read_only, true);
  assert.ok(context.messages.some(row => row.message_ref === 'message:msg-26'));
  assert.equal(context.messages.length, 41);
  assert.doesNotMatch(JSON.stringify([context, result, logs]), /PRIVATE_LOCAL_REF|NEVER_SEND|synthetic-search-test/);
  assert.equal(wire.filter(call => call.method !== 'GET' && call.path !== '/api/admin/command').length, 0);
  await request('cancel', { search_id: result.search_id }); assert.equal(service.jobs.size, 0);
});

test('HTTP guard rejects foreign origins, missing JSON/custom header, unknown arguments and oversized queries before search', async t => {
  let calls = 0;
  const service = { log() {}, start() { calls++; return { ok: true }; } };
  const app = express(); app.use(express.json()); app.use('/api/chat/search', createChatSearchRouter({ service }));
  const url = await listen(t, http.createServer(app));
  for (const headers of [{}, { 'Content-Type': 'application/json' },
    { 'Content-Type': 'application/json', 'X-Hashi-Chat-Search': '1', 'Sec-Fetch-Site': 'cross-site' }]) {
    const res = await fetch(`${url}/api/chat/search/query`, { method: 'POST', headers, body: '{}' });
    assert.equal(res.status, 403);
  }
  const res = await fetch(`${url}/api/chat/search/query`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hashi-Chat-Search': '1' }, body: JSON.stringify({ query: 'q'.repeat(5000) }) });
  assert.equal(res.status, 400); assert.equal(calls, 0);
  const unknown = await fetch(`${url}/api/chat/search/context`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hashi-Chat-Search': '1' }, body: JSON.stringify({ path: '/private' }) });
  assert.equal(unknown.status, 400); assert.equal(calls, 0);
});
