import { readBoundedResponse } from './bounded_response.js';
import { HashiConnectionError } from './hashi_connections.js';
import { buildHashiAuthHeaders, bodyBuffer, readHashiSignedJson } from './hashi_gateway_auth.js';

// The local HASHI Remote already publishes the paired Exchange directory to a
// loopback caller that signs the read with the shared token. Workbench reuses
// that endpoint instead of asking the Remote for a second, wider one.
export const EXCHANGE_DIRECTORY_PATH = '/exchange/connectivity/status';
// Loopback egress on the same Remote: Workbench hands it the request and the
// Remote carries it over the encrypted Exchange relay stream to the peer.
export const EXCHANGE_RELAY_FORWARD_PATH = '/exchange/relay/forward';

const IDENTIFIER = /^[a-z0-9][a-z0-9._-]{0,63}$/iu;
const DIRECTORY_TIMEOUT_MS = 1_500;
const FORWARD_TIMEOUT_MS = 30_000;
const DIRECTORY_TTL_MS = 3_000;
const MAX_DIRECTORY_BYTES = 64 * 1024;
const MAX_FORWARD_RESPONSE_BYTES = 16 * 1024 * 1024;
const FORWARDED_HEADERS = ['accept', 'content-type', 'x-hashi-gateway-budget-ms'];

export const EMPTY_DIRECTORY = Object.freeze({
  schema_version: 1, available: false, local_instance_id: '', instances: [],
});

function instanceId(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return IDENTIFIER.test(text) ? text : '';
}

/** The loopback origin of a connection, or '' when it is not a local Remote. */
export function loopbackOrigin(remoteUrl) {
  let url;
  try { url = new URL(String(remoteUrl || '')); } catch { return ''; }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return ['127.0.0.1', '[::1]'].includes(url.hostname) ? url.origin : '';
}

/**
 * The local Remote that may be asked for the Exchange directory and to relay.
 * Resolved exactly like the connectivity read: an enabled loopback connection,
 * the active one first, and never a selected cross-device backend.
 */
export function localExchangeConnection(registry) {
  const connections = registry.list();
  const activeId = registry.active()?.id;
  // A relay-only instance borrows the local Remote URL as its egress, but it
  // is NOT the local instance: signing a directory read or a forward as it
  // would make the Remote reject the local-instance proof.
  const local = connections.filter(
    (item) => item.enabled && item.transport !== 'exchange' && loopbackOrigin(item.remote_url),
  );
  return local.find((item) => item.id === activeId) || local[0] || null;
}

function abortReason(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function directOriginFor(peer, peerId = '') {
  // Only the forward direction is this machine's route to the peer. The
  // reverse observation names the peer's route back to us (the local address),
  // which is not the peer's direct address.
  const evidence = peer?.forward;
  // HASHI keeps the probed address on a failed observation for diagnostics
  // (identity_mismatch, refused, firewall). An address that was never verified
  // is not a route: promoting it would send traffic to a host that never
  // proved it is this instance.
  if (evidence?.state !== 'ok') return '';
  const target = String(evidence?.target || '').trim().toLowerCase();
  if (target && peerId && target !== peerId) return '';
  const address = String(evidence?.address || '').trim();
  const port = Number(evidence?.port);
  if (!address || !Number.isInteger(port) || port < 1 || port > 65_535) return '';
  if (address === '127.0.0.1' || address === '::1') return '';
  const host = address.includes(':') ? `[${address}]` : address;
  return `http://${host}:${port}`;
}

function relayAvailable(peer) {
  const route = peer?.route;
  return route?.schema_version === 1
    && route.relay_state === 'ok'
    && route.quality === 'nominal'
    && ['local_direct', 'exchange_relay'].includes(route.route);
}

function peerOnline(peer) {
  return ['connected', 'one_way', 'degraded'].includes(String(peer?.status || ''));
}

export function projectExchangeDirectory(snapshot, { localId = '' } = {}) {
  if (snapshot?.schema_version !== 1 || snapshot.available !== true || !Array.isArray(snapshot.peers)) {
    return EMPTY_DIRECTORY;
  }
  const local = instanceId(localId);
  const instances = [];
  const seen = new Set();
  for (const peer of snapshot.peers) {
    const id = instanceId(peer?.instance_id);
    if (!id || id === local || seen.has(id)) continue;
    seen.add(id);
    instances.push({
      instance_id: id,
      display_name: id.toUpperCase(),
      online: peerOnline(peer),
      relay: relayAvailable(peer),
      direct_url: directOriginFor(peer, id),
      status: String(peer?.status || 'unverified'),
    });
  }
  return { schema_version: 1, available: true, local_instance_id: local, instances };
}

/**
 * Registry connections for the Exchange directory. A peer that publishes a
 * direct LAN address keeps it (direct stays first); a peer without one is
 * reached through the local Remote's relay egress, which is what its
 * remote_url points at.
 */
export function exchangeDirectoryConnections(directory, { localConnection } = {}) {
  if (!directory?.available || !localConnection?.remote_url) return [];
  const connections = [];
  for (const instance of directory.instances || []) {
    const id = instanceId(instance.instance_id);
    if (!id) continue;
    if (!instance.online && !instance.relay) continue;
    const direct = String(instance.direct_url || '');
    connections.push({
      id,
      display_name: String(instance.display_name || id.toUpperCase()),
      remote_url: direct || localConnection.remote_url,
      enabled: true,
      ...(direct ? {} : { transport: 'exchange' }),
    });
  }
  return connections;
}

export class ExchangeRelayBridge {
  constructor({
    registry,
    fetchImpl = null,
    directoryTimeoutMs = DIRECTORY_TIMEOUT_MS,
    forwardTimeoutMs = FORWARD_TIMEOUT_MS,
    directoryTtlMs = DIRECTORY_TTL_MS,
  } = {}) {
    this.registry = registry;
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.directoryTimeoutMs = directoryTimeoutMs;
    this.forwardTimeoutMs = forwardTimeoutMs;
    this.directoryTtlMs = directoryTtlMs;
    this.cached = null;
    this.cachedAt = 0;
  }

  _fetch() {
    const selected = this.fetchImpl || globalThis.fetch;
    if (typeof selected !== 'function') {
      throw new HashiConnectionError('hashi_fetch_unavailable', 'HASHI network transport is unavailable.', 503);
    }
    return selected;
  }

  async directory({ fresh = false, signal } = {}) {
    if (signal?.aborted) throw abortReason(signal);
    if (!fresh && this.cached && Date.now() - this.cachedAt < this.directoryTtlMs) return this.cached;
    const local = localExchangeConnection(this.registry);
    const sharedToken = this.registry.sharedToken();
    if (!local || !sharedToken) return EMPTY_DIRECTORY;
    const origin = loopbackOrigin(local.remote_url);
    const headers = buildHashiAuthHeaders({
      sharedToken, method: 'GET', target: EXCHANGE_DIRECTORY_PATH, fromInstance: local.id,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.directoryTimeoutMs);
    timer.unref?.();
    const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      const response = await this._fetch()(`${origin}${EXCHANGE_DIRECTORY_PATH}`, {
        method: 'GET',
        headers: { ...headers, Accept: 'application/json' },
        redirect: 'error',
        signal: combinedSignal,
      });
      if (signal?.aborted) throw abortReason(signal);
      // Authentication is not "directory empty": the operator has to see the
      // credential failure instead of a puzzling 503 further down the path.
      if (response.status === 401) {
        throw new HashiConnectionError(
          'hashi_exchange_relay_unauthorized', 'The local HASHI Remote rejected the shared-token proof.', 401,
        );
      }
      if (response.status === 403) {
        throw new HashiConnectionError(
          'hashi_exchange_relay_forbidden', 'The local HASHI Remote rejected the local-instance proof.', 403,
        );
      }
      if (!response.ok) return EMPTY_DIRECTORY;
      const raw = await readBoundedResponse(response, {
        maxBytes: MAX_DIRECTORY_BYTES, timeoutMs: this.directoryTimeoutMs,
      });
      if (signal?.aborted) throw abortReason(signal);
      const snapshot = readHashiSignedJson(raw.toString('utf8'), {
        sharedToken, nonce: headers['X-Hashi-Nonce'],
      });
      const directory = projectExchangeDirectory(snapshot, { localId: local.id });
      this.cached = directory;
      this.cachedAt = Date.now();
      return directory;
    } catch (error) {
      if (error instanceof HashiConnectionError) throw error;
      if (signal?.aborted) throw abortReason(signal);
      return EMPTY_DIRECTORY;
    } finally {
      clearTimeout(timer);
    }
  }

  /** True when this Workbench may hand traffic for instanceId to its local Remote. */
  async relayAvailable(instanceIdValue, { signal } = {}) {
    const target = instanceId(instanceIdValue);
    if (!target) return false;
    if (signal?.aborted) throw abortReason(signal);
    const directory = await this.directory({ signal });
    if (signal?.aborted) throw abortReason(signal);
    if (!directory.available) return false;
    return directory.instances.some((instance) => instance.instance_id === target && instance.relay);
  }

  /**
   * Carry one API request to a peer over the Exchange relay. The caller has
   * already established that a direct attempt did not deliver the request.
   */
  async forward({ targetInstanceId, path, method = 'GET', headers = {}, body, signal } = {}) {
    const target = instanceId(targetInstanceId);
    if (!target) {
      throw new HashiConnectionError('hashi_exchange_relay_target_invalid', 'Exchange relay target is invalid.', 400);
    }
    if (signal?.aborted) throw abortReason(signal);
    const local = localExchangeConnection(this.registry);
    if (!local) {
      throw new HashiConnectionError(
        'hashi_exchange_relay_unavailable', 'No local HASHI Remote is available to relay this request.', 503,
      );
    }
    const sharedToken = this.registry.sharedToken();
    if (!sharedToken) {
      throw new HashiConnectionError(
        'hashi_shared_token_missing', 'HASHI shared token is not configured.', 401,
      );
    }
    const origin = loopbackOrigin(local.remote_url);
    const forwardedHeaders = {};
    const sourceHeaders = headers || {};
    for (const [key, value] of Object.entries(sourceHeaders)) {
      if (FORWARDED_HEADERS.includes(String(key).toLowerCase())) forwardedHeaders[String(key).toLowerCase()] = value;
    }
    const envelope = {
      v: 1,
      target_instance: target,
      method: String(method || 'GET').toUpperCase(),
      path: String(path || ''),
      headers: forwardedHeaders,
      body_b64: bodyBuffer(body).toString('base64'),
    };
    const payload = Buffer.from(JSON.stringify(envelope), 'utf8');
    const authHeaders = buildHashiAuthHeaders({
      sharedToken, method: 'POST', target: EXCHANGE_RELAY_FORWARD_PATH, fromInstance: local.id, body: payload,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.forwardTimeoutMs);
    timer.unref?.();
    const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let response;
    try {
      response = await this._fetch()(`${origin}${EXCHANGE_RELAY_FORWARD_PATH}`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: payload,
        redirect: 'error',
        signal: combinedSignal,
      });
    } catch (error) {
      if (signal?.aborted) throw abortReason(signal);
      const wrapped = new HashiConnectionError(
        'hashi_exchange_relay_unreachable', 'The local HASHI Remote did not answer the relay request.', 503,
      );
      wrapped.cause = error;
      throw wrapped;
    } finally {
      clearTimeout(timer);
    }
    if (signal?.aborted) throw abortReason(signal);
    if (response.status === 401) {
      throw new HashiConnectionError(
        'hashi_exchange_relay_unauthorized', 'The local HASHI Remote rejected the shared-token proof.', 401,
      );
    }
    if (response.status === 403) {
      throw new HashiConnectionError(
        'hashi_exchange_relay_forbidden', 'This instance is not authorized to relay to the target.', 403,
      );
    }
    if ([404, 405, 501].includes(response.status)) {
      throw new HashiConnectionError(
        'hashi_exchange_relay_unsupported', 'The local HASHI Remote does not offer relay egress.', 501,
      );
    }
    if (!response.ok) {
      throw new HashiConnectionError(
        'hashi_exchange_relay_failed',
        `The local HASHI Remote refused the relay request (${response.status}).`,
        502,
      );
    }
    const raw = await readBoundedResponse(response, {
      maxBytes: MAX_FORWARD_RESPONSE_BYTES, timeoutMs: this.forwardTimeoutMs,
    });
    if (signal?.aborted) throw abortReason(signal);
    const verified = readHashiSignedJson(raw.toString('utf8'), {
      sharedToken, nonce: authHeaders['X-Hashi-Nonce'],
    });
    if (!verified || verified.v !== 1) {
      throw new HashiConnectionError(
        'hashi_exchange_relay_response_invalid', 'The relayed response could not be verified.', 502,
      );
    }
    const status = Number(verified.status);
    const finalStatus = Number.isInteger(status) && status >= 200 && status <= 599 ? status : 502;
    const relayedBody = Buffer.from(String(verified.body_b64 || ''), 'base64');
    const relayedHeaders = new Headers();
    for (const [key, value] of Object.entries(verified.headers || {})) {
      if (typeof value !== 'string') continue;
      if (/^(transfer-encoding|connection|content-length)$/iu.test(key)) continue;
      relayedHeaders.set(key, value);
    }
    relayedHeaders.set('x-hashi-workbench-transport', 'exchange_relay');
    // The Response constructor refuses a body on 204/205/304; an empty body
    // here is a successful write, not a failure to fabricate a response.
    const bodyForResponse = [204, 205, 304].includes(finalStatus) ? null : relayedBody;
    return new Response(bodyForResponse, { status: finalStatus, headers: relayedHeaders });
  }
}
