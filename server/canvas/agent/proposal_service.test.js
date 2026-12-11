import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CANVAS_AGENT_SPEC_VERSION } from '../../../shared/canvas_agent_contract.js';
import { CanvasStore, createCanvasDocument } from '../../canvas_store.js';
import { CanvasService } from '../canvas_service.js';
import { AccessGrantService } from './access_grants.js';
import { CanvasBindingStore } from './binding_store.js';
import { CanvasSemanticCompiler } from './compiler.js';
import { CanvasOperationLedger } from './operation_ledger.js';
import { CanvasAgentOperationService } from './operation_service.js';
import { CanvasProposalService } from './proposal_service.js';
import { CanvasProposalStore } from './proposal_store.js';
import { CanvasReferenceResolverRegistry } from './reference_resolver.js';

const agentContext = {
  caller: {
    principal_type: 'agent',
    principal_id: 'akane',
    assurance: 'authenticated_bridge',
  },
};

const ownerContext = {
  caller: {
    principal_type: 'human',
    principal_id: 'local-owner',
    assurance: 'authenticated_host',
  },
};

function desired(title = 'Updated task') {
  return {
    schema: CANVAS_AGENT_SPEC_VERSION,
    intent: { title: 'Workflow' },
    items: [{ key: 'task-1', kind: 'task', title, state: 'todo' }],
    relations: [],
  };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-proposal-service-'));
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
  const agentGrant = grants.issue({
    principal_id: 'akane',
    canvas_id: 'canvas-1',
    scope: { kind: 'whole' },
    operations: ['discover', 'read', 'propose'],
  });
  const bindings = new CanvasBindingStore({ root: sidecarRoot });
  const compiler = new CanvasSemanticCompiler({
    references: new CanvasReferenceResolverRegistry(),
    now: () => '2026-07-30T00:00:00.000Z',
  });
  const proposals = new CanvasProposalStore({ root: sidecarRoot });
  const service = new CanvasProposalService({
    bindings,
    canvasService,
    compiler,
    grants,
    operationLedger: new CanvasOperationLedger({ root: sidecarRoot }),
    proposals,
  });
  return { agentGrant, bindings, canvasService, grants, proposals, service };
}

test('existing Canvas edits are proposal-only and apply in one owner-confirmed revision', (t) => {
  const { agentGrant, canvasService, service } = fixture(t);
  const proposed = service.proposeUpdate({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    operation_id: 'proposal-operation-1',
    canvas_id: 'canvas-1',
    grant_id: agentGrant.grant_id,
    expected_revision: 1,
    summary: 'Clarify the task',
    spec: desired(),
  }, agentContext);
  assert.equal(proposed.proposal.status, 'ready');
  assert.equal(canvasService.get('canvas-1').document.nodes[0].data.title, 'Original task');
  const applied = service.apply({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    proposal_id: proposed.proposal.proposal_id,
    expected_revision: 1,
    idempotency_key: 'apply-1',
    confirmed: true,
  }, ownerContext, { localOwner: true });
  assert.equal(applied.canvas.revision, 2);
  assert.equal(canvasService.get('canvas-1').document.nodes[0].data.title, 'Updated task');
  const retried = service.apply({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    proposal_id: proposed.proposal.proposal_id,
    expected_revision: 1,
    idempotency_key: 'apply-1',
    confirmed: true,
  }, ownerContext, { localOwner: true });
  assert.equal(retried.operation.idempotent, true);
  assert.equal(retried.canvas.revision, 2);
});

test('human edit conflicts a prepared proposal until explicit rebase', (t) => {
  const { agentGrant, canvasService, service } = fixture(t);
  const proposed = service.proposeUpdate({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    operation_id: 'proposal-operation-2',
    canvas_id: 'canvas-1',
    grant_id: agentGrant.grant_id,
    expected_revision: 1,
    spec: desired(),
  }, agentContext);
  canvasService.apply('canvas-1', {
    request_id: 'human-edit',
    expected_revision: 1,
    command: {
      type: 'update_node',
      payload: {
        node_id: 'task-1',
        patch: { data: { title: 'Human edit' } },
      },
    },
  });
  assert.throws(() => service.apply({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    proposal_id: proposed.proposal.proposal_id,
    expected_revision: 1,
    idempotency_key: 'apply-conflict',
    confirmed: true,
  }, ownerContext, { localOwner: true }), (error) => error.code === 'CANVAS_PROPOSAL_CONFLICTED');
  const rebased = service.rebase({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    proposal_id: proposed.proposal.proposal_id,
    grant_id: agentGrant.grant_id,
  }, agentContext);
  assert.equal(rebased.proposal.base_revision, 2);
  assert.equal(rebased.proposal.status, 'ready');
});

test('layout requests remain proposal-only', (t) => {
  const { agentGrant, canvasService, service } = fixture(t);
  const before = structuredClone(canvasService.get('canvas-1').document.nodes[0].position);
  const proposed = service.proposeLayout({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    operation_id: 'layout-operation-1',
    canvas_id: 'canvas-1',
    grant_id: agentGrant.grant_id,
    expected_revision: 1,
    layout: { strategy: 'grid', direction: 'left_to_right' },
  }, agentContext);
  assert.equal(proposed.proposal.status, 'ready');
  assert.deepEqual(canvasService.get('canvas-1').document.nodes[0].position, before);
  assert.ok(proposed.proposal.diff.nodes_moved.length >= 1);
});

test('selection grants cannot replace private Canvas state and only layout granted nodes', (t) => {
  const {
    canvasService,
    grants,
    service,
  } = fixture(t);
  const selectionGrant = grants.issue({
    principal_id: 'akane',
    canvas_id: 'canvas-1',
    scope: { kind: 'selection', node_ids: ['task-1'] },
    operations: ['propose', 'read'],
  });
  assert.throws(() => service.proposeUpdate({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    operation_id: 'selection-update-denied',
    canvas_id: 'canvas-1',
    grant_id: selectionGrant.grant_id,
    expected_revision: 1,
    spec: desired(),
  }, agentContext), (error) => error.code === 'CANVAS_PERMISSION_DENIED');

  assert.throws(() => service.proposeLayout({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    operation_id: 'selection-layout-denied',
    canvas_id: 'canvas-1',
    grant_id: selectionGrant.grant_id,
    expected_revision: 1,
    layout: { strategy: 'grid', node_ids: ['private-node'] },
  }, agentContext), (error) => error.code === 'CANVAS_PERMISSION_DENIED');

  const layout = service.proposeLayout({
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    operation_id: 'selection-layout-allowed',
    canvas_id: 'canvas-1',
    grant_id: selectionGrant.grant_id,
    expected_revision: 1,
    layout: { strategy: 'grid', node_ids: ['task-1'] },
  }, agentContext);
  assert.equal(canvasService.get('canvas-1').document.revision, 1);
  assert.doesNotThrow(() => service.get({
    proposal_id: layout.proposal.proposal_id,
    grant_id: selectionGrant.grant_id,
  }, agentContext));
});
