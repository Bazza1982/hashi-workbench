import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AGENT_CREATION_INTENT_FIELDS,
  createAgentViaBridge,
  sanitizeAgentCreationBody,
} from './agent_create_proxy.js';

function jsonResponse(status, value) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => value,
  };
}

test('creation intent fields stay a closed stable contract', () => {
  assert.deepEqual(
    [...AGENT_CREATION_INTENT_FIELDS],
    ['name', 'display_name', 'backend', 'model', 'provider', 'effort', 'is_active', 'restricted', 'allowed_backends'],
  );
});

test('sanitize accepts the public creation intent and drops nothing', () => {
  const body = sanitizeAgentCreationBody({
    name: 'researcher',
    display_name: 'Researcher',
    backend: 'her-v3',
    provider: 'deepseek-api',
    model: 'deepseek-flash',
    effort: 'low',
    is_active: false,
  });
  assert.deepEqual(body, {
    name: 'researcher',
    display_name: 'Researcher',
    backend: 'her-v3',
    provider: 'deepseek-api',
    model: 'deepseek-flash',
    effort: 'low',
    is_active: false,
  });
});

test('sanitize rejects raw agent_cfg injection', () => {
  assert.equal(sanitizeAgentCreationBody({ name: 'x', backend: 'codex-cli', agent_cfg: { tools: '*' } }), null);
});

test('sanitize rejects unknown fields and malformed bodies', () => {
  assert.equal(sanitizeAgentCreationBody({ name: 'x', backend: 'codex-cli', allowed_backends: [] }), null);
  assert.equal(sanitizeAgentCreationBody({ name: 'x', backend: 'her-v2', preset: 'balanced' }), null);
  assert.equal(sanitizeAgentCreationBody(null), null);
  assert.equal(sanitizeAgentCreationBody([{ name: 'x' }]), null);
  assert.equal(sanitizeAgentCreationBody({ name: '  ', backend: 'codex-cli' }), null);
  assert.equal(sanitizeAgentCreationBody({ name: 'x' }), null);
  assert.equal(sanitizeAgentCreationBody({ name: 'x', backend: 'her-v3', provider: 7 }), null);
  assert.equal(sanitizeAgentCreationBody({ name: 'x', backend: 'her-v3', is_active: 'yes' }), null);
});

test('proxy forwards the exact creation intent to HASHI admin endpoint', async () => {
  const calls = [];
  const payload = {
    ok: true,
    agent: { name: 'researcher', display_name: 'Researcher', is_active: false, active_backend: 'codex-cli' },
    created: { workspace: true, config: true },
  };
  const result = await createAgentViaBridge({
    bridgeRequest: async (apiPath, options) => {
      calls.push({ apiPath, options });
      return jsonResponse(201, payload);
    },
    body: { name: 'researcher', display_name: 'Researcher', backend: 'codex-cli', is_active: false },
    refreshAgents: async () => {},
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].apiPath, '/api/admin/add-agent');
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    name: 'researcher',
    display_name: 'Researcher',
    backend: 'codex-cli',
    is_active: false,
  });
  assert.equal(result.status, 201);
  assert.deepEqual(result.payload, payload);
});

test('proxy preserves HASHI 400 rejection with stable error code', async () => {
  const result = await createAgentViaBridge({
    bridgeRequest: async () => jsonResponse(400, { ok: false, error: 'bad name', error_code: 'invalid_agent_name' }),
    body: { name: 'bad name', backend: 'codex-cli' },
  });
  assert.equal(result.status, 400);
  assert.equal(result.payload.error_code, 'invalid_agent_name');
});

test('proxy preserves accepted create-and-start status and lifecycle', async () => {
  const lifecycle = { ok: true, status: 'starting' };
  const result = await createAgentViaBridge({
    bridgeRequest: async () => jsonResponse(202, {
      ok: true,
      agent: { name: 'starter', is_active: true },
      lifecycle,
    }),
    body: { name: 'starter', backend: 'her-v3', is_active: true },
  });
  assert.equal(result.status, 202);
  assert.deepEqual(result.payload.lifecycle, lifecycle);
});

test('proxy preserves HASHI 409 duplicate conflict', async () => {
  const result = await createAgentViaBridge({
    bridgeRequest: async () => jsonResponse(409, { ok: false, error: 'exists', error_code: 'agent_exists' }),
    body: { name: 'dup', backend: 'codex-cli' },
  });
  assert.equal(result.status, 409);
  assert.equal(result.payload.error_code, 'agent_exists');
});

test('proxy refreshes agents only after a successful creation', async () => {
  let refreshed = 0;
  const result = await createAgentViaBridge({
    bridgeRequest: async () => jsonResponse(201, { ok: true, agent: { name: 'a' } }),
    body: { name: 'a', backend: 'codex-cli' },
    refreshAgents: async () => { refreshed += 1; },
  });
  assert.equal(result.status, 201);
  assert.equal(refreshed, 1);
});

test('proxy never refreshes after an upstream rejection', async () => {
  let refreshed = 0;
  const result = await createAgentViaBridge({
    bridgeRequest: async () => jsonResponse(409, { ok: false, error_code: 'agent_exists' }),
    body: { name: 'dup', backend: 'codex-cli' },
    refreshAgents: async () => { refreshed += 1; },
  });
  assert.equal(result.status, 409);
  assert.equal(refreshed, 0);
});

test('proxy lets bridge connection failures propagate for gateway mapping', async () => {
  const offline = new Error('hashi_connection_unavailable');
  offline.code = 'hashi_connection_unavailable';
  offline.status = 503;
  await assert.rejects(
    () => createAgentViaBridge({
      bridgeRequest: async () => { throw offline; },
      body: { name: 'a', backend: 'codex-cli' },
    }),
    /hashi_connection_unavailable/,
  );
});

test('allowed_backends is forwarded verbatim when it is a non-empty string list', async () => {
  const calls = [];
  const result = await createAgentViaBridge({
    bridgeRequest: async (requestPath, init) => {
      calls.push({ path: requestPath, body: JSON.parse(init.body) });
      return jsonResponse(201, { ok: true, agent: { name: 'multi' } });
    },
    body: sanitizeAgentCreationBody({
      name: 'multi',
      backend: 'her-v3',
      allowed_backends: ['her-v3', 'codex-cli'],
    }),
  });
  assert.equal(result.status, 201);
  assert.equal(calls[0].path, '/api/admin/add-agent');
  assert.deepEqual(calls[0].body.allowed_backends, ['her-v3', 'codex-cli']);
});

test('allowed_backends rejects anything but a non-empty string list', () => {
  const base = { name: 'a', backend: 'her-v3' };
  assert.equal(sanitizeAgentCreationBody({ ...base, allowed_backends: 'her-v3' }), null);
  assert.equal(sanitizeAgentCreationBody({ ...base, allowed_backends: { 0: 'her-v3' } }), null);
  assert.equal(sanitizeAgentCreationBody({ ...base, allowed_backends: [] }), null);
  assert.equal(sanitizeAgentCreationBody({ ...base, allowed_backends: ['her-v3', 7] }), null);
  assert.equal(sanitizeAgentCreationBody({ ...base, allowed_backends: ['her-v3', '   '] }), null);
  const ok = sanitizeAgentCreationBody({ ...base, allowed_backends: ['her-v3'] });
  assert.deepEqual(ok.allowed_backends, ['her-v3']);
});

test('a creation without allowed_backends still omits the field', () => {
  const body = sanitizeAgentCreationBody({ name: 'plain', backend: 'codex-cli' });
  assert.equal('allowed_backends' in body, false);
});
