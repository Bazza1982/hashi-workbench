import assert from 'node:assert/strict';
import test from 'node:test';

import {
  halNodeScriptState,
  halRouteEdgeStates,
  halRouteEdges,
  halRouteIntent,
  halScriptRoutes,
  halTargetBaseName,
  halTargetForAgent,
  retargetHalScript,
} from './canvas_hal_workflow.js';

const SCRIPT = 'if @lily #turn_finish then @alice $prompt "first path".';

test('prompt routes are read from the script, not guessed from text', () => {
  assert.deepEqual(
    halScriptRoutes(SCRIPT).map((route) => [route.target, route.baseName]),
    [['@alice', 'alice']],
  );
  // A semicolon or the word "then" inside a prompt is text, not syntax.
  const tricky = 'if @a #turn_finish then @b $prompt "stop; then go."; if @a #turn_error then @c $prompt "x".';
  assert.deepEqual(
    halScriptRoutes(tricky).map((route) => route.target),
    ['@b', '@c'],
  );
  // A command action has no destination, so it is not a route.
  assert.deepEqual(halScriptRoutes('if @a #turn_finish then /some_command now.'), []);
  assert.deepEqual(halScriptRoutes(''), []);
  assert.deepEqual(halScriptRoutes(null), []);
});

test('retargeting moves exactly one route and leaves every byte elsewhere', () => {
  const result = retargetHalScript(SCRIPT, { fromTarget: '@alice', toTarget: 'bob' });
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.script, 'if @lily #turn_finish then @bob $prompt "first path".');
  assert.equal(result.previous_target, '@alice');

  const withInstance = retargetHalScript(
    'if @lily #turn_finish then @alice@HASHI4 $prompt "keep me".',
    { fromTarget: '@alice', toTarget: 'bob' },
  );
  assert.equal(withInstance.script, 'if @lily #turn_finish then @bob@HASHI4 $prompt "keep me".');

  // Two branches: only the named one moves.
  const twoBranches = 'if @a #turn_finish then @alice $prompt "one"; if @a #turn_error then @carol $prompt "two".';
  const moved = retargetHalScript(twoBranches, { fromTarget: '@alice', toTarget: 'bob' });
  assert.equal(moved.ok, true);
  assert.equal(
    moved.script,
    'if @a #turn_finish then @bob $prompt "one"; if @a #turn_error then @carol $prompt "two".',
  );
});

test('a retarget refuses when it cannot know which branch to move', () => {
  const twoBranches = 'if @a #turn_finish then @alice $prompt "one"; if @a #turn_error then @bob $prompt "two".';
  assert.equal(retargetHalScript(twoBranches, { toTarget: 'carol' }).reason, 'ambiguous_route');
  assert.equal(
    retargetHalScript(twoBranches, { fromTarget: '@alice', toTarget: 'carol' }).ok,
    true,
    'naming the branch resolves the ambiguity',
  );
  assert.equal(retargetHalScript(SCRIPT, { fromTarget: '@nobody', toTarget: 'bob' }).reason, 'no_route');
  assert.equal(retargetHalScript('if @a #turn_finish then /cmd.', { toTarget: 'bob' }).reason, 'no_route');
  assert.equal(retargetHalScript(SCRIPT, { fromTarget: '@alice', toTarget: '@ bad' }).reason, 'invalid_target');
  // Re-pointing at the target it already has is not a change.
  const same = retargetHalScript(SCRIPT, { fromTarget: '@alice', toTarget: 'alice' });
  assert.equal(same.ok, true);
  assert.equal(same.changed, false);
  assert.equal(same.script, SCRIPT);
});

test('Agent targets keep their precision and reject non-Agent shapes', () => {
  assert.equal(halTargetBaseName('@kqs@HASHI4'), 'kqs');
  assert.equal(halTargetBaseName('@kqs'), 'kqs');
  assert.equal(halTargetBaseName('@{reviewer}'), '');
  assert.equal(halTargetBaseName('@idle(@@team)'), '');
  assert.equal(halTargetForAgent('bob', '@alice@HASHI4'), '@bob@HASHI4');
  assert.equal(halTargetForAgent('@bob', '@alice'), '@bob');
  assert.equal(halTargetForAgent('bad name', '@alice'), '');
});

const halNode = (extra = {}) => ({
  id: 'n1',
  type: 'hal',
  data: { hal_rule_id: 'hl-1', text: SCRIPT, ...extra },
});

test('the board shows HAL script unless the Canvas holds a proven local edit', () => {
  const script = 'if @lily #turn_finish then @bob $prompt "new".';
  // No rule read yet: only the Canvas copy exists.
  assert.equal(halNodeScriptState({ node: halNode() }).mode, 'canvas');
  // Baseline equals the Canvas text: HAL's newer script is what runs.
  assert.deepEqual(
    halNodeScriptState({ node: halNode({ hal_saved_text: SCRIPT }), rule: { script, revision: 2 } }),
    { mode: 'hal', script, canvasScript: SCRIPT, halScript: script, staleCanvasCopy: true },
  );
  // Baseline differs: the Canvas text is a deliberate edit and stays visible.
  assert.equal(
    halNodeScriptState({
      node: halNode({ text: 'edited', hal_saved_text: SCRIPT }),
      rule: { script, revision: 2 },
    }).mode,
    'draft',
  );
  // Legacy node without a baseline, same revision: HAL has not moved, so the
  // difference must be an edit.
  assert.equal(
    halNodeScriptState({
      node: halNode({ text: 'edited', hal_revision: 2 }),
      rule: { script: SCRIPT, revision: 2 },
    }).mode,
    'draft',
  );
  // Legacy node, HAL advanced: the stale copy is not an edit.
  assert.equal(
    halNodeScriptState({ node: halNode({ text: 'old', hal_revision: 1 }), rule: { script, revision: 2 } }).mode,
    'hal',
  );
  // A pending draft always wins: the author is typing right now.
  assert.equal(
    halNodeScriptState({
      node: halNode({ text: 'typing', hal_saved_text: SCRIPT }),
      rule: { script, revision: 2 },
      pendingDraft: true,
    }).mode,
    'draft',
  );
});

const document = (edges = [], nodes = []) => ({ nodes, edges });

test('only a sent_to connection from a bound HAL node to an Agent is a route', () => {
  const nodes = [
    { id: 'hal', type: 'hal', data: { hal_rule_id: 'hl-1' } },
    { id: 'agent', type: 'agent', data: { agent_id: 'bob' } },
    { id: 'note', type: 'note', data: {} },
  ];
  assert.deepEqual(
    halRouteIntent({ edge: { source: 'hal', target: 'agent', relation: 'sent_to' }, nodes }),
    { halNode: nodes[0], agentNode: nodes[1], agentId: 'bob', rule: null },
  );
  assert.equal(halRouteIntent({ edge: { source: 'hal', target: 'agent', relation: 'related' }, nodes }), null);
  assert.equal(halRouteIntent({ edge: { source: 'note', target: 'agent', relation: 'sent_to' }, nodes }), null);
  assert.equal(halRouteIntent({ edge: { source: 'hal', target: 'note', relation: 'sent_to' }, nodes }), null);
  assert.equal(
    halRouteIntent({
      edge: { source: 'hal', target: 'agent', relation: 'sent_to' },
      nodes,
      rule: { canvas_id: 'other', node_id: 'hal' },
      canvasId: 'c1',
    }),
    null,
  );
});

test('a route HAL reports but the Canvas does not draw is derived, never persisted', () => {
  const nodes = [
    { id: 'hal', type: 'hal', data: { hal_rule_id: 'hl-1' } },
    { id: 'alice', type: 'agent', data: { agent_id: 'alice' } },
    { id: 'bob', type: 'agent', data: { agent_id: 'bob' } },
  ];
  const rules = [{ rule_id: 'hl-1', canvas_id: 'c1', node_id: 'hal', script: SCRIPT.replace('@alice', '@bob') }];
  const derived = halRouteEdges({
    nodes,
    rules,
    edges: [{ id: 'e1', source: 'hal', target: 'alice', relation: 'sent_to' }],
    canvasId: 'c1',
  });
  assert.deepEqual(derived.map((edge) => [edge.source, edge.target, edge.relation]), [['hal', 'bob', 'sent_to']]);
  // Already drawn: nothing derived.
  assert.deepEqual(
    halRouteEdges({
      nodes,
      rules,
      edges: [{ id: 'e1', source: 'hal', target: 'bob', relation: 'sent_to' }],
      canvasId: 'c1',
    }),
    [],
  );
  // Another Canvas's rule is not this board's automation.
  assert.deepEqual(
    halRouteEdges({
      nodes,
      rules: [{ ...rules[0], canvas_id: 'c2' }],
      edges: [],
      canvasId: 'c1',
    }),
    [],
  );
});

const ROUTE_CANVAS = 'c1';

function routeBoard() {
  return {
    nodes: [
      { id: 'hal', type: 'hal', data: { hal_rule_id: 'hl-1' } },
      { id: 'alice', type: 'agent', data: { agent_id: 'alice' } },
      { id: 'bob', type: 'agent', data: { agent_id: 'bob' } },
      { id: 'carol', type: 'agent', data: { agent_id: 'carol' } },
    ],
    edges: [
      { id: 'to-bob', source: 'hal', target: 'bob', relation: 'sent_to' },
      { id: 'to-alice', source: 'hal', target: 'alice', relation: 'sent_to' },
      { id: 'note', source: 'alice', target: 'bob', relation: 'related' },
    ],
  };
}

const bobRule = () => [{
  rule_id: 'hl-1',
  canvas_id: ROUTE_CANVAS,
  node_id: 'hal',
  script: SCRIPT.replace('@alice', '@bob'),
}];

test('a drawn connection is a route only while HAL still dispatches along it', () => {
  const board = routeBoard();
  const states = halRouteEdgeStates({
    ...board, rules: bobRule(), canvasId: ROUTE_CANVAS,
  });
  assert.equal(states.get('to-bob'), 'route');
  // HAL's rule names Bob, so the Alice line is history even though the Canvas
  // still draws it as `sent_to`.
  assert.equal(states.get('to-alice'), 'stale');
  // A drawing relation is not a route claim and keeps its own meaning.
  assert.equal(states.has('note'), false);
});

test('moving the rule on HAL turns the old line into history without deleting it', () => {
  const board = routeBoard();
  const rules = bobRule();
  rules[0] = { ...rules[0], revision: 2, script: SCRIPT.replace('@alice', '@carol') };
  const states = halRouteEdgeStates({ ...board, rules, canvasId: ROUTE_CANVAS });
  assert.equal(states.get('to-bob'), 'stale');
  assert.equal(states.get('to-alice'), 'stale');
  assert.equal(board.edges.length, 3, 'the document itself is untouched');
});

test('connections the rules cannot judge keep their document meaning', () => {
  const board = routeBoard();
  // A rule bound to another Canvas says nothing about this board.
  assert.equal(halRouteEdgeStates({
    ...board,
    rules: [{ ...bobRule()[0], canvas_id: 'other' }],
    canvasId: ROUTE_CANVAS,
  }).size, 0);
  // A rule bound to another node says nothing either.
  assert.equal(halRouteEdgeStates({
    ...board,
    rules: [{ ...bobRule()[0], node_id: 'other-node' }],
    canvasId: ROUTE_CANVAS,
  }).size, 0);
  // No HAL read at all: every line keeps whatever the document says.
  assert.equal(halRouteEdgeStates({
    ...board, rules: [], canvasId: ROUTE_CANVAS,
  }).size, 0);
  // A HAL node with no rule id cannot own a route.
  const orphan = {
    nodes: [
      { id: 'hal', type: 'hal', data: {} },
      { id: 'bob', type: 'agent', data: { agent_id: 'bob' } },
    ],
    edges: [{ id: 'to-bob', source: 'hal', target: 'bob', relation: 'sent_to' }],
  };
  assert.equal(halRouteEdgeStates({
    ...orphan, rules: bobRule(), canvasId: ROUTE_CANVAS,
  }).size, 0);
});
