import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CANVAS_AGENT_SPEC_VERSION } from '../../../shared/canvas_agent_contract.js';
import { CanvasStore, createCanvasDocument } from '../../canvas_store.js';
import { CanvasService } from '../canvas_service.js';
import {
  AGENT_ACCESS_PREFIX,
  buildAgentAccessHeaders,
  createAgentAccessVerifier,
  loadAgentAccessCallers,
} from '../../agent_access_auth.js';
import {
  AGENT_GATEWAY_DEFAULT_HOST,
  AGENT_GATEWAY_PREFIX,
  createAgentGatewayApp,
  createAgentGatewaySurfaceGuard,
  resolveAgentGatewayConfig,
} from '../../agent_gateway.js';
import { ArtefactStore } from '../../artefact_store.js';
import { CanvasSecurityAuditLog } from '../../canvas_enterprise_key.js';
import { createCanvasRouter } from '../../canvas_routes.js';
import { AccessGrantService } from './access_grants.js';
import { CanvasBindingStore } from './binding_store.js';
import { CanvasSemanticCompiler } from './compiler.js';
import { CanvasAgentOperationService } from './operation_service.js';
import { CanvasOperationLedger } from './operation_ledger.js';
import { CanvasProposalService } from './proposal_service.js';
import { CanvasProposalStore } from './proposal_store.js';
import { CanvasReferenceResolverRegistry } from './reference_resolver.js';
import { createAgentAccessRouter } from './agent_access_routes.js';

// The entry lives inside the cross-machine Agent gateway, so every path below
// is the gateway prefix plus the Canvas Agent mount.
const ENTRY = `${AGENT_GATEWAY_PREFIX}/canvas/agent`;

const AGENTS = Object.freeze({
  akane: {
    token: 'akane-agent-token-0123456789',
    scopes: [
      'canvas.discover', 'canvas.read', 'canvas.propose', 'canvas.apply',
      'canvas.handoff.prepare', 'canvas.source.read',
    ],
  },
  reader: {
    token: 'reader-agent-token-0123456789',
    scopes: ['canvas.discover', 'canvas.grant', 'canvas.read'],
  },
});

const SHARED_TOKEN = 'gateway-shared-token-0123456789';

const WORKFLOW_SPEC = Object.freeze({
  schema: CANVAS_AGENT_SPEC_VERSION,
  intent: { title: 'Release workflow', summary: 'Prepare and approve.' },
  layout: { strategy: 'layered', direction: 'left_to_right', grouping: 'stage' },
  items: [
    {
      key: 'requester',
      kind: 'agent',
      title: 'Release Agent',
      ref: { type: 'agent', id: 'release-agent' },
      stage: 'Prepare',
    },
    { key: 'prepare', kind: 'task', title: 'Prepare build', state: 'todo', stage: 'Prepare' },
  ],
  relations: [],
});

function send({
  port, method = 'GET', target, headers = {}, body = null,
}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: target,
      headers: {
        ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
        ...headers,
      },
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: response.statusCode, json, text });
      });
    });
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

async function harness(t, {
  fullOwner = false,
  sharedToken = SHARED_TOKEN,
  akaneScopes = AGENTS.akane.scopes,
  extraAgents = [],
  grantNow,
  // Mount the browser Canvas REST router on the same gateway app, exactly as
  // the gateway listener does in production: the review needs the real mount
  // combination, not the Agent entry on its own.
  legacyCanvasMount = false,
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({ store: new CanvasStore({ stateDir: root }) });
  canvasService.create({ id: 'canvas-1', title: 'Release workflow' });
  const agentRoot = path.join(root, 'agent');
  const grants = new AccessGrantService({ root: agentRoot, now: grantNow });
  const ledger = new CanvasOperationLedger({ root: agentRoot });
  const bindings = new CanvasBindingStore({ root: agentRoot });
  const proposals = new CanvasProposalStore({ root: agentRoot });
  const references = new CanvasReferenceResolverRegistry({
    resolvers: [{ type: 'agent', resolve: ({ id }) => ({ display_name: id, online: true }) }],
  });
  const compiler = new CanvasSemanticCompiler({ references });
  const proposalService = new CanvasProposalService({
    bindings, canvasService, compiler, grants, operationLedger: ledger, proposals,
  });
  const operations = new CanvasAgentOperationService({
    bindings, canvasService, compiler, grants, operationLedger: ledger, proposals,
  });
  // Capture the owner-facing confirmation token the store mints per proposal.
  const tokens = new Map();
  const createProposal = proposals.create.bind(proposals);
  proposals.create = (value) => {
    const created = createProposal(value);
    tokens.set(created.proposal.proposal_id, created.confirmation_token);
    return created;
  };
  grants.issue({
    principal_type: 'agent',
    principal_id: 'akane',
    canvas_id: 'canvas-1',
    scope: { kind: 'whole' },
    operations: ['apply', 'discover', 'handoff', 'propose', 'read', 'source'],
    issued_by: 'local-owner',
  });
  grants.issue({
    principal_type: 'agent',
    principal_id: 'reader',
    canvas_id: 'canvas-1',
    scope: { kind: 'summary' },
    operations: ['discover', 'read'],
    issued_by: 'local-owner',
  });

  const callers = loadAgentAccessCallers(JSON.stringify([
    { principal_type: 'agent', principal_id: 'akane', ...AGENTS.akane, scopes: akaneScopes },
    { principal_type: 'agent', principal_id: 'reader', ...AGENTS.reader },
    ...extraAgents,
  ]));
  const config = {
    enabled: true,
    reason: '',
    host: '127.0.0.1',
    port: 0,
    token: sharedToken,
    principal_id: 'remote-agent',
    full_owner: fullOwner,
    tls: null,
    allow_plaintext: true,
    agent_callers: callers,
  };
  const app = createAgentGatewayApp({
    config,
    verifier: createAgentAccessVerifier({ callers }),
    ledger,
    grants,
    canvasExists: (canvasId) => {
      try {
        canvasService.get(canvasId);
        return true;
      } catch {
        return false;
      }
    },
    listCanvasIds: () => ['canvas-1'],
    mounts: [
      {
        path: '/canvas/agent',
        router: createAgentAccessRouter({
          grants,
          canvasService,
          proposalService,
          proposals,
          operationService: operations,
          operationLedger: ledger,
        }),
      },
      ...(legacyCanvasMount ? [{
        path: '/canvases',
        router: createCanvasRouter({
          accessGrantService: grants,
          artefactStore: new ArtefactStore({ stateDir: path.join(root, 'artefacts') }),
          auditLog: new CanvasSecurityAuditLog({ stateDir: path.join(root, 'audit') }),
          getAgentMap: () => new Map(),
          requestGuard: createAgentGatewaySurfaceGuard,
          store: canvasService,
        }),
      }] : []),
    ],
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    port: server.address().port,
    grants,
    ledger,
    canvasService,
    proposals,
    tokens,
    callers,
  };
}

function signedHeaders({
  agentId = 'akane', token, target, method = 'GET', body = null, ...rest
}) {
  return buildAgentAccessHeaders({
    agentId,
    token: token || AGENTS[agentId]?.token,
    method,
    target,
    body: body ? Buffer.from(body) : Buffer.alloc(0),
    ...rest,
  });
}

test('the gateway binds loopback unless an operator names another interface', () => {
  assert.equal(AGENT_GATEWAY_DEFAULT_HOST, '127.0.0.1');
  const configured = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: SHARED_TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
  });
  assert.equal(configured.enabled, true);
  assert.equal(configured.host, '127.0.0.1');
  // Owner-equivalent authority is off unless it is asked for.
  assert.equal(configured.full_owner, false);
  const widened = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_AGENT_TOKEN: SHARED_TOKEN,
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
    HASHI_WORKBENCH_AGENT_HOST: '0.0.0.0',
  });
  assert.equal(widened.host, '0.0.0.0');
});

test('per-Agent credentials are read from the shared Minato caller registry', () => {
  const configured = resolveAgentGatewayConfig({
    HASHI_WORKBENCH_MINATO_CALLERS_JSON: JSON.stringify([
      { principal_type: 'agent', principal_id: 'akane', ...AGENTS.akane },
    ]),
    HASHI_WORKBENCH_AGENT_ALLOW_PLAINTEXT: '1',
  });
  // No shared token at all: the per-Agent registry is a complete credential set.
  assert.equal(configured.enabled, true);
  assert.deepEqual([...configured.agent_callers.keys()], ['akane']);
  assert.equal(configured.full_owner, false);
});

test('an Agent on another machine reads a Canvas with its own credential', async (t) => {
  const { port } = await harness(t);
  const target = `${ENTRY}/canvases/canvas-1?view=summary`;
  const response = await send({
    port,
    target,
    // Non-loopback authority: the same code path a second machine uses.
    headers: { host: '192.168.77.250:5179', ...signedHeaders({ target }) },
  });
  assert.equal(response.status, 200);
  assert.equal(response.json.ok, true);
  assert.equal(response.json.canvas.id, 'canvas-1');
  assert.equal(response.json.grant_scope, 'whole');

  // The same address without any credential never becomes "local".
  const unsigned = await send({ port, target, headers: { host: '192.168.77.250:5179' } });
  assert.equal(unsigned.status, 401);
  assert.equal(unsigned.json.error_code, 'agent_auth_required');
});

test('an asserted Agent id without a signature is refused, not recorded and trusted', async (t) => {
  const { port, ledger } = await harness(t);
  const target = `${ENTRY}/canvases`;
  const response = await send({
    port,
    target,
    headers: {
      host: '192.168.77.250:5179',
      'X-Hashi-Agent-Id': 'akane',
      'X-Workbench-Token': SHARED_TOKEN,
    },
  });
  assert.equal(response.status, 401);
  assert.equal(response.json.error_code, 'agent_identity_unsigned');
  const rows = ledger.listAccess({ principal_id: 'akane' });
  assert.ok(rows.some((row) => row.kind === 'agent_access.authenticate'
    && row.status === 'denied'
    && row.reason === 'agent_identity_unsigned'));
});

test('a loopback caller is not trusted just because it is local', async (t) => {
  const { port } = await harness(t);
  const response = await send({ port, target: `${ENTRY}/canvases` });
  assert.equal(response.status, 401);
  assert.equal(response.json.error_code, 'agent_auth_required');
});

test('one changed body byte is refused and recorded in the ledger', async (t) => {
  const { port, ledger } = await harness(t);
  const target = `${ENTRY}/canvases/canvas-1?view=summary`;
  const headers = {
    host: '192.168.77.250:5179',
    ...signedHeaders({ target, method: 'POST' }),
  };
  const tampered = await send({ port, target, headers, body: JSON.stringify({ probe: 2 }) });
  assert.equal(tampered.status, 401);
  assert.equal(tampered.json.error_code, 'bad_signature');
  const rows = ledger.listAccess({ principal_id: 'akane' });
  assert.ok(rows.some((row) => row.kind === 'agent_access.authenticate'
    && row.status === 'denied'
    && row.reason === 'bad_signature'));
});

test('unknown Agent, stale signature and replays are named refusals', async (t) => {
  const { port } = await harness(t);
  const target = `${ENTRY}/canvases/canvas-1?view=summary`;
  const stranger = await send({
    port,
    target,
    headers: {
      host: '192.168.77.250:5179',
      ...buildAgentAccessHeaders({
        agentId: 'stranger',
        token: 'stranger-agent-token-0123456789',
        method: 'GET',
        target,
      }),
    },
  });
  assert.equal(stranger.status, 401);
  assert.equal(stranger.json.error_code, 'unknown_agent');

  const stale = await send({
    port,
    target,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target, timestamp: Math.floor(Date.now() / 1000) - 3600 }),
    },
  });
  assert.equal(stale.status, 401);
  assert.equal(stale.json.error_code, 'expired');

  const nonce = 'replay-nonce-0001';
  const headers = { host: '192.168.77.250:5179', ...signedHeaders({ target, nonce }) };
  const first = await send({ port, target, headers });
  assert.equal(first.status, 200);
  const replay = await send({ port, target, headers });
  assert.equal(replay.status, 401);
  assert.equal(replay.json.error_code, 'replay_detected');
});

test('a credential without the scope cannot change the Canvas', async (t) => {
  const { port, canvasService } = await harness(t);
  const before = canvasService.get('canvas-1').document.revision;
  const target = `${ENTRY}/proposals`;
  const body = JSON.stringify({
    canvas_id: 'canvas-1',
    operation_id: 'op-reader-propose',
    expected_revision: before,
    spec: WORKFLOW_SPEC,
  });
  const response = await send({
    port,
    method: 'POST',
    target,
    body,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({
        agentId: 'reader', target, method: 'POST', body,
      }),
    },
  });
  assert.equal(response.status, 403);
  assert.equal(response.json.error_code, 'scope_denied');
  assert.equal(canvasService.get('canvas-1').document.revision, before);
});

test('proposal, diff, owner token and apply work end to end', async (t) => {
  const {
    port, canvasService, tokens, ledger,
  } = await harness(t);
  const revision = canvasService.get('canvas-1').document.revision;
  const proposeTarget = `${ENTRY}/proposals`;
  const proposeBody = JSON.stringify({
    canvas_id: 'canvas-1',
    operation_id: 'op-propose-1',
    expected_revision: revision,
    spec: WORKFLOW_SPEC,
    summary: 'Add the release workflow',
  });
  const proposed = await send({
    port,
    method: 'POST',
    target: proposeTarget,
    body: proposeBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: proposeTarget, method: 'POST', body: proposeBody }),
    },
  });
  assert.equal(proposed.status, 200);
  const proposal = proposed.json.proposal;
  assert.equal(proposal.status, 'ready');
  assert.ok(proposal.diff, 'the Agent sees the diff');
  assert.ok(['low', 'medium', 'high'].includes(proposal.risk), 'the Agent sees the risk');

  const applyTarget = `${ENTRY}/proposals/${proposal.proposal_id}/apply`;
  const withoutToken = JSON.stringify({
    expected_revision: revision,
    idempotency_key: 'apply-1',
  });
  const refused = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: withoutToken,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: applyTarget, method: 'POST', body: withoutToken }),
    },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'CANVAS_CONFIRMATION_REQUIRED');
  assert.equal(canvasService.get('canvas-1').document.revision, revision);

  const withToken = JSON.stringify({
    expected_revision: revision,
    idempotency_key: 'apply-1',
    confirmation_token: tokens.get(proposal.proposal_id),
  });
  const applied = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: withToken,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: applyTarget, method: 'POST', body: withToken }),
    },
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.json.proposal.status, 'applied');
  assert.ok(canvasService.get('canvas-1').document.revision > revision);

  // Acceptance: the ledger answers "what did this Agent do here" for both the
  // refused apply and the successful one.
  const audit = ledger.listAccess({ principal_id: 'akane' });
  assert.ok(audit.some((row) => row.kind === 'agent_access.apply' && row.status === 'failed'
    && row.reason === 'CANVAS_CONFIRMATION_REQUIRED'));
  assert.ok(audit.some((row) => row.kind === 'agent_access.apply' && row.status === 'allowed'
    && row.canvas_id === 'canvas-1'));
  assert.ok(audit.some((row) => row.kind === 'agent_access.propose' && row.status === 'allowed'));

  const operationTarget = `${ENTRY}/operations/op-propose-1?kind=propose`;
  const operation = await send({
    port,
    target: operationTarget,
    headers: { host: '192.168.77.250:5179', ...signedHeaders({ target: operationTarget }) },
  });
  assert.equal(operation.status, 200);
  assert.equal(operation.json.operation.principal_id, 'akane');
});

test('the ledger is readable by the Agent that wrote it, and only by it', async (t) => {
  const { port } = await harness(t);
  const readTarget = `${ENTRY}/canvases`;
  await send({
    port,
    target: readTarget,
    headers: { host: '192.168.77.250:5179', ...signedHeaders({ target: readTarget }) },
  });
  const auditTarget = `${ENTRY}/audit/access?limit=20`;
  const audit = await send({
    port,
    target: auditTarget,
    headers: { host: '192.168.77.250:5179', ...signedHeaders({ target: auditTarget }) },
  });
  assert.equal(audit.status, 200);
  assert.equal(audit.json.principal_id, 'akane');
  assert.ok(audit.json.entries.length > 0);
  assert.ok(audit.json.entries.every((row) => row.principal_id === 'akane'));
});

test('the shared token keeps working but is not owner-equivalent by default', async (t) => {
  const { port, canvasService, tokens } = await harness(t);
  const revision = canvasService.get('canvas-1').document.revision;
  const target = `${ENTRY}/canvases/canvas-1?view=summary`;
  const read = await send({
    port,
    target,
    headers: { host: '192.168.77.250:5179', 'X-Workbench-Token': SHARED_TOKEN },
  });
  assert.equal(read.status, 200);
  assert.equal(read.json.canvas.id, 'canvas-1');

  const proposeTarget = `${ENTRY}/proposals`;
  const proposeBody = JSON.stringify({
    canvas_id: 'canvas-1',
    operation_id: 'op-shared-propose',
    expected_revision: revision,
    spec: WORKFLOW_SPEC,
  });
  const proposed = await send({
    port,
    method: 'POST',
    target: proposeTarget,
    body: proposeBody,
    headers: { host: '192.168.77.250:5179', 'X-Workbench-Token': SHARED_TOKEN },
  });
  assert.equal(proposed.status, 200);
  const proposalId = proposed.json.proposal.proposal_id;
  const applyTarget = `${ENTRY}/proposals/${proposalId}/apply`;
  const applyBody = JSON.stringify({ expected_revision: revision, idempotency_key: 'shared-1' });
  const refused = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: applyBody,
    headers: { host: '192.168.77.250:5179', 'X-Workbench-Token': SHARED_TOKEN },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'CANVAS_CONFIRMATION_REQUIRED');

  const withToken = JSON.stringify({
    expected_revision: revision,
    idempotency_key: 'shared-1',
    confirmation_token: tokens.get(proposalId),
  });
  const applied = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: withToken,
    headers: { host: '192.168.77.250:5179', 'X-Workbench-Token': SHARED_TOKEN },
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.json.proposal.status, 'applied');
});

test('only an explicitly owner-scoped credential may apply without the owner token', async (t) => {
  const { port, canvasService, ledger } = await harness(t);
  const revision = canvasService.get('canvas-1').document.revision;
  const proposeBody = JSON.stringify({
    canvas_id: 'canvas-1',
    operation_id: 'op-owner-propose',
    expected_revision: revision,
    spec: WORKFLOW_SPEC,
  });
  const proposeTarget = `${ENTRY}/proposals`;
  const proposed = await send({
    port,
    method: 'POST',
    target: proposeTarget,
    body: proposeBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: proposeTarget, method: 'POST', body: proposeBody }),
    },
  });
  assert.equal(proposed.status, 200);
  const proposalId = proposed.json.proposal.proposal_id;
  const applyTarget = `${ENTRY}/proposals/${proposalId}/apply`;
  const applyBody = JSON.stringify({ expected_revision: revision, idempotency_key: 'owner-1' });

  // `akane` holds canvas.apply but not canvas.owner, so the owner's token stays
  // mandatory even though it is allowed to apply.
  const refused = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: applyBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: applyTarget, method: 'POST', body: applyBody }),
    },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'CANVAS_CONFIRMATION_REQUIRED');
  assert.equal(canvasService.get('canvas-1').document.revision, revision);
  assert.ok(ledger.listAccess({ principal_id: 'akane' }).length > 0);
});

test('a credential granted canvas.owner applies in the owner’s place', async (t) => {
  const { port, canvasService } = await harness(t, {
    akaneScopes: ['canvas.owner', 'canvas.discover', 'canvas.read', 'canvas.propose', 'canvas.apply'],
  });
  const revision = canvasService.get('canvas-1').document.revision;
  const proposeTarget = `${ENTRY}/proposals`;
  const proposeBody = JSON.stringify({
    canvas_id: 'canvas-1',
    operation_id: 'op-owner-apply-propose',
    expected_revision: revision,
    spec: WORKFLOW_SPEC,
  });
  const proposed = await send({
    port,
    method: 'POST',
    target: proposeTarget,
    body: proposeBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: proposeTarget, method: 'POST', body: proposeBody }),
    },
  });
  assert.equal(proposed.status, 200);

  const applyTarget = `${ENTRY}/proposals/${proposed.json.proposal.proposal_id}/apply`;
  const applyBody = JSON.stringify({ expected_revision: revision, idempotency_key: 'owner-apply-1' });
  const applied = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: applyBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: applyTarget, method: 'POST', body: applyBody }),
    },
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.json.proposal.status, 'applied');
  assert.ok(canvasService.get('canvas-1').document.revision > revision);
});

test('the entry exposes Canvas actions only', async (t) => {
  const { port } = await harness(t);
  const target = `${ENTRY}/agents`;
  const response = await send({
    port,
    target,
    headers: { host: '192.168.77.250:5179', ...signedHeaders({ target }) },
  });
  assert.equal(response.status, 404);
  assert.equal(response.json.error_code, 'agent_access_route_not_found');
});

test('a self-issued grant is always the caller’s own', async (t) => {
  const { port } = await harness(t);
  const grantsTarget = `${ENTRY}/grants`;
  const asReader = (body) => ({
    host: '192.168.77.250:5179',
    ...signedHeaders({
      agentId: 'reader', target: grantsTarget, method: 'POST', body,
    }),
  });

  const narrowBody = JSON.stringify({ canvas_id: 'canvas-1', scope: { kind: 'summary' } });
  const narrow = await send({
    port, method: 'POST', target: grantsTarget, body: narrowBody, headers: asReader(narrowBody),
  });
  assert.equal(narrow.status, 200);
  assert.equal(narrow.json.grant.principal_id, 'reader');

  // Naming another Agent in the body changes nothing: the credential decides who
  // the grant belongs to.
  const impersonation = JSON.stringify({
    canvas_id: 'canvas-1',
    principal_id: 'akane',
    scope: { kind: 'summary' },
  });
  const impersonated = await send({
    port, method: 'POST', target: grantsTarget, body: impersonation, headers: asReader(impersonation),
  });
  assert.equal(impersonated.status, 200);
  assert.equal(impersonated.json.grant.principal_id, 'reader');
});

test('the caller registry refuses to invent identities', () => {
  const callers = loadAgentAccessCallers(JSON.stringify([
    { principal_id: 'short-token', token: 'too-short' },
    { principal_type: 'service', principal_id: 'bridge', token: 'bridge-service-token-01234' },
    { principal_id: 'bad id', token: 'bad-id-agent-token-0123456' },
    { principal_id: 'akane', token: 'akane-agent-token-0123456789', scopes: ['canvas.read'] },
  ]));
  assert.deepEqual([...callers.keys()], ['akane']);
  assert.deepEqual(callers.get('akane').scopes, ['canvas.read']);
  assert.equal(AGENT_ACCESS_PREFIX, '/api/agent-access/v1');
});

test('a signed Agent is confined to the Canvas Agent entry, not the shared-token mounts', async (t) => {
  const { port, canvasService, ledger } = await harness(t, { legacyCanvasMount: true });
  const before = canvasService.get('canvas-1').document.revision;
  const writeTarget = `${AGENT_GATEWAY_PREFIX}/canvases/canvas-1/commands`;
  const body = JSON.stringify({ command: { type: 'canvas.set_title', title: 'Taken over' } });

  // The browser Canvas REST router is mounted on the same gateway app exactly
  // as in production. A read-scoped signature must not reach its command route,
  // which checks neither scope nor the owner's confirmation token.
  const refused = await send({
    port,
    method: 'POST',
    target: writeTarget,
    body,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ agentId: 'reader', target: writeTarget, method: 'POST', body }),
    },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'agent_surface_restricted');
  assert.equal(canvasService.get('canvas-1').document.revision, before);

  const rows = ledger.listAccess({ principal_id: 'reader' });
  assert.ok(
    rows.some((row) => row.reason === 'agent_surface_restricted' && row.canvas_id === 'canvas-1'),
    'the refusal is traceable to the Canvas it named',
  );

  // The gateway's own health still answers a signed identity, and only with
  // that identity's own principal.
  const healthTarget = `${AGENT_GATEWAY_PREFIX}/health`;
  const health = await send({
    port, target: healthTarget, headers: { host: '192.168.77.250:5179', ...signedHeaders({ agentId: 'reader', target: healthTarget }) },
  });
  assert.equal(health.status, 200);
  assert.equal(health.json.principal.principal_id, 'reader');
  assert.equal(health.json.principal.authentication, 'agent_signature');

  // The same read, on the entry that checks scopes, still works.
  const entryTarget = `${ENTRY}/canvases`;
  const entry = await send({
    port, target: entryTarget, headers: { host: '192.168.77.250:5179', ...signedHeaders({ target: entryTarget }) },
  });
  assert.equal(entry.status, 200);

  // The retained mount keeps working for the instance-wide shared token.
  const legacy = await fetch(`${`http://127.0.0.1:${port}`}${AGENT_GATEWAY_PREFIX}/canvases`, {
    headers: { Authorization: `Bearer ${SHARED_TOKEN}` },
  });
  assert.equal(legacy.status, 200);
});

test('a refused action changes no grant state, and an allowed one grants only its scopes', async (t) => {
  const { port, grants, ledger, canvasService } = await harness(t, {
    extraAgents: [
      { principal_type: 'agent', principal_id: 'probe', token: 'probe-agent-token-0123456789', scopes: ['canvas.read', 'canvas.propose'] },
      { principal_type: 'agent', principal_id: 'probe2', token: 'probe2-agent-token-0123456789', scopes: ['canvas.read'] },
    ],
  });

  const proposeTarget = `${ENTRY}/proposals`;
  const proposeBody = JSON.stringify({
    canvas_id: 'canvas-1',
    operation_id: 'op-probe-propose',
    expected_revision: canvasService.get('canvas-1').document.revision,
    spec: WORKFLOW_SPEC,
  });
  const proposed = await send({
    port,
    method: 'POST',
    target: proposeTarget,
    body: proposeBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({
        agentId: 'probe', token: 'probe-agent-token-0123456789', target: proposeTarget, method: 'POST', body: proposeBody,
      }),
    },
  });
  assert.equal(proposed.status, 200);

  // The grant mirrors the credential: proposing and reading, nothing else. An
  // earlier design issued whole-canvas authority (apply included) up front.
  const probeGrants = grants.list({ principal_id: 'probe' });
  assert.equal(probeGrants.length, 1);
  assert.deepEqual(probeGrants[0].operations, ['propose', 'read']);

  // A credential without canvas.apply is refused, and the refusal adds nothing.
  const applyTarget = `${ENTRY}/proposals/${proposed.json.proposal.proposal_id}/apply`;
  const applyBody = JSON.stringify({ idempotency_key: 'probe-apply' });
  const refused = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: applyBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({
        agentId: 'probe2', token: 'probe2-agent-token-0123456789', target: applyTarget, method: 'POST', body: applyBody,
      }),
    },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'scope_denied');
  assert.deepEqual(grants.list({ principal_id: 'probe2' }), []);

  // The refusal still names the proposal it was for.
  const rejected = ledger.listAccess({ principal_id: 'probe2' })
    .find((row) => row.kind === 'agent_access.apply' && row.status === 'denied');
  assert.ok(rejected, 'the refused apply is in the ledger');
  assert.equal(rejected.proposal_id, proposed.json.proposal.proposal_id);
});

test('a refused apply names its proposal and its Canvas in the ledger', async (t) => {
  const { port, canvasService, ledger } = await harness(t);
  const revision = canvasService.get('canvas-1').document.revision;
  const proposeTarget = `${ENTRY}/proposals`;
  const proposeBody = JSON.stringify({
    canvas_id: 'canvas-1',
    operation_id: 'op-target-propose',
    expected_revision: revision,
    spec: WORKFLOW_SPEC,
  });
  const proposed = await send({
    port,
    method: 'POST',
    target: proposeTarget,
    body: proposeBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: proposeTarget, method: 'POST', body: proposeBody }),
    },
  });
  assert.equal(proposed.status, 200);
  const proposalId = proposed.json.proposal.proposal_id;

  const applyTarget = `${ENTRY}/proposals/${proposalId}/apply`;
  const applyBody = JSON.stringify({ expected_revision: revision, idempotency_key: 'no-token' });
  const refused = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: applyBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: applyTarget, method: 'POST', body: applyBody }),
    },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'CANVAS_CONFIRMATION_REQUIRED');
  assert.equal(canvasService.get('canvas-1').document.revision, revision);

  // Both identifiers the row used to lose are present, and the Canvas was
  // resolved from the caller's own proposal rather than guessed.
  const row = ledger.listAccess({ principal_id: 'akane' })
    .find((entry) => entry.kind === 'agent_access.apply' && entry.status === 'failed');
  assert.ok(row, 'the refused apply is in the ledger');
  assert.equal(row.proposal_id, proposalId);
  assert.equal(row.canvas_id, 'canvas-1');
  assert.equal(row.reason, 'CANVAS_CONFIRMATION_REQUIRED');
});

test('a wrong owner token is refused before any grant is written', async (t) => {
  const { port, grants, canvasService, ledger } = await harness(t, {
    extraAgents: [{
      principal_type: 'agent',
      principal_id: 'probe3',
      token: 'probe3-agent-token-0123456789',
      scopes: ['canvas.discover', 'canvas.read', 'canvas.propose', 'canvas.apply'],
    }],
  });
  const revision = canvasService.get('canvas-1').document.revision;
  const proposeTarget = `${ENTRY}/proposals`;
  const proposeBody = JSON.stringify({
    canvas_id: 'canvas-1',
    operation_id: 'op-bad-token',
    expected_revision: revision,
    spec: WORKFLOW_SPEC,
  });
  const proposed = await send({
    port,
    method: 'POST',
    target: proposeTarget,
    body: proposeBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({
        agentId: 'probe3',
        token: 'probe3-agent-token-0123456789',
        target: proposeTarget,
        method: 'POST',
        body: proposeBody,
      }),
    },
  });
  assert.equal(proposed.status, 200);
  const proposalId = proposed.json.proposal.proposal_id;

  // Drop every grant the Agent still holds, so a refused apply would have to
  // mint a new one just to reach the confirmation check.
  for (const grant of grants.list({ principal_id: 'probe3' })) grants.revoke(grant.grant_id);
  const liveGrants = () => grants.list({ principal_id: 'probe3' })
    .filter((grant) => !grant.revoked_at && Date.parse(grant.expires_at) > Date.now());
  assert.deepEqual(liveGrants(), [], 'the probe starts with no live grant');

  // Well formed, wrong. The proposal service must refuse it before the entry
  // reopens any authority: an invalid token may not leave a grant behind.
  const applyTarget = `${ENTRY}/proposals/${proposalId}/apply`;
  const applyBody = JSON.stringify({
    expected_revision: revision,
    idempotency_key: 'bad-token',
    confirmation_token: 'x'.repeat(48),
  });
  const refused = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: applyBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({
        agentId: 'probe3',
        token: 'probe3-agent-token-0123456789',
        target: applyTarget,
        method: 'POST',
        body: applyBody,
      }),
    },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'CANVAS_CONFIRMATION_REQUIRED');
  assert.deepEqual(liveGrants(), [], 'the refused apply left no grant behind');
  assert.equal(canvasService.get('canvas-1').document.revision, revision);

  const row = ledger.listAccess({ principal_id: 'probe3' })
    .find((entry) => entry.kind === 'agent_access.apply' && entry.status === 'failed');
  assert.ok(row, 'the refused apply is in the ledger');
  assert.equal(row.proposal_id, proposalId);
  assert.equal(row.canvas_id, 'canvas-1');
  assert.equal(row.reason, 'CANVAS_CONFIRMATION_REQUIRED');
});

test('reading its own grants or audit trail mints no Canvas authority', async (t) => {
  const { port, grants } = await harness(t, {
    extraAgents: [
      {
        principal_type: 'agent',
        principal_id: 'probe4',
        token: 'probe4-agent-token-0123456789',
        scopes: ['canvas.discover', 'canvas.read'],
      },
      {
        principal_type: 'agent',
        principal_id: 'probe5',
        token: 'probe5-agent-token-0123456789',
        scopes: ['canvas.discover', 'canvas.read', 'canvas.propose'],
      },
    ],
  });

  // Neither call names a Canvas, so neither may leave authority on one.
  for (const target of [`${ENTRY}/audit/access`, `${ENTRY}/grants`]) {
    const answered = await send({
      port,
      target,
      headers: {
        host: '192.168.77.250:5179',
        ...signedHeaders({ agentId: 'probe4', token: 'probe4-agent-token-0123456789', target }),
      },
    });
    assert.equal(answered.status, 200);
    assert.deepEqual(grants.list({ principal_id: 'probe4' }), []);
  }

  // Discovery is the one action whose point is the list, and it buys the
  // discovery operation alone — not the credential's whole footprint.
  const listTarget = `${ENTRY}/canvases`;
  const listed = await send({
    port,
    target: listTarget,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ agentId: 'probe5', token: 'probe5-agent-token-0123456789', target: listTarget }),
    },
  });
  assert.equal(listed.status, 200);
  const probeGrants = grants.list({ principal_id: 'probe5' });
  assert.equal(probeGrants.length, 1);
  assert.deepEqual(probeGrants[0].operations, ['discover']);
});

test('a self-issued grant cannot carry operations the credential never had', async (t) => {
  const { port, grants } = await harness(t);
  const target = `${ENTRY}/grants`;
  const widened = JSON.stringify({
    canvas_id: 'canvas-1',
    scope: { kind: 'summary' },
    operations: ['apply', 'read'],
  });
  const refused = await send({
    port,
    method: 'POST',
    target,
    body: widened,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({
        agentId: 'reader',
        token: AGENTS.reader.token,
        target,
        method: 'POST',
        body: widened,
      }),
    },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'CANVAS_PERMISSION_DENIED');
  assert.deepEqual(refused.json.details.denied_operations, ['apply']);
  // Nothing carrying `apply` was written for this Agent.
  assert.deepEqual(
    grants.list({ principal_id: 'reader' }).filter((grant) => grant.operations.includes('apply')),
    [],
  );

  // A request that stays inside both the credential and the held grant still
  // succeeds, and lands exactly what was asked for.
  const narrow = JSON.stringify({
    canvas_id: 'canvas-1',
    scope: { kind: 'summary' },
    operations: ['read'],
  });
  const allowed = await send({
    port,
    method: 'POST',
    target,
    body: narrow,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({
        agentId: 'reader',
        token: AGENTS.reader.token,
        target,
        method: 'POST',
        body: narrow,
      }),
    },
  });
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.json.grant.operations, ['read']);
});

test('an apply is held to its proposal Canvas, not the one the body claims', async (t) => {
  const { port, grants, canvasService, ledger } = await harness(t);
  canvasService.create({ id: 'canvas-2', title: 'Another workflow' });
  const revision = canvasService.get('canvas-1').document.revision;
  const proposeTarget = `${ENTRY}/proposals`;
  const proposeBody = JSON.stringify({
    canvas_id: 'canvas-1',
    operation_id: 'op-wrong-canvas',
    expected_revision: revision,
    spec: WORKFLOW_SPEC,
  });
  const proposed = await send({
    port,
    method: 'POST',
    target: proposeTarget,
    body: proposeBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: proposeTarget, method: 'POST', body: proposeBody }),
    },
  });
  assert.equal(proposed.status, 200);
  const proposalId = proposed.json.proposal.proposal_id;

  // The body names a different, perfectly valid Canvas. The proposal decides.
  const applyTarget = `${ENTRY}/proposals/${proposalId}/apply`;
  const applyBody = JSON.stringify({
    canvas_id: 'canvas-2',
    expected_revision: revision,
    idempotency_key: 'wrong-canvas',
    confirmation_token: 'x'.repeat(48),
  });
  const refused = await send({
    port,
    method: 'POST',
    target: applyTarget,
    body: applyBody,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ target: applyTarget, method: 'POST', body: applyBody }),
    },
  });
  assert.equal(refused.status, 403);
  assert.equal(canvasService.get('canvas-1').document.revision, revision);

  const row = ledger.listAccess({ principal_id: 'akane' })
    .find((entry) => entry.kind === 'agent_access.apply' && entry.status === 'failed');
  assert.ok(row, 'the refused apply is in the ledger');
  assert.equal(row.canvas_id, 'canvas-1');
  assert.equal(row.declared_canvas_id, 'canvas-2');
  assert.equal(row.proposal_id, proposalId);
  // And no grant was minted on the Canvas the body named.
  assert.deepEqual(grants.list({ principal_id: 'akane', canvas_id: 'canvas-2' }), []);
});

test('a self-issued grant is measured against the grants held before the request', async (t) => {
  const { port, grants } = await harness(t, {
    extraAgents: [
      {
        principal_type: 'agent',
        principal_id: 'probe6',
        token: 'probe6-agent-token-0123456789',
        scopes: ['canvas.discover', 'canvas.read', 'canvas.apply', 'canvas.grant'],
      },
      {
        principal_type: 'agent',
        principal_id: 'probe7',
        token: 'probe7-agent-token-0123456789',
        scopes: ['canvas.discover', 'canvas.read', 'canvas.apply', 'canvas.grant'],
      },
    ],
  });
  // probe6 holds a read-only grant the owner issued. Its credential also allows
  // apply, but that is not footing on this Canvas yet.
  grants.issue({
    principal_type: 'agent',
    principal_id: 'probe6',
    canvas_id: 'canvas-1',
    scope: { kind: 'summary' },
    operations: ['read'],
    issued_by: 'local-owner',
  });
  const heldBefore = grants.list({ principal_id: 'probe6' }).length;

  const target = `${ENTRY}/grants`;
  const asAgent = (agentId, body) => ({
    host: '192.168.77.250:5179',
    ...signedHeaders({
      agentId, token: `${agentId}-agent-token-0123456789`, target, method: 'POST', body,
    }),
  });

  const widened = JSON.stringify({
    canvas_id: 'canvas-1',
    scope: { kind: 'summary' },
    operations: ['apply'],
  });
  const refused = await send({
    port, method: 'POST', target, body: widened, headers: asAgent('probe6', widened),
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'CANVAS_PERMISSION_DENIED');
  assert.deepEqual(refused.json.details.denied_operations, ['apply']);
  // The grant this request would have minted must not be read back as if the
  // Agent already held it: nothing new was written for the refused widening.
  const heldAfter = grants.list({ principal_id: 'probe6' });
  assert.equal(heldAfter.length, heldBefore);
  assert.deepEqual(heldAfter.filter((grant) => grant.operations.includes('apply')), []);

  // An Agent holding nothing on the Canvas at all cannot bootstrap footing by
  // asking for one: the automatic grant used to supply exactly that.
  const selfBootstrap = JSON.stringify({
    canvas_id: 'canvas-1',
    scope: { kind: 'summary' },
    operations: ['read'],
  });
  const bootstrap = await send({
    port, method: 'POST', target, body: selfBootstrap, headers: asAgent('probe7', selfBootstrap),
  });
  assert.equal(bootstrap.status, 403);
  assert.equal(bootstrap.json.error_code, 'CANVAS_PERMISSION_DENIED');
  assert.deepEqual(grants.list({ principal_id: 'probe7' }), []);
});

test('an apply refused for an expired or conflicted proposal leaves no grant behind', async (t) => {
  const { port, grants, canvasService, proposals, tokens } = await harness(t, {
    extraAgents: [{
      principal_type: 'agent',
      principal_id: 'probe8',
      token: 'probe8-agent-token-0123456789',
      scopes: ['canvas.discover', 'canvas.read', 'canvas.propose', 'canvas.apply'],
    }],
  });
  const liveGrants = () => grants.list({ principal_id: 'probe8' })
    .filter((grant) => !grant.revoked_at && Date.parse(grant.expires_at) > Date.now());
  // Whatever the propose minted is dropped, so a grant could only appear if the
  // apply itself wrote one.
  const clearGrants = () => {
    for (const grant of grants.list({ principal_id: 'probe8' })) grants.revoke(grant.grant_id);
    assert.deepEqual(liveGrants(), [], 'the probe starts with no live grant');
  };

  const propose = async (operationId) => {
    const target = `${ENTRY}/proposals`;
    const body = JSON.stringify({
      canvas_id: 'canvas-1',
      operation_id: operationId,
      expected_revision: canvasService.get('canvas-1').document.revision,
      spec: WORKFLOW_SPEC,
    });
    const response = await send({
      port,
      method: 'POST',
      target,
      body,
      headers: {
        host: '192.168.77.250:5179',
        ...signedHeaders({
          agentId: 'probe8',
          token: 'probe8-agent-token-0123456789',
          target,
          method: 'POST',
          body,
        }),
      },
    });
    assert.equal(response.status, 200);
    return response.json.proposal.proposal_id;
  };

  const apply = async (proposalId) => {
    const target = `${ENTRY}/proposals/${proposalId}/apply`;
    const body = JSON.stringify({
      expected_revision: canvasService.get('canvas-1').document.revision,
      idempotency_key: `apply-${proposalId}`,
      confirmation_token: tokens.get(proposalId),
    });
    return send({
      port,
      method: 'POST',
      target,
      body,
      headers: {
        host: '192.168.77.250:5179',
        ...signedHeaders({
          agentId: 'probe8',
          token: 'probe8-agent-token-0123456789',
          target,
          method: 'POST',
          body,
        }),
      },
    });
  };

  // 1. The confirmation token is right, the proposal has expired.
  const expiredId = await propose('op-probe8-expired');
  proposals.update(expiredId, { status: 'expired' });
  clearGrants();
  const expired = await apply(expiredId);
  assert.equal(expired.status, 409);
  assert.equal(expired.json.error_code, 'CANVAS_PROPOSAL_EXPIRED');
  assert.deepEqual(liveGrants(), [], 'the expired apply left no grant behind');

  // 2. The confirmation token is right, the Canvas moved under the proposal.
  const conflictedId = await propose('op-probe8-conflicted');
  clearGrants();
  const document = canvasService.get('canvas-1').document;
  canvasService.replaceDocument('canvas-1', {
    ...document,
    title: 'Release workflow (edited while the Agent waited)',
  }, { expected_revision: document.revision });
  const movedTo = canvasService.get('canvas-1').document.revision;
  const conflicted = await apply(conflictedId);
  assert.equal(conflicted.status, 409);
  assert.equal(conflicted.json.error_code, 'CANVAS_PROPOSAL_CONFLICTED');
  assert.equal(canvasService.get('canvas-1').document.revision, movedTo);
  assert.deepEqual(liveGrants(), [], 'the conflicted apply left no grant behind');

  // 3. The same footing still works when the apply is allowed: the deferred
  // grant is written once the Canvas has taken the change, so the next call has
  // an ordinary stored grant to check against.
  const allowedId = await propose('op-probe8-allowed');
  clearGrants();
  const allowed = await apply(allowedId);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.json.proposal.status, 'applied');
  const materialised = liveGrants();
  assert.equal(materialised.length, 1);
  assert.ok(materialised[0].operations.includes('apply'));
});

test('a self-issued grant cannot splice one grant’s scope onto another’s operations', async (t) => {
  const { port, grants } = await harness(t, {
    extraAgents: [{
      principal_type: 'agent',
      principal_id: 'probe9',
      token: 'probe9-agent-token-0123456789',
      scopes: ['canvas.discover', 'canvas.read', 'canvas.apply', 'canvas.grant'],
    }],
  });
  // A wide read-only grant and a narrow writable one, both issued by the owner
  // before the request. Read together they would support "apply everywhere",
  // but neither grant on its own does.
  grants.issue({
    principal_type: 'agent',
    principal_id: 'probe9',
    canvas_id: 'canvas-1',
    scope: { kind: 'whole' },
    operations: ['discover', 'read'],
    issued_by: 'local-owner',
  });
  grants.issue({
    principal_type: 'agent',
    principal_id: 'probe9',
    canvas_id: 'canvas-1',
    scope: { kind: 'summary' },
    operations: ['apply'],
    issued_by: 'local-owner',
  });
  const heldBefore = grants.list({ principal_id: 'probe9' }).length;

  const target = `${ENTRY}/grants`;
  const asProbe9 = (body) => ({
    host: '192.168.77.250:5179',
    ...signedHeaders({
      agentId: 'probe9',
      token: 'probe9-agent-token-0123456789',
      target,
      method: 'POST',
      body,
    }),
  });

  const spliced = JSON.stringify({
    canvas_id: 'canvas-1',
    scope: { kind: 'whole' },
    operations: ['apply'],
  });
  const refused = await send({
    port, method: 'POST', target, body: spliced, headers: asProbe9(spliced),
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error_code, 'CANVAS_PERMISSION_DENIED');
  assert.deepEqual(refused.json.details.denied_operations, ['apply']);
  const after = grants.list({ principal_id: 'probe9' });
  assert.equal(after.length, heldBefore);
  assert.deepEqual(
    after.filter((grant) => grant.scope.kind === 'whole' && grant.operations.includes('apply')),
    [],
    'no whole-Canvas apply was written',
  );

  // The combination the Agent really holds still narrows: one grant already
  // carries `apply` for the summary scope, so asking for exactly that is fine.
  const narrow = JSON.stringify({
    canvas_id: 'canvas-1',
    scope: { kind: 'summary' },
    operations: ['apply'],
  });
  const allowed = await send({
    port, method: 'POST', target, body: narrow, headers: asProbe9(narrow),
  });
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.json.grant.operations, ['apply']);
});

test('a self-issued grant cannot widen a node-level grant past the nodes it covers', async (t) => {
  const { port, grants, canvasService } = await harness(t, {
    extraAgents: [{
      principal_type: 'agent',
      principal_id: 'probe11',
      token: 'probe11-agent-token-0123456789',
      scopes: ['canvas.discover', 'canvas.read', 'canvas.apply', 'canvas.grant'],
    }],
  });
  // A Canvas of its own, so node-level grants here cannot disturb the seeded
  // fixtures the rest of this file relies on.
  canvasService.createFromDocument({
    ...createCanvasDocument('canvas-nodes', 'Node scope'),
    nodes: [
      {
        id: 'node-a', type: 'task', position: { x: 0, y: 0 }, data: { title: 'A', task_status: 'todo' },
      },
      {
        id: 'node-b', type: 'task', position: { x: 240, y: 0 }, data: { title: 'B', task_status: 'todo' },
      },
      {
        id: 'node-c', type: 'task', position: { x: 480, y: 0 }, data: { title: 'C', task_status: 'todo' },
      },
    ],
    edges: [{ id: 'edge-b-c', source: 'node-b', target: 'node-c' }],
  });
  // The owner opened exactly one node: the Agent may write node-a, and nothing
  // that node-a does not itself reach.
  grants.issue({
    principal_type: 'agent',
    principal_id: 'probe11',
    canvas_id: 'canvas-nodes',
    scope: { kind: 'selection', node_ids: ['node-a'] },
    operations: ['apply', 'read'],
    issued_by: 'local-owner',
  });
  const heldBefore = grants.list({ principal_id: 'probe11' }).length;

  const target = `${ENTRY}/grants`;
  const asProbe11 = (body) => ({
    host: '192.168.77.250:5179',
    ...signedHeaders({
      agentId: 'probe11',
      token: 'probe11-agent-token-0123456789',
      target,
      method: 'POST',
      body,
    }),
  });
  const issue = async (scope, operations = ['apply']) => {
    const body = JSON.stringify({ canvas_id: 'canvas-nodes', scope, operations });
    return send({
      port, method: 'POST', target, body, headers: asProbe11(body),
    });
  };
  const assertNothingWider = () => {
    const after = grants.list({ principal_id: 'probe11' });
    assert.equal(after.length, heldBefore, 'the refusal wrote no grant');
    assert.deepEqual(
      after.filter((grant) => grant.scope.kind !== 'selection'),
      [],
      'nothing wider than the owner-issued selection exists',
    );
  };

  // One more node than the owner granted is refused at node level...
  const wider = await issue({ kind: 'selection', node_ids: ['node-a', 'node-b'] });
  assert.equal(wider.status, 403);
  assert.equal(wider.json.error_code, 'CANVAS_PERMISSION_DENIED');
  assertNothingWider();

  // ...and so is claiming the whole Canvas...
  const whole = await issue({ kind: 'whole' });
  assert.equal(whole.status, 403);
  assertNothingWider();

  // ...and a subgraph whose own expansion reaches a node the grant never did.
  const beyond = await issue({ kind: 'subgraph', root_node_ids: ['node-b'], depth: 1 });
  assert.equal(beyond.status, 403);
  assertNothingWider();

  // A node the Canvas does not contain cannot be proven covered; it is refused
  // rather than read as an empty set that passes every containment test.
  const ghost = await issue({ kind: 'selection', node_ids: ['node-a', 'node-ghost'] });
  assert.equal(ghost.status, 403);
  assertNothingWider();

  // The honest narrowing still works, in both node-level shapes, and what is
  // written down is the scope that was checked.
  const narrow = await issue({ kind: 'selection', node_ids: ['node-a'] });
  assert.equal(narrow.status, 200);
  assert.deepEqual(narrow.json.grant.scope, { kind: 'selection', node_ids: ['node-a'] });
  assert.deepEqual(narrow.json.grant.operations, ['apply']);

  const subgraphScope = { kind: 'subgraph', root_node_ids: ['node-a'], depth: 1 };
  const subgraph = await issue(subgraphScope, ['read']);
  assert.equal(subgraph.status, 200);
  assert.deepEqual(subgraph.json.grant.scope, { kind: 'selection', node_ids: ['node-a'] });

  // The owner may keep editing the Canvas while the issued grant is in use.
  const document = canvasService.get('canvas-nodes').document;
  canvasService.replaceDocument('canvas-nodes', {
    ...document,
    edges: [...document.edges, { id: 'edge-a-b', source: 'node-a', target: 'node-b' }],
  }, { expected_revision: document.revision });
  const readTarget = `${ENTRY}/canvases/canvas-nodes?grant_id=${subgraph.json.grant.grant_id}`;
  const read = await send({
    port, target: readTarget,
    headers: {
      host: '192.168.77.250:5179',
      ...signedHeaders({ agentId: 'probe11', token: 'probe11-agent-token-0123456789', target: readTarget }),
    },
  });
  assert.equal(read.status, 200);
  assert.deepEqual(read.json.structure.nodes.map((node) => node.key), ['node-a']);

  grants.issue({
    principal_id: 'probe11', canvas_id: 'canvas-nodes', scope: { kind: 'whole' },
    operations: ['read'], issued_by: 'local-owner',
  });
  const wholeBacked = await issue(subgraphScope, ['read']);
  assert.equal(wholeBacked.status, 200);
  assert.deepEqual(wholeBacked.json.grant.scope, subgraphScope);
});

test('self-issued expiry is bounded by the sources of the granted operations', async (t) => {
  const agentId = 'expiry-fixture';
  const token = 'expiry-fixture-agent-token-local';
  let now = Date.now();
  const expiresAt = (minutes) => new Date(now + minutes * 60_000).toISOString();
  const { port, grants } = await harness(t, {
    grantNow: () => new Date(now).toISOString(),
    extraAgents: [{
      principal_type: 'agent', principal_id: agentId, token,
      scopes: ['canvas.read', 'canvas.propose', 'canvas.grant'],
    }],
  });
  const grant = (operation, minutes) => grants.issue({
    principal_id: agentId, canvas_id: 'canvas-1', scope: { kind: 'summary' },
    operations: [operation], expires_at: expiresAt(minutes),
  });
  grant('read', 3);
  const longestRead = grant('read', 10);
  const shorterPropose = grant('propose', 4);
  const target = `${ENTRY}/grants`;
  const issue = async (options) => {
    const body = JSON.stringify({ canvas_id: 'canvas-1', scope: { kind: 'summary' }, ...options });
    const result = await send({
      port, method: 'POST', target, body,
      headers: {
        host: '192.168.77.250:5179',
        ...signedHeaders({ agentId, token, target, method: 'POST', body }),
      },
    });
    assert.equal(result.status, 200);
    return result.json.grant;
  };

  const defaultRead = await issue({ operations: ['read'] });
  assert.equal(defaultRead.expires_at, longestRead.expires_at);
  const all = await issue({ expires_at: expiresAt(20) });
  assert.deepEqual(all.operations, ['propose', 'read']);
  assert.equal(all.expires_at, shorterPropose.expires_at);
  const requested = expiresAt(1);
  const shorter = await issue({ operations: ['read'], expires_at: requested });
  assert.equal(shorter.expires_at, requested);

  now = Date.parse(shorterPropose.expires_at);
  assert.throws(() => grants.require({
    caller: { principal_type: 'agent', principal_id: agentId },
    canvas_id: 'canvas-1', operation: 'propose', grant_id: all.grant_id,
  }), { code: 'CANVAS_GRANT_EXPIRED' });
});

test('an apply that names a grant is held to that grant, never to a wider candidate', async (t) => {
  const { port, grants, canvasService, proposals, tokens } = await harness(t, {
    extraAgents: [{
      principal_type: 'agent',
      principal_id: 'probe10',
      token: 'probe10-agent-token-0123456789',
      scopes: ['canvas.discover', 'canvas.read', 'canvas.propose', 'canvas.apply'],
    }],
  });
  const liveGrants = () => grants.list({ principal_id: 'probe10' })
    .filter((grant) => !grant.revoked_at && Date.parse(grant.expires_at) > Date.now());
  const revokeLiveGrants = () => {
    const revoked = [];
    for (const grant of liveGrants()) {
      grants.revoke(grant.grant_id);
      revoked.push(grant.grant_id);
    }
    assert.deepEqual(liveGrants(), [], 'the probe starts with no live grant');
    return revoked;
  };

  const propose = async (operationId) => {
    const target = `${ENTRY}/proposals`;
    const body = JSON.stringify({
      canvas_id: 'canvas-1',
      operation_id: operationId,
      expected_revision: canvasService.get('canvas-1').document.revision,
      spec: WORKFLOW_SPEC,
    });
    const response = await send({
      port,
      method: 'POST',
      target,
      body,
      headers: {
        host: '192.168.77.250:5179',
        ...signedHeaders({
          agentId: 'probe10',
          token: 'probe10-agent-token-0123456789',
          target,
          method: 'POST',
          body,
        }),
      },
    });
    assert.equal(response.status, 200);
    return response.json.proposal.proposal_id;
  };

  const apply = async (proposalId, grantId) => {
    const target = `${ENTRY}/proposals/${proposalId}/apply`;
    const body = JSON.stringify({
      expected_revision: canvasService.get('canvas-1').document.revision,
      idempotency_key: `apply-${proposalId}`,
      confirmation_token: tokens.get(proposalId),
      grant_id: grantId,
    });
    return send({
      port,
      method: 'POST',
      target,
      body,
      headers: {
        host: '192.168.77.250:5179',
        ...signedHeaders({
          agentId: 'probe10',
          token: 'probe10-agent-token-0123456789',
          target,
          method: 'POST',
          body,
        }),
      },
    });
  };

  // 1. The named grant is no longer usable: refused, never swapped for the
  // wider grant the entry could have derived from the credential.
  const firstId = await propose('op-probe10-missing');
  const revoked = revokeLiveGrants();
  const missing = await apply(firstId, revoked[0]);
  assert.equal(missing.status, 403);
  assert.ok(
    ['CANVAS_GRANT_REQUIRED', 'CANVAS_GRANT_EXPIRED'].includes(missing.json.error_code),
    `the named grant is the one checked, got ${missing.json.error_code}`,
  );
  assert.equal(proposals.get(firstId).status, 'ready', 'the proposal was not applied');
  assert.deepEqual(liveGrants(), [], 'the refusal wrote no grant');

  // 2. A named grant that exists but covers less than the proposal needs is
  // refused on its own terms; the wider candidate must not stand in for it.
  const secondId = await propose('op-probe10-narrow');
  revokeLiveGrants();
  const narrow = grants.issue({
    principal_type: 'agent',
    principal_id: 'probe10',
    canvas_id: 'canvas-1',
    scope: { kind: 'summary' },
    operations: ['apply'],
    issued_by: 'local-owner',
  });
  const tooNarrow = await apply(secondId, narrow.grant_id);
  assert.equal(tooNarrow.status, 403);
  assert.equal(tooNarrow.json.error_code, 'CANVAS_PERMISSION_DENIED');
  assert.equal(proposals.get(secondId).status, 'ready', 'the proposal was not applied');
});
