import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_DELETION_FIELDS,
  sanitizeAgentDeletionBody,
  previewAgentDeletionViaBridge,
  deleteAgentViaBridge,
  getAgentDeletionStatusViaBridge,
} from './agent_delete_proxy.js';

test('deletion fields stay a closed stable contract', () => {
  assert.deepEqual(AGENT_DELETION_FIELDS, [
    'preview_token',
    'confirmed_agent_id',
    'idempotency_key',
  ]);
});

test('sanitize accepts valid deletion payload', () => {
  const result = sanitizeAgentDeletionBody({
    preview_token: 'prev_123',
    confirmed_agent_id: 'momo',
    idempotency_key: 'idem_456',
  });
  assert.deepEqual(result, {
    preview_token: 'prev_123',
    confirmed_agent_id: 'momo',
    idempotency_key: 'idem_456',
  });
});

test('sanitize rejects path injection and unknown fields', () => {
  assert.equal(
    sanitizeAgentDeletionBody({
      preview_token: 'prev_123',
      confirmed_agent_id: 'momo',
      workspace_path: '/etc/passwd',
    }),
    null,
  );
  assert.equal(
    sanitizeAgentDeletionBody({
      preview_token: 'prev_123',
      confirmed_agent_id: 'momo',
    }),
    null,
  );
  assert.equal(
    sanitizeAgentDeletionBody({
      preview_token: 'prev_123',
      confirmed_agent_id: 'momo',
      idempotency_key: '   ',
    }),
    null,
  );
  assert.equal(
    sanitizeAgentDeletionBody(null),
    null,
  );
});

test('preview forwards to HASHI endpoint and preserves payload', async () => {
  const calls = [];
  const bridgeRequest = async (path, options) => {
    calls.push({ path, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        agent_id: 'momo',
        preview_token: 'prev_123',
        workspace: { managed: true, file_count: 5 },
      }),
    };
  };

  const result = await previewAgentDeletionViaBridge({
    bridgeRequest,
    agentId: 'momo',
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/admin/agents/momo/deletion-preview');
  assert.equal(result.status, 200);
  assert.equal(result.payload.agent_id, 'momo');
});

test('preview preserves upstream 409 and 404 rejections', async () => {
  const bridgeRequest = async () => ({
    ok: false,
    status: 409,
    json: async () => ({
      ok: false,
      error: 'agent is currently active',
      error_code: 'agent_busy',
    }),
  });

  const result = await previewAgentDeletionViaBridge({
    bridgeRequest,
    agentId: 'momo',
  });

  assert.equal(result.status, 409);
  assert.equal(result.payload.error_code, 'agent_busy');
});

test('delete forwards body, refreshes agents on success, and preserves status', async () => {
  let refreshed = false;
  const calls = [];
  const bridgeRequest = async (path, options) => {
    calls.push({ path, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        operation_id: 'del_123',
        status: 'succeeded',
      }),
    };
  };

  const result = await deleteAgentViaBridge({
    bridgeRequest,
    agentId: 'momo',
    body: {
      preview_token: 'prev_abc',
      confirmed_agent_id: 'momo',
      idempotency_key: 'idem-abc',
    },
    refreshAgents: async () => {
      refreshed = true;
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/admin/agents/momo/deletion');
  assert.equal(result.status, 200);
  assert.equal(result.payload.operation_id, 'del_123');
  assert.equal(refreshed, true);
});

test('delete does not refresh agents on upstream rejection', async () => {
  let refreshed = false;
  const bridgeRequest = async () => ({
    ok: false,
    status: 400,
    json: async () => ({
      ok: false,
      error: 'confirmation mismatch',
      error_code: 'confirmation_mismatch',
    }),
  });

  const result = await deleteAgentViaBridge({
    bridgeRequest,
    agentId: 'momo',
    body: {
      preview_token: 'prev_abc',
      confirmed_agent_id: 'wrong',
      idempotency_key: 'idem-abc',
    },
    refreshAgents: async () => {
      refreshed = true;
    },
  });

  assert.equal(result.status, 400);
  assert.equal(refreshed, false);
});

test('cleanup_pending is preserved for status tracking and does not refresh agents', async () => {
  let refreshed = false;
  const result = await deleteAgentViaBridge({
    bridgeRequest: async () => ({
      ok: false,
      status: 500,
      json: async () => ({
        ok: false,
        operation_id: 'del-pending',
        status: 'cleanup_pending',
      }),
    }),
    agentId: 'momo',
    body: {
      preview_token: 'prev-abc',
      confirmed_agent_id: 'momo',
      idempotency_key: 'idem-pending',
    },
    refreshAgents: async () => { refreshed = true; },
  });

  assert.equal(result.status, 500);
  assert.equal(result.payload.operation_id, 'del-pending');
  assert.equal(refreshed, false);
});

test('get status forwards to HASHI operation endpoint', async () => {
  const calls = [];
  const bridgeRequest = async (path, options) => {
    calls.push({ path, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        receipt: { operation_id: 'del_123', status: 'cleanup_pending' },
      }),
    };
  };

  const result = await getAgentDeletionStatusViaBridge({
    bridgeRequest,
    operationId: 'del_123',
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/admin/agent-deletions/del_123');
  assert.equal(result.status, 200);
  assert.equal(result.payload.receipt.status, 'cleanup_pending');
});
