import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeTidyLayout,
  computeTidyLayoutPlan,
  measureCanvasLayoutQuality,
  tidyLayoutChangesPositions,
} from './canvasLayout.js';

function node(id, { x = 0, y = 0, parentId, title } = {}) {
  return {
    id,
    type: 'note',
    parentId,
    position: { x, y },
    data: { title: title || id },
  };
}

test('tidy layout places prerequisites before depends_on sources', () => {
  const nodes = [node('a'), node('b'), node('c')];
  const edges = [
    { source: 'b', target: 'a', relation: 'depends_on' },
    { source: 'c', target: 'b', relation: 'depends_on' },
  ];
  const positions = computeTidyLayout(nodes, edges);
  const byId = Object.fromEntries(positions.map((item) => [item.id, item.position]));
  assert.ok(byId.a.x < byId.b.x);
  assert.ok(byId.b.x < byId.c.x);
  assert.equal(positions.length, 3);
});

test('tidy layout places a producer before its derived result', () => {
  const nodes = [node('task'), node('result')];
  const positions = computeTidyLayout(nodes, [{
    source: 'result', target: 'task', relation: 'derived_from',
  }]);
  const byId = Object.fromEntries(positions.map((item) => [item.id, item.position]));
  assert.ok(byId.task.x < byId.result.x);
});

test('tidy layout arranges group children and resizes their containing group', () => {
  const nodes = [
    node('group', { title: 'G' }),
    node('child', { parentId: 'group', x: 10, y: 10 }),
    node('free'),
  ];
  nodes[0].type = 'group';
  nodes[0].data.layout_width = 320;
  nodes[0].data.layout_height = 240;
  const plan = computeTidyLayoutPlan(nodes, []);
  assert.deepEqual(plan.positions.map((item) => item.id).sort(), ['child', 'free', 'group']);
  assert.deepEqual(plan.positions.find((item) => item.id === 'child').position, { x: 48, y: 96 });
  assert.ok(plan.groups[0].width >= 576);
  assert.ok(plan.groups[0].height >= 420);
  assert.equal(plan.changed, true);
});

test('group tidy follows causal meaning and separates disconnected annotations', () => {
  const nodes = [
    { ...node('group'), type: 'group', data: { title: 'G', layout_width: 900, layout_height: 500 } },
    node('input', { parentId: 'group', x: 500, y: 100 }),
    { ...node('recover', { parentId: 'group', x: 100, y: 100 }), type: 'task' },
    { ...node('classify', { parentId: 'group', x: 700, y: 360 }), type: 'task' },
    { ...node('validate', { parentId: 'group', x: 200, y: 360 }), type: 'task' },
    { ...node('output', { parentId: 'group', x: 650, y: 40 }), type: 'result' },
    node('limits', { parentId: 'group', x: 300, y: 120 }),
  ];
  const edges = [
    { source: 'recover', target: 'input', relation: 'depends_on' },
    { source: 'classify', target: 'recover', relation: 'depends_on' },
    { source: 'validate', target: 'classify', relation: 'depends_on' },
    { source: 'output', target: 'validate', relation: 'derived_from' },
  ];
  const before = measureCanvasLayoutQuality(nodes, edges);
  const plan = computeTidyLayoutPlan(nodes, edges);
  const byId = Object.fromEntries(plan.positions.map((item) => [item.id, item.position]));
  assert.ok(byId.input.x < byId.recover.x);
  assert.ok(byId.recover.x < byId.classify.x);
  assert.ok(byId.classify.x < byId.validate.x);
  assert.ok(byId.validate.x < byId.output.x);
  assert.ok(byId.limits.y > byId.output.y);
  assert.ok(plan.groups[0].width > 1_600);
  assert.ok(plan.diagnostics.after.score < before.score);
});

test('tidy layout with selection only moves selected roots', () => {
  const nodes = [node('a', { x: 0 }), node('b', { x: 500 }), node('c', { x: 900 })];
  const edges = [{ source: 'a', target: 'b' }];
  const positions = computeTidyLayout(nodes, edges, { selectedIds: ['a', 'b'] });
  assert.deepEqual(positions.map((item) => item.id).sort(), ['a', 'b']);
});

test('tidy layout leaves enough vertical room for disconnected task cards', () => {
  const nodes = [node('a', { title: 'A' }), node('b', { title: 'B' }), node('c', { title: 'C' })];
  for (const item of nodes) item.type = 'task';
  const positions = computeTidyLayout(nodes, []);
  const ordered = positions.toSorted((left, right) => left.position.y - right.position.y);
  assert.equal(ordered[0].position.x, ordered[1].position.x);
  assert.ok(ordered[1].position.y - ordered[0].position.y >= 400);
  assert.ok(ordered[2].position.y - ordered[1].position.y >= 400);
});

test('tidy layout honours measured node height when separating peers', () => {
  const nodes = [node('a', { title: 'A' }), node('b', { title: 'B' })];
  nodes[0].measured = { width: 288, height: 520 };
  nodes[1].measured = { width: 288, height: 180 };
  const positions = computeTidyLayout(nodes, []);
  const byId = Object.fromEntries(positions.map((item) => [item.id, item.position]));
  assert.ok(byId.b.y - byId.a.y >= 584);
});

test('tidy layout aligns branched columns to avoid an alphabetical edge crossing', () => {
  const nodes = [
    node('a', { title: 'A' }),
    node('b', { title: 'B' }),
    node('x', { title: 'X' }),
    node('y', { title: 'Y' }),
  ];
  const edges = [
    { source: 'a', target: 'y', relation: 'sent_to' },
    { source: 'b', target: 'x', relation: 'sent_to' },
  ];
  const plan = computeTidyLayoutPlan(nodes, edges);
  const byId = Object.fromEntries(plan.positions.map((item) => [item.id, item.position]));
  assert.ok(byId.y.y < byId.x.y);
  assert.equal(plan.diagnostics.after.crossings, 0);
});

test('tidy layout centres split and merge nodes around measured parallel branches', () => {
  const nodes = [node('start'), node('branch-a'), node('branch-b'), node('merge')];
  for (const item of nodes) item.measured = { width: 288, height: 180 };
  const edges = [
    { source: 'branch-a', target: 'start', relation: 'depends_on' },
    { source: 'branch-b', target: 'start', relation: 'depends_on' },
    { source: 'merge', target: 'branch-a', relation: 'depends_on' },
    { source: 'merge', target: 'branch-b', relation: 'depends_on' },
  ];
  const plan = computeTidyLayoutPlan(nodes, edges);
  const byId = Object.fromEntries(plan.positions.map((item) => [item.id, item.position]));
  assert.ok(byId.start.y > byId['branch-a'].y);
  assert.ok(byId.start.y < byId['branch-b'].y);
  assert.equal(byId.start.y, byId.merge.y);
  assert.equal(plan.diagnostics.measured_node_count, 4);
  assert.equal(plan.diagnostics.after.crossings, 0);
});

test('tidy layout leaves enough horizontal room after a wide group', () => {
  const nodes = [node('group', { title: 'Group' }), node('task', { title: 'Task' })];
  nodes[0].type = 'group';
  nodes[1].type = 'task';
  const positions = computeTidyLayout(nodes, [{ source: 'group', target: 'task' }]);
  const byId = Object.fromEntries(positions.map((item) => [item.id, item.position]));
  assert.ok(byId.task.x - byId.group.x >= 648);
});

test('tidyLayoutChangesPositions detects movement', () => {
  const nodes = [node('a', { x: 0, y: 0 })];
  assert.equal(tidyLayoutChangesPositions(nodes, [{ id: 'a', position: { x: 0, y: 0 } }]), false);
  assert.equal(tidyLayoutChangesPositions(nodes, [{ id: 'a', position: { x: 10, y: 0 } }]), true);
});
