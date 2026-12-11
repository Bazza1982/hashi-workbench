import { fingerprintText } from '../shared/chat_draft_contract.js';
import { HashiConnectionError } from './hashi_connections.js';

export function captureChatTarget({ registry, gateway, headers = {}, onStage = null }) {
  const connection = registry.active();
  if (!connection?.enabled) throw new HashiConnectionError('hashi_connection_unavailable','The chat connection is unavailable.',503);
  const requested = headers['x-workbench-connection-id'];
  const scope = headers['x-workbench-connection-scope'];
  if ((requested || scope) && (requested !== connection.id || scope !== fingerprintText(connection.remote_url))) {
    throw new HashiConnectionError('hashi_connection_changed','The chat connection changed. Select the files again.',409);
  }
  const frozen = JSON.stringify([connection.id, connection.remote_url, fingerprintText(registry.sharedToken())]);
  let instanceId;
  const check = (requireActive = true) => {
    const current = registry.get(connection.id);
    if (!current?.enabled || (requireActive && registry.active()?.id !== connection.id)
      || JSON.stringify([current.id,current.remote_url,fingerprintText(registry.sharedToken())]) !== frozen) {
      throw new HashiConnectionError('hashi_connection_changed','The chat connection changed during delivery. Check this message before retrying.',409);
    }
  };
  // The pre-admission identity work happens inside this call, so it cannot be
  // timed from outside: report each hop to the caller that is stamping the
  // chat turn. Diagnostics must never alter delivery, so a broken hook is
  // swallowed. Older callers pass no hook and behave exactly as before.
  const measured = async (stage, apiPath, method, run) => {
    if (typeof onStage !== 'function') return run();
    const startedAt = Date.now();
    try {
      return await run();
    } finally {
      try { onStage({ stage, apiPath, method, ms: Date.now() - startedAt }); } catch { /* never break delivery */ }
    }
  };
  return { connectionId:connection.id, check, async cleanup(apiPath, init = {}) {
    if (init.method !== 'POST' || !/^\/api\/v1\/sessions\/[^/]+\/attachments\/discard$/u.test(apiPath)) {
      throw new TypeError('Only unbound attachment cleanup is permitted on an inactive route.');
    }
    check(false);
    if (typeof gateway.verifiedInstanceId === 'function') {
      const proof = await gateway.probe(connection.id);
      if (!instanceId || !proof.online || !proof.authenticated
          || String(proof.instance?.instance_id || '').toLowerCase() !== instanceId) {
        throw new HashiConnectionError('hashi_instance_identity_changed','The original attachment instance cannot be verified.',409);
      }
    }
    check(false);
    return gateway.request(apiPath, init, connection.id);
  }, async request(apiPath, init = {}) {
    const method = String(init.method || 'GET').toUpperCase();
    check();
    if (typeof gateway.verifiedInstanceId === 'function') {
      const verified=await measured('instance_identity', apiPath, method,
        () => gateway.verifiedInstanceId(connection.id));
      if (instanceId && instanceId !== verified) throw new HashiConnectionError('hashi_instance_identity_changed','The authenticated instance changed during delivery.',409);
      instanceId=verified;
      if (init.method === 'POST' && /\/runs$/u.test(apiPath)) {
        const proof=await measured('status_probe', apiPath, method,
          () => gateway.probe(connection.id));
        if (!proof.online || !proof.authenticated || String(proof.instance?.instance_id || '').toLowerCase() !== instanceId) {
          throw new HashiConnectionError('hashi_instance_identity_changed','The authenticated instance changed before message acceptance.',409);
        }
      }
    }
    check();
    const response = await measured('forward', apiPath, method,
      () => gateway.request(apiPath, init, connection.id));
    // Preserve a known durable admission receipt even if the user changed
    // views while awaiting it; it still belongs to this frozen route.
    if (!(init.method === 'POST' && /\/runs$/u.test(apiPath) && response.ok)) check();
    return response;
  } };
}
