import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import express from 'express';
import { createServer } from 'node:http';
import { createAgentDocumentRouter } from './agent_document_routes.js';

const SHARED = 'Bearer shared-token';
const digest = content => createHash('sha256').update(content, 'utf8').digest('hex');
const INITIAL = '---\npersona: before\n---\n';
const UNKNOWN_OUTCOME_TEXT = '---\npersona: retry\n---\n';
const FENCE = { 'x-workbench-connection-id': 'hashi9', 'x-workbench-connection-scope': 'scope9' };

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
}

async function setup(t, { bridgeForConnection = null, denied = new Set() } = {}) {
  const seen = [];
  const documents = new Map([['momo', INITIAL], ['hashiko_1_1', INITIAL]]);
  const upstream = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const match = /^\/api\/agents\/([^/]+)\/agent-document$/u.exec(url.pathname);
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
    const reply = (status, payload) => { res.writeHead(status, headers); res.end(JSON.stringify(payload)); };
    if (!match) return reply(404, { ok: false, error_code: 'not_found' });
    const agent = decodeURIComponent(match[1]);
    seen.push({ method: req.method, agent, authorization: req.headers.authorization || '', ownerToken: req.headers['x-workbench-token'] || '' });
    // The instance's real guard shape: a fixed sentence in `error` and no
    // error_code, so the client cannot invent a friendlier reason.
    if (req.headers.authorization !== SHARED) return reply(401, { ok: false, error: 'not authenticated' });
    if (denied.has(agent)) return reply(403, { ok: false, error: 'management access required' });
    if (!documents.has(agent)) return reply(404, { ok: false, error: 'agent not found' });
    if (req.method === 'GET') {
      const content = documents.get(agent);
      return reply(200, { ok: true, content, revision: digest(content) });
    }
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (payload.expected_revision !== digest(documents.get(agent))) {
        return reply(409, { ok: false, error_code: 'pcm_conflict' });
      }
      documents.set(agent, payload.content);
      return reply(200, { ok: true, revision: digest(payload.content) });
    });
    return undefined;
  });
  await listen(upstream);
  const upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
  const app = express();
  app.use(express.json({ limit: '13mb' }));
  app.use('/api', createAgentDocumentRouter({
    connectionForRequest(req) {
      if (req.get('x-workbench-connection-id') !== FENCE['x-workbench-connection-id']
          || req.get('x-workbench-connection-scope') !== FENCE['x-workbench-connection-scope']) {
        throw Object.assign(new Error('changed'), { code: 'hashi_connection_changed', status: 409 });
      }
      return { id: FENCE['x-workbench-connection-id'] };
    },
    bridgeForConnection: bridgeForConnection || (() => (path, options) => fetch(`${upstreamBase}${path}`, options)),
  }));
  const server = createServer(app);
  await listen(server);
  t.after(async () => {
    for (const target of [server, upstream]) {
      target.closeAllConnections();
      await new Promise(resolve => target.close(resolve));
    }
  });
  const send = (agent, { method = 'GET', body, fence = true, headers = {} } = {}) => fetch(
    `http://127.0.0.1:${server.address().port}/api/agents/${agent}/agent-document`,
    {
      method,
      headers: {
        accept: 'application/json',
        ...(fence ? FENCE : {}),
        ...(method === 'PUT' ? { 'content-type': 'application/json' } : {}),
        authorization: SHARED,
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );
  return { send, seen, documents, upstreamBase };
}

test('a fenced read opens the selected instance Agent document', async t => {
  const { send, seen } = await setup(t);
  const response = await send('momo');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.content, INITIAL);
  assert.match(body.revision, /^[a-f0-9]{64}$/u);
  // Workbench relays the browser's own HASHI credential; it never mints one.
  assert.equal(seen.at(-1).authorization, SHARED);
  assert.equal(seen.at(-1).ownerToken, '');
});

test('a fenced save is persisted and reads back', async t => {
  const { send, documents } = await setup(t);
  const opened = await (await send('momo')).json();
  const edited = '---\npersona: after\n---\n';
  const saved = await send('momo', { method: 'PUT', body: { expected_revision: opened.revision, content: edited } });
  assert.equal(saved.status, 200);
  assert.equal(documents.get('momo'), edited);
  const reread = await (await send('momo')).json();
  assert.equal(reread.content, edited);
  assert.equal(reread.revision, digest(edited));
});

test('a request without a browser fence never reaches an instance', async t => {
  // Without a fence Workbench cannot prove which instance the dialog addresses,
  // so it refuses instead of falling back to whichever connection is selected.
  const { send, seen } = await setup(t);
  const before = seen.length;
  const response = await send('momo', { fence: false });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error_code, 'connection_changed');
  assert.equal(body.agent, 'momo');
  assert.equal(seen.length, before);
});

test('a fence for another connection is refused before any hop', async t => {
  const { send, seen } = await setup(t);
  const before = seen.length;
  const response = await send('momo', { fence: false, headers: { 'x-workbench-connection-id': 'other', 'x-workbench-connection-scope': 'scope-other' } });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'connection_changed');
  assert.equal(seen.length, before);
});

test('an owner credential offered by the caller is not forwarded', async t => {
  const { send, seen } = await setup(t);
  const response = await send('momo', { headers: { 'x-workbench-token': 'smuggled-owner-token' } });
  assert.equal(response.status, 200);
  assert.equal(seen.at(-1).ownerToken, '');
});

test('a refused instance credential is reported with its Agent', async t => {
  const { send } = await setup(t);
  const response = await send('momo', { headers: { authorization: 'Bearer wrong' } });
  assert.equal(response.status, 401);
  const body = await response.json();
  assert.equal(body.error_code, 'not_authenticated');
  assert.equal(body.agent, 'momo');
  assert.equal(body.instance, 'hashi9');
  assert.equal(body.upstream_status, 401);
});

test('an unknown Agent keeps the instance verdict and names the Agent', async t => {
  const { send } = await setup(t);
  const response = await send('nobody');
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.error_code, 'agent_not_found');
  assert.equal(body.agent, 'nobody');
  assert.equal(body.upstream_status, 404);
});

test('a management refusal names its reason instead of the bare status', async t => {
  const { send } = await setup(t, { denied: new Set(['momo']) });
  const read = await send('momo');
  assert.equal(read.status, 403);
  const body = await read.json();
  assert.equal(body.error_code, 'management_required');
  assert.equal(body.agent, 'momo');
  assert.equal(body.instance, 'hashi9');
  const opened = { revision: digest(INITIAL) };
  const write = await send('momo', { method: 'PUT', body: { expected_revision: opened.revision, content: UNKNOWN_OUTCOME_TEXT } });
  assert.equal(write.status, 403);
  assert.equal((await write.json()).error_code, 'management_required');
});

test('a save the gateway proved not started keeps that fact', async t => {
  // The Remote gateway states effect_state; a write that never reached the
  // instance is a known outcome, so the dialog must not chase a read back.
  const notStarted = {
    ok: false, error_code: 'local_workbench_unavailable', cause_code: 'connection_refused',
    error: 'The request was not started.\nconnect refused', message: 'The request was not started.',
    diagnostic_ref: 'operr_0123456789abcdef01234567', failure_phase: 'request',
    state: 'failed', accepted: false, effect_state: 'not_started', retry_safe: false,
  };
  const { send, documents } = await setup(t, {
    bridgeForConnection: () => async () => new Response(JSON.stringify(notStarted), {
      status: 503, headers: { 'content-type': 'application/json' },
    }),
  });
  const response = await send('momo', { method: 'PUT', body: { expected_revision: digest(INITIAL), content: UNKNOWN_OUTCOME_TEXT } });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.effect_state, 'not_started');
  assert.equal(body.error_code, 'local_workbench_unavailable');
  assert.equal(body.agent, 'momo');
  assert.equal(documents.get('momo'), INITIAL);
});

test('a save the gateway could not confirm still allows a read back', async t => {
  const unconfirmed = {
    ok: false, error_code: 'request_outcome_unknown', cause_code: 'response_read_failed',
    error: 'The result is unknown.\nread failed', message: 'The result is unknown.',
    diagnostic_ref: 'operr_89abcdef0123456789abcdef', failure_phase: 'request',
    state: 'unknown', accepted: null, effect_state: 'unconfirmed', retry_safe: false,
  };
  const { send } = await setup(t, {
    bridgeForConnection: () => async () => new Response(JSON.stringify(unconfirmed), {
      status: 502, headers: { 'content-type': 'application/json' },
    }),
  });
  const response = await send('momo', { method: 'PUT', body: { expected_revision: digest(INITIAL), content: UNKNOWN_OUTCOME_TEXT } });
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.effect_state, 'unconfirmed');
  assert.equal(body.error_code, 'outcome_unknown');
});

test('classified transport failures keep their code and status', async t => {
  const cases = [
    ['hashi_gateway_timeout', 504],
    ['hashi_connection_unavailable', 503],
    ['hashi_shared_token_missing', 503],
    ['hashi_connection_not_found', 404],
  ];
  for (const [code, status] of cases) {
    const { send } = await setup(t, {
      bridgeForConnection: () => () => { throw Object.assign(new Error(code), { code, status }); },
    });
    const response = await send('momo');
    assert.equal(response.status, status, code);
    const body = await response.json();
    assert.equal(body.error_code, code);
    assert.equal(body.agent, 'momo');
  }
});

test('a read that never finishes keeps its timeout verdict', async t => {
  const { send } = await setup(t, {
    bridgeForConnection: () => async () => new Response(new ReadableStream({
      start(controller) {
        controller.error(Object.assign(new Error('timed out'), { code: 'upstream_body_timeout', status: 502 }));
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  const response = await send('momo');
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.error_code, 'upstream_body_timeout');
  assert.equal(body.agent, 'momo');
});

test('an unreadable failure stays a named outcome instead of a silent 502', async t => {
  const { send } = await setup(t, {
    bridgeForConnection: () => () => { throw new Error('socket hang up'); },
  });
  const read = await send('momo');
  assert.equal(read.status, 502);
  assert.equal((await read.json()).error_code, 'pcm_unavailable');
  const write = await send('momo', { method: 'PUT', body: { expected_revision: digest(INITIAL), content: UNKNOWN_OUTCOME_TEXT } });
  assert.equal(write.status, 502);
  assert.equal((await write.json()).error_code, 'outcome_unknown');
});

test('invalid targets and bodies are rejected before any upstream hop', async t => {
  const { send, seen } = await setup(t);
  assert.equal((await send('bad%20name')).status, 400);
  const opened = await (await send('momo')).json();
  const before = seen.length;
  const bad = await send('momo', { method: 'PUT', body: { expected_revision: opened.revision } });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error_code, 'invalid_action');
  assert.equal(seen.length, before);
});
