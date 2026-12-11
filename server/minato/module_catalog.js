import {
  MINATO_MODULE_DEFINITION_VERSION,
  MINATO_MODULE_INSTANCE_VERSION,
} from '../../shared/minato_module_contract.js';

export const OFFICIAL_MINATO_MODULE_TYPES = Object.freeze([
  'hashi.summary',
  'hashi.collection',
  'hashi.navigator',
  'hashi.detail',
  'hashi.editor',
  'hashi.workflow',
  'hashi.insight',
  'hashi.decision',
  'hashi.collaboration',
  'hashi.timeline',
  'hashi.spatial',
  'hashi.output',
]);

const VIEW_MODULE_TYPES = Object.freeze({
  current_objective: 'hashi.summary',
  shimanto_chapters: 'hashi.workflow',
  approval_queue: 'hashi.decision',
  agent_party: 'hashi.collaboration',
  workflow_library: 'hashi.collection',
  workflow_runs: 'hashi.workflow',
  canvas_library: 'hashi.spatial',
  artefact_inventory: 'hashi.collection',
  activity_timeline: 'hashi.timeline',
  change_proposals: 'hashi.decision',
});

const VIEW_TITLES = Object.freeze({
  current_objective: 'Current objective',
  shimanto_chapters: 'Chapters',
  approval_queue: 'Approval queue',
  agent_party: 'Agent party',
  workflow_library: 'Workflow sources',
  workflow_runs: 'Workflow runs',
  canvas_library: 'Canvas maps',
  artefact_inventory: 'Artefact inventory',
  activity_timeline: 'Recent activity',
  change_proposals: 'Change proposals',
});

const TYPE_PRESENTATIONS = Object.freeze({
  'hashi.summary': ['auto', 'card', 'expanded'],
  'hashi.collection': ['auto', 'card', 'list', 'grid', 'table', 'compact'],
  'hashi.navigator': ['auto', 'card', 'list', 'compact'],
  'hashi.detail': ['auto', 'card', 'expanded'],
  'hashi.editor': ['auto', 'card', 'expanded'],
  'hashi.workflow': ['auto', 'card', 'list', 'expanded'],
  'hashi.insight': ['auto', 'card', 'grid', 'expanded'],
  'hashi.decision': ['auto', 'card', 'list', 'expanded'],
  'hashi.collaboration': ['auto', 'card', 'list', 'grid', 'compact'],
  'hashi.timeline': ['auto', 'card', 'list', 'compact'],
  'hashi.spatial': ['auto', 'card', 'grid', 'expanded'],
  'hashi.output': ['auto', 'card', 'list', 'expanded'],
});

const GENERIC_PAYLOAD_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: true,
  properties: {
    items: {
      type: 'array',
      maxItems: 200,
      items: { type: 'object', additionalProperties: true },
    },
    metrics: {
      type: 'array',
      maxItems: 64,
      items: { type: 'object', additionalProperties: true },
    },
  },
});

function definition(type) {
  return Object.freeze({
    schema: MINATO_MODULE_DEFINITION_VERSION,
    type,
    version: '1.0.0',
    contract_range: '^1.0.0',
    renderer_kind: type,
    fallback_type: type === 'hashi.collection' ? type : 'hashi.collection',
    render_mode: 'declarative',
    required_capabilities: [],
    optional_capabilities: [
      'minato.accessibility.announce',
      'minato.event.subscribe',
      'minato.operation.invoke',
      'minato.resource.read',
    ],
    payload_schema: GENERIC_PAYLOAD_SCHEMA,
    supported_states: [
      'loading', 'ready', 'empty', 'degraded', 'error', 'permission_required',
      'approval_pending',
    ],
    presentations: TYPE_PRESENTATIONS[type],
    data_classifications: ['workspace.private'],
    publisher: { id: 'hashi.core', name: 'HASHI', version: '1.0.0' },
  });
}

export const OFFICIAL_MINATO_MODULE_DEFINITIONS = Object.freeze(
  OFFICIAL_MINATO_MODULE_TYPES.map(definition),
);

export function createOfficialMinatoModuleProvider() {
  return Object.freeze({
    id: 'hashi.core',
    version: '1.0.0',
    optional: false,
    definitions: OFFICIAL_MINATO_MODULE_DEFINITIONS,
    instances: ({ surface }) => (surface?.views || []).map((view) => (
      createOfficialMinatoModuleFromView(view, surface.profile)
    )),
  });
}

function uniqueReferences(items) {
  const records = new Map();
  for (const item of items) {
    if (!item?.ref) continue;
    const key = `${item.ref.system}\0${item.ref.kind}\0${item.ref.id}\0${item.ref.revision || ''}`;
    records.set(key, item.ref);
  }
  return [...records.values()];
}

function layoutFor(view, profile) {
  const emphasized = new Set(profile?.emphasis || []).has(view.kind);
  const wide = emphasized || ['current_objective', 'activity_timeline'].includes(view.kind);
  return {
    span: wide ? 'wide' : 'medium',
    region: 'main',
    presentation: view.kind === 'activity_timeline' ? 'list' : 'auto',
    density: 'inherit',
    collapsible: !['current_objective', 'approval_queue'].includes(view.kind),
    initially_collapsed: false,
  };
}

export function createOfficialMinatoModuleFromView(view, profile = {}) {
  const type = VIEW_MODULE_TYPES[view.kind] || 'hashi.collection';
  return Object.freeze({
    schema: MINATO_MODULE_INSTANCE_VERSION,
    id: `module:${view.id}`,
    type,
    module_version: '1.0.0',
    semantic_role: view.kind,
    title: VIEW_TITLES[view.kind] || 'Additional capability',
    state: view.state,
    scope: view.scope,
    priority: view.priority,
    resource_refs: uniqueReferences(view.items || []),
    actions: [],
    layout: layoutFor(view, profile),
    payload: { items: view.items || [] },
    extensions: {
      'hashi.legacy_view': {
        view_id: view.id,
        view_kind: view.kind,
      },
    },
  });
}

export const MINATO_VIEW_MODULE_TYPE_MAP = VIEW_MODULE_TYPES;
