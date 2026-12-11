import assert from 'node:assert/strict';
import test from 'node:test';

import {
  halNodeBindingSignature,
  halNodeWorkflowState,
  halRuleBinding,
  halWorkflowFingerprint,
  requestHalCanvasActivation,
  linkedHalRules,
  reconcileCanvasRules,
  resetHalNodeBinding,
} from './canvasHalBinding.js';

function response({ ok = true, status = 200, body = {} } = {}) {
  return { ok, status, json: async () => body };
}

function halFetch({ rules = [], instance = 'HASHI5', calls = [], deleteResponse } = {}) {
  return async (url, init) => {
    calls.push({ url, init });
    if (url === '/api/hal/connection') {
      return response({ body: { ok: true, online: true, instance_id: instance } });
    }
    if (url === '/api/hal/rules') {
      return response({ body: { rules } });
    }
    return deleteResponse ? deleteResponse(url, init) : response();
  };
}

test('activation leaves saved binding lookup to the server', async () => {
  const calls = [];
  const body = await requestHalCanvasActivation({
    canvasId: 'canvas-1',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response({ body: { ok: true, active_canvas_id: 'canvas-1', canvas: { verification: { confirmed_rule_ids: ['hl-1'] } } } });
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/hal/canvases/canvas-1/activate');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), {});
  assert.deepEqual(body.canvas.verification.confirmed_rule_ids, ['hl-1']);
});

test('an unavailable HAL never blocks opening the Canvas', async () => {
  const failing = await requestHalCanvasActivation({
    canvasId: 'canvas-1',
    nodes: [{ id: 'n1' }],
    fetchImpl: async () => { throw new Error('offline'); },
  });
  assert.equal(failing, null);
  const refused = await requestHalCanvasActivation({
    canvasId: 'canvas-1',
    nodes: [{ id: 'n1' }],
    fetchImpl: async () => response({ ok: false, status: 503 }),
  });
  assert.equal(refused, null);
  const stale = await requestHalCanvasActivation({
    canvasId: 'canvas-1',
    fetchImpl: async () => response({ body: { ok: true, active_canvas_id: 'canvas-2' } }),
  });
  assert.equal(stale, null);
  assert.equal(await requestHalCanvasActivation({ canvasId: '' }), null);
});

test('only HAL nodes with a bound rule participate in the cascade', () => {
  const nodes = [
    { id: 'n1', type: 'hal', data: { hal_rule_id: 'hl-1' } },
    { id: 'n2', type: 'hal', data: {} },
    { id: 'n3', type: 'note', data: { hal_rule_id: 'hl-x' } },
  ];
  assert.deepEqual(linkedHalRules(nodes).map((node) => node.id), ['n1']);
});

test('opening a Canvas removes rules that no node can see', async () => {
  const calls = [];
  const removed = await reconcileCanvasRules({
    canvasId: 'canvas-1',
    nodes: [{ id: 'detached', type: 'hal', data: {} }, { type: 'hal', data: { hal_rule_id: 'hl-visible' } }],
    fetchImpl: halFetch({
      calls,
      rules: [
        { rule_id: 'hl-visible', canvas_id: 'canvas-1', enabled: true },
        { rule_id: 'hl-orphan', canvas_id: 'canvas-1', enabled: true },
        { rule_id: 'hl-other-canvas', canvas_id: 'canvas-2', enabled: true },
        { rule_id: 'hl-detached', canvas_id: 'canvas-1', node_id: 'detached', enabled: false },
        { rule_id: 'hl-off', canvas_id: 'canvas-1', enabled: false },
      ],
    }),
  });
  assert.deepEqual(removed.sort(), ['hl-off', 'hl-orphan']);
  const deletes = calls.filter((call) => call.init?.method === 'DELETE');
  assert.equal(deletes.length, 2);
  assert.ok(deletes.every((call) => call.url.includes('canvas_id=canvas-1')));
  // The proxy requires the instance binding on the delete route; without it the
  // request is refused with 409 and the orphan survives.
  assert.ok(deletes.every((call) => call.url.includes('instance_id=HASHI5')));
  assert.ok(deletes.some((call) => call.url.includes('hl-orphan')));
  assert.ok(deletes.some((call) => call.url.includes('hl-off')));
  assert.ok(!deletes.some((call) => call.url.includes('hl-other-canvas')));
  assert.ok(!deletes.some((call) => call.url.includes('hl-detached')));
});

test('an orphan that cannot be deleted is disabled with the instance binding', async () => {
  const calls = [];
  const removed = await reconcileCanvasRules({
    canvasId: 'canvas-1',
    nodes: [],
    fetchImpl: halFetch({
      calls,
      rules: [{ rule_id: 'hl-orphan', canvas_id: 'canvas-1', enabled: true }],
      deleteResponse: () => response({ ok: false, status: 409, body: { error_code: 'hal_store_error' } }),
    }),
  });
  assert.deepEqual(removed, []);
  const disable = calls.find((call) => call.url.endsWith('/disable'));
  assert.ok(disable, 'the enabled orphan was left running');
  assert.deepEqual(JSON.parse(disable.init.body), { hal_instance_id: 'HASHI5' });
});

test('reconciliation stops when the instance identity is unavailable', async () => {
  const calls = [];
  const removed = await reconcileCanvasRules({
    canvasId: 'canvas-1',
    nodes: [],
    fetchImpl: halFetch({
      calls,
      instance: '',
      rules: [{ rule_id: 'hl-orphan', canvas_id: 'canvas-1', enabled: true }],
    }),
  });
  assert.deepEqual(removed, []);
  assert.equal(calls.filter((call) => call.init?.method === 'DELETE').length, 0);
});

test('a duplicated HAL node drops its rule binding and keeps its script', () => {
  const source = {
    title: 'HAL automation',
    text: 'if @a #turn_finish then @b $prompt "go".',
    hal_rule_id: 'hl-1',
    hal_revision: 3,
    hal_instance_id: 'HASHI5',
    hal_migrated_hea: { 'hea-1': 'hl-1' },
  };
  const copy = resetHalNodeBinding(source);
  assert.equal(copy.hal_rule_id, undefined);
  assert.equal(copy.hal_revision, undefined);
  assert.equal(copy.hal_instance_id, undefined);
  assert.equal(copy.hal_migrated_hea, undefined);
  assert.equal(copy.text, source.text);
  assert.equal(source.hal_rule_id, 'hl-1', 'the source node is unchanged');
});

// --- binding, board state and change detection -----------------------------

const node = (extra = {}) => ({ id: 'n1', type: 'hal', data: { hal_rule_id: 'hl-1', ...extra } });
const rule = (extra = {}) => ({
  rule_id: 'hl-1', revision: 2, enabled: true, canvas_id: 'c1', node_id: 'n1', ...extra,
});

test('a rule id alone never proves a binding', () => {
  assert.deepEqual(halRuleBinding({ node: { id: 'n1', data: {} }, rule: null, canvasId: 'c1' }),
    { state: 'unbound', reason: 'no_rule' });
  assert.equal(halRuleBinding({ node: node(), rule: null, canvasId: 'c1' }).reason, 'missing_rule');
  assert.equal(halRuleBinding({ node: node(), rule: rule({ canvas_id: null }), canvasId: 'c1' }).reason, 'no_canvas');
  assert.equal(halRuleBinding({ node: node(), rule: rule({ canvas_id: 'c2' }), canvasId: 'c1' }).reason, 'other_canvas');
  assert.equal(halRuleBinding({ node: node(), rule: rule({ node_id: null }), canvasId: 'c1' }).reason, 'no_node');
  assert.equal(halRuleBinding({ node: node(), rule: rule({ node_id: 'n2' }), canvasId: 'c1' }).reason, 'other_node');
  assert.equal(halRuleBinding({ node: node(), rule: rule({ node_verified: false }), canvasId: 'c1' }).reason, 'node_unverified');
  assert.deepEqual(halRuleBinding({ node: node(), rule: rule({ node_verified: false, node_id: 'n1', canvas_id: 'c1' }), canvasId: 'c1' }),
    { state: 'unbound', reason: 'node_unverified' });
  assert.deepEqual(halRuleBinding({ node: node(), rule: rule(), canvasId: 'c1' }), { state: 'bound', reason: '' });
});

test('an unchecked HAL never lets a node claim it is bound', () => {
  assert.equal(halNodeWorkflowState({
    node: node(), rule: rule(), canvasId: 'c1', activeCanvasId: 'c1', halReadable: false,
  }), 'unverified');
  assert.equal(halNodeWorkflowState({
    node: node(), rule: rule({ canvas_id: 'c2' }), canvasId: 'c1', activeCanvasId: 'c1', halReadable: true,
  }), 'unbound');
  assert.equal(halNodeWorkflowState({
    node: node(), rule: rule({ enabled: false }), canvasId: 'c1', activeCanvasId: 'c1', halReadable: true,
  }), 'disabled');
  assert.equal(halNodeWorkflowState({
    node: node(), rule: rule(), canvasId: 'c1', activeCanvasId: 'c1', halReadable: true,
  }), 'enabled');
  // Enabled but on a Canvas HAL is not currently dispatching from is a distinct
  // state: the rule is running, just not for the board the user is looking at.
  assert.equal(halNodeWorkflowState({
    node: node(), rule: rule(), canvasId: 'c1', activeCanvasId: 'c2', halReadable: true,
  }), 'enabled_inactive');
});

test('a fingerprint changes only when the Canvas automation really changes', () => {
  const base = { rules: [rule()], canvasId: 'c1', activeCanvasId: 'c1', halReadable: true };
  assert.equal(halWorkflowFingerprint(base), halWorkflowFingerprint({ ...base, rules: [rule()] }));
  assert.notEqual(halWorkflowFingerprint(base), halWorkflowFingerprint({
    ...base, rules: [rule({ enabled: false })],
  }));
  assert.notEqual(halWorkflowFingerprint(base), halWorkflowFingerprint({
    ...base, rules: [rule({ revision: 3 })],
  }));
  assert.notEqual(halWorkflowFingerprint(base), halWorkflowFingerprint({ ...base, activeCanvasId: 'c2' }));
  assert.notEqual(halWorkflowFingerprint(base), halWorkflowFingerprint({ ...base, halReadable: false }));
  // Another Canvas's rules are not this Canvas's picture.
  assert.equal(halWorkflowFingerprint(base), halWorkflowFingerprint({
    ...base, rules: [rule(), rule({ rule_id: 'hl-9', canvas_id: 'c2' })],
  }));
  assert.equal(halWorkflowFingerprint(base), halWorkflowFingerprint({
    ...base, rules: [rule({ updated_at: 'later' })],
  }), 'a metadata-only change must not re-render the board');
});

test('only a re-pointed HAL binding counts as a binding change', () => {
  const nodes = [
    { id: 'n1', type: 'hal', data: { hal_rule_id: 'hl-1', text: 'a' } },
    { id: 'n2', type: 'note', data: { text: 'b' } },
    { id: 'n3', type: 'hal', data: {} },
  ];
  const base = halNodeBindingSignature(nodes);
  // Scripts, positions, titles and non-HAL nodes never trigger a HAL re-read.
  assert.equal(halNodeBindingSignature([
    { id: 'n1', type: 'hal', data: { hal_rule_id: 'hl-1', text: 'edited', title: 'x' } },
    { id: 'n9', type: 'note', data: { text: 'added' } },
    { id: 'n3', type: 'hal', data: {} },
  ]), base);
  assert.notEqual(halNodeBindingSignature([
    { id: 'n1', type: 'hal', data: { hal_rule_id: 'hl-2' } },
    { id: 'n3', type: 'hal', data: {} },
  ]), base);
  assert.notEqual(halNodeBindingSignature([
    { id: 'n1', type: 'hal', data: { hal_rule_id: 'hl-1' } },
  ]), base, 'removing a bound node is a change');
});

test('a failed status read never looks like a confirmed "no active Canvas"', () => {
  // Rules readable, status unreadable: the rule is known, but whether HASHI
  // would dispatch it is not. That is "not checked", not "enabled".
  assert.equal(halNodeWorkflowState({
    node: node(), rule: rule(), canvasId: 'c1', activeCanvasId: 'c1',
    halReadable: true, halStatusKnown: false,
  }), 'unverified');
  // HAL confirms there is no active Canvas: the rule is enabled but cannot run.
  assert.equal(halNodeWorkflowState({
    node: node(), rule: rule(), canvasId: 'c1', activeCanvasId: null,
    halReadable: true, halStatusKnown: true,
  }), 'enabled_no_canvas');
  // The distinction also reaches the change detector, so the board re-renders
  // when a status read fails or recovers with identical rules.
  const base = { rules: [rule()], canvasId: 'c1', activeCanvasId: 'c1', halReadable: true };
  assert.notEqual(
    halWorkflowFingerprint(base),
    halWorkflowFingerprint({ ...base, halStatusKnown: false }),
  );
  assert.notEqual(
    halWorkflowFingerprint(base),
    halWorkflowFingerprint({ ...base, activeCanvasId: null }),
  );
  // A new HAL script is a change even when the revision row is otherwise equal.
  assert.notEqual(
    halWorkflowFingerprint(base),
    halWorkflowFingerprint({ ...base, rules: [rule({ script: 'if @a #turn_finish then @c $prompt "x".' })] }),
  );
});
