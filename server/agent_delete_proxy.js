/**
 * Thin Workbench proxy for HASHI agent deletion.
 *
 * Workbench never deletes HASHI files or mutates agents.json directly:
 * the deletion preview, confirmation commit, and status receipts are forwarded
 * verbatim to the HASHI-owned admin endpoints, upstream status codes and stable
 * error codes are preserved, and the local agent snapshot is refreshed only
 * after authoritative deletion.
 */
import { agentDeletionOperationOutcome } from '../shared/agent_deletion_contract.js';

export const AGENT_DELETION_FIELDS = Object.freeze([
  'preview_token',
  'confirmed_agent_id',
  'idempotency_key',
]);

/**
 * Accept only the stable deletion intent fields.
 * Arbitrary extra fields or path-bearing payloads are rejected deterministically.
 */
export function sanitizeAgentDeletionBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const body = {};
  for (const key of AGENT_DELETION_FIELDS) {
    if (key in raw && raw[key] !== undefined && raw[key] !== null) {
      body[key] = String(raw[key]).trim();
    }
  }
  const unknown = Object.keys(raw).filter(
    (key) => !AGENT_DELETION_FIELDS.includes(key),
  );
  if (unknown.length > 0) return null;
  if (!body.preview_token) return null;
  if (!body.confirmed_agent_id) return null;
  if (!body.idempotency_key) return null;
  return body;
}

/**
 * Forward one deletion-preview request and normalise the result.
 */
export async function previewAgentDeletionViaBridge({
  bridgeRequest,
  agentId,
  debugLog,
}) {
  const normalizedId = String(agentId || '').trim();
  if (!normalizedId) {
    return {
      status: 400,
      payload: {
        ok: false,
        error: 'agent ID is required',
        error_code: 'invalid_agent_id',
      },
    };
  }
  debugLog?.record('agent.delete_preview.requested', { agent_id: normalizedId });
  const response = await bridgeRequest(
    `/api/admin/agents/${encodeURIComponent(normalizedId)}/deletion-preview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    },
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    debugLog?.record('agent.delete_preview.upstream_rejected', {
      agent_id: normalizedId,
      status: response.status,
      error_code: payload?.error_code ?? null,
    });
    return { status: response.status, payload };
  }
  debugLog?.record('agent.delete_preview.succeeded', { agent_id: normalizedId });
  return { status: response.status || 200, payload };
}

/**
 * Forward one deletion commit request and normalise the result.
 * Refreshes local agent snapshot only after authoritative completion.
 */
export async function deleteAgentViaBridge({
  bridgeRequest,
  agentId,
  body,
  refreshAgents,
  debugLog,
}) {
  const normalizedId = String(agentId || '').trim();
  if (!normalizedId) {
    return {
      status: 400,
      payload: {
        ok: false,
        error: 'agent ID is required',
        error_code: 'invalid_agent_id',
      },
    };
  }
  debugLog?.record('agent.delete.requested', {
    agent_id: normalizedId,
    confirmed_agent_id: body?.confirmed_agent_id ?? null,
  });
  const response = await bridgeRequest(
    `/api/admin/agents/${encodeURIComponent(normalizedId)}/deletion`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  const payload = await response.json().catch(() => ({}));
  const outcome = agentDeletionOperationOutcome(payload);
  // HASHI2 deliberately uses cleanup_pending with an operation receipt even
  // when the immediate cleanup result is not a 2xx completion. Preserve that
  // receipt so the browser can continue tracking it rather than declaring it done.
  const acceptedPendingReceipt = outcome.phase === 'pending'
    && Boolean(outcome.operationId) && Boolean(outcome.status);
  if (!response.ok && !acceptedPendingReceipt) {
    debugLog?.record('agent.delete.upstream_rejected', {
      agent_id: normalizedId,
      status: response.status,
      error_code: payload?.error_code ?? null,
    });
    return { status: response.status, payload };
  }
  if (outcome.phase === 'succeeded') await refreshAgents?.().catch(() => null);
  debugLog?.record(`agent.delete.${outcome.phase}`, {
    agent_id: normalizedId,
    operation_id: outcome.operationId || null,
    status: outcome.status || null,
  });
  return { status: response.status || 200, payload };
}

/**
 * Query the status of an ongoing or pending deletion operation receipt.
 */
export async function getAgentDeletionStatusViaBridge({
  bridgeRequest,
  operationId,
  debugLog,
}) {
  const normalizedOpId = String(operationId || '').trim();
  if (!normalizedOpId) {
    return {
      status: 400,
      payload: {
        ok: false,
        error: 'operation ID is required',
        error_code: 'invalid_operation_id',
      },
    };
  }
  const response = await bridgeRequest(
    `/api/admin/agent-deletions/${encodeURIComponent(normalizedOpId)}`,
    {
      method: 'GET',
    },
  );
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}
