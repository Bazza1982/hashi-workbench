function clean(value) {
  return String(value || '').trim().toLowerCase();
}

export function connectionViewIdentity(config, fallback = null) {
  return {
    authorization: clean(config?.authorization_namespace ?? config?.authorization)
      || clean(fallback?.authorization),
    instance: clean(config?.authenticated_instance_id ?? config?.instance)
      || clean(fallback?.instance),
  };
}

export function stableViewNamespace(connectionId, endpoint, identity) {
  return JSON.stringify([
    clean(connectionId),
    String(endpoint || '').trim(),
    connectionViewIdentity(identity),
  ]);
}

export function connectionIdentityChanged(previous, incoming) {
  return previous.authorization !== incoming.authorization || previous.instance !== incoming.instance;
}

export function catalogueResponseMatchesView(payload, config) {
  const scope = payload?.workbench_scope;
  if (!scope || typeof scope !== 'object') return false;
  const mode = clean(config?.bridgeMode);
  const scopedMode = clean(scope.bridge_mode);
  const endpoint = String(config?.bridgeUApi || '').trim();
  if (mode === 'legacy-local') {
    return scopedMode === mode
      && clean(scope.connection_id) === 'legacy-local'
      && String(scope.remote_url || '').trim() === endpoint;
  }
  if (mode !== 'remote-gateway') return false;

  const hashi = config?.hashi || {};
  const connectionId = clean(hashi.active_connection);
  const connection = Array.isArray(hashi.connections)
    ? hashi.connections.find(candidate => clean(candidate?.id) === connectionId)
    : null;
  const identity = connectionViewIdentity(hashi);
  const epoch = Number(hashi.connection_epoch);
  const responseEpoch = Number(scope.connection_epoch);
  const schemaGeneration = Number(scope.schema_generation);
  return Boolean(connectionId && connection?.remote_url
    && identity.authorization && identity.instance
    && Number.isSafeInteger(epoch) && epoch >= 0
    && Number.isSafeInteger(responseEpoch) && responseEpoch === epoch
    && Number.isSafeInteger(schemaGeneration) && schemaGeneration >= 1
    && scopedMode === mode
    && clean(scope.connection_id) === connectionId
    && String(scope.remote_url || '').trim() === String(connection.remote_url).trim()
    && clean(scope.authorization_namespace) === identity.authorization
    && clean(scope.authenticated_instance_id) === identity.instance);
}
