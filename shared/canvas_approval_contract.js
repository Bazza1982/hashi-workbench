export const APPROVAL_CONTRACT_VERSION = 1;

export const APPROVAL_STATUSES = Object.freeze([
  'ready',
  'waiting',
  'approved',
  'changes_requested',
  'rejected',
  'escalated',
]);

export const APPROVAL_OUTCOMES = Object.freeze([
  'approve',
  'changes_requested',
  'reject',
  'abstain',
]);

export const APPROVAL_STRATEGIES = Object.freeze([
  'any',
  'all',
  'quorum',
  'sequence',
]);

export const APPROVAL_PRINCIPAL_TYPES = Object.freeze(['human', 'agent']);
export const APPROVAL_AUTHORITIES = Object.freeze(['advisory', 'workflow', 'consequential']);
export const APPROVAL_PRESETS = Object.freeze([
  'human',
  'independent_agent',
  'agent_then_human',
]);

const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

export class ApprovalContractError extends Error {
  constructor(message, field = '') {
    super(message);
    this.name = 'ApprovalContractError';
    this.field = field;
  }
}

function contractString(value, maximum, field, { required = false } = {}) {
  const output = String(value ?? '');
  if (required && !output.trim()) {
    throw new ApprovalContractError(`${field} is required`, field);
  }
  if (output.length > maximum) {
    throw new ApprovalContractError(`${field} is too long`, field);
  }
  return output;
}

function recordId(value, field, { required = true } = {}) {
  const output = contractString(value, 160, field, { required });
  if (!output && !required) return '';
  if (!RECORD_ID.test(output)) {
    throw new ApprovalContractError(`${field} is invalid`, field);
  }
  return output;
}

function optionalNumber(value, field, { minimum = 0, maximum = 1 } = {}) {
  if (value === undefined || value === null || value === '') return undefined;
  const output = Number(value);
  if (!Number.isFinite(output) || output < minimum || output > maximum) {
    throw new ApprovalContractError(`${field} is invalid`, field);
  }
  return output;
}

function requiredInteger(value, field, { minimum, maximum }) {
  const output = Number(value);
  if (!Number.isSafeInteger(output) || output < minimum || output > maximum) {
    throw new ApprovalContractError(`${field} is invalid`, field);
  }
  return output;
}

function stringArray(value, {
  field,
  maximumItems = 32,
  maximumLength = 160,
  recordIds = false,
} = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ApprovalContractError(`${field} must be an array`, field);
  }
  const output = [];
  const seen = new Set();
  for (const raw of value.slice(0, maximumItems)) {
    const item = recordIds
      ? recordId(raw, field)
      : contractString(raw, maximumLength, field, { required: true });
    if (seen.has(item)) continue;
    seen.add(item);
    output.push(item);
  }
  return output;
}

function defaultHumanSlot() {
  return {
    slot_id: 'human-owner',
    principal_type: 'human',
    principal_id: 'local-owner',
    role: 'owner',
    authority: 'workflow',
    required: true,
    distinct_from_requester: false,
  };
}

function defaultAgentSlot(agentId = '') {
  return {
    slot_id: 'independent-reviewer',
    principal_type: 'agent',
    principal_id: String(agentId || ''),
    role: 'independent_reviewer',
    authority: 'workflow',
    required: true,
    distinct_from_requester: true,
    selector: {
      capabilities: ['independent_review'],
      minimum_assurance: 'advanced',
    },
  };
}

export function defaultApprovalPolicy(preset = 'human', { agentId = '' } = {}) {
  if (preset === 'independent_agent') {
    return {
      schema_version: APPROVAL_CONTRACT_VERSION,
      preset,
      strategy: 'all',
      quorum: 1,
      approvers: [defaultAgentSlot(agentId)],
      on_abstain: 'escalate',
      on_timeout: 'block',
    };
  }
  if (preset === 'agent_then_human') {
    return {
      schema_version: APPROVAL_CONTRACT_VERSION,
      preset,
      strategy: 'sequence',
      quorum: 2,
      approvers: [defaultAgentSlot(agentId), defaultHumanSlot()],
      on_abstain: 'escalate',
      on_timeout: 'block',
    };
  }
  return {
    schema_version: APPROVAL_CONTRACT_VERSION,
    preset: 'human',
    strategy: 'all',
    quorum: 1,
    approvers: [defaultHumanSlot()],
    on_abstain: 'escalate',
    on_timeout: 'block',
  };
}

function normalizeSelector(value, field) {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApprovalContractError(`${field} must be an object`, field);
  }
  const capabilities = stringArray(value.capabilities, {
    field: `${field}.capabilities`,
    maximumItems: 16,
    maximumLength: 80,
  });
  const minimumAssurance = contractString(
    value.minimum_assurance || '',
    40,
    `${field}.minimum_assurance`,
  );
  const output = {};
  if (capabilities.length) output.capabilities = capabilities;
  if (minimumAssurance) output.minimum_assurance = minimumAssurance;
  return Object.keys(output).length ? output : undefined;
}

export function normalizeApprovalPolicy(value) {
  const source = value === undefined || value === null
    ? defaultApprovalPolicy()
    : value;
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new ApprovalContractError('approval_policy must be an object', 'approval_policy');
  }
  const strategy = contractString(
    source.strategy || 'all',
    20,
    'approval_policy.strategy',
    { required: true },
  );
  if (!APPROVAL_STRATEGIES.includes(strategy)) {
    throw new ApprovalContractError(
      'approval_policy.strategy is unsupported',
      'approval_policy.strategy',
    );
  }
  const preset = APPROVAL_PRESETS.includes(source.preset) ? source.preset : 'human';
  if (!Array.isArray(source.approvers) || !source.approvers.length || source.approvers.length > 8) {
    throw new ApprovalContractError(
      'approval_policy.approvers must contain 1 to 8 entries',
      'approval_policy.approvers',
    );
  }
  const slotIds = new Set();
  const approvers = source.approvers.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ApprovalContractError(
        'approval_policy.approvers entries must be objects',
        `approval_policy.approvers[${index}]`,
      );
    }
    const field = `approval_policy.approvers[${index}]`;
    const slotId = recordId(raw.slot_id, `${field}.slot_id`);
    if (slotIds.has(slotId)) {
      throw new ApprovalContractError(
        'approval_policy.approvers contains duplicate slot ids',
        `${field}.slot_id`,
      );
    }
    slotIds.add(slotId);
    const principalType = contractString(
      raw.principal_type,
      20,
      `${field}.principal_type`,
      { required: true },
    );
    if (!APPROVAL_PRINCIPAL_TYPES.includes(principalType)) {
      throw new ApprovalContractError(
        `${field}.principal_type is unsupported`,
        `${field}.principal_type`,
      );
    }
    const authority = contractString(
      raw.authority || 'workflow',
      20,
      `${field}.authority`,
      { required: true },
    );
    if (!APPROVAL_AUTHORITIES.includes(authority)) {
      throw new ApprovalContractError(
        `${field}.authority is unsupported`,
        `${field}.authority`,
      );
    }
    const principalId = recordId(
      raw.principal_id || '',
      `${field}.principal_id`,
      { required: false },
    );
    const role = contractString(raw.role || '', 80, `${field}.role`);
    const selector = normalizeSelector(raw.selector, `${field}.selector`);
    return {
      slot_id: slotId,
      principal_type: principalType,
      principal_id: principalId,
      role,
      authority,
      required: raw.required !== false,
      distinct_from_requester: principalType === 'agent'
        ? raw.distinct_from_requester !== false
        : false,
      ...(selector ? { selector } : {}),
    };
  });
  const defaultQuorum = strategy === 'any' ? 1 : approvers.filter((slot) => slot.required).length;
  const quorum = requiredInteger(
    source.quorum ?? defaultQuorum,
    'approval_policy.quorum',
    { minimum: 1, maximum: approvers.length },
  );
  return {
    schema_version: APPROVAL_CONTRACT_VERSION,
    preset,
    strategy,
    quorum,
    approvers,
    on_abstain: source.on_abstain === 'block' ? 'block' : 'escalate',
    on_timeout: 'block',
  };
}

function normalizePrincipal(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApprovalContractError(`${field} must be an object`, field);
  }
  const principalType = contractString(
    value.principal_type,
    20,
    `${field}.principal_type`,
    { required: true },
  );
  if (!APPROVAL_PRINCIPAL_TYPES.includes(principalType)) {
    throw new ApprovalContractError(`${field}.principal_type is unsupported`, field);
  }
  return {
    principal_type: principalType,
    principal_id: recordId(value.principal_id, `${field}.principal_id`),
    ...(value.role ? { role: contractString(value.role, 80, `${field}.role`) } : {}),
    ...(value.backend ? { backend: contractString(value.backend, 120, `${field}.backend`) } : {}),
    ...(value.model ? { model: contractString(value.model, 200, `${field}.model`) } : {}),
    ...(value.session_id
      ? { session_id: contractString(value.session_id, 160, `${field}.session_id`) }
      : {}),
  };
}

export function normalizeApprovalRequest(value) {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApprovalContractError('approval_request must be an object', 'approval_request');
  }
  const revision = requiredInteger(
    value.revision,
    'approval_request.revision',
    { minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  );
  const proposalHash = contractString(
    value.proposal_hash,
    128,
    'approval_request.proposal_hash',
    { required: true },
  );
  if (!/^[a-f0-9]{64}$/i.test(proposalHash)) {
    throw new ApprovalContractError(
      'approval_request.proposal_hash is invalid',
      'approval_request.proposal_hash',
    );
  }
  return {
    request_id: recordId(value.request_id, 'approval_request.request_id'),
    revision,
    proposal_hash: proposalHash.toLowerCase(),
    question: contractString(
      value.question,
      4_000,
      'approval_request.question',
      { required: true },
    ),
    summary: contractString(
      value.summary,
      20_000,
      'approval_request.summary',
      { required: true },
    ),
    proposed_action: contractString(
      value.proposed_action,
      20_000,
      'approval_request.proposed_action',
      { required: true },
    ),
    risk_summary: contractString(
      value.risk_summary,
      12_000,
      'approval_request.risk_summary',
      { required: true },
    ),
    evidence_node_ids: stringArray(value.evidence_node_ids, {
      field: 'approval_request.evidence_node_ids',
      maximumItems: 64,
      recordIds: true,
    }),
    requested_by: normalizePrincipal(value.requested_by, 'approval_request.requested_by'),
    requested_at: contractString(
      value.requested_at,
      80,
      'approval_request.requested_at',
      { required: true },
    ),
  };
}

export function normalizeApprovalDecision(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApprovalContractError('approval decision must be an object', 'approval_decisions');
  }
  const outcome = contractString(
    value.outcome,
    40,
    'approval_decision.outcome',
    { required: true },
  );
  if (!APPROVAL_OUTCOMES.includes(outcome)) {
    throw new ApprovalContractError(
      'approval_decision.outcome is unsupported',
      'approval_decision.outcome',
    );
  }
  const proposalHash = contractString(
    value.proposal_hash,
    128,
    'approval_decision.proposal_hash',
    { required: true },
  );
  if (!/^[a-f0-9]{64}$/i.test(proposalHash)) {
    throw new ApprovalContractError(
      'approval_decision.proposal_hash is invalid',
      'approval_decision.proposal_hash',
    );
  }
  const confidence = optionalNumber(
    value.confidence,
    'approval_decision.confidence',
  );
  return {
    decision_id: recordId(value.decision_id, 'approval_decision.decision_id'),
    request_id: recordId(value.request_id, 'approval_decision.request_id'),
    request_revision: requiredInteger(
      value.request_revision,
      'approval_decision.request_revision',
      { minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    ),
    proposal_hash: proposalHash.toLowerCase(),
    approver_slot_id: recordId(
      value.approver_slot_id,
      'approval_decision.approver_slot_id',
    ),
    principal: normalizePrincipal(value.principal, 'approval_decision.principal'),
    outcome,
    rationale: contractString(value.rationale || '', 20_000, 'approval_decision.rationale'),
    findings: stringArray(value.findings, {
      field: 'approval_decision.findings',
      maximumItems: 32,
      maximumLength: 2_000,
    }),
    evidence_node_ids: stringArray(value.evidence_node_ids, {
      field: 'approval_decision.evidence_node_ids',
      maximumItems: 64,
      recordIds: true,
    }),
    ...(confidence === undefined ? {} : { confidence }),
    decided_at: contractString(
      value.decided_at,
      80,
      'approval_decision.decided_at',
      { required: true },
    ),
  };
}

export function normalizeApprovalDecisions(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 128) {
    throw new ApprovalContractError(
      'approval_decisions must contain at most 128 entries',
      'approval_decisions',
    );
  }
  const decisionIds = new Set();
  return value.map((decision) => {
    const normalized = normalizeApprovalDecision(decision);
    if (decisionIds.has(normalized.decision_id)) {
      throw new ApprovalContractError(
        'approval_decisions contains duplicate decision ids',
        'approval_decisions',
      );
    }
    decisionIds.add(normalized.decision_id);
    return normalized;
  });
}

function currentDecisionMap(policy, request, decisions) {
  const slots = new Set(policy.approvers.map((slot) => slot.slot_id));
  const current = new Map();
  for (const decision of decisions) {
    if (
      decision.request_id !== request.request_id
      || decision.request_revision !== request.revision
      || decision.proposal_hash !== request.proposal_hash
      || !slots.has(decision.approver_slot_id)
    ) {
      continue;
    }
    current.set(decision.approver_slot_id, decision);
  }
  return current;
}

function sequenceState(policy, current) {
  let escalated = false;
  for (let index = 0; index < policy.approvers.length; index += 1) {
    const slot = policy.approvers[index];
    if (!slot.required) continue;
    const decision = current.get(slot.slot_id);
    if (!decision) {
      return {
        status: escalated ? 'escalated' : 'waiting',
        nextSlots: [slot],
        escalated,
      };
    }
    if (decision.outcome === 'approve') continue;
    if (decision.outcome === 'changes_requested') {
      return { status: 'changes_requested', nextSlots: [], escalated };
    }
    if (decision.outcome === 'reject') {
      return { status: 'rejected', nextSlots: [], escalated };
    }
    if (decision.outcome === 'abstain') {
      const laterHuman = policy.approvers.slice(index + 1).find(
        (candidate) => candidate.required && candidate.principal_type === 'human',
      );
      if (policy.on_abstain === 'escalate' && laterHuman) {
        escalated = true;
        continue;
      }
      return { status: 'escalated', nextSlots: [], escalated: true };
    }
  }
  return { status: 'approved', nextSlots: [], escalated };
}

function parallelState(policy, current) {
  const required = policy.approvers.filter((slot) => slot.required);
  const decisions = required.map((slot) => current.get(slot.slot_id)).filter(Boolean);
  const pending = required.filter((slot) => !current.has(slot.slot_id));
  const approvals = decisions.filter((decision) => decision.outcome === 'approve').length;
  const changes = decisions.filter((decision) => decision.outcome === 'changes_requested').length;
  const rejects = decisions.filter((decision) => decision.outcome === 'reject').length;
  const abstains = decisions.filter((decision) => decision.outcome === 'abstain').length;

  if (policy.strategy === 'any' && approvals > 0) {
    return { status: 'approved', nextSlots: [], escalated: abstains > 0 };
  }
  if (policy.strategy === 'quorum' && approvals >= policy.quorum) {
    return { status: 'approved', nextSlots: [], escalated: abstains > 0 };
  }
  if (policy.strategy === 'all' && approvals === required.length) {
    return { status: 'approved', nextSlots: [], escalated: false };
  }
  if (policy.strategy === 'all' && rejects) {
    return { status: 'rejected', nextSlots: [], escalated: abstains > 0 };
  }
  if (policy.strategy === 'all' && changes) {
    return { status: 'changes_requested', nextSlots: [], escalated: abstains > 0 };
  }
  if (pending.length) {
    if (policy.strategy === 'quorum' && approvals + pending.length < policy.quorum) {
      if (changes) return { status: 'changes_requested', nextSlots: [], escalated: abstains > 0 };
      if (rejects) return { status: 'rejected', nextSlots: [], escalated: abstains > 0 };
      return { status: 'escalated', nextSlots: [], escalated: true };
    }
    return {
      status: abstains && policy.on_abstain === 'escalate' ? 'escalated' : 'waiting',
      nextSlots: pending,
      escalated: abstains > 0,
    };
  }
  if (changes) return { status: 'changes_requested', nextSlots: [], escalated: abstains > 0 };
  if (rejects) return { status: 'rejected', nextSlots: [], escalated: abstains > 0 };
  if (abstains) return { status: 'escalated', nextSlots: [], escalated: true };
  return { status: 'waiting', nextSlots: required, escalated: false };
}

export function evaluateApproval(data = {}) {
  const policy = normalizeApprovalPolicy(data.approval_policy);
  const request = normalizeApprovalRequest(data.approval_request);
  const decisions = normalizeApprovalDecisions(data.approval_decisions);
  if (!request) {
    return {
      status: 'ready',
      approvals: 0,
      required: policy.strategy === 'quorum'
        ? policy.quorum
        : policy.approvers.filter((slot) => slot.required).length,
      decisions: [],
      next_slots: [],
      escalated: false,
    };
  }
  const current = currentDecisionMap(policy, request, decisions);
  const state = policy.strategy === 'sequence'
    ? sequenceState(policy, current)
    : parallelState(policy, current);
  return {
    status: state.status,
    approvals: [...current.values()].filter((decision) => decision.outcome === 'approve').length,
    required: policy.strategy === 'any'
      ? 1
      : policy.strategy === 'quorum'
        ? policy.quorum
        : policy.approvers.filter((slot) => slot.required).length,
    decisions: [...current.values()],
    next_slots: state.nextSlots,
    escalated: state.escalated,
  };
}

export function approvalStatus(data = {}) {
  return evaluateApproval(data).status;
}

export function approvalPolicyAgentSlots(policyValue) {
  return normalizeApprovalPolicy(policyValue).approvers.filter(
    (slot) => slot.principal_type === 'agent',
  );
}

export function resetApprovalRuntimeData(data = {}) {
  const output = { ...data };
  delete output.approval_request;
  delete output.approval_decisions;
  delete output.approval_status;
  delete output.approval_requester_dispatch;
  delete output.approval_dispatches;
  delete output.approval_history;
  return output;
}
