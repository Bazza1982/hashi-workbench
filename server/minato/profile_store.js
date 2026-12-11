import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  MINATO_PROFILE_CONTRACT,
  MINATO_SURFACE_PROPOSAL_CONTRACT,
  normalizeMinatoProfile,
  normalizeMinatoProfileDraft,
} from '../../shared/minato_profile_contract.js';
import { matchesNamespacedContract } from '../../shared/namespaced_contract.js';
import {
  MINATO_SURFACE_CUSTOM_PROFILE_LIMIT,
} from '../../shared/minato_surface_v2_contract.js';
import { writeAtomicJson } from '../canvas/agent/sidecar_storage.js';
import {
  BUILT_IN_MINATO_PROFILES,
  DEFAULT_MINATO_PROFILE_ID,
} from './profiles.js';

const STORE_SCHEMA = 'hashi_minato_profile_store/v1';
const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// The store keeps the 200-custom capacity it always accepted; the manifest
// contract leaves room for the built-in Profiles beside them, so a full store
// still projects a valid manifest.
const MAX_CUSTOM_PROFILES = MINATO_SURFACE_CUSTOM_PROFILE_LIMIT;
const MAX_PENDING_PROPOSALS = 500;
const MAX_TERMINAL_PROPOSALS = 500;

function initialState() {
  return { schema: STORE_SCHEMA, revision: 0, profiles: [], selections: {}, proposals: [] };
}
function profileError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  error.rpcMessage = status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'INVALID_PARAMS';
  error.rpcData = { code };
  return error;
}
function selectionKey(project) {
  return String(project || '').trim() || '$workspace';
}
function publicProposal(value) {
  return structuredClone({
    schema: value.schema,
    proposal_id: value.proposal_id,
    status: value.status,
    base_revision: value.base_revision,
    ...(value.draft ? { draft: value.draft, preview: value.preview } : {}),
    created_at: value.created_at,
    expires_at: value.expires_at,
    proposed_by: value.proposed_by,
    ...(value.applied_at ? { applied_at: value.applied_at } : {}),
    ...(value.discarded_at ? { discarded_at: value.discarded_at } : {}),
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
      project: proposal.draft?.project || proposal.project || '',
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

export class MinatoProfileStore {
  constructor({ root, now, events = null, debugLog = null } = {}) {
    const value = String(root || '').trim();
    if (!value) throw new TypeError('MinatoProfileStore requires root');
    this.file = path.join(path.resolve(value), 'surface_profiles.json');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.events = events;
    this.debugLog = debugLog;
  }
  #read() {
    let state = initialState();
    if (fs.existsSync(this.file)) {
      try { state = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
      catch { throw profileError('MINATO_PROFILE_STORE_INVALID', 'Minato profile state is invalid.', 500); }
    }
    if (!matchesNamespacedContract(state?.schema, STORE_SCHEMA) || !Array.isArray(state.profiles)
      || !Array.isArray(state.proposals) || !state.selections) {
      throw profileError('MINATO_PROFILE_STORE_INVALID', 'Minato profile state is invalid.', 500);
    }
    return { ...state, schema: STORE_SCHEMA };
  }
  #write(state) { writeAtomicJson(this.file, state); }
  listProfiles() {
    return [...BUILT_IN_MINATO_PROFILES, ...this.#read().profiles.map(normalizeMinatoProfile)];
  }
  getProfile(id) {
    const profile = this.listProfiles().find((candidate) => candidate.id === id);
    if (!profile) throw profileError('MINATO_PROFILE_NOT_FOUND', 'Minato profile was not found.', 404);
    return profile;
  }
  selected(project = '') {
    const state = this.#read();
    const profileId = state.selections[selectionKey(project)] || DEFAULT_MINATO_PROFILE_ID;
    let profile;
    try { profile = this.getProfile(profileId); } catch { profile = this.getProfile(DEFAULT_MINATO_PROFILE_ID); }
    return { profile, revision: state.revision };
  }
  select(profileId, { project = '', expected_revision } = {}) {
    const state = this.#read();
    if (expected_revision !== undefined && Number(expected_revision) !== state.revision) {
      throw profileError('MINATO_PROFILE_REVISION_CONFLICT', 'Minato profile selection changed.', 409);
    }
    const profile = this.getProfile(profileId);
    state.selections[selectionKey(project)] = profile.id;
    state.revision += 1;
    this.#write(state);
    this.events?.publish?.({
      type: 'minato.surface.invalidated', profile_id: profile.id,
      revision: state.revision, reason: 'profile_selected',
    });
    this.debugLog?.record?.('minato.profile.selected', {
      profile_id: profile.id, profile_source: profile.source, revision: state.revision,
      has_project: Boolean(String(project || '').trim()),
    });
    return { profile, revision: state.revision };
  }
  propose(rawDraft, context = {}) {
    const state = this.#read();
    state.proposals = compactProposals(expireProposals(state.proposals, this.now()));
    if (state.proposals.filter((proposal) => proposal.status === 'pending').length >= MAX_PENDING_PROPOSALS) {
      throw profileError('MINATO_SURFACE_PROPOSAL_LIMIT', 'Too many Surface proposals are pending.', 409);
    }
    const normalizedDraft = normalizeMinatoProfileDraft(rawDraft);
    const baseProfile = this.getProfile(normalizedDraft.base_profile_id);
    const draft = Object.freeze({
      ...normalizedDraft,
      view_order: Object.hasOwn(rawDraft || {}, 'view_order')
        ? normalizedDraft.view_order : baseProfile.view_order,
      hidden_views: Object.hasOwn(rawDraft || {}, 'hidden_views')
        ? normalizedDraft.hidden_views : baseProfile.hidden_views,
      emphasis: Object.hasOwn(rawDraft || {}, 'emphasis')
        ? normalizedDraft.emphasis : baseProfile.emphasis,
      module_order: Object.hasOwn(rawDraft || {}, 'module_order')
        ? normalizedDraft.module_order : baseProfile.module_order || [],
      hidden_modules: Object.hasOwn(rawDraft || {}, 'hidden_modules')
        ? normalizedDraft.hidden_modules : baseProfile.hidden_modules || [],
      module_emphasis: Object.hasOwn(rawDraft || {}, 'module_emphasis')
        ? normalizedDraft.module_emphasis : baseProfile.module_emphasis || [],
      density: Object.hasOwn(rawDraft || {}, 'density')
        ? normalizedDraft.density : baseProfile.density,
      device: Object.hasOwn(rawDraft || {}, 'device')
        ? normalizedDraft.device : baseProfile.device,
      accessibility: Object.hasOwn(rawDraft || {}, 'accessibility')
        ? normalizedDraft.accessibility : baseProfile.accessibility,
    });
    const now = this.now();
    const proposal = {
      schema: MINATO_SURFACE_PROPOSAL_CONTRACT,
      proposal_id: `mprop-${crypto.randomUUID()}`,
      status: 'pending',
      base_revision: state.revision,
      draft,
      preview: {
        profile_schema: MINATO_PROFILE_CONTRACT,
        base_profile_id: draft.base_profile_id,
        visible_view_count: Math.max(0, draft.view_order.length - draft.hidden_views.length),
        hidden_view_count: draft.hidden_views.length,
        emphasis_count: draft.emphasis.length,
        module_order_count: draft.module_order.length,
        hidden_module_count: draft.hidden_modules.length,
        module_emphasis_count: draft.module_emphasis.length,
        source_ref_count: draft.source_refs.length,
        density: draft.density,
        device: draft.device,
        accessibility: draft.accessibility,
      },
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
      reason: 'surface_proposal_created',
    });
    this.debugLog?.record?.('minato.surface.proposal.created', {
      proposal_id: proposal.proposal_id,
      base_revision: state.revision,
      visible_view_count: proposal.preview.visible_view_count,
      hidden_view_count: proposal.preview.hidden_view_count,
      source_ref_count: proposal.preview.source_ref_count,
      device: draft.device,
      density: draft.density,
    });
    return publicProposal(proposal);
  }
  listProposals({ project = '', status = '' } = {}) {
    const selected = String(project || '').trim().toLowerCase();
    const nowMs = Date.parse(this.now());
    return this.#read().proposals
      .map((proposal) => (
        proposal.status === 'pending' && Date.parse(proposal.expires_at) <= nowMs
          ? { ...proposal, status: 'expired' }
          : proposal
      ))
      .filter((proposal) => !selected || String(
        proposal.draft?.project || proposal.project || '',
      ).toLowerCase() === selected)
      .filter((proposal) => !status || proposal.status === status)
      .map(publicProposal);
  }
  getProposal(id) {
    const value = this.listProposals().find((proposal) => proposal.proposal_id === id);
    if (!value) throw profileError('MINATO_SURFACE_PROPOSAL_NOT_FOUND', 'Surface proposal was not found.', 404);
    return value;
  }
  apply(proposalId, { confirmed = false, expected_revision } = {}) {
    if (confirmed !== true) {
      throw profileError('MINATO_CONFIRMATION_REQUIRED', 'Explicit owner confirmation is required.');
    }
    const state = this.#read();
    const proposal = state.proposals.find((candidate) => candidate.proposal_id === proposalId);
    if (!proposal) throw profileError('MINATO_SURFACE_PROPOSAL_NOT_FOUND', 'Surface proposal was not found.', 404);
    if (proposal.status !== 'pending' || Date.parse(proposal.expires_at) <= Date.parse(this.now())) {
      throw profileError('MINATO_SURFACE_PROPOSAL_NOT_PENDING', 'Surface proposal is not pending.', 409);
    }
    const expected = expected_revision === undefined ? proposal.base_revision : Number(expected_revision);
    if (expected !== state.revision || proposal.base_revision !== state.revision) {
      throw profileError('MINATO_PROFILE_REVISION_CONFLICT', 'Profile state changed before approval.', 409);
    }
    if (state.profiles.length >= MAX_CUSTOM_PROFILES) {
      throw profileError(
        'MINATO_PROFILE_LIMIT',
        `The custom Surface Profile limit was reached (${MAX_CUSTOM_PROFILES}).`,
        409,
      );
    }
    const now = this.now();
    const profile = normalizeMinatoProfile({
      ...proposal.draft,
      id: `profile-${crypto.randomUUID()}`,
      source: 'proposal',
      created_at: now,
      created_by: proposal.proposed_by.principal_id,
    });
    state.profiles.push(profile);
    state.selections[selectionKey(proposal.draft.project)] = profile.id;
    state.revision += 1;
    proposal.status = 'applied';
    proposal.applied_at = now;
    state.proposals = compactProposals(state.proposals);
    this.#write(state);
    this.events?.publish?.({
      type: 'minato.surface.invalidated', proposal_id: proposal.proposal_id,
      profile_id: profile.id, revision: state.revision, reason: 'surface_proposal_applied',
    });
    this.debugLog?.record?.('minato.surface.proposal.applied', {
      proposal_id: proposal.proposal_id, profile_id: profile.id,
      revision: state.revision, source_ref_count: proposal.draft.source_refs.length,
    });
    return { profile, revision: state.revision };
  }
  discard(proposalId) {
    const state = this.#read();
    const proposal = state.proposals.find((candidate) => candidate.proposal_id === proposalId);
    if (!proposal) throw profileError('MINATO_SURFACE_PROPOSAL_NOT_FOUND', 'Surface proposal was not found.', 404);
    if (proposal.status !== 'pending') {
      throw profileError('MINATO_SURFACE_PROPOSAL_NOT_PENDING', 'Surface proposal is not pending.', 409);
    }
    proposal.status = 'discarded';
    proposal.discarded_at = this.now();
    const output = publicProposal(proposal);
    state.proposals = compactProposals(state.proposals);
    this.#write(state);
    this.events?.publish?.({
      type: 'minato.surface.invalidated', proposal_id: proposal.proposal_id,
      reason: 'surface_proposal_discarded',
    });
    return output;
  }
}
