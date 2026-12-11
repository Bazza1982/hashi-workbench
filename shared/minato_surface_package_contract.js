import {
  MINATO_PROFILE_CONTRACT,
  normalizeMinatoProfileDraft,
} from './minato_profile_contract.js';
import {
  MINATO_MODULE_CONTRACT_VERSION,
  normalizeMinatoModuleType,
  normalizeMinatoModuleVersion,
} from './minato_module_contract.js';
import { matchesNamespacedContract } from './namespaced_contract.js';

export const MINATO_SURFACE_INSTANCE_CONTRACT = 'hashi_minato_surface_instance/v1';
export const MINATO_SURFACE_PACKAGE_CONTRACT = 'hashi_minato_surface_package/v1';
export const MINATO_SURFACE_BINDING_CONTRACT = 'hashi_minato_surface_binding/v1';
export const MINATO_SURFACE_PACKAGE_MAX_BYTES = 512 * 1024;

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const SLOT_ID = /^[a-z][a-z0-9_]{0,79}$/;
const SHA256 = /^[a-f0-9]{64}$/;

export const MINATO_SURFACE_BINDING_SLOTS = Object.freeze([
  Object.freeze({
    id: 'primary_workflow',
    required: false,
    accepts: Object.freeze([
      Object.freeze({ system: 'canvas', kind: 'canvas' }),
    ]),
  }),
]);

export class MinatoSurfacePackageContractError extends Error {
  constructor(message, field = '', code = 'MINATO_SURFACE_PACKAGE_INVALID') {
    super(message);
    this.name = 'MinatoSurfacePackageContractError';
    this.code = code;
    this.field = field;
    this.status = 400;
  }
}

function invalid(field, code = 'MINATO_SURFACE_PACKAGE_INVALID') {
  throw new MinatoSurfacePackageContractError(`${field} is invalid.`, field, code);
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field);
  return value;
}

function exactKeys(value, allowed, field) {
  const unknown = Object.keys(value).find((key) => !allowed.has(key));
  if (unknown) invalid(`${field}.${unknown}`);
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

function slotId(value, field) {
  const output = text(value, 80, field, { required: true });
  if (!SLOT_ID.test(output)) invalid(field);
  return output;
}

export function normalizeMinatoBindingTarget(value, field = 'target_ref') {
  const source = object(value, field);
  exactKeys(source, new Set(['system', 'kind', 'id', 'revision']), field);
  return Object.freeze({
    system: identifier(source.system, `${field}.system`),
    kind: identifier(source.kind, `${field}.kind`),
    id: identifier(source.id, `${field}.id`),
    ...(source.revision === undefined || source.revision === null || source.revision === ''
      ? {}
      : { revision: text(source.revision, 160, `${field}.revision`, { required: true }) }),
  });
}

export function normalizeMinatoBindingSlot(value, field = 'binding_slot') {
  const source = object(value, field);
  exactKeys(source, new Set(['id', 'required', 'accepts']), field);
  if (!Array.isArray(source.accepts) || !source.accepts.length || source.accepts.length > 16) {
    invalid(`${field}.accepts`);
  }
  const accepts = source.accepts.map((value, index) => {
    const accept = object(value, `${field}.accepts[${index}]`);
    exactKeys(accept, new Set(['system', 'kind']), `${field}.accepts[${index}]`);
    return Object.freeze({
      system: identifier(accept.system, `${field}.accepts[${index}].system`),
      kind: identifier(accept.kind, `${field}.accepts[${index}].kind`),
    });
  });
  const keys = accepts.map((accept) => `${accept.system}\0${accept.kind}`);
  if (new Set(keys).size !== keys.length) invalid(`${field}.accepts`);
  return Object.freeze({
    id: slotId(source.id, `${field}.id`),
    required: source.required === true,
    accepts: Object.freeze(accepts),
  });
}

export function minatoBindingTargetAccepted(slot, target) {
  return Boolean(slot?.accepts?.some((accept) => (
    accept.system === target?.system && accept.kind === target?.kind
  )));
}

export function normalizeMinatoSurfaceBinding(value, field = 'binding') {
  const source = object(value, field);
  exactKeys(source, new Set(['schema', 'slot_id', 'target_ref', 'updated_at']), field);
  if (!matchesNamespacedContract(source.schema, MINATO_SURFACE_BINDING_CONTRACT)) invalid(`${field}.schema`);
  return Object.freeze({
    schema: MINATO_SURFACE_BINDING_CONTRACT,
    slot_id: slotId(source.slot_id, `${field}.slot_id`),
    target_ref: normalizeMinatoBindingTarget(source.target_ref, `${field}.target_ref`),
    ...(source.updated_at
      ? { updated_at: text(source.updated_at, 80, `${field}.updated_at`, { required: true }) }
      : {}),
  });
}

export function normalizeMinatoSurfaceInstance(value, field = 'instance') {
  const source = object(value, field);
  exactKeys(
    source,
    new Set(['schema', 'instance_id', 'project', 'revision', 'bindings', 'created_at', 'updated_at']),
    field,
  );
  if (!matchesNamespacedContract(source.schema, MINATO_SURFACE_INSTANCE_CONTRACT)) {
    invalid(`${field}.schema`, 'MINATO_SURFACE_INSTANCE_INVALID');
  }
  if (!Array.isArray(source.bindings) || source.bindings.length > 64) {
    invalid(`${field}.bindings`, 'MINATO_SURFACE_INSTANCE_INVALID');
  }
  const bindings = source.bindings.map((binding, index) => (
    normalizeMinatoSurfaceBinding(binding, `${field}.bindings[${index}]`)
  ));
  if (new Set(bindings.map((binding) => binding.slot_id)).size !== bindings.length) {
    invalid(`${field}.bindings`, 'MINATO_SURFACE_INSTANCE_INVALID');
  }
  const revision = Number(source.revision);
  if (!Number.isSafeInteger(revision) || revision < 0) {
    invalid(`${field}.revision`, 'MINATO_SURFACE_INSTANCE_INVALID');
  }
  return Object.freeze({
    schema: MINATO_SURFACE_INSTANCE_CONTRACT,
    instance_id: identifier(source.instance_id, `${field}.instance_id`),
    project: text(source.project, 240, `${field}.project`),
    revision,
    bindings: Object.freeze(bindings),
    ...(source.created_at
      ? { created_at: text(source.created_at, 80, `${field}.created_at`, { required: true }) }
      : {}),
    ...(source.updated_at
      ? { updated_at: text(source.updated_at, 80, `${field}.updated_at`, { required: true }) }
      : {}),
  });
}

export function normalizeMinatoPortableProfile(value, field = 'profile') {
  const source = object(value, field);
  exactKeys(source, new Set([
    'title', 'base_profile_id', 'density', 'device', 'view_order', 'hidden_views',
    'emphasis', 'module_order', 'hidden_modules', 'module_emphasis', 'accessibility',
  ]), field);
  const draft = normalizeMinatoProfileDraft({ ...source, source_refs: [] });
  return Object.freeze({
    title: draft.title,
    base_profile_id: draft.base_profile_id,
    density: draft.density,
    device: draft.device,
    view_order: draft.view_order,
    hidden_views: draft.hidden_views,
    emphasis: draft.emphasis,
    module_order: draft.module_order,
    hidden_modules: draft.hidden_modules,
    module_emphasis: draft.module_emphasis,
    accessibility: draft.accessibility,
  });
}

function normalizeModuleRequirement(value, field) {
  const source = object(value, field);
  exactKeys(source, new Set(['type', 'version']), field);
  return Object.freeze({
    type: normalizeMinatoModuleType(source.type, `${field}.type`),
    version: normalizeMinatoModuleVersion(source.version, `${field}.version`),
  });
}

function normalizeBindingHint(value, field) {
  const source = object(value, field);
  exactKeys(source, new Set(['slot_id', 'target_ref']), field);
  return Object.freeze({
    slot_id: slotId(source.slot_id, `${field}.slot_id`),
    target_ref: normalizeMinatoBindingTarget(source.target_ref, `${field}.target_ref`),
  });
}

function normalizeSourceContracts(value, field) {
  const source = object(value, field);
  exactKeys(source, new Set(['surface', 'profile', 'module', 'binding']), field);
  const output = Object.freeze({
    surface: text(source.surface, 160, `${field}.surface`, { required: true }),
    profile: text(source.profile, 160, `${field}.profile`, { required: true }),
    module: text(source.module, 160, `${field}.module`, { required: true }),
    binding: text(source.binding, 160, `${field}.binding`, { required: true }),
  });
  if (!matchesNamespacedContract(output.profile, MINATO_PROFILE_CONTRACT)
    || output.module !== MINATO_MODULE_CONTRACT_VERSION
    || !matchesNamespacedContract(output.binding, MINATO_SURFACE_BINDING_CONTRACT)) {
    invalid(field);
  }
  return output;
}

export function normalizeMinatoSurfacePackage(value, {
  requireIntegrity = true,
} = {}) {
  const source = object(value, 'package');
  exactKeys(source, new Set([
    'schema', 'created_at', 'profile', 'binding_slots', 'module_requirements',
    'binding_hints', 'source_contracts', 'package_sha256',
  ]), 'package');
  if (!matchesNamespacedContract(source.schema, MINATO_SURFACE_PACKAGE_CONTRACT)) invalid('package.schema');
  if (!Array.isArray(source.binding_slots) || source.binding_slots.length > 64) {
    invalid('package.binding_slots');
  }
  if (!Array.isArray(source.module_requirements) || source.module_requirements.length > 200) {
    invalid('package.module_requirements');
  }
  if (!Array.isArray(source.binding_hints) || source.binding_hints.length > 64) {
    invalid('package.binding_hints');
  }
  const bindingSlots = source.binding_slots.map((slot, index) => (
    normalizeMinatoBindingSlot(slot, `package.binding_slots[${index}]`)
  ));
  const slotMap = new Map(bindingSlots.map((slot) => [slot.id, slot]));
  if (slotMap.size !== bindingSlots.length) invalid('package.binding_slots');
  const moduleRequirements = source.module_requirements.map((record, index) => (
    normalizeModuleRequirement(record, `package.module_requirements[${index}]`)
  ));
  if (new Set(moduleRequirements.map((record) => record.type)).size !== moduleRequirements.length) {
    invalid('package.module_requirements');
  }
  const bindingHints = source.binding_hints.map((hint, index) => (
    normalizeBindingHint(hint, `package.binding_hints[${index}]`)
  ));
  if (new Set(bindingHints.map((hint) => hint.slot_id)).size !== bindingHints.length) {
    invalid('package.binding_hints');
  }
  for (const hint of bindingHints) {
    const slot = slotMap.get(hint.slot_id);
    if (!slot || !minatoBindingTargetAccepted(slot, hint.target_ref)) {
      invalid('package.binding_hints');
    }
  }
  const digest = text(source.package_sha256, 64, 'package.package_sha256', {
    required: requireIntegrity,
  });
  if (digest && !SHA256.test(digest)) invalid('package.package_sha256');
  return Object.freeze({
    schema: MINATO_SURFACE_PACKAGE_CONTRACT,
    created_at: text(source.created_at, 80, 'package.created_at', { required: true }),
    profile: normalizeMinatoPortableProfile(source.profile),
    binding_slots: Object.freeze(bindingSlots),
    module_requirements: Object.freeze(moduleRequirements),
    binding_hints: Object.freeze(bindingHints),
    source_contracts: normalizeSourceContracts(source.source_contracts, 'package.source_contracts'),
    ...(digest ? { package_sha256: digest } : {}),
  });
}
