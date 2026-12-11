import { evaluateApproval } from '../../shared/canvas_approval_contract.js';

const REF_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false, required: ['system', 'kind', 'id'],
  properties: {
    system: { type: 'string', minLength: 1, maxLength: 160 },
    kind: { type: 'string', minLength: 1, maxLength: 160 },
    id: { type: 'string', minLength: 1, maxLength: 160 },
    revision: { type: 'string', maxLength: 160 },
  },
});

function navigationOperation(id, title, expectedSystem, expectedKind, navigationKind) {
  return {
    id, title, risk: 'read', permission: 'minato.surface.read', invalidatesSurface: false,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['target_ref'],
      properties: { target_ref: REF_SCHEMA },
    },
    execute: ({ target_ref: ref }) => {
      if (ref.system !== expectedSystem || ref.kind !== expectedKind) {
        const error = new Error('Navigation target is invalid.');
        error.code = 'MINATO_NAVIGATION_TARGET_INVALID';
        error.status = 400;
        throw error;
      }
      return { effect: 'navigate', kind: navigationKind, resource_id: ref.id };
    },
  };
}

export function createMinatoOperations({
  profileStore,
  shimantoStore,
  workflowRunStore,
  portabilityService = null,
  events,
} = {}) {
  return [
    navigationOperation('minato.navigate.open_canvas', 'Open Canvas', 'canvas', 'canvas', 'open_canvas'),
    navigationOperation('minato.navigate.open_chat', 'Open Agent chat', 'hashi', 'agent', 'open_chat'),
    {
      id: 'minato.navigate.open_workbench', title: 'Open Workbench', risk: 'read',
      permission: 'minato.surface.read', invalidatesSurface: false,
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: { target_ref: REF_SCHEMA },
      },
      execute: ({ target_ref: ref }) => ({
        effect: 'navigate', kind: 'open_workbench', resource_id: ref?.id || '',
      }),
    },
    {
      id: 'minato.surface.refresh', title: 'Refresh operation surface', risk: 'read',
      permission: 'minato.surface.read', invalidatesSurface: false,
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
      execute: () => {
        events?.publish?.({ type: 'minato.surface.invalidated', reason: 'refresh_requested' });
        return { effect: 'refresh' };
      },
    },
    ...(['pause', 'resume', 'stop'].map((actionName) => ({
      id: `minato.workflow_run.${actionName}`,
      title: `${actionName[0].toUpperCase()}${actionName.slice(1)} workflow run`,
      risk: actionName === 'stop' ? 'consequential' : 'proposal',
      permission: 'minato.workflow_run.control',
      invalidatesSurface: true,
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['run_id'],
        properties: { run_id: { type: 'string', pattern: '^wr-[a-f0-9-]{36}$' } },
      },
      execute: ({ run_id: runId }) => {
        if (!workflowRunStore) {
          const error = new Error('Workflow run control is unavailable.');
          error.code = 'MINATO_WORKFLOW_RUN_UNAVAILABLE';
          error.status = 503;
          throw error;
        }
        return workflowRunStore.control(runId, actionName, { reason: 'Minato control' });
      },
    }))),
    ...(['approve', 'reject'].map((outcome) => ({
      id: `minato.workflow_run.${outcome}`,
      title: `${outcome[0].toUpperCase()}${outcome.slice(1)} workflow gate`,
      risk: 'consequential',
      permission: 'minato.workflow_run.approve',
      invalidatesSurface: true,
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['run_id', 'approval_id'],
        properties: {
          run_id: { type: 'string', pattern: '^wr-[a-f0-9-]{36}$' },
          approval_id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$' },
        },
      },
      execute: ({ run_id: runId, approval_id: approvalId }) => {
        if (!workflowRunStore) {
          const error = new Error('Workflow approval is unavailable.');
          error.code = 'MINATO_WORKFLOW_RUN_UNAVAILABLE';
          error.status = 503;
          throw error;
        }
        return workflowRunStore.decide(runId, approvalId, outcome);
      },
    }))),
    {
      id: 'minato.profile.select', title: 'Select Surface Profile', risk: 'proposal',
      permission: 'minato.profile.select', invalidatesSurface: false,
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['profile_id'],
        properties: {
          profile_id: { type: 'string', minLength: 1, maxLength: 160 },
          project: { type: 'string', maxLength: 240 },
          expected_revision: { type: 'integer', minimum: 0 },
        },
      },
      execute: (input, context) => {
        if (context?.caller?.principal_type !== 'human'
          || context?.caller?.assurance !== 'authenticated_host') {
          const error = new Error('Only the local owner may select a presentation profile directly.');
          error.code = 'MINATO_PROFILE_SELECTION_OWNER_REQUIRED';
          error.status = 403;
          throw error;
        }
        return profileStore.select(input.profile_id, input);
      },
    },
    ...(portabilityService ? [{
      id: 'minato.binding.update', title: 'Update Surface workflow Binding', risk: 'proposal',
      permission: 'minato.binding.update', invalidatesSurface: true,
      inputSchema: {
        type: 'object', additionalProperties: false,
        required: ['slot_id', 'canvas_id', 'expected_revision'],
        properties: {
          slot_id: { type: 'string', enum: ['primary_workflow'] },
          canvas_id: {
            type: 'string',
            maxLength: 160,
            pattern: '^(?:[A-Za-z0-9][A-Za-z0-9_.:-]{0,159})?$',
          },
          project: { type: 'string', maxLength: 240 },
          expected_revision: { type: 'integer', minimum: 0 },
        },
      },
      execute: (input, context) => {
        if (context?.caller?.principal_type !== 'human'
          || context?.caller?.assurance !== 'authenticated_host') {
          const error = new Error('Only the local owner may change a Surface workflow Binding directly.');
          error.code = 'MINATO_BINDING_OWNER_REQUIRED';
          error.status = 403;
          throw error;
        }
        return portabilityService.updateBinding(input, context);
      },
    }] : []),
    {
      id: 'minato.surface_proposal.apply', title: 'Approve Surface Proposal', risk: 'consequential',
      permission: 'minato.profile.apply', invalidatesSurface: false,
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['proposal_id'],
        properties: {
          proposal_id: { type: 'string', minLength: 1, maxLength: 160 },
          expected_revision: { type: 'integer', minimum: 0 },
        },
      },
      execute: (input) => profileStore.apply(input.proposal_id, { ...input, confirmed: true }),
    },
    {
      id: 'minato.surface_proposal.discard', title: 'Discard Surface Proposal', risk: 'proposal',
      permission: 'minato.profile.apply', invalidatesSurface: false,
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['proposal_id'],
        properties: { proposal_id: { type: 'string', minLength: 1, maxLength: 160 } },
      },
      execute: (input) => profileStore.discard(input.proposal_id),
    },
    {
      id: 'minato.shimanto_proposal.apply', title: 'Approve Shimanto Proposal', risk: 'consequential',
      permission: 'shimanto.apply', invalidatesSurface: false,
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['proposal_id'],
        properties: {
          proposal_id: { type: 'string', minLength: 1, maxLength: 160 },
          expected_revision: { type: 'integer', minimum: 0 },
        },
      },
      execute: (input) => shimantoStore.apply(input.proposal_id, { ...input, confirmed: true }),
    },
    {
      id: 'minato.shimanto_proposal.discard', title: 'Discard Shimanto Proposal', risk: 'proposal',
      permission: 'shimanto.apply', invalidatesSurface: false,
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['proposal_id'],
        properties: { proposal_id: { type: 'string', minLength: 1, maxLength: 160 } },
      },
      execute: (input) => shimantoStore.discard(input.proposal_id),
    },
  ];
}

/**
 * Verify that an Agent's consequential operation was approved by an existing
 * Canvas Approval Gate whose active request carries the exact operation-plus-
 * normalized-input binding returned by minato_operation_prepare.
 */
export function createCanvasOperationApprovalVerifier({ readCanvas } = {}) {
  return ({ approval, approvalBinding, context }) => {
    if (context?.caller?.principal_type === 'human') return false;
    if (!approval || approval.system !== 'canvas' || typeof readCanvas !== 'function') return false;
    const document = readCanvas(String(approval.canvas_id || ''))?.document;
    const node = document?.nodes?.find((candidate) => (
      candidate.id === String(approval.node_id || '') && candidate.type === 'approval'
    ));
    const request = node?.data?.approval_request;
    if (!node || evaluateApproval(node.data).status !== 'approved' || !request) return false;
    return request.request_id === approval.request_id
      && request.revision === Number(approval.request_revision)
      && request.proposal_hash === approval.proposal_hash
      && request.proposed_action === approvalBinding;
  };
}
