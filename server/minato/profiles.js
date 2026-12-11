import { normalizeMinatoProfile } from '../../shared/minato_profile_contract.js';

const ALL_VIEWS = Object.freeze([
  'current_objective',
  'workflow_runs',
  'shimanto_chapters',
  'approval_queue',
  'agent_party',
  'workflow_library',
  'canvas_library',
  'artefact_inventory',
  'activity_timeline',
]);

const BUILT_INS = [
  {
    id: 'researcher', title: 'Researcher', source: 'built_in', density: 'comfortable', device: 'desktop',
    view_order: ['current_objective', 'workflow_runs', 'workflow_library', 'artefact_inventory', 'approval_queue', 'activity_timeline', 'agent_party', 'canvas_library', 'shimanto_chapters'],
    hidden_views: [], emphasis: ['workflow_library', 'artefact_inventory', 'approval_queue'],
    accessibility: {},
  },
  {
    id: 'operator', title: 'Operator', source: 'built_in', density: 'comfortable', device: 'adaptive',
    view_order: ALL_VIEWS, hidden_views: [], emphasis: ['current_objective', 'approval_queue', 'activity_timeline'],
    accessibility: {},
  },
  {
    id: 'executive', title: 'Executive', source: 'built_in', density: 'spacious', device: 'desktop',
    view_order: ['current_objective', 'workflow_runs', 'approval_queue', 'shimanto_chapters', 'artefact_inventory', 'activity_timeline', 'agent_party', 'workflow_library', 'canvas_library'],
    hidden_views: ['canvas_library'], emphasis: ['current_objective', 'approval_queue', 'artefact_inventory'],
    accessibility: { simplified_hierarchy: true },
  },
  {
    id: 'compact', title: 'Compact mobile', source: 'built_in', density: 'compact', device: 'mobile',
    view_order: ['approval_queue', 'workflow_runs', 'current_objective', 'agent_party', 'activity_timeline', 'shimanto_chapters', 'workflow_library', 'canvas_library', 'artefact_inventory'],
    hidden_views: ['canvas_library', 'artefact_inventory'], emphasis: ['approval_queue', 'current_objective', 'agent_party'],
    accessibility: {},
  },
  {
    id: 'accessibility', title: 'Accessibility first', source: 'built_in', density: 'spacious', device: 'adaptive',
    view_order: ['current_objective', 'workflow_runs', 'approval_queue', 'agent_party', 'shimanto_chapters', 'workflow_library', 'artefact_inventory', 'activity_timeline', 'canvas_library'],
    hidden_views: ['canvas_library', 'activity_timeline'], emphasis: ['current_objective', 'approval_queue'],
    accessibility: { keyboard_priority: true, simplified_hierarchy: true, announce_updates: true },
  },
].map((profile) => normalizeMinatoProfile(profile));

export const BUILT_IN_MINATO_PROFILES = Object.freeze(BUILT_INS);
export const DEFAULT_MINATO_PROFILE_ID = 'operator';

export function findBuiltInMinatoProfile(id) {
  return BUILT_IN_MINATO_PROFILES.find((profile) => profile.id === id) || null;
}
