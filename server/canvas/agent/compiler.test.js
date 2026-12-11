import assert from 'node:assert/strict';
import test from 'node:test';

import { CANVAS_AGENT_SPEC_VERSION } from '../../../shared/canvas_agent_contract.js';
import { CanvasSemanticCompiler } from './compiler.js';
import { CanvasReferenceResolverRegistry } from './reference_resolver.js';

function workflow() {
  return {
    schema: CANVAS_AGENT_SPEC_VERSION,
    intent: { title: 'Release workflow', summary: 'Prepare and approve.' },
    layout: {
      strategy: 'layered',
      direction: 'left_to_right',
      grouping: 'stage',
    },
    items: [
      {
        key: 'requester',
        kind: 'agent',
        title: 'Release Agent',
        ref: { type: 'agent', id: 'release-agent' },
        stage: 'Prepare',
      },
      {
        key: 'prepare',
        kind: 'task',
        title: 'Prepare build',
        state: 'todo',
        stage: 'Prepare',
      },
      {
        key: 'approval',
        kind: 'approval',
        title: 'Approve release',
        question: 'May this build be released?',
        requester_key: 'requester',
        policy: {
          preset: 'independent_agent',
          approver_ref: { type: 'agent', id: 'security-agent' },
        },
        stage: 'Review',
      },
    ],
    relations: [{
      key: 'prepare-approval',
      from: 'prepare',
      to: 'approval',
      relation: 'depends_on',
    }],
  };
}

test('semantic compiler produces deterministic IDs, layout, groups, and clean approval gates', () => {
  const references = new CanvasReferenceResolverRegistry({
    resolvers: [{
      type: 'agent',
      resolve: ({ id }) => ({ display_name: id, online: true }),
    }],
  });
  const compiler = new CanvasSemanticCompiler({
    references,
    now: () => '2026-07-30T00:00:00.000Z',
  });
  const first = compiler.compile(workflow(), {
    bindingId: 'binding-1',
    canvasId: 'canvas-1',
  });
  const second = compiler.compile(workflow(), {
    bindingId: 'binding-1',
    canvasId: 'canvas-1',
  });
  assert.deepEqual(first.document, second.document);
  assert.deepEqual(first.semantic_key_map, second.semantic_key_map);
  assert.equal(first.document.nodes.filter((node) => node.type === 'group').length, 2);
  for (const groupNode of first.document.nodes.filter((node) => node.type === 'group')) {
    assert.ok(groupNode.data.layout_width >= 576);
    assert.ok(groupNode.data.layout_height >= 360);
  }
  assert.equal(first.layout.adapter_version, '1.1.0');
  const gate = first.document.nodes.find((node) => node.type === 'approval');
  assert.equal(gate.data.approval_policy.approvers[0].principal_id, 'security-agent');
  assert.equal(gate.data.approval_request, undefined);
  assert.equal(gate.data.approval_status, 'ready');
});

test('semantic compiler permits cycles as an explicit layout warning', () => {
  const spec = workflow();
  spec.relations.push({
    key: 'approval-prepare',
    from: 'approval',
    to: 'prepare',
    relation: 'related',
  });
  const compiler = new CanvasSemanticCompiler({
    references: new CanvasReferenceResolverRegistry({
      resolvers: [{ type: 'agent', resolve: ({ id }) => ({ id }) }],
    }),
  });
  const result = compiler.compile(spec, {
    bindingId: 'binding-cycle',
    canvasId: 'canvas-cycle',
  });
  assert.ok(result.warnings.some((warning) => warning.code === 'CANVAS_LAYOUT_CYCLE'));
});

test('semantic compiler preserves first semantic stage occurrence instead of alphabetizing workflow stages', () => {
  const spec = workflow();
  spec.items[0].stage = 'Zeta first';
  spec.items[1].stage = 'Zeta first';
  spec.items[2].stage = 'Alpha second';
  const result = new CanvasSemanticCompiler({
    references: new CanvasReferenceResolverRegistry({
      resolvers: [{ type: 'agent', resolve: ({ id }) => ({ id }) }],
    }),
  }).compile(spec, {
    bindingId: 'binding-stage-order',
    canvasId: 'canvas-stage-order',
  });
  assert.deepEqual(
    result.document.nodes.filter((node) => node.type === 'group').map((node) => node.data.title),
    ['Zeta first', 'Alpha second'],
  );
});

test('semantic compiler accepts the v1 hard limits without leaking execution semantics', {
  timeout: 10_000,
}, () => {
  const items = Array.from({ length: 1000 }, (_, index) => ({
    key: `task-${index}`,
    kind: 'task',
    title: `Task ${index}`,
    state: 'todo',
  }));
  const relations = [];
  for (let index = 1; index < items.length; index += 1) {
    relations.push({
      key: `linear-${index}`,
      from: items[index].key,
      to: items[index - 1].key,
      relation: 'depends_on',
    });
  }
  for (let index = 2; index < items.length; index += 1) {
    relations.push({
      key: `skip-${index}`,
      from: items[index].key,
      to: items[index - 2].key,
      relation: 'related',
    });
  }
  for (let index = 0; relations.length < 2000; index += 1) {
    relations.push({
      key: `extra-${index}`,
      from: items[index].key,
      to: items[index + 3].key,
      relation: 'derived_from',
    });
  }
  const compiler = new CanvasSemanticCompiler();
  const result = compiler.compile({
    schema: CANVAS_AGENT_SPEC_VERSION,
    intent: { title: 'Maximum Canvas' },
    layout: {
      strategy: 'grid',
      direction: 'left_to_right',
      grouping: 'none',
    },
    items,
    relations,
  }, {
    bindingId: 'binding-maximum',
    canvasId: 'canvas-maximum',
  });
  assert.equal(result.document.nodes.length, 1000);
  assert.equal(result.document.edges.length, 2000);
  assert.equal('execute' in result.spec, false);

  assert.throws(() => compiler.compile({
    schema: CANVAS_AGENT_SPEC_VERSION,
    intent: { title: 'Too large' },
    items: [...items, {
      key: 'task-over-limit',
      kind: 'task',
      title: 'Over limit',
    }],
    relations: [],
  }, {
    bindingId: 'binding-over-limit',
    canvasId: 'canvas-over-limit',
  }), /items must contain at most 1000/);
});
