import { fingerprintText } from '../shared/chat_draft_contract.js';

const TARGET_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
// F116: the transport must carry any result the existing business contract
// allows. A workflow package may carry artifacts up to 64 MiB in total
// (workflow_package.js), so the control line is bounded by that same budget
// plus a 1 MiB JSON envelope allowance. The Python client uses the same value
// (WorkflowPipeGateway.MAX_CONTROL_MESSAGE_BYTES).
const MAX_IPC_LINE_BYTES = 64 * 1024 * 1024 + 1024 * 1024;

export class WorkflowGatewayError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = 'WorkflowGatewayError';
    this.code = code;
    this.status = status;
  }
}

function conflict(message) {
  return new WorkflowGatewayError('hashi_connection_changed', message, 409);
}

function requireTarget(target) {
  for (const field of [
    'connection_id', 'remote_url', 'authorization_namespace', 'authenticated_instance_id',
  ]) {
    if (typeof target?.[field] !== 'string' || !target[field] || target[field].length > 512) {
      throw conflict(`Captured workflow target is missing ${field}.`);
    }
  }
  if (!TARGET_ID.test(target.connection_id) || !TARGET_ID.test(target.authenticated_instance_id)) {
    throw conflict('Captured workflow target identity is invalid.');
  }
  return Object.freeze({ ...target });
}

export function scopedTargetKey(target) {
  const value = requireTarget(target);
  return JSON.stringify([
    value.connection_id,
    value.remote_url,
    value.authorization_namespace,
    value.authenticated_instance_id,
  ]);
}

function configuredIdentity(registry, connectionId) {
  let connection;
  try { connection = registry.get(connectionId); }
  catch { throw conflict('Captured HASHI connection no longer exists.'); }
  if (!connection.enabled) throw conflict('Captured HASHI connection is disabled.');
  return {
    connection_id: connection.id,
    remote_url: connection.remote_url,
    authorization_namespace: fingerprintText(registry.sharedToken()),
  };
}

function assertConfiguration(registry, target) {
  const configured = configuredIdentity(registry, target.connection_id);
  for (const field of Object.keys(configured)) {
    if (configured[field] !== target[field]) {
      throw conflict(`Captured HASHI target changed: ${field}.`);
    }
  }
}

export async function captureScopedBrowserTarget(
  req,
  { registry, gateway, operationLabel = 'mutation' },
) {
  const scope = req.body?.invocation_scope;
  const requestedId = String(req.get('x-workbench-connection-id') || '').trim().toLowerCase();
  const requestedEndpoint = String(req.get('x-workbench-connection-scope') || '').trim();
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
    throw conflict(`The ${operationLabel} requires a complete connection scope.`);
  }
  if (!requestedId || !requestedEndpoint
      || requestedId !== String(scope.connection_id || '').trim().toLowerCase()
      || requestedEndpoint !== String(scope.endpoint_fingerprint || '').trim()) {
    throw conflict(`The ${operationLabel} request headers and connection scope differ.`);
  }
  const active = registry.active();
  if (!active || active.id !== requestedId
      || fingerprintText(active.remote_url) !== requestedEndpoint) {
    throw conflict(`Selected HASHI connection changed before the ${operationLabel}.`);
  }
  const candidate = configuredIdentity(registry, active.id);
  const instanceId = String(await gateway.verifiedInstanceId(active.id, { force: true }))
    .trim().toLowerCase();
  if (!TARGET_ID.test(instanceId)) {
    throw conflict('HASHI instance identity could not be verified.');
  }
  assertConfiguration(registry, candidate);
  if (registry.active()?.id !== candidate.connection_id) {
    throw conflict(`Selected HASHI connection changed during the ${operationLabel}.`);
  }
  if (String(scope.authorization_namespace || '') !== candidate.authorization_namespace
      || String(scope.authenticated_instance_id || '').trim().toLowerCase() !== instanceId) {
    throw conflict(`Browser HASHI identity is stale; refresh before the ${operationLabel}.`);
  }
  return requireTarget({ ...candidate, authenticated_instance_id: instanceId });
}

export async function captureWorkflowInvocationTarget(req, dependencies) {
  return captureScopedBrowserTarget(req, {
    ...dependencies,
    operationLabel: 'workflow submission',
  });
}

function parseApiPath(apiPath) {
  if (typeof apiPath !== 'string' || !apiPath.startsWith('/api/') || apiPath.includes('\\')) {
    throw new TypeError('Only canonical relative HASHI API paths are permitted.');
  }
  const parsed = new URL(apiPath, 'http://workflow.invalid');
  if (parsed.origin !== 'http://workflow.invalid' || parsed.hash) {
    throw new TypeError('Workflow HASHI API path is invalid.');
  }
  return parsed;
}

function validateRunnerOperation(method, apiPath, payload, boundSessions) {
  const parsed = parseApiPath(apiPath);
  const parts = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const sessions = Object.values(boundSessions || {});
  if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'sessions') {
    const session = sessions.find((item) => item.session_id === parts[3]);
    if (!session) throw conflict('Session is not bound to this workflow run.');
    const baseRead = method === 'GET' && parts.length === 4;
    const eventsRead = method === 'GET' && parts[4] === 'events' && parts.length === 5;
    const runRead = method === 'GET' && parts[4] === 'runs' && parts.length === 6;
    const confirmationRead = method === 'GET'
      && parts[4] === 'ingress-confirmations'
      && parts.length === 6
      && typeof parts[5] === 'string'
      && parts[5].length > 0;
    const admission = method === 'POST' && parts[4] === 'runs' && parts.length === 5;
    if (!baseRead && !eventsRead && !runRead && !confirmationRead && !admission) {
      throw new TypeError('Operation is outside the workflow gateway allowlist.');
    }
    for (const key of parsed.searchParams.keys()) {
      if (!eventsRead || !['after_sequence', 'limit'].includes(key)) {
        throw new TypeError('Unexpected workflow query parameter.');
      }
    }
    if (admission && payload?.session_context_generation !== session.context_generation) {
      throw conflict('Admission generation differs from the bound Session.');
    }
    return;
  }
  if (parts[0] === 'api' && parts[1] === 'agents' && parts[3] === 'requests'
      && parts[5] === 'cancel' && parts.length === 6 && method === 'POST') {
    const session = boundSessions?.[parts[2]];
    if (!session || payload?.session_id !== session.session_id
        || typeof payload?.run_id !== 'string' || !payload.run_id
        || typeof parts[4] !== 'string' || !parts[4]) {
      throw conflict('Cancel is missing its Agent, Session, Run, or request scope.');
    }
    return;
  }
  throw new TypeError('Operation is outside the workflow gateway allowlist.');
}

async function readJsonResponse(response) {
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_IPC_LINE_BYTES) {
    throw new TypeError('HASHI workflow response is too large.');
  }
  let body;
  try { body = JSON.parse(text); }
  catch { throw new TypeError('HASHI workflow response is not valid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('HASHI workflow response must be an object.');
  }
  return { status: response.status, body };
}

export function createFrozenWorkflowRequest(target, { registry, gateway }) {
  const bound = requireTarget(target);
  return async (method, apiPath, payload = undefined, { setup = false } = {}) => {
    const normalizedMethod = String(method).toUpperCase();
    if (setup) {
      const parsed = parseApiPath(apiPath);
      if (!(normalizedMethod === 'POST' && parsed.pathname === '/api/v1/sessions'
          && [...parsed.searchParams].length === 0
          && typeof payload?.agent_id === 'string' && payload.agent_id)) {
        throw new TypeError('Workflow setup only permits canonical Session creation.');
      }
    }
    assertConfiguration(registry, bound);
    const identity = await gateway.probe(bound.connection_id);
    if (!identity.online || !identity.authenticated
        || String(identity.instance?.instance_id || '').trim().toLowerCase()
          !== bound.authenticated_instance_id) {
      throw conflict('Captured authenticated HASHI instance is unavailable.');
    }
    assertConfiguration(registry, bound);
    const response = await gateway.request(apiPath, {
      method: normalizedMethod,
      headers: {
        Accept: 'application/json',
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    }, bound.connection_id);
    return readJsonResponse(response);
  };
}

export function createFrozenAgentLifecycleRequest(target, agentId, { registry, gateway }) {
  const bound = requireTarget(target);
  const normalizedAgentId = String(agentId || '').trim();
  if (!normalizedAgentId || normalizedAgentId.length > 160
      || /[\u0000-\u001F\u007F/?#&=]/u.test(normalizedAgentId)) {
    throw new TypeError('A valid Agent id is required for a lifecycle request.');
  }
  const mutationPath = `/api/agents/${encodeURIComponent(normalizedAgentId)}/active`;
  return async (method, apiPath, payload = undefined) => {
    const normalizedMethod = String(method).toUpperCase();
    const lifecycleRead = normalizedMethod === 'GET'
      && apiPath === '/api/agents?include_inactive=1'
      && payload === undefined;
    const lifecycleWrite = normalizedMethod === 'POST'
      && apiPath === mutationPath
      && typeof payload?.is_active === 'boolean'
      && Object.keys(payload).length === 1;
    if (!lifecycleRead && !lifecycleWrite) {
      throw new TypeError('Lifecycle gateway only permits its bound Agent action and readback.');
    }
    assertConfiguration(registry, bound);
    const identity = await gateway.probe(bound.connection_id);
    if (!identity.online || !identity.authenticated
        || String(identity.instance?.instance_id || '').trim().toLowerCase()
          !== bound.authenticated_instance_id) {
      throw conflict('Captured authenticated HASHI instance is unavailable.');
    }
    assertConfiguration(registry, bound);
    const response = await gateway.request(apiPath, {
      method: normalizedMethod,
      headers: {
        Accept: 'application/json',
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    }, bound.connection_id);
    return readJsonResponse(response);
  };
}

export function createRunnerGatewayHandler({ request, boundSessions }) {
  const sessions = structuredClone(boundSessions || {});
  return async (envelope) => {
    if (!envelope || typeof envelope.id !== 'string' || !envelope.id
        || envelope.id.length > 128) {
      throw new TypeError('Workflow IPC request identity is invalid.');
    }
    const method = String(envelope.method || '').toUpperCase();
    const apiPath = envelope.api_path;
    validateRunnerOperation(method, apiPath, envelope.payload, sessions);
    return { id: envelope.id, ...(await request(method, apiPath, envelope.payload)) };
  };
}

function errorPayload(error) {
  return {
    code: String(error?.code || 'workflow_gateway_failed'),
    message: String(error?.message || error || 'Workflow gateway failed.').slice(0, 1000),
  };
}

export function attachWorkflowGatewayPipe(requests, responses, handler) {
  if (!requests || typeof requests.on !== 'function'
      || !responses || typeof responses.write !== 'function') {
    throw new TypeError('Workflow child pipes are unavailable.');
  }
  requests.on('error', () => responses.destroy());
  responses.on('error', () => requests.destroy());
  requests.setEncoding('utf8');
  let buffered = '';
  const write = (value) => {
    const encoded = `${JSON.stringify(value)}\n`;
    if (Buffer.byteLength(encoded, 'utf8') <= MAX_IPC_LINE_BYTES && !responses.destroyed) {
      responses.write(encoded);
    } else if (!responses.destroyed) {
      // F117: one oversized response must not tear down the shared pipe and
      // every other in-flight request with it — fail this request only.
      responses.write(`${JSON.stringify({
        id: typeof value?.id === 'string' ? value.id : '',
        error: {
          code: 'workflow_ipc_response_too_large',
          message: 'Workflow IPC response is too large.',
        },
      })}\n`);
    }
  };
  requests.on('data', (chunk) => {
    buffered += chunk;
    let newline = buffered.indexOf('\n');
    while (newline >= 0) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      // F117: the inbound cap applies to each individual message, including a
      // complete line. An oversized request is rejected on its own instead of
      // tearing down the shared pipe.
      if (Buffer.byteLength(line, 'utf8') > MAX_IPC_LINE_BYTES) {
        let oversizedId = '';
        try { oversizedId = String(JSON.parse(line)?.id || ''); } catch {}
        write({
          id: oversizedId,
          error: {
            code: 'workflow_ipc_request_too_large',
            message: 'Workflow IPC request is too large.',
          },
        });
      } else {
        // F122: dispatch independently — a slow handler must not serialise every
        // other request. Responses carry their request id, so order is irrelevant.
        void (async () => {
          let envelope;
          try {
            envelope = JSON.parse(line);
            write(await handler(envelope));
          } catch (error) {
            write({
              id: typeof envelope?.id === 'string' ? envelope.id : '',
              error: errorPayload(error),
            });
          }
        })();
      }
      newline = buffered.indexOf('\n');
    }
    // F117: cap only the undelimited remainder, after complete messages have
    // been split out of the chunk.
    if (Buffer.byteLength(buffered, 'utf8') > MAX_IPC_LINE_BYTES) {
      requests.destroy(new Error('Workflow IPC request is too large.'));
    }
  });
  return requests;
}
