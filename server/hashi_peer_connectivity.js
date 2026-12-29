import { readBoundedResponse } from './bounded_response.js';
import { buildHashiAuthHeaders, readHashiSignedJson } from './hashi_gateway_auth.js';

const path = '/exchange/connectivity/status';
const noSnapshot = { schema_version: 1, available: false, peers: [] };
const identifier = /^[a-z0-9][a-z0-9._-]{0,63}$/iu;
const code = /^[a-z][a-z0-9_]{0,63}$/u;
const requestTimeout = 1500;

const id = value => typeof value === 'string' && identifier.test(value) ? value.toLowerCase() : '';
const known = (value, values, fallback) => values.includes(value) ? value : fallback;
const recoveryStates = [
  'idle', 'requesting_peer_diagnosis', 'waiting_for_peer', 'diagnosing',
  'checking_local_policy', 'rechecking', 'verified', 'unverified',
];

function localOrigin(remoteUrl) {
  const url = new URL(remoteUrl);
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return ['127.0.0.1', '[::1]'].includes(url.hostname) ? url.origin : null;
}

function direction(evidence, from, to) {
  if (id(evidence?.source) !== from || id(evidence?.target) !== to) return null;
  const fault = id(evidence.fault_instance);
  return {
    source: from,
    target: to,
    state: known(evidence.state, ['ok', 'failed', 'unverified'], 'unverified'),
    reason_code: typeof evidence.reason_code === 'string' && code.test(evidence.reason_code)
      ? evidence.reason_code : '',
    fault_instance: fault === from || fault === to ? fault : null,
  };
}

function projectPeer(peer, localId, peerId) {
  const forward = direction(peer.forward, localId, peerId);
  const reverse = direction(peer.reverse, peerId, localId);
  const pair = [forward?.state, reverse?.state];
  const route = peer.route;
  const routeV1 = route?.schema_version === 1;
  const oneWay = peer.status === 'one_way' && pair.includes('ok') && pair.includes('failed');
  const directEvidence = peer.status === 'connected' && pair.every(state => state === 'ok');
  const direct = directEvidence && (!route || (routeV1 && route.route === 'local_direct' && route.quality === 'nominal'));
  const relayed = routeV1 && route.route === 'exchange_relay'
    && route.relay_state === 'ok' && route.quality === 'nominal';

  let status = 'unverified';
  if (oneWay) status = 'one_way';
  else if (routeV1 && route.route === 'none') status = 'disconnected';
  else if (routeV1 && route.quality === 'degraded' && ['local_direct', 'exchange_relay'].includes(route.route)) {
    status = 'degraded';
  } else if (direct) status = 'connected';

  return {
    instance_id: peerId,
    status,
    transport: relayed ? 'relay' : direct ? 'direct' : null,
    recovery: peer.recovery === 'verified' && !direct ? 'unverified' : known(peer.recovery, recoveryStates, 'idle'),
    ...(relayed && route.switch_back_pending === true ? { switch_back_pending: true } : {}),
    fault: oneWay ? [forward, reverse].find(item => item?.state === 'failed') : null,
  };
}

function projectSnapshot(snapshot, localId, connections) {
  if (snapshot?.schema_version !== 1 || snapshot.available !== true || !Array.isArray(snapshot.peers)) {
    return noSnapshot;
  }
  const watched = new Set(connections.filter(item => item.enabled).map(item => item.id));
  const peers = [];
  for (const peer of snapshot.peers) {
    const peerId = id(peer?.instance_id);
    if (peerId && peerId !== localId && watched.delete(peerId)) peers.push(projectPeer(peer, localId, peerId));
  }
  return { schema_version: 1, available: true, peers };
}

export async function readPeerConnectivity({ registry, fetchImpl = globalThis.fetch }) {
  try {
    const connections = registry.list();
    const activeId = registry.active()?.id;
    // Relay-only connections borrow the local URL as egress but are not the
    // local instance; signing the connectivity read as one would fail the
    // Remote's local-instance proof.
    const local = connections.filter(item => (
      item.enabled && item.transport !== 'exchange' && localOrigin(item.remote_url)
    ));
    const target = local.find(item => item.id === activeId) || local[0];
    if (!target) return noSnapshot;
    const sharedToken = registry.sharedToken();
    if (!sharedToken) return noSnapshot;

    // Remote accepts this read only from a loopback caller signing as the local
    // instance. A selected cross-device Backend is never the request target.
    const headers = buildHashiAuthHeaders({ sharedToken, method: 'GET', target: path, fromInstance: target.id });
    const response = await fetchImpl(localOrigin(target.remote_url) + path, {
      method: 'GET',
      headers: { ...headers, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(requestTimeout),
    });
    if (!response.ok) return noSnapshot;
    const raw = await readBoundedResponse(response, { maxBytes: 64 * 1024, timeoutMs: requestTimeout });
    const snapshot = readHashiSignedJson(raw.toString('utf8'), {
      sharedToken, nonce: headers['X-Hashi-Nonce'],
    });
    const current = registry.list();
    if (registry.sharedToken() !== sharedToken
        || !current.some(item => item.enabled && item.id === target.id && item.remote_url === target.remote_url)) {
      return noSnapshot;
    }
    return projectSnapshot(snapshot, target.id, current);
  } catch {
    return noSnapshot;
  }
}
