import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CanvasService } from '../canvas_service.js';
import { CanvasStore, createCanvasDocument } from '../../canvas_store.js';
import { AccessGrantService } from './access_grants.js';
import { CanvasAgentOperationService } from './operation_service.js';
import { CanvasOperationLedger } from './operation_ledger.js';
import { CanvasSemanticCompiler } from './compiler.js';
import { CanvasReferenceResolverRegistry } from './reference_resolver.js';
import { CANVAS_AGENT_SPEC_VERSION } from '../../../shared/canvas_agent_contract.js';

function context(id = 'akane') {
  return {
    caller: {
      principal_type: 'agent',
      principal_id: id,
      assurance: 'authenticated_bridge',
    },
  };
}

test('Agent reads never disclose nodes outside the granted selection', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-operation-read-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({
    store: new CanvasStore({ stateDir: root }),
  });
  canvasService.createFromDocument({
    ...createCanvasDocument('canvas-1', 'Workflow'),
    nodes: [
      {
        id: 'visible',
        type: 'note',
        parentId: 'private-group',
        position: { x: 0, y: 0 },
        data: { title: 'Visible', text: 'Visible body' },
      },
      {
        id: 'private',
        type: 'note',
        position: { x: 200, y: 0 },
        data: { title: 'Private', text: 'Private body' },
      },
      {
        id: 'private-group',
        type: 'group',
        position: { x: 400, y: 0 },
        data: { title: 'Private group', collapsed: false },
      },
    ],
  });
  const grants = new AccessGrantService({ root: path.join(root, 'canvas-agent') });
  const grant = grants.issue({
    principal_id: 'akane',
    canvas_id: 'canvas-1',
    scope: { kind: 'selection', node_ids: ['visible'] },
    operations: ['discover', 'read'],
  });
  const service = new CanvasAgentOperationService({
    canvasService,
    grants,
    bindings: {
      get: () => ({
        binding_id: 'binding-1',
        canvas_id: 'canvas-1',
        semantic_key_map: {
          visible: 'visible',
          'private.semantic.key': 'private',
        },
        relation_key_map: { 'private.relation': 'private-edge' },
        source: {
          system: 'generic',
          kind: 'spec',
          id: 'private-source-id',
          revision: 'r1',
          content_hash: 'private-content-hash',
        },
        adapter: { id: 'generic/v1', version: '1.0.0' },
        sync_state: 'detached',
      }),
    },
  });
  const read = service.read({
    canvas_id: 'canvas-1',
    grant_id: grant.grant_id,
    view: 'structure',
  }, context());
  assert.deepEqual(read.structure.nodes.map((node) => node.key), ['visible']);
  assert.equal('parent_key' in read.structure.nodes[0], false);
  assert.equal(JSON.stringify(read).includes('Private'), false);
  assert.throws(() => service.read({
    canvas_id: 'canvas-1',
    grant_id: grant.grant_id,
    view: 'document',
  }, context()), (error) => error.code === 'CANVAS_PERMISSION_DENIED');
  const status = service.status({
    canvas_id: 'canvas-1',
    grant_id: grant.grant_id,
  }, context());
  assert.equal(JSON.stringify(status).includes('private.semantic.key'), false);
  assert.equal(JSON.stringify(status).includes('private-content-hash'), false);
  assert.equal(JSON.stringify(status).includes('private-source-id'), false);
  assert.equal(status.binding, null);
});

test('Agent create is atomic, deterministic, idempotent, and grants the creator access', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-operation-create-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({
    store: new CanvasStore({ stateDir: root }),
  });
  const grants = new AccessGrantService({ root: path.join(root, 'canvas-agent') });
  const compiler = new CanvasSemanticCompiler({
    references: new CanvasReferenceResolverRegistry(),
    now: () => '2026-07-30T00:00:00.000Z',
  });
  const service = new CanvasAgentOperationService({
    canvasService,
    grants,
    compiler,
    operationLedger: new CanvasOperationLedger({
      root: path.join(root, 'canvas-agent'),
      now: () => '2026-07-30T00:00:00.000Z',
    }),
  });
  const args = {
    contract_version: 'HASHI_CANVAS_AGENT_OPERATIONS_V1',
    operation_id: 'create-release-workflow',
    project: 'HASHI',
    spec: {
      schema: CANVAS_AGENT_SPEC_VERSION,
      intent: { title: 'Release workflow' },
      items: [
        { key: 'prepare', kind: 'task', title: 'Prepare' },
        { key: 'release', kind: 'task', title: 'Release' },
      ],
      relations: [{
        key: 'prepare-release',
        from: 'prepare',
        to: 'release',
        relation: 'depends_on',
      }],
    },
  };
  const first = service.createFromSpec(args, context());
  const second = service.createFromSpec(args, context());
  assert.equal(first.operation.idempotent, false);
  assert.equal(second.operation.idempotent, true);
  assert.equal(second.canvas.id, first.canvas.id);
  assert.equal(canvasService.list().length, 1);
  assert.equal(
    grants.listForCaller(context().caller, { operation: 'read' })[0].canvas_id,
    first.canvas.id,
  );

  const changed = structuredClone(args);
  changed.spec.intent.title = 'Changed title';
  assert.throws(
    () => service.createFromSpec(changed, context()),
    (error) => error.code === 'CANVAS_IDEMPOTENCY_CONFLICT',
  );
  const invalid = structuredClone(args);
  invalid.operation_id = 'invalid-create';
  invalid.spec.relations[0].to = 'missing';
  assert.throws(() => service.createFromSpec(invalid, context()));
  assert.equal(canvasService.list().length, 1);
});
