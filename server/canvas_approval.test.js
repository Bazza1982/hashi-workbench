import assert from 'node:assert/strict';
import test from 'node:test';

import {
  approvalConfigurationHash,
  approvalDependencyBlockers,
  approvalProposalHash,
  buildApprovalApproverPrompt,
  buildApprovalRequesterPrompt,
  findApprovalDecisionEnvelopes,
  findApprovalRequestEnvelope,
} from './canvas_approval.js';
import { defaultApprovalPolicy } from '../shared/canvas_approval_contract.js';

function gate() {
  return {
    id: 'approval-1',
    type: 'approval',
    data: {
      title: 'Publish approval',
      approval_question: 'Approve publication?',
      requester_agent_id: 'writer',
      approval_policy: defaultApprovalPolicy('agent_then_human', {
        agentId: 'security-agent',
      }),
      approval_decisions: [],
    },
  };
}

function document() {
  return {
    nodes: [
      {
        id: 'result-1',
        type: 'result',
        data: { title: 'Draft', text: 'Candidate report' },
      },
      gate(),
      {
        id: 'publish-task',
        type: 'task',
        data: { title: 'Publish' },
      },
    ],
    edges: [
      { id: 'evidence', source: 'result-1', target: 'approval-1', relation: 'related' },
      { id: 'blocked', source: 'publish-task', target: 'approval-1', relation: 'depends_on' },
    ],
  };
}

test('requester prompt carries bounded evidence and a configuration-bound reply contract', () => {
  const canvas = document();
  const node = canvas.nodes[1];
  const prompt = buildApprovalRequesterPrompt(canvas, node);
  assert.match(prompt, /Candidate report/);
  assert.match(prompt, /\[HASHI APPROVAL REQUEST v1\]/);
  assert.match(prompt, new RegExp(approvalConfigurationHash(node)));

  const message = {
    role: 'assistant',
    message_ref: 'transcript:1',
    content: [
      '[HASHI APPROVAL REQUEST v1]',
      JSON.stringify({
        gate_id: node.id,
        configuration_hash: approvalConfigurationHash(node),
        summary: 'The report is ready.',
        proposed_action: 'Publish the report.',
        risk_summary: 'The publication is externally visible.',
        evidence_node_ids: ['result-1'],
      }),
      '[/HASHI APPROVAL REQUEST]',
    ].join('\n'),
  };
  assert.equal(findApprovalRequestEnvelope([message], node)?.payload.summary, 'The report is ready.');
});

test('decision parser binds agent output to gate, slot, revision, and proposal hash', () => {
  const canvas = document();
  const node = canvas.nodes[1];
  const request = {
    request_id: 'request-1',
    revision: 1,
    question: node.data.approval_question,
    summary: 'The report is ready.',
    proposed_action: 'Publish it.',
    risk_summary: 'External visibility.',
    evidence_node_ids: ['result-1'],
  };
  request.proposal_hash = approvalProposalHash(node, request);
  node.data.approval_request = request;
  const slot = node.data.approval_policy.approvers[0];
  const prompt = buildApprovalApproverPrompt(canvas, node, slot);
  assert.match(prompt, /independent/i);
  assert.match(prompt, new RegExp(request.proposal_hash));

  const decisionMessage = {
    role: 'assistant',
    message_ref: 'transcript:2',
    content: [
      '[HASHI APPROVAL DECISION v1]',
      JSON.stringify({
        gate_id: node.id,
        approver_slot_id: slot.slot_id,
        request_revision: 1,
        proposal_hash: request.proposal_hash,
        outcome: 'approve',
        rationale: 'Evidence is sufficient.',
      }),
      '[/HASHI APPROVAL DECISION]',
    ].join('\n'),
  };
  assert.equal(findApprovalDecisionEnvelopes([decisionMessage], node, slot).length, 1);
  assert.equal(findApprovalDecisionEnvelopes([
    {
      ...decisionMessage,
      content: decisionMessage.content.replace(request.proposal_hash, 'b'.repeat(64)),
    },
  ], node, slot).length, 0);
});

test('depends_on edges make unresolved approval gates hard blockers', () => {
  const canvas = document();
  assert.deepEqual(approvalDependencyBlockers(canvas, ['publish-task']), [{
    node_id: 'publish-task',
    approval_node_id: 'approval-1',
    approval_status: 'ready',
  }]);
  canvas.nodes[1].data.approval_request = {
    request_id: 'request-1',
    revision: 1,
    proposal_hash: 'a'.repeat(64),
    question: 'Approve publication?',
    summary: 'Ready',
    proposed_action: 'Publish',
    risk_summary: 'Public',
    evidence_node_ids: [],
    requested_by: { principal_type: 'human', principal_id: 'local-owner' },
    requested_at: '2026-07-30T09:00:00Z',
  };
  canvas.nodes[1].data.approval_decisions = [{
    decision_id: 'decision-human',
    request_id: 'request-1',
    request_revision: 1,
    proposal_hash: 'a'.repeat(64),
    approver_slot_id: 'human-owner',
    principal: { principal_type: 'human', principal_id: 'local-owner' },
    outcome: 'approve',
    rationale: '',
    findings: [],
    evidence_node_ids: [],
    decided_at: '2026-07-30T09:01:00Z',
  }];
  canvas.nodes[1].data.approval_policy = defaultApprovalPolicy('human');
  assert.deepEqual(approvalDependencyBlockers(canvas, ['publish-task']), []);
});
