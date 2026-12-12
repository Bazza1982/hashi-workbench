/**
 * Thin Workbench proxy for HASHI agent creation.
 *
 * Workbench never builds HASHI internal configuration here: the public
 * creation intent is forwarded verbatim to the HASHI-owned
 * POST /api/admin/add-agent endpoint, upstream status codes are preserved,
 * and the local agent snapshot is refreshed only after a confirmed success.
 */

export const AGENT_CREATION_INTENT_FIELDS = Object.freeze([
  'name',
  'display_name',
  'backend',
  'model',
  'provider',
  'effort',
  'is_active',
  'restricted',
  'allowed_backends',
]);

/**
 * Accept only the stable public creation intent.  Unknown fields and the
 * raw `agent_cfg` injection vector are rejected deterministically.
 */
export function sanitizeAgentCreationBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if ('agent_cfg' in raw) return null;
  const body = {};
  for (const key of AGENT_CREATION_INTENT_FIELDS) {
    if (key in raw) body[key] = raw[key];
  }
  const unknown = Object.keys(raw).filter(
    (key) => !AGENT_CREATION_INTENT_FIELDS.includes(key),
  );
  if (unknown.length > 0) return null;
  if (typeof body.name !== 'string' || !body.name.trim()) return null;
  if (typeof body.backend !== 'string' || !body.backend.trim()) return null;
  for (const field of ['display_name', 'model', 'provider', 'effort']) {
    if (body[field] !== undefined && body[field] !== null
        && typeof body[field] !== 'string') return null;
  }
  if (body.is_active !== undefined && typeof body.is_active !== 'boolean') return null;
  if (body.restricted !== undefined && typeof body.restricted !== 'boolean') return null;
  if (body.allowed_backends !== undefined) {
    const backends = body.allowed_backends;
    if (!Array.isArray(backends) || backends.length === 0) return null;
    if (!backends.every((item) => typeof item === 'string' && item.trim())) return null;
  }
  return body;
}

/**
 * Forward one creation request and normalise the result.
 * - `bridgeRequest` is the Workbench bridge abstraction (remote gateway or
 *   legacy local bridge).
 * - `refreshAgents` reloads the live agent snapshot after success.
 * - returns `{ status, payload }`; upstream statuses are preserved.
 */
export async function createAgentViaBridge({
  bridgeRequest,
  body,
  refreshAgents,
  debugLog,
}) {
  debugLog?.record('agent.create.requested', {
    name: body?.name ?? null,
    backend: body?.backend ?? null,
  });
  const response = await bridgeRequest('/api/admin/add-agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    debugLog?.record('agent.create.upstream_rejected', {
      status: response.status,
      error_code: payload?.error_code ?? null,
    });
    return { status: response.status, payload };
  }
  await refreshAgents?.().catch(() => null);
  debugLog?.record('agent.create.succeeded', {
    name: payload?.agent?.name ?? body?.name ?? null,
  });
  return { status: response.status || 201, payload };
}
