import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { defaultApprovalPolicy } from '../../../shared/canvas_approval_contract.js';
import { CanvasStore, createCanvasDocument } from '../../canvas_store.js';
import { CanvasService } from '../canvas_service.js';
import { AccessGrantService } from './access_grants.js';
import { CanvasApprovalOperationService } from './approval_service.js';
import { CANVAS_AGENT_OPERATION_CONTRACT } from './operation_service.js';

function context(principalId, scope) {
  return {
    caller: {
      principal_type: 'agent',
      principal_id: principalId,
      assurance: 'authenticated_bridge',
      scopes: [scope],
    },
  };
}

function fixture(t, {
  requester = 'writer',
  reviewer = 'security',
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-approval-operation-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({
    store: new CanvasStore({ stateDir: root }),
  });
  canvasService.createFromDocument({
    ...createCanvasDocument('canvas-1', 'Release'),
    nodes: [
      {
        id: 'evidence',
        type: 'result',
        position: { x: 0, y: 0 },
        data: { title: 'Release evidence', text: 'Checks passed.' },
      },
      {
        id: 'approval',
        type: 'approval',
        position: { x: 240, y: 0 },
        data: {
          title: 'Release approval',
          approval_question: 'May the release proceed?',
          requester_agent_id: requester,
          approval_policy: defaultApprovalPolicy('independent_agent', {
            agentId: reviewer,
          }),
          approval_decisions: [],
        },
      },
    ],
  });
  const grants = new AccessGrantService({ root: path.join(root, 'canvas-agent') });
  const writerGrant = grants.issue({
    principal_id: requester,
    canvas_id: 'canvas-1',
    scope: { kind: 'whole' },
    operations: ['approval', 'read'],
  });
  const reviewerGrant = grants.issue({
    principal_id: reviewer,
    canvas_id: 'canvas-1',
    scope: { kind: 'whole' },
    operations: ['approval', 'read'],
  });
  const service = new CanvasApprovalOperationService({
    canvasService,
    grants,
  });
  return {
    canvasService,
    grants,
    reviewerGrant,
    service,
    writerGrant,
  };
}

function requestArgs(grantId) {
  return {
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'approval-request-1',
    canvas_id: 'canvas-1',
    grant_id: grantId,
    node_id: 'approval',
    expected_revision: 1,
    summary: 'Release checks have completed.',
    proposed_action: 'Publish the verified release.',
    risk_summary: 'Publication changes the production environment.',
    evidence_node_ids: ['evidence'],
  };
}

test('configured requester and independent Agent decision are principal-bound and idempotent', (t) => {
  const current = fixture(t);
  const opened = current.service.request(
    requestArgs(current.writerGrant.grant_id),
    context('writer', 'canvas.approval.request'),
  );
  assert.equal(opened.canvas.revision, 2);
  assert.equal(opened.approval.status, 'waiting');

  const repeatedRequest = current.service.request(
    requestArgs(current.writerGrant.grant_id),
    context('writer', 'canvas.approval.request'),
  );
  assert.equal(repeatedRequest.operation.idempotent, true);
  assert.equal(repeatedRequest.canvas.revision, 2);

  const intruderGrant = current.grants.issue({
    principal_id: 'intruder',
    canvas_id: 'canvas-1',
    scope: { kind: 'whole' },
    operations: ['approval'],
  });
  assert.throws(
    () => current.service.decide({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      operation_id: 'intruder-decision',
      canvas_id: 'canvas-1',
      grant_id: intruderGrant.grant_id,
      node_id: 'approval',
      expected_revision: 2,
      request_revision: opened.approval.request.revision,
      proposal_hash: opened.approval.request.proposal_hash,
      outcome: 'approve',
    }, context('intruder', 'canvas.approval.decide')),
    (error) => error.code === 'CANVAS_PERMISSION_DENIED',
  );

  const decisionArgs = {
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'security-decision-1',
    canvas_id: 'canvas-1',
    grant_id: current.reviewerGrant.grant_id,
    node_id: 'approval',
    expected_revision: 2,
    request_revision: opened.approval.request.revision,
    proposal_hash: opened.approval.request.proposal_hash,
    outcome: 'approve',
    rationale: 'Independent security evidence is sufficient.',
    evidence_node_ids: ['evidence'],
  };
  const decided = current.service.decide(
    decisionArgs,
    context('security', 'canvas.approval.decide'),
  );
  assert.equal(decided.approval.status, 'approved');
  assert.equal(decided.canvas.revision, 3);

  const repeatedDecision = current.service.decide(
    decisionArgs,
    context('security', 'canvas.approval.decide'),
  );
  assert.equal(repeatedDecision.operation.idempotent, true);
  assert.equal(repeatedDecision.canvas.revision, 3);
  assert.throws(
    () => current.service.decide({
      ...decisionArgs,
      rationale: 'Different decision body',
    }, context('security', 'canvas.approval.decide')),
    (error) => error.code === 'CANVAS_IDEMPOTENCY_CONFLICT',
  );
});

test('stale hashes, forged human decisions, and requester self-review fail closed', (t) => {
  const current = fixture(t);
  const opened = current.service.request(
    requestArgs(current.writerGrant.grant_id),
    context('writer', 'canvas.approval.request'),
  );
  assert.throws(
    () => current.service.decide({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      operation_id: 'stale-decision',
      canvas_id: 'canvas-1',
      grant_id: current.reviewerGrant.grant_id,
      node_id: 'approval',
      expected_revision: 2,
      request_revision: opened.approval.request.revision,
      proposal_hash: 'a'.repeat(64),
      outcome: 'approve',
    }, context('security', 'canvas.approval.decide')),
    (error) => error.code === 'CANVAS_REVISION_CONFLICT',
  );

  const humanService = new CanvasApprovalOperationService({
    canvasService: current.canvasService,
    grants: {
      require: () => ({
        canvas_id: 'canvas-1',
        scope: { kind: 'whole' },
        operations: ['approval'],
      }),
    },
  });
  assert.throws(
    () => humanService.decide({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      operation_id: 'forged-human-decision',
      canvas_id: 'canvas-1',
      node_id: 'approval',
      expected_revision: 2,
      request_revision: opened.approval.request.revision,
      proposal_hash: opened.approval.request.proposal_hash,
      outcome: 'approve',
    }, {
      caller: {
        principal_type: 'human',
        principal_id: 'local-owner',
        assurance: 'authenticated_host',
        scopes: ['canvas.approval.decide'],
      },
    }),
    (error) => error.code === 'CANVAS_PERMISSION_DENIED',
  );

  const selfReview = fixture(t, { requester: 'writer', reviewer: 'writer' });
  const selfOpened = selfReview.service.request(
    requestArgs(selfReview.writerGrant.grant_id),
    context('writer', 'canvas.approval.request'),
  );
  assert.throws(
    () => selfReview.service.decide({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      operation_id: 'self-decision',
      canvas_id: 'canvas-1',
      grant_id: selfReview.writerGrant.grant_id,
      node_id: 'approval',
      expected_revision: 2,
      request_revision: selfOpened.approval.request.revision,
      proposal_hash: selfOpened.approval.request.proposal_hash,
      outcome: 'approve',
    }, context('writer', 'canvas.approval.decide')),
    (error) => error.code === 'CANVAS_PERMISSION_DENIED',
  );
});
