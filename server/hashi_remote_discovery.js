import fs from 'node:fs';
import path from 'node:path';

import { buildHashiAuthHeaders } from './hashi_gateway_auth.js';

const INSTANCE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const HASHI_BOOTSTRAP_INSTANCE_ID = /^hashi(?:$|[0-9._-])/u;
const DEFAULT_DISCOVERY_TIMEOUT_MS = 5_000;
const MIN_DISCOVERY_TIMEOUT_MS = 100;
const MAX_DISCOVERY_TIMEOUT_MS = 30_000;
const FAILED_ROUTE_RETRY_MS = 120_000;
// Local routes are cheap to re-probe, so one transient failure (a Remote
// restart, a dropped connection) must not bench a route that authenticated a
// moment ago for two minutes. A route that keeps failing is backed off
// exponentially instead, so a permanently retired local instance stops
// producing an ECONNREFUSED every five seconds all day.
const LOCAL_ROUTE_RETRY_MS = 5_000;
const LOCAL_ROUTE_BACKOFF_MS = Object.freeze([5_000, 15_000, 30_000, 60_000]);
const PERMANENT_ROUTE_RETRY_MS = 300_000;
const MAX_TRACKED_FAILED_ROUTES = 256;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function normalizeDiscoveryTimeout(value) {
  return Math.max(
    MIN_DISCOVERY_TIMEOUT_MS,
    Math.min(Number(value) || DEFAULT_DISCOVERY_TIMEOUT_MS, MAX_DISCOVERY_TIMEOUT_MS),
  );
}

export function isLocalRoute(remoteUrl) {
  let host = '';
  try {
    host = new URL(String(remoteUrl || '')).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host.endsWith('.local')) return true;
  return /^10\./u.test(host)
    || /^192\.168\./u.test(host)
    || /^172\.(?:1[6-9]|2\d|3[01])\./u.test(host);
}

function retryDelayFor(status, remoteUrl = '', consecutiveFailures = 1) {
  if ([
    'gateway_authentication_rejected',
    'remote_authentication_rejected',
    'instance_identity_mismatch',
  ].includes(status?.reason_code)) return PERMANENT_ROUTE_RETRY_MS;
  if (!isLocalRoute(remoteUrl)) return FAILED_ROUTE_RETRY_MS;
  const attempt = Math.max(1, Math.trunc(Number(consecutiveFailures) || 1));
  return LOCAL_ROUTE_BACKOFF_MS[Math.min(attempt - 1, LOCAL_ROUTE_BACKOFF_MS.length - 1)];
}

/** Consecutive failures recorded for one route; a success clears the route. */
function failureStreak(routeStreaks, route) {
  if (!routeStreaks) return 0;
  return Math.max(0, Math.trunc(Number(routeStreaks.get(route)) || 0));
}

function forgetFailedRoute(failedRoutes, routeStreaks, route) {
  failedRoutes?.delete?.(route);
  routeStreaks?.delete?.(route);
}

const LAN_READINESS_MAX_BYTES = 16 * 1024;
const LAN_READINESS_SCOPES = ['process', 'listener', 'firewall', 'mdns', 'external_reachability'];

/**
 * Bounded projection of the optional HASHI lan_readiness v1 object.
 * Older Remotes omit the field entirely (null). Unknown schema versions and
 * unknown reason codes are preserved; oversized or malformed payloads are
 * dropped rather than amplified. Never contains token material.
 */
export function sanitizeLanReadiness(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  let encoded = null;
  try { encoded = JSON.stringify(value); } catch { return null; }
  if (encoded === null || encoded.length > LAN_READINESS_MAX_BYTES) return null;
  const snapshot = {
    schema_version: Number.isInteger(value.schema_version) ? value.schema_version : null,
    state: typeof value.state === 'string' ? value.state.slice(0, 40) : null,
    observed_at: typeof value.observed_at === 'number' ? value.observed_at : null,
    stale: value.stale === true,
    source: typeof value.source === 'string' ? value.source.slice(0, 64) : null,
    reason_codes: (() => {
      if (!Array.isArray(value.reason_codes)) return [];
      const seen = new Set();
      const codes = [];
      for (const code of value.reason_codes.slice(0, 32)) {
        if (typeof code !== 'string') continue;
        const bounded = code.slice(0, 96);
        if (seen.has(bounded)) continue;
        seen.add(bounded);
        codes.push(bounded);
      }
      return codes;
    })(),
  };
  for (const scope of LAN_READINESS_SCOPES) {
    const item = value[scope];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const bounded = {};
    for (const [key, field] of Object.entries(item).slice(0, 12)) {
      if (typeof field === 'string') bounded[String(key).slice(0, 40)] = field.slice(0, 240);
      else if (typeof field === 'boolean' || typeof field === 'number') bounded[String(key).slice(0, 40)] = field;
    }
    snapshot[scope] = bounded;
  }
  return snapshot;
}

function isTimeoutError(error) {
  return error?.name === 'TimeoutError'
    || error?.cause?.name === 'TimeoutError'
    || (error?.name === 'AbortError' && error?.cause?.name === 'TimeoutError');
}

function normalizeHashiStatus(value) {
  const state = String(value || '').trim().toLowerCase();
  return ['active', 'starting', 'inactive'].includes(state) ? state : null;
}

function statusForCandidate(candidate, {
  instanceOnline = null,
  remoteAuthenticated = false,
  gatewayAuthenticated = false,
  workbenchOnline = null,
  hashiStatus = null,
  canStartHashi = null,
  gatewayStatus,
  reasonCode,
  httpStatus = null,
  remoteHttpStatus = null,
  timeoutMs,
  startedAt,
  errorType = null,
  lanReadiness = null,
} = {}) {
  return {
    id: candidate.expected_instance_id,
    remote_url: candidate.remote_url,
    instance_online: instanceOnline,
    remote_authenticated: remoteAuthenticated,
    gateway_authenticated: gatewayAuthenticated,
    workbench_online: workbenchOnline,
    ...(hashiStatus ? { hashi_status: hashiStatus } : {}),
    ...(typeof canStartHashi === 'boolean' ? { can_start_hashi: canStartHashi } : {}),
    gateway_status: gatewayStatus,
    reason_code: reasonCode,
    http_status: httpStatus,
    remote_http_status: remoteHttpStatus,
    timeout_ms: timeoutMs,
    latency_ms: Date.now() - startedAt,
    error_type: errorType,
    checked_at: new Date().toISOString(),
    lan_readiness: lanReadiness,
  };
}

function classifyGatewayResponse(response, body, expectedInstanceId) {
  const actualInstanceId = String(body?.instance?.instance_id || '').trim().toLowerCase();
  if (actualInstanceId && actualInstanceId !== expectedInstanceId) {
    return { gatewayStatus: 'identity_mismatch', reasonCode: 'instance_identity_mismatch' };
  }
  if (response.status === 401 || response.status === 403) {
    return { gatewayStatus: 'authentication_failed', reasonCode: 'gateway_authentication_rejected' };
  }
  if (response.status === 404 || response.status === 405) {
    return { gatewayStatus: 'unavailable', reasonCode: 'workbench_gateway_not_found' };
  }
  if (response.status >= 500) {
    return { gatewayStatus: 'error', reasonCode: 'workbench_gateway_server_error' };
  }
  if (
    response.ok
    && body?.ok === true
    && body?.gateway === 'workbench_v1'
    && actualInstanceId === expectedInstanceId
  ) {
    const workbenchOnline = typeof body?.workbench_online === 'boolean'
      ? body.workbench_online
      : null;
    const hashiStatus = normalizeHashiStatus(body?.hashi_status ?? body?.instance?.hashi_status);
    const canStartHashi = typeof body?.can_start_hashi === 'boolean'
      ? body.can_start_hashi
      : (typeof body?.instance?.can_start_hashi === 'boolean' ? body.instance.can_start_hashi : null);
    let reasonCode = 'authenticated_gateway_ready';
    if (workbenchOnline === false) {
      reasonCode = hashiStatus === 'inactive'
        ? 'hashi_inactive'
        : hashiStatus === 'starting'
          ? 'hashi_starting'
          : 'authenticated_gateway_ready_workbench_offline';
    }
    return {
      gatewayStatus: 'ready',
      reasonCode,
      actualInstanceId,
      workbenchOnline,
      hashiStatus,
      canStartHashi,
    };
  }
  return { gatewayStatus: 'unavailable', reasonCode: 'workbench_gateway_response_invalid' };
}

export const DEFAULT_HASHI_DISCOVERY_ENDPOINT_FILES = [
  '/home/lily/projects/hashi2/state/remote_live_endpoints.json',
  '/home/lily/projects/hashi/state/remote_live_endpoints.json',
];
export const DEFAULT_HASHI_DISCOVERY_AGENTS_FILES = [
  '/home/lily/projects/hashi2/agents.json',
  '/home/lily/projects/hashi/agents.json',
];
export const DEFAULT_HASHI_DISCOVERY_FALLBACK_PORTS = [8766, 8767];

function configuredPaths(env, environmentName, defaults) {
  if (!Object.hasOwn(env, environmentName)) return [...defaults];
  return String(env[environmentName] || '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function configuredPorts(env, environmentName, defaults) {
  if (!Object.hasOwn(env, environmentName)) return [...defaults];
  return String(env[environmentName] || '')
    .split(/[,:;\s]+/u)
    .map((entry) => normalizePort(entry))
    .filter((port) => port !== null);
}

export function configuredHashiDiscoverySources(env = process.env) {
  return {
    endpointFiles: configuredPaths(
      env,
      'HASHI_WORKBENCH_DISCOVERY_ENDPOINT_FILES',
      DEFAULT_HASHI_DISCOVERY_ENDPOINT_FILES,
    ),
    agentsFiles: configuredPaths(
      env,
      'HASHI_WORKBENCH_DISCOVERY_AGENTS_FILES',
      DEFAULT_HASHI_DISCOVERY_AGENTS_FILES,
    ),
    fallbackPorts: configuredPorts(
      env,
      'HASHI_WORKBENCH_DISCOVERY_FALLBACK_PORTS',
      DEFAULT_HASHI_DISCOVERY_FALLBACK_PORTS,
    ),
  };
}

function readJson(pathname) {
  if (!pathname) return null;
  try {
    return JSON.parse(fs.readFileSync(pathname, 'utf8').replace(/^\uFEFF/u, ''));
  } catch {
    return null;
  }
}

function normalizeInstanceId(value) {
  const instanceId = String(value || '').trim().toLowerCase();
  return INSTANCE_ID.test(instanceId) ? instanceId : '';
}

function normalizePort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null;
}

function normalizeTlsHint(value) {
  if (typeof value === 'boolean') return value;
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return null;
  if (['1', 'true', 'yes', 'on', 'https'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off', 'http'].includes(raw)) return false;
  return null;
}

// Node reports a scheme mismatch as a TLS-shaped failure in both directions:
// `EPROTO` (wrong version number) when an https probe meets plaintext, and a
// TLS record parser error when a plaintext probe meets a TLS listener.
const TLS_HANDSHAKE_CODES = new Set([
  'EPROTO',
  'HPE_INVALID_CONSTANT',
  'ERR_TLS_INVALID_PROTOCOL_VERSION',
  'ERR_TLS_INVALID_PROTOCOL_METHOD',
]);
const TLS_TRUST_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
]);

function transportErrorCode(error) {
  const code = String(error?.cause?.code || error?.code || '').trim().toUpperCase();
  if (!code) return '';
  if (code.startsWith('ERR_SSL') || code.startsWith('ERR_TLS')) {
    return TLS_TRUST_CODES.has(code) ? code : 'ERR_SSL_PROTOCOL';
  }
  return code;
}

/**
 * Turn a transport-shaped failure into a precise reason code, so an http/https
 * mismatch is never reported as a generic `remote_connection_failed`.
 */
// A plain-text client talking to a TLS listener sees the connection dropped
// before any HTTP response: undici reports UND_ERR_SOCKET, raw sockets
// ECONNRESET/EPIPE. Those codes are positive evidence that something answered
// and closed, which is what makes one https verification worth doing; a refusal
// or a timeout is not evidence of anything and must not start a second probe.
const DROPPED_SOCKET_CODES = new Set(['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE']);

function isDroppedSocket(error) {
  const codes = [error?.cause?.code, error?.code, error?.cause?.cause?.code]
    .map((value) => String(value || '').trim().toUpperCase())
    .filter(Boolean);
  return codes.some((code) => DROPPED_SOCKET_CODES.has(code));
}

function transportReasonCode(error) {
  const code = transportErrorCode(error);
  if (!code) return '';
  if (TLS_TRUST_CODES.has(code)) return 'remote_tls_untrusted';
  if (TLS_HANDSHAKE_CODES.has(code) || code === 'ERR_SSL_PROTOCOL') return 'remote_tls_mismatch';
  return '';
}

// The same endpoint, spoken over TLS. The effective port crosses over: a
// candidate on :3001 stays :3001, and one without an explicit port keeps 80
// instead of silently sliding to 443 (where nothing is listening).
function httpsOriginFor(remoteUrl) {
  const url = new URL(String(remoteUrl));
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `https://${url.hostname}:${port}`;
}

// Did the TLS probe prove the peer actually speaks TLS? A certificate it
// presented, an HTTP status that came back over TLS, or an authenticated remote
// are proof. A plaintext listener answers a ClientHello with
// ERR_SSL_WRONG_VERSION_NUMBER or a dropped socket, and that is not.
function tlsConfirmed(result) {
  if (result?.connection) return true;
  const status = result?.status || {};
  if (status.reason_code === 'remote_tls_untrusted') return true;
  // The gateway path records the status it received in `http_status`; the probe
  // path uses `remote_http_status`. Either proves an HTTP answer arrived over
  // TLS, so keep the TLS diagnosis (authentication/instance rejection) instead
  // of replacing it with the plain-text fallback's generic failure.
  if (Number.isFinite(status.remote_http_status) || Number.isFinite(status.http_status)) return true;
  return status.remote_authenticated === true;
}

function remoteOrigin(host, port, tls = false) {
  const rawHost = String(host || '').trim();
  if (!rawHost || !port) return '';
  const bracketedHost = rawHost.includes(':') && !rawHost.startsWith('[')
    ? `[${rawHost}]`
    : rawHost;
  const scheme = tls === true ? 'https' : 'http';
  try {
    return new URL(`${scheme}://${bracketedHost}:${port}`).origin;
  } catch {
    return '';
  }
}

function addCandidate(candidates, seen, {
  instanceId,
  displayName,
  host,
  port,
  includeLoopback = true,
  tls = null,
}) {
  const id = normalizeInstanceId(instanceId);
  const expectedTls = tls === true ? true : tls === false ? false : null;
  const normalizedPort = normalizePort(port);
  if (!id || !normalizedPort) return;

  const advertisedHost = String(host || '').trim();
  const hosts = includeLoopback
    ? ['127.0.0.1', advertisedHost].filter(Boolean)
    : [advertisedHost].filter(Boolean);
  for (const candidateHost of hosts) {
    const remoteUrl = remoteOrigin(candidateHost, normalizedPort, expectedTls === true);
    const key = `${id}|${remoteUrl}`;
    if (!remoteUrl || seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      id,
      display_name: String(displayName || id.toUpperCase()).trim() || id.toUpperCase(),
      remote_url: remoteUrl,
      expected_instance_id: id,
      ...(expectedTls === null ? {} : { expected_tls: expectedTls }),
    });
  }
}

/**
 * Build an ordered list of possible HASHI Remote endpoints. Runtime endpoint
 * registries are authoritative when present; agents.json and fixed local ports
 * are only fallbacks. The order is retained through authenticated probing.
 */
export function collectHashiRemoteCandidates({
  endpointFiles = [],
  agentsFiles = [],
  fallbackPorts = [8766, 8767],
} = {}) {
  const candidates = [];
  const seen = new Set();

  for (const pathname of endpointFiles) {
    const endpoints = readJson(pathname)?.endpoints;
    if (!endpoints || typeof endpoints !== 'object') continue;
    for (const [registryId, endpoint] of Object.entries(endpoints)) {
      addCandidate(candidates, seen, {
        instanceId: endpoint?.instance_id || registryId,
        displayName: endpoint?.display_name,
        host: endpoint?.host,
        port: endpoint?.remote_port || endpoint?.port,
      });
    }
  }

  for (const pathname of agentsFiles) {
    const globalConfig = readJson(pathname)?.global;
    if (!globalConfig || typeof globalConfig !== 'object') continue;
    addCandidate(candidates, seen, {
      instanceId: globalConfig.instance_id,
      displayName: globalConfig.display_name,
      host: globalConfig.api_host,
      port: globalConfig.remote_port,
    });
  }

  fallbackPorts.forEach((port, index) => {
    addCandidate(candidates, seen, {
      instanceId: `hashi${index + 1}`,
      displayName: `HASHI${index + 1}`,
      host: '127.0.0.1',
      port,
    });
  });

  return candidates;
}

/**
 * Convert untrusted HASHI Remote mDNS advertisements into probe candidates.
 * Broadcast data never enters the connection registry directly; every result
 * still passes the shared-token HMAC and exact instance identity checks below.
 */
export function collectHashiBroadcastCandidates(advertisements = []) {
  const candidates = [];
  const seen = new Set();
  for (const advertisement of Array.isArray(advertisements) ? advertisements : []) {
    const hosts = Array.isArray(advertisement?.hosts) ? advertisement.hosts : [];
    for (const host of hosts) {
      addCandidate(candidates, seen, {
        instanceId: advertisement?.instance_id,
        displayName: advertisement?.display_name,
        host,
        port: advertisement?.port,
        includeLoopback: false,
        tls: advertisement?.tls,
      });
    }
  }
  return candidates;
}

/**
 * Convert the trusted peer view returned by HASHI Remote into direct Remote
 * candidates. Route fields resolved by Remote take precedence because they
 * account for same-host and LAN routing. Unlike local bootstrap files, a LAN
 * peer must not gain an invented loopback candidate.
 */
export function collectHashiPeerCandidates(peers = []) {
  const candidates = [];
  const seen = new Set();

  for (const peer of Array.isArray(peers) ? peers : []) {
    if (!peer || typeof peer !== 'object') continue;
    const properties = peer.properties && typeof peer.properties === 'object'
      ? peer.properties
      : {};
    addCandidate(candidates, seen, {
      instanceId: peer.instance_id || peer.id,
      displayName: peer.display_name || peer.display_handle,
      host: peer.resolved_route_host
        || properties.resolved_route_host
        || peer.host
        || peer.display_network_host,
      port: peer.resolved_route_port
        || properties.resolved_route_port
        || peer.port
        || peer.remote_port,
      includeLoopback: false,
      tls: normalizeTlsHint(
        peer.resolved_route_tls
        ?? properties.resolved_route_tls
        ?? peer.use_tls
        ?? properties.use_tls
        ?? peer.tls
        ?? properties.tls,
      ),
    });
  }

  return candidates;
}

async function signedJsonGet({
  remoteUrl,
  target,
  sharedToken,
  fetchImpl,
  fromInstance,
  timeoutMs,
}) {
  const response = await fetchImpl(`${remoteUrl}${target}`, {
    method: 'GET',
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      ...buildHashiAuthHeaders({
        sharedToken,
        method: 'GET',
        target,
        fromInstance,
      }),
    },
    signal: typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined,
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

async function probeCandidate(candidate, {
  sharedToken,
  fetchImpl,
  fromInstance,
  timeoutMs,
  allowTlsProbe = true,
}) {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const remaining = () => Math.max(0, deadline - Date.now());
  let gatewayOutcome;
  let gatewayHttpStatus = null;
  let gatewayErrorType = null;
  try {
    const { response, body } = await signedJsonGet({
      remoteUrl: candidate.remote_url,
      target: '/workbench/v1/status',
      sharedToken,
      fetchImpl,
      fromInstance,
      timeoutMs: Math.max(1, remaining()),
    });
    gatewayHttpStatus = response.status;
    gatewayOutcome = classifyGatewayResponse(response, body, candidate.expected_instance_id);
    if (gatewayOutcome.gatewayStatus === 'ready') {
      const status = statusForCandidate(candidate, {
        instanceOnline: true,
        remoteAuthenticated: true,
        gatewayAuthenticated: true,
        workbenchOnline: gatewayOutcome.workbenchOnline,
        hashiStatus: gatewayOutcome.hashiStatus,
        canStartHashi: gatewayOutcome.canStartHashi,
        gatewayStatus: 'ready',
        reasonCode: gatewayOutcome.reasonCode,
        httpStatus: response.status,
        timeoutMs,
        startedAt,
      });
      return {
        status,
        connection: {
          id: gatewayOutcome.actualInstanceId,
          display_name: String(body?.instance?.display_name || candidate.display_name).trim()
            || gatewayOutcome.actualInstanceId.toUpperCase(),
          remote_url: candidate.remote_url,
          enabled: true,
        },
      };
    }
    if (['authentication_failed', 'identity_mismatch'].includes(gatewayOutcome.gatewayStatus)) {
      return {
        connection: null,
        status: statusForCandidate(candidate, {
          instanceOnline: true,
          gatewayStatus: gatewayOutcome.gatewayStatus,
          reasonCode: gatewayOutcome.reasonCode,
          httpStatus: response.status,
          timeoutMs,
          startedAt,
        }),
      };
    }
  } catch (error) {
    gatewayErrorType = String(error?.name || 'Error').slice(0, 80);
    gatewayOutcome = isTimeoutError(error)
      ? { gatewayStatus: 'timeout', reasonCode: 'workbench_gateway_timeout' }
      : { gatewayStatus: 'network_error', reasonCode: 'workbench_gateway_connection_failed' };
  }

  if (remaining() <= 0) {
    return {
      connection: null,
      status: statusForCandidate(candidate, {
        gatewayStatus: 'timeout',
        reasonCode: 'connection_timeout',
        httpStatus: gatewayHttpStatus,
        timeoutMs,
        startedAt,
        errorType: gatewayErrorType,
      }),
    };
  }

  try {
    const { response, body } = await signedJsonGet({
      remoteUrl: candidate.remote_url,
      target: '/health',
      sharedToken,
      fetchImpl,
      fromInstance,
      timeoutMs: Math.max(1, remaining()),
    });
    const remoteHttpStatus = response.status;
    const actualInstanceId = String(body?.instance?.instance_id || '').trim().toLowerCase();
    if (
      !response.ok
      || body?.ok !== true
      || body?.trusted_view !== true
      || actualInstanceId !== candidate.expected_instance_id
    ) {
      const identityMismatch = Boolean(actualInstanceId && actualInstanceId !== candidate.expected_instance_id);
      const authenticationRejected = response.status === 401 || response.status === 403;
      const timedOut = gatewayOutcome.gatewayStatus === 'timeout';
      const status = statusForCandidate(candidate, {
        gatewayStatus: identityMismatch ? 'identity_mismatch'
          : authenticationRejected ? 'authentication_failed'
            : timedOut ? 'timeout' : 'offline',
        reasonCode: identityMismatch ? 'instance_identity_mismatch'
          : authenticationRejected ? 'remote_authentication_rejected'
            : timedOut ? 'workbench_gateway_timeout' : 'remote_not_verified',
        httpStatus: gatewayHttpStatus,
        remoteHttpStatus,
        timeoutMs,
        startedAt,
        errorType: gatewayErrorType,
      });
      return { connection: null, status };
    }
    const gatewayStatus = gatewayOutcome.gatewayStatus;
    const healthHashiStatus = normalizeHashiStatus(body?.hashi_status ?? body?.instance?.hashi_status);
    const healthCanStart = typeof body?.can_start_hashi === 'boolean'
      ? body.can_start_hashi
      : (typeof body?.instance?.can_start_hashi === 'boolean' ? body.instance.can_start_hashi : null);
    const status = statusForCandidate(candidate, {
      instanceOnline: true,
      remoteAuthenticated: true,
      gatewayAuthenticated: false,
      workbenchOnline: healthHashiStatus ? healthHashiStatus === 'active' : null,
      hashiStatus: healthHashiStatus,
      canStartHashi: healthCanStart,
      gatewayStatus,
      reasonCode: gatewayOutcome.reasonCode,
      httpStatus: gatewayHttpStatus,
      remoteHttpStatus,
      timeoutMs,
      startedAt,
      errorType: gatewayErrorType,
      // Older Remotes omit this field: null preserves "not provided".
      lanReadiness: sanitizeLanReadiness(body?.lan_readiness),
    });
    return {
      status,
      connection: {
        id: actualInstanceId,
        display_name: String(body?.instance?.display_name || candidate.display_name).trim()
          || actualInstanceId.toUpperCase(),
        remote_url: candidate.remote_url,
        // A timeout is transient, not a reason to disable a verified Remote.
        enabled: !['unavailable', 'authentication_failed', 'identity_mismatch'].includes(gatewayStatus),
      },
    };
  } catch (error) {
    // A Remote that publishes no transport hint is probed over http first. Runs
    // from older HASHI builds carry neither tls nor protocol in the TXT record,
    // so a TLS listener answers the plain-text request by dropping the socket
    // and a member only ever saw `remote_connection_failed`. Verify the
    // transport once over https on the SAME host and effective port (never 443 by
    // default); certificate validation stays on, so a self-signed Remote is still
    // refused (remote_tls_untrusted) instead of being silently trusted. Only a
    // probe that proves TLS replace what plain HTTP saw -- see tlsConfirmed.
    if (allowTlsProbe
      && candidate.expected_tls === undefined
      && isDroppedSocket(error)
      && remaining() > 500
      && /^http:\/\//iu.test(String(candidate.remote_url || ''))) {
      const verified = await probeCandidate({
        ...candidate,
        remote_url: httpsOriginFor(candidate.remote_url),
        expected_tls: true,
      }, {
        sharedToken,
        fetchImpl,
        fromInstance,
        timeoutMs: remaining(),
        allowTlsProbe: false,
      });
      if (tlsConfirmed(verified)) {
        return verified;
      }
    }
    const timedOut = remaining() <= 0 || isTimeoutError(error) || gatewayOutcome.gatewayStatus === 'timeout';
    const status = statusForCandidate(candidate, {
      gatewayStatus: timedOut ? 'timeout' : gatewayOutcome.gatewayStatus === 'unavailable'
        ? 'unavailable' : 'offline',
      reasonCode: timedOut ? 'connection_timeout'
        : gatewayOutcome.gatewayStatus === 'unavailable' ? gatewayOutcome.reasonCode
          : transportReasonCode(error) || 'remote_connection_failed',
      httpStatus: gatewayHttpStatus,
      timeoutMs,
      startedAt,
      errorType: String(error?.name || gatewayErrorType || 'Error').slice(0, 80),
    });
    return { connection: null, status };
  }
}

/**
 * Authenticates every candidate concurrently, while preserving discovery
 * order in the returned registry. A token is required but is never returned.
 */
export async function discoverHashiRemotes({
  candidates,
  sharedToken,
  fetchImpl = globalThis.fetch,
  fromInstance = 'WORKBENCH',
  timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS,
  failedRoutes = null,
  failedRouteStreaks = null,
  manualProbeRoutes = null,
} = {}) {
  const token = String(sharedToken || '').trim();
  if (!token) throw new TypeError('HASHI shared token is required for Remote discovery.');
  const normalizedTimeout = normalizeDiscoveryTimeout(timeoutMs);
  const now = Date.now();
  const probedRoutes = new Set();
  if (failedRoutes && failedRoutes.size > MAX_TRACKED_FAILED_ROUTES) {
    for (const [route, retryAt] of failedRoutes) {
      if (retryAt <= now || failedRoutes.size > MAX_TRACKED_FAILED_ROUTES) {
        forgetFailedRoute(failedRoutes, failedRouteStreaks, route);
      }
    }
  }
  const probeResults = await Promise.all((candidates || []).map(async (candidate) => {
    const route = `${candidate.expected_instance_id}|${candidate.remote_url}`;
    // An explicit manual recheck bypasses the failed-route cooldown for its
    // selected route only; every automatic pass keeps the existing backoff.
    const bypassCooldown = Boolean(manualProbeRoutes && manualProbeRoutes.has(route));
    if (failedRoutes && !bypassCooldown && (failedRoutes.get(route) || 0) > now) {
      return {
        connection: null,
        status: statusForCandidate(candidate, {
          gatewayStatus: 'retrying',
          reasonCode: 'retry_cooldown_active',
          timeoutMs: normalizedTimeout,
          startedAt: now,
        }),
      };
    }
    probedRoutes.add(route);
    const result = await probeCandidate(candidate, {
      sharedToken: token,
      fetchImpl,
      fromInstance,
      timeoutMs: normalizedTimeout,
    });
    if (failedRoutes) {
      if (result.connection?.enabled) {
        // A route that answers again starts from scratch, so a later single
        // blip never inherits an escalated backoff.
        forgetFailedRoute(failedRoutes, failedRouteStreaks, route);
      } else {
        const failures = failureStreak(failedRouteStreaks, route) + 1;
        failedRouteStreaks?.set?.(route, failures);
        failedRoutes.set(route, Date.now() + retryDelayFor(result.status, candidate.remote_url, failures));
      }
    }
    return result;
  }));

  const connections = [];
  const connectionIndexes = new Map();
  for (const { connection } of probeResults) {
    if (!connection) continue;
    const existingIndex = connectionIndexes.get(connection.id);
    if (existingIndex === undefined) {
      connectionIndexes.set(connection.id, connections.length);
      connections.push(connection);
    } else if (!connections[existingIndex].enabled && connection.enabled) {
      connections[existingIndex] = connection;
    }
  }

  return {
    schema_version: 1,
    active_connection: connections.find((connection) => connection.enabled)?.id || '',
    connections,
    statuses: probeResults.map(({ status }) => status).filter(Boolean),
    probedRoutes: [...probedRoutes],
  };
}

function connectionOrigin(connection) {
  try {
    const parsed = new URL(String(connection?.remote_url || '').trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) return '';
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

/**
 * The discovery route key used for cooldown bookkeeping and manual-probe
 * targeting. It must match the keys produced for probe candidates exactly
 * (normalised instance id + origin URL), so an explicit Recheck can bypass
 * the failed-route cooldown for the selected connection and nothing else.
 */
export function connectionRouteKey(connection) {
  const id = normalizeInstanceId(connection?.id);
  const origin = connectionOrigin(connection);
  return id && origin ? `${id}|${origin}` : '';
}

function uniqueDirectoryConnections(connections) {
  const unique = [];
  const seen = new Set();
  for (const connection of Array.isArray(connections) ? connections : []) {
    const remoteUrl = connectionOrigin(connection);
    if (!remoteUrl || seen.has(remoteUrl)) continue;
    seen.add(remoteUrl);
    unique.push({ ...connection, remote_url: remoteUrl });
  }
  return unique;
}

async function discoverPeerCandidates({
  directoryConnections,
  sharedToken,
  fetchImpl,
  fromInstance,
  timeoutMs,
}) {
  const target = '/peers';
  const deadline = Date.now() + timeoutMs;
  const sources = uniqueDirectoryConnections(directoryConnections);
  for (let index = 0; index < sources.length; index += 1) {
    const connection = sources[index];
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    // Reserve an equal share of the remaining global deadline for every
    // untried source. Fast preferred sources still return immediately.
    const sourceTimeout = Math.max(1, Math.floor(remaining / (sources.length - index)));
    try {
      const { response, body } = await signedJsonGet({
        remoteUrl: connection.remote_url,
        target,
        sharedToken,
        fetchImpl,
        fromInstance,
        timeoutMs: sourceTimeout,
      });
      if (response.status === 401 || response.status === 403) continue;
      if (
        !response.ok
        || body?.ok !== true
        || body?.trusted_view === false
        || !Array.isArray(body?.peers)
      ) {
        continue;
      }
      return collectHashiPeerCandidates(body.peers);
    } catch {
      // Try the next known Remote when the preferred directory is unavailable.
    }
  }
  return [];
}

function collectSavedConnectionCandidates(connections = []) {
  const candidates = [];
  const seen = new Set();
  for (const connection of uniqueDirectoryConnections(connections)) {
    const id = normalizeInstanceId(connection.id);
    if (!id) continue;
    const key = `${id}|${connection.remote_url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      id,
      display_name: String(connection.display_name || id.toUpperCase()).trim() || id.toUpperCase(),
      remote_url: connection.remote_url,
      expected_instance_id: id,
    });
  }
  return candidates;
}

function mergeDiscoveryCandidates(...groups) {
  const candidates = [];
  const seen = new Set();
  for (const candidate of groups.flat()) {
    if (!candidate) continue;
    const key = `${candidate.expected_instance_id}|${candidate.remote_url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);
  }
  return candidates;
}

function mergeDiscoveryConnections(...groups) {
  const connections = [];
  const connectionIndexes = new Map();
  for (const connection of groups.flat()) {
    if (!connection) continue;
    const existingIndex = connectionIndexes.get(connection.id);
    if (existingIndex === undefined) {
      connectionIndexes.set(connection.id, connections.length);
      connections.push(connection);
    } else if (!connections[existingIndex].enabled && connection.enabled) {
      connections[existingIndex] = connection;
    }
  }
  return connections;
}

export async function discoverConfiguredHashiRemotes({
  env = process.env,
  sharedToken,
  fetchImpl = globalThis.fetch,
  fromInstance = env.HASHI_WORKBENCH_CLIENT_ID || 'WORKBENCH',
  timeoutMs = env.HASHI_WORKBENCH_DISCOVERY_TIMEOUT_MS || DEFAULT_DISCOVERY_TIMEOUT_MS,
  directoryConnections = [],
  // Saved connections the user ignored: never contacted, never reported.
  suppressedInstanceIds = [],
  advertisedRemotes = [],
  includeConfiguredCandidates = true,
  includePeerCandidates = true,
  manualProbeRoutes = null,
  failedRoutes = null,
  failedRouteStreaks = null,
} = {}) {
  const token = String(sharedToken || '').trim();
  if (!token) throw new TypeError('HASHI shared token is required for Remote discovery.');
  const normalizedTimeout = normalizeDiscoveryTimeout(timeoutMs);
  // Probe a saved route first. Alternate addresses for that same instance are
  // useful only after it fails; otherwise old mDNS/static addresses cause a
  // timeout storm on every refresh.
  //
  // An ignored connection keeps its saved entry but is never probed: a machine
  // that is off (or a stopped WSL) must not be re-measured and re-reported
  // behind the user's back. `savedIds` stays complete so an ignored instance is
  // still recognised as saved rather than adopted as a new discovery.
  const suppressed = new Set((Array.isArray(suppressedInstanceIds) ? suppressedInstanceIds : [])
    .map((id) => normalizeInstanceId(id))
    .filter(Boolean));
  const isWatched = (candidate) => !suppressed.has(candidate.expected_instance_id);
  const savedAll = collectSavedConnectionCandidates(directoryConnections);
  const savedCandidates = savedAll.filter(isWatched);
  const advertisedCandidates = collectHashiBroadcastCandidates(advertisedRemotes).filter(isWatched);
  let configuredCandidates = includeConfiguredCandidates
    ? collectHashiRemoteCandidates(configuredHashiDiscoverySources(env)).filter(isWatched) : [];
  const savedIds = new Set(savedAll.map((candidate) => candidate.expected_instance_id));
  // Ignored connections are exempt from the "every saved route was verified"
  // check, exactly as they are exempt from probing.
  const watchedIds = new Set(savedCandidates.map((candidate) => candidate.expected_instance_id));
  const primaryCandidates = mergeDiscoveryCandidates(
    savedCandidates,
    advertisedCandidates.filter((candidate) => !savedIds.has(candidate.expected_instance_id)),
    includeConfiguredCandidates
      ? configuredCandidates.filter((candidate) => !savedIds.has(candidate.expected_instance_id))
      : [],
  );
  const primaryDiscovery = await discoverHashiRemotes({
    candidates: primaryCandidates,
    sharedToken: token,
    fetchImpl,
    fromInstance,
    timeoutMs: normalizedTimeout,
    failedRoutes,
    failedRouteStreaks,
    manualProbeRoutes,
  });
  const verifiedIds = new Set(primaryDiscovery.connections
    .filter((connection) => connection.enabled).map((connection) => connection.id));
  if (!includeConfiguredCandidates && (verifiedIds.size < watchedIds.size || !primaryDiscovery.connections.length)) {
    configuredCandidates = collectHashiRemoteCandidates(configuredHashiDiscoverySources(env)).filter(isWatched);
  }
  const attempted = new Set(primaryCandidates.map((candidate) => `${candidate.expected_instance_id}|${candidate.remote_url}`));
  const fallbackCandidates = mergeDiscoveryCandidates(advertisedCandidates, configuredCandidates)
    .filter((candidate) => (savedIds.has(candidate.expected_instance_id)
      && !verifiedIds.has(candidate.expected_instance_id))
      || (!primaryDiscovery.connections.length && !includeConfiguredCandidates))
    .filter((candidate) => !attempted.has(`${candidate.expected_instance_id}|${candidate.remote_url}`));
  const fallbackDiscovery = await discoverHashiRemotes({
    candidates: fallbackCandidates,
    sharedToken: token,
    fetchImpl,
    fromInstance,
    timeoutMs: normalizedTimeout,
    failedRoutes,
    failedRouteStreaks,
    manualProbeRoutes,
  });
  const confirmedConnections = mergeDiscoveryConnections(
    primaryDiscovery.connections,
    fallbackDiscovery.connections,
  );

  // A running Workbench first bootstraps one local Remote, then reads the same
  // authenticated peer directory used by HASHI Remote. Only a freshly
  // authenticated route can be a directory source. Reading /peers does not
  // force Remote to probe and rewrite every peer's liveness state.
  const peerCandidates = includePeerCandidates
    ? (await discoverPeerCandidates({
      directoryConnections: confirmedConnections,
      sharedToken: token,
      fetchImpl,
      fromInstance,
      timeoutMs: normalizedTimeout,
    })).filter((candidate) => !suppressed.has(candidate.expected_instance_id)
      && !confirmedConnections.some((connection) =>
        connection.id === candidate.expected_instance_id && connection.enabled))
    : [];
  const peerDiscovery = await discoverHashiRemotes({
    candidates: peerCandidates,
    sharedToken: token,
    fetchImpl,
    fromInstance,
    timeoutMs: normalizedTimeout,
    failedRoutes,
    failedRouteStreaks,
    manualProbeRoutes,
  });
  const connections = mergeDiscoveryConnections(
    confirmedConnections,
    peerDiscovery.connections,
  );
  const statuses = [
    ...primaryDiscovery.statuses,
    ...fallbackDiscovery.statuses,
    ...peerDiscovery.statuses,
  ];
  const preferredConnection = connections.find(
    (connection) => connection.enabled && HASHI_BOOTSTRAP_INSTANCE_ID.test(connection.id),
  ) || connections.find((connection) => connection.enabled);
  return {
    schema_version: 1,
    active_connection: preferredConnection?.id || '',
    connections,
    statuses,
    probedRoutes: [...new Set([
      ...primaryDiscovery.probedRoutes,
      ...fallbackDiscovery.probedRoutes,
      ...peerDiscovery.probedRoutes,
    ])],
  };
}
