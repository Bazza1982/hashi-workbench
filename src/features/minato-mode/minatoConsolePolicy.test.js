import assert from 'node:assert/strict';
import test from 'node:test';

import {
  approvalRows,
  approvalStillMatches,
  batchTogglePlan,
  canvasControlRows,
  canvasRuleState,
  compactDismissed,
  issueDispatchText,
  issueRows,
  permissionDecisionRows,
  questionDecisionRows,
} from './minatoConsolePolicy.js';

function approvalItem(overrides = {}) {
  return {
    id: 'approval-1',
    title: 'Deploy to production',
    summary: 'Approve the release?',
    status: 'waiting',
    ref: { system: 'canvas', kind: 'approval', id: 'node-7', revision: '3' },
    metadata: { canvas_id: 'canvas-a', canvas_title: 'Release board' },
    ...overrides,
  };
}

test('the approval queue only offers decisions that can actually be recorded', () => {
  const rows = approvalRows({
    items: [
      approvalItem(),
      approvalItem({ id: 'no-canvas', metadata: { canvas_title: 'Orphan' } }),
      approvalItem({ id: 'not-a-gate', ref: { system: 'canvas', kind: 'canvas', id: 'canvas-b' } }),
    ],
  });
  assert.equal(rows.length, 1, 'only the decidable gate survives');
  assert.deepEqual(
    { canvasId: rows[0].canvasId, nodeId: rows[0].nodeId, question: rows[0].question },
    { canvasId: 'canvas-a', nodeId: 'node-7', question: 'Approve the release?' },
    'the question travels with the row so the console can show it without another read',
  );
});

test('a gate row carries the proposal it is showing, not only its title', () => {
  const rows = approvalRows({
    items: [approvalItem({
      ref: { system: 'canvas', kind: 'approval', id: 'node-7', revision: '4' },
      metadata: {
        canvas_id: 'canvas-a',
        canvas_title: 'Release board',
        request_revision: 4,
        proposal_hash: 'f'.repeat(64),
        canvas_revision: 9,
        proposed_action: 'Deploy release 13 to production',
      },
    })],
  });
  assert.deepEqual(
    {
      requestRevision: rows[0].requestRevision,
      proposalHash: rows[0].proposalHash,
      canvasRevision: rows[0].canvasRevision,
      proposedAction: rows[0].proposedAction,
    },
    {
      requestRevision: 4,
      proposalHash: 'f'.repeat(64),
      canvasRevision: 9,
      proposedAction: 'Deploy release 13 to production',
    },
  );
});

test('a decision is only taken for the proposal the row was drawn from', () => {
  const row = { requestRevision: 4, proposalHash: 'f'.repeat(64) };
  const gate = (overrides = {}) => ({
    data: {
      approval_status: 'waiting',
      approval_request: { revision: 4, proposal_hash: 'f'.repeat(64) },
      ...overrides,
    },
  });
  assert.equal(approvalStillMatches(row, gate()), true, 'the shown proposal can be decided');
  assert.equal(
    approvalStillMatches(row, gate({ approval_request: { revision: 5, proposal_hash: 'f'.repeat(64) } })),
    false,
    'a newer request is a different proposal',
  );
  assert.equal(
    approvalStillMatches(row, gate({ approval_request: { revision: 4, proposal_hash: 'a'.repeat(64) } })),
    false,
    'a different proposal hash is a different proposal',
  );
  assert.equal(approvalStillMatches(row, gate({ approval_status: 'approved' })), false,
    'a gate that already moved on is not decidable');
  assert.equal(approvalStillMatches(row, null), false, 'a missing node cannot be decided');
  assert.equal(approvalStillMatches({ requestRevision: null, proposalHash: '' }, gate()), false,
    'a row that cannot name its proposal cannot decide one');
});

test('runtime permission requests and run questions join the queue with their own identity', () => {
  const now = 1767225600000;
  const agents = [{ id: 'kqs', displayName: '小蓉' }, { id: 'yun', name: 'yun' }];
  const permission = permissionDecisionRows([
    {
      agentId: 'kqs',
      sessionId: 'sess-1',
      contextGeneration: 2,
      request: {
        request_id: 'r'.repeat(32),
        revision: 3,
        expires_at: (now / 1000) + 300,
        summary: {
          version: 1,
          purpose: 'Package the build',
          resources: [{ name: 'nightly', resource: 'C:\\work', actions: ['write', 'exec'] }],
        },
      },
    },
    {
      agentId: 'yun',
      sessionId: 'sess-2',
      contextGeneration: 1,
      request: { request_id: 'x'.repeat(32), revision: 1, expires_at: (now / 1000) - 1 },
    },
  ], { agents, now });
  assert.equal(permission.length, 1, 'an expired request is not a decision any more');
  assert.deepEqual(
    {
      id: permission[0].id,
      agentName: permission[0].agentName,
      sessionId: permission[0].sessionId,
      contextGeneration: permission[0].contextGeneration,
      summaryLine: permission[0].summaryLine,
    },
    {
      id: `kqs:${'r'.repeat(32)}:3`,
      agentName: '小蓉',
      sessionId: 'sess-1',
      contextGeneration: 2,
      summaryLine: 'nightly · write · exec',
    },
    'the row keeps the session it was discovered under and says what is being asked for',
  );

  const questions = questionDecisionRows([
    {
      agentId: 'kqs',
      sessionId: 'sess-1',
      contextGeneration: 2,
      question: {
        question_id: 'q-1',
        state: 'pending',
        question: 'Ship the hotfix?',
        options: [{ id: 'yes', label: 'Ship it' }, { id: 'no', label: 'Hold', description: 'Wait' }],
        allow_free_text: true,
      },
    },
    {
      agentId: 'kqs',
      sessionId: 'sess-1',
      contextGeneration: 2,
      question: { question_id: 'q-2', state: 'answered', question: 'Already settled' },
    },
  ], { agents });
  assert.equal(questions.length, 1, 'only a pending question waits for a human');
  assert.equal(questions[0].question, 'Ship the hotfix?');
  assert.deepEqual(questions[0].options, [
    { id: 'yes', label: 'Ship it', description: '' },
    { id: 'no', label: 'Hold', description: 'Wait' },
  ]);
  assert.equal(questions[0].allowFreeText, true);
  assert.equal(questions[0].agentName, '小蓉');
});

test('rule counts tell running, paused, partly live and unmanaged apart', () => {
  const rules = [
    { rule_id: 'r1', canvas_id: 'canvas-a', enabled: true },
    { rule_id: 'r2', canvas_id: 'canvas-a', enabled: true },
    { rule_id: 'r3', canvas_id: 'canvas-b', enabled: false },
    { rule_id: 'r4', canvas_id: 'canvas-c', enabled: true },
    { rule_id: 'r5', canvas_id: 'canvas-c', enabled: false },
  ];
  assert.deepEqual(canvasRuleState({ rules, canvasId: 'canvas-a' }), { enabled: 2, total: 2, state: 'running' });
  assert.deepEqual(canvasRuleState({ rules, canvasId: 'canvas-b' }), { enabled: 0, total: 1, state: 'paused' });
  assert.deepEqual(canvasRuleState({ rules, canvasId: 'canvas-c' }), { enabled: 1, total: 2, state: 'partial' });
  assert.deepEqual(canvasRuleState({ rules, canvasId: 'canvas-d' }), { enabled: 0, total: 0, state: 'unmanaged' });
});

test('canvas rows keep the surface order and carry the live count', () => {
  const view = {
    items: [
      { id: 'c1', title: 'Release board', ref: { system: 'canvas', kind: 'canvas', id: 'canvas-a' }, metadata: { node_count: 4 } },
      { id: 'c2', title: 'Doc board', ref: { system: 'canvas', kind: 'canvas', id: 'canvas-b' }, metadata: { node_count: 2 } },
    ],
  };
  const rows = canvasControlRows({
    view,
    rules: [{ rule_id: 'r1', canvas_id: 'canvas-a', enabled: true }],
  });
  assert.deepEqual(rows.map((row) => row.title), ['Release board', 'Doc board']);
  assert.deepEqual(rows.map((row) => row.state), ['running', 'unmanaged']);
  assert.equal(rows[0].nodeCount, 4);
});

test('one click only moves the rules that would actually change', () => {
  const rules = [
    { rule_id: 'on', canvas_id: 'canvas-a', enabled: true },
    { rule_id: 'off', canvas_id: 'canvas-a', enabled: false, instance_id: 'inst-1' },
    { rule_id: 'other', canvas_id: 'canvas-b', enabled: false },
  ];
  assert.deepEqual(batchTogglePlan({ rules, canvasId: 'canvas-a', action: 'start' }), [
    { ruleId: 'off', instanceId: 'inst-1' },
  ]);
  assert.deepEqual(batchTogglePlan({ rules, canvasId: 'canvas-a', action: 'stop' }), [
    { ruleId: 'on', instanceId: '' },
  ]);
  assert.deepEqual(
    batchTogglePlan({ rules, canvasId: 'canvas-a', action: 'start', instanceId: 'connection-inst' }),
    [{ ruleId: 'off', instanceId: 'inst-1' }],
    'a rule that reported its own instance wins over the connection default',
  );
  assert.deepEqual(batchTogglePlan({ rules, canvasId: 'canvas-a', action: 'restart' }), []);
});

test('issues are deduplicated, ordered by severity and dismissal sticks by id', () => {
  const warnings = [
    { code: 'agent_telegram_unavailable', component: 'telegram', severity: 'warning', summary: 'Telegram is down', affected_agents: ['kqs'] },
    { code: 'agent_telegram_unavailable', component: 'telegram', severity: 'warning', summary: 'Telegram is down', affected_agents: ['kqs'] },
    { code: 'gateway_lost_events', component: 'gateway', severity: 'error', summary: 'Run monitor lost 89 events', affected_agents: [] },
    { code: 'noise', component: 'x', severity: 'info', summary: 'ignored level' },
  ];
  const rows = issueRows({ warnings });
  assert.deepEqual(rows.map((row) => row.code), ['gateway_lost_events', 'agent_telegram_unavailable'], 'errors come first, duplicates collapse');
  const dismissed = issueRows({ warnings, dismissed: [rows[0].id] });
  assert.deepEqual(dismissed.map((row) => row.code), ['agent_telegram_unavailable']);
});

test('the dispatch payload carries the whole issue, not a truncated line', () => {
  const long = `${'detail '.repeat(80)}end`;
  const [row] = issueRows({
    warnings: [{
      code: 'gateway_lost_events',
      component: 'gateway',
      severity: 'error',
      summary: long,
      affected_agents: ['kqs', 'may'],
    }],
  });
  const body = issueDispatchText(row, { at: '2026-12-03T10:00:00.000Z' });
  assert.match(body, /gateway_lost_events/);
  assert.match(body, /component: gateway/);
  assert.match(body, /agents: kqs, may/);
  assert.match(body, /observed_at: 2026-12-03T10:00:00.000Z/);
  assert.ok(body.includes(long), 'the summary is sent entire');
});

test('the fingerprint the workbench handed out is the one the page posts', () => {
  // The server hands out a short fixed-length fingerprint and expects it back
  // verbatim; the page must not re-derive, re-order or shorten it on the way.
  const instance = `issue-${'a'.repeat(40)}`;
  const [row] = issueRows({
    warnings: [{
      code: 'agent_startup_failed',
      component: 'agents',
      severity: 'warning',
      summary: 'Sixteen Agents failed to start.',
      affected_agents: Array.from({ length: 16 }, (_, index) => `agent-${String(index).padStart(2, '0')}-long-name`),
      instance,
    }],
    dismissed: [],
  });
  assert.equal(row.instance, instance);
  assert.equal(row.dismissKey, instance, 'the row is hidden by the occurrence, not by a derived id');
  assert.equal(issueRows({
    warnings: [{ code: 'agent_startup_failed', component: 'agents', severity: 'warning', instance }],
    dismissed: [instance],
  }).length, 0, 'the same fingerprint is what hides the row');
});

test('the dismissal list stays unique and bounded', () => {
  assert.deepEqual(compactDismissed(['a', 'a', 'b']), ['a', 'b']);
  const many = Array.from({ length: 260 }, (_, index) => `id-${index}`);
  const bounded = compactDismissed(many, 200);
  assert.equal(bounded.length, 200);
  assert.equal(bounded.at(-1), 'id-259');
});

test('a dismissal is bound to the occurrence, so a later report shows again', () => {
  const instance = 'gateway_lost_events:gateway:@2026-12-08T00:00:00Z';
  const warning = {
    code: 'gateway_lost_events', component: 'gateway', severity: 'warning', summary: 'lost', instance,
  };
  const later = {
    ...warning, instance: 'gateway_lost_events:gateway:@2026-12-08T06:00:00Z', observed_at: '2026-12-08T06:00:00Z',
  };

  assert.equal(issueRows({ warnings: [warning], dismissed: [instance] }).length, 0,
    'the occurrence a person ignored stays away');
  const rows = issueRows({ warnings: [later], dismissed: [instance] });
  assert.equal(rows.length, 1, 'a later occurrence of the same code is not silenced by the earlier one');
  assert.equal(rows[0].observedAt, '2026-12-08T06:00:00Z', 'the row carries the time it was observed');

  // A report without an occurrence stamp keeps the older per-code behaviour.
  const plain = { code: 'x', component: 'c', severity: 'warning', summary: 's' };
  assert.equal(issueRows({ warnings: [plain], dismissed: ['x:c:'] }).length, 0);
});
