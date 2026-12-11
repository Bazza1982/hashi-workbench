import assert from 'node:assert/strict';
import test from 'node:test';

import { canvasHalRetargetRequest, retargetCanvasHalRule } from './hal_proxy.js';
import { halRouteFailure, planHalRouteChanges } from './canvas_hal_routes.js';

/**
 * A small stateful HAL: the fake stores one rule, so a read-back after a failed
 * enable sees what the fake actually holds rather than a frozen fixture.
 */
function harness({
  rule,
  enable = ['ok'],
  listFailFrom = Number.POSITIVE_INFINITY,
  saveFailFrom = Number.POSITIVE_INFINITY,
  receiptLostAt = 0,
  saveThrowBeforeCommitAt = 0,
  concurrentWriter = false,
} = {}) {
  let state = { ...rule };
  const calls = [];
  let listCount = 0;
  let saveCount = 0;
  let enableCount = 0;
  const gateway = {
    verifiedInstanceId: async () => 'HASHI5',
    request: async (target, init = {}) => {
      calls.push({ target, init });
      const method = init?.method || 'GET';
      if (target === '/api/v1/hal/rules' && method === 'GET') {
        listCount += 1;
        if (listCount >= listFailFrom) {
          return { ok: false, status: 503, text: async () => '{}' };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, rules: [{ ...state }] }),
        };
      }
      if (target === '/api/v1/hal/rules' && method === 'POST') {
        saveCount += 1;
        if (saveCount >= saveFailFrom) {
          return {
            ok: false,
            status: 409,
            text: async () => JSON.stringify({ ok: false, error_code: 'hal_store_error' }),
          };
        }
        const sent = JSON.parse(init.body);
        if (sent.expected_revision != null
          && Number(sent.expected_revision) !== Number(state.revision)) {
          return {
            ok: false,
            status: 409,
            text: async () => JSON.stringify({ ok: false, error_code: 'hal_rule_revision_conflict' }),
          };
        }
        if (saveCount === saveThrowBeforeCommitAt) {
          // The request never reached HASHI.
          throw new Error('hal_gateway_unreachable');
        }
        state = {
          ...state,
          script: sent.script,
          revision: Number(state.revision) + 1,
          save_id: sent.save_id ?? null,
          enabled: Boolean(sent.enabled),
        };
        // What this save returned, before anyone else writes.
        const stored = { ...state };
        if (saveCount === receiptLostAt) {
          // HASHI committed the save; the answer never came back.
          throw new Error('hal_gateway_unreachable');
        }
        if (concurrentWriter === true && saveCount === 1) {
          // Another writer moves the same rule right after this save lands.
          state = {
            ...state,
            script: state.script.replace('@bob', '@carol'),
            revision: Number(state.revision) + 1,
          };
        }
        if (concurrentWriter === 'title' && saveCount === 1) {
          // Another window saves the same script under a new title.
          state = {
            ...state,
            name: `${state.name} (other window)`,
            revision: Number(state.revision) + 1,
          };
        }
        if (concurrentWriter === 'same-script' && saveCount === 1) {
          // Another window saves the identical script, which still advances
          // the revision.
          state = { ...state, revision: Number(state.revision) + 1 };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, rule: stored }),
        };
      }
      if (target.endsWith('/enable')) {
        const outcome = enable[Math.min(enableCount, enable.length - 1)];
        enableCount += 1;
        if (outcome === 'ok') {
          state = { ...state, enabled: true };
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: true, rule: { ...state } }),
          };
        }
        if (outcome === 'refuse') {
          return {
            ok: false,
            status: 409,
            text: async () => JSON.stringify({ ok: false, error_code: 'hal_canvas_not_active' }),
          };
        }
        if (outcome === 'throw-after-commit') {
          state = { ...state, enabled: true };
          throw new Error('hal_gateway_unreachable');
        }
        throw new Error('hal_gateway_unreachable');
      }
      return { ok: false, status: 404, text: async () => '{}' };
    },
  };
  const run = (overrides = {}) => retargetCanvasHalRule({
    gateway,
    getActiveConnection: () => 'conn-1',
    ruleId: 'hl-1',
    canvasId: 'canvas-1',
    nodeId: 'node-1',
    fromTarget: '@alice',
    toAgentId: 'bob',
    instanceId: 'HASHI5',
    expectedRevision: 4,
    ...overrides,
  });
  return {
    calls, gateway, run, rule: () => state,
  };
}

const RULE = {
  rule_id: 'hl-1',
  name: 'HAL automation',
  revision: 4,
  enabled: true,
  canvas_id: 'canvas-1',
  node_id: 'node-1',
  node_verified: 1,
  script: 'if @lily #turn_finish then @alice $prompt "first path".',
};

const writes = (calls) => calls.filter((call) => (call.init?.method || 'GET') !== 'GET');

test('a Canvas route change saves the new script and restores the enable state', async () => {
  const { calls, run } = harness({ rule: RULE });
  const result = await run();
  assert.deepEqual(result, {
    rule_id: 'hl-1',
    revision: 5,
    script: 'if @lily #turn_finish then @bob $prompt "first path".',
    previous_target: '@alice',
    target: '@bob',
    enabled: true,
    changed: true,
    warning: '',
  });
  const save = calls.find((call) => call.init?.method === 'POST' && call.target === '/api/v1/hal/rules');
  const body = JSON.parse(save.init.body);
  assert.equal(body.script, 'if @lily #turn_finish then @bob $prompt "first path".');
  assert.equal(body.expected_revision, 4, 'the revision the Canvas saw is enforced');
  assert.equal(body.canvas_id, 'canvas-1');
  assert.equal(body.node_id, 'node-1');
  assert.equal(body.hal_instance_id, 'HASHI5');
  const enable = calls.find((call) => call.target.endsWith('/enable'));
  assert.ok(enable, 'a running rule keeps running after the move');
  assert.deepEqual(JSON.parse(enable.init.body), { hal_instance_id: 'HASHI5', expected_revision: 5 });
});

test('a route move that cannot be re-enabled puts the previous route back and says so', async () => {
  const { calls, run, rule } = harness({ rule: RULE, enable: ['refuse', 'ok'] });
  const error = await run().then(() => null, (thrown) => thrown);
  assert.ok(error, 'the edit fails instead of pretending');
  assert.equal(error.message, 'hal_canvas_not_active');
  assert.deepEqual(error.halRouteState, {
    confirmed: true,
    rewritten: false,
    reverted: true,
    superseded: false,
    restored: true,
    enabled: true,
    expected_enabled: true,
    previous_target: '@alice',
    target: '@bob',
    revision: 6,
    reason: 'hal_canvas_not_active',
  });
  assert.equal(rule().script, RULE.script, 'HAL is back on the previous route');
  assert.equal(rule().enabled, true, 'and the automation is running again');
  assert.equal(writes(calls).length, 4, 'move, enable, restore, re-enable');

  const failure = halRouteFailure({ reason: error.message, state: error.halRouteState });
  assert.equal(failure.code, 'hal_route_restored_previous');
});

test('an enable receipt lost in transit is not reported as a stopped automation', async () => {
  const { run, rule } = harness({ rule: RULE, enable: ['throw-after-commit'] });
  const result = await run();
  assert.equal(result.enabled, true, 'HAL is running the moved route');
  assert.equal(result.warning, 'hal_gateway_unreachable');
  assert.equal(result.script.includes('@bob'), true);
  assert.equal(rule().enabled, true);
});

test('when the rule cannot be read back, nothing is claimed and nothing is rewritten', async () => {
  const { calls, run } = harness({ rule: RULE, enable: ['refuse'], listFailFrom: 2 });
  const error = await run().then(() => null, (thrown) => thrown);
  assert.ok(error);
  assert.equal(error.halRouteState.confirmed, false);
  assert.equal(error.halRouteState.rewritten, false);
  assert.equal(error.halRouteState.restored, false);
  assert.equal(writes(calls).length, 2, 'no blind rollback without a verified read');
  const failure = halRouteFailure({ reason: error.message, state: error.halRouteState });
  assert.equal(failure.code, 'hal_route_state_unconfirmed');
});

test('a rollback that HAL refuses still reports the route it really holds', async () => {
  const { run, rule } = harness({ rule: RULE, enable: ['refuse'], saveFailFrom: 2 });
  const error = await run().then(() => null, (thrown) => thrown);
  assert.ok(error);
  assert.equal(error.halRouteState.rewritten, true);
  assert.equal(error.halRouteState.reverted, false);
  assert.equal(error.halRouteState.enabled, false);
  assert.equal(error.halRouteState.confirmed, true);
  assert.equal(rule().script.includes('@bob'), true, 'HAL still holds the new destination');
  const failure = halRouteFailure({ reason: error.message, state: error.halRouteState });
  assert.equal(failure.code, 'hal_route_rewritten_stopped');
});

test('the route back is only claimed when HAL confirms the previous script', async () => {
  const { run } = harness({ rule: RULE, enable: ['refuse', 'refuse'] });
  const error = await run().then(() => null, (thrown) => thrown);
  assert.ok(error);
  assert.equal(error.halRouteState.reverted, true, 'the script is back');
  assert.equal(error.halRouteState.restored, false, 'but the automation is stopped');
  const failure = halRouteFailure({ reason: error.message, state: error.halRouteState });
  assert.equal(failure.code, 'hal_route_restored_stopped');
});

test('a rule that is not this Canvas node is refused before any write', async () => {
  const otherCanvas = harness({ rule: { ...RULE, canvas_id: 'canvas-2' } });
  await assert.rejects(otherCanvas.run(), /hal_rule_not_this_canvas/);
  assert.equal(writes(otherCanvas.calls).length, 0);

  const otherNode = harness({ rule: { ...RULE, node_id: 'node-2' } });
  await assert.rejects(otherNode.run(), /hal_rule_not_this_node/);

  const stale = harness({ rule: RULE });
  await assert.rejects(stale.run({ expectedRevision: 3 }), /hal_rule_revision_conflict/);

  const missing = harness({ rule: { ...RULE, rule_id: 'hl-other' } });
  await assert.rejects(missing.run(), /hal_rule_missing/);
});

test('an ambiguous script is refused instead of moving the wrong branch', async () => {
  const { calls, run } = harness({
    rule: {
      ...RULE,
      script: 'if @lily #turn_finish then @alice $prompt "one"; if @lily #turn_error then @alice $prompt "two".',
    },
  });
  await assert.rejects(run(), /hal_route_ambiguous/);
  assert.equal(writes(calls).length, 0);
});

test('a failed save leaves the rule untouched', async () => {
  const { run, rule } = harness({ rule: RULE, saveFailFrom: 1 });
  await assert.rejects(run(), /hal_store_error/);
  assert.equal(rule().script, RULE.script);
});

test('a concurrent write after this save is reported, never overwritten', async () => {
  const { run, rule, calls } = harness({
    rule: RULE, enable: ['refuse'], concurrentWriter: true,
  });
  const error = await run().then(() => null, (thrown) => thrown);
  assert.ok(error);
  assert.equal(error.halRouteState.superseded, true);
  assert.equal(error.halRouteState.confirmed, true);
  assert.equal(error.halRouteState.restored, false);
  assert.equal(writes(calls).length, 2, 'no rollback is written over another writer');
  assert.equal(rule().script.includes('@carol'), true);
  const failure = halRouteFailure({ reason: error.message, state: error.halRouteState });
  assert.equal(failure.code, 'hal_route_superseded');
});

// --- The plan item has to reach the proxy unchanged -------------------------

test('a Canvas route plan item reaches the proxy through the shared adapter', async () => {
  const { gateway, rule } = harness({ rule: RULE });
  const plan = planHalRouteChanges({
    document: {
      nodes: [
        {
          id: 'node-1', type: 'hal', position: { x: 0, y: 0 }, data: { hal_rule_id: 'hl-1', hal_instance_id: 'HASHI5' },
        },
        {
          id: 'agent-bob', type: 'agent', position: { x: 200, y: 0 }, data: { agent_id: 'bob' },
        },
      ],
      edges: [],
    },
    command: {
      type: 'create_edge',
      payload: {
        edge: {
          id: 'edge-1', source: 'node-1', target: 'agent-bob', relation: 'sent_to',
        },
      },
    },
    canvasId: 'canvas-1',
    rules: [{ ...RULE }],
  });
  assert.equal(plan.refusals.length, 0);
  assert.equal(plan.retargets.length, 1);
  // The plan speaks snake_case, the proxy reads camelCase; a drift between the
  // two used to fail every save as `hal_rule_missing` before it reached HASHI.
  const result = await retargetCanvasHalRule(canvasHalRetargetRequest(plan.retargets[0], {
    gateway,
    getActiveConnection: () => 'conn-1',
  }));
  assert.equal(result.enabled, true);
  assert.equal(rule().script.includes('@bob'), true);
});

// --- A first write whose receipt never comes back ---------------------------

test('a save receipt lost in transit is read back and the automation keeps running', async () => {
  const { run, rule, calls } = harness({ rule: RULE, receiptLostAt: 1 });
  const result = await run();
  assert.equal(result.enabled, true, 'the moved route is running, not left stopped');
  assert.equal(result.warning, 'hal_gateway_unreachable', 'the lost receipt is still reported');
  assert.equal(result.script.includes('@bob'), true);
  assert.equal(rule().script.includes('@bob'), true);
  assert.equal(rule().enabled, true);
  const reads = calls.filter((call) => (call.init?.method || 'GET') === 'GET');
  assert.equal(reads.length, 2, 'the outcome is verified before anything is claimed');
});

test('a first save that never reached HASHI only says the previous route is still there', async () => {
  const { run, rule, calls } = harness({ rule: RULE, saveThrowBeforeCommitAt: 1 });
  const error = await run().then(() => null, (thrown) => thrown);
  assert.ok(error);
  assert.equal(error.halRouteState.confirmed, true);
  assert.equal(error.halRouteState.unchanged, true, 'the read-back proves nothing was written');
  assert.equal(error.halRouteState.rewritten, false);
  assert.equal(rule().script, RULE.script);
  assert.equal(writes(calls).length, 1, 'the failed save is the only write');
  const failure = halRouteFailure({ reason: error.message, state: error.halRouteState });
  assert.equal(failure.code, 'hal_route_not_saved');
  assert.doesNotMatch(failure.message, /HASHI already stores/);
});

test('a first save whose outcome cannot be read back is unconfirmed, not "old route runs"', async () => {
  const { run } = harness({ rule: RULE, receiptLostAt: 1, listFailFrom: 2 });
  const error = await run().then(() => null, (thrown) => thrown);
  assert.ok(error);
  assert.equal(error.halRouteState.confirmed, false);
  assert.equal(error.halRouteState.rewritten, false);
  const failure = halRouteFailure({ reason: error.message, state: error.halRouteState });
  assert.equal(failure.code, 'hal_route_state_unconfirmed');
  assert.doesNotMatch(failure.message, /previous route/);
});

// --- A rollback may only undo the revision this edit wrote -------------------

test('a newer revision saved by another window is never rolled back', async () => {
  const { run, rule, calls } = harness({
    rule: RULE, enable: ['refuse'], concurrentWriter: 'title',
  });
  const error = await run().then(() => null, (thrown) => thrown);
  assert.ok(error);
  assert.equal(error.halRouteState.superseded, true);
  assert.equal(error.halRouteState.revision_advanced, true);
  assert.equal(error.halRouteState.restored, false);
  assert.equal(error.halRouteState.enabled, false);
  assert.equal(writes(calls).length, 2, 'the move and the enable; no rollback over the newer revision');
  assert.equal(rule().script.includes('@bob'), true, 'the other window script is preserved');
  assert.equal(rule().name, 'HAL automation (other window)', 'and its title too');
  assert.equal(rule().enabled, false, 'its stopped state is not undone either');
  const failure = halRouteFailure({ reason: error.message, state: error.halRouteState });
  assert.equal(failure.code, 'hal_route_superseded');
});

test('another window that saved the same script still owns the newer revision', async () => {
  const { run, rule, calls } = harness({
    rule: RULE, enable: ['refuse'], concurrentWriter: 'same-script',
  });
  const error = await run().then(() => null, (thrown) => thrown);
  assert.ok(error);
  assert.equal(error.halRouteState.superseded, true);
  assert.equal(error.halRouteState.revision_advanced, true);
  assert.equal(writes(calls).length, 2, 'the rollback would have overwritten their save');
  assert.equal(rule().revision, 6, 'HAL keeps the revision the other window wrote');
  assert.equal(rule().script.includes('@bob'), true);
  assert.equal(rule().enabled, false);
});
