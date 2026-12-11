import { SHIMANTO_GROUP_DRAFT_JSON_SCHEMA } from '../../../shared/shimanto_contract.js';

function auditProjection({ args, result }) {
  return {
    argument_keys: Object.keys(args || {}).sort(),
    ...(args?.group?.id ? { group_id: String(args.group.id).slice(0, 160) } : {}),
    ...(args?.proposal_id ? { proposal_id: String(args.proposal_id).slice(0, 160) } : {}),
    ...(args?.group?.mode ? { mode: String(args.group.mode).slice(0, 40) } : {}),
    ...(Array.isArray(args?.group?.members) ? { member_count: args.group.members.length } : {}),
    ...(Array.isArray(result?.groups) ? { result_count: result.groups.length } : {}),
  };
}

export function createMinatoShimantoProvider({ store } = {}) {
  if (!store || typeof store.list !== 'function' || typeof store.propose !== 'function') {
    throw new TypeError('Minato Shimanto provider requires a store');
  }
  return Object.freeze({
    id: 'shimanto',
    version: '1.0.0',
    health: () => true,
    tools: Object.freeze([
      {
        name: 'shimanto_group_list',
        description: 'List first-class Shimanto phase, work-package, and collection groups.',
        inputSchema: {
          type: 'object', additionalProperties: false,
          properties: { project: { type: 'string', maxLength: 240 } },
        },
        outputSchema: { type: 'object' },
        permission: 'shimanto.read',
        risk: 'read-sensitive',
        auditProjection,
        handler: (args, context) => ({
          groups: store.list({ project: args?.project || context?.session?.active_project || '' }),
          revision: store.revision(),
        }),
      },
      {
        name: 'shimanto_group_read',
        description: 'Read one first-class Shimanto group with provider-derived status.',
        inputSchema: {
          type: 'object', additionalProperties: false, required: ['group_id'],
          properties: { group_id: { type: 'string', minLength: 1, maxLength: 160 } },
        },
        outputSchema: { type: 'object' },
        permission: 'shimanto.read',
        risk: 'read-sensitive',
        auditProjection,
        handler: (args) => store.get(args.group_id),
      },
      {
        name: 'shimanto_group_propose',
        description: 'Create a reviewable Shimanto mutation proposal; this never mutates a group.',
        inputSchema: {
          type: 'object', additionalProperties: false, required: ['group'],
          properties: {
            group: SHIMANTO_GROUP_DRAFT_JSON_SCHEMA,
            expected_revision: { type: 'integer', minimum: 0 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'shimanto.propose',
        risk: 'proposal',
        auditProjection,
        handler: (args, context) => store.propose(args, context),
      },
      {
        name: 'shimanto_group_proposal_list',
        description: 'List reviewable Shimanto proposals without applying them.',
        inputSchema: {
          type: 'object', additionalProperties: false,
          properties: {
            project: { type: 'string', maxLength: 240 },
            status: { type: 'string', enum: ['pending', 'applied', 'discarded', 'expired'] },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'shimanto.read',
        risk: 'read-sensitive',
        auditProjection,
        handler: (args, context) => ({ proposals: store.listProposals({
          ...args,
          project: args?.project || context?.session?.active_project || '',
        }) }),
      },
    ]),
  });
}
