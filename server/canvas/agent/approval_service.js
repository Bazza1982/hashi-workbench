import { minatoCallerHasScope } from '../../minato_caller.js';
import { evaluateApproval } from '../../../shared/canvas_approval_contract.js';
import { matchesNamespacedContract } from '../../../shared/namespaced_contract.js';
import { approvalProposalHash } from '../../canvas_approval.js';
import {
  CanvasAgentError,
  requireAuthenticatedCanvasCaller,
} from './errors.js';
import {
  CANVAS_AGENT_OPERATION_CONTRACT,
  canvasGrantNodeIds,
} from './operation_service.js';

function requireContract(value) {
  if (!matchesNamespacedContract(value, CANVAS_AGENT_OPERATION_CONTRACT)) {
    throw new CanvasAgentError(
      'CANVAS_SPEC_UNSUPPORTED',
      'Canvas Agent operation contract is unsupported.',
    );
  }
}

function requireScope(caller, scope) {
  if (!minatoCallerHasScope(caller, scope)) {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      `Canvas scope '${scope}' is required.`,
      { status: 403 },
    );
  }
}

function requireOperationId(value) {
  const output = String(value || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(output)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'operation_id is invalid.');
  }
  return output;
}

function approvalNode(document, nodeId) {
  const node = document.nodes.find((candidate) => candidate.id === String(nodeId || ''));
  if (!node || node.type !== 'approval') {
    throw new CanvasAgentError(
      'CANVAS_REFERENCE_UNRESOLVED',
      'Approval gate was not found.',
      { status: 404 },
    );
  }
  return node;
}

function requireRevision(document, value) {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision !== document.revision) {
    throw new CanvasAgentError(
      'CANVAS_REVISION_CONFLICT',
      'Canvas revision changed before the approval operation.',
      {
        details: { current_revision: document.revision },
        status: 409,
      },
    );
  }
  return revision;
}

function translateStoreError(error) {
  if (error instanceof CanvasAgentError) return error;
  const code = String(error?.code || '');
  if (['canvas_approval_stale', 'canvas_approval_state_conflict'].includes(code)) {
    return new CanvasAgentError(
      'CANVAS_REVISION_CONFLICT',
      'Approval state changed before this operation.',
      { details: error?.details, status: 409 },
    );
  }
  if (['canvas_approval_wrong_approver', 'canvas_approval_self_review'].includes(code)) {
    return new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      'The authenticated principal is not eligible for this approval action.',
      { details: error?.details, status: 403 },
    );
  }
  if (code === 'canvas_approval_decision_exists') {
    return new CanvasAgentError(
      'CANVAS_IDEMPOTENCY_CONFLICT',
      'This approval slot already has a decision.',
      { status: 409 },
    );
  }
  return new CanvasAgentError(
    'CANVAS_SPEC_INVALID',
    String(error?.message || 'Approval operation is invalid.'),
    { details: error?.details, status: Number(error?.status) || 400 },
  );
}

function approvalSummary(node) {
  const evaluation = evaluateApproval(node.data);
  const request = node.data.approval_request || null;
  return {
    gate_id: node.id,
    title: node.data.title || node.data.approval_question || 'Approval',
    question: node.data.approval_question || '',
    requester_agent_id: node.data.requester_agent_id || null,
    status: evaluation.status,
    approvals: evaluation.approvals,
    required: evaluation.required,
    next_slots: evaluation.next_slots,
    request,
    decisions: evaluation.decisions,
  };
}

export class CanvasApprovalOperationService {
  constructor({
    canvasService,
    debugLog = null,
    grants,
    transcriptAdapter = null,
  } = {}) {
    if (!canvasService || !grants) {
      throw new TypeError('CanvasApprovalOperationService dependencies are incomplete');
    }
    this.canvasService = canvasService;
    this.debugLog = debugLog;
    this.grants = grants;
    this.transcriptAdapter = transcriptAdapter;
  }

  context(args, context, permission) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    requireScope(caller, permission);
    const canvasId = String(args?.canvas_id || '');
    const grant = this.grants.require({
      caller,
      canvas_id: canvasId,
      operation: 'approval',
      grant_id: args?.grant_id,
    });
    const document = this.canvasService.get(canvasId).document;
    const node = approvalNode(document, args?.node_id);
    const allowedIds = new Set(canvasGrantNodeIds(document, grant.scope));
    if (!allowedIds.has(node.id)) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'Approval gate is outside the access grant.',
        { status: 403 },
      );
    }
    return {
      allowedIds,
      caller,
      canvasId,
      document,
      grant,
      node,
    };
  }

  get(args, context) {
    const current = this.context(args, context, 'canvas.read');
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      canvas: {
        id: current.canvasId,
        revision: current.document.revision,
      },
      approval: approvalSummary(current.node),
    };
  }

  request(args, context) {
    const current = this.context(args, context, 'canvas.approval.request');
    if (
      current.caller.principal_type !== 'agent'
      || current.node.data.requester_agent_id !== current.caller.principal_id
    ) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'Only the configured authenticated requester Agent may open this request.',
        { status: 403 },
      );
    }
    const requestId = requireOperationId(args?.operation_id);
    const evidenceNodeIds = [...new Set((args?.evidence_node_ids || []).map(String))];
    if (evidenceNodeIds.some((nodeId) => !current.allowedIds.has(nodeId))) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'Approval evidence exceeds the access grant.',
        { status: 403 },
      );
    }
    const existing = current.node.data.approval_request;
    if (
      existing?.request_id === requestId
      && existing.requested_by?.principal_type === 'agent'
      && existing.requested_by?.principal_id === current.caller.principal_id
    ) {
      const expectedProposalHash = approvalProposalHash(current.node, {
        question: args?.question || current.node.data.approval_question,
        summary: args?.summary,
        proposed_action: args?.proposed_action,
        risk_summary: args?.risk_summary,
        evidence_node_ids: evidenceNodeIds,
      });
      if (existing.proposal_hash !== expectedProposalHash) {
        throw new CanvasAgentError(
          'CANVAS_IDEMPOTENCY_CONFLICT',
          'Approval operation ID was reused with different request content.',
          { status: 409 },
        );
      }
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        operation: {
          operation_id: requestId,
          status: 'waiting',
          idempotent: true,
        },
        canvas: {
          id: current.canvasId,
          revision: current.document.revision,
        },
        approval: approvalSummary(current.node),
      };
    }
    requireRevision(current.document, args?.expected_revision);
    try {
      const result = this.canvasService.apply(current.canvasId, {
        request_id: requestId,
        expected_revision: current.document.revision,
        command: {
          type: 'request_approval',
          payload: {
            node_id: current.node.id,
            approval_request_id: requestId,
            question: args?.question || current.node.data.approval_question,
            summary: args?.summary,
            proposed_action: args?.proposed_action,
            risk_summary: args?.risk_summary,
            evidence_node_ids: evidenceNodeIds,
            requested_by: {
              principal_type: 'agent',
              principal_id: current.caller.principal_id,
              role: 'requester',
              session_id: current.caller.session_id || '',
            },
          },
        },
      });
      const updated = approvalNode(result.document, current.node.id);
      this.debugLog?.record?.('canvas.agent.approval.requested', {
        operation_id: requestId,
        canvas_id: current.canvasId,
        node_id: current.node.id,
        principal_type: current.caller.principal_type,
        principal_id: current.caller.principal_id,
        result_revision: result.document.revision,
        approval_status: evaluateApproval(updated.data).status,
      }, { correlationId: context?.req?.hashiCorrelationId });
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        operation: {
          operation_id: requestId,
          status: 'waiting',
          idempotent: result.idempotent,
        },
        canvas: {
          id: current.canvasId,
          revision: result.document.revision,
        },
        approval: approvalSummary(updated),
      };
    } catch (error) {
      throw translateStoreError(error);
    }
  }

  decide(args, context) {
    const current = this.context(args, context, 'canvas.approval.decide');
    if (current.caller.principal_type !== 'agent') {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'Human approval decisions must use the Workbench owner UI.',
        { status: 403 },
      );
    }
    const operationId = requireOperationId(args?.operation_id);
    const existing = (current.node.data.approval_decisions || []).find(
      (decision) => decision.decision_id === operationId,
    );
    if (existing) {
      const sameArray = (left, right) => (
        JSON.stringify(left || []) === JSON.stringify(right || [])
      );
      if (
        existing.principal?.principal_id !== current.caller.principal_id
        || existing.outcome !== args?.outcome
        || existing.request_revision !== Number(args?.request_revision)
        || existing.proposal_hash !== String(args?.proposal_hash || '')
        || (args?.approver_slot_id && existing.approver_slot_id !== args.approver_slot_id)
        || existing.rationale !== String(args?.rationale || '')
        || !sameArray(existing.findings, args?.findings)
        || !sameArray(existing.evidence_node_ids, args?.evidence_node_ids)
        || (
          args?.confidence !== undefined
          && Number(existing.confidence) !== Number(args.confidence)
        )
      ) {
        throw new CanvasAgentError(
          'CANVAS_IDEMPOTENCY_CONFLICT',
          'Approval operation ID was reused for a different decision.',
          { status: 409 },
        );
      }
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        operation: {
          operation_id: operationId,
          status: evaluateApproval(current.node.data).status,
          idempotent: true,
        },
        canvas: {
          id: current.canvasId,
          revision: current.document.revision,
        },
        approval: approvalSummary(current.node),
      };
    }
    requireRevision(current.document, args?.expected_revision);
    const evaluation = evaluateApproval(current.node.data);
    const slot = evaluation.next_slots.find((candidate) => (
      candidate.principal_type === 'agent'
      && candidate.principal_id === current.caller.principal_id
      && (!args?.approver_slot_id || candidate.slot_id === args.approver_slot_id)
    ));
    if (!slot) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'The authenticated Agent is not eligible for this approval slot.',
        { status: 403 },
      );
    }
    const request = current.node.data.approval_request;
    if (
      !request
      || request.revision !== Number(args?.request_revision)
      || request.proposal_hash !== String(args?.proposal_hash || '')
    ) {
      throw new CanvasAgentError(
        'CANVAS_REVISION_CONFLICT',
        'The approval decision does not match the active request.',
        { status: 409 },
      );
    }
    const evidenceNodeIds = [...new Set((args?.evidence_node_ids || []).map(String))];
    if (evidenceNodeIds.some((nodeId) => !current.allowedIds.has(nodeId))) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'Approval evidence exceeds the access grant.',
        { status: 403 },
      );
    }
    try {
      const result = this.canvasService.apply(current.canvasId, {
        request_id: operationId,
        expected_revision: current.document.revision,
        command: {
          type: 'record_approval_decision',
          payload: {
            node_id: current.node.id,
            decision_id: operationId,
            request_revision: request.revision,
            proposal_hash: request.proposal_hash,
            approver_slot_id: slot.slot_id,
            principal: {
              principal_type: 'agent',
              principal_id: current.caller.principal_id,
              role: slot.role || 'reviewer',
              session_id: current.caller.session_id || '',
            },
            outcome: args?.outcome,
            rationale: args?.rationale || '',
            findings: args?.findings || [],
            evidence_node_ids: evidenceNodeIds,
            confidence: args?.confidence,
          },
        },
      });
      const updated = approvalNode(result.document, current.node.id);
      this.debugLog?.record?.('canvas.agent.approval.decided', {
        operation_id: operationId,
        canvas_id: current.canvasId,
        node_id: current.node.id,
        slot_id: slot.slot_id,
        principal_type: current.caller.principal_type,
        principal_id: current.caller.principal_id,
        outcome: String(args?.outcome || '').slice(0, 40),
        result_revision: result.document.revision,
        approval_status: evaluateApproval(updated.data).status,
      }, { correlationId: context?.req?.hashiCorrelationId });
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        operation: {
          operation_id: operationId,
          status: evaluateApproval(updated.data).status,
          idempotent: result.idempotent,
        },
        canvas: {
          id: current.canvasId,
          revision: result.document.revision,
        },
        approval: approvalSummary(updated),
      };
    } catch (error) {
      throw translateStoreError(error);
    }
  }

  async sync(args, context) {
    const current = this.context(args, context, 'canvas.approval.request');
    requireRevision(current.document, args?.expected_revision);
    if (!this.transcriptAdapter) {
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        changed: false,
        canvas: {
          id: current.canvasId,
          revision: current.document.revision,
        },
        approval: approvalSummary(current.node),
      };
    }
    const synced = await this.transcriptAdapter.sync({
      canvasId: current.canvasId,
      document: current.document,
      nodeId: current.node.id,
    });
    const updated = approvalNode(synced.document, current.node.id);
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      changed: synced.changed,
      canvas: {
        id: current.canvasId,
        revision: synced.document.revision,
      },
      approval: approvalSummary(updated),
    };
  }
}
