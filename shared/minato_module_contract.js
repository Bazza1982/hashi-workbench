import { normalizeMinatoOperationAction } from './minato_surface_v2_contract.js';
import { matchesNamespacedContract } from './namespaced_contract.js';

export const MINATO_MODULE_CONTRACT_VERSION = '1.0.0';
export const MINATO_MODULE_DEFINITION_VERSION = 'hashi_minato_module_definition/v1';
export const MINATO_MODULE_INSTANCE_VERSION = 'hashi_minato_module_instance/v1';
// Entry budget a surface manifest can carry. Providers share this budget, so
// registration and instance creation must enforce the same total.
export const MINATO_MODULE_DEFINITION_LIMIT = 200;
export const MINATO_MODULE_INSTANCE_LIMIT = 200;

export const MINATO_MODULE_RENDER_MODES = Object.freeze([
  'declarative',
  'trusted',
  'sandboxed',
]);
export const MINATO_MODULE_STATES = Object.freeze([
  'loading',
  'ready',
  'empty',
  'degraded',
  'error',
  'permission_required',
  'approval_pending',
]);
export const MINATO_MODULE_SPANS = Object.freeze(['small', 'medium', 'wide', 'full']);
export const MINATO_MODULE_REGIONS = Object.freeze([
  'main',
  'sidebar',
  'header',
  'footer',
  'overlay',
]);
export const MINATO_MODULE_PRESENTATIONS = Object.freeze([
  'auto',
  'card',
  'list',
  'grid',
  'table',
  'compact',
  'expanded',
]);

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const MODULE_TYPE = /^[a-z][a-z0-9_-]{0,39}(?:\.[a-z][a-z0-9_-]{0,39}){1,3}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]{1,80})?$/;
const CONTRACT_RANGE = /^(?:\^|~)?\d+\.\d+\.\d+$|^>=\d+\.\d+\.\d+ <\d+\.\d+\.\d+$/;
const PAYLOAD_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/;
const FORBIDDEN_PAYLOAD_KEYS = new Set([
  'api_key', 'authorization', 'cookie', 'credential', 'credentials', 'css', 'fetch',
  'constructor', 'file_path', 'filesystem_path', 'headers', 'href', 'html', 'javascript',
  'password', 'path', 'prototype', 'script', 'secret', 'src', 'token', 'url',
]);

export class MinatoModuleContractError extends Error {
  constructor(message, field = '') {
    super(message);
    this.name = 'MinatoModuleContractError';
    this.code = 'MINATO_MODULE_INVALID';
    this.field = field;
    this.status = 400;
  }
}

function invalid(field, message = `${field} is invalid.`) {
  throw new MinatoModuleContractError(message, field);
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field);
  return value;
}

function text(value, maximum, field, { required = false } = {}) {
  const output = String(value ?? '').trim();
  if ((required && !output) || output.length > maximum) invalid(field);
  return output;
}

function identifier(value, field) {
  const output = text(value, 160, field, { required: true });
  if (!IDENTIFIER.test(output)) invalid(field);
  return output;
}

export function normalizeMinatoModuleType(value, field = 'module.type') {
  const output = text(value, 160, field, { required: true });
  if (!MODULE_TYPE.test(output)) invalid(field);
  return output;
}

export function normalizeMinatoModuleVersion(value, field = 'module.version') {
  const output = text(value, 100, field, { required: true });
  if (!SEMVER.test(output)) invalid(field);
  return output;
}

function uniqueStrings(value, field, normalizer, maximum = 32) {
  if (!Array.isArray(value) || value.length > maximum) invalid(field);
  const records = value.map((item, index) => normalizer(item, `${field}[${index}]`));
  if (new Set(records).size !== records.length) invalid(field);
  return Object.freeze(records);
}

function normalizeCapability(value, field) {
  const output = normalizeMinatoModuleType(value, field);
  if (!output.includes('.')) invalid(field);
  return output;
}

function normalizeJsonSchema(value, field = 'definition.payload_schema', depth = 0) {
  if (depth > 6) invalid(field);
  const source = object(value, field);
  const allowed = new Set([
    'type', 'properties', 'required', 'additionalProperties', 'items', 'enum',
    'minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'description',
  ]);
  for (const key of Object.keys(source)) {
    if (!allowed.has(key)) invalid(`${field}.${key}`);
  }
  const type = String(source.type || 'object');
  if (!['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(type)) {
    invalid(`${field}.type`);
  }
  const output = { type };
  if (source.description !== undefined) {
    output.description = text(source.description, 500, `${field}.description`);
  }
  if (source.properties !== undefined) {
    if (type !== 'object') invalid(`${field}.properties`);
    const properties = object(source.properties, `${field}.properties`);
    if (Object.keys(properties).length > 64) invalid(`${field}.properties`);
    output.properties = Object.fromEntries(Object.entries(properties).map(([key, schema]) => {
      if (!PAYLOAD_KEY.test(key) || FORBIDDEN_PAYLOAD_KEYS.has(key.toLowerCase())) {
        invalid(`${field}.properties.${key}`);
      }
      return [key, normalizeJsonSchema(schema, `${field}.properties.${key}`, depth + 1)];
    }));
  }
  if (source.required !== undefined) {
    output.required = uniqueStrings(source.required, `${field}.required`, (item, itemField) => {
      const key = text(item, 80, itemField, { required: true });
      if (!PAYLOAD_KEY.test(key) || FORBIDDEN_PAYLOAD_KEYS.has(key.toLowerCase())) invalid(itemField);
      return key;
    }, 64);
  }
  if (source.additionalProperties !== undefined) {
    if (typeof source.additionalProperties !== 'boolean') invalid(`${field}.additionalProperties`);
    output.additionalProperties = source.additionalProperties;
  }
  if (source.items !== undefined) {
    if (type !== 'array') invalid(`${field}.items`);
    output.items = normalizeJsonSchema(source.items, `${field}.items`, depth + 1);
  }
  if (source.enum !== undefined) {
    if (!Array.isArray(source.enum) || source.enum.length > 64) invalid(`${field}.enum`);
    output.enum = source.enum.map((item, index) => normalizeDeclarativeValue(
      item,
      `${field}.enum[${index}]`,
      depth + 1,
      { allowObjects: false },
    ));
  }
  for (const key of ['minItems', 'maxItems', 'minLength', 'maxLength']) {
    if (source[key] !== undefined) {
      const numeric = Number(source[key]);
      if (!Number.isSafeInteger(numeric) || numeric < 0 || numeric > 10_000) invalid(`${field}.${key}`);
      output[key] = numeric;
    }
  }
  for (const key of ['minimum', 'maximum']) {
    if (source[key] !== undefined) {
      const numeric = Number(source[key]);
      if (!Number.isFinite(numeric)) invalid(`${field}.${key}`);
      output[key] = numeric;
    }
  }
  return Object.freeze(output);
}

function normalizePublisher(value, field) {
  const source = object(value, field);
  return Object.freeze({
    id: normalizeMinatoModuleType(source.id, `${field}.id`),
    name: text(source.name, 120, `${field}.name`, { required: true }),
    version: normalizeMinatoModuleVersion(source.version || '1.0.0', `${field}.version`),
  });
}

export function normalizeMinatoModuleDefinition(value, field = 'definition') {
  const source = object(value, field);
  if (!matchesNamespacedContract(source.schema, MINATO_MODULE_DEFINITION_VERSION)) invalid(`${field}.schema`);
  const contractRange = text(
    source.contract_range || '^1.0.0',
    80,
    `${field}.contract_range`,
    { required: true },
  );
  if (!CONTRACT_RANGE.test(contractRange)) invalid(`${field}.contract_range`);
  const renderMode = text(source.render_mode || 'declarative', 40, `${field}.render_mode`, {
    required: true,
  });
  if (!MINATO_MODULE_RENDER_MODES.includes(renderMode)) invalid(`${field}.render_mode`);
  const supportedStates = uniqueStrings(
    source.supported_states || MINATO_MODULE_STATES,
    `${field}.supported_states`,
    (item, itemField) => {
      const state = text(item, 40, itemField, { required: true });
      if (!MINATO_MODULE_STATES.includes(state)) invalid(itemField);
      return state;
    },
    MINATO_MODULE_STATES.length,
  );
  const presentations = uniqueStrings(
    source.presentations || ['auto', 'card'],
    `${field}.presentations`,
    (item, itemField) => {
      const presentation = text(item, 40, itemField, { required: true });
      if (!MINATO_MODULE_PRESENTATIONS.includes(presentation)) invalid(itemField);
      return presentation;
    },
    MINATO_MODULE_PRESENTATIONS.length,
  );
  const requiredCapabilities = uniqueStrings(
    source.required_capabilities || [],
    `${field}.required_capabilities`,
    normalizeCapability,
  );
  const optionalCapabilities = uniqueStrings(
    source.optional_capabilities || [],
    `${field}.optional_capabilities`,
    normalizeCapability,
  );
  if (optionalCapabilities.some((capability) => requiredCapabilities.includes(capability))) {
    invalid(`${field}.optional_capabilities`);
  }
  return Object.freeze({
    schema: MINATO_MODULE_DEFINITION_VERSION,
    type: normalizeMinatoModuleType(source.type, `${field}.type`),
    version: normalizeMinatoModuleVersion(source.version, `${field}.version`),
    contract_range: contractRange,
    renderer_kind: normalizeMinatoModuleType(source.renderer_kind, `${field}.renderer_kind`),
    fallback_type: normalizeMinatoModuleType(source.fallback_type, `${field}.fallback_type`),
    render_mode: renderMode,
    required_capabilities: requiredCapabilities,
    optional_capabilities: optionalCapabilities,
    payload_schema: normalizeJsonSchema(source.payload_schema || {
      type: 'object', additionalProperties: true,
    }, `${field}.payload_schema`),
    supported_states: supportedStates,
    presentations,
    data_classifications: uniqueStrings(
      source.data_classifications || ['workspace.private'],
      `${field}.data_classifications`,
      (item, itemField) => normalizeMinatoModuleType(item, itemField),
    ),
    publisher: normalizePublisher(source.publisher || {
      id: 'hashi.core', name: 'HASHI', version: '1.0.0',
    }, `${field}.publisher`),
  });
}

function normalizeReference(value, field) {
  const source = object(value, field);
  return Object.freeze({
    system: identifier(source.system, `${field}.system`),
    kind: identifier(source.kind, `${field}.kind`),
    id: identifier(source.id, `${field}.id`),
    ...(source.revision === undefined || source.revision === null
      ? {}
      : { revision: text(source.revision, 160, `${field}.revision`) }),
  });
}

function normalizeDeclarativeValue(
  value,
  field = 'payload',
  depth = 0,
  { allowObjects = true } = {},
) {
  if (depth > 7) invalid(field);
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') return text(value, 16_000, field);
  if (Array.isArray(value)) {
    if (value.length > 200) invalid(field);
    return Object.freeze(value.map((item, index) => normalizeDeclarativeValue(
      item, `${field}[${index}]`, depth + 1, { allowObjects },
    )));
  }
  if (allowObjects && value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length > 80) invalid(field);
    const output = {};
    for (const [key, item] of entries) {
      if (!PAYLOAD_KEY.test(key) || FORBIDDEN_PAYLOAD_KEYS.has(key.toLowerCase())) {
        invalid(`${field}.${key}`);
      }
      output[key] = normalizeDeclarativeValue(item, `${field}.${key}`, depth + 1);
    }
    return Object.freeze(output);
  }
  invalid(field);
}

function normalizeLayout(value, field) {
  const source = value === undefined ? {} : object(value, field);
  const span = text(source.span || 'medium', 40, `${field}.span`, { required: true });
  const region = text(source.region || 'main', 40, `${field}.region`, { required: true });
  const presentation = text(source.presentation || 'auto', 40, `${field}.presentation`, {
    required: true,
  });
  const density = text(source.density || 'inherit', 40, `${field}.density`, { required: true });
  if (!MINATO_MODULE_SPANS.includes(span)) invalid(`${field}.span`);
  if (!MINATO_MODULE_REGIONS.includes(region)) invalid(`${field}.region`);
  if (!MINATO_MODULE_PRESENTATIONS.includes(presentation)) invalid(`${field}.presentation`);
  if (!['inherit', 'compact', 'comfortable', 'spacious'].includes(density)) {
    invalid(`${field}.density`);
  }
  return Object.freeze({
    span,
    region,
    presentation,
    density,
    collapsible: source.collapsible === true,
    initially_collapsed: source.collapsible === true && source.initially_collapsed === true,
  });
}

function normalizeActions(value, field) {
  if (!Array.isArray(value) || value.length > 16) invalid(field);
  const actions = value.map((action, index) => normalizeMinatoOperationAction(
    action,
    `${field}[${index}]`,
  ));
  if (new Set(actions.map((action) => action.id)).size !== actions.length) invalid(field);
  return Object.freeze(actions);
}

function normalizePayload(value, field) {
  const output = normalizeDeclarativeValue(value || {}, field);
  if (!Array.isArray(output.items)) return output;
  return Object.freeze({
    ...output,
    items: Object.freeze(output.items.map((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      const itemField = `${field}.items[${index}]`;
      return Object.freeze({
        ...item,
        ...(item.ref ? { ref: normalizeReference(item.ref, `${itemField}.ref`) } : {}),
        ...(item.actions ? { actions: normalizeActions(item.actions, `${itemField}.actions`) } : {}),
      });
    })),
  });
}

function normalizeExtensions(value, field) {
  if (value === undefined) return Object.freeze({});
  const source = object(value, field);
  if (Object.keys(source).length > 32) invalid(field);
  return Object.freeze(Object.fromEntries(Object.entries(source).map(([key, item]) => {
    if (!MODULE_TYPE.test(key)) invalid(`${field}.${key}`);
    return [key, normalizeDeclarativeValue(item, `${field}.${key}`)];
  })));
}

export function normalizeMinatoModuleInstance(value, field = 'module') {
  const source = object(value, field);
  if (!matchesNamespacedContract(source.schema, MINATO_MODULE_INSTANCE_VERSION)) invalid(`${field}.schema`);
  const state = text(source.state || 'ready', 40, `${field}.state`, { required: true });
  const scope = text(source.scope || 'project', 40, `${field}.scope`, { required: true });
  if (!MINATO_MODULE_STATES.includes(state)) invalid(`${field}.state`);
  if (!['project', 'workspace'].includes(scope)) invalid(`${field}.scope`);
  const priority = Number(source.priority ?? 100);
  if (!Number.isSafeInteger(priority) || priority < 0 || priority > 1000) {
    invalid(`${field}.priority`);
  }
  const resourceRefs = Array.isArray(source.resource_refs) ? source.resource_refs : invalid(`${field}.resource_refs`);
  if (resourceRefs.length > 64) invalid(`${field}.resource_refs`);
  const normalizedRefs = resourceRefs.map((ref, index) => normalizeReference(
    ref,
    `${field}.resource_refs[${index}]`,
  ));
  const refKeys = normalizedRefs.map((ref) => `${ref.system}\0${ref.kind}\0${ref.id}\0${ref.revision || ''}`);
  if (new Set(refKeys).size !== refKeys.length) invalid(`${field}.resource_refs`);
  return Object.freeze({
    schema: MINATO_MODULE_INSTANCE_VERSION,
    id: identifier(source.id, `${field}.id`),
    type: normalizeMinatoModuleType(source.type, `${field}.type`),
    module_version: normalizeMinatoModuleVersion(source.module_version, `${field}.module_version`),
    semantic_role: identifier(source.semantic_role, `${field}.semantic_role`),
    title: text(source.title, 240, `${field}.title`, { required: true }),
    ...(source.summary ? { summary: text(source.summary, 4000, `${field}.summary`) } : {}),
    state,
    scope,
    priority,
    resource_refs: Object.freeze(normalizedRefs),
    actions: normalizeActions(source.actions || [], `${field}.actions`),
    layout: normalizeLayout(source.layout, `${field}.layout`),
    payload: normalizePayload(source.payload || {}, `${field}.payload`),
    extensions: normalizeExtensions(source.extensions, `${field}.extensions`),
  });
}

export function collectMinatoModuleActions(module) {
  return Object.freeze([
    ...(Array.isArray(module?.actions) ? module.actions : []),
    ...(Array.isArray(module?.payload?.items)
      ? module.payload.items.flatMap((item) => (Array.isArray(item?.actions) ? item.actions : []))
      : []),
  ]);
}

function matchesPayloadType(value, type) {
  if (type === 'null') return value === null;
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === type;
}

export function validateMinatoModulePayload(value, schema, field = 'module.payload', depth = 0) {
  if (depth > 7 || !matchesPayloadType(value, schema.type)) invalid(field);
  if (schema.enum && !schema.enum.some((candidate) => (
    JSON.stringify(candidate) === JSON.stringify(value)
  ))) invalid(field);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) invalid(field);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) invalid(field);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) invalid(field);
    if (schema.maximum !== undefined && value > schema.maximum) invalid(field);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) invalid(field);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) invalid(field);
    if (schema.items) value.forEach((item, index) => validateMinatoModulePayload(
      item, schema.items, `${field}[${index}]`, depth + 1,
    ));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) invalid(`${field}.${key}`);
    }
    for (const [key, item] of Object.entries(value)) {
      const propertySchema = schema.properties?.[key];
      if (!propertySchema) {
        if (schema.additionalProperties === false) invalid(`${field}.${key}`);
        continue;
      }
      validateMinatoModulePayload(item, propertySchema, `${field}.${key}`, depth + 1);
    }
  }
  return value;
}

function semverParts(value) {
  const match = SEMVER.exec(value);
  return match ? match.slice(1, 4).map(Number) : null;
}

function compareSemver(left, right) {
  const a = semverParts(left);
  const b = semverParts(right);
  if (!a || !b) return Number.NaN;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

export function minatoModuleVersionSatisfies(version, range) {
  if (!SEMVER.test(String(version || '')) || !CONTRACT_RANGE.test(String(range || ''))) return false;
  if (range.startsWith('^')) {
    const minimum = range.slice(1);
    const requested = semverParts(version);
    const base = semverParts(minimum);
    return requested[0] === base[0] && compareSemver(version, minimum) >= 0;
  }
  if (range.startsWith('~')) {
    const minimum = range.slice(1);
    const requested = semverParts(version);
    const base = semverParts(minimum);
    return requested[0] === base[0] && requested[1] === base[1]
      && compareSemver(version, minimum) >= 0;
  }
  if (range.startsWith('>=')) {
    const [minimum, maximum] = range.replace('>=', '').split(' <');
    return compareSemver(version, minimum) >= 0 && compareSemver(version, maximum) < 0;
  }
  return compareSemver(version, range) === 0;
}

export const MINATO_MODULE_DEFINITION_JSON_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: [
    'schema', 'type', 'version', 'contract_range', 'renderer_kind', 'fallback_type',
    'render_mode', 'payload_schema', 'publisher',
  ],
});

export const MINATO_MODULE_INSTANCE_JSON_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: [
    'schema', 'id', 'type', 'module_version', 'semantic_role', 'title', 'state',
    'scope', 'priority', 'resource_refs', 'actions', 'layout', 'payload',
  ],
});
