import { agentRegistryStatus } from '../agent-registry/agentRegistryPolicy.js';
import { RosterError } from '../../../shared/roster_layout_contract.js';
import {
  materializeRosterDraft,
  moveRosterMembers,
  projectAgentMembers,
  projectRosterSections,
  rosterGroupLabels,
  UNGROUPED_ID,
} from '../roster/rosterPolicy.js';

export const CONTROL_PANEL_DENSITIES = Object.freeze(['compact', 'list', 'standard']);
export const CONTROL_PANEL_ARRANGEMENTS = Object.freeze(['grouped', 'sorted']);

export function normalizeControlPanelArrangement(value) {
  return CONTROL_PANEL_ARRANGEMENTS.includes(value) ? value : 'grouped';
}

export function normalizeControlPanelDensity(value) {
  return CONTROL_PANEL_DENSITIES.includes(value) ? value : 'compact';
}

export function controlPanelPreview(state) {
  const summary = state?.previewSummary;
  if (!summary || typeof summary !== 'object') return { text: '', time: null, role: null };
  return {
    text: String(summary.preview || '').trim().slice(0, 280),
    time: Number.isSafeInteger(summary.time) ? summary.time : null,
    role: String(summary.role || '').trim().slice(0, 32) || null,
  };
}

function searchable(agent, groupLabel) {
  return [
    agent?.displayName,
    agent?.display_name,
    agent?.name,
    agent?.id,
    agent?.role,
    agent?.activeBackend,
    agent?.engine,
    agent?.model,
    groupLabel,
  ].filter(Boolean).join(' ').toLocaleLowerCase();
}

export function selectControlPanelAgents(
  agents,
  stateMap,
  { query = '', status = 'all', sort = 'status', internetReachable = true, groupLabels } = {},
) {
  const wanted = String(query || '').trim().toLocaleLowerCase();
  const statusRank = { active: 0, starting: 1, no_internet: 2, degraded: 3, stopped: 4, inactive: 5 };
  const statusOptions = { internetReachable };
  return [...(agents || [])].filter((agent) => {
    const agentStatus = agentRegistryStatus(agent, statusOptions);
    const matchesStatus = status === 'all'
      || status === agentStatus
      || (status === 'active' && agent.isActive && agentStatus !== 'stopped')
      || (status === 'inactive' && ['stopped', 'inactive'].includes(agentStatus));
    return matchesStatus && (!wanted || searchable(agent, groupLabels?.get(agent.id)).includes(wanted));
  }).sort((left, right) => {
    if (sort === 'manual') return 0;
    if (sort === 'name') {
      return (left.displayName || left.name || left.id || '')
        .localeCompare(right.displayName || right.name || right.id || '');
    }
    if (sort === 'recent') {
      const delta = (controlPanelPreview(stateMap?.[right.id]).time || 0)
        - (controlPanelPreview(stateMap?.[left.id]).time || 0);
      if (delta) return delta;
    }
    const statusDelta = (statusRank[agentRegistryStatus(left, statusOptions)] ?? 9)
      - (statusRank[agentRegistryStatus(right, statusOptions)] ?? 9);
    if (statusDelta) return statusDelta;
    return (left.displayName || left.name || left.id || '')
      .localeCompare(right.displayName || right.name || right.id || '');
  });
}

export function controlPanelSections(agents, layout, ungroupedLabel, { includeEmpty = false } = {}) {
  if (!layout?.scope_id || !layout?.groups?.length) {
    return [{ id: 'all', name: '', agents }];
  }
  const members = projectAgentMembers(agents, layout.scope_id);
  const projection = projectRosterSections(layout, members);
  return projection.sections
    .map((section) => ({
      id: section.id,
      name: section.id === UNGROUPED_ID ? ungroupedLabel : section.name,
      agents: section.members.map((member) => member.data),
    }))
    .filter((section) => includeEmpty || section.agents.length);
}

export function controlPanelGroupLabels(agents, layout, ungroupedLabel) {
  if (!layout?.scope_id || !layout?.groups?.length) {
    return new Map((agents || []).map((agent) => [agent.id, ungroupedLabel]));
  }
  return rosterGroupLabels(layout, projectAgentMembers(agents, layout.scope_id), ungroupedLabel);
}

export function moveControlPanelAgentToGroup(layout, agents, agentId, targetGroupId) {
  if (!layout?.scope_id || !agentId || !targetGroupId) return layout;
  const members = projectAgentMembers(agents, layout.scope_id);
  const member = members.find((item) => item.subjectId === agentId);
  if (!member) return layout;
  if (member.identityVerified === false) {
    throw new RosterError('roster_identity_unavailable', 'Member identity is unavailable.');
  }
  const draft = materializeRosterDraft(layout, members);
  const projection = projectRosterSections(draft, members);
  const currentGroupId = projection.sections
    .find((section) => section.members.some((item) => item.id === member.id))?.id;
  if (currentGroupId === targetGroupId) return layout;
  return moveRosterMembers(draft, [member.id], targetGroupId);
}
