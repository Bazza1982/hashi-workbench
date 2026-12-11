import { matchesNamespacedContract } from './namespaced_contract.js';

export const CANVAS_AGENT_SPEC_VERSION = 'hashi_canvas_agent_spec/v1';

export const CANVAS_AGENT_ITEM_KINDS = Object.freeze([
  'agent',
  'approval',
  'artefact',
  'document',
  'group',
  'message',
  'note',
  'result',
  'role',
  'stage',
  'step',
  'task',
]);

export const CANVAS_AGENT_RELATIONS = Object.freeze([
  'depends_on',
  'derived_from',
  'related',
  'sent_to',
]);

const REFERENCE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'id'],
  properties: {
    type: { enum: ['agent', 'artefact', 'nagare', 'sop'] },
    id: { type: 'string', minLength: 1, maxLength: 160 },
    revision: { type: 'string', maxLength: 160 },
  },
};

const APPROVAL_POLICY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    preset: {
      enum: ['human', 'independent_agent', 'agent_then_human'],
    },
    approver_ref: REFERENCE_JSON_SCHEMA,
  },
};

const PROVENANCE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['message_ref', 'timestamp'],
  properties: {
    agent_id: { type: 'string', maxLength: 160 },
    content_hash: { type: 'string', maxLength: 128 },
    message_ref: { type: 'string', minLength: 1, maxLength: 200 },
    role: { type: 'string', maxLength: 40 },
    session_id: { type: 'string', maxLength: 160 },
    timestamp: { type: 'string', minLength: 1, maxLength: 80 },
  },
};

export const CANVAS_AGENT_SPEC_JSON_SCHEMA = Object.freeze({
  $id: CANVAS_AGENT_SPEC_VERSION,
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'intent', 'items', 'relations'],
  properties: {
    schema: { const: CANVAS_AGENT_SPEC_VERSION },
    operation_id: { type: 'string', minLength: 1, maxLength: 160 },
    intent: {
      type: 'object',
      additionalProperties: false,
      required: ['title'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 240 },
        summary: { type: 'string', maxLength: 4000 },
        audience: { type: 'string', maxLength: 240 },
        locale: { type: 'string', maxLength: 40 },
        tags: {
          type: 'array',
          maxItems: 32,
          items: { type: 'string', minLength: 1, maxLength: 80 },
        },
      },
    },
    source: {
      type: 'object',
      additionalProperties: false,
      required: ['system', 'kind', 'id'],
      properties: {
        system: { type: 'string', minLength: 1, maxLength: 80 },
        kind: { type: 'string', minLength: 1, maxLength: 80 },
        id: { type: 'string', minLength: 1, maxLength: 160 },
        revision: { type: 'string', maxLength: 160 },
        content_hash: { type: 'string', maxLength: 128 },
      },
    },
    layout: {
      type: 'object',
      additionalProperties: false,
      properties: {
        strategy: { enum: ['layered', 'grid'] },
        direction: { enum: ['left_to_right', 'top_to_bottom'] },
        grouping: { enum: ['none', 'stage'] },
        preserve_existing_positions: { type: 'boolean' },
      },
    },
    items: {
      type: 'array',
      maxItems: 1000,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'kind', 'title'],
        properties: {
          aliases: {
            type: 'array',
            maxItems: 16,
            items: { type: 'string', minLength: 1, maxLength: 160 },
          },
          body: { type: 'string', maxLength: 200_000 },
          instructions: { type: 'string', maxLength: 20_000 },
          key: { type: 'string', minLength: 1, maxLength: 160 },
          kind: { enum: CANVAS_AGENT_ITEM_KINDS },
          parent_key: { type: 'string', minLength: 1, maxLength: 160 },
          policy: APPROVAL_POLICY_JSON_SCHEMA,
          provenance: PROVENANCE_JSON_SCHEMA,
          question: { type: 'string', minLength: 1, maxLength: 4000 },
          ref: REFERENCE_JSON_SCHEMA,
          requester_key: { type: 'string', minLength: 1, maxLength: 160 },
          stage: { type: 'string', minLength: 1, maxLength: 160 },
          state: { enum: ['todo', 'doing', 'done'] },
          title: { type: 'string', minLength: 1, maxLength: 240 },
        },
      },
    },
    relations: {
      type: 'array',
      maxItems: 2000,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'from', 'to', 'relation'],
        properties: {
          key: { type: 'string', minLength: 1, maxLength: 160 },
          from: { type: 'string', minLength: 1, maxLength: 160 },
          to: { type: 'string', minLength: 1, maxLength: 160 },
          relation: { enum: CANVAS_AGENT_RELATIONS },
        },
      },
    },
    extensions: { type: 'object' },
  },
});

const ITEM_KINDS = new Set(CANVAS_AGENT_ITEM_KINDS);
const RELATIONS = new Set(CANVAS_AGENT_RELATIONS);
const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const FORBIDDEN_KEYS = /^(authorization|binary|cookie|credentials?|password|path|secret|token)$/i;

export class CanvasAgentContractError extends Error {
  constructor(message, field = '') {
    super(message);
    this.name = 'CanvasAgentContractError';
    this.field = field;
    this.code = 'CANVAS_SPEC_INVALID';
  }
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CanvasAgentContractError(`${field} must be an object.`, field);
  }
  return value;
}

function keys(value, allowed, field) {
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.test(key)) {
      throw new CanvasAgentContractError(`${field}.${key} is forbidden.`, `${field}.${key}`);
    }
    if (!allowed.has(key)) {
      throw new CanvasAgentContractError(`${field}.${key} is unsupported.`, `${field}.${key}`);
    }
  }
}

function text(value, maximum, field, { required = false } = {}) {
  const output = String(value ?? '');
  if (required && !output.trim()) {
    throw new CanvasAgentContractError(`${field} is required.`, field);
  }
  if (output.length > maximum) {
    throw new CanvasAgentContractError(`${field} is too long.`, field);
  }
  return output;
}

function recordId(value, field) {
  const output = text(value, 160, field, { required: true });
  if (!RECORD_ID.test(output)) {
    throw new CanvasAgentContractError(`${field} is invalid.`, field);
  }
  return output;
}

function stringArray(value, field, maximumItems = 32, maximumLength = 160) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maximumItems) {
    throw new CanvasAgentContractError(`${field} is invalid.`, field);
  }
  return [...new Set(value.map((item) => text(
    item,
    maximumLength,
    field,
    { required: true },
  )))];
}

function normalizeReference(value, field) {
  if (value === undefined || value === null) return undefined;
  const source = object(value, field);
  keys(source, new Set(['type', 'id', 'revision']), field);
  const type = text(source.type, 40, `${field}.type`, { required: true });
  if (!['agent', 'artefact', 'nagare', 'sop'].includes(type)) {
    throw new CanvasAgentContractError(`${field}.type is unsupported.`, `${field}.type`);
  }
  return {
    type,
    id: recordId(source.id, `${field}.id`),
    ...(source.revision !== undefined
      ? { revision: text(source.revision, 160, `${field}.revision`) }
      : {}),
  };
}

function normalizePolicy(value, field) {
  if (value === undefined || value === null) return { preset: 'human' };
  const source = object(value, field);
  keys(source, new Set(['preset', 'approver_ref']), field);
  const preset = text(source.preset || 'human', 40, `${field}.preset`);
  if (!['human', 'independent_agent', 'agent_then_human'].includes(preset)) {
    throw new CanvasAgentContractError(`${field}.preset is unsupported.`, `${field}.preset`);
  }
  return {
    preset,
    ...(source.approver_ref
      ? { approver_ref: normalizeReference(source.approver_ref, `${field}.approver_ref`) }
      : {}),
  };
}

function normalizeProvenance(value, field) {
  if (value === undefined || value === null) return undefined;
  const source = object(value, field);
  keys(source, new Set([
    'agent_id',
    'content_hash',
    'message_ref',
    'role',
    'session_id',
    'timestamp',
  ]), field);
  if (!source.message_ref || !source.timestamp) {
    throw new CanvasAgentContractError(
      `${field} requires message_ref and timestamp.`,
      field,
    );
  }
  const output = {};
  for (const [key, maximum] of Object.entries({
    agent_id: 160,
    content_hash: 128,
    message_ref: 200,
    role: 40,
    session_id: 160,
    timestamp: 80,
  })) {
    if (source[key] !== undefined) output[key] = text(source[key], maximum, `${field}.${key}`);
  }
  return output;
}

function normalizeItem(value, index) {
  const field = `items[${index}]`;
  const source = object(value, field);
  keys(source, new Set([
    'aliases',
    'body',
    'instructions',
    'key',
    'kind',
    'parent_key',
    'policy',
    'provenance',
    'question',
    'ref',
    'requester_key',
    'stage',
    'state',
    'title',
  ]), field);
  const kind = text(source.kind, 40, `${field}.kind`, { required: true });
  if (!ITEM_KINDS.has(kind)) {
    throw new CanvasAgentContractError(`${field}.kind is unsupported.`, `${field}.kind`);
  }
  if (kind === 'message' && !source.provenance) {
    throw new CanvasAgentContractError(
      `${field}.provenance is required for immutable messages.`,
      `${field}.provenance`,
    );
  }
  const state = source.state === undefined
    ? undefined
    : text(source.state, 40, `${field}.state`);
  if (state && !['todo', 'doing', 'done'].includes(state)) {
    throw new CanvasAgentContractError(`${field}.state is unsupported.`, `${field}.state`);
  }
  return {
    key: recordId(source.key, `${field}.key`),
    kind,
    title: text(source.title, 240, `${field}.title`, { required: true }),
    ...(source.body !== undefined ? { body: text(source.body, 200_000, `${field}.body`) } : {}),
    ...(state ? { state } : {}),
    ...(source.stage ? { stage: text(source.stage, 160, `${field}.stage`, { required: true }) } : {}),
    ...(source.parent_key ? { parent_key: recordId(source.parent_key, `${field}.parent_key`) } : {}),
    ...(source.ref ? { ref: normalizeReference(source.ref, `${field}.ref`) } : {}),
    ...(source.instructions !== undefined
      ? { instructions: text(source.instructions, 20_000, `${field}.instructions`) }
      : {}),
    ...(source.question !== undefined
      ? { question: text(source.question, 4000, `${field}.question`, { required: true }) }
      : {}),
    ...(source.requester_key
      ? { requester_key: recordId(source.requester_key, `${field}.requester_key`) }
      : {}),
    ...(source.policy ? { policy: normalizePolicy(source.policy, `${field}.policy`) } : {}),
    ...(source.provenance
      ? { provenance: normalizeProvenance(source.provenance, `${field}.provenance`) }
      : {}),
    ...(source.aliases
      ? { aliases: stringArray(source.aliases, `${field}.aliases`, 16, 160) }
      : {}),
  };
}

function normalizeRelation(value, index) {
  const field = `relations[${index}]`;
  const source = object(value, field);
  keys(source, new Set(['from', 'key', 'relation', 'to']), field);
  const relation = text(source.relation || 'related', 40, `${field}.relation`);
  if (!RELATIONS.has(relation)) {
    throw new CanvasAgentContractError(
      `${field}.relation is unsupported.`,
      `${field}.relation`,
    );
  }
  return {
    key: recordId(source.key, `${field}.key`),
    from: recordId(source.from, `${field}.from`),
    to: recordId(source.to, `${field}.to`),
    relation,
  };
}

export function normalizeCanvasAgentSpec(value, {
  compatibilityMode = false,
  extensionValidators = new Map(),
} = {}) {
  const source = object(value, 'spec');
  keys(source, new Set([
    'extensions',
    'intent',
    'items',
    'layout',
    'operation_id',
    'relations',
    'schema',
    'source',
  ]), 'spec');
  if (!matchesNamespacedContract(source.schema, CANVAS_AGENT_SPEC_VERSION)) {
    const error = new CanvasAgentContractError('Canvas Agent spec version is unsupported.', 'schema');
    error.code = 'CANVAS_SPEC_UNSUPPORTED';
    throw error;
  }
  const intent = object(source.intent, 'intent');
  keys(intent, new Set(['audience', 'locale', 'summary', 'tags', 'title']), 'intent');
  if (!Array.isArray(source.items) || source.items.length > 1000) {
    throw new CanvasAgentContractError('items must contain at most 1000 entries.', 'items');
  }
  if (!Array.isArray(source.relations) || source.relations.length > 2000) {
    throw new CanvasAgentContractError(
      'relations must contain at most 2000 entries.',
      'relations',
    );
  }
  const items = source.items.map(normalizeItem);
  const relations = source.relations.map(normalizeRelation);
  const itemKeys = new Set();
  for (const item of items) {
    if (itemKeys.has(item.key)) {
      throw new CanvasAgentContractError('items contains duplicate keys.', 'items');
    }
    itemKeys.add(item.key);
  }
  const relationKeys = new Set();
  for (const relation of relations) {
    if (relationKeys.has(relation.key)) {
      throw new CanvasAgentContractError('relations contains duplicate keys.', 'relations');
    }
    relationKeys.add(relation.key);
    if (!itemKeys.has(relation.from) || !itemKeys.has(relation.to)) {
      throw new CanvasAgentContractError(
        'relations contains an unresolved item key.',
        'relations',
      );
    }
  }
  for (const item of items) {
    if (item.parent_key && !itemKeys.has(item.parent_key)) {
      throw new CanvasAgentContractError(
        `Item '${item.key}' references a missing parent.`,
        'items',
      );
    }
    if (item.requester_key && !itemKeys.has(item.requester_key)) {
      throw new CanvasAgentContractError(
        `Approval '${item.key}' references a missing requester.`,
        'items',
      );
    }
  }

  let normalizedSource;
  if (source.source) {
    const origin = object(source.source, 'source');
    keys(origin, new Set(['content_hash', 'id', 'kind', 'revision', 'system']), 'source');
    normalizedSource = {
      system: recordId(origin.system, 'source.system'),
      kind: recordId(origin.kind, 'source.kind'),
      id: recordId(origin.id, 'source.id'),
      ...(origin.revision !== undefined
        ? { revision: text(origin.revision, 160, 'source.revision') }
        : {}),
      ...(origin.content_hash !== undefined
        ? { content_hash: text(origin.content_hash, 128, 'source.content_hash') }
        : {}),
    };
  }

  const layoutSource = source.layout
    ? object(source.layout, 'layout')
    : {};
  keys(layoutSource, new Set([
    'direction',
    'grouping',
    'preserve_existing_positions',
    'strategy',
  ]), 'layout');
  const strategy = layoutSource.strategy || 'layered';
  const direction = layoutSource.direction || 'left_to_right';
  const grouping = layoutSource.grouping || 'stage';
  if (!['layered', 'grid'].includes(strategy)) {
    throw new CanvasAgentContractError('layout.strategy is unsupported.', 'layout.strategy');
  }
  if (!['left_to_right', 'top_to_bottom'].includes(direction)) {
    throw new CanvasAgentContractError('layout.direction is unsupported.', 'layout.direction');
  }
  if (!['none', 'stage'].includes(grouping)) {
    throw new CanvasAgentContractError('layout.grouping is unsupported.', 'layout.grouping');
  }

  const warnings = [];
  const extensions = {};
  if (source.extensions !== undefined) {
    const values = object(source.extensions, 'extensions');
    for (const [name, extension] of Object.entries(values)) {
      const validator = extensionValidators.get(name);
      if (!validator) {
        if (!compatibilityMode) {
          const error = new CanvasAgentContractError(
            `Extension '${name}' is unsupported.`,
            `extensions.${name}`,
          );
          error.code = 'CANVAS_SPEC_EXTENSION_UNSUPPORTED';
          throw error;
        }
        warnings.push({
          code: 'CANVAS_SPEC_EXTENSION_IGNORED',
          message_key: 'canvas.agent.warning.extension_ignored',
        });
        continue;
      }
      extensions[name] = validator(extension);
    }
  }

  return {
    spec: {
      schema: CANVAS_AGENT_SPEC_VERSION,
      ...(source.operation_id
        ? { operation_id: recordId(source.operation_id, 'operation_id') }
        : {}),
      intent: {
        title: text(intent.title, 240, 'intent.title', { required: true }),
        ...(intent.summary !== undefined
          ? { summary: text(intent.summary, 4000, 'intent.summary') }
          : {}),
        ...(intent.audience !== undefined
          ? { audience: text(intent.audience, 240, 'intent.audience') }
          : {}),
        ...(intent.locale !== undefined
          ? { locale: text(intent.locale, 40, 'intent.locale') }
          : {}),
        tags: stringArray(intent.tags, 'intent.tags', 32, 80),
      },
      ...(normalizedSource ? { source: normalizedSource } : {}),
      layout: {
        strategy,
        direction,
        grouping,
        preserve_existing_positions: layoutSource.preserve_existing_positions !== false,
      },
      items,
      relations,
      ...(Object.keys(extensions).length ? { extensions } : {}),
    },
    warnings,
  };
}
