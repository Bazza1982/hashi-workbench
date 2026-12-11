export const MINATO_PROFILE_CONTRACT = 'hashi_minato_surface_profile/v1';
export const MINATO_SURFACE_PROPOSAL_CONTRACT = 'hashi_minato_surface_proposal/v1';
export const MINATO_PROFILE_DENSITIES = Object.freeze(['comfortable', 'compact', 'spacious']);
export const MINATO_PROFILE_DEVICES = Object.freeze(['adaptive', 'desktop', 'mobile']);

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const VIEW_KIND = /^[a-z][a-z0-9_]{0,79}$/;

export class MinatoProfileContractError extends Error {
  constructor(message, field = '') {
    super(message);
    this.name = 'MinatoProfileContractError';
    this.code = 'MINATO_PROFILE_INVALID';
    this.field = field;
    this.status = 400;
  }
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MinatoProfileContractError(`${field} must be an object.`, field);
  }
  return value;
}
function text(value, maximum, field, required = false) {
  const output = String(value ?? '').trim();
  if (required && !output) throw new MinatoProfileContractError(`${field} is required.`, field);
  if (output.length > maximum) throw new MinatoProfileContractError(`${field} is too long.`, field);
  return output;
}
function identifier(value, field) {
  const output = text(value, 160, field, true);
  if (!IDENTIFIER.test(output)) throw new MinatoProfileContractError(`${field} is invalid.`, field);
  return output;
}
function viewKinds(value, field) {
  if (!Array.isArray(value) || value.length > 64) {
    throw new MinatoProfileContractError(`${field} is invalid.`, field);
  }
  const output = [...new Set(value.map((item, index) => {
    const kind = text(item, 80, `${field}[${index}]`, true);
    if (!VIEW_KIND.test(kind)) {
      throw new MinatoProfileContractError(`${field}[${index}] is invalid.`, `${field}[${index}]`);
    }
    return kind;
  }))];
  return output;
}

function moduleSelectors(value, field) {
  if (!Array.isArray(value) || value.length > 128) {
    throw new MinatoProfileContractError(`${field} is invalid.`, field);
  }
  return [...new Set(value.map((item, index) => identifier(item, `${field}[${index}]`)))];
}

export function normalizeMinatoProfile(value) {
  const source = object(value, 'profile');
  const density = text(source.density || 'comfortable', 40, 'profile.density', true);
  if (!MINATO_PROFILE_DENSITIES.includes(density)) {
    throw new MinatoProfileContractError('profile.density is unsupported.', 'profile.density');
  }
  const device = text(source.device || 'adaptive', 40, 'profile.device', true);
  if (!MINATO_PROFILE_DEVICES.includes(device)) {
    throw new MinatoProfileContractError('profile.device is unsupported.', 'profile.device');
  }
  const accessibility = source.accessibility === undefined
    ? {}
    : object(source.accessibility, 'profile.accessibility');
  return Object.freeze({
    schema: MINATO_PROFILE_CONTRACT,
    id: identifier(source.id, 'profile.id'),
    title: text(source.title, 120, 'profile.title', true),
    source: ['built_in', 'proposal'].includes(source.source) ? source.source : 'proposal',
    density,
    device,
    view_order: viewKinds(source.view_order || [], 'profile.view_order'),
    hidden_views: viewKinds(source.hidden_views || [], 'profile.hidden_views'),
    emphasis: viewKinds(source.emphasis || [], 'profile.emphasis'),
    ...(Object.hasOwn(source, 'module_order') ? {
      module_order: moduleSelectors(source.module_order || [], 'profile.module_order'),
    } : {}),
    ...(Object.hasOwn(source, 'hidden_modules') ? {
      hidden_modules: moduleSelectors(source.hidden_modules || [], 'profile.hidden_modules'),
    } : {}),
    ...(Object.hasOwn(source, 'module_emphasis') ? {
      module_emphasis: moduleSelectors(source.module_emphasis || [], 'profile.module_emphasis'),
    } : {}),
    accessibility: Object.freeze({
      keyboard_priority: accessibility.keyboard_priority === true,
      simplified_hierarchy: accessibility.simplified_hierarchy === true,
      announce_updates: accessibility.announce_updates !== false,
    }),
    ...(source.created_at ? { created_at: text(source.created_at, 80, 'profile.created_at') } : {}),
    ...(source.created_by ? { created_by: identifier(source.created_by, 'profile.created_by') } : {}),
  });
}

export function normalizeMinatoProfileDraft(value) {
  const source = object(value, 'draft');
  const accessibility = source.accessibility === undefined
    ? {}
    : object(source.accessibility, 'draft.accessibility');
  const density = text(source.density || 'comfortable', 40, 'draft.density', true);
  if (!MINATO_PROFILE_DENSITIES.includes(density)) {
    throw new MinatoProfileContractError('draft.density is unsupported.', 'draft.density');
  }
  const device = text(source.device || 'adaptive', 40, 'draft.device', true);
  if (!MINATO_PROFILE_DEVICES.includes(device)) {
    throw new MinatoProfileContractError('draft.device is unsupported.', 'draft.device');
  }
  return Object.freeze({
    project: text(source.project, 240, 'draft.project'),
    title: text(source.title, 120, 'draft.title', true),
    base_profile_id: identifier(source.base_profile_id || 'operator', 'draft.base_profile_id'),
    density,
    device,
    view_order: viewKinds(source.view_order || [], 'draft.view_order'),
    hidden_views: viewKinds(source.hidden_views || [], 'draft.hidden_views'),
    emphasis: viewKinds(source.emphasis || [], 'draft.emphasis'),
    module_order: moduleSelectors(source.module_order || [], 'draft.module_order'),
    hidden_modules: moduleSelectors(source.hidden_modules || [], 'draft.hidden_modules'),
    module_emphasis: moduleSelectors(source.module_emphasis || [], 'draft.module_emphasis'),
    accessibility: Object.freeze({
      keyboard_priority: accessibility.keyboard_priority === true,
      simplified_hierarchy: accessibility.simplified_hierarchy === true,
      announce_updates: accessibility.announce_updates !== false,
    }),
    source_refs: Array.isArray(source.source_refs)
      ? source.source_refs.slice(0, 64).map((ref, index) => {
        const record = object(ref, `draft.source_refs[${index}]`);
        return Object.freeze({
          system: identifier(record.system, `draft.source_refs[${index}].system`),
          kind: identifier(record.kind, `draft.source_refs[${index}].kind`),
          id: identifier(record.id, `draft.source_refs[${index}].id`),
          ...(record.revision ? {
            revision: text(record.revision, 160, `draft.source_refs[${index}].revision`),
          } : {}),
        });
      })
      : [],
  });
}

export const MINATO_PROFILE_DRAFT_JSON_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: {
    project: { type: 'string', maxLength: 240 },
    title: { type: 'string', minLength: 1, maxLength: 120 },
    base_profile_id: { type: 'string', minLength: 1, maxLength: 160 },
    density: { type: 'string', enum: MINATO_PROFILE_DENSITIES },
    device: { type: 'string', enum: MINATO_PROFILE_DEVICES },
    view_order: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 80 } },
    hidden_views: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 80 } },
    emphasis: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 80 } },
    module_order: { type: 'array', maxItems: 128, items: { type: 'string', maxLength: 160 } },
    hidden_modules: { type: 'array', maxItems: 128, items: { type: 'string', maxLength: 160 } },
    module_emphasis: { type: 'array', maxItems: 128, items: { type: 'string', maxLength: 160 } },
    accessibility: {
      type: 'object',
      additionalProperties: false,
      properties: {
        keyboard_priority: { type: 'boolean' },
        simplified_hierarchy: { type: 'boolean' },
        announce_updates: { type: 'boolean' },
      },
    },
    source_refs: {
      type: 'array',
      maxItems: 64,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['system', 'kind', 'id'],
        properties: {
          system: { type: 'string', minLength: 1, maxLength: 160 },
          kind: { type: 'string', minLength: 1, maxLength: 160 },
          id: { type: 'string', minLength: 1, maxLength: 160 },
          revision: { type: 'string', maxLength: 160 },
        },
      },
    },
  },
});
