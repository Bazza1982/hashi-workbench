import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ArtefactStore } from './artefact_store.js';
import { approvalConfigurationHash } from './canvas_approval.js';
import { createCanvasRouter } from './canvas_routes.js';
import { CanvasDeviceKeyStore } from './canvas_device_key.js';
import {
  CanvasEnterpriseKeyStore,
  CanvasSecurityAuditLog,
} from './canvas_enterprise_key.js';
import { CanvasStore } from './canvas_store.js';
import { CanvasService } from './canvas/canvas_service.js';
import {
  canvasHalRetargetRequest, deleteHalRule, disableCanvasHalRule, retargetCanvasHalRule,
} from './hal_proxy.js';
import { AccessGrantService } from './canvas/agent/access_grants.js';
import { HashiGatewayClient } from './hashi_connections.js';
import { defaultApprovalPolicy, evaluateApproval } from '../shared/canvas_approval_contract.js';

async function fixture(t, {
  agents,
  deleteHalRules,
  disableHalRule,
  listHalRules,
  retargetHalRule,
  deliveryTimeoutMs,
  deliverSessionMessage: providedDelivery,
  readAgentMessages,
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-canvas-routes-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const store = new CanvasStore({ stateDir: root });
  const artefactStore = new ArtefactStore({ stateDir: root });
  const deviceKeyStore = new CanvasDeviceKeyStore({ stateDir: root });
  const enterpriseKeyStore = new CanvasEnterpriseKeyStore({ stateDir: root });
  const auditLog = new CanvasSecurityAuditLog({ stateDir: root });
  const accessGrants = new AccessGrantService({
    root: path.join(root, 'canvas-agent'),
  });
  store.create({ id: 'default', title: 'Canvas' });
  let document = store.apply('default', {
    request_id: 'seed-selected',
    expected_revision: 0,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'selected',
          type: 'note',
          position: { x: 0, y: 0 },
          data: { title: 'Selected', text: 'Visible context' },
        },
      },
    },
  }).document;
  document = store.apply('default', {
    request_id: 'seed-private',
    expected_revision: document.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'private',
          type: 'note',
          position: { x: 100, y: 0 },
          data: { title: 'Private', text: 'Must not leave the Canvas' },
        },
      },
    },
  }).document;

  const outbound = [];
  const debugRecords = [];
  const deliverSessionMessage = providedDelivery || (async (agentId, text, options) => {
    outbound.push({ agent: agentId, text, ...options });
    return { ok: true, status: 202 };
  });
  const app = express();
  app.use(express.json());
  app.use('/api/canvases', createCanvasRouter({
    accessGrantService: accessGrants,
    artefactStore,
    auditLog,
    deliveryTimeoutMs,
    deviceKeyStore,
    enterpriseKeyStore,
    debugLog: { record(event, details) { debugRecords.push({ event, details }); } },
    deleteHalRules,
    disableHalRule,
    listHalRules,
    retargetHalRule,
    deliverSessionMessage,
    getAgentMap: () => new Map((agents || [
      { id: 'zelda', isActive: true, online: true, activeBackend: 'test', model: 'requester-model' },
      { id: 'security', isActive: true, online: true, activeBackend: 'test', model: 'review-model' },
    ]).map((agent) => [agent.id, agent])),
    readAgentMessages,
    store: new CanvasService({ store }),
    workflowPackageRoot: path.join(root, 'workflow-packages'),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const address = server.address();
  return {
    accessGrants,
    artefactStore,
    base: `http://127.0.0.1:${address.port}`,
    debugRecords,
    document,
    outbound,
    root,
    store,
  };
}

test('Canvas API denies non-local origins', async (t) => {
  const { base } = await fixture(t);
  const response = await fetch(`${base}/api/canvases/default`, {
    headers: { Origin: 'https://example.com' },
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error_code, 'canvas_origin_denied');

  const localIpv6Origin = await fetch(`${base}/api/canvases/default`, {
    headers: { Origin: 'http://[::1]:3001' },
  });
  assert.equal(localIpv6Origin.status, 200);
});

test('Canvas tidy is group-aware, logged without content, and undoable after reload', async (t) => {
  const { base, debugRecords, store } = await fixture(t);
  const before = store.get('default');
  const tidyResponse = await fetch(`${base}/api/canvases/default/layout/tidy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'route-tidy-1',
      expected_revision: before.document.revision,
      node_measurements: before.document.nodes.map((node) => ({
        id: node.id,
        width: node.type === 'group' ? 640 : 288,
        height: node.type === 'group' ? 480 : 180,
      })),
    }),
  });
  assert.equal(tidyResponse.status, 200);
  const tidied = await tidyResponse.json();
  assert.equal(tidied.outcome, 'applied');
  assert.equal(tidied.history.undo_available, true);
  assert.ok(tidied.diagnostics.after.overlaps < tidied.diagnostics.before.overlaps);
  assert.equal(tidied.diagnostics.algorithm, 'group_flow_v3');
  assert.equal(tidied.diagnostics.routing_model, 'orthogonal_ports_v1');
  assert.equal(tidied.diagnostics.measured_node_count, before.document.nodes.length);
  assert.ok(Number.isSafeInteger(tidied.diagnostics.after.node_edge_intersections));
  assert.ok(Number.isSafeInteger(tidied.diagnostics.after.edge_overlaps));
  assert.ok(Number.isSafeInteger(tidied.diagnostics.after.bends));
  assert.ok(debugRecords.some((record) => record.event === 'canvas.layout.tidy.evaluated'));
  assert.ok(debugRecords.some((record) => record.event === 'canvas.layout.tidy.applied'));
  const evaluation = debugRecords.find((record) => record.event === 'canvas.layout.tidy.evaluated');
  assert.equal(evaluation.details.routing_model, 'orthogonal_ports_v1');
  assert.equal(evaluation.details.measured_node_count, before.document.nodes.length);
  assert.ok(Number.isSafeInteger(evaluation.details.node_edge_intersections_after));
  assert.ok(Number.isSafeInteger(evaluation.details.reversed_flow_edge_count));
  assert.equal(JSON.stringify(debugRecords).includes('Visible context'), false);
  assert.equal(JSON.stringify(debugRecords).includes('Must not leave'), false);

  const undoResponse = await fetch(`${base}/api/canvases/default/history/undo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'route-tidy-undo-1',
      expected_revision: tidied.document.revision,
    }),
  });
  assert.equal(undoResponse.status, 200);
  const undone = await undoResponse.json();
  assert.deepEqual(
    undone.document.nodes.map((node) => node.position),
    before.document.nodes.map((node) => node.position),
  );
  assert.equal(undone.history.redo_available, true);

  const loaded = await (await fetch(`${base}/api/canvases/default`)).json();
  assert.equal(loaded.history.redo_available, true);
});

test('Canvas compile endpoint revision-binds and stores an executable package idempotently', async (t) => {
  const { base, store } = await fixture(t);
  let document = store.get('default').document;
  for (const [requestId, node] of [
    ['compile-agent', {
      id: 'agent-zelda', type: 'agent', position: { x: 0, y: 0 },
      data: { agent_id: 'zelda', title: 'Zelda', custom_instructions: 'Write carefully.' },
    }],
    ['compile-task', {
      id: 'write', type: 'task', position: { x: 200, y: 0 },
      data: { agent_id: 'zelda', title: 'Write', text: 'Write one safe line.' },
    }],
  ]) {
    document = store.apply('default', {
      request_id: requestId,
      expected_revision: document.revision,
      command: { type: 'create_node', payload: { node } },
    }).document;
  }
  const stale = await fetch(`${base}/api/canvases/default/compile`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expected_revision: document.revision - 1 }),
  });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error_code, 'canvas_revision_conflict');

  const request = () => fetch(`${base}/api/canvases/default/compile`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expected_revision: document.revision }),
  });
  const created = await request();
  assert.equal(created.status, 201);
  const first = await created.json();
  assert.match(first.package_sha256, /^[a-f0-9]{64}$/);
  assert.equal(first.manifest.canvas_revision, document.revision);
  const repeated = await request();
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).package_sha256, first.package_sha256);
});

test('generic Canvas commands cannot forge approval runtime state', async (t) => {
  const { base, document } = await fixture(t);
  const response = await fetch(`${base}/api/canvases/default/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'forged-agent-approval',
      expected_revision: document.revision,
      command: {
        type: 'record_approval_decision',
        payload: {
          node_id: 'anything',
          principal: {
            principal_type: 'agent',
            principal_id: 'security',
          },
          outcome: 'approve',
        },
      },
    }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error_code, 'canvas_approval_route_required');
});

test('Canvas reads project the current generated preview without mutating its stored snapshot', async (t) => {
  const { artefactStore, base, store } = await fixture(t);
  const artefact = artefactStore.create({
    artefact_id: 'artefact:image:canvas-projection',
    type: 'hashi.image',
    title: 'Canvas image',
    preview: {
      schema_version: 1,
      kind: 'image',
      status: 'pending',
      title: 'Canvas image',
      media_type: 'image/png',
    },
  });
  let document = store.get('default').document;
  document = store.apply('default', {
    request_id: 'seed-preview-artefact',
    expected_revision: document.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'preview-artefact',
          type: 'artefact',
          position: { x: 200, y: 100 },
          data: {
            title: artefact.title,
            artefact_id: artefact.artefact_id,
            artefact_revision: artefact.revision,
            artefact_type: artefact.type,
            provider_id: artefact.provider_id,
            access: artefact.access,
            capabilities: artefact.capabilities,
            preview: artefact.preview,
            preview_text: '',
          },
        },
      },
    },
  }).document;
  artefactStore.update(artefact.artefact_id, {
    expected_revision: artefact.revision,
    actor: 'test-preview-service',
    preview: {
      ...artefact.preview,
      status: 'ready',
      thumbnail_ref: `asset:${'b'.repeat(64)}`,
      width: 640,
      height: 360,
    },
  });

  const response = await fetch(`${base}/api/canvases/default`);
  assert.equal(response.status, 200);
  const body = await response.json();
  const projected = body.document.nodes.find((node) => node.id === 'preview-artefact');
  assert.equal(projected.data.artefact_revision, 1);
  assert.equal(projected.data.preview.status, 'ready');
  assert.equal(projected.data.preview.thumbnail_ref, `asset:${'b'.repeat(64)}`);

  const persisted = store.get('default').document.nodes.find(
    (node) => node.id === 'preview-artefact',
  );
  assert.equal(persisted.data.artefact_revision, 0);
  assert.equal(persisted.data.preview.status, 'pending');
});

test('Canvas delivery serializes the selected subgraph only and is idempotent', async (t) => {
  const {
    base,
    document: seededDocument,
    outbound,
    store,
  } = await fixture(t);
  let document = store.apply('default', {
    request_id: 'seed-selected-target',
    expected_revision: seededDocument.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'selected-target',
          type: 'note',
          position: { x: 200, y: 0 },
          data: { title: 'Selected target', text: 'Second visible context' },
        },
      },
    },
  }).document;
  document = store.apply('default', {
    request_id: 'seed-selected-edge',
    expected_revision: document.revision,
    command: {
      type: 'create_edge',
      payload: {
        edge: {
          id: 'selected-edge',
          source: 'selected',
          target: 'selected-target',
          relation: 'derived_from',
        },
      },
    },
  }).document;
  document = store.apply('default', {
    request_id: 'seed-private-edge',
    expected_revision: document.revision,
    command: {
      type: 'create_edge',
      payload: {
        edge: {
          id: 'private-edge',
          source: 'selected',
          target: 'private',
          relation: 'depends_on',
        },
      },
    },
  }).document;
  const request = {
    request_id: 'delivery-1',
    expected_revision: document.revision,
    agent_id: 'zelda',
    node_ids: ['selected', 'selected-target'],
    instruction: 'Review this note.',
  };
  const first = await fetch(`${base}/api/canvases/default/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.access_grant.principal_id, 'zelda');
  assert.equal(firstBody.access_grant.scope.kind, 'selection');
  assert.equal(firstBody.access_grant.revoked_at, null);
  assert.equal(outbound.length, 1);
  assert.equal(outbound[0].idempotencyKey, 'delivery-1');
  assert.equal(outbound[0].sourceMessageId, 'canvas-delivery:default:delivery-1');
  assert.equal(Number.isNaN(Date.parse(outbound[0].originatedAt)), false);
  assert.match(outbound[0].text, /Visible context/);
  assert.match(outbound[0].text, /Second visible context/);
  assert.match(
    outbound[0].text,
    /"source":"selected","relation":"derived_from","target":"selected-target"/,
  );
  assert.doesNotMatch(outbound[0].text, /Must not leave/);
  assert.doesNotMatch(
    outbound[0].text,
    /"source":"selected","relation":"depends_on","target":"private"/,
  );

  const repeated = await fetch(`${base}/api/canvases/default/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).idempotent, true);
  assert.equal(outbound.length, 1);

  const referenceOnly = await fetch(`${base}/api/canvases/default/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...request,
      request_id: 'delivery-reference',
      items: [{ node_id: 'selected', mode: 'reference' }],
      node_ids: undefined,
    }),
  });
  assert.equal(referenceOnly.status, 200);
  assert.equal(outbound.length, 2);
  assert.match(outbound[1].text, /Mode: reference/);
  assert.match(outbound[1].text, /Canvas node reference: selected/);
  assert.doesNotMatch(outbound[1].text, /Visible context/);
});

test('Canvas delivery timeout becomes unknown and is never repeated', async (t) => {
  let attempts = 0;
  const { accessGrants, base, document } = await fixture(t, {
    deliveryTimeoutMs: 10,
    deliverSessionMessage: async () => {
      attempts += 1;
      return new Promise(() => {});
    },
  });
  const request = {
    request_id: 'delivery-timeout',
    expected_revision: document.revision,
    agent_id: 'zelda',
    node_ids: ['selected'],
  };
  const first = await fetch(`${base}/api/canvases/default/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  assert.equal(first.status, 502);
  assert.equal((await first.json()).delivery.status, 'unknown');
  assert.equal(accessGrants.list({ canvas_id: 'default' })[0].revoked_at, null);
  assert.equal(attempts, 1);

  const repeated = await fetch(`${base}/api/canvases/default/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  assert.equal(repeated.status, 409);
  assert.equal((await repeated.json()).delivery.status, 'unknown');
  assert.equal(attempts, 1);
});

test('Canvas delivery revokes destination access after a definitive rejection', async (t) => {
  const { accessGrants, base, document } = await fixture(t, {
    deliverSessionMessage: async () => ({ ok: false, status: 503 }),
  });
  const response = await fetch(`${base}/api/canvases/default/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'delivery-rejected',
      expected_revision: document.revision,
      agent_id: 'zelda',
      node_ids: ['selected'],
    }),
  });
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.delivery.status, 'failed');
  assert.ok(body.access_grant.revoked_at);
  assert.ok(accessGrants.list({ canvas_id: 'default' })[0].revoked_at);
});

test('Canvas API creates a validated recovery copy without logging its title', async (t) => {
  const { base, debugRecords, document } = await fixture(t);
  const response = await fetch(`${base}/api/canvases/default/copies`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ document, title: 'Recovery copy' }),
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.document.title, 'Recovery copy');
  assert.notEqual(body.document.id, 'default');
  assert.ok(debugRecords.some((entry) => entry.event === 'canvas.copy.created'));
  assert.doesNotMatch(JSON.stringify(debugRecords), /Recovery copy/);
});

test('Canvas portable export returns sanitized public JSON without revision', async (t) => {
  const { base, debugRecords, store } = await fixture(t);
  store.apply('default', {
    request_id: 'seed-export-note',
    expected_revision: store.get('default').document.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'export-note',
          type: 'note',
          position: { x: 1, y: 2 },
          data: { title: 'Export me', text: 'portable body' },
        },
      },
    },
  });

  const response = await fetch(`${base}/api/canvases/default/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'public_json' }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.format, 'public_json');
  assert.equal(body.portable.format, 'hashi-canvas');
  assert.equal(body.portable.revision, undefined);
  assert.equal(body.portable.deliveries, undefined);
  assert.ok(body.filename.endsWith('.hashi-canvas.json'));
  assert.ok(body.portable.nodes.some((node) => node.id === 'export-note'));
  assert.ok(debugRecords.some((entry) => entry.event === 'canvas.portable.exported'));
});

test('Canvas portable import creates a new canvas and marks missing artefacts', async (t) => {
  const { base, debugRecords } = await fixture(t);
  const portable = {
    format: 'hashi-canvas',
    format_version: 1,
    schema_version: 2,
    id: 'imported-source',
    title: 'Imported board',
    created_at: '2026-07-25T00:00:00Z',
    updated_at: '2026-07-25T00:00:00Z',
    exported_at: '2026-07-25T01:00:00Z',
    app: { product: 'hashi-workbench', min_reader_version: '0.1.0' },
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [{
      id: 'missing-artefact',
      type: 'artefact',
      position: { x: 0, y: 0 },
      data: {
        title: 'Missing memo',
        artefact_id: 'artefact:wordo:does-not-exist',
        access: 'edit',
        capabilities: ['read', 'edit'],
      },
    }],
    edges: [],
  };

  const response = await fetch(`${base}/api/canvases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ portable }),
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.notEqual(body.document.id, 'default');
  assert.equal(body.document.title, 'Imported board');
  assert.equal(body.document.nodes[0].data.resource_missing, true);
  assert.equal(body.warnings.length, 1);
  assert.equal(body.warnings[0].kind, 'artefact_unavailable');
  assert.ok(debugRecords.some((entry) => entry.event === 'canvas.portable.imported'));
});

test('Canvas protected export returns .hashicanvas envelope and one-time recovery key', async (t) => {
  const { base, debugRecords } = await fixture(t);
  const response = await fetch(`${base}/api/canvases/default/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'protected', recovery_hint: 'desk-drawer' }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.format, 'protected');
  assert.equal(body.protected.magic, 'HASHICANVAS');
  assert.equal(body.protected.format, 'hashi-canvas-protected');
  assert.ok(body.filename.endsWith('.hashicanvas'));
  assert.equal(body.recovery_key_issued, true);
  assert.ok(String(body.recovery_key).length >= 16);
  assert.doesNotMatch(JSON.stringify(debugRecords), new RegExp(body.recovery_key));

  const imported = await fetch(`${base}/api/canvases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      portable: body.protected,
      mode: 'create',
      title: 'From protected',
    }),
  });
  assert.equal(imported.status, 201);
  const importedBody = await imported.json();
  assert.equal(importedBody.protected, true);
  assert.equal(importedBody.unlocked_by, 'device');
  assert.equal(importedBody.document.title, 'From protected');
});

test('Canvas protected import requires recovery key on foreign device', async (t) => {
  const { base } = await fixture(t);
  const exported = await (await fetch(`${base}/api/canvases/default/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'protected' }),
  })).json();

  // Strip device wrap to force recovery path.
  const foreign = {
    ...exported.protected,
    crypto: {
      ...exported.protected.crypto,
      wraps: exported.protected.crypto.wraps.filter((wrap) => wrap.kind === 'recovery'),
    },
  };
  const denied = await fetch(`${base}/api/canvases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ portable: foreign, preview: true }),
  });
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).error_code, 'canvas_recovery_key_required');

  const ok = await fetch(`${base}/api/canvases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      portable: foreign,
      preview: true,
      recovery_key: exported.recovery_key,
    }),
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.protected, true);
  assert.equal(body.unlocked_by, 'recovery');
});

test('Canvas portable import preview validates without writing', async (t) => {
  const { base, store } = await fixture(t);
  const before = store.list().length;
  const portable = {
    format: 'hashi-canvas',
    format_version: 1,
    schema_version: 2,
    id: 'preview-source',
    title: 'Preview board',
    created_at: '2026-07-25T00:00:00Z',
    updated_at: '2026-07-25T00:00:00Z',
    exported_at: '2026-07-25T01:00:00Z',
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [{
      id: 'note-preview',
      type: 'note',
      position: { x: 0, y: 0 },
      data: { title: 'Hello', text: 'Preview only' },
    }],
    edges: [],
  };
  const response = await fetch(`${base}/api/canvases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ portable, preview: true }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.preview, true);
  assert.equal(body.summary.title, 'Preview board');
  assert.equal(body.summary.node_count, 1);
  assert.equal(store.list().length, before);
});

test('Canvas portable import replace uses revision lock and clears deliveries', async (t) => {
  const calls = [];
  let available = false;
  const harness = await fixture(t, {
    deleteHalRules: async (canvasId, nodes) => {
      const ruleId = nodes[0].data.hal_rule_id;
      calls.push({ canvasId, ruleId });
      if (!available) throw Object.assign(new Error('hal_hashi_unavailable'), { status: 503 });
    },
  });
  const { base, store } = harness;
  await seedHalNode(harness);
  const current = store.get('default').document;
  const portable = {
    format: 'hashi-canvas',
    format_version: 1,
    schema_version: 2,
    id: 'replace-source',
    title: 'Replaced board',
    created_at: '2026-07-25T00:00:00Z',
    updated_at: '2026-07-25T00:00:00Z',
    exported_at: '2026-07-25T01:00:00Z',
    viewport: { x: 1, y: 2, zoom: 1.2 },
    nodes: [{
      id: 'halnode',
      type: 'hal',
      position: { x: 5, y: 6 },
      data: {
        title: 'Replaced', text: 'New script', hal_rule_id: 'hl-1', hal_instance_id: 'HASHI5',
      },
    }],
    edges: [],
  };

  const conflict = await fetch(`${base}/api/canvases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      portable,
      mode: 'replace',
      target_canvas_id: 'default',
      expected_revision: current.revision - 1,
    }),
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error_code, 'canvas_revision_conflict');

  assert.deepEqual(calls, []);
  const replace = () => fetch(`${base}/api/canvases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      portable,
      mode: 'replace',
      target_canvas_id: 'default',
      expected_revision: current.revision,
      title: 'Replaced board',
    }),
  });
  const failed = await replace();
  assert.equal(failed.status, 503);
  assert.deepEqual(store.get('default').document, current);
  available = true;
  const response = await replace();
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ canvasId: 'default', ruleId: 'hl-1' }, { canvasId: 'default', ruleId: 'hl-1' }]);
  const body = await response.json();
  assert.equal(body.mode, 'replace');
  assert.equal(body.document.id, 'default');
  assert.equal(body.document.title, 'Replaced board');
  assert.equal(body.document.revision, current.revision + 1);
  assert.equal(body.document.nodes[0].id, 'halnode');
  assert.equal(body.document.nodes[0].data.text, 'New script');
  assert.equal(body.document.nodes[0].data.hal_rule_id, undefined);
  assert.equal(body.document.nodes[0].data.hal_instance_id, undefined);
  assert.equal(store.get('default').document.nodes.length, 1);
});

test('Canvas portable import create reports title conflicts', async (t) => {
  const { base, store } = await fixture(t);
  store.create({ id: 'canvas-twin', title: 'Canvas' });
  const portable = {
    format: 'hashi-canvas',
    format_version: 1,
    schema_version: 2,
    id: 'title-source',
    title: 'Canvas',
    created_at: '2026-07-25T00:00:00Z',
    updated_at: '2026-07-25T00:00:00Z',
    exported_at: '2026-07-25T01:00:00Z',
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
  };
  const response = await fetch(`${base}/api/canvases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ portable, mode: 'create' }),
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.ok(body.title_conflicts.length >= 2);
  assert.ok(body.title_conflicts.every((item) => item.title === 'Canvas'));
});

test('Canvas enterprise enroll unlocks protected files across device stores', async (t) => {
  const { base } = await fixture(t);
  const enroll = await fetch(`${base}/api/canvases/enterprise/enroll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      org_id: 'acme-lab',
      enterprise_secret: 'enterprise-secret-123456',
      admin_label: 'founder',
    }),
  });
  assert.equal(enroll.status, 201);
  assert.equal((await enroll.json()).enterprise.org_id, 'acme-lab');

  const exported = await (await fetch(`${base}/api/canvases/default/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'protected' }),
  })).json();
  assert.equal(exported.has_enterprise_wrap, true);
  assert.ok(exported.protected.crypto.wraps.some((wrap) => wrap.kind === 'enterprise'));

  // Strip device wrap; enterprise alone should unlock on enrolled machine.
  const enterpriseOnly = {
    ...exported.protected,
    crypto: {
      ...exported.protected.crypto,
      wraps: exported.protected.crypto.wraps.filter((wrap) => wrap.kind !== 'device'),
    },
  };
  const preview = await fetch(`${base}/api/canvases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ portable: enterpriseOnly, preview: true }),
  });
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).unlocked_by, 'enterprise');
});

test('Canvas protected rewrap bind_device and transfer_package write content-free audit', async (t) => {
  const { base } = await fixture(t);
  await fetch(`${base}/api/canvases/enterprise/enroll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      org_id: 'acme-lab',
      enterprise_secret: 'enterprise-secret-123456',
    }),
  });
  const exported = await (await fetch(`${base}/api/canvases/default/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'protected' }),
  })).json();

  const transfer = await fetch(`${base}/api/canvases/protected/rewrap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protected: exported.protected,
      action: 'transfer_package',
      admin_approval: 'approve-transfer-01',
    }),
  });
  assert.equal(transfer.status, 200);
  const transferBody = await transfer.json();
  assert.equal(transferBody.action, 'transfer_package');
  assert.ok(!transferBody.wrap_kinds.includes('device'));
  assert.ok(transferBody.wrap_kinds.includes('enterprise'));
  assert.ok(transferBody.wrap_kinds.includes('recovery'));

  const bound = await fetch(`${base}/api/canvases/protected/rewrap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protected: transferBody.protected,
      action: 'bind_device',
    }),
  });
  assert.equal(bound.status, 200);
  const boundBody = await bound.json();
  assert.ok(boundBody.wrap_kinds.includes('device'));

  const audit = await (await fetch(`${base}/api/canvases/security-audit?limit=10`)).json();
  assert.ok(audit.events.some((event) => event.event === 'canvas.protected.rewrap'));
  assert.doesNotMatch(JSON.stringify(audit.events), /enterprise-secret/);
  assert.doesNotMatch(JSON.stringify(audit.events), new RegExp(exported.recovery_key));
});

test('Canvas transfer_package rejects missing admin approval', async (t) => {
  const { base } = await fixture(t);
  const exported = await (await fetch(`${base}/api/canvases/default/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'protected' }),
  })).json();
  const denied = await fetch(`${base}/api/canvases/protected/rewrap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protected: exported.protected,
      action: 'transfer_package',
    }),
  });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error_code, 'canvas_transfer_approval_required');
});

test('Approval Gate dispatches authenticated agents, waits for human, and hard-blocks downstream delivery', async (t) => {
  const transcripts = new Map();
  const {
    base,
    outbound,
    store,
  } = await fixture(t, {
    readAgentMessages: (agentId) => transcripts.get(agentId) || [],
  });
  let document = store.get('default').document;
  document = store.apply('default', {
    request_id: 'seed-approval-gate',
    expected_revision: document.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'release-approval',
          type: 'approval',
          position: { x: 240, y: 0 },
          data: {
            title: 'Release approval',
            approval_question: 'May the release continue?',
            requester_agent_id: 'zelda',
            approval_policy: defaultApprovalPolicy('agent_then_human', {
              agentId: 'security',
            }),
          },
        },
      },
    },
  }).document;
  document = store.apply('default', {
    request_id: 'seed-approved-work',
    expected_revision: document.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'release-work',
          type: 'note',
          position: { x: 480, y: 0 },
          data: { title: 'Release', text: 'Execute the approved release.' },
        },
      },
    },
  }).document;
  document = store.apply('default', {
    request_id: 'seed-evidence-edge',
    expected_revision: document.revision,
    command: {
      type: 'create_edge',
      payload: {
        edge: {
          id: 'approval-evidence',
          source: 'selected',
          target: 'release-approval',
          relation: 'related',
        },
      },
    },
  }).document;
  document = store.apply('default', {
    request_id: 'seed-approval-edge',
    expected_revision: document.revision,
    command: {
      type: 'create_edge',
      payload: {
        edge: {
          id: 'approval-dependency',
          source: 'release-work',
          target: 'release-approval',
          relation: 'depends_on',
        },
      },
    },
  }).document;

  const blocked = await fetch(`${base}/api/canvases/default/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'blocked-before-approval',
      expected_revision: document.revision,
      agent_id: 'zelda',
      node_ids: ['release-work'],
    }),
  });
  assert.equal(blocked.status, 409);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.error_code, 'canvas_approval_required');
  assert.deepEqual(blockedBody.approval_node_ids, ['release-approval']);

  const requesterDispatch = await fetch(
    `${base}/api/canvases/default/approvals/release-approval/requester/dispatch`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_revision: document.revision }),
    },
  );
  assert.equal(requesterDispatch.status, 202);
  let body = await requesterDispatch.json();
  document = body.document;
  assert.equal(
    document.nodes.find((node) => node.id === 'release-approval')
      .data.approval_requester_dispatch.status,
    'accepted',
  );
  assert.equal(outbound[0].agent, 'zelda');
  assert.equal(outbound[0].privateContent, true);
  assert.equal(outbound[0].deliverToTelegram, false);
  assert.equal(outbound[0].idempotencyKey, 'workbench:approval:default:release-approval:requester');
  assert.match(outbound[0].text, /\[HASHI APPROVAL REQUESTER TASK v1\]/);

  let gate = document.nodes.find((node) => node.id === 'release-approval');
  transcripts.set('zelda', [{
    role: 'assistant',
    timestamp: '2999-01-01T00:00:00.000Z',
    message_ref: 'transcript:zelda-request',
    content: [
      '[HASHI APPROVAL REQUEST v1]',
      JSON.stringify({
        gate_id: gate.id,
        configuration_hash: approvalConfigurationHash(gate),
        summary: 'The release candidate passed its checks.',
        proposed_action: 'Deploy the release candidate.',
        risk_summary: 'Deployment can affect active users.',
        evidence_node_ids: ['selected'],
      }),
      '[/HASHI APPROVAL REQUEST]',
    ].join('\n'),
  }]);
  const requestSync = await fetch(
    `${base}/api/canvases/default/approvals/release-approval/sync`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_revision: document.revision }),
    },
  );
  assert.equal(requestSync.status, 200);
  body = await requestSync.json();
  assert.equal(body.changed, true);
  document = body.document;
  gate = document.nodes.find((node) => node.id === 'release-approval');
  assert.equal(gate.data.approval_request.requested_by.principal_id, 'zelda');
  assert.equal(evaluateApproval(gate.data).status, 'waiting');
  assert.equal(evaluateApproval(gate.data).next_slots[0].principal_id, 'security');

  const approverDispatch = await fetch(
    `${base}/api/canvases/default/approvals/release-approval/approvers/independent-reviewer/dispatch`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_revision: document.revision }),
    },
  );
  assert.equal(approverDispatch.status, 202);
  body = await approverDispatch.json();
  document = body.document;
  gate = document.nodes.find((node) => node.id === 'release-approval');
  assert.equal(gate.data.approval_dispatches[0].status, 'accepted');
  assert.equal(outbound[1].agent, 'security');
  assert.match(outbound[1].text, /\[HASHI INDEPENDENT APPROVAL REVIEW v1\]/);

  const request = gate.data.approval_request;
  transcripts.set('security', [{
    role: 'assistant',
    timestamp: '2999-01-01T00:01:00.000Z',
    message_ref: 'transcript:security-decision',
    content: [
      '[HASHI APPROVAL DECISION v1]',
      JSON.stringify({
        gate_id: gate.id,
        approver_slot_id: 'independent-reviewer',
        request_revision: request.revision,
        proposal_hash: request.proposal_hash,
        outcome: 'approve',
        rationale: 'Security review passed.',
        confidence: 0.94,
        findings: [],
        evidence_node_ids: ['selected'],
      }),
      '[/HASHI APPROVAL DECISION]',
    ].join('\n'),
  }]);
  const decisionSync = await fetch(
    `${base}/api/canvases/default/approvals/release-approval/sync`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_revision: document.revision }),
    },
  );
  assert.equal(decisionSync.status, 200);
  body = await decisionSync.json();
  document = body.document;
  gate = document.nodes.find((node) => node.id === 'release-approval');
  assert.equal(gate.data.approval_decisions[0].principal.principal_id, 'security');
  assert.equal(evaluateApproval(gate.data).status, 'waiting');
  assert.equal(evaluateApproval(gate.data).next_slots[0].principal_type, 'human');

  const unconfirmedDecision = await fetch(
    `${base}/api/canvases/default/approvals/release-approval/decision`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expected_revision: document.revision,
        outcome: 'approve',
        rationale: 'This must not be enough without an explicit yes.',
      }),
    },
  );
  assert.equal(unconfirmedDecision.status, 400);
  assert.equal(
    (await unconfirmedDecision.json()).error_code,
    'canvas_approval_confirmation_required',
  );

  const humanDecision = await fetch(
    `${base}/api/canvases/default/approvals/release-approval/decision`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expected_revision: document.revision,
        outcome: 'approve',
        rationale: 'Owner approval granted.',
        confirmed: true,
      }),
    },
  );
  assert.equal(humanDecision.status, 200);
  body = await humanDecision.json();
  document = body.document;
  gate = document.nodes.find((node) => node.id === 'release-approval');
  assert.equal(evaluateApproval(gate.data).status, 'approved');

  const delivered = await fetch(`${base}/api/canvases/default/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'allowed-after-approval',
      expected_revision: document.revision,
      agent_id: 'zelda',
      node_ids: ['release-work'],
    }),
  });
  assert.equal(delivered.status, 200);
  assert.equal(outbound.at(-1).agent, 'zelda');
});

test('a definitively failed approval dispatch is visible and can be retried safely', async (t) => {
  let attempts = 0;
  const { base, store } = await fixture(t, {
    deliverSessionMessage: async () => {
      attempts += 1;
      return { ok: attempts > 1, status: attempts > 1 ? 202 : 422 };
    },
  });
  let document = store.get('default').document;
  document = store.apply('default', {
    request_id: 'seed-retry-gate',
    expected_revision: document.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'retry-gate',
          type: 'approval',
          position: { x: 0, y: 0 },
          data: {
            approval_question: 'Proceed?',
            requester_agent_id: 'zelda',
          },
        },
      },
    },
  }).document;

  const failed = await fetch(
    `${base}/api/canvases/default/approvals/retry-gate/requester/dispatch`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_revision: document.revision }),
    },
  );
  assert.equal(failed.status, 502);
  let body = await failed.json();
  assert.equal(body.error_code, 'canvas_approval_dispatch_failed');
  document = body.document;
  assert.equal(
    document.nodes.find((node) => node.id === 'retry-gate')
      .data.approval_requester_dispatch.status,
    'failed',
  );

  const retried = await fetch(
    `${base}/api/canvases/default/approvals/retry-gate/requester/dispatch`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_revision: document.revision }),
    },
  );
  assert.equal(retried.status, 202);
  body = await retried.json();
  assert.equal(
    body.document.nodes.find((node) => node.id === 'retry-gate')
      .data.approval_requester_dispatch.status,
    'accepted',
  );
  assert.equal(attempts, 2);
});

test('an ambiguous approval dispatch is recorded once and never auto-retried', async (t) => {
  let attempts = 0;
  const { base, store } = await fixture(t, {
    deliveryTimeoutMs: 15,
    deliverSessionMessage: async () => {
      attempts += 1;
      return new Promise(() => {});
    },
  });
  let document = store.get('default').document;
  document = store.apply('default', {
    request_id: 'seed-unknown-gate',
    expected_revision: document.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'unknown-gate',
          type: 'approval',
          position: { x: 0, y: 0 },
          data: {
            approval_question: 'Proceed?',
            requester_agent_id: 'zelda',
          },
        },
      },
    },
  }).document;

  const unknown = await fetch(
    `${base}/api/canvases/default/approvals/unknown-gate/requester/dispatch`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_revision: document.revision }),
    },
  );
  assert.equal(unknown.status, 502);
  let body = await unknown.json();
  assert.equal(body.error_code, 'canvas_approval_dispatch_unknown');
  document = body.document;
  const firstDispatch = document.nodes.find((node) => node.id === 'unknown-gate')
    .data.approval_requester_dispatch;
  assert.equal(firstDispatch.status, 'unknown');
  assert.equal(attempts, 1);

  const repeated = await fetch(
    `${base}/api/canvases/default/approvals/unknown-gate/requester/dispatch`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_revision: document.revision }),
    },
  );
  assert.equal(repeated.status, 200);
  body = await repeated.json();
  assert.equal(body.idempotent, true);
  assert.equal(
    body.document.nodes.find((node) => node.id === 'unknown-gate')
      .data.approval_requester_dispatch.dispatched_at,
    firstDispatch.dispatched_at,
  );
  assert.equal(attempts, 1);
});


async function seedHalNode(harness, id = 'halnode', ruleId = 'hl-1') {
  const document = harness.store.get('default').document;
  harness.store.apply('default', {
    request_id: `seed-${id}`,
    expected_revision: document.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id,
          type: 'hal',
          position: { x: 40, y: 40 },
          data: {
            title: 'HAL automation',
            text: 'if @a #turn_finish then @b $prompt "go".',
            ...(ruleId ? { hal_rule_id: ruleId } : {}),
            hal_instance_id: 'HASHI5',
          },
        },
      },
    },
  });
}

test('deleting a HAL node deletes its rule before the node disappears', async (t) => {
  const calls = [];
  const harness = await fixture(t, {
    deleteHalRules: async (canvasId, nodes) => { calls.push({ canvasId, nodes }); },
  });
  await seedHalNode(harness);
  const revision = harness.store.get('default').document.revision;
  const response = await fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'delete-hal-node',
      expected_revision: revision,
      command: { type: 'delete_nodes', payload: { node_ids: ['halnode'] } },
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].canvasId, 'default');
  assert.equal(calls[0].nodes[0].data.hal_rule_id, 'hl-1');
  assert.equal(calls[0].nodes[0].data.hal_instance_id, 'HASHI5');
  assert.equal(harness.store.get('default').document.nodes.some((n) => n.id === 'halnode'), false);
});

test('a stale revision is rejected before any HAL rule is deleted', async (t) => {
  const calls = [];
  const harness = await fixture(t, {
    deleteHalRules: async (canvasId, nodes) => { calls.push({ canvasId, nodes }); },
  });
  await seedHalNode(harness);
  const revision = harness.store.get('default').document.revision;
  const response = await fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'delete-hal-node-stale',
      expected_revision: revision - 1,
      command: { type: 'delete_nodes', payload: { node_ids: ['halnode'] } },
    }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'canvas_revision_conflict');
  assert.equal(calls.length, 0, 'a refused command must not touch HAL');
  assert.equal(harness.store.get('default').document.nodes.some((n) => n.id === 'halnode'), true);
});

test('an idempotent replay does not delete the rule a second time', async (t) => {
  const calls = [];
  const harness = await fixture(t, {
    deleteHalRules: async (canvasId, nodes) => { calls.push({ canvasId, nodes }); },
  });
  await seedHalNode(harness);
  const revision = harness.store.get('default').document.revision;
  const body = JSON.stringify({
    request_id: 'delete-hal-node-replay',
    expected_revision: revision,
    command: { type: 'delete_nodes', payload: { node_ids: ['halnode'] } },
  });
  const first = await fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  });
  assert.equal(first.status, 200);
  assert.equal(calls.length, 1);
  const replay = await fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).idempotent, true);
  assert.equal(calls.length, 1, 'the replay must not call HAL again');
});

test('a competing edit cannot slip in while the HAL cascade is in flight', async (t) => {
  // Reproduction of review round 3: preflight passes, the HAL deletion is
  // still pending, a second window commits, and the doomed request comes back
  // 409 with its rules already gone and no retry that can ever succeed.
  let releaseHal;
  const halGate = new Promise((resolve) => { releaseHal = resolve; });
  let halStarted;
  const halStartedPromise = new Promise((resolve) => { halStarted = resolve; });
  const calls = [];
  const harness = await fixture(t, {
    deleteHalRules: async (canvasId, nodes) => {
      calls.push({ canvasId, nodes });
      halStarted();
      await halGate;
    },
  });
  await seedHalNode(harness);
  const revision = harness.store.get('default').document.revision;

  const deletionBody = JSON.stringify({
    request_id: 'delete-during-hal',
    expected_revision: revision,
    command: { type: 'delete_nodes', payload: { node_ids: ['halnode'] } },
  });
  const deletion = fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: deletionBody,
  });
  await halStartedPromise; // preflight passed and the lease is held from here

  // Second window: a perfectly valid edit of the same Canvas.
  const competing = await fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'competing-edit',
      expected_revision: revision,
      command: {
        type: 'create_node',
        payload: {
          node: {
            id: 'rival',
            type: 'note',
            position: { x: 200, y: 0 },
            data: { title: 'Rival edit' },
          },
        },
      },
    }),
  });
  // Release the HAL gate before asserting so a regression fails fast instead
  // of leaving the doomed request pending forever.
  try {
    assert.equal(competing.status, 409, 'the competing edit must not commit');
    const competingBody = await competing.json();
    assert.equal(competingBody.error_code, 'canvas_write_in_progress');
    assert.equal(competingBody.retry_safe, true);
  } finally {
    releaseHal();
  }
  const response = await deletion;
  assert.equal(response.status, 200, 'the cascade must land once the lease is free');
  const body = await response.json();
  assert.equal(calls.length, 1);
  assert.equal(body.document.nodes.some((node) => node.id === 'halnode'), false);
  assert.equal(body.document.nodes.some((node) => node.id === 'rival'), false);
  assert.equal(body.document.revision, revision + 1);

  // The original request replays as an idempotent success, not a conflict.
  const replay = await fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: deletionBody,
  });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).idempotent, true);
  assert.equal(calls.length, 1, 'the replay must not delete the rule again');

  // The competing window can now retry against the revision it can see.
  const retried = await fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'competing-edit',
      expected_revision: revision + 1,
      command: {
        type: 'create_node',
        payload: {
          node: {
            id: 'rival',
            type: 'note',
            position: { x: 200, y: 0 },
            data: { title: 'Rival edit' },
          },
        },
      },
    }),
  });
  assert.equal(retried.status, 200);
});

test('clearing the Canvas deletes the rules of every HAL node', async (t) => {
  const calls = [];
  const harness = await fixture(t, {
    deleteHalRules: async (canvasId, nodes) => { calls.push({ canvasId, nodes }); },
  });
  await seedHalNode(harness);
  const revision = harness.store.get('default').document.revision;
  const response = await fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'clear-hal-node',
      expected_revision: revision,
      command: { type: 'clear_canvas', payload: {} },
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].nodes.length, 1);
  assert.equal(calls[0].nodes[0].data.hal_rule_id, 'hl-1');
  assert.deepEqual(harness.store.get('default').document.nodes, []);
});

test('a failed HAL rule deletion refuses to delete the node', async (t) => {
  const harness = await fixture(t, {
    deleteHalRules: async () => {
      const error = new Error('hal_store_error');
      error.status = 502;
      throw error;
    },
  });
  await seedHalNode(harness);
  const revision = harness.store.get('default').document.revision;
  const response = await fetch(`${harness.base}/api/canvases/default/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: 'delete-hal-node-fail',
      expected_revision: revision,
      command: { type: 'delete_nodes', payload: { node_ids: ['halnode'] } },
    }),
  });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error_code, 'hal_rule_delete_failed');
  assert.equal(harness.store.get('default').document.nodes.some((n) => n.id === 'halnode'), true);
});


test('undo stops the exact HAL rule and preserves the unbound node', async (t) => {
  const calls = [];
  const harness = await fixture(t, {
    disableHalRule: (canvasId, node) => disableCanvasHalRule({
      gateway: {
        verifiedInstanceId: async () => 'HASHI5',
        request: async (target, { method }) => {
          calls.push({ target, method });
          return { ok: true };
        },
      },
      getActiveConnection: () => 'trusted',
      canvasId, nodeId: node.id,
      ruleId: node.data.hal_rule_id, instanceId: node.data.hal_instance_id,
    }),
  });
  await seedHalNode(harness, 'undo-node', '');
  const bound = harness.store.apply('default', {
    request_id: 'bind-undo-node',
    expected_revision: harness.store.get('default').document.revision,
    command: {
      type: 'update_node',
      payload: {
        node_id: 'undo-node',
        patch: { data: { hal_rule_id: 'hl-undo', hal_instance_id: 'HASHI5' } },
      },
    },
  });
  assert.equal(bound.document.nodes.find((node) => node.id === 'undo-node').data.hal_rule_id, 'hl-undo');
  const result = await fetch(harness.base + '/api/canvases/default/history/undo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request_id: 'unhook', expected_revision: bound.document.revision }),
  });
  assert.equal(result.status, 200);
  assert.deepEqual(calls, [{
    target: '/api/v1/hal/rules/hl-undo/disable?canvas_id=default&node_id=undo-node',
    method: 'POST',
  }]);
  const restored = (await result.json()).document.nodes.find((node) => node.id === 'undo-node');
  assert.ok(restored);
  assert.ok(!restored.data.hal_rule_id);
});

for (const recreated of [false, true]) {
  test('partial HAL removal retries live rules, recreated=' + recreated, async (t) => {
    const rules = new Set(['hl-1', 'hl-2']);
    const calls = [];
    let available = false;
    const gateway = {
      verifiedInstanceId: async () => 'HASHI5',
      request: async (target) => {
        const id = target.split('?')[0].split('/').at(-1);
        calls.push(id);
        if (id === 'hl-2' && !available) return { ok: false, status: 503, text: async () => '{}' };
        return rules.delete(id) ? { ok: true } : { ok: false, status: 404 };
      },
    };
    const harness = await fixture(t, {
      deleteHalRules: async (canvasId, nodes) => {
        for (const node of nodes) {
          await deleteHalRule({
            gateway, getActiveConnection: () => 'trusted', canvasId,
            ruleId: node.data.hal_rule_id, instanceId: node.data.hal_instance_id,
          });
        }
      },
    });
    await seedHalNode(harness);
    await seedHalNode(harness, 'halnode-2', 'hl-2');
    let revision = harness.store.get('default').document.revision;
    const clear = (request_id) => fetch(harness.base + '/api/canvases/default/commands', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_id, expected_revision: revision,
        command: { type: 'clear_canvas', payload: {} },
      }),
    });
    const part = await clear('clear-first-attempt');
    assert.equal(part.status, 503);
    const failure = await part.json();
    assert.deepEqual(failure.hal_deleted_rule_ids, ['hl-1']);
    assert.equal(failure.hal_rules_deleted, 1);
    assert.equal(failure.retry_safe, true);
    const reopened = new CanvasStore({ stateDir: harness.root });
    assert.equal(reopened.get('default').document.nodes.filter((n) => n.type === 'hal').length, 2);
    assert.deepEqual([...rules], ['hl-2']);
    if (recreated) {
      rules.add('hl-1'); // The normal Enable path can recreate the same rule ID.
      revision = reopened.apply('default', {
        request_id: 'rebind-hal',
        expected_revision: revision,
        command: {
          type: 'update_node',
          payload: { node_id: 'halnode', patch: { data: { hal_revision: 2 } } },
        },
      }).document.revision;
    }

    available = true;
    const resumed = await clear('clear-after-reload');
    assert.equal(resumed.status, 200);
    assert.deepEqual((await resumed.json()).document.nodes, []);
    assert.deepEqual(calls, ['hl-1', 'hl-2', 'hl-1', 'hl-2']);
    assert.deepEqual([...rules], []);
  });
}


// --- Canvas connections that are HAL routes --------------------------------

function canvasHalRule(extra = {}) {
  return {
    rule_id: 'hl-1',
    name: 'HAL automation',
    revision: 4,
    enabled: true,
    canvas_id: 'default',
    node_id: 'halnode',
    node_verified: true,
    script: 'if @a #turn_finish then @b $prompt "go".',
    ...extra,
  };
}

async function seedAgentNode(harness, id, agentId) {
  harness.store.apply('default', {
    request_id: `seed-${id}`,
    expected_revision: harness.store.get('default').document.revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id, type: 'agent', position: { x: 240, y: 40 }, data: { agent_id: agentId },
        },
      },
    },
  });
}

function command(harness, body) {
  return fetch(harness.base + '/api/canvases/default/commands', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expected_revision: harness.store.get('default').document.revision, ...body }),
  });
}

test('saving a HAL connection to another Agent moves the rule that dispatches', async (t) => {
  const retargets = [];
  const harness = await fixture(t, {
    listHalRules: async () => [canvasHalRule()],
    retargetHalRule: async (item) => {
      retargets.push(item);
      return { rule_id: item.rule_id, revision: 5, script: '', enabled: true, warning: '' };
    },
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');

  const response = await command(harness, {
    request_id: 'wire-bob',
    command: {
      type: 'create_edge',
      payload: {
        edge: { id: 'route-bob', source: 'halnode', target: 'bob-node', relation: 'sent_to' },
      },
    },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(retargets, [{
    kind: 'retarget',
    edge_id: 'route-bob',
    canvas_id: 'default',
    node_id: 'halnode',
    rule_id: 'hl-1',
    rule_revision: 4,
    from_target: '@b',
    to_agent_id: 'bob',
    instance_id: 'HASHI5',
  }]);
  assert.deepEqual(body.hal_routes, [{
    rule_id: 'hl-1', edge_id: 'route-bob', enabled: true, warning: '',
  }]);
  assert.ok(body.document.edges.some((edge) => edge.id === 'route-bob'));
});

test('a delivery-generated sent_to line never re-points the automation', async (t) => {
  const retargets = [];
  const harness = await fixture(t, {
    listHalRules: async () => [canvasHalRule()],
    retargetHalRule: async (item) => { retargets.push(item); return { enabled: true }; },
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');
  const response = await command(harness, {
    request_id: 'delivery-line',
    command: {
      type: 'create_edge',
      payload: {
        edge: { id: 'delivery', source: 'halnode', target: 'bob-node', relation: 'sent_to' },
        hal_route: false,
      },
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(retargets, []);
});

test('retrying a route edit reads the rule back instead of assuming it runs', async (t) => {
  const retargets = [];
  const harness = await fixture(t, {
    listHalRules: async () => [canvasHalRule({
      enabled: false,
      script: 'if @a #turn_finish then @bob $prompt "go".',
    })],
    retargetHalRule: async (item) => {
      retargets.push(item);
      return {
        rule_id: 'hl-1', revision: 4, enabled: false, changed: false,
      };
    },
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');
  const response = await command(harness, {
    request_id: 'retry-route-stopped',
    command: {
      type: 'create_edge',
      payload: {
        edge: { id: 'route-bob', source: 'halnode', target: 'bob-node', relation: 'sent_to' },
      },
    },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(retargets.map((item) => item.kind), ['verify'], 'the matching destination is checked, not skipped');
  assert.deepEqual(body.hal_routes, [{
    rule_id: 'hl-1', edge_id: 'route-bob', enabled: false, unchanged: true, warning: '',
  }]);
  assert.deepEqual(
    body.hal_route_warnings,
    ['hal_route_still_stopped'],
    'a saved line over a stopped rule says so instead of reading as restored',
  );
});

test('a retry over a rule left stopped says so instead of reading as restored', async (t) => {
  // The reviewer's scenario end to end: the first edit moves the script and
  // cannot re-enable, and the rollback is refused too. The retry then finds the
  // destination already correct — which must not be mistaken for "running".
  let rule = {
    rule_id: 'hl-1',
    name: 'HAL automation',
    revision: 4,
    enabled: true,
    canvas_id: 'default',
    node_id: 'halnode',
    node_verified: true,
    script: 'if @a #turn_finish then @b $prompt "go".',
  };
  let saves = 0;
  const gateway = {
    verifiedInstanceId: async () => 'HASHI5',
    request: async (target, init = {}) => {
      const method = init?.method || 'GET';
      if (target === '/api/v1/hal/rules' && method === 'GET') {
        return {
          ok: true, status: 200, text: async () => JSON.stringify({ ok: true, rules: [{ ...rule }] }),
        };
      }
      if (target === '/api/v1/hal/rules' && method === 'POST') {
        saves += 1;
        if (saves > 1) {
          // The rollback loses the race.
          return {
            ok: false,
            status: 409,
            text: async () => JSON.stringify({ ok: false, error_code: 'hal_rule_revision_conflict' }),
          };
        }
        const sent = JSON.parse(init.body);
        rule = {
          ...rule,
          script: sent.script,
          revision: Number(rule.revision) + 1,
          enabled: Boolean(sent.enabled),
        };
        return {
          ok: true, status: 200, text: async () => JSON.stringify({ ok: true, rule: { ...rule } }),
        };
      }
      if (target.endsWith('/enable')) {
        return {
          ok: false,
          status: 409,
          text: async () => JSON.stringify({ ok: false, error_code: 'hal_canvas_not_active' }),
        };
      }
      return { ok: false, status: 404, text: async () => '{}' };
    },
  };
  const harness = await fixture(t, {
    listHalRules: async () => [{ ...rule }],
    // The same adapter index.js uses, so a snake_case/camelCase drift between
    // the plan and the proxy cannot hide behind a hand-written mapping here.
    retargetHalRule: (item) => retargetCanvasHalRule(canvasHalRetargetRequest(item, {
      gateway,
      getActiveConnection: () => 'conn-1',
    })),
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');
  const edge = { id: 'route-bob', source: 'halnode', target: 'bob-node', relation: 'sent_to' };
  const first = await command(harness, {
    request_id: 'route-first',
    command: { type: 'create_edge', payload: { edge } },
  });
  const firstBody = await first.json();
  assert.equal(first.status, 502, JSON.stringify(firstBody));
  assert.equal(firstBody.error_code, 'hal_route_rewritten_stopped');
  assert.equal(rule.script.includes('@bob'), true);
  assert.equal(rule.enabled, false, 'the failed edit left the rule stopped');

  const retry = await command(harness, {
    request_id: 'route-retry',
    command: { type: 'create_edge', payload: { edge } },
  });
  assert.equal(retry.status, 200);
  const retryBody = await retry.json();
  assert.deepEqual(retryBody.hal_routes, [{
    rule_id: 'hl-1', edge_id: 'route-bob', enabled: false, unchanged: true, warning: '',
  }]);
  assert.deepEqual(retryBody.hal_route_warnings, ['hal_route_still_stopped']);
  assert.equal(rule.enabled, false, 'the retry did not pretend the automation was running');
});

for (const scenario of ['timeout', 'body', 'newer-draft', 'identical-draft', 'legacy', 'unreadable']) {
  test(`a Canvas retarget handles an uncertain gateway save: ${scenario}`, async (t) => {
    let rule = {
      rule_id: 'hl-1',
      name: 'HAL automation',
      revision: 4,
      enabled: true,
      canvas_id: 'default',
      node_id: 'halnode',
      node_verified: true,
      script: 'if @a #turn_finish then @b $prompt "go".',
    };
    const calls = [];
    const connection = { id: 'local', enabled: true, remote_url: 'http://127.0.0.1' };
    const gateway = new HashiGatewayClient({
      registry: { env: {}, get: () => connection, sharedToken: () => 'test-token' },
      fetchImpl: async (url, { method, body }) => {
        const pathname = new URL(url).pathname;
        if (pathname === '/workbench/v1/status') {
          return Response.json({ ok: true, instance: { instance_id: 'HASHI5' } });
        }
        if (pathname.endsWith('/hal/rules') && method === 'GET') {
          if (calls.includes('save') && scenario === 'unreadable') {
            calls.push('read');
            return Response.json({ ok: false }, { status: 503 });
          }
          calls.push('read');
          return Response.json({ ok: true, rules: [rule] });
        }
        if (pathname.endsWith('/hal/rules') && method === 'POST') {
          calls.push('save');
          const sent = JSON.parse(body);
          assert.equal(sent.expected_revision, 4);
          rule = {
            ...rule, script: sent.script, enabled: false, revision: 5, save_id: sent.save_id,
          };
          if (scenario === 'newer-draft') {
            rule = { ...rule, revision: 6, name: 'Saved elsewhere', save_id: null };
          }
          if (scenario === 'identical-draft' || scenario === 'legacy') {
            // Same script, title and revision; a different writer can win the CAS.
            rule.save_id = scenario === 'identical-draft' ? 'other-save' : undefined;
          }
          if (scenario === 'timeout') throw new DOMException('response lost', 'TimeoutError');
          if (scenario === 'newer-draft' || scenario === 'identical-draft') {
            throw new Error('connection lost');
          }
          return new Response(new ReadableStream({
            start(controller) { controller.error(new Error('response body lost')); },
          }));
        }
        if (pathname.endsWith('/enable')) {
          calls.push('enable');
          assert.equal(JSON.parse(body).expected_revision, rule.revision);
          rule = { ...rule, enabled: true };
          return Response.json({ ok: true, rule });
        }
        throw new Error(`unexpected gateway call: ${method} ${pathname}`);
      },
    });
    const harness = await fixture(t, {
      listHalRules: async () => [rule],
      retargetHalRule: (item) => retargetCanvasHalRule(canvasHalRetargetRequest(item, {
        gateway,
        getActiveConnection: () => connection.id,
      })),
    });
    await seedHalNode(harness);
    await seedAgentNode(harness, 'bob-node', 'bob');
    const edge = { id: 'route-bob', source: 'halnode', target: 'bob-node', relation: 'sent_to' };
    const response = await command(harness, {
      request_id: 'uncertain-route',
      command: { type: 'create_edge', payload: { edge } },
    });
    const outcome = await response.json();

    assert.match(rule.script, /@bob/);
    const savedEdge = harness.store.get('default').document.edges.some(({ id }) => id === edge.id);
    if (scenario === 'timeout' || scenario === 'body') {
      assert.equal(response.status, 200, JSON.stringify(outcome));
      assert.equal(rule.enabled, true);
      assert.deepEqual(calls, ['read', 'save', 'read', 'enable']);
      assert.equal(savedEdge, true);
    } else {
      const superseded = scenario === 'newer-draft' || scenario === 'identical-draft';
      assert.equal(outcome.error_code, superseded ? 'hal_route_superseded' : 'hal_route_state_unconfirmed');
      assert.equal(response.status, superseded ? 409 : 502);
      assert.equal(rule.enabled, false);
      if (scenario === 'newer-draft') {
        assert.equal(rule.revision, 6);
        assert.equal(rule.name, 'Saved elsewhere');
      }
      assert.deepEqual(calls, ['read', 'save', 'read']);
      assert.equal(savedEdge, false);
    }
  });
}

test('a connection whose route is already running needs no HAL write', async (t) => {
  const harness = await fixture(t, {
    listHalRules: async () => [canvasHalRule({
      script: 'if @a #turn_finish then @bob $prompt "go".',
    })],
    retargetHalRule: async () => { throw new Error('must not be called'); },
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');
  const response = await command(harness, {
    request_id: 'route-already-live',
    command: {
      type: 'create_edge',
      payload: {
        edge: { id: 'route-bob', source: 'halnode', target: 'bob-node', relation: 'sent_to' },
      },
    },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.hal_routes, undefined);
  assert.equal(body.hal_route_warnings, undefined);
});

test('a rule with several prompt routes cannot be re-pointed by one connection', async (t) => {
  const harness = await fixture(t, {
    listHalRules: async () => [canvasHalRule({
      script: 'if @a #turn_finish then @b $prompt "one"; if @a #turn_error then @c $prompt "two".',
    })],
    retargetHalRule: async () => { throw new Error('must not be called'); },
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');
  const before = harness.store.get('default').document.revision;
  const response = await command(harness, {
    request_id: 'ambiguous-route',
    command: {
      type: 'create_edge',
      payload: { edge: { id: 'x', source: 'halnode', target: 'bob-node', relation: 'sent_to' } },
    },
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'hal_route_ambiguous');
  assert.equal(harness.store.get('default').document.revision, before, 'nothing was written');
});

test('the connection that carries the route cannot simply be removed', async (t) => {
  const harness = await fixture(t, {
    listHalRules: async () => [canvasHalRule({
      script: 'if @a #turn_finish then @bob $prompt "go".',
    })],
    retargetHalRule: async () => { throw new Error('must not be called'); },
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');
  const wired = await command(harness, {
    request_id: 'wire-route',
    command: {
      type: 'create_edge',
      payload: {
        edge: { id: 'route', source: 'halnode', target: 'bob-node', relation: 'sent_to' },
        hal_route: false,
      },
    },
  });
  assert.equal(wired.status, 200);
  const before = harness.store.get('default').document.revision;
  const response = await command(harness, {
    request_id: 'cut-route',
    command: { type: 'delete_edges', payload: { edge_ids: ['route'] } },
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'hal_route_in_use');
  assert.equal(harness.store.get('default').document.revision, before);
});

test('an unreachable HAL refuses route edits but not unrelated ones', async (t) => {
  const harness = await fixture(t, {
    listHalRules: async () => { throw new Error('hal_hashi_unavailable'); },
    retargetHalRule: async () => { throw new Error('must not be called'); },
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');
  const refused = await command(harness, {
    request_id: 'route-offline',
    command: {
      type: 'create_edge',
      payload: { edge: { id: 'r', source: 'halnode', target: 'bob-node', relation: 'sent_to' } },
    },
  });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error_code, 'hal_hashi_unavailable');
  const plain = await command(harness, {
    request_id: 'plain-offline',
    command: {
      type: 'create_edge',
      payload: { edge: { id: 'p', source: 'halnode', target: 'bob-node', relation: 'related' } },
    },
  });
  assert.equal(plain.status, 200, 'a drawing relationship needs no HAL');
});

test('a failed rule save keeps the old route and the old Canvas', async (t) => {
  const harness = await fixture(t, {
    listHalRules: async () => [canvasHalRule()],
    retargetHalRule: async () => {
      const error = new Error('hal_route_ambiguous');
      error.status = 409;
      throw error;
    },
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');
  const before = harness.store.get('default').document.revision;
  const response = await command(harness, {
    request_id: 'route-save-fails',
    command: {
      type: 'create_edge',
      payload: { edge: { id: 'r', source: 'halnode', target: 'bob-node', relation: 'sent_to' } },
    },
  });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error_code, 'hal_route_ambiguous');
  assert.equal(body.retry_safe, true);
  const document = harness.store.get('default').document;
  assert.equal(document.revision, before);
  assert.ok(!document.edges.some((edge) => edge.id === 'r'), 'the refused line was not drawn');
});

test('a route refusal lands before any removed node loses its rule', async (t) => {
  const deleted = [];
  const harness = await fixture(t, {
    listHalRules: async () => [
      canvasHalRule({ script: 'if @a #turn_finish then @alice $prompt "go".' }),
      canvasHalRule({ rule_id: 'hl-c', node_id: 'halnode-c' }),
    ],
    deleteHalRules: async (canvasId, nodes) => {
      for (const node of nodes) deleted.push(node.id);
    },
    retargetHalRule: async () => { throw new Error('must not be called'); },
  });
  await seedHalNode(harness, 'halnode', 'hl-1');
  await seedHalNode(harness, 'halnode-c', 'hl-c');
  await seedAgentNode(harness, 'alice-node', 'alice');
  const wired = await command(harness, {
    request_id: 'wire-alice',
    command: {
      type: 'create_edge',
      payload: {
        edge: {
          id: 'route-alice', source: 'halnode', target: 'alice-node', relation: 'sent_to',
        },
        hal_route: false,
      },
    },
  });
  assert.equal(wired.status, 200);

  const before = harness.store.get('default').document.revision;
  const response = await command(harness, {
    request_id: 'delete-mixed-selection',
    command: { type: 'delete_nodes', payload: { node_ids: ['alice-node', 'halnode-c'] } },
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'hal_route_in_use');
  assert.deepEqual(deleted, [], 'a refused command deletes no rule at all');
  const document = harness.store.get('default').document;
  assert.equal(document.revision, before);
  assert.ok(document.nodes.some((node) => node.id === 'halnode-c'), 'the other HAL node survives');
  assert.ok(document.nodes.some((node) => node.id === 'alice-node'));
});

test('a route save that HAL already applied reports the state it read back', async (t) => {
  const harness = await fixture(t, {
    listHalRules: async () => [canvasHalRule()],
    retargetHalRule: async () => {
      const error = new Error('hal_canvas_not_active');
      error.status = 502;
      error.halRouteState = {
        confirmed: true,
        rewritten: true,
        reverted: false,
        superseded: false,
        restored: false,
        enabled: false,
        expected_enabled: true,
        previous_target: '@b',
        target: '@bob',
        revision: 5,
        reason: 'hal_canvas_not_active',
      };
      throw error;
    },
  });
  await seedHalNode(harness);
  await seedAgentNode(harness, 'bob-node', 'bob');
  const before = harness.store.get('default').document.revision;
  const response = await command(harness, {
    request_id: 'route-stops',
    command: {
      type: 'create_edge',
      payload: { edge: { id: 'r', source: 'halnode', target: 'bob-node', relation: 'sent_to' } },
    },
  });
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.error_code, 'hal_route_rewritten_stopped');
  assert.equal(body.hal_route_state.enabled, false);
  assert.match(body.error, /automation is stopped/);
  assert.equal(harness.store.get('default').document.revision, before, 'the refused line was not drawn');
});
