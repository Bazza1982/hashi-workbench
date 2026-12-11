export const SHIMANTO_GROUP_CONTRACT = 'hashi_shimanto_group/v1';
export const SHIMANTO_PROPOSAL_CONTRACT = 'hashi_shimanto_group_proposal/v1';
export const SHIMANTO_MODES = Object.freeze(['phase', 'work_package', 'collection']);

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const STATUS = /^[a-z][a-z0-9_-]{0,63}$/;

export class ShimantoContractError extends Error {
  constructor(message, field = '') {
    super(message);
    this.name = 'ShimantoContractError';
    this.code = 'SHIMANTO_CONTRACT_INVALID';
    this.field = field;
    this.status = 400;
  }
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ShimantoContractError(`${field} must be an object.`, field);
  }
  return value;
}

function text(value, maximum, field, { required = false } = {}) {
  const output = String(value ?? '').trim();
  if (required && !output) throw new ShimantoContractError(`${field} is required.`, field);
  if (output.length > maximum) throw new ShimantoContractError(`${field} is too long.`, field);
  return output;
}

function identifier(value, field) {
  const output = text(value, 160, field, { required: true });
  if (!IDENTIFIER.test(output)) throw new ShimantoContractError(`${field} is invalid.`, field);
  return output;
}

export function normalizeShimantoMember(value, field = 'member') {
  const source = object(value, field);
  return Object.freeze({
    system: identifier(source.system, `${field}.system`),
    kind: identifier(source.kind, `${field}.kind`),
    id: identifier(source.id, `${field}.id`),
    ...(source.revision === undefined || source.revision === null || source.revision === ''
      ? {}
      : { revision: text(source.revision, 160, `${field}.revision`) }),
  });
}

export function normalizeShimantoGroup(value, { allowMissingId = false } = {}) {
  const source = object(value, 'group');
  const mode = text(source.mode, 40, 'group.mode', { required: true });
  if (!SHIMANTO_MODES.includes(mode)) {
    throw new ShimantoContractError('group.mode is unsupported.', 'group.mode');
  }
  if (!Array.isArray(source.members) || source.members.length > 500) {
    throw new ShimantoContractError('group.members is invalid.', 'group.members');
  }
  const members = source.members.map((member, index) => (
    normalizeShimantoMember(member, `group.members[${index}]`)
  ));
  const memberKeys = new Set();
  for (const member of members) {
    const key = `${member.system}\0${member.kind}\0${member.id}`;
    if (memberKeys.has(key)) {
      throw new ShimantoContractError('group.members contains duplicates.', 'group.members');
    }
    memberKeys.add(key);
  }
  const id = allowMissingId && !source.id ? '' : identifier(source.id, 'group.id');
  const status = source.status === undefined ? undefined : object(source.status, 'group.status');
  if (status) {
    const state = text(status.state, 64, 'group.status.state', { required: true });
    if (!STATUS.test(state)) {
      throw new ShimantoContractError('group.status.state is invalid.', 'group.status.state');
    }
  }
  return Object.freeze({
    schema: SHIMANTO_GROUP_CONTRACT,
    ...(id ? { id } : {}),
    project: text(source.project, 240, 'group.project', { required: true }),
    title: text(source.title, 240, 'group.title', { required: true }),
    mode,
    members,
    ...(Number.isSafeInteger(Number(source.revision))
      ? { revision: Number(source.revision) }
      : {}),
    ...(status ? {
      status: Object.freeze({
        state: text(status.state, 64, 'group.status.state', { required: true }),
        derived_at: text(status.derived_at, 80, 'group.status.derived_at'),
        source_count: Math.max(0, Math.min(Number(status.source_count) || 0, 500)),
      }),
    } : {}),
    ...(source.created_at ? { created_at: text(source.created_at, 80, 'group.created_at') } : {}),
    ...(source.updated_at ? { updated_at: text(source.updated_at, 80, 'group.updated_at') } : {}),
  });
}

export const SHIMANTO_MEMBER_JSON_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['system', 'kind', 'id'],
  properties: {
    system: { type: 'string', minLength: 1, maxLength: 160 },
    kind: { type: 'string', minLength: 1, maxLength: 160 },
    id: { type: 'string', minLength: 1, maxLength: 160 },
    revision: { type: 'string', maxLength: 160 },
  },
});

export const SHIMANTO_GROUP_DRAFT_JSON_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['project', 'title', 'mode', 'members'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 160 },
    project: { type: 'string', minLength: 1, maxLength: 240 },
    title: { type: 'string', minLength: 1, maxLength: 240 },
    mode: { type: 'string', enum: SHIMANTO_MODES },
    members: { type: 'array', maxItems: 500, items: SHIMANTO_MEMBER_JSON_SCHEMA },
  },
});
