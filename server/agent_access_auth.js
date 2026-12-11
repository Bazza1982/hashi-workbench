import crypto from 'node:crypto';

import {
  bodyBuffer,
  canonicalRequestTarget,
} from './hashi_gateway_auth.js';

/**
 * Agent access entry for cross-machine Agents.
 *
 * The Workbench keeps two separate doors: the human browser surfaces stay on
 * their existing local/loopback provenance rules, and this entry only exists
 * for Agents. It reuses the instance-level `hashi-shared-hmac-v1` signature
 * family so an operator configures one credential format, but the key is the
 * Agent's own token: the signature binds agent id, timestamp, nonce, request
 * target and the request body digest, so a signature cannot be replayed for a
 * different Agent, a different path or a different body.
 */
export const AGENT_ACCESS_PREFIX = '/api/agent-access/v1';
export const AGENT_ACCESS_SCHEME = 'hashi-shared-hmac-v1';
export const AGENT_ACCESS_DEFAULT_MAX_BODY_BYTES = 256 * 1024;
export const AGENT_ACCESS_DEFAULT_CLOCK_SKEW_SECONDS = 300;
// The Agent credential registry is the one the Minato bridge callers already
// use, so an operator configures a single list of Agents; the older dedicated
// variable is still read as a fallback for deployments that set it.
export const AGENT_ACCESS_CALLERS_ENV = 'HASHI_WORKBENCH_MINATO_CALLERS_JSON';
export const AGENT_ACCESS_LEGACY_CALLERS_ENV = 'HASHI_WORKBENCH_AGENT_ACCESS_CALLERS_JSON';

// Owner-equivalent Canvas authority has to be granted by name: holding every
// ordinary Canvas scope (including `*`) still means "needs the owner's
// confirmation token before a proposal is applied".
export const AGENT_OWNER_SCOPE = 'canvas.owner';

const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const MINIMUM_TOKEN_LENGTH = 20;
const MAXIMUM_TRACKED_SIGNATURES = 4096;

export const AGENT_ACCESS_REASONS = Object.freeze({
  missing_credentials: 'Agent credentials are required on this entry.',
  unknown_agent: 'This Agent is not configured for Canvas Agent access.',
  bad_signature: 'The request signature does not match the configured Agent credential.',
  expired: 'The signed request is outside the accepted time window.',
  replay_detected: 'This signature was already used.',
  scope_denied: 'This Agent credential does not carry the required scope.',
});

const STATUS_BY_REASON = Object.freeze({
  missing_credentials: 401,
  unknown_agent: 401,
  bad_signature: 401,
  expired: 401,
  replay_detected: 401,
  scope_denied: 403,
});

export function agentAccessStatusFor(reason) {
  return STATUS_BY_REASON[String(reason || '')] || 401;
}

export function isAgentAccessPath(value) {
  const path = String(value || '').split('?')[0].replace(/\/+$/u, '');
  return path === AGENT_ACCESS_PREFIX || path.startsWith(`${AGENT_ACCESS_PREFIX}/`);
}

function headerOf(source, name) {
  if (!source) return '';
  if (typeof source.get === 'function') {
    const direct = source.get(name);
    if (direct !== undefined && direct !== null) return String(direct);
    return String(source.get(String(name).toLowerCase()) || '');
  }
  const headers = source.headers || {};
  const wanted = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() === wanted) {
      return Array.isArray(value) ? String(value[0] || '') : String(value ?? '');
    }
  }
  return '';
}

export function agentAccessHeaders(req) {
  return {
    scheme: headerOf(req, 'x-hashi-auth-scheme').trim(),
    agentId: headerOf(req, 'x-hashi-agent-id').trim(),
    timestamp: headerOf(req, 'x-hashi-timestamp').trim(),
    nonce: headerOf(req, 'x-hashi-nonce').trim(),
    digest: headerOf(req, 'x-hashi-digest').trim().toLowerCase(),
  };
}

function normalizeScopes(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .map((item) => String(item || '').trim())
    .filter(Boolean))].slice(0, 64).sort();
}

/**
 * Parse the Agent credential registry.
 *
 * Records are `{agent_id, token, scopes}` (`principal_id` is accepted as an
 * alias). Service principals and short tokens are dropped rather than guessed
 * at: this entry answers "which Agent is calling", so an anonymous or service
 * credential has no place here.
 */
export function loadAgentAccessCallers(value) {
  const callers = new Map();
  if (!value) return callers;
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return callers;
    }
  }
  if (!Array.isArray(parsed)) return callers;
  for (const record of parsed) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    if (String(record.principal_type || 'agent') !== 'agent') continue;
    const agentId = String(record.agent_id || record.principal_id || '').trim();
    const token = String(record.token || '').trim();
    if (!AGENT_ID.test(agentId) || token.length < MINIMUM_TOKEN_LENGTH) continue;
    callers.set(agentId, {
      agent_id: agentId,
      token,
      scopes: normalizeScopes(record.scopes),
    });
  }
  return callers;
}

/**
 * Read the registry from the environment: the Minato caller list first, the
 * older dedicated variable second. An empty registry opens nothing.
 */
export function agentAccessCallersFromEnv(env = process.env) {
  const primary = loadAgentAccessCallers(String(env?.[AGENT_ACCESS_CALLERS_ENV] || ''));
  if (primary.size) return primary;
  return loadAgentAccessCallers(String(env?.[AGENT_ACCESS_LEGACY_CALLERS_ENV] || ''));
}

/** True only when the credential itself carries owner-equivalent authority. */
export function agentCallerIsOwner(caller) {
  if (caller?.owner_equivalent === true) return true;
  const scopes = Array.isArray(caller?.scopes) ? caller.scopes : [];
  return scopes.includes(AGENT_OWNER_SCOPE);
}

export function agentAccessPayloadHash(body) {
  return crypto.createHash('sha256').update(bodyBuffer(body)).digest('hex');
}

function signatureInput({
  method,
  target,
  agentId,
  timestamp,
  nonce,
  payloadHash,
}) {
  return [
    String(method || 'GET').toUpperCase(),
    canonicalRequestTarget(target),
    String(agentId || ''),
    String(Math.trunc(Number(timestamp))),
    String(nonce || ''),
    String(payloadHash || ''),
  ].join('\n');
}

export function agentAccessDigest({
  token,
  method,
  target,
  agentId,
  timestamp,
  nonce,
  body,
  payloadHash,
}) {
  const input = signatureInput({
    method,
    target,
    agentId,
    timestamp,
    nonce,
    payloadHash: payloadHash || agentAccessPayloadHash(body),
  });
  return crypto.createHmac('sha256', String(token)).update(input, 'utf8').digest('hex');
}

/** Build the headers an Agent (or a test) sends to the entry. */
export function buildAgentAccessHeaders({
  agentId,
  token,
  method,
  target,
  body = Buffer.alloc(0),
  timestamp = Math.floor(Date.now() / 1000),
  nonce = crypto.randomBytes(16).toString('hex'),
}) {
  if (!AGENT_ID.test(String(agentId || ''))) throw new TypeError('A valid Agent id is required');
  if (String(token || '').length < MINIMUM_TOKEN_LENGTH) {
    throw new TypeError('The Agent token is required');
  }
  const payloadHash = agentAccessPayloadHash(body);
  return {
    'X-Hashi-Auth-Scheme': AGENT_ACCESS_SCHEME,
    'X-Hashi-Agent-Id': String(agentId),
    'X-Hashi-Timestamp': String(Math.trunc(Number(timestamp))),
    'X-Hashi-Nonce': String(nonce || ''),
    'X-Hashi-Digest': agentAccessDigest({
      token,
      method,
      target,
      agentId,
      timestamp,
      nonce,
      payloadHash,
    }),
  };
}

function safeEqualHex(leftValue, rightValue) {
  const left = Buffer.from(String(leftValue || ''), 'utf8');
  const right = Buffer.from(String(rightValue || ''), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function denied(code) {
  return {
    ok: false,
    code,
    status: agentAccessStatusFor(code),
    reason: AGENT_ACCESS_REASONS[code] || 'Agent access denied.',
  };
}

/**
 * Verify one request.
 *
 * `rawBody` must be the exact bytes the client signed; the caller re-parses
 * them afterwards, so the digest is checked against what actually arrived.
 */
export function createAgentAccessVerifier({
  callers,
  clockSkewSeconds = AGENT_ACCESS_DEFAULT_CLOCK_SKEW_SECONDS,
  now = () => Date.now(),
  maximumTrackedSignatures = MAXIMUM_TRACKED_SIGNATURES,
} = {}) {
  const registry = callers instanceof Map ? callers : loadAgentAccessCallers(callers);
  const skew = Math.max(1, Math.trunc(Number(clockSkewSeconds) || AGENT_ACCESS_DEFAULT_CLOCK_SKEW_SECONDS));
  const seen = new Map();

  function remember(key, expiresAtMs) {
    if (seen.has(key)) return false;
    seen.set(key, expiresAtMs);
    if (seen.size > maximumTrackedSignatures) {
      const cutoff = now();
      for (const [entryKey, expiry] of seen) {
        if (expiry <= cutoff) seen.delete(entryKey);
      }
      while (seen.size > maximumTrackedSignatures) {
        const oldest = seen.keys().next().value;
        seen.delete(oldest);
      }
    }
    return true;
  }

  return function verifyAgentAccessRequest({
    req,
    rawBody = Buffer.alloc(0),
    method,
    target,
  } = {}) {
    const headers = agentAccessHeaders(req);
    if (!headers.scheme || !headers.agentId || !headers.timestamp || !headers.nonce || !headers.digest) {
      return denied('missing_credentials');
    }
    if (headers.scheme !== AGENT_ACCESS_SCHEME) return denied('bad_signature');
    const record = registry.get(headers.agentId);
    if (!record) return denied('unknown_agent');

    const timestamp = Number(headers.timestamp);
    if (!Number.isSafeInteger(timestamp)) return denied('bad_signature');
    const nowMs = Number(now());
    const delta = Math.abs(Math.trunc(nowMs / 1000) - timestamp);
    if (delta > skew) return denied('expired');

    const expected = agentAccessDigest({
      token: record.token,
      method: method || req?.method || 'GET',
      target: target || req?.originalUrl || req?.url || '/',
      agentId: headers.agentId,
      timestamp,
      nonce: headers.nonce,
      payloadHash: agentAccessPayloadHash(rawBody),
    });
    if (!safeEqualHex(expected, headers.digest)) return denied('bad_signature');

    // A captured signature must not be usable twice inside the accepted window.
    if (!remember(`${headers.agentId}\n${headers.nonce}\n${headers.digest}`,
      timestamp * 1000 + skew * 1000)) {
      return denied('replay_detected');
    }

    return {
      ok: true,
      caller: {
        principal_type: 'agent',
        principal_id: record.agent_id,
        // Existing Canvas services speak this assurance name for a verified
        // per-principal credential; nothing here is a human or host identity.
        assurance: 'authenticated_bridge',
        scopes: [...record.scopes],
        transport: 'agent_access_v1',
      },
      agent_id: record.agent_id,
    };
  };
}
