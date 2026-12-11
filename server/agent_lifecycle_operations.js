import crypto from 'node:crypto';

import { agentLifecycleReached } from './agent_lifecycle_response.js';
import { scopedTargetKey, WorkflowGatewayError } from './workflow_gateway.js';

function recordKey(target, agentId) {
  const normalizedAgentId = String(agentId || '').trim();
  if (!normalizedAgentId) throw new TypeError('Agent id is required.');
  return JSON.stringify([scopedTargetKey(target), normalizedAgentId]);
}

function copy(record) {
  return record ? structuredClone(record) : null;
}

// A settled receipt is diagnostics, not state: nothing reads it again, and one
// per (connection identity, Agent) combination held forever is a leak, not a
// receipt. Records still waiting for their readback are the reconciliation
// contract and are never dropped by the bound below.
const TERMINAL_PHASES = new Set(['confirmed', 'failed']);
const DEFAULT_TERMINAL_LIMIT = 128;

export class ScopedAgentLifecycleLedger {
  constructor({
    now = () => Date.now(),
    operationId = () => crypto.randomUUID(),
    terminalLimit = DEFAULT_TERMINAL_LIMIT,
  } = {}) {
    this.now = now;
    this.operationId = operationId;
    this.records = new Map();
    this.terminalLimit = Math.max(0, Math.floor(Number(terminalLimit) || 0));
  }

  /**
   * Keep only the most recent settled receipts.
   *
   * Returns how many were dropped, so a caller (or a test) can see the bound
   * acting instead of inferring it from the map size.
   */
  prune() {
    const settled = [];
    for (const [key, record] of this.records) {
      if (TERMINAL_PHASES.has(record.phase)) settled.push([key, record]);
    }
    const excess = settled.length - this.terminalLimit;
    if (excess <= 0) return 0;
    settled.sort((a, b) => (Number(a[1].last_checked_at) || 0) - (Number(b[1].last_checked_at) || 0));
    let dropped = 0;
    for (const [key] of settled) {
      if (dropped >= excess) break;
      this.records.delete(key);
      dropped += 1;
    }
    return dropped;
  }

  begin(target, agentId, desiredActive) {
    if (typeof desiredActive !== 'boolean') {
      throw new TypeError('Lifecycle desired state must be boolean.');
    }
    const key = recordKey(target, agentId);
    const prior = this.records.get(key);
    if (prior && ['pending', 'outcome_unknown'].includes(prior.phase)) {
      if (prior.desired_active !== desiredActive) {
        throw new WorkflowGatewayError(
          'agent_lifecycle_operation_conflict',
          'The opposite Agent lifecycle operation is still unresolved.',
          409,
        );
      }
      prior.last_checked_at = this.now();
      return { dispatch: false, record: copy(prior) };
    }
    const timestamp = this.now();
    const record = {
      operation_id: this.operationId(),
      key,
      target: structuredClone(target),
      agent_id: String(agentId),
      desired_active: desiredActive,
      phase: 'pending',
      created_at: timestamp,
      last_checked_at: timestamp,
    };
    this.records.set(key, record);
    this.prune();
    return { dispatch: true, record: copy(record) };
  }

  markUnknown(record, errorCode = 'agent_lifecycle_outcome_unknown') {
    const current = this.records.get(record?.key);
    if (!current || current.operation_id !== record.operation_id || current.phase === 'confirmed') {
      return false;
    }
    current.phase = 'outcome_unknown';
    current.error_code = errorCode;
    current.last_checked_at = this.now();
    return true;
  }

  markPending(record) {
    const current = this.records.get(record?.key);
    if (!current || current.operation_id !== record.operation_id || current.phase === 'confirmed') {
      return false;
    }
    current.phase = 'pending';
    delete current.error_code;
    current.last_checked_at = this.now();
    return true;
  }

  markFailed(record, errorCode = 'agent_lifecycle_failed') {
    const current = this.records.get(record?.key);
    if (!current || current.operation_id !== record.operation_id || current.phase === 'confirmed') {
      return false;
    }
    current.phase = 'failed';
    current.error_code = errorCode;
    current.last_checked_at = this.now();
    this.prune();
    return true;
  }

  reconcile(record, observedTarget, observedAgent) {
    if (scopedTargetKey(observedTarget) !== scopedTargetKey(record.target)) {
      throw new WorkflowGatewayError(
        'agent_lifecycle_scope_mismatch',
        'Lifecycle readback belongs to another HASHI target.',
        409,
      );
    }
    const current = this.records.get(record?.key);
    if (!current || current.operation_id !== record.operation_id) return false;
    if (!observedAgent || String(observedAgent.id) !== current.agent_id) return false;
    current.last_checked_at = this.now();
    if (!agentLifecycleReached(observedAgent, current.desired_active)) return false;
    current.phase = 'confirmed';
    current.observed_active = current.desired_active;
    delete current.error_code;
    this.prune();
    return true;
  }

  get(target, agentId) {
    return copy(this.records.get(recordKey(target, agentId)));
  }
}
