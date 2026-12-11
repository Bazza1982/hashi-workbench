import crypto from 'node:crypto';

import {
  MINATO_CONTEXT_SNAPSHOT_VERSION,
  MINATO_SURFACE_MANIFEST_VERSION,
  normalizeMinatoSurfaceManifest,
} from '../../shared/minato_surface_contract.js';
import { projectSlug } from '../project_log.js';

const PENDING_APPROVAL_STATES = new Set(['awaiting_approval', 'pending', 'waiting']);
const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Read each manifest source on its own. One failing reader (a corrupt
 * workflow-run record, an unreachable artefact store) degrades only the view
 * it feeds; the rest of the operation surface must still be served.
 */
async function settleSources(sources, warnings, onDegraded) {
  return Promise.all(sources.map(async ([label, read, warning]) => {
    try {
      return await Promise.resolve(read());
    } catch (error) {
      warnings.push({ code: warning });
      onDegraded?.(label, warning, error);
      return null;
    }
  }));
}

function boundedText(value, maximum = 240) {
  return String(value ?? '').trim().slice(0, maximum);
}

function stableId(prefix, ...parts) {
  const hash = crypto.createHash('sha256')
    .update(parts.map((part) => String(part ?? '')).join('\0'), 'utf8')
    .digest('hex')
    .slice(0, 24);
  return `${prefix}-${hash}`;
}

function resourceId(value, prefix = 'resource') {
  const candidate = boundedText(value, 160);
  return SAFE_IDENTIFIER.test(candidate) ? candidate : stableId(prefix, candidate);
}

function uniqueStrings(values, maximum = 100) {
  return [...new Set(asArray(values).map((value) => boundedText(value)).filter(Boolean))]
    .slice(0, maximum);
}

function normalizeProjects(value) {
  const records = Array.isArray(value) ? value : asArray(value?.projects);
  const projects = new Map();
  for (const record of records) {
    const title = boundedText(record?.name || record?.title);
    const id = boundedText(record?.slug || projectSlug(title), 160);
    if (!title || !SAFE_IDENTIFIER.test(id)) continue;
    projects.set(id, { id, title });
  }
  return [...projects.values()].sort((left, right) => left.title.localeCompare(right.title));
}

function resolveProject(requestedValue, projects) {
  const requested = boundedText(requestedValue);
  if (!requested) return projects.length === 1 ? projects[0] : null;
  const slug = projectSlug(requested);
  const slugMayMatch = slug !== 'default' || requested.toLowerCase() === 'default';
  return projects.find((project) => (
    project.id.toLowerCase() === requested.toLowerCase()
    || (slugMayMatch && project.id.toLowerCase() === slug)
    || project.title.toLowerCase() === requested.toLowerCase()
  )) || null;
}

function latestValue(entries, selector, fallback) {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const candidate = selector(entries[index]);
    if (Array.isArray(candidate) ? candidate.length : candidate) return candidate;
  }
  return fallback;
}

function reference(system, kind, id, revision) {
  return {
    system: resourceId(system, 'system'),
    kind: resourceId(kind, 'kind'),
    id: resourceId(id, kind),
    ...(revision === undefined || revision === null || revision === ''
      ? {}
      : { revision: boundedText(revision, 160) }),
  };
}

function action(kind, ref) {
  return {
    id: stableId('action', kind, ref.system, ref.kind, ref.id),
    kind,
    target_ref: ref,
  };
}

function view(id, kind, priority, items, { scope = 'project', degraded = false } = {}) {
  return {
    id,
    kind,
    priority,
    scope,
    state: degraded ? 'degraded' : items.length ? 'ready' : 'empty',
    items,
  };
}

function projectMatches(bindingProject, project) {
  if (!project || !bindingProject) return false;
  const candidate = boundedText(bindingProject);
  return candidate.toLowerCase() === project.title.toLowerCase()
    || projectSlug(candidate) === project.id;
}

function canvasRecords(canvases, getCanvasBinding, project, explicitCanvasId = '', projectRequired = false) {
  let failedBindings = 0;
  const records = asArray(canvases)
    .filter((canvas) => !explicitCanvasId || canvas?.id === explicitCanvasId)
    .map((canvas) => {
      let binding = null;
      try {
        binding = getCanvasBinding?.(canvas.id) || null;
      } catch {
        failedBindings += 1;
      }
      return {
        canvas,
        binding,
        projectLinked: projectMatches(binding?.project_ref, project),
        explicitlyBound: Boolean(explicitCanvasId && canvas.id === explicitCanvasId),
      };
    })
    .filter((record) => explicitCanvasId
      || (project ? record.projectLinked : !projectRequired))
    .slice(0, 100);
  return {
    records,
    failedBindings,
    explicitTargetMissing: Boolean(explicitCanvasId && !records.length),
  };
}

function canvasItems(records) {
  return records.map(({ canvas, binding, projectLinked, explicitlyBound }) => {
    const ref = reference('canvas', 'canvas', canvas.id, canvas.revision);
    return {
      id: stableId('canvas', canvas.id),
      title: boundedText(canvas.title || canvas.id),
      status: canvas.recovered ? 'recovered' : 'available',
      ...(canvas.updated_at ? { timestamp: boundedText(canvas.updated_at, 80) } : {}),
      ref,
      metadata: {
        node_count: Number(canvas.node_count) || 0,
        revision: Number(canvas.revision) || 0,
        project_linked: projectLinked,
        minato_bound: explicitlyBound,
        ...(binding?.source?.kind ? { source_kind: boundedText(binding.source.kind, 80) } : {}),
      },
      actions: [action('open_canvas', ref)],
    };
  });
}

function approvalItems(records, readCanvas) {
  const items = [];
  let failedReads = 0;
  for (const { canvas } of records) {
    try {
      const result = readCanvas?.(canvas.id);
      const document = result?.document || result;
      for (const node of asArray(document?.nodes)) {
        const status = boundedText(node?.data?.approval_status, 64);
        if (node?.type !== 'approval' || !PENDING_APPROVAL_STATES.has(status)) continue;
        const request = node.data?.approval_request || {};
        const requestRevision = Number(request.revision);
        const proposalHash = boundedText(request.proposal_hash, 160);
        const proposedAction = boundedText(request.proposed_action, 4000);
        const question = boundedText(node.data?.approval_question || request.question, 4000);
        const canvasRevision = Number(canvas.revision);
        const ref = reference('canvas', 'canvas', canvas.id, canvas.revision);
        items.push({
          id: stableId('approval', canvas.id, node.id),
          title: boundedText(node.data?.title || canvas.title || 'Approval'),
          ...(question ? { summary: question } : {}),
          status,
          ref: reference('canvas', 'approval', node.id, request.revision),
          // A decision is recorded against whatever proposal is current on the
          // Canvas, so the console has to know which proposal it is showing. These
          // fields let it refuse to decide on one the human never saw.
          metadata: {
            canvas_title: boundedText(canvas.title || canvas.id),
            canvas_id: boundedText(canvas.id, 160),
            ...(Number.isSafeInteger(requestRevision) ? { request_revision: requestRevision } : {}),
            ...(proposalHash ? { proposal_hash: proposalHash } : {}),
            ...(proposedAction ? { proposed_action: proposedAction } : {}),
            ...(Number.isSafeInteger(canvasRevision) ? { canvas_revision: canvasRevision } : {}),
          },
          actions: [action('open_canvas', ref)],
        });
      }
    } catch {
      failedReads += 1;
    }
  }
  return { items: items.slice(0, 100), failedReads };
}

function agentItems(agents) {
  return asArray(agents)
    .map((agent) => {
      const id = boundedText(agent?.id || agent?.name, 160);
      if (!id) return null;
      const ref = reference('hashi', 'agent', id);
      const active = (agent.isActive ?? agent.is_active ?? true) !== false;
      const status = !active ? 'inactive' : agent.online === true ? 'online' : 'offline';
      return {
        id: stableId('agent', id),
        title: boundedText(agent.displayName || agent.display_name || agent.name || id),
        status,
        ref,
        metadata: {
          active,
          ...(agent.emoji ? { emoji: boundedText(agent.emoji, 24) } : {}),
          ...(agent.activeBackend || agent.active_backend || agent.engine
            ? { backend: boundedText(agent.activeBackend || agent.active_backend || agent.engine, 80) }
            : {}),
        },
        actions: active ? [action('open_chat', ref)] : [],
      };
    })
    .filter(Boolean)
    .sort((left, right) => {
      const rank = { online: 0, offline: 1, inactive: 2 };
      return (rank[left.status] ?? 3) - (rank[right.status] ?? 3)
        || left.title.localeCompare(right.title);
    })
    .slice(0, 100);
}

function artefactItems(artefacts) {
  return asArray(artefacts).slice(0, 100).map((artefact) => ({
    id: stableId('artefact', artefact.artefact_id),
    title: boundedText(artefact.title || artefact.artefact_id),
    status: 'available',
    ...(artefact.updated_at ? { timestamp: boundedText(artefact.updated_at, 80) } : {}),
    ref: reference(
      artefact.provider_id || 'workbench',
      'artefact',
      artefact.artefact_id,
      artefact.revision,
    ),
    metadata: {
      ...(artefact.type || artefact.artefact_type
        ? { artefact_type: boundedText(artefact.type || artefact.artefact_type, 80) }
        : {}),
      ...(artefact.provider_id ? { provider: boundedText(artefact.provider_id, 80) } : {}),
      revision: Number(artefact.revision) || 0,
    },
    actions: [],
  }));
}

function workflowItems(entries, records, { explicitBinding = false } = {}) {
  const fromEntries = explicitBinding
    ? []
    : entries.flatMap((entry) => asArray(entry?.nagare_workflows));
  const fromBindings = records.flatMap(({ binding }) => {
    const source = binding?.source;
    return source?.kind && source?.id ? [`${source.kind}\0${source.id}\0${source.revision || ''}`] : [];
  });
  const items = [];
  const seen = new Set();
  for (const workflowId of uniqueStrings(fromEntries)) {
    const sourceKey = `nagare\0${workflowId}`;
    if (seen.has(sourceKey)) continue;
    seen.add(sourceKey);
    items.push({
      id: stableId('workflow', 'nagare', workflowId),
      title: workflowId,
      status: 'referenced',
      ref: reference('nagare', 'workflow', workflowId),
      metadata: { source_kind: 'nagare' },
      actions: [],
    });
  }
  for (const encoded of uniqueStrings(fromBindings)) {
    const [kind, id, revision] = encoded.split('\0');
    const sourceKey = `${kind}\0${id}`;
    if (seen.has(sourceKey)) continue;
    seen.add(sourceKey);
    items.push({
      id: stableId('workflow', kind, id),
      title: id,
      status: 'linked',
      ref: reference('canvas-source', kind, id, revision),
      metadata: { source_kind: kind },
      actions: [],
    });
  }
  return items.slice(0, 100);
}

function workflowRunItems(runs, explicitCanvasId = '') {
  return asArray(runs)
    .filter((run) => !explicitCanvasId || run?.canvas_id === explicitCanvasId)
    .slice(0, 100).map((run) => ({
    id: stableId('workflow-run', run.run_id),
    title: boundedText(run.canvas_id || run.run_id),
    status: boundedText(run.status || 'unknown', 64),
    ...(run.updated_at ? { timestamp: boundedText(run.updated_at, 80) } : {}),
    ref: reference('nagare', 'run', run.run_id, run.package_sha256),
    metadata: {
      run_id: boundedText(run.run_id, 160),
      package_sha256: boundedText(run.package_sha256, 64),
      submission_id: boundedText(run.submission_id, 160),
      mode: boundedText(run.mode || 'unknown', 40),
      canvas_revision: Number(run.canvas_revision) || 0,
      step_count: Object.keys(run.steps || {}).length,
      completed_step_count: Object.values(run.steps || {})
        .filter((step) => step.status === 'completed').length,
      pending_approval_count: asArray(run.approvals)
        .filter((approval) => approval.status === 'pending').length,
      pending_approval_ids: asArray(run.approvals)
        .filter((approval) => approval.status === 'pending')
        .map((approval) => boundedText(approval.approval_id, 160)),
    },
    actions: [],
  }));
}

function activityItems(entries) {
  const items = new Map();
  for (const entry of entries.slice(-40)) {
    const eventType = boundedText(
      entry.type || (entry.direction ? 'conversation' : 'activity'),
      64,
    ).toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'activity';
    const actor = boundedText(entry.agent || entry.user || 'user', 160);
    const id = stableId(
      'activity',
      entry.session_id,
      entry.ts,
      eventType,
      actor,
      entry.direction,
      entry.summary,
    );
    items.set(id, {
      id,
      title: boundedText(entry.summary || actor || eventType),
      status: eventType,
      ...(entry.ts ? { timestamp: boundedText(entry.ts, 80) } : {}),
      metadata: {
        event_type: eventType,
        actor,
        ...(entry.direction ? { direction: boundedText(entry.direction, 40) } : {}),
      },
      actions: [],
    });
  }
  return [...items.values()].reverse();
}

function shimantoItems(phases) {
  return uniqueStrings(phases, 64).map((title) => ({
    id: stableId('shimanto', title),
    title,
    status: 'current',
    ref: reference('minato', 'shimanto', stableId('group', title)),
    metadata: { mode: 'phase', compatibility_projection: true },
    actions: [],
  }));
}

function objectiveItems(objective, project) {
  if (!objective) return [];
  return [{
    id: stableId('objective', project?.id, objective),
    title: project?.title || 'Workspace',
    summary: objective,
    status: 'current',
    ref: project ? reference('minato', 'project', project.id) : undefined,
    metadata: {},
    actions: [],
  }];
}

export class MinatoSurfaceService {
  constructor({
    listProjects,
    readProjectEntries,
    listAgents,
    listCanvases,
    readCanvas,
    getCanvasBinding,
    listArtefacts,
    listWorkflowRuns = () => [],
    getMinatoInstance = null,
    debugLog = null,
    now,
  } = {}) {
    if (![listProjects, readProjectEntries, listAgents, listCanvases, listArtefacts]
      .every((candidate) => typeof candidate === 'function')) {
      throw new TypeError('MinatoSurfaceService requires project, agent, Canvas, and artefact readers');
    }
    this.listProjects = listProjects;
    this.readProjectEntries = readProjectEntries;
    this.listAgents = listAgents;
    this.listCanvases = listCanvases;
    this.readCanvas = readCanvas;
    this.getCanvasBinding = getCanvasBinding;
    this.listArtefacts = listArtefacts;
    this.listWorkflowRuns = listWorkflowRuns;
    this.getMinatoInstance = typeof getMinatoInstance === 'function'
      ? getMinatoInstance
      : null;
    this.debugLog = debugLog;
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
  }

  async getManifest({ project: requestedProject = '', scope = '', correlationId } = {}) {
    const started = process.hrtime.bigint();
    this.debugLog?.record?.('minato.surface.build.started', {
      has_requested_project: Boolean(boundedText(requestedProject)),
    }, { correlationId });
    try {
      const sourceWarnings = [];
      const [projectSource, agents, canvases, artefacts, workflowRuns] = await settleSources([
        ['projects', () => this.listProjects(), 'MINATO_PROJECTS_DEGRADED'],
        ['agents', () => this.listAgents(), 'MINATO_AGENT_STATUS_DEGRADED'],
        ['canvases', () => this.listCanvases(), 'MINATO_CANVAS_LIBRARY_DEGRADED'],
        ['artefacts', () => this.listArtefacts(), 'MINATO_ARTEFACT_INVENTORY_DEGRADED'],
        ['workflow_runs', () => this.listWorkflowRuns(), 'MINATO_WORKFLOW_RUNS_DEGRADED'],
      ], sourceWarnings, (label, code, error) => this.debugLog?.record?.(
        'minato.surface.source.degraded',
        { source: label, warning: code, exception_type: error?.constructor?.name || 'Error' },
        { severity: 'warning', correlationId },
      ));
      const projects = normalizeProjects(projectSource);
      // `scope: 'workspace'` is the Operations Console's explicit "all of it"
      // request. It must not be narrowed to "the only project" the way an
      // unscoped read is, or a Canvas that no project binds would vanish from the
      // gate and take its approvals with it.
      const workspaceWide = boundedText(scope, 40) === 'workspace';
      const project = workspaceWide ? null : resolveProject(requestedProject, projects);
      const requestedScope = boundedText(requestedProject);
      // An unreadable project index must not widen a project request into the
      // workspace: that hands the caller every project's Canvases and approvals.
      // The request keeps its scope and the project-shaped views report
      // themselves as degraded until the index answers again.
      const projectsDegraded = sourceWarnings
        .some((warning) => warning.code === 'MINATO_PROJECTS_DEGRADED');
      const scopeUnresolved = !workspaceWide && Boolean(requestedScope) && !project
        && projectsDegraded;
      const warnings = [...sourceWarnings];
      if (!workspaceWide && requestedScope && !project) {
        warnings.push({
          code: scopeUnresolved ? 'MINATO_PROJECT_SCOPE_DEGRADED' : 'MINATO_PROJECT_NOT_FOUND',
        });
      }
      const agentRecords = Array.isArray(agents) ? agents : asArray(agents?.agents);
      if (!Array.isArray(agents) && agents?.degraded === true) {
        warnings.push({ code: 'MINATO_AGENT_STATUS_DEGRADED' });
      }
      let minatoInstance = null;
      try {
        minatoInstance = this.getMinatoInstance?.(
          workspaceWide ? '' : (project?.title || requestedProject),
        ) || null;
      } catch {
        warnings.push({ code: 'MINATO_SURFACE_INSTANCE_DEGRADED' });
      }
      // The workspace read is the console's only entry point, so it must not honour
      // a saved primary_workflow Binding either: that Binding belongs to a
      // project-shaped read (a person who pinned one Canvas as their main workflow),
      // and applying it here would hide every other Canvas and its approvals.
      const primaryWorkflowBinding = workspaceWide ? null : minatoInstance?.bindings?.find(
        (binding) => binding.slot_id === 'primary_workflow'
          && binding.target_ref?.system === 'canvas'
          && binding.target_ref?.kind === 'canvas',
      );
      const explicitCanvasId = boundedText(primaryWorkflowBinding?.target_ref?.id, 160);
      const entries = project
        ? asArray(await Promise.resolve(this.readProjectEntries(project.title, { limit: 500 })))
        : [];
      const objective = boundedText(latestValue(entries, (entry) => entry?.scope, ''), 4000);
      const phases = latestValue(entries, (entry) => asArray(entry?.shimanto_phases), []);
      const updatedAt = boundedText(entries.at(-1)?.ts, 80);
      const canvasProjection = canvasRecords(
        canvases,
        this.getCanvasBinding,
        project,
        explicitCanvasId,
        scopeUnresolved,
      );
      const scopedCanvasRecords = canvasProjection.records;
      if (canvasProjection.failedBindings) {
        warnings.push({ code: 'MINATO_CANVAS_BINDING_DEGRADED' });
      }
      if (canvasProjection.explicitTargetMissing) {
        warnings.push({ code: 'MINATO_WORKFLOW_BINDING_MISSING' });
      }
      const approvals = approvalItems(scopedCanvasRecords, this.readCanvas);
      if (approvals.failedReads) warnings.push({ code: 'MINATO_CANVAS_READ_DEGRADED' });
      const shimanto = shimantoItems(phases);
      const views = [
        view('current-objective', 'current_objective', 10,
          scopeUnresolved ? [] : objectiveItems(objective, project), { degraded: scopeUnresolved }),
        view('shimanto-chapters', 'shimanto_chapters', 20, shimanto, { degraded: scopeUnresolved }),
        view('approval-queue', 'approval_queue', 30, approvals.items, {
          degraded: approvals.failedReads > 0 || canvasProjection.failedBindings > 0
            || canvasProjection.explicitTargetMissing || scopeUnresolved,
        }),
        view('agent-party', 'agent_party', 40, agentItems(agentRecords), { scope: 'workspace' }),
        view('workflow-library', 'workflow_library', 50, workflowItems(entries, scopedCanvasRecords, {
          explicitBinding: Boolean(explicitCanvasId),
        }), {
          degraded: canvasProjection.failedBindings > 0 || canvasProjection.explicitTargetMissing
            || scopeUnresolved,
        }),
        view('workflow-runs', 'workflow_runs', 55, workflowRunItems(workflowRuns, explicitCanvasId), {
          scope: 'workspace',
          degraded: canvasProjection.explicitTargetMissing || scopeUnresolved,
        }),
        view('canvas-library', 'canvas_library', 60, canvasItems(scopedCanvasRecords), {
          scope: project || scopeUnresolved ? 'project' : 'workspace',
          degraded: canvasProjection.failedBindings > 0 || canvasProjection.explicitTargetMissing
            || scopeUnresolved,
        }),
        view('artefact-inventory', 'artefact_inventory', 70, artefactItems(artefacts), {
          scope: 'workspace',
        }),
        view('activity-timeline', 'activity_timeline', 80, activityItems(entries), {
          degraded: scopeUnresolved,
        }),
      ];
      const context = {
        schema: MINATO_CONTEXT_SNAPSHOT_VERSION,
        project,
        objective,
        shimanto_groups: shimanto.map((item) => item.ref),
        ...(updatedAt ? { updated_at: updatedAt } : {}),
      };
      const revisionPayload = JSON.stringify({ context, projects, views, warnings });
      const revision = `snapshot-${crypto.createHash('sha256')
        .update(revisionPayload, 'utf8')
        .digest('hex')
        .slice(0, 24)}`;
      const manifest = normalizeMinatoSurfaceManifest({
        schema: MINATO_SURFACE_MANIFEST_VERSION,
        surface_id: project
          ? `minato:project:${project.id}`
          : (scopeUnresolved ? 'minato:project-unavailable' : 'minato:workspace'),
        revision,
        generated_at: this.now(),
        context,
        projects,
        views,
        warnings,
      });
      this.debugLog?.record?.('minato.surface.build.completed', {
        has_project: Boolean(project),
        project_count: projects.length,
        view_count: views.length,
        item_count: views.reduce((total, record) => total + record.items.length, 0),
        warning_count: warnings.length,
        workspace_wide: workspaceWide,
        scope_unresolved: scopeUnresolved,
        binding_mode: explicitCanvasId ? 'explicit' : 'automatic',
        binding_target_missing: canvasProjection.explicitTargetMissing,
        canvas_binding_error_count: canvasProjection.failedBindings,
        canvas_read_error_count: approvals.failedReads,
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      }, { correlationId });
      return manifest;
    } catch (error) {
      this.debugLog?.record?.('minato.surface.build.failed', {
        exception_type: error?.constructor?.name || 'Error',
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      }, { severity: 'error', correlationId });
      throw error;
    }
  }
}
