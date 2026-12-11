import crypto from 'node:crypto';

import {
  MINATO_SURFACE_MANIFEST_V2,
  normalizeMinatoSurfaceManifestV2,
} from '../../shared/minato_surface_v2_contract.js';

function stableId(prefix, ...parts) {
  return `${prefix}-${crypto.createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 24)}`;
}
function operationAction(registry, caller, operationId, args, ...idParts) {
  const descriptor = registry.descriptor(operationId, caller);
  if (!descriptor) return null;
  return {
    id: stableId('action', operationId, ...idParts),
    kind: 'invoke_operation',
    operation_id: operationId,
    risk: descriptor.risk,
    requires_confirmation: descriptor.requires_approval,
    arguments: args,
  };
}
function mapNavigationAction(action, registry, caller) {
  const operationIds = {
    open_canvas: 'minato.navigate.open_canvas',
    open_chat: 'minato.navigate.open_chat',
    open_workbench: 'minato.navigate.open_workbench',
  };
  const operationId = operationIds[action.kind];
  if (!operationId) return null;
  return operationAction(
    registry, caller, operationId,
    { ...(action.target_ref ? { target_ref: action.target_ref } : {}) },
    action.id,
  );
}
function formalShimantoItems(groups) {
  return groups.map((group) => ({
    id: stableId('shimanto', group.id), title: group.title,
    status: group.status?.state || 'unknown',
    ref: { system: 'minato', kind: 'shimanto', id: group.id, revision: String(group.revision || 0) },
    metadata: { mode: group.mode, member_count: group.members.length, compatibility_projection: false },
    actions: [],
  }));
}
function proposalView(profileStore, shimantoStore, project, registry, caller) {
  const profileProposals = profileStore.listProposals({ project, status: 'pending' }).map((proposal) => ({
    id: stableId('proposal', proposal.proposal_id), title: proposal.draft.title,
    status: 'pending',
    ref: { system: 'minato', kind: 'surface_proposal', id: proposal.proposal_id },
    metadata: {
      proposal_kind: 'surface_profile', device: proposal.draft.device,
      density: proposal.draft.density, hidden_view_count: proposal.preview.hidden_view_count,
    },
    actions: [
      operationAction(registry, caller, 'minato.surface_proposal.apply', {
        proposal_id: proposal.proposal_id, expected_revision: proposal.base_revision,
      }, proposal.proposal_id, 'apply'),
      operationAction(registry, caller, 'minato.surface_proposal.discard', {
        proposal_id: proposal.proposal_id,
      }, proposal.proposal_id, 'discard'),
    ].filter(Boolean),
  }));
  const shimantoProposals = shimantoStore.listProposals({ project, status: 'pending' }).map((proposal) => ({
    id: stableId('proposal', proposal.proposal_id), title: proposal.group.title,
    status: 'pending',
    ref: { system: 'minato', kind: 'shimanto_proposal', id: proposal.proposal_id },
    metadata: {
      proposal_kind: 'shimanto', mode: proposal.group.mode,
      member_count: proposal.group.members.length,
    },
    actions: [
      operationAction(registry, caller, 'minato.shimanto_proposal.apply', {
        proposal_id: proposal.proposal_id, expected_revision: proposal.base_revision,
      }, proposal.proposal_id, 'apply'),
      operationAction(registry, caller, 'minato.shimanto_proposal.discard', {
        proposal_id: proposal.proposal_id,
      }, proposal.proposal_id, 'discard'),
    ].filter(Boolean),
  }));
  const items = [...profileProposals, ...shimantoProposals];
  return {
    id: 'change-proposals', kind: 'change_proposals', priority: 25,
    scope: 'project', state: items.length ? 'ready' : 'empty', items,
  };
}

function workflowRunActions(item, registry, caller) {
  const runId = item.metadata?.run_id || item.ref?.id;
  if (!runId || ['completed', 'failed', 'aborted'].includes(item.status)) return [];
  const approvalId = item.metadata?.pending_approval_ids?.[0];
  if (approvalId) {
    return [
      operationAction(registry, caller, 'minato.workflow_run.approve', {
        run_id: runId, approval_id: approvalId,
      }, runId, approvalId, 'approve'),
      operationAction(registry, caller, 'minato.workflow_run.reject', {
        run_id: runId, approval_id: approvalId,
      }, runId, approvalId, 'reject'),
    ].filter(Boolean);
  }
  if (item.status === 'paused') {
    return [operationAction(
      registry, caller, 'minato.workflow_run.resume', { run_id: runId }, runId, 'resume',
    )].filter(Boolean);
  }
  return [
    operationAction(registry, caller, 'minato.workflow_run.pause', { run_id: runId }, runId, 'pause'),
    operationAction(registry, caller, 'minato.workflow_run.stop', { run_id: runId }, runId, 'stop'),
  ].filter(Boolean);
}

export class MinatoSurfaceV2Service {
  constructor({ baseService, profileStore, shimantoStore, operationRegistry, debugLog = null } = {}) {
    if (!baseService || !profileStore || !shimantoStore || !operationRegistry) {
      throw new TypeError('MinatoSurfaceV2Service dependencies are incomplete');
    }
    this.baseService = baseService;
    this.profileStore = profileStore;
    this.shimantoStore = shimantoStore;
    this.operationRegistry = operationRegistry;
    this.debugLog = debugLog;
  }
  async getManifest({ project = '', caller, correlationId } = {}) {
    const base = await this.baseService.getManifest({ project, correlationId });
    const selectedProject = base.context.project?.title || project || '';
    const selection = this.profileStore.selected(selectedProject);
    const profiles = this.profileStore.listProfiles();
    const formalGroups = this.shimantoStore.list({ project: selectedProject });
    const views = base.views.map((view) => {
      const items = view.kind === 'shimanto_chapters' && formalGroups.length
        ? formalShimantoItems(formalGroups)
        : view.items.map((item) => ({
          ...item,
          actions: view.kind === 'workflow_runs'
            ? workflowRunActions(item, this.operationRegistry, caller)
            : item.actions.map((action) => mapNavigationAction(action, this.operationRegistry, caller)).filter(Boolean),
        }));
      return { ...view, items, state: items.length ? view.state === 'degraded' ? 'degraded' : 'ready' : 'empty' };
    });
    views.push(proposalView(
      this.profileStore, this.shimantoStore, selectedProject,
      this.operationRegistry, caller,
    ));
    const operations = this.operationRegistry.list(caller).map(({ id, title, risk, requires_approval }) => ({
      id, title, risk, requires_approval,
    }));
    const revision = `surface-${crypto.createHash('sha256').update(JSON.stringify({
      base: base.revision, profile: selection.profile.id, profile_revision: selection.revision,
      shimanto_revision: this.shimantoStore.revision(), views, operations,
    })).digest('hex').slice(0, 24)}`;
    const manifest = normalizeMinatoSurfaceManifestV2({
      ...base,
      schema: MINATO_SURFACE_MANIFEST_V2,
      revision,
      context: {
        ...base.context,
        shimanto_groups: formalGroups.length
          ? formalGroups.map((group) => ({ system: 'minato', kind: 'shimanto', id: group.id, revision: String(group.revision || 0) }))
          : base.context.shimanto_groups,
      },
      views,
      profile: selection.profile,
      profiles,
      profile_revision: selection.revision,
      operations,
    });
    this.debugLog?.record?.('minato.surface.v2.completed', {
      has_project: Boolean(base.context.project), profile_id: selection.profile.id,
      profile_source: selection.profile.source, profile_count: profiles.length,
      operation_count: operations.length, formal_shimanto_count: formalGroups.length,
      proposal_count: views.at(-1)?.items?.length || 0,
    }, { correlationId });
    return manifest;
  }
}
