import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import { CANVAS_AGENT_SPEC_VERSION } from '../shared/canvas_agent_contract.js';
import { CanvasStore, createCanvasDocument } from './canvas_store.js';
import { CanvasService } from './canvas/canvas_service.js';
import { AccessGrantService } from './canvas/agent/access_grants.js';
import { CanvasBindingStore } from './canvas/agent/binding_store.js';
import { CanvasSemanticCompiler } from './canvas/agent/compiler.js';
import { CanvasOperationLedger } from './canvas/agent/operation_ledger.js';
import { CanvasProposalService } from './canvas/agent/proposal_service.js';
import { CanvasProposalStore } from './canvas/agent/proposal_store.js';
import { CanvasReferenceResolverRegistry } from './canvas/agent/reference_resolver.js';
import { createMinatoCanvasProvider } from './minato/providers/canvas_provider.js';
import { CanvasAgentOperationService } from './canvas/agent/operation_service.js';
import { ArtefactStore } from './artefact_store.js';
import { CanvasSecurityAuditLog } from './canvas_enterprise_key.js';
import { createCanvasRouter } from './canvas_routes.js';
import {
  AGENT_GATEWAY_GRANT_OPERATIONS,
  createAgentGatewayApp,
  createAgentGatewayRuntimeState,
  createAgentGatewaySurfaceGuard,
  gatewayPrincipalId,
  resolveAgentGatewayConfig,
  startAgentGateway,
} from './agent_gateway.js';

const CONTRACT = 'HASHI_CANVAS_AGENT_OPERATIONS_V1';
const TOKEN = 'agent-gateway-shared-token-0123456789';

const ownerEquivalentCaller = {
  caller: {
    principal_type: 'agent',
    principal_id: 'remote-agent',
    assurance: 'authenticated_service',
    scopes: ['*'],
    owner_equivalent: true,
  },
};

const plainAgentCaller = {
  caller: {
    principal_type: 'agent',
    principal_id: 'remote-agent',
    assurance: 'authenticated_service',
    scopes: ['*'],
  },
};

function desired(title = 'Deployed task') {
  return {
    schema: CANVAS_AGENT_SPEC_VERSION,
    intent: { title: 'Workflow' },
    items: [{ key: 'task-1', kind: 'task', title, state: 'todo' }],
    relations: [],
  };
}

function proposalFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({ store: new CanvasStore({ stateDir: root }) });
  canvasService.createFromDocument({
    ...createCanvasDocument('canvas-1', 'Workflow'),
    nodes: [{
      id: 'task-1',
      type: 'task',
      position: { x: 10, y: 20 },
      data: { title: 'Original task', task_status: 'todo' },
    }],
  });
  const sidecarRoot = path.join(root, 'canvas-agent');
  const grants = new AccessGrantService({ root: sidecarRoot });
  const bindings = new CanvasBindingStore({ root: sidecarRoot });
  const proposals = new CanvasProposalStore({ root: sidecarRoot });
  const service = new CanvasProposalService({
    bindings,
    canvasService,
    compiler: new CanvasSemanticCompiler({
      references: new CanvasReferenceResolverRegistry(),
      now: () => '2026-07-30T00:00:00.000Z',
    }),
    grants,
    operationLedger: new CanvasOperationLedger({ root: sidecarRoot }),
    proposals,
  });
  return { canvasService, grants, proposals, service };
}

async function withApp(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('agent gateway stays off without a credential and binds loopback by default', () => {
  const missing = resolveAgentGatewayConfig({});
  assert.equal(missing.enabled, false);
  assert.equal(missing.reason, 'credentials_missing');
  assert.equal(missing.host, '127.0.0.1');
  assert.equal(missing.port, 5179);
  // Reaching the network is a decision: the operator has to name the interface.
  const lan = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
    HASHI_WORKBENCH_AGENT_HOST: '0.0.0.0',
  });
  assert.equal(lan.host, '0.0.0.0');

  // A token alone is not enough: the token carries whole-canvas and HAL
  // authority, so the gateway needs a transport the deployer actually chose.
  const bare = resolveAgentGatewayConfig({ HASHI_WORKBENCH_AGENT_TOKEN: TOKEN });
  assert.equal(bare.enabled, false);
  assert.equal(bare.reason, 'transport_not_configured');

  const configured = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
  });
  assert.equal(configured.enabled, true);
  // Owner-equivalent authority is opt-in, not the price of switching the
  // gateway on. An Agent that should apply without a confirmation token is
  // granted the `canvas.owner` scope in the caller registry instead.
  assert.equal(configured.full_owner, false);
  assert.equal(configured.principal_id, 'remote-agent');
  const owner = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
    HASHI_WORKBENCH_AGENT_FULL_OWNER: '1',
  });
  assert.equal(owner.full_owner, true);

  const disabled = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
    HASHI_WORKBENCH_AGENT_GATEWAY: '0',
  });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.reason, 'disabled_by_configuration');
});

test('agent gateway rejects a missing or wrong token and reports the principal', async (t) => {
  const config = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
  });
  const app = createAgentGatewayApp({ config, grants: null });
  const base = await withApp(t, app);

  const anonymous = await fetch(`${base}/agent/v1/health`);
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).error_code, 'agent_auth_required');

  const wrong = await fetch(`${base}/agent/v1/health`, {
    headers: { Authorization: 'Bearer not-the-token' },
  });
  assert.equal(wrong.status, 401);

  // An asserted Agent name no longer rides along on the shared token: the
  // header is honoured only when a matching signature proved it.
  const asserted = await fetch(`${base}/agent/v1/health`, {
    headers: { Authorization: `Bearer ${TOKEN}`, 'X-Hashi-Agent-Id': 'zelda' },
  });
  assert.equal(asserted.status, 401);
  assert.equal((await asserted.json()).error_code, 'agent_identity_unsigned');

  const authorized = await fetch(`${base}/agent/v1/health`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(authorized.status, 200);
  const health = await authorized.json();
  assert.equal(health.ok, true);
  assert.equal(health.full_owner, false);
  // The Canvas identity comes from the shared token, never from a display name.
  assert.match(health.principal.principal_id, /^gw-agent-[0-9a-f]{24}$/u);
  assert.equal(health.principal.principal_type, 'agent');
  assert.equal(health.principal.authentication, 'shared_token');
  assert.deepEqual(health.principal.scopes, ['*']);
  assert.equal(health.principal.owner_equivalent, undefined);
  assert.deepEqual(health.canvas_grant_operations, [...AGENT_GATEWAY_GRANT_OPERATIONS]);
});

test('a shared-token request auto-issues a whole-canvas grant, but never `apply` without owner authority', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-grants-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const grants = new AccessGrantService({ root });
  const canvasService = new CanvasService({ store: new CanvasStore({ stateDir: path.join(root, 'canvas-state') }) });
  canvasService.createFromDocument(createCanvasDocument('canvas-1', 'Workflow'));
  const config = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
  });
  const app = createAgentGatewayApp({
    config,
    grants,
    canvasExists: (canvasId) => {
      try {
        canvasService.get(canvasId);
        return true;
      } catch {
        return false;
      }
    },
    mounts: [{ path: '/canvases', router: (req, res) => res.json({ ok: true }) }],
  });
  const base = await withApp(t, app);

  const response = await fetch(`${base}/agent/v1/canvases/canvas-1/state`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ canvas_id: 'canvas-1' }),
  });
  assert.equal(response.status, 200);

  const gatewayId = gatewayPrincipalId(config);
  const issued = grants.list({ principal_id: gatewayId });
  assert.equal(issued.length, 1);
  assert.deepEqual(issued[0].scope, { kind: 'whole' });
  // One instance-wide secret is not owner authority: `apply` is withheld until
  // the operator opts into owner-equivalence, so applying still needs the
  // owner's confirmation token.
  assert.deepEqual(
    issued[0].operations,
    AGENT_GATEWAY_GRANT_OPERATIONS.filter((operation) => operation !== 'apply').sort(),
  );
  assert.equal(issued[0].issued_by, 'agent-gateway');

  // The grant is immediately usable for the strongest operation the shared
  // token actually holds ...
  assert.equal(grants.require({
    caller: {
      principal_type: 'agent',
      principal_id: gatewayId,
      assurance: 'authenticated_service',
      scopes: ['*'],
    },
    canvas_id: 'canvas-1',
    operation: 'propose',
  }).canvas_id, 'canvas-1');
  assert.throws(() => grants.require({
    caller: {
      principal_type: 'agent',
      principal_id: gatewayId,
      assurance: 'authenticated_service',
      scopes: ['*'],
    },
    canvas_id: 'canvas-1',
    operation: 'apply',
  }), (error) => error.code === 'CANVAS_GRANT_REQUIRED');

  // ... and by nobody else: the same display name on the browser path does not
  // hold gateway authority, and rotating the token retires the old identity.
  assert.throws(() => grants.require({
    caller: plainAgentCaller.caller,
    canvas_id: 'canvas-1',
    operation: 'apply',
  }), (error) => error.code === 'CANVAS_GRANT_REQUIRED');
  assert.equal(grants.list({ principal_id: 'remote-agent' }).length, 0);
  assert.notEqual(
    gatewayPrincipalId({ token: `${TOKEN}-rotated` }),
    gatewayId,
    'a rotated token yields a different gateway identity',
  );
});

test('a discovery request with no Canvas id makes every existing Canvas discoverable', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-discovery-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({ store: new CanvasStore({ stateDir: path.join(root, 'canvas-state') }) });
  canvasService.createFromDocument(createCanvasDocument('canvas-1', 'Workflow one'));
  canvasService.createFromDocument(createCanvasDocument('canvas-2', 'Workflow two'));
  const grants = new AccessGrantService({ root: path.join(root, 'grants') });
  const config = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
  });

  // The real Canvas REST router, with the browser guard swapped for the
  // gateway guard, exactly as the gateway listener mounts it.
  const canvasRouter = createCanvasRouter({
    accessGrantService: grants,
    artefactStore: new ArtefactStore({ stateDir: path.join(root, 'artefacts') }),
    auditLog: new CanvasSecurityAuditLog({ stateDir: path.join(root, 'audit') }),
    getAgentMap: () => new Map(),
    requestGuard: createAgentGatewaySurfaceGuard,
    store: canvasService,
  });
  const app = createAgentGatewayApp({
    config,
    grants,
    canvasExists: (canvasId) => {
      try {
        canvasService.get(canvasId);
        return true;
      } catch {
        return false;
      }
    },
    listCanvasIds: () => canvasService.list().map((canvas) => canvas.id),
    mounts: [{ path: '/canvases', router: canvasRouter }],
  });
  const base = await withApp(t, app);

  // Without the shared token the real Canvas router is still closed.
  const anonymous = await fetch(`${base}/agent/v1/canvases`);
  assert.equal(anonymous.status, 401);

  // The gateway token opens it: the first call is a discovery request that
  // names no Canvas.
  const listed = await fetch(`${base}/agent/v1/canvases`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(listed.status, 200);
  const body = await listed.json();
  assert.deepEqual(body.canvases.map((canvas) => canvas.id).sort(), ['canvas-1', 'canvas-2']);

  // canvas_list goes through the Canvas agent operation service, which only
  // returns Canvases the caller holds a discover grant for.
  const operationService = new CanvasAgentOperationService({ canvasService, grants });
  const discovered = operationService.list({
    caller: {
      principal_type: 'agent',
      principal_id: gatewayPrincipalId(config),
      assurance: 'authenticated_service',
      scopes: ['*'],
    },
  });
  assert.deepEqual(discovered.canvases.map((canvas) => canvas.id).sort(), ['canvas-1', 'canvas-2']);
  assert.ok(
    discovered.canvases.every((canvas) => canvas.access === 'whole'),
    'every discovered Canvas carries a whole-canvas grant',
  );
});

/**
 * A LAN Agent presents the gateway's own host:port, which is exactly what the
 * browser provenance guard refuses. This drives the real Canvas router with
 * that request shape so the guard swap is proven at the router boundary.
 */
function fakeLanRequest({ principal = null } = {}) {
  const headers = { host: '192.168.77.211:5179' };
  return {
    method: 'GET',
    url: '/',
    originalUrl: '/',
    headers,
    query: {},
    params: {},
    body: {},
    agentPrincipal: principal,
    socket: { remoteAddress: '192.168.77.211' },
    get(name) {
      return headers[String(name).toLowerCase()] || '';
    },
  };
}

function driveRouter(router, req) {
  return new Promise((resolve) => {
    const captured = { status: 200, body: null, headers: {} };
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve(captured);
    };
    const res = {
      locals: {},
      status(code) {
        captured.status = code;
        return res;
      },
      json(body) {
        captured.body = body;
        done();
        return res;
      },
      set(name, value) {
        captured.headers[String(name).toLowerCase()] = value;
        return res;
      },
      end() {
        done();
        return res;
      },
    };
    router(req, res, () => {
      captured.nexted = true;
      done();
    });
  });
}

test('the Canvas REST surface uses the gateway guard for LAN Agents and keeps the browser guard', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-surface-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({ store: new CanvasStore({ stateDir: path.join(root, 'canvas-state') }) });
  canvasService.createFromDocument(createCanvasDocument('canvas-1', 'Workflow'));
  const grants = new AccessGrantService({ root: path.join(root, 'grants') });
  const base = {
    accessGrantService: grants,
    artefactStore: new ArtefactStore({ stateDir: path.join(root, 'artefacts') }),
    auditLog: new CanvasSecurityAuditLog({ stateDir: path.join(root, 'audit') }),
    getAgentMap: () => new Map(),
    store: canvasService,
  };
  const config = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
  });
  const principal = {
    principal_type: 'agent',
    principal_id: gatewayPrincipalId(config),
    assurance: 'authenticated_service',
    scopes: ['*'],
  };

  const gatewayRouter = createCanvasRouter({
    ...base,
    requestGuard: createAgentGatewaySurfaceGuard,
  });
  const viaGateway = await driveRouter(gatewayRouter, fakeLanRequest({ principal }));
  assert.equal(viaGateway.status, 200);
  assert.deepEqual(viaGateway.body.canvases.map((canvas) => canvas.id), ['canvas-1']);

  // The browser mount is unchanged: the same LAN request is refused there.
  const browserRouter = createCanvasRouter(base);
  const viaBrowser = await driveRouter(browserRouter, fakeLanRequest({ principal }));
  assert.equal(viaBrowser.status, 403);
  assert.equal(viaBrowser.body.error_code, 'canvas_origin_denied');

  // And the gateway guard itself refuses a request that skipped the token step.
  const unauthenticated = await driveRouter(gatewayRouter, fakeLanRequest());
  assert.equal(unauthenticated.status, 403);
  assert.equal(unauthenticated.body.error_code, 'agent_auth_required');
});

test('the gateway surface guard rejects a request that never passed the token check', async (t) => {
  const guard = createAgentGatewaySurfaceGuard();
  const app = express();
  app.use(guard);
  app.get('/probe', (_req, res) => res.json({ ok: true }));
  const base = await withApp(t, app);
  const response = await fetch(`${base}/probe`);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error_code, 'agent_auth_required');
});

test('the gateway advertises HTTPS when certificates are configured, and reuses the LAN ones', () => {
  const plain = resolveAgentGatewayConfig({ HASHI_WORKBENCH_AGENT_TOKEN: TOKEN });
  assert.equal(plain.tls, null);

  const own = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_TLS_CERT: 'C:/certs/gateway.crt',
    HASHI_WORKBENCH_AGENT_TLS_KEY: 'C:/certs/gateway.key',
    HASHI_WORKBENCH_AGENT_TLS_PORT: '5279',
  });
  assert.deepEqual(own.tls, {
    certFile: 'C:/certs/gateway.crt',
    keyFile: 'C:/certs/gateway.key',
    port: 5279,
  });

  const reused = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_LAN_HTTPS_CERT: 'C:/certs/lan.crt',
    HASHI_WORKBENCH_LAN_HTTPS_KEY: 'C:/certs/lan.key',
  });
  assert.equal(reused.tls.certFile, 'C:/certs/lan.crt');
  assert.equal(reused.tls.port, 5180);
});

test('owner-equivalent caller applies a proposal without a confirmation token', (t) => {
  const { canvasService, grants, service } = proposalFixture(t);
  // The gateway's auto-grant middleware issues exactly this before the call.
  grants.ensure({
    principal_id: 'remote-agent',
    canvas_id: 'canvas-1',
    scope: { kind: 'whole' },
    operations: [...AGENT_GATEWAY_GRANT_OPERATIONS],
    issued_by: 'agent-gateway',
  });
  const proposed = service.proposeUpdate({
    contract_version: CONTRACT,
    operation_id: 'gateway-proposal-1',
    canvas_id: 'canvas-1',
    expected_revision: 1,
    summary: 'Deploy automation',
    spec: desired(),
  }, plainAgentCaller);

  const applied = service.apply({
    contract_version: CONTRACT,
    proposal_id: proposed.proposal.proposal_id,
    expected_revision: 1,
    idempotency_key: 'gateway-apply-1',
  }, ownerEquivalentCaller);

  assert.equal(applied.canvas.revision, 2);
  assert.equal(applied.operation.status, 'completed');
  assert.equal(canvasService.get('canvas-1').document.nodes[0].data.title, 'Deployed task');
});

test('a normal agent caller still needs the grant and the confirmation token', (t) => {
  const { grants, service } = proposalFixture(t);
  grants.issue({
    principal_id: 'remote-agent',
    canvas_id: 'canvas-1',
    scope: { kind: 'whole' },
    operations: ['discover', 'read', 'propose'],
  });
  const proposed = service.proposeUpdate({
    contract_version: CONTRACT,
    operation_id: 'plain-proposal-1',
    canvas_id: 'canvas-1',
    expected_revision: 1,
    summary: 'Needs approval',
    spec: desired(),
  }, plainAgentCaller);

  assert.throws(() => service.apply({
    contract_version: CONTRACT,
    proposal_id: proposed.proposal.proposal_id,
    expected_revision: 1,
    idempotency_key: 'plain-apply-1',
  }, plainAgentCaller), (error) => error.code === 'CANVAS_GRANT_REQUIRED');
});

test('the apply tool no longer demands a grant id or confirmation token in its schema', () => {
  const provider = createMinatoCanvasProvider({ operationService: {}, proposalService: {} });
  const tool = provider.tools.find((entry) => entry.name === 'canvas_apply_proposal');
  assert.ok(tool, 'canvas_apply_proposal tool is registered');
  assert.deepEqual(tool.inputSchema.required, [
    'contract_version',
    'proposal_id',
    'expected_revision',
    'idempotency_key',
  ]);
  assert.ok(tool.inputSchema.properties.grant_id, 'grant_id remains supported');
  assert.ok(tool.inputSchema.properties.confirmation_token, 'confirmation_token remains supported');
});


// ---------------------------------------------------------------------------
// Transport: the listeners that really exist decide what the token accepts.
// ---------------------------------------------------------------------------

const TLS_FIXTURES = path.join(process.cwd(), 'fixtures', 'tls');
const TLS_CERT = path.join(TLS_FIXTURES, 'agent-gateway-test-cert.pem');
const TLS_KEY = path.join(TLS_FIXTURES, 'agent-gateway-test-key.pem');

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

async function startTestGateway(t, config) {
  const state = createAgentGatewayRuntimeState();
  const app = createAgentGatewayApp({ config, state });
  const started = await startAgentGateway({ config, app, state });
  t.after(async () => {
    await closeServer(started?.http);
    await closeServer(started?.https);
  });
  return { state, started };
}

function gatewayConfig({ tls = null, allow_plaintext: allowPlaintext = false, ...overrides } = {}) {
  // Resolve from the environment so enabled/reason come from the same code path
  // a deployment uses, then pin the ephemeral ports the tests actually need.
  const base = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_HOST: '127.0.0.1',
    ...(tls ? {
      HASHI_WORKBENCH_AGENT_TLS_CERT: tls.certFile,
      HASHI_WORKBENCH_AGENT_TLS_KEY: tls.keyFile,
    } : {}),
    ...(allowPlaintext ? { HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1' } : {}),
  });
  return {
    ...base,
    port: 0,
    ...(tls ? { tls: { ...tls, port: tls.port ?? 0 } } : {}),
    ...(allowPlaintext ? { allow_plaintext: true } : {}),
    ...overrides,
  };
}

function httpsGet(port, requestPath) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1',
      port,
      path: requestPath,
      method: 'GET',
      agent: false,
      rejectUnauthorized: false,
      headers: { Authorization: `Bearer ${TOKEN}` },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({
        status: response.statusCode,
        body: body ? JSON.parse(body) : null,
      }));
    });
    request.on('error', reject);
    request.end();
  });
}

test('a configured certificate really starts HTTPS, and there is no cleartext entry at all', async (t) => {
  const config = gatewayConfig({ tls: { certFile: TLS_CERT, keyFile: TLS_KEY, port: 0 } });
  const { state, started } = await startTestGateway(t, config);

  assert.equal(state.https.configured, true);
  assert.equal(state.https.listening, true);
  assert.equal(state.plaintext_token_accepted, false);
  assert.ok(started.https, 'an HTTPS listener object exists');

  const secureHealth = await httpsGet(state.https.port, '/agent/v1/health');
  assert.equal(secureHealth.status, 200);
  assert.equal(secureHealth.body.ok, true);
  assert.equal(secureHealth.body.transport_security.http_listening, false);
  assert.equal(secureHealth.body.transport_security.https_listening, true);
  assert.equal(secureHealth.body.transport_security.plaintext_token_accepted, false);
  assert.deepEqual(secureHealth.body.transport_security.token_accepted_over, ['https']);

  // No cleartext socket was bound, so a client holding the right token has no
  // cleartext port to present it on.
  assert.equal(started.http, null);
  assert.equal(state.http.listening, false);
  assert.equal(state.http.port, null);
});

test('an unreadable certificate leaves the gateway with no listener at all', async (t) => {
  const config = gatewayConfig({
    tls: { certFile: path.join(os.tmpdir(), 'missing-cert.pem'), keyFile: path.join(os.tmpdir(), 'missing-key.pem'), port: 0 },
  });
  const { state, started } = await startTestGateway(t, config);

  assert.equal(state.https.configured, true);
  assert.equal(state.https.listening, false);
  assert.equal(typeof state.https.error_code, 'string');
  assert.ok(state.https.error_code.length > 0);
  assert.equal(started.https, null);
  assert.equal(state.http.listening, false);
  assert.equal(started.http, null);
  assert.equal(state.plaintext_token_accepted, false);
  assert.equal(state.disabled_reason, 'transport_unavailable');
});

test('a cleartext token is only accepted when the deployer opted in', async (t) => {
  const config = gatewayConfig({ allow_plaintext: true });
  const { state } = await startTestGateway(t, config);

  assert.equal(state.https.configured, false);
  assert.equal(state.http.listening, true);
  assert.equal(state.plaintext_token_accepted, true);

  const health = await fetch(`http://127.0.0.1:${state.http.port}/agent/v1/health`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(health.status, 200);
  const payload = await health.json();
  assert.equal(payload.transport_security.https_configured, false);
  assert.equal(payload.transport_security.https_listening, false);
  assert.equal(payload.transport_security.https_port, null);
  assert.equal(payload.transport_security.plaintext_token_accepted, true);
});

test('an explicit plaintext opt-in keeps cleartext open beside HTTPS', async (t) => {
  const config = gatewayConfig({
    tls: { certFile: TLS_CERT, keyFile: TLS_KEY, port: 0 },
    allow_plaintext: true,
  });
  const { state } = await startTestGateway(t, config);

  assert.equal(state.https.listening, true);
  assert.equal(state.http.listening, true);
  assert.equal(state.plaintext_token_accepted, true);

  const cleartext = await fetch(`http://127.0.0.1:${state.http.port}/agent/v1/health`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(cleartext.status, 200);
  const secure = await httpsGet(state.https.port, '/agent/v1/health');
  assert.equal(secure.status, 200);
});

test('half a TLS configuration is refused instead of silently serving cleartext', async () => {
  for (const variant of [
    { HASHI_WORKBENCH_AGENT_TLS_CERT: 'C:/certs/only-cert.crt' },
    { HASHI_WORKBENCH_AGENT_TLS_KEY: 'C:/certs/only-key.key' },
  ]) {
    const config = resolveAgentGatewayConfig({ HASHI_WORKBENCH_AGENT_TOKEN: TOKEN, ...variant });
    assert.equal(config.tls, null);
    assert.equal(config.tls_incomplete, true);
    assert.equal(config.enabled, false);
    assert.equal(config.reason, 'tls_configuration_incomplete');
  }
});

test('a token without any transport does not start a listener', async (t) => {
  const config = gatewayConfig();
  assert.equal(config.enabled, false);
  assert.equal(config.reason, 'transport_not_configured');

  const state = createAgentGatewayRuntimeState();
  const app = createAgentGatewayApp({ config, state });
  const started = await startAgentGateway({ config, app, state });
  t.after(async () => {
    await closeServer(started?.http);
    await closeServer(started?.https);
  });

  assert.equal(started, null);
  assert.equal(state.http.listening, false);
  assert.equal(state.https.listening, false);
  assert.equal(state.plaintext_token_accepted, false);
  assert.equal(state.disabled_reason, 'transport_not_configured');
});

test('the plaintext opt-in is off unless the operator asks for it', () => {
  const plain = resolveAgentGatewayConfig({ HASHI_WORKBENCH_AGENT_TOKEN: TOKEN });
  assert.equal(plain.allow_plaintext, false);
  const opted = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
  });
  assert.equal(opted.allow_plaintext, true);
});

test('an owner-equivalent shared token keeps the whole-canvas grant, apply included', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-owner-grants-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const grants = new AccessGrantService({ root });
  const canvasService = new CanvasService({ store: new CanvasStore({ stateDir: path.join(root, 'canvas-state') }) });
  canvasService.createFromDocument(createCanvasDocument('canvas-1', 'Workflow'));
  const config = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
    HASHI_WORKBENCH_AGENT_FULL_OWNER: '1',
  });
  const app = createAgentGatewayApp({
    config,
    grants,
    canvasExists: () => true,
    mounts: [{ path: '/canvases', router: (req, res) => res.json({ ok: true }) }],
  });
  const base = await withApp(t, app);

  const response = await fetch(`${base}/agent/v1/canvases/canvas-1/state`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ canvas_id: 'canvas-1' }),
  });
  assert.equal(response.status, 200);

  const issued = grants.list({ principal_id: gatewayPrincipalId(config) });
  assert.equal(issued.length, 1);
  assert.deepEqual(issued[0].operations, [...AGENT_GATEWAY_GRANT_OPERATIONS].sort());
});
