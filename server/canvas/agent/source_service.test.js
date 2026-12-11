import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CanvasStore } from '../../canvas_store.js';
import { CanvasService } from '../canvas_service.js';
import { AccessGrantService } from './access_grants.js';
import { CanvasBindingStore } from './binding_store.js';
import { sha256Json } from './canonical_json.js';
import { CanvasSemanticCompiler } from './compiler.js';
import { CanvasOperationLedger } from './operation_ledger.js';
import {
  CANVAS_AGENT_OPERATION_CONTRACT,
  CanvasAgentOperationService,
} from './operation_service.js';
import { CanvasProposalService } from './proposal_service.js';
import { CanvasProposalStore } from './proposal_store.js';
import { CanvasReferenceResolverRegistry } from './reference_resolver.js';
import { CanvasSourceAdapterRegistry } from './source_registry.js';
import { CanvasSourceProjectionService } from './source_service.js';

const ownerContext = {
  caller: {
    principal_type: 'human',
    principal_id: 'local-owner',
    assurance: 'authenticated_host',
  },
};

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-source-service-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const sidecarRoot = path.join(root, 'canvas-agent');
  const canvasService = new CanvasService({
    store: new CanvasStore({ stateDir: root }),
  });
  const grants = new AccessGrantService({ root: sidecarRoot });
  const bindings = new CanvasBindingStore({ root: sidecarRoot });
  const compiler = new CanvasSemanticCompiler({
    references: new CanvasReferenceResolverRegistry(),
    now: () => '2026-07-30T00:00:00.000Z',
  });
  const operationLedger = new CanvasOperationLedger({ root: sidecarRoot });
  const proposals = new CanvasProposalStore({ root: sidecarRoot });
  const operationService = new CanvasAgentOperationService({
    bindings,
    canvasService,
    compiler,
    grants,
    operationLedger,
    proposals,
  });
  const proposalService = new CanvasProposalService({
    bindings,
    canvasService,
    compiler,
    grants,
    operationLedger,
    proposals,
  });
  let snapshot = {
    id: 'release',
    revision: 'r1',
    title: 'Release workflow',
    tasks: [{ id: 'prepare', title: 'Prepare release' }],
  };
  let unavailable = false;
  const sources = new CanvasSourceAdapterRegistry({
    adapters: [{
      id: 'example/v1',
      version: '1.0.0',
      systems: ['example'],
      kinds: ['workflow'],
      canRead: () => true,
      readSnapshot: async () => {
        if (unavailable) throw new Error('offline');
        return structuredClone(snapshot);
      },
      getRevision: (value) => value.revision,
      getContentHash: (value) => sha256Json(value.tasks),
      toAgentSpec: (value, { source }) => ({
        schema: 'hashi_canvas_agent_spec/v1',
        intent: { title: value.title },
        source,
        layout: {
          strategy: 'layered',
          direction: 'left_to_right',
          grouping: 'none',
          preserve_existing_positions: true,
        },
        items: value.tasks.map((task) => ({
          key: `task.${task.id}`,
          kind: 'task',
          title: task.title,
          ...(task.detail ? { body: task.detail } : {}),
          state: 'todo',
        })),
        relations: value.tasks.flatMap((task) => (task.depends_on || []).map((dependency) => ({
          key: `dependency.${dependency}.${task.id}`,
          from: `task.${dependency}`,
          to: `task.${task.id}`,
          relation: 'depends_on',
        }))),
      }),
    }],
  });
  const service = new CanvasSourceProjectionService({
    bindings,
    canvasService,
    compiler,
    grants,
    operationLedger,
    operationService,
    proposalService,
    sources,
  });
  const context = {
    caller: {
      principal_type: 'agent',
      principal_id: 'akane',
      assurance: 'authenticated_bridge',
      scopes: [
        'canvas.create',
        'canvas.propose',
        'canvas.source.read',
        'canvas.source.refresh',
      ],
    },
  };
  return {
    bindings,
    canvasService,
    context,
    grants,
    proposalService,
    service,
    setSnapshot(value) { snapshot = structuredClone(value); },
    setUnavailable(value) { unavailable = value; },
  };
}

test('source preview compiles an ephemeral document without creating persistent Canvas state', async (t) => {
  const current = fixture(t);
  assert.equal(current.canvasService.list().length, 0);
  assert.equal(current.grants.listForCaller(current.context.caller).length, 0);
  const result = await current.service.preview({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    source: { system: 'example', kind: 'workflow', id: 'release' },
  }, current.context);
  assert.equal(result.preview.ephemeral, true);
  assert.equal(result.preview.canvas.node_count, 1);
  assert.equal(result.preview.canvas.edge_count, 0);
  assert.equal(result.preview.document.nodes[0].data.title, 'Prepare release');
  assert.equal(result.preview.semantic_spec.source.revision, 'r1');
  assert.equal(JSON.stringify(result).includes('content_hash'), false);
  assert.equal(current.canvasService.list().length, 0);
  assert.equal(current.grants.listForCaller(current.context.caller).length, 0);
  assert.equal(current.bindings.get(result.preview.canvas.id), null);
  assert.equal(current.proposalService.proposals.listForCanvas(result.preview.canvas.id).length, 0);
});

test('source create is linked, refresh is proposal-only, and apply advances the binding', async (t) => {
  const current = fixture(t);
  const created = await current.service.render({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'source-create-release',
    mode: 'create',
    source: { system: 'example', kind: 'workflow', id: 'release' },
  }, current.context);
  const canvasId = created.canvas.id;
  assert.equal(JSON.stringify(created).includes('content_hash'), false);
  const initialDocument = current.canvasService.get(canvasId).document;
  assert.equal(initialDocument.nodes[0].data.title, 'Prepare release');
  assert.equal(current.bindings.get(canvasId).sync_state, 'snapshot');
  assert.ok(current.bindings.get(canvasId).source_document_fingerprint.title_hash);
  assert.ok(current.bindings.get(canvasId).source_node_fingerprints['task.prepare']);

  const grant = current.grants.listForCaller(current.context.caller, {
    operation: 'source',
  })[0];
  const noChange = await current.service.render({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'source-refresh-no-change',
    mode: 'refresh',
    canvas_id: canvasId,
    grant_id: grant.grant_id,
    expected_revision: initialDocument.revision,
    source: { system: 'example', kind: 'workflow', id: 'release' },
  }, current.context);
  assert.equal(noChange.operation.status, 'no_change');
  assert.equal(current.canvasService.get(canvasId).document.revision, initialDocument.revision);

  current.setSnapshot({
    id: 'release',
    revision: 'r2',
    title: 'Release workflow',
    tasks: [{ id: 'prepare', title: 'Prepare verified release' }],
  });
  const checked = await current.service.check({
    canvas_id: canvasId,
    grant_id: grant.grant_id,
  }, current.context);
  assert.equal(checked.sync_state, 'stale');
  assert.equal(JSON.stringify(checked).includes('content_hash'), false);
  assert.equal(JSON.stringify(checked).includes('semantic_key_map'), false);

  const proposed = await current.service.render({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'source-refresh-r2',
    mode: 'refresh',
    canvas_id: canvasId,
    grant_id: grant.grant_id,
    expected_revision: initialDocument.revision,
    source: { system: 'example', kind: 'workflow', id: 'release' },
  }, current.context);
  assert.equal(proposed.proposal.status, 'ready');
  assert.equal(JSON.stringify(proposed).includes('content_hash'), false);
  assert.equal(current.bindings.get(canvasId).sync_state, 'proposal');
  assert.equal(
    current.canvasService.get(canvasId).document.nodes[0].data.title,
    'Prepare release',
  );

  current.proposalService.apply({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    proposal_id: proposed.proposal.proposal_id,
    expected_revision: initialDocument.revision,
    idempotency_key: 'apply-source-refresh-r2',
    confirmed: true,
  }, ownerContext, { localOwner: true });
  assert.equal(
    current.canvasService.get(canvasId).document.nodes[0].data.title,
    'Prepare verified release',
  );
  const binding = current.bindings.get(canvasId);
  assert.equal(binding.source.revision, 'r2');
  assert.equal(binding.sync_state, 'snapshot');
});

test('source refresh uses a three-way overlay for user fields, positions, and local items', async (t) => {
  const current = fixture(t);
  const created = await current.service.render({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'source-overlay-create',
    mode: 'create',
    source: { system: 'example', kind: 'workflow', id: 'release' },
  }, current.context);
  const canvasId = created.canvas.id;
  const sourceNodeId = current.bindings.get(canvasId).semantic_key_map['task.prepare'];
  const initialFingerprints = structuredClone(
    current.bindings.get(canvasId).source_node_fingerprints,
  );
  let revision = created.canvas.revision;
  revision = current.canvasService.apply(canvasId, {
    request_id: 'human-edit-source-node',
    expected_revision: revision,
    command: {
      type: 'update_node',
      payload: {
        node_id: sourceNodeId,
        patch: {
          position: { x: 777, y: 333 },
          data: { title: 'Human release title' },
        },
      },
    },
  }).document.revision;
  revision = current.canvasService.apply(canvasId, {
    request_id: 'human-add-local-node',
    expected_revision: revision,
    command: {
      type: 'create_node',
      payload: {
        node: {
          id: 'local-review-note',
          type: 'note',
          position: { x: 900, y: 500 },
          data: { title: 'Local review', text: 'Keep this local context' },
        },
      },
    },
  }).document.revision;
  const retriedCreate = await current.service.render({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'source-overlay-create',
    mode: 'create',
    source: { system: 'example', kind: 'workflow', id: 'release' },
  }, current.context);
  assert.equal(retriedCreate.operation.idempotent, true);
  assert.deepEqual(
    current.bindings.get(canvasId).source_node_fingerprints,
    initialFingerprints,
  );
  current.setSnapshot({
    id: 'release',
    revision: 'r2',
    title: 'Release workflow',
    tasks: [
      { id: 'prepare', title: 'Upstream release title', detail: 'Updated source detail' },
      { id: 'verify', title: 'Verify release', depends_on: ['prepare'] },
    ],
  });
  const grant = current.grants.listForCaller(current.context.caller, {
    operation: 'source',
  })[0];
  const proposed = await current.service.render({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'source-overlay-refresh',
    mode: 'refresh',
    canvas_id: canvasId,
    grant_id: grant.grant_id,
    expected_revision: revision,
    source: { system: 'example', kind: 'workflow', id: 'release' },
  }, current.context);
  const internal = current.proposalService.proposals.getInternal(proposed.proposal.proposal_id);
  const proposedNodes = new Map(internal.compiled_document.nodes.map((node) => [node.id, node]));
  assert.equal(internal.kind, 'source_refresh');
  assert.equal(proposedNodes.get(sourceNodeId).data.title, 'Human release title');
  assert.equal(proposedNodes.get(sourceNodeId).data.text, 'Updated source detail');
  assert.deepEqual(proposedNodes.get(sourceNodeId).position, { x: 777, y: 333 });
  assert.equal(proposedNodes.get('local-review-note').data.text, 'Keep this local context');
  assert.ok(internal.source_node_fingerprints['task.prepare']);
  assert.ok(proposed.proposal.diff.warnings.some(
    (warning) => warning.code === 'CANVAS_SOURCE_USER_FIELD_PRESERVED',
  ));

  current.proposalService.apply({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    proposal_id: proposed.proposal.proposal_id,
    expected_revision: revision,
    idempotency_key: 'apply-source-overlay-refresh',
    confirmed: true,
  }, ownerContext, { localOwner: true });
  const applied = current.canvasService.get(canvasId).document;
  assert.equal(applied.nodes.find((node) => node.id === sourceNodeId).data.title, 'Human release title');
  assert.ok(applied.nodes.some((node) => node.id === 'local-review-note'));
  assert.ok(applied.nodes.some((node) => node.data.title === 'Verify release'));
  assert.equal(current.bindings.get(canvasId).source.revision, 'r2');
});

test('source outage is explicit and detach keeps an independent Canvas', async (t) => {
  const current = fixture(t);
  const created = await current.service.render({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'source-create-outage',
    mode: 'create',
    source: { system: 'example', kind: 'workflow', id: 'release' },
  }, current.context);
  const canvasId = created.canvas.id;
  const grant = current.grants.listForCaller(current.context.caller, {
    operation: 'source',
  })[0];
  current.setUnavailable(true);
  await assert.rejects(
    current.service.check({
      canvas_id: canvasId,
      grant_id: grant.grant_id,
    }, current.context),
    (error) => error.code === 'CANVAS_SOURCE_UNAVAILABLE',
  );
  assert.equal(current.bindings.get(canvasId).sync_state, 'source_unavailable');

  const detached = current.service.detach({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    canvas_id: canvasId,
    grant_id: grant.grant_id,
  }, current.context);
  assert.equal(detached.binding.sync_state, 'detached');
  assert.equal(detached.binding.source, null);
  assert.equal(JSON.stringify(detached).includes('semantic_key_map'), false);
  assert.equal(current.canvasService.get(canvasId).document.nodes.length, 1);
});

test('retrying a source create cannot reattach an explicitly detached Canvas', async (t) => {
  const current = fixture(t);
  const args = {
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'source-create-then-detach',
    mode: 'create',
    source: { system: 'example', kind: 'workflow', id: 'release' },
  };
  const created = await current.service.render(args, current.context);
  const grant = current.grants.listForCaller(current.context.caller, {
    operation: 'source',
  })[0];
  current.service.detach({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    canvas_id: created.canvas.id,
    grant_id: grant.grant_id,
  }, current.context);
  const retried = await current.service.render(args, current.context);
  assert.equal(retried.operation.idempotent, true);
  const binding = current.bindings.get(created.canvas.id);
  assert.equal(binding.sync_state, 'detached');
  assert.equal(binding.source, null);
  assert.equal(binding.source_document_fingerprint, null);
  assert.deepEqual(binding.source_node_fingerprints, {});
});

test('source refresh, status, and detach require a whole-Canvas grant', async (t) => {
  const current = fixture(t);
  const created = await current.service.render({
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'source-create-selection-denied',
    mode: 'create',
    source: { system: 'example', kind: 'workflow', id: 'release' },
  }, current.context);
  const selectionGrant = current.grants.issue({
    principal_id: current.context.caller.principal_id,
    canvas_id: created.canvas.id,
    scope: {
      kind: 'selection',
      node_ids: [current.canvasService.get(created.canvas.id).document.nodes[0].id],
    },
    operations: ['source'],
  });
  const args = {
    canvas_id: created.canvas.id,
    grant_id: selectionGrant.grant_id,
  };
  await assert.rejects(
    current.service.check(args, current.context),
    (error) => error.code === 'CANVAS_PERMISSION_DENIED',
  );
  await assert.rejects(
    current.service.render({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      operation_id: 'source-refresh-selection-denied',
      mode: 'refresh',
      source: { system: 'example', kind: 'workflow', id: 'release' },
      ...args,
    }, current.context),
    (error) => error.code === 'CANVAS_PERMISSION_DENIED',
  );
  assert.throws(
    () => current.service.detach({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      ...args,
    }, current.context),
    (error) => error.code === 'CANVAS_PERMISSION_DENIED',
  );
});
