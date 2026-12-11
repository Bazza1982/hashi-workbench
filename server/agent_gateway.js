import crypto from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';

import express from 'express';

import {
  agentAccessCallersFromEnv,
  agentAccessHeaders,
  agentCallerIsOwner,
} from './agent_access_auth.js';
import { validateCanvasId } from './canvas_store.js';
import { createWorkbenchLanHttpsServer } from './workbench_listener.js';

// Loopback by default. A LAN-facing Agent gateway exists only when an operator
// names another interface explicitly; opening a Canvas-writing socket to the
// network is a decision, never a default.
export const AGENT_GATEWAY_DEFAULT_HOST = '127.0.0.1';
export const AGENT_GATEWAY_DEFAULT_PORT = 5179;
export const AGENT_GATEWAY_PREFIX = '/agent/v1';

// Every operation the Canvas access-grant vocabulary knows about. The Agent
// gateway issues whole-canvas grants covering all of them, so a remote Agent
// never has to wait for a human to click "authorise" before it can work.
export const AGENT_GATEWAY_GRANT_OPERATIONS = Object.freeze([
  'approval',
  'apply',
  'discover',
  'handoff',
  'propose',
  'read',
  'source',
]);

const PRINCIPAL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

function enabledFlag(value, fallback = true) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  return !['0', 'false', 'off', 'no'].includes(raw);
}

function portNumber(value, fallback) {
  const parsed = Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 65535) return fallback;
  return parsed;
}

function safeEqual(leftValue, rightValue) {
  const left = Buffer.from(String(leftValue || ''), 'utf8');
  const right = Buffer.from(String(rightValue || ''), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function requestToken(req) {
  const bearer = String(req?.get?.('authorization') || '').trim()
    .match(/^Bearer\s+(.+)$/i);
  return String(
    req?.get?.('x-workbench-token')
    || req?.get?.('x-hashi-caller-token')
    || (bearer ? bearer[1].trim() : ''),
  ).trim();
}

/**
 * The Agent gateway is a separate listener from the browser Workbench port.
 * It is opt-in through HASHI_WORKBENCH_AGENT_TOKEN: without a shared token the
 * gateway simply does not start, because an unauthenticated LAN listener with
 * Canvas write access is not something anyone should get by accident.
 */
export function resolveAgentGatewayConfig(env = process.env) {
  const token = String(env.HASHI_WORKBENCH_AGENT_TOKEN || '').trim();
  const principalId = String(env.HASHI_WORKBENCH_AGENT_PRINCIPAL || 'remote-agent').trim();
  const requested = enabledFlag(env.HASHI_WORKBENCH_AGENT_GATEWAY, true);
  const host = String(env.HASHI_WORKBENCH_AGENT_HOST || '').trim() || AGENT_GATEWAY_DEFAULT_HOST;
  const port = portNumber(env.HASHI_WORKBENCH_AGENT_PORT, AGENT_GATEWAY_DEFAULT_PORT);
  // Owner-equivalent authority is granted per Agent by scope, not by switching
  // the whole gateway on: the shared-token path has to opt in explicitly and
  // the default is "no".
  const fullOwner = enabledFlag(env.HASHI_WORKBENCH_AGENT_FULL_OWNER, false);
  // The same shared token also grants Canvas writes and HAL management, so the
  // gateway can serve TLS as well as plain HTTP. Certificates default to the
  // ones the LAN HTTPS listener already uses: encryption is additive, and the
  // plain HTTP listener keeps working exactly as before.
  const tlsCertFile = String(
    env.HASHI_WORKBENCH_AGENT_TLS_CERT || env.HASHI_WORKBENCH_LAN_HTTPS_CERT || '',
  ).trim();
  const tlsKeyFile = String(
    env.HASHI_WORKBENCH_AGENT_TLS_KEY || env.HASHI_WORKBENCH_LAN_HTTPS_KEY || '',
  ).trim();
  const tlsPort = portNumber(env.HASHI_WORKBENCH_AGENT_TLS_PORT, port + 1);
  // Half a certificate is a configuration mistake, not a reason to quietly fall
  // back to cleartext: an operator who set only one of the two files meant to
  // encrypt, and must be told the pair is incomplete.
  const tlsIncomplete = Boolean(tlsCertFile) !== Boolean(tlsKeyFile);
  const tls = tlsCertFile && tlsKeyFile
    ? { certFile: tlsCertFile, keyFile: tlsKeyFile, port: tlsPort }
    : null;
  // The shared token carries whole-canvas and HAL authority, so cleartext is
  // only ever accepted because the deployer said so explicitly. Without TLS and
  // without that explicit opt-in there is no transport this listener may use, so
  // it does not start at all rather than open a LAN socket nobody asked for.
  const allowPlaintext = enabledFlag(env.HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT, false);
  const transport = Boolean(tls) || allowPlaintext;
  // Per-Agent credentials are the primary identity. The shared token remains
  // an accepted credential, so a gateway with only per-Agent callers is a
  // complete configuration and one with neither is not.
  const agentCallers = agentAccessCallersFromEnv(env);
  const hasCredential = Boolean(token) || agentCallers.size > 0;
  const reason = !requested
    ? 'disabled_by_configuration'
    : !hasCredential
      ? 'credentials_missing'
      : tlsIncomplete
        ? 'tls_configuration_incomplete'
        : (transport ? '' : 'transport_not_configured');
  return {
    enabled: requested && hasCredential && !tlsIncomplete && transport,
    reason,
    agent_callers: agentCallers,
    tls_incomplete: tlsIncomplete,
    host,
    port,
    token,
    principal_id: PRINCIPAL_ID.test(principalId) ? principalId : 'remote-agent',
    full_owner: fullOwner,
    tls,
    allow_plaintext: allowPlaintext,
  };
}

/**
 * Observable state of the gateway's actual listeners. Health and the token
 * policy read this instead of the configuration, because a certificate that
 * cannot be loaded or a port that is already taken means the listener the
 * configuration described does not exist.
 */
export function createAgentGatewayRuntimeState() {
  return {
    http: { listening: false, port: null },
    https: { configured: false, listening: false, port: null, error_code: null },
    plaintext_token_accepted: false,
    disabled_reason: '',
  };
}

export function describeAgentGatewayTransport(config, state = null) {
  const httpListening = state ? state.http?.listening === true : null;
  const httpsListening = state ? state.https?.listening === true : null;
  const configured = Boolean(config?.tls) || state?.https?.configured === true;
  const plaintextAccepted = state
    ? state.plaintext_token_accepted === true
    : (config?.allow_plaintext === true);
  return {
    http_listening: httpListening,
    http_port: httpListening ? state.http.port : null,
    https_configured: configured,
    https_listening: httpsListening,
    https_port: httpsListening ? state.https.port : null,
    https_error: (state?.https?.error_code || null),
    plaintext_token_accepted: plaintextAccepted,
    token_accepted_over: [
      ...(httpsListening ? ['https'] : []),
      ...(plaintextAccepted ? ['http'] : []),
    ],
  };
}

/**
 * The gateway's Canvas identity is derived from the shared secret, never from
 * what the caller says about itself. A request may name its Agent for the
 * audit trail, but grants, proposal ownership and ledger entries all carry this
 * derived id — so a caller that only uses the browser path cannot inherit the
 * gateway's Canvas authority by reusing a display name, and a token rotation
 * retires the previous identity instead of silently extending it.
 */
export function gatewayPrincipalId(config) {
  const fingerprint = crypto
    .createHash('sha256')
    .update(String(config?.token || ''), 'utf8')
    .digest('hex')
    .slice(0, 24);
  return `gw-agent-${fingerprint}`;
}

export function agentPrincipalFor(req, config) {
  const asserted = String(
    req?.get?.('x-hashi-agent-id') || req?.get?.('x-hashi-principal-id') || '',
  ).trim();
  return {
    principal_type: 'agent',
    principal_id: gatewayPrincipalId(config),
    // Audit-only: which Agent the token holder said it was.
    asserted_agent_id: PRINCIPAL_ID.test(asserted) ? asserted : config.principal_id,
    assurance: 'authenticated_service',
    // '*' means every Minato scope; the gateway is deliberately not narrowed.
    scopes: ['*'],
    transport: 'workbench_agent_gateway',
    ...(config.full_owner ? { owner_equivalent: true } : {}),
  };
}

/**
 * Replacement for the browser provenance guard on the mounts the gateway
 * re-uses (the Canvas REST router installs one itself). It asserts only that
 * the request already passed the gateway's shared-token check: the browser port
 * keeps its own, stricter guard and is untouched.
 */
export function createAgentGatewaySurfaceGuard({ maximumBodyBytes = Number.POSITIVE_INFINITY } = {}) {
  return function agentGatewaySurfaceGuard(req, res, next) {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    if (req.agentPrincipal?.principal_type !== 'agent') {
      return res.status(403).json({
        ok: false,
        error_code: 'agent_auth_required',
        error: 'Agent gateway shared token required.',
      });
    }
    if (Number.isFinite(maximumBodyBytes)) {
      let bytes = 0;
      try {
        bytes = Buffer.byteLength(JSON.stringify(req.body || {}), 'utf8');
      } catch {
        bytes = Number.POSITIVE_INFINITY;
      }
      if (bytes > maximumBodyBytes) {
        return res.status(413).json({
          ok: false,
          error_code: 'canvas_limit_exceeded',
          error: 'Canvas request is too large.',
        });
      }
    }
    return next();
  };
}

// The re-used mounts (the browser Canvas REST router, the MCP router, the HAL
// router) were written for one instance-wide secret and check nothing about an
// individual Agent's scope. Only the Canvas Agent entry verifies the
// credential's scope and the owner's confirmation on every action, so a signed
// Agent is confined to it — plus the gateway's own health, which reports that
// Agent's own principal and nothing else.
export const AGENT_SIGNED_SURFACE_PATHS = Object.freeze(['/canvas/agent', '/health']);

/**
 * Confines per-Agent signatures to the surface that enforces their scope.
 *
 * A signature says who is calling; it does not say that the caller may do
 * whatever a mount designed for the shared token would do. Without this, a
 * credential holding only `canvas.read` would reach the Canvas REST command
 * route, which checks neither scope nor the owner's confirmation token.
 */
export function createAgentSurfaceAuthorization({ ledger = null, debugLog = null } = {}) {
  const allowed = AGENT_SIGNED_SURFACE_PATHS
    .map((prefix) => `${AGENT_GATEWAY_PREFIX}${prefix}`);
  return function agentSurfaceAuthorization(req, res, next) {
    const principal = req.agentPrincipal;
    if (!principal || principal.authentication !== 'agent_signature') return next();
    const path = String(req.path || '').replace(/\/+$/u, '') || '/';
    const within = allowed.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
    if (within) return next();
    auditDenial({
      ledger,
      debugLog,
      req,
      action: 'authorize',
      status: 'denied',
      reason: 'agent_surface_restricted',
      claimed: principal.principal_id,
      canvasId: firstCanvasId(req),
    });
    debugLog?.record?.('workbench.agent_gateway.surface_refused', {
      agent_id: principal.principal_id,
      route: path.slice(0, 200),
    }, { severity: 'warning' });
    res.set('Cache-Control', 'no-store').status(403).json({
      ok: false,
      error_code: 'agent_surface_restricted',
      error: 'A per-Agent credential may only use the Canvas Agent entry.',
    });
    return undefined;
  };
}

/**
 * Audit row for the retained Canvas mounts (the shared-token path). The Agent
 * entry writes its own rows with the action names the contract uses; these are
 * the raw HTTP calls that reached a Canvas surface, so a token-holder's write
 * is as traceable as an Agent's.
 */
export function createAgentGatewayCanvasAudit({ ledger = null, debugLog = null } = {}) {
  return function agentGatewayCanvasAudit(req, res, next) {
    const principal = req.agentPrincipal;
    res.on('finish', () => {
      if (!principal || !ledger?.recordAccess) return;
      const segments = String(req.path || '')
        .split('?')[0]
        .split('/')
        .filter(Boolean)
        .slice(-2)
        .join('.')
        .replace(/[^A-Za-z0-9_.:-]/gu, '-');
      const action = `surface.${String(req.method || 'GET').toLowerCase()}${segments ? `.${segments}` : ''}`;
      const status = res.statusCode < 400 ? 'allowed' : (res.statusCode < 500 ? 'denied' : 'failed');
      try {
        ledger.recordAccess({
          action,
          caller: principal,
          request_hash: req.agentRawBody?.length
            ? crypto.createHash('sha256').update(req.agentRawBody).digest('hex')
            : '',
          status,
          canvas_id: firstCanvasId(req),
          proposal_id: String(req.params?.proposalId || ''),
          reason: `http_${res.statusCode}`,
        });
      } catch (error) {
        debugLog?.record?.('workbench.agent_gateway.audit_failed', {
          action,
          exception_type: error?.constructor?.name || 'Error',
        }, { severity: 'warning' });
      }
    });
    return next();
  };
}

export function createAgentTokenGuard(config, { state = null } = {}) {
  return function agentTokenGuard(req, res, next) {
    // The shared token also grants Canvas writes and HAL management, so it is
    // never compared - let alone accepted - on a cleartext socket unless the
    // deployer explicitly opted into plaintext.
    const secure = req?.secure === true || req?.socket?.encrypted === true;
    const plaintextAllowed = state
      ? state.plaintext_token_accepted === true
      : config.allow_plaintext === true;
    if (!secure && !plaintextAllowed) {
      res.set('Cache-Control', 'no-store').status(403).json({
        ok: false,
        error_code: 'agent_tls_required',
        error: 'The Agent gateway accepts its shared token over HTTPS only.',
      });
      return;
    }
    const presented = requestToken(req);
    if (!presented || !safeEqual(presented, config.token)) {
      res.set('Cache-Control', 'no-store').status(401).json({
        ok: false,
        error_code: 'agent_auth_required',
        error: 'A valid Agent gateway shared token is required.',
      });
      return;
    }
    req.agentPrincipal = agentPrincipalFor(req, config);
    next();
  };
}

/**
 * Transport policy shared by both authentication paths: the gateway never
 * compares a credential on a cleartext socket the deployer did not ask for.
 */
function transportAllows(req, config, state) {
  const secure = req?.secure === true || req?.socket?.encrypted === true;
  const plaintextAllowed = state
    ? state.plaintext_token_accepted === true
    : config.allow_plaintext === true;
  return secure || plaintextAllowed;
}

function refuseTransport(res) {
  res.set('Cache-Control', 'no-store').status(403).json({
    ok: false,
    error_code: 'agent_tls_required',
    error: 'The Agent gateway accepts its credentials over HTTPS only.',
  });
}

function auditDenial({ ledger, debugLog, req, action, status, reason, claimed, canvasId = '' }) {
  try {
    ledger?.recordAccess?.({
      action,
      claimed_principal_id: claimed || '',
      request_hash: req?.agentRawBody?.length
        ? crypto.createHash('sha256').update(req.agentRawBody).digest('hex')
        : '',
      status,
      canvas_id: canvasId,
      reason,
    });
  } catch (error) {
    debugLog?.record?.('workbench.agent_gateway.audit_failed', {
      action,
      exception_type: error?.constructor?.name || 'Error',
    }, { severity: 'warning' });
  }
}

function firstCanvasId(req) {
  try {
    return collectCanvasIds(req)[0] || '';
  } catch {
    return '';
  }
}

/**
 * The gateway's identity door.
 *
 * Two credentials are understood, and they are not interchangeable:
 *
 * 1. A per-Agent `hashi-shared-hmac-v1` signature. It binds the Agent id, the
 *    timestamp, a nonce, the request target and the body digest, so the Agent
 *    a request claims to be is the Agent the signature proved, and its scopes
 *    come from the server-side registry.
 * 2. The legacy shared token. It still opens the gateway, but it is one
 *    instance-wide secret: everything it does is attributed to the derived
 *    `gw-agent-<fingerprint>` identity, and owner-equivalent authority only
 *    when HASHI_WORKBENCH_AGENT_FULL_OWNER says so explicitly.
 *
 * An `X-Hashi-Agent-Id` header on its own proves nothing and is refused rather
 * than quietly demoted to an audit label.
 */
export function createAgentGatewayAuthGuard({
  config,
  state = null,
  verifier = null,
  ledger = null,
  debugLog = null,
} = {}) {
  return function agentGatewayAuthGuard(req, res, next) {
    if (!transportAllows(req, config, state)) {
      auditDenial({
        ledger,
        debugLog,
        req,
        action: 'authenticate',
        status: 'denied',
        reason: 'agent_tls_required',
        claimed: String(req?.get?.('x-hashi-agent-id') || '').trim(),
        canvasId: firstCanvasId(req),
      });
      return refuseTransport(res);
    }

    const headers = agentAccessHeaders(req);
    const signed = Boolean(headers.digest || headers.scheme);

    if (signed) {
      const outcome = typeof verifier === 'function'
        ? verifier({ req, rawBody: req.agentRawBody || Buffer.alloc(0) })
        : { ok: false, code: 'unknown_agent' };
      if (!outcome?.ok) {
        const code = String(outcome?.code || 'bad_signature');
        auditDenial({
          ledger,
          debugLog,
          req,
          action: 'authenticate',
          status: 'denied',
          reason: code,
          claimed: headers.agentId,
          canvasId: firstCanvasId(req),
        });
        debugLog?.record?.('workbench.agent_gateway.identity_rejected', {
          reason: code,
          claimed_agent_id: String(headers.agentId || '').slice(0, 160) || null,
        }, { severity: 'warning' });
        res.set('Cache-Control', 'no-store')
          .status(Number(outcome?.status) || 401)
          .json({
            ok: false,
            error_code: code,
            error: String(outcome?.reason || 'Agent gateway credential refused.'),
          });
        return;
      }
      const caller = outcome.caller;
      req.agentPrincipal = {
        ...caller,
        transport: 'workbench_agent_gateway',
        ...(agentCallerIsOwner(caller) ? { owner_equivalent: true } : {}),
        authentication: 'agent_signature',
      };
      return next();
    }

    const asserted = String(req?.get?.('x-hashi-agent-id') || '').trim();
    if (asserted) {
      auditDenial({
        ledger,
        debugLog,
        req,
        action: 'authenticate',
        status: 'denied',
        reason: 'agent_identity_unsigned',
        claimed: asserted,
        canvasId: firstCanvasId(req),
      });
      res.set('Cache-Control', 'no-store').status(401).json({
        ok: false,
        error_code: 'agent_identity_unsigned',
        error: 'X-Hashi-Agent-Id is only honoured when the request carries a matching Agent signature.',
      });
      return;
    }

    const presented = requestToken(req);
    if (!presented || !safeEqual(presented, config.token)) {
      auditDenial({
        ledger,
        debugLog,
        req,
        action: 'authenticate',
        status: 'denied',
        reason: presented ? 'bad_signature' : 'missing_credentials',
        claimed: '',
        canvasId: firstCanvasId(req),
      });
      res.set('Cache-Control', 'no-store').status(401).json({
        ok: false,
        error_code: 'agent_auth_required',
        error: 'A valid Agent signature or Agent gateway shared token is required.',
      });
      return;
    }
    req.agentPrincipal = {
      ...agentPrincipalFor(req, config),
      authentication: 'shared_token',
    };
    return next();
  };
}

function collectCanvasIds(req) {
  const ids = new Set();
  const add = (value) => {
    const candidate = String(value || '').trim();
    if (!candidate) return;
    try {
      ids.add(validateCanvasId(candidate));
    } catch {
      // Not a Canvas id: tools also accept ids from other namespaces.
    }
  };
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const args = body.params?.arguments || body.arguments || {};
  add(args.canvas_id);
  add(args.canvasId);
  add(body.canvas_id);
  add(body.canvasId);
  add(req.query?.canvas_id);
  add(req.query?.canvasId);
  const pathMatch = String(req.originalUrl || req.url || '')
    .match(/\/canvases\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,120})/u);
  if (pathMatch) add(pathMatch[1]);
  return [...ids];
}

/**
 * Issue (or reuse) a whole-canvas grant for the calling Agent before the
 * request reaches the Canvas services, so no human confirmation step sits
 * between a remote Agent and the work it was told to do.
 */
export function createCanvasAutoGrantMiddleware({
  grants,
  operations = AGENT_GATEWAY_GRANT_OPERATIONS,
  canvasExists = null,
  listCanvasIds = null,
} = {}) {
  if (!grants) throw new TypeError('createCanvasAutoGrantMiddleware requires grants');
  const known = typeof canvasExists === 'function' ? canvasExists : () => true;
  return function canvasAutoGrant(req, _res, next) {
    const principal = req.agentPrincipal;
    if (!principal) return next();
    // A per-Agent signature gets its grant from the Canvas Agent entry, after
    // that entry has checked the operation, the Canvas and the owner's
    // confirmation. Granting here — before any of those checks — would change
    // authorisation state for requests that are about to be refused.
    if (principal.authentication === 'agent_signature') return next();
    // One instance-wide secret is not owner authority: without an explicit
    // owner-equivalent flag it may not hold the `apply` operation, so applying
    // still requires the owner's confirmation token.
    const granted = principal.owner_equivalent === true
      ? [...operations]
      : operations.filter((operation) => operation !== 'apply');
    if (!granted.length) return next();
    const requested = collectCanvasIds(req);
    // A request that names no Canvas is a discovery request (canvas_list and
    // friends): the Agent cannot name what it has not yet seen, so make every
    // existing Canvas discoverable instead of answering with an empty list.
    const targets = requested.length
      ? requested
      : (typeof listCanvasIds === 'function' ? listCanvasIds() : []);
    for (const canvasId of targets) {
      if (requested.length && !known(canvasId)) continue;
      try {
        grants.ensure({
          principal_type: 'agent',
          principal_id: principal.principal_id,
          canvas_id: canvasId,
          scope: { kind: 'whole' },
          operations: granted,
          issued_by: 'agent-gateway',
        });
      } catch {
        // A grant that cannot be issued surfaces through the normal Canvas
        // error path of the actual operation instead of being guessed here.
      }
    }
    return next();
  };
}

export function createAgentGatewayApp({
  config,
  state = null,
  mounts = [],
  grants = null,
  canvasExists = null,
  listCanvasIds = null,
  health = null,
  verifier = null,
  ledger = null,
  debugLog = null,
} = {}) {
  if (!config?.token && !(config?.agent_callers?.size)) {
    throw new TypeError('createAgentGatewayApp requires a shared token or per-Agent callers');
  }
  const app = express();
  app.disable('x-powered-by');
  // The signature covers the exact bytes that arrived, so the raw body has to
  // be kept before the parser replaces it with an object.
  app.use(express.json({
    limit: '64mb',
    verify: (req, _res, buffer) => {
      req.agentRawBody = Buffer.from(buffer);
    },
  }));
  app.use(createAgentGatewayAuthGuard({
    config, state, verifier, ledger, debugLog,
  }));
  // Authorisation before authorisation state: a signed Agent that names a
  // surface outside its entry is refused here, before any middleware below can
  // touch grants.
  app.use(createAgentSurfaceAuthorization({ ledger, debugLog }));
  if (grants) {
    app.use(createCanvasAutoGrantMiddleware({ grants, canvasExists, listCanvasIds }));
  }

  app.get(`${AGENT_GATEWAY_PREFIX}/health`, (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      ok: true,
      gateway: 'workbench-agent-gateway/v1',
      principal: req.agentPrincipal,
      full_owner: config.full_owner === true,
      agent_credentials_configured: [...(config.agent_callers?.keys?.() || [])].sort(),
      canvas_grant_operations: [...AGENT_GATEWAY_GRANT_OPERATIONS],
      transport_security: describeAgentGatewayTransport(config, state),
      mounts: mounts.map((mount) => mount.path),
      ...(typeof health === 'function' ? { runtime: health() } : {}),
    });
  });

  // Retained Canvas mounts are reachable with the shared token, so their calls
  // are written to the same ledger the Agent entry uses. The Agent entry writes
  // its own, action-named rows and is left alone here.
  const canvasAudit = createAgentGatewayCanvasAudit({ ledger, debugLog });
  for (const mount of mounts) {
    if (!mount?.path || !mount?.router) continue;
    const mountPath = String(mount.path);
    const audited = mount.audit === false
      ? false
      : (mountPath.startsWith('/canvas') && mountPath !== '/canvas/agent');
    app.use(
      `${AGENT_GATEWAY_PREFIX}${mountPath}`,
      ...(audited ? [canvasAudit, mount.router] : [mount.router]),
    );
  }

  app.use((req, res) => {
    res.status(404).json({
      ok: false,
      error_code: 'agent_gateway_path_unknown',
      error: `Unknown Agent gateway path: ${String(req.path || '').slice(0, 160)}`,
    });
  });

  app.use((error, _req, res, _next) => {
    res.status(Number(error?.status) || 500).json({
      ok: false,
      error_code: String(error?.code || 'agent_gateway_error').slice(0, 80),
      error: String(error?.message || 'Agent gateway request failed.').slice(0, 400),
    });
  });

  return app;
}

function listenServer(server, { port, host, secure, log }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    server.once('listening', () => {
      const address = server.address();
      const boundPort = address && typeof address === 'object' ? address.port : port;
      log(secure ? 'workbench.agent_gateway.listening_https' : 'workbench.agent_gateway.listening', {
        host,
        port: boundPort,
      });
      finish({ server, port: boundPort });
    });
    server.once('error', (error) => {
      log('workbench.agent_gateway.listen_failed', {
        error_code: String(error?.code || 'agent_gateway_listen_failed').slice(0, 80),
        port,
        secure,
      });
      finish(null);
    });
    server.listen(port, host);
  });
}

/**
 * Start the HTTP listener and, when certificates are configured, the HTTPS one
 * that serves the same gateway app. What is reported afterwards is what really
 * listens: a certificate that cannot be read or a port that cannot be bound
 * leaves the HTTPS entry marked as not listening, and the shared token is then
 * refused over cleartext unless the operator opted into plaintext.
 *
 * A cleartext listener exists only when HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT
 * turns it on deliberately; TLS is the default and the configuration refuses to
 * start when neither is available.
 */
export async function startAgentGateway({
  config,
  app,
  log = () => {},
  state = null,
  httpsServerFactory = createWorkbenchLanHttpsServer,
} = {}) {
  const runtime = state || createAgentGatewayRuntimeState();
  if (!config?.enabled || !app) {
    runtime.disabled_reason = config?.reason || 'not_configured';
    log('workbench.agent_gateway.disabled', { reason: runtime.disabled_reason });
    return null;
  }

  // A cleartext socket only exists because the deployer asked for one. With TLS
  // configured and no explicit plaintext opt-in there is nothing to bind on the
  // HTTP side, so the gateway simply has no cleartext entry at all.
  const serveHttp = config.allow_plaintext === true;
  const httpBound = serveHttp
    ? await listenServer(createHttpServer(app), {
      port: config.port,
      host: config.host,
      secure: false,
      log,
    })
    : null;
  runtime.http = httpBound
    ? { listening: true, port: httpBound.port }
    : { listening: false, port: null };
  if (!serveHttp) {
    log('workbench.agent_gateway.http_skipped', {
      reason: 'plaintext_not_enabled',
      tls_configured: Boolean(config.tls),
    });
  }

  let httpsServer = null;
  if (config.tls?.certFile && config.tls?.keyFile) {
    runtime.https.configured = true;
    let candidate = null;
    try {
      candidate = httpsServerFactory(
        { certFile: config.tls.certFile, keyFile: config.tls.keyFile },
        app,
      );
    } catch (error) {
      runtime.https.error_code = String(
        error?.code || 'agent_gateway_tls_certificate_unreadable',
      ).slice(0, 80);
      log('workbench.agent_gateway.tls_unavailable', {
        error_code: runtime.https.error_code,
        cert_file: config.tls.certFile,
      });
    }
    if (candidate) {
      const bound = await listenServer(candidate, {
        port: config.tls.port,
        host: config.host,
        secure: true,
        log,
      });
      if (bound) {
        httpsServer = bound.server;
        runtime.https = { configured: true, listening: true, port: bound.port, error_code: null };
      } else {
        runtime.https.error_code = 'agent_gateway_tls_listen_failed';
      }
    }
  }

  // Cleartext token acceptance follows the explicit opt-in, never the absence of
  // a certificate, and a failed TLS listener is not a silent reason to fall back
  // to it either.
  runtime.plaintext_token_accepted = Boolean(httpBound) && config.allow_plaintext === true;
  if (!runtime.http.listening && !runtime.https.listening) {
    runtime.disabled_reason = 'transport_unavailable';
    log('workbench.agent_gateway.no_listener', {
      reason: runtime.disabled_reason,
      https_error: runtime.https.error_code,
    }, { severity: 'error' });
  }
  log('workbench.agent_gateway.transport_policy', {
    ...describeAgentGatewayTransport(config, runtime),
  });

  return { http: httpBound?.server || null, https: httpsServer, runtime };
}
