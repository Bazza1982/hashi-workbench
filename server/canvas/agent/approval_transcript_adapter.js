import crypto from 'node:crypto';

import {
  findApprovalDecisionEnvelopes,
  findApprovalRequestEnvelope,
  stableApprovalDecisionId,
} from '../../canvas_approval.js';
import { evaluateApproval } from '../../../shared/canvas_approval_contract.js';
import { CanvasAgentError } from './errors.js';

function approvalNode(document, nodeId) {
  const node = document.nodes.find((candidate) => candidate.id === nodeId);
  if (!node || node.type !== 'approval') {
    throw new CanvasAgentError(
      'CANVAS_REFERENCE_UNRESOLVED',
      'Approval gate was not found.',
      { status: 404 },
    );
  }
  return node;
}

function messagesAfter(messages, dispatchedAt) {
  const boundary = Date.parse(dispatchedAt);
  if (!Number.isFinite(boundary)) return [];
  return (messages || []).filter((message) => {
    const timestamp = Date.parse(message?.timestamp);
    return Number.isFinite(timestamp) && timestamp >= boundary;
  });
}

function stableApprovalRequestId(message, node) {
  const seed = `${message?.message_ref || ''}\0${message?.timestamp || ''}\0${node.id}`;
  return `approval-request-${crypto.createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 32)}`;
}

export class CanvasTranscriptApprovalAdapter {
  constructor({
    canvasService,
    getAgentMap,
    readAgentMessages,
  } = {}) {
    if (
      !canvasService
      || typeof getAgentMap !== 'function'
      || typeof readAgentMessages !== 'function'
    ) {
      throw new TypeError('CanvasTranscriptApprovalAdapter dependencies are incomplete');
    }
    this.canvasService = canvasService;
    this.getAgentMap = getAgentMap;
    this.readAgentMessages = readAgentMessages;
  }

  agent(agentId) {
    const agent = this.getAgentMap().get(agentId);
    if (!agent || agent.isActive === false) {
      throw new CanvasAgentError(
        'CANVAS_REFERENCE_UNRESOLVED',
        'Configured approval Agent is unavailable.',
        { status: 409 },
      );
    }
    return agent;
  }

  async messages(agentId, dispatchedAt) {
    const transcript = await this.readAgentMessages(agentId, { limit: 200 });
    return messagesAfter(transcript?.messages || transcript, dispatchedAt);
  }

  async sync({ canvasId, document: inputDocument, nodeId }) {
    let document = inputDocument || this.canvasService.get(canvasId).document;
    let node = approvalNode(document, nodeId);
    let changed = false;
    const requesterDispatch = node.data.approval_requester_dispatch;
    if (
      !node.data.approval_request
      && requesterDispatch
      && requesterDispatch.status !== 'failed'
    ) {
      const agent = this.agent(requesterDispatch.agent_id);
      const envelope = findApprovalRequestEnvelope(
        await this.messages(agent.id, requesterDispatch.dispatched_at),
        node,
      );
      if (envelope) {
        const payload = envelope.payload;
        const requestId = stableApprovalRequestId(envelope.message, node);
        const result = this.canvasService.apply(canvasId, {
          request_id: requestId,
          expected_revision: document.revision,
          command: {
            type: 'request_approval',
            payload: {
              node_id: node.id,
              approval_request_id: requestId,
              question: node.data.approval_question,
              summary: payload.summary,
              proposed_action: payload.proposed_action,
              risk_summary: payload.risk_summary,
              evidence_node_ids: payload.evidence_node_ids || [],
              requested_at: envelope.message.timestamp,
              requested_by: {
                principal_type: 'agent',
                principal_id: agent.id,
                role: 'requester',
                backend: agent.activeBackend || agent.active_backend || agent.engine,
                model: agent.model,
                session_id: envelope.message.message_ref,
              },
            },
          },
        });
        document = result.document;
        node = approvalNode(document, node.id);
        changed = true;
      }
    }

    for (let attempts = 0; attempts < 16; attempts += 1) {
      const evaluation = evaluateApproval(node.data);
      const slots = evaluation.next_slots.filter(
        (slot) => slot.principal_type === 'agent' && slot.principal_id,
      );
      let recorded = false;
      for (const slot of slots) {
        const request = node.data.approval_request;
        const dispatch = (node.data.approval_dispatches || []).find((record) => (
          record.request_id === request?.request_id
          && record.request_revision === request?.revision
          && record.proposal_hash === request?.proposal_hash
          && record.approver_slot_id === slot.slot_id
          && record.agent_id === slot.principal_id
          && record.status !== 'failed'
        ));
        if (!dispatch) continue;
        const agent = this.agent(slot.principal_id);
        const envelope = findApprovalDecisionEnvelopes(
          await this.messages(agent.id, dispatch.dispatched_at),
          node,
          slot,
        ).at(-1);
        if (!envelope) continue;
        const payload = envelope.payload;
        const decisionId = stableApprovalDecisionId(envelope.message, node, slot);
        const result = this.canvasService.apply(canvasId, {
          request_id: decisionId,
          expected_revision: document.revision,
          command: {
            type: 'record_approval_decision',
            payload: {
              node_id: node.id,
              decision_id: decisionId,
              request_revision: request.revision,
              proposal_hash: request.proposal_hash,
              approver_slot_id: slot.slot_id,
              principal: {
                principal_type: 'agent',
                principal_id: agent.id,
                role: slot.role || 'reviewer',
                backend: agent.activeBackend || agent.active_backend || agent.engine,
                model: agent.model,
                session_id: envelope.message.message_ref,
              },
              outcome: payload.outcome,
              rationale: payload.rationale || '',
              findings: payload.findings || [],
              evidence_node_ids: payload.evidence_node_ids || [],
              confidence: payload.confidence,
              decided_at: envelope.message.timestamp,
            },
          },
        });
        document = result.document;
        node = approvalNode(document, node.id);
        changed = true;
        recorded = true;
        break;
      }
      if (!recorded) break;
    }
    return { changed, document };
  }
}
