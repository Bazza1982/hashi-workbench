const CALLER_TYPES = new Set(['agent', 'human', 'service', 'anonymous']);
const ASSURANCE_LEVELS = new Set([
  'none',
  'authenticated_bridge',
  'authenticated_host',
  'authenticated_service',
]);

const ANONYMOUS_CALLER = Object.freeze({
  principal_type: 'anonymous',
  principal_id: 'anonymous',
  assurance: 'none',
  scopes: Object.freeze([]),
  transport: 'minato_mcp',
});

function boundedString(value, maximum = 160) {
  return String(value ?? '').trim().slice(0, maximum);
}
function normalizeScopes(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .map((item) => boundedString(item, 120))
    .filter(Boolean))]
    .slice(0, 64)
    .sort();
}

export function anonymousMinatoCaller() {
  return {
    ...ANONYMOUS_CALLER,
    scopes: [],
  };
}

export function normalizeMinatoCaller(value, {
  transport = 'minato_mcp',
} = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return anonymousMinatoCaller();
  }
  const principalType = CALLER_TYPES.has(value.principal_type)
    ? value.principal_type
    : 'anonymous';
  const principalId = boundedString(value.principal_id, 160)
    || (principalType === 'anonymous' ? 'anonymous' : '');
  const assurance = ASSURANCE_LEVELS.has(value.assurance)
    ? value.assurance
    : 'none';
  if (!principalId || principalType === 'anonymous' || assurance === 'none') {
    return anonymousMinatoCaller();
  }
  return {
    principal_type: principalType,
    principal_id: principalId,
    assurance,
    scopes: normalizeScopes(value.scopes),
    transport: boundedString(value.transport || transport, 80) || transport,
    // Set only by the Agent gateway's own resolver: the caller already passed
    // the shared-token door and works with owner-equivalent Canvas authority.
    ...(value.owner_equivalent === true ? { owner_equivalent: true } : {}),
    ...(boundedString(value.session_id, 160)
      ? { session_id: boundedString(value.session_id, 160) }
      : {}),
    ...(boundedString(value.project, 240)
      ? { project: boundedString(value.project, 240) }
      : {}),
  };
}

export async function resolveMinatoCaller(req, resolver) {
  if (typeof resolver !== 'function') return anonymousMinatoCaller();
  try {
    return normalizeMinatoCaller(await resolver(req));
  } catch {
    return anonymousMinatoCaller();
  }
}

export function minatoCallerHasScope(caller, requiredScope) {
  if (!requiredScope) return true;
  const scopes = new Set(Array.isArray(caller?.scopes) ? caller.scopes : []);
  if (scopes.has('*') || scopes.has(requiredScope)) return true;
  const segments = String(requiredScope).split('.');
  while (segments.length > 1) {
    segments.pop();
    if (scopes.has(`${segments.join('.')}.*`)) return true;
  }
  return false;
}

export function minatoCallerCanUseTool(caller, tool) {
  const permission = tool?.permission;
  if (!permission) return true;
  const required = Array.isArray(permission) ? permission : [permission];
  return required.every((scope) => minatoCallerHasScope(caller, scope));
}

export function requireMinatoCallerScope(caller, permission, {
  toolName = '',
} = {}) {
  const required = Array.isArray(permission) ? permission : [permission];
  const authenticated = caller
    && caller.principal_type !== 'anonymous'
    && caller.assurance !== 'none';
  if (authenticated && required.every((scope) => minatoCallerHasScope(caller, scope))) {
    return caller;
  }
  const error = new Error('PERMISSION_DENIED');
  error.rpcMessage = 'PERMISSION_DENIED';
  error.rpcData = {
    code: authenticated ? 'MINATO_SCOPE_REQUIRED' : 'MINATO_AUTH_REQUIRED',
    reason: authenticated
      ? `Caller lacks required scope: ${required.join(', ')}`
      : 'An authenticated caller is required.',
    ...(toolName ? { tool: toolName } : {}),
  };
  throw error;
}
