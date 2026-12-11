import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { defaultApprovalPolicy } from '../../../shared/canvas_approval_contract.js';
import { CanvasStore, createCanvasDocument } from '../../canvas_store.js';
import { CanvasService } from '../canvas_service.js';
import { AccessGrantService } from './access_grants.js';
import { CanvasHandoffService } from './handoff_service.js';
import { CANVAS_AGENT_OPERATION_CONTRACT } from './operation_service.js';

function agentContext() {
  return {
    caller: {
      principal_type: 'agent',
      principal_id: 'akane',
      assurance: 'authenticated_bridge',
      scopes: ['canvas.handoff.prepare', 'canvas.handoff.deliver'],
    },
  };
}

function fixture(t, {
  nodes,
  edges = [],
  sendAgentMessage = async () => ({ ok: true, status: 200 }),
  grantScope = { kind: 'selection', node_ids: ['visible'] },
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-handoff-service-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({
    store: new CanvasStore({ stateDir: root }),
  });
  canvasService.createFromDocument({
    ...createCanvasDocument('canvas-1', 'Workflow'),
    nodes: nodes || [
      {
        id: 'visible',
        type: 'note',
        parentId: 'private-group',
        position: { x: 0, y: 0 },
        data: { title: 'Visible', text: 'Allowed context' },
      },
      {
        id: 'private',
        type: 'note',
        position: { x: 200, y: 0 },
        data: { title: 'Private', text: 'Never disclose this body' },
      },
      {
        id: 'private-group',
        type: 'group',
        position: { x: 400, y: 0 },
        data: { title: 'Private group', collapsed: false },
      },
    ],
    edges,
  });
  const grants = new AccessGrantService({ root: path.join(root, 'canvas-agent') });
  const grant = grants.issue({
    principal_id: 'akane',
    canvas_id: 'canvas-1',
    scope: grantScope,
    operations: ['handoff'],
  });
  const service = new CanvasHandoffService({
    canvasService,
    getAgentMap: () => new Map([[
      'reviewer',
      { id: 'reviewer', isActive: true, online: true },
    ]]),
    grants,
    sendAgentMessage,
  });
  return { canvasService, grant, grants, service };
}

test('handoff and convert expose only grant-scoped nodes and never execute a workflow', (t) => {
  const current = fixture(t);
  const args = {
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    canvas_id: 'canvas-1',
    grant_id: current.grant.grant_id,
    scope: 'selection',
    node_ids: ['visible'],
  };
  const prepared = current.service.prepare(args, agentContext());
  assert.equal(prepared.executes_workflow, false);
  assert.deepEqual(prepared.node_ids, ['visible']);
  assert.match(prepared.brief.text, /Allowed context/);
  assert.doesNotMatch(prepared.brief.text, /Never disclose/);
  assert.doesNotMatch(prepared.brief.text, /Private/);

  const converted = current.service.convert({
    ...args,
    target: 'nagare',
  }, agentContext());
  assert.equal(converted.executes_workflow, false);
  assert.equal(converted.node_count, 1);
  assert.doesNotMatch(converted.package_text, /Never disclose/);
  assert.equal(converted.package.portable.nodes[0].parentId, undefined);
});

test('delivery reuses the ledger and does not resend accepted or unknown outcomes', async (t) => {
  const sent = [];
  const current = fixture(t, {
    sendAgentMessage: async (agentId, text, options) => {
      sent.push({ agentId, text, options });
      return { ok: true, status: 200 };
    },
  });
  const args = {
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation_id: 'handoff-accepted',
    canvas_id: 'canvas-1',
    grant_id: current.grant.grant_id,
    expected_revision: 1,
    agent_id: 'reviewer',
    scope: 'selection',
    node_ids: ['visible'],
  };
  const first = await current.service.deliver(args, agentContext());
  const second = await current.service.deliver(args, agentContext());
  assert.equal(first.delivery.status, 'accepted');
  assert.equal(second.operation.idempotent, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /\[HASHI CANVAS ACCESS GRANT v1\]/);
  assert.doesNotMatch(sent[0].text, /Never disclose/);
  assert.equal(sent[0].options.idempotencyKey, 'canvas-delivery:canvas-1:handoff-accepted');
  assert.equal(sent[0].options.sourceMessageId, 'canvas-delivery:canvas-1:handoff-accepted');
  assert.equal(Number.isNaN(Date.parse(sent[0].options.originatedAt)), false);

  let attempts = 0;
  const unknown = fixture(t, {
    sendAgentMessage: async () => {
      attempts += 1;
      throw new Error('ambiguous upstream failure');
    },
  });
  const unknownArgs = {
    ...args,
    operation_id: 'handoff-unknown',
    grant_id: unknown.grant.grant_id,
  };
  await assert.rejects(
    unknown.service.deliver(unknownArgs, agentContext()),
    (error) => (
      error.code === 'CANVAS_DELIVERY_UNKNOWN'
      && error.details.delivery.status === 'unknown'
    ),
  );
  const retried = await unknown.service.deliver(unknownArgs, agentContext());
  assert.equal(retried.delivery.status, 'unknown');
  assert.equal(retried.operation.idempotent, true);
  assert.equal(attempts, 1);

  const failed = fixture(t, {
    sendAgentMessage: async () => ({ ok: false, status: 503 }),
  });
  const failedResult = await failed.service.deliver({
    ...args,
    operation_id: 'handoff-failed',
    grant_id: failed.grant.grant_id,
  }, agentContext());
  assert.equal(failedResult.delivery.status, 'failed');
  assert.ok(failedResult.destination_grant.revoked_at);
});

test('handoff shares the existing unresolved Approval Gate blocker', async (t) => {
  let sends = 0;
  const current = fixture(t, {
    nodes: [
      {
        id: 'publish',
        type: 'task',
        position: { x: 0, y: 0 },
        data: { title: 'Publish', task_status: 'todo' },
      },
      {
        id: 'approval',
        type: 'approval',
        position: { x: 200, y: 0 },
        data: {
          title: 'Release approval',
          approval_question: 'Proceed?',
          requester_agent_id: 'writer',
          approval_policy: defaultApprovalPolicy('human'),
          approval_decisions: [],
        },
      },
    ],
    edges: [{
      id: 'publish-approval',
      source: 'publish',
      target: 'approval',
      relation: 'depends_on',
    }],
    grantScope: { kind: 'selection', node_ids: ['publish'] },
    sendAgentMessage: async () => {
      sends += 1;
      return { ok: true, status: 200 };
    },
  });
  await assert.rejects(
    current.service.deliver({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      operation_id: 'blocked-delivery',
      canvas_id: 'canvas-1',
      grant_id: current.grant.grant_id,
      expected_revision: 1,
      agent_id: 'reviewer',
      scope: 'selection',
      node_ids: ['publish'],
    }, agentContext()),
    (error) => (
      error.code === 'CANVAS_APPROVAL_REQUIRED'
      && error.details.approval_node_ids.includes('approval')
    ),
  );
  assert.equal(sends, 0);
});
