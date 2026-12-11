import { fingerprintText } from '../shared/chat_draft_contract.js';

const TARGET_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

function conflict(message) {
  const error = new Error(message);
  error.name = 'SimpleGatewayError';
  error.code = 'hashi_connection_changed';
  error.status = 409;
  return error;
}

function header(req, name) {
  return String(req?.get?.(name) || '').trim();
}

function epoch(value) {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) throw conflict('Desktop connection generation is missing or invalid.');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw conflict('Desktop connection generation is invalid.');
  return parsed;
}

function configuredTarget(registry, connectionId) {
  let connection;
  try { connection = registry.get(connectionId); }
  catch { throw conflict('Captured HASHI connection no longer exists.'); }
  if (!connection?.enabled) throw conflict('Captured HASHI connection is disabled.');
  return {
    connection_id: String(connection.id || '').trim().toLowerCase(),
    remote_url: String(connection.remote_url || '').trim(),
    authorization_namespace: fingerprintText(registry.sharedToken()),
  };
}

function assertConfigured(registry, target) {
  const configured = configuredTarget(registry, target.connection_id);
  for (const field of ['connection_id', 'remote_url', 'authorization_namespace']) {
    if (configured[field] !== target[field]) throw conflict(`Captured HASHI target changed: ${field}.`);
  }
  return configured;
}

function requireTarget(target) {
  for (const field of [
    'connection_id', 'remote_url', 'authorization_namespace', 'authenticated_instance_id',
  ]) {
    if (typeof target?.[field] !== 'string' || !target[field] || target[field].length > 2048) {
      throw conflict(`Desktop connection scope is missing ${field}.`);
    }
  }
  if (!TARGET_ID.test(target.connection_id) || !TARGET_ID.test(target.authenticated_instance_id)
      || !Number.isSafeInteger(target.connection_epoch) || target.connection_epoch < 0) {
    throw conflict('Desktop connection scope is invalid.');
  }
  return Object.freeze({ ...target });
}

export async function captureSimpleGatewayTarget(req, {
  registry,
  gateway,
  getConnectionEpoch,
}) {
  const requested = {
    connection_id: header(req, 'x-workbench-connection-id').toLowerCase(),
    remote_url: header(req, 'x-workbench-connection-url'),
    authorization_namespace: header(req, 'x-workbench-authorization-namespace'),
    authenticated_instance_id: header(req, 'x-workbench-instance-id').toLowerCase(),
    connection_epoch: epoch(header(req, 'x-workbench-connection-epoch')),
  };
  requireTarget(requested);
  const active = registry.active();
  if (!active || String(active.id).toLowerCase() !== requested.connection_id
      || String(active.remote_url || '').trim() !== requested.remote_url) {
    throw conflict('Selected HASHI connection changed before the Desktop request.');
  }
  const configured = configuredTarget(registry, requested.connection_id);
  const instanceId = String(await gateway.verifiedInstanceId(requested.connection_id, { force: true }))
    .trim().toLowerCase();
  const current = registry.active();
  assertConfigured(registry, configured);
  if (!current || String(current.id).toLowerCase() !== configured.connection_id
      || String(current.remote_url || '').trim() !== configured.remote_url) {
    throw conflict('Selected HASHI connection changed during the Desktop request.');
  }
  const currentEpoch = Number(getConnectionEpoch());
  if (requested.authorization_namespace !== configured.authorization_namespace
      || requested.authenticated_instance_id !== instanceId
      || requested.connection_epoch !== currentEpoch) {
    throw conflict('Desktop HASHI identity is stale; refresh before retrying.');
  }
  return requireTarget({
    ...configured,
    authenticated_instance_id: instanceId,
    connection_epoch: currentEpoch,
  });
}

export function createFrozenSimpleRequest(target, { registry, gateway }) {
  const bound = requireTarget(target);
  return async (apiPath, options = {}) => {
    assertConfigured(registry, bound);
    const instanceId = String(await gateway.verifiedInstanceId(bound.connection_id, { force: true }))
      .trim().toLowerCase();
    if (instanceId !== bound.authenticated_instance_id) {
      throw conflict('Captured authenticated HASHI instance changed.');
    }
    assertConfigured(registry, bound);
    return gateway.request(apiPath, options, bound.connection_id);
  };
}
