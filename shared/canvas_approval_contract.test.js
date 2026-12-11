import assert from 'node:assert/strict';
import test from 'node:test';

import {
  approvalStatus,
  defaultApprovalPolicy,
  evaluateApproval,
  normalizeApprovalPolicy,
  normalizeApprovalRequest,
  resetApprovalRuntimeData,
} from './canvas_approval_contract.js';

function request() {
  return {
    request_id: 'approval-request-1',
    revision: 1,
    proposal_hash: 'a'.repeat(64),
    question: 'Ship it?',
    summary: 'The release candidate passed its checks.',
    proposed_action: 'Publish the candidate.',
    risk_summary: 'Publishing is externally visible.',
    evidence_node_ids: ['result-1'],
    requested_by: {
      principal_type: 'agent',
      principal_id: 'requester',
    },
    requested_at: '2026-07-30T09:00:00Z',
  };
}

function decision(slotId, principalType, principalId, outcome, id = slotId) {
  return {
    decision_id: `decision-${id}`,
    request_id: 'approval-request-1',
    request_revision: 1,
    proposal_hash: 'a'.repeat(64),
    approver_slot_id: slotId,
    principal: {
      principal_type: principalType,
      principal_id: principalId,
    },
    outcome,
    rationale: 'Reviewed independently.',
    findings: [],
    evidence_node_ids: [],
    decided_at: '2026-07-30T09:01:00Z',
  };
}

test('approval presets are normalized and keep requester/approver separation metadata', () => {
  const policy = normalizeApprovalPolicy(defaultApprovalPolicy('agent_then_human', {
    agentId: 'security-agent',
  }));
  assert.equal(policy.strategy, 'sequence');
  assert.equal(policy.approvers.length, 2);
  assert.equal(policy.approvers[0].principal_id, 'security-agent');
  assert.equal(policy.approvers[0].distinct_from_requester, true);
  assert.equal(policy.approvers[1].principal_type, 'human');
});

test('sequential agent then human approval only resolves after both approve', () => {
  const approval_policy = defaultApprovalPolicy('agent_then_human', {
    agentId: 'security-agent',
  });
  const base = { approval_policy, approval_request: request(), approval_decisions: [] };
  assert.equal(approvalStatus(base), 'waiting');
  assert.equal(evaluateApproval(base).next_slots[0].principal_id, 'security-agent');

  const agentApproved = {
    ...base,
    approval_decisions: [
      decision('independent-reviewer', 'agent', 'security-agent', 'approve'),
    ],
  };
  assert.equal(approvalStatus(agentApproved), 'waiting');
  assert.equal(evaluateApproval(agentApproved).next_slots[0].principal_type, 'human');

  const humanApproved = {
    ...agentApproved,
    approval_decisions: [
      ...agentApproved.approval_decisions,
      decision('human-owner', 'human', 'local-owner', 'approve'),
    ],
  };
  assert.equal(approvalStatus(humanApproved), 'approved');
});

test('agent abstention escalates a sequential gate to its later human owner', () => {
  const data = {
    approval_policy: defaultApprovalPolicy('agent_then_human', {
      agentId: 'security-agent',
    }),
    approval_request: request(),
    approval_decisions: [
      decision('independent-reviewer', 'agent', 'security-agent', 'abstain'),
    ],
  };
  const evaluation = evaluateApproval(data);
  assert.equal(evaluation.status, 'escalated');
  assert.equal(evaluation.next_slots[0].principal_type, 'human');
});

test('quorum approval resolves when threshold is reached and ignores stale decisions', () => {
  const policy = normalizeApprovalPolicy({
    schema_version: 1,
    preset: 'independent_agent',
    strategy: 'quorum',
    quorum: 2,
    approvers: ['a', 'b', 'c'].map((principalId) => ({
      slot_id: `slot-${principalId}`,
      principal_type: 'agent',
      principal_id: principalId,
      authority: 'workflow',
    })),
  });
  const stale = {
    ...decision('slot-a', 'agent', 'a', 'approve', 'stale'),
    proposal_hash: 'b'.repeat(64),
  };
  const data = {
    approval_policy: policy,
    approval_request: request(),
    approval_decisions: [
      stale,
      decision('slot-a', 'agent', 'a', 'approve', 'a'),
      decision('slot-b', 'agent', 'b', 'approve', 'b'),
    ],
  };
  assert.equal(approvalStatus(data), 'approved');
  assert.equal(evaluateApproval(data).approvals, 2);
});

test('approval revisions are required safe integers', () => {
  assert.throws(
    () => normalizeApprovalRequest({ ...request(), revision: undefined }),
    (error) => error.field === 'approval_request.revision',
  );
  assert.throws(
    () => normalizeApprovalRequest({ ...request(), revision: 1.5 }),
    (error) => error.field === 'approval_request.revision',
  );
});

test('an all-policy rejection terminates without waiting for redundant reviewers', () => {
  const policy = normalizeApprovalPolicy({
    schema_version: 1,
    preset: 'independent_agent',
    strategy: 'all',
    quorum: 2,
    approvers: ['security', 'legal'].map((principalId) => ({
      slot_id: `slot-${principalId}`,
      principal_type: 'agent',
      principal_id: principalId,
      authority: 'workflow',
    })),
  });
  const evaluation = evaluateApproval({
    approval_policy: policy,
    approval_request: request(),
    approval_decisions: [
      decision('slot-security', 'agent', 'security', 'reject'),
    ],
  });
  assert.equal(evaluation.status, 'rejected');
  assert.deepEqual(evaluation.next_slots, []);
});

test('duplicating an approval gate clears request and decision runtime state', () => {
  const reset = resetApprovalRuntimeData({
    title: 'Approval',
    approval_policy: defaultApprovalPolicy(),
    approval_request: request(),
    approval_decisions: [
      decision('human-owner', 'human', 'local-owner', 'approve'),
    ],
    approval_history: [{ request: request(), decisions: [] }],
    approval_status: 'approved',
  });
  assert.equal(reset.title, 'Approval');
  assert.ok(reset.approval_policy);
  assert.equal('approval_request' in reset, false);
  assert.equal('approval_decisions' in reset, false);
  assert.equal('approval_status' in reset, false);
  assert.equal('approval_history' in reset, false);
});
