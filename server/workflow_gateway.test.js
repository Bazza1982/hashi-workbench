import assert from 'node:assert/strict';
import test from 'node:test';

import { fingerprintText } from '../shared/chat_draft_contract.js';
import {
  captureScopedBrowserTarget,
  captureWorkflowInvocationTarget,
  createFrozenAgentLifecycleRequest,
  createFrozenWorkflowRequest,
  createRunnerGatewayHandler,
  WorkflowGatewayError,
} from './workflow_gateway.js';

function fixture() {
  const state = {
    active: 'a',
    token: 'token-a',
    connections: {
      a: { id: 'a', remote_url: 'https://a.example', enabled: true },
      b: { id: 'b', remote_url: 'https://b.example', enabled: true },
    },
  };
  const registry = {
    active: () => state.connections[state.active] || null,
    get: (id) => {
      if (!state.connections[id]) throw new Error('missing');
      return state.connections[id];
    },
    sharedToken: () => state.token,
  };
  const calls = [];
  const gateway = {
    async verifiedInstanceId(id) { return `instance-${id}`; },
    async probe(id) {
      return {
        online: true,
        authenticated: true,
        instance: { instance_id: `instance-${id}` },
      };
    },
    async request(apiPath, init, connectionId) {
      calls.push({ apiPath, init, connectionId });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
  const scope = {
    connection_id: 'a',
    endpoint_fingerprint: fingerprintText('https://a.example'),
    authorization_namespace: fingerprintText('token-a'),
    authenticated_instance_id: 'instance-a',
  };
  const request = {
    body: { invocation_scope: scope },
    get(name) {
      return name.toLowerCase() === 'x-workbench-connection-id'
        ? scope.connection_id
        : scope.endpoint_fingerprint;
    },
  };
  return { state, registry, gateway, calls, scope, request };
}

test('submission captures a complete verified target and rechecks after identity await', async () => {
  const value = fixture();
  const target = await captureWorkflowInvocationTarget(value.request, value);
  assert.deepEqual(target, {
    connection_id: 'a',
    remote_url: 'https://a.example',
    authorization_namespace: fingerprintText('token-a'),
    authenticated_instance_id: 'instance-a',
  });

  value.gateway.verifiedInstanceId = async () => {
    value.state.active = 'b';
    return 'instance-a';
  };
  await assert.rejects(
    captureWorkflowInvocationTarget(value.request, value),
    (error) => error instanceof WorkflowGatewayError
      && error.code === 'hashi_connection_changed',
  );
});

test('stale browser authorization or instance evidence is rejected', async () => {
  const value = fixture();
  value.request.body.invocation_scope = {
    ...value.scope,
    authorization_namespace: 'stale',
  };
  await assert.rejects(
    captureWorkflowInvocationTarget(value.request, value),
    (error) => error.code === 'hashi_connection_changed',
  );
});

test('Agent lifecycle scope rejects a stale active connection before any remote request', async () => {
  const value = fixture();
  value.state.active = 'b';
  await assert.rejects(
    captureScopedBrowserTarget(value.request, {
      ...value,
      operationLabel: 'Agent lifecycle change',
    }),
    (error) => error.code === 'hashi_connection_changed' && error.status === 409,
  );
  assert.equal(value.calls.length, 0);
});

test('frozen Agent lifecycle request keeps its original target and strips invocation scope', async () => {
  const value = fixture();
  const target = await captureScopedBrowserTarget(value.request, value);
  const request = createFrozenAgentLifecycleRequest(target, 'kurage', value);
  value.state.active = 'b';
  await request('POST', '/api/agents/kurage/active', { is_active: true });
  await request('GET', '/api/agents?include_inactive=1');
  assert.deepEqual(value.calls.map((call) => call.connectionId), ['a', 'a']);
  assert.deepEqual(JSON.parse(value.calls[0].init.body), { is_active: true });
  assert.equal(value.calls[1].init.body, undefined);

  value.state.token = 'replacement-token';
  await assert.rejects(
    request('GET', '/api/agents?include_inactive=1'),
    (error) => error.code === 'hashi_connection_changed',
  );
  assert.equal(value.calls.length, 2);
});

test('frozen request keeps target A after UI selects B and fails if A mutates', async () => {
  const value = fixture();
  const target = await captureWorkflowInvocationTarget(value.request, value);
  const request = createFrozenWorkflowRequest(target, value);
  value.state.active = 'b';
  await request('GET', '/api/v1/sessions/session-a');
  assert.equal(value.calls[0].connectionId, 'a');

  value.state.connections.a = {
    ...value.state.connections.a,
    remote_url: 'https://replaced.example',
  };
  await assert.rejects(
    request('GET', '/api/v1/sessions/session-a'),
    (error) => error.code === 'hashi_connection_changed',
  );
  assert.equal(value.calls.length, 1);
});

test('runner gateway permits bound reads, exact confirmation lookup and full-scope cancel', async () => {
  const calls = [];
  const handler = createRunnerGatewayHandler({
    boundSessions: {
      writer: {
        agent_id: 'writer',
        session_id: 'session-a',
        owner_id: 'owner-a',
        context_generation: 3,
      },
    },
    request: async (method, apiPath, payload) => {
      calls.push({ method, apiPath, payload });
      return { status: 202, body: { ok: true } };
    },
  });
  await handler({
    id: 'one',
    method: 'POST',
    api_path: '/api/v1/sessions/session-a/runs',
    payload: { session_context_generation: 3 },
  });
  await handler({
    id: 'two',
    method: 'GET',
    api_path: '/api/v1/sessions/session-a/ingress-confirmations/conf-1',
  });
  await handler({
    id: 'three',
    method: 'POST',
    api_path: '/api/agents/writer/requests/request-1/cancel',
    payload: { session_id: 'session-a', run_id: 'run-1' },
  });
  assert.equal(calls.length, 3);
  await assert.rejects(handler({
    id: 'wrong-session',
    method: 'GET',
    api_path: '/api/v1/sessions/session-b',
  }), (error) => error.code === 'hashi_connection_changed');
  await assert.rejects(handler({
    id: 'wrong-generation',
    method: 'POST',
    api_path: '/api/v1/sessions/session-a/runs',
    payload: { session_context_generation: 4 },
  }), (error) => error.code === 'hashi_connection_changed');
  await assert.rejects(handler({
    id: 'wrong-session-confirmation',
    method: 'GET',
    api_path: '/api/v1/sessions/session-b/ingress-confirmations/conf-1',
  }), (error) => error.code === 'hashi_connection_changed');
  await assert.rejects(handler({
    id: 'confirmation-query',
    method: 'GET',
    api_path: '/api/v1/sessions/session-a/ingress-confirmations/conf-1?include=all',
  }), (error) => error instanceof TypeError);
  await assert.rejects(handler({
    id: 'confirmation-decision',
    method: 'POST',
    api_path: '/api/v1/sessions/session-a/ingress-confirmations/conf-1/decision',
    payload: { decision: 'confirm' },
  }), (error) => error instanceof TypeError);
  assert.equal(calls.length, 3);
});
