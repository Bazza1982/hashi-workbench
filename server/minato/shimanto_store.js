import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  SHIMANTO_GROUP_CONTRACT,
  SHIMANTO_PROPOSAL_CONTRACT,
  normalizeShimantoGroup,
} from '../../shared/shimanto_contract.js';
import { matchesNamespacedContract } from '../../shared/namespaced_contract.js';
import { writeAtomicJson } from '../canvas/agent/sidecar_storage.js';

const STORE_SCHEMA = 'hashi_shimanto_store/v1';
const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_GROUPS = 500;
const MAX_PENDING_PROPOSALS = 500;
const MAX_TERMINAL_PROPOSALS = 500;
const STATUS_PRIORITY = Object.freeze([
  'blocked', 'attention', 'running', 'pending', 'complete', 'unknown',
]);

function storeError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  error.rpcMessage = status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'INVALID_PARAMS';
  error.rpcData = { code };
  return error;
}

function initialState() {
  return { schema: STORE_SCHEMA, revision: 0, groups: [], proposals: [] };
}

function publicProposal(proposal) {
  return structuredClone({
    schema: proposal.schema,
    proposal_id: proposal.proposal_id,
    status: proposal.status,
    base_revision: proposal.base_revision,
    ...(proposal.group ? { group: proposal.group } : {}),
    created_at: proposal.created_at,
    expires_at: proposal.expires_at,
    proposed_by: proposal.proposed_by,
    ...(proposal.applied_at ? { applied_at: proposal.applied_at } : {}),
    ...(proposal.discarded_at ? { discarded_at: proposal.discarded_at } : {}),
  });
}

function compactProposals(proposals) {
  const pending = proposals.filter((proposal) => proposal.status === 'pending');
  const terminal = proposals.filter((proposal) => proposal.status !== 'pending')
    .slice(-MAX_TERMINAL_PROPOSALS)
    .map((proposal) => ({
      schema: proposal.schema,
      proposal_id: proposal.proposal_id,
      status: proposal.status,
      base_revision: proposal.base_revision,
      project: proposal.group?.project || proposal.project || '',
      group_id: proposal.group?.id || proposal.group_id || '',
      created_at: proposal.created_at,
      expires_at: proposal.expires_at,
      proposed_by: proposal.proposed_by,
      ...(proposal.applied_at ? { applied_at: proposal.applied_at } : {}),
      ...(proposal.discarded_at ? { discarded_at: proposal.discarded_at } : {}),
    }));
  return [...terminal, ...pending];
}

function expireProposals(proposals, now) {
  const nowMs = Date.parse(now);
  return proposals.map((proposal) => (
    proposal.status === 'pending' && Date.parse(proposal.expires_at) <= nowMs
      ? { ...proposal, status: 'expired' }
      : proposal
  ));
}

function deriveState(values) {
  const states = values.map((value) => String(value || 'unknown').toLowerCase());
  return STATUS_PRIORITY.find((candidate) => states.includes(candidate)) || 'unknown';
}

export class ShimantoStore {
  constructor({ root, now, statusResolver, events = null, debugLog = null } = {}) {
    const value = String(root || '').trim();
    if (!value) throw new TypeError('ShimantoStore requires root');
    this.file = path.join(path.resolve(value), 'shimanto.json');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.statusResolver = typeof statusResolver === 'function'
      ? statusResolver
      : () => 'unknown';
    this.events = events;
    this.debugLog = debugLog;
  }

  #read() {
    let state = initialState();
    if (fs.existsSync(this.file)) {
      try { state = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
      catch { throw storeError('SHIMANTO_STORE_INVALID', 'Shimanto state is invalid.', 500); }
    }
    if (!matchesNamespacedContract(state?.schema, STORE_SCHEMA)
      || !Array.isArray(state.groups) || !Array.isArray(state.proposals)) {
      throw storeError('SHIMANTO_STORE_INVALID', 'Shimanto state is invalid.', 500);
    }
    return { ...state, schema: STORE_SCHEMA };
  }

  #write(state) {
    writeAtomicJson(this.file, state);
  }

  #withStatus(group) {
    const statuses = group.members.map((member) => {
      try { return this.statusResolver(member, group); } catch { return 'unknown'; }
    });
    return normalizeShimantoGroup({
      ...group,
      status: {
        state: deriveState(statuses),
        derived_at: this.now(),
        source_count: statuses.length,
      },
    });
  }

  list({ project = '' } = {}) {
    const selected = String(project || '').trim().toLowerCase();
    return this.#read().groups
      .filter((group) => !selected || group.project.toLowerCase() === selected)
      .map((group) => this.#withStatus(group));
  }

  get(id) {
    const group = this.#read().groups.find((candidate) => candidate.id === id);
    if (!group) throw storeError('SHIMANTO_GROUP_NOT_FOUND', 'Shimanto group was not found.', 404);
    return this.#withStatus(group);
  }

  listProposals({ project = '', status = '' } = {}) {
    const nowMs = Date.parse(this.now());
    const selected = String(project || '').trim().toLowerCase();
    return this.#read().proposals
      .map((proposal) => (
        proposal.status === 'pending' && Date.parse(proposal.expires_at) <= nowMs
          ? { ...proposal, status: 'expired' }
          : proposal
      ))
      .filter((proposal) => !selected || String(
        proposal.group?.project || proposal.project || '',
      ).toLowerCase() === selected)
      .filter((proposal) => !status || proposal.status === status)
      .map(publicProposal);
  }

  getProposal(proposalId) {
    const proposal = this.listProposals().find((candidate) => candidate.proposal_id === proposalId);
    if (!proposal) throw storeError('SHIMANTO_PROPOSAL_NOT_FOUND', 'Shimanto proposal was not found.', 404);
    return proposal;
  }

  propose({ group, expected_revision } = {}, context = {}) {
    const state = this.#read();
    state.proposals = compactProposals(expireProposals(state.proposals, this.now()));
    if (state.proposals.filter((proposal) => proposal.status === 'pending').length >= MAX_PENDING_PROPOSALS) {
      throw storeError('SHIMANTO_PROPOSAL_LIMIT', 'Too many Shimanto proposals are pending.', 409);
    }
    if (expected_revision !== undefined && Number(expected_revision) !== state.revision) {
      throw storeError('SHIMANTO_REVISION_CONFLICT', 'Shimanto state changed before proposal creation.', 409);
    }
    const normalized = normalizeShimantoGroup(group, { allowMissingId: true });
    const existing = normalized.id
      ? state.groups.find((candidate) => candidate.id === normalized.id)
      : null;
    if (normalized.id && !existing) {
      throw storeError('SHIMANTO_GROUP_NOT_FOUND', 'Shimanto group was not found.', 404);
    }
    const now = this.now();
    const proposedGroup = normalizeShimantoGroup({
      ...normalized,
      id: normalized.id || `shimanto-${crypto.randomUUID()}`,
      revision: existing ? existing.revision + 1 : 1,
      created_at: existing?.created_at || now,
      updated_at: now,
    });
    const proposal = {
      schema: SHIMANTO_PROPOSAL_CONTRACT,
      proposal_id: `sprop-${crypto.randomUUID()}`,
      status: 'pending',
      base_revision: state.revision,
      group: proposedGroup,
      created_at: now,
      expires_at: new Date(Date.parse(now) + PROPOSAL_TTL_MS).toISOString(),
      proposed_by: {
        principal_type: String(context?.caller?.principal_type || 'unknown').slice(0, 40),
        principal_id: String(context?.caller?.principal_id || 'unknown').slice(0, 160),
      },
    };
    state.proposals.push(proposal);
    this.#write(state);
    this.events?.publish?.({
      type: 'minato.surface.invalidated', proposal_id: proposal.proposal_id,
      reason: 'shimanto_proposal_created',
    });
    this.debugLog?.record?.('minato.shimanto.proposal.created', {
      proposal_id: proposal.proposal_id,
      group_id: proposedGroup.id,
      mode: proposedGroup.mode,
      member_count: proposedGroup.members.length,
      base_revision: state.revision,
    });
    return publicProposal(proposal);
  }

  apply(proposalId, { confirmed = false, expected_revision } = {}) {
    if (confirmed !== true) {
      throw storeError('SHIMANTO_CONFIRMATION_REQUIRED', 'Explicit owner confirmation is required.');
    }
    const state = this.#read();
    const proposal = state.proposals.find((candidate) => candidate.proposal_id === proposalId);
    if (!proposal) throw storeError('SHIMANTO_PROPOSAL_NOT_FOUND', 'Shimanto proposal was not found.', 404);
    if (proposal.status !== 'pending' || Date.parse(proposal.expires_at) <= Date.parse(this.now())) {
      throw storeError('SHIMANTO_PROPOSAL_NOT_PENDING', 'Shimanto proposal is not pending.', 409);
    }
    const expected = expected_revision === undefined ? proposal.base_revision : Number(expected_revision);
    if (expected !== state.revision || proposal.base_revision !== state.revision) {
      throw storeError('SHIMANTO_REVISION_CONFLICT', 'Shimanto state changed before proposal approval.', 409);
    }
    const index = state.groups.findIndex((candidate) => candidate.id === proposal.group.id);
    if (index < 0 && state.groups.length >= MAX_GROUPS) {
      throw storeError('SHIMANTO_GROUP_LIMIT', 'The Shimanto group limit was reached.', 409);
    }
    if (index < 0) state.groups.push(proposal.group);
    else state.groups[index] = proposal.group;
    state.revision += 1;
    proposal.status = 'applied';
    proposal.applied_at = this.now();
    state.proposals = compactProposals(state.proposals);
    this.#write(state);
    this.events?.publish?.({
      type: 'minato.surface.invalidated',
      proposal_id: proposal.proposal_id,
      revision: state.revision,
      reason: 'shimanto_changed',
    });
    this.debugLog?.record?.('minato.shimanto.proposal.applied', {
      proposal_id: proposal.proposal_id,
      group_id: proposal.group.id,
      revision: state.revision,
      member_count: proposal.group.members.length,
    });
    return { group: this.#withStatus(proposal.group), revision: state.revision };
  }

  discard(proposalId) {
    const state = this.#read();
    const proposal = state.proposals.find((candidate) => candidate.proposal_id === proposalId);
    if (!proposal) throw storeError('SHIMANTO_PROPOSAL_NOT_FOUND', 'Shimanto proposal was not found.', 404);
    if (proposal.status !== 'pending') {
      throw storeError('SHIMANTO_PROPOSAL_NOT_PENDING', 'Shimanto proposal is not pending.', 409);
    }
    proposal.status = 'discarded';
    proposal.discarded_at = this.now();
    const output = publicProposal(proposal);
    state.proposals = compactProposals(state.proposals);
    this.#write(state);
    this.events?.publish?.({
      type: 'minato.surface.invalidated', proposal_id: proposal.proposal_id,
      reason: 'shimanto_proposal_discarded',
    });
    return output;
  }

  revision() {
    return this.#read().revision;
  }
}

export { SHIMANTO_GROUP_CONTRACT };
