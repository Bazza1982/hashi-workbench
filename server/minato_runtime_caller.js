import crypto from 'node:crypto';

export const DEFAULT_CANVAS_AGENT_SCOPES = Object.freeze([
  'minato.surface.read',
  'minato.operation.invoke',
  'minato.profile.apply',
  'minato.profile.propose',
  'minato.profile.read',
  'shimanto.apply',
  'shimanto.propose',
  'shimanto.read',
  'superloop.read',
  'workflow.run.approve',
  'workflow.run.read',
  'canvas.approval.decide',
  'canvas.approval.request',
  'canvas.create',
  'canvas.discover',
  'canvas.handoff.deliver',
  'canvas.handoff.prepare',
  'canvas.layout',
  'canvas.propose',
  'canvas.read',
  'canvas.source.read',
  'canvas.source.refresh',
]);

const CALLER_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

function safeEqual(leftValue, rightValue) {
  const left = Buffer.from(String(leftValue || ''), 'utf8');
  const right = Buffer.from(String(rightValue || ''), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}
function bearerToken(req) {
  const authorization = String(req?.get?.('authorization') || '').trim();
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function namespacedHeader(req, canonicalName, suffix) {
  const current = String(req?.get?.(canonicalName) || '').trim();
  if (current) return current;
  if (!/^[a-z]+(?:-[a-z]+)*$/u.test(suffix)) return '';
  const pattern = new RegExp(
    `^x-[a-z][a-z0-9-]{0,63}-${suffix}$`,
    'u',
  );
  const matches = Object.entries(req?.headers || {})
    .filter(([name, value]) => pattern.test(String(name).toLowerCase()) && String(value || '').trim())
    .map(([, value]) => String(value).trim());
  return matches.length === 1 ? matches[0] : '';
}

function requestToken(req) {
  return String(
    namespacedHeader(req, 'x-hashi-caller-token', 'caller-token')
    || req?.get?.('x-workbench-token')
    || bearerToken(req),
  ).trim();
}

function normalizeConfiguredCallers(value) {
  if (!value) return [];
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return [];
    const token = String(record.token || '').trim();
    const principalType = ['agent', 'service'].includes(record.principal_type)
      ? record.principal_type
      : 'agent';
    const principalId = String(record.principal_id || '').trim();
    if (token.length < 20 || !CALLER_ID.test(principalId)) return [];
    const scopes = Array.isArray(record.scopes)
      ? [...new Set(record.scopes.map(String).map((item) => item.trim()).filter(Boolean))]
      : [...DEFAULT_CANVAS_AGENT_SCOPES];
    return [{
      token,
      principal_type: principalType,
      principal_id: principalId,
      assurance: principalType === 'service'
        ? 'authenticated_service'
        : 'authenticated_bridge',
      scopes,
      transport: 'minato_mcp',
    }];
  });
}

/**
 * Resolve a Minato caller exclusively from server-held credentials.
 *
 * A caller may never choose its principal through tool arguments. Development
 * runtimes support two credential forms:
 *
 * 1. A per-principal token in HASHI_WORKBENCH_MINATO_CALLERS_JSON.
 * 2. The Bridge admin token plus X-HASHI-Agent-Id. The latter is accepted
 *    only for an agent present in Bridge's configured directory.
 *
 * A valid Bridge token without an Agent assertion is an authenticated service,
 * never a human and never an arbitrary Agent.
 */
export function createMinatoRuntimeCallerResolver({
  bridgeAdminToken = '',
  configuredCallers = process.env.HASHI_WORKBENCH_MINATO_CALLERS_JSON || '',
  getAgentMap,
  agentScopes = DEFAULT_CANVAS_AGENT_SCOPES,
} = {}) {
  const bridgeToken = String(bridgeAdminToken || '').trim();
  const records = normalizeConfiguredCallers(configuredCallers);
  const safeAgentScopes = [...new Set((agentScopes || []).map(String).filter(Boolean))];

  return async function resolveRuntimeCaller(req) {
    const token = requestToken(req);
    if (!token) return null;

    const configured = records.find((record) => safeEqual(token, record.token));
    if (configured) {
      if (
        configured.principal_type === 'agent'
        && typeof getAgentMap === 'function'
        && !getAgentMap().has(configured.principal_id)
      ) {
        return null;
      }
      return {
        principal_type: configured.principal_type,
        principal_id: configured.principal_id,
        assurance: configured.assurance,
        scopes: [...configured.scopes],
        transport: configured.transport,
      };
    }

    if (!bridgeToken || !safeEqual(token, bridgeToken)) return null;
    const assertedAgentId = namespacedHeader(req, 'x-hashi-agent-id', 'agent-id');
    if (assertedAgentId) {
      const agents = typeof getAgentMap === 'function' ? getAgentMap() : null;
      if (!CALLER_ID.test(assertedAgentId) || !agents?.has(assertedAgentId)) return null;
      return {
        principal_type: 'agent',
        principal_id: assertedAgentId,
        assurance: 'authenticated_bridge',
        scopes: safeAgentScopes,
        transport: 'minato_mcp',
      };
    }

    return {
      principal_type: 'service',
      principal_id: 'bridge-u',
      assurance: 'authenticated_service',
      scopes: safeAgentScopes,
      transport: 'minato_mcp',
    };
  };
}
