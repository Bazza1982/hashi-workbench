import {
  MINATO_CONTEXT_SNAPSHOT_VERSION,
  MINATO_SURFACE_MANIFEST_VERSION,
  normalizeMinatoSurfaceManifest,
} from './minato_surface_contract.js';
import { normalizeMinatoProfile } from './minato_profile_contract.js';
import { matchesNamespacedContract } from './namespaced_contract.js';

export const MINATO_SURFACE_MANIFEST_V2 = 'hashi_minato_surface_manifest/v2';
export const MINATO_OPERATION_ACTION_KIND = 'invoke_operation';
// The store keeps its original 200-custom-Profile capacity. A manifest always
// carries those custom Profiles alongside the built-in ones, so the manifest
// capacity covers both instead of shrinking what the store already accepted.
export const MINATO_SURFACE_CUSTOM_PROFILE_LIMIT = 200;
export const MINATO_SURFACE_BUILT_IN_PROFILE_LIMIT = 5;
export const MINATO_SURFACE_PROFILE_LIMIT = MINATO_SURFACE_CUSTOM_PROFILE_LIMIT
  + MINATO_SURFACE_BUILT_IN_PROFILE_LIMIT;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

function invalid(field) {
  const error = new Error(`${field} is invalid.`);
  error.name = 'MinatoSurfaceContractError';
  error.code = 'MINATO_SURFACE_INVALID';
  error.field = field;
  throw error;
}
function identifier(value, field) {
  const output = String(value ?? '').trim();
  if (!IDENTIFIER.test(output)) invalid(field);
  return output;
}
export function normalizeMinatoArgumentValue(value, field = 'value', depth = 0) {
  if (depth > 5) invalid(field);
  if (typeof value === 'string') return value.slice(0, 4000);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value === null) return null;
  if (Array.isArray(value) && value.length <= 64) {
    return value.map((item, index) => normalizeMinatoArgumentValue(item, `${field}[${index}]`, depth + 1));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length > 32) invalid(field);
    return Object.fromEntries(entries.map(([key, item]) => {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) invalid(`${field}.${key}`);
      return [key, normalizeMinatoArgumentValue(item, `${field}.${key}`, depth + 1)];
    }));
  }
  invalid(field);
}
export function normalizeMinatoOperationAction(action, field = 'action') {
  if (!action || typeof action !== 'object' || Array.isArray(action)) invalid(field);
  if (action.kind !== MINATO_OPERATION_ACTION_KIND) invalid(`${field}.kind`);
  const risk = String(action.risk || 'read');
  if (!['read', 'proposal', 'consequential'].includes(risk)) invalid(`${field}.risk`);
  return Object.freeze({
    id: identifier(action.id, `${field}.id`),
    kind: MINATO_OPERATION_ACTION_KIND,
    operation_id: identifier(action.operation_id, `${field}.operation_id`),
    risk,
    requires_confirmation: action.requires_confirmation === true,
    arguments: normalizeMinatoArgumentValue(action.arguments || {}, `${field}.arguments`),
  });
}

export function normalizeMinatoSurfaceManifestV2(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('manifest');
  if (!matchesNamespacedContract(value.schema, MINATO_SURFACE_MANIFEST_V2)) invalid('manifest.schema');
  const sourceViews = Array.isArray(value.views) ? value.views : invalid('manifest.views');
  const actionTable = new Map();
  const validationViews = sourceViews.map((view, viewIndex) => ({
    ...view,
    items: (view.items || []).map((item, itemIndex) => {
      const actions = (item.actions || []).map((action, actionIndex) => (
        normalizeMinatoOperationAction(action, `manifest.views[${viewIndex}].items[${itemIndex}].actions[${actionIndex}]`)
      ));
      actionTable.set(`${view.id}\0${item.id}`, actions);
      return { ...item, actions: [] };
    }),
  }));
  const base = normalizeMinatoSurfaceManifest({
    ...value,
    schema: MINATO_SURFACE_MANIFEST_VERSION,
    context: { ...value.context, schema: MINATO_CONTEXT_SNAPSHOT_VERSION },
    views: validationViews,
  });
  if (!Array.isArray(value.profiles) || value.profiles.length > MINATO_SURFACE_PROFILE_LIMIT) {
    invalid('manifest.profiles');
  }
  const profiles = value.profiles.map(normalizeMinatoProfile);
  const profileIds = new Set();
  for (const profile of profiles) {
    if (profileIds.has(profile.id)) invalid('manifest.profiles');
    profileIds.add(profile.id);
  }
  const profile = normalizeMinatoProfile(value.profile);
  if (!profileIds.has(profile.id)) invalid('manifest.profile');
  if (!Array.isArray(value.operations) || value.operations.length > 200) invalid('manifest.operations');
  const operations = value.operations.map((record, index) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) invalid(`manifest.operations[${index}]`);
    const risk = String(record.risk || 'read');
    if (!['read', 'proposal', 'consequential'].includes(risk)) invalid(`manifest.operations[${index}].risk`);
    return Object.freeze({
      id: identifier(record.id, `manifest.operations[${index}].id`),
      title: String(record.title || record.id).trim().slice(0, 120),
      risk,
      requires_approval: record.requires_approval === true,
    });
  });
  const operationIds = new Set();
  for (const operation of operations) {
    if (operationIds.has(operation.id)) invalid('manifest.operations');
    operationIds.add(operation.id);
  }
  for (const actions of actionTable.values()) {
    for (const action of actions) {
      if (!operationIds.has(action.operation_id)) invalid('manifest.views.actions.operation_id');
    }
  }
  return Object.freeze({
    ...base,
    schema: MINATO_SURFACE_MANIFEST_V2,
    profile,
    profiles: Object.freeze(profiles),
    profile_revision: Number.isSafeInteger(Number(value.profile_revision))
      ? Number(value.profile_revision) : 0,
    operations: Object.freeze(operations),
    views: Object.freeze(base.views.map((view) => Object.freeze({
      ...view,
      items: Object.freeze(view.items.map((item) => Object.freeze({
        ...item,
        actions: Object.freeze(actionTable.get(`${view.id}\0${item.id}`) || []),
      }))),
    }))),
  });
}
