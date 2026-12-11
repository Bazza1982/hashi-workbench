import { MINATO_PROFILE_DRAFT_JSON_SCHEMA } from '../../../shared/minato_profile_contract.js';

function auditProjection({ args, result }) {
  const draft = args?.draft || {};
  return {
    argument_keys: Object.keys(args || {}).sort(),
    ...(args?.proposal_id ? { proposal_id: String(args.proposal_id).slice(0, 160) } : {}),
    ...(draft.base_profile_id ? { base_profile_id: String(draft.base_profile_id).slice(0, 160) } : {}),
    ...(draft.device ? { device: String(draft.device).slice(0, 40) } : {}),
    ...(draft.density ? { density: String(draft.density).slice(0, 40) } : {}),
    ...(Array.isArray(draft.view_order) ? { view_count: draft.view_order.length } : {}),
    ...(Array.isArray(draft.hidden_views) ? { hidden_view_count: draft.hidden_views.length } : {}),
    ...(Array.isArray(draft.source_refs) ? { source_ref_count: draft.source_refs.length } : {}),
    ...(Array.isArray(result?.profiles) ? { result_count: result.profiles.length } : {}),
  };
}

export function createMinatoProfileProvider({ store } = {}) {
  if (!store || typeof store.propose !== 'function' || typeof store.listProfiles !== 'function') {
    throw new TypeError('Minato profile provider requires a store');
  }
  return Object.freeze({
    id: 'profile',
    version: '1.0.0',
    health: () => true,
    tools: Object.freeze([
      {
        name: 'minato_surface_profile_list',
        description: 'List semantic Minato profiles; profiles never contain React, CSS, URLs, or commands.',
        inputSchema: { type: 'object', additionalProperties: false, properties: {} },
        outputSchema: { type: 'object' },
        permission: 'minato.profile.read',
        risk: 'read',
        auditProjection,
        handler: (_args, context) => ({
          profiles: store.listProfiles(),
          selected: store.selected(context?.session?.active_project || ''),
        }),
      },
      {
        name: 'minato_surface_propose',
        description: 'Compile understood intent into a reviewable semantic Surface Profile proposal.',
        inputSchema: {
          type: 'object', additionalProperties: false, required: ['draft'],
          properties: { draft: MINATO_PROFILE_DRAFT_JSON_SCHEMA },
        },
        outputSchema: { type: 'object' },
        permission: 'minato.profile.propose',
        risk: 'proposal',
        auditProjection,
        handler: (args, context) => store.propose({
          ...args.draft,
          project: args.draft.project || context?.session?.active_project || '',
        }, context),
      },
      {
        name: 'minato_surface_proposal_list',
        description: 'List semantic Surface Profile proposals awaiting review.',
        inputSchema: {
          type: 'object', additionalProperties: false,
          properties: {
            project: { type: 'string', maxLength: 240 },
            status: { type: 'string', enum: ['pending', 'applied', 'discarded', 'expired'] },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'minato.profile.read',
        risk: 'read-sensitive',
        auditProjection,
        handler: (args, context) => ({ proposals: store.listProposals({
          ...args,
          project: args?.project || context?.session?.active_project || '',
        }) }),
      },
      {
        name: 'minato_surface_proposal_read',
        description: 'Read one semantic Surface Profile proposal and its bounded preview.',
        inputSchema: {
          type: 'object', additionalProperties: false, required: ['proposal_id'],
          properties: { proposal_id: { type: 'string', minLength: 1, maxLength: 160 } },
        },
        outputSchema: { type: 'object' },
        permission: 'minato.profile.read',
        risk: 'read-sensitive',
        auditProjection,
        handler: (args) => store.getProposal(args.proposal_id),
      },
    ]),
  });
}
