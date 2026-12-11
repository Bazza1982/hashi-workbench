import assert from 'node:assert/strict';
import test from 'node:test';

import { MinatoSurfaceService } from './surface_service.js';

function service(overrides = {}) {
  const events = [];
  return {
    events,
    value: new MinatoSurfaceService({
      listProjects: () => [{ slug: 'hashi', name: 'HASHI' }],
      readProjectEntries: () => [{
        ts: '2026-08-01T04:00:00.000Z',
        type: 'milestone',
        agent: 'akane',
        project: 'HASHI',
        scope: 'Create a research operation surface',
        shimanto_phases: ['Design'],
        nagare_workflows: ['research-review'],
        summary: 'Design approved',
      }],
      listAgents: () => [{
        id: 'akane',
        displayName: 'Akane',
        online: true,
        isActive: true,
        engine: 'codex-cli',
      }],
      listCanvases: () => [{
        id: 'canvas-1',
        title: 'Research map',
        revision: 4,
        node_count: 3,
        updated_at: '2026-08-01T03:50:00.000Z',
      }],
      getCanvasBinding: () => ({
        project_ref: 'HASHI',
        source: { kind: 'superloop', id: 'research-loop', revision: 'r2' },
      }),
      readCanvas: () => ({
        document: {
          nodes: [{
            id: 'gate-1',
            type: 'approval',
            data: {
              title: 'Approve evidence',
              approval_question: 'Is the evidence sufficient?',
              approval_status: 'waiting',
              approval_request: { revision: 1 },
            },
          }],
        },
      }),
      listArtefacts: () => [{
        artefact_id: 'art-1',
        title: 'Evidence table',
        provider_id: 'kasumi',
        revision: 2,
        updated_at: '2026-08-01T03:40:00.000Z',
      }],
      now: () => '2026-08-01T04:05:00.000Z',
      debugLog: { record: (event, details) => events.push({ event, details }) },
      ...overrides,
    }),
  };
}

test('surface service projects existing systems into one semantic operation manifest', async () => {
  const fixture = service();
  const manifest = await fixture.value.getManifest({ project: 'hashi' });
  assert.equal(manifest.context.project.title, 'HASHI');
  assert.equal(manifest.context.objective, 'Create a research operation surface');
  assert.equal(manifest.context.shimanto_groups.length, 1);
  assert.equal(manifest.views.find((view) => view.kind === 'approval_queue').items.length, 1);
  assert.equal(manifest.views.find((view) => view.kind === 'agent_party').items[0].status, 'online');
  assert.deepEqual(
    manifest.views.find((view) => view.kind === 'canvas_library').items[0].actions
      .map((record) => record.kind),
    ['open_canvas'],
  );
  assert.ok(manifest.views.find((view) => view.kind === 'workflow_library').items
    .some((item) => item.metadata.source_kind === 'superloop'));
  assert.ok(fixture.events.some((entry) => entry.event === 'minato.surface.build.completed'));
  assert.equal(JSON.stringify(fixture.events).includes('Create a research operation surface'), false);
});

test('project selection is explicit when several projects exist and stale choices stay visible', async () => {
  const fixture = service({
    listProjects: () => [
      { slug: 'hashi', name: 'HASHI' },
      { slug: 'research', name: 'Research' },
    ],
  });
  const unselected = await fixture.value.getManifest();
  assert.equal(unselected.context.project, null);
  assert.equal(unselected.views.find((view) => view.kind === 'activity_timeline').state, 'empty');

  const stale = await fixture.value.getManifest({ project: 'removed-project' });
  assert.equal(stale.context.project, null);
  assert.deepEqual(stale.warnings, [{ code: 'MINATO_PROJECT_NOT_FOUND' }]);

  const defaultFixture = service({
    listProjects: () => [{ slug: 'default', name: 'Default' }],
  });
  const invalidSlug = await defaultFixture.value.getManifest({ project: '💣' });
  assert.equal(invalidSlug.context.project, null);
  assert.deepEqual(invalidSlug.warnings, [{ code: 'MINATO_PROJECT_NOT_FOUND' }]);
});

test('a workspace scope keeps Canvas that no project binds, even with one project', async () => {
  const canvases = [
    { id: 'canvas-1', title: 'Research map', revision: 4, node_count: 3 },
    { id: 'canvas-2', title: 'Unbound board', revision: 2, node_count: 1 },
  ];
  const fixture = service({
    listProjects: () => [{ slug: 'hashi', name: 'HASHI' }],
    listCanvases: () => canvases,
    getCanvasBinding: (id) => (id === 'canvas-1'
      ? { project_ref: 'HASHI', source: { kind: 'superloop', id: 'research-loop' } }
      : null),
    readCanvas: () => ({ document: { revision: 4, nodes: [] } }),
  });

  // Without a scope, one project narrows the read to that project's bindings.
  const projectScoped = await fixture.value.getManifest({});
  assert.equal(projectScoped.context.project.title, 'HASHI');
  assert.deepEqual(
    projectScoped.views.find((view) => view.kind === 'canvas_library').items.map((item) => item.title),
    ['Research map'],
  );

  // The Operations Console asks for the workspace by name and must see both.
  const workspace = await fixture.value.getManifest({ scope: 'workspace' });
  assert.equal(workspace.context.project, null, 'a workspace read is not scoped to a project');
  assert.deepEqual(
    workspace.views.find((view) => view.kind === 'canvas_library').items.map((item) => item.title),
    ['Research map', 'Unbound board'],
    'an unbound Canvas must not disappear from the gate',
  );
  assert.deepEqual(workspace.warnings, [], 'asking for everything is not a stale project choice');
});

test('a workspace scope is not narrowed by a saved primary workflow Binding', async () => {
  const canvases = [
    { id: 'canvas-1', title: 'Pinned board', revision: 4, node_count: 1 },
    { id: 'canvas-2', title: 'Other board', revision: 2, node_count: 1 },
  ];
  const fixture = service({
    listProjects: () => [{ slug: 'hashi', name: 'HASHI' }],
    listCanvases: () => canvases,
    getCanvasBinding: (canvasId) => ({
      project_ref: 'HASHI',
      source: { kind: 'superloop', id: `${canvasId}-loop`, revision: 'r1' },
    }),
    // A person pinned one Canvas as their main workflow on the workspace Surface.
    getMinatoInstance: () => ({
      bindings: [{
        slot_id: 'primary_workflow',
        target_ref: { system: 'canvas', kind: 'canvas', id: 'canvas-1' },
      }],
    }),
    readCanvas: (canvasId) => ({
      document: {
        nodes: [{
          id: `${canvasId}-gate`,
          type: 'approval',
          data: {
            title: canvasId,
            approval_status: 'waiting',
            approval_request: { revision: 1 },
          },
        }],
      },
    }),
    listWorkflowRuns: () => [{
      run_id: 'wr-00000000-0000-4000-8000-000000000001', canvas_id: 'canvas-1', status: 'running',
    }, {
      run_id: 'wr-00000000-0000-4000-8000-000000000002', canvas_id: 'canvas-2', status: 'running',
    }],
  });
  const titles = (manifest) => manifest.views.find((view) => view.kind === 'canvas_library')
    .items.map((item) => item.title);
  const gatedCanvases = (manifest) => manifest.views.find((view) => view.kind === 'approval_queue')
    .items.map((item) => item.metadata.canvas_id);

  // A project read still honours the Binding: that is what it means.
  const projectScoped = await fixture.value.getManifest({ project: 'HASHI' });
  assert.deepEqual(titles(projectScoped), ['Pinned board']);
  assert.deepEqual(gatedCanvases(projectScoped), ['canvas-1']);

  // The console's workspace read is its only entry point, so it must see every
  // Canvas and every approval even when a main workflow is pinned.
  const workspace = await fixture.value.getManifest({ scope: 'workspace' });
  assert.deepEqual(titles(workspace), ['Pinned board', 'Other board'],
    'a pinned main workflow must not hide the other Canvas from the console');
  assert.deepEqual(gatedCanvases(workspace), ['canvas-1', 'canvas-2'],
    'the hidden Canvas takes its approval with it');
  assert.deepEqual(
    workspace.views.find((view) => view.kind === 'workflow_runs').items
      .map((item) => item.metadata.run_id),
    ['wr-00000000-0000-4000-8000-000000000001', 'wr-00000000-0000-4000-8000-000000000002'],
  );
  assert.deepEqual(workspace.warnings, []);
});
test('an approval carries the proposal it is asking about', async () => {
  const fixture = service({
    readCanvas: () => ({
      document: {
        revision: 7,
        nodes: [{
          id: 'gate-1',
          type: 'approval',
          data: {
            title: 'Deploy release 12',
            approval_status: 'waiting',
            approval_question: 'Ship release 12 to production now?',
            approval_request: {
              revision: 3,
              proposal_hash: 'p'.repeat(64),
              proposed_action: 'Deploy release 12 to production',
            },
          },
        }],
      },
    }),
  });
  const manifest = await fixture.value.getManifest({ scope: 'workspace' });
  const item = manifest.views.find((view) => view.kind === 'approval_queue').items[0];
  assert.equal(item.summary, 'Ship release 12 to production now?');
  assert.equal(item.metadata.proposed_action, 'Deploy release 12 to production',
    'the console renders the proposal, so the surface has to carry it');
  assert.equal(item.metadata.request_revision, 3);
  assert.equal(item.metadata.proposal_hash, 'p'.repeat(64));
  assert.equal(item.metadata.canvas_revision, 4, 'the Canvas revision the item was read at');
});

test('Canvas corruption degrades only the approval view', async () => {
  const fixture = service({ readCanvas: () => { throw new Error('corrupt'); } });
  const manifest = await fixture.value.getManifest({ project: 'HASHI' });
  const approvals = manifest.views.find((view) => view.kind === 'approval_queue');
  assert.equal(approvals.state, 'degraded');
  assert.deepEqual(manifest.warnings, [{ code: 'MINATO_CANVAS_READ_DEGRADED' }]);
  assert.equal(manifest.views.find((view) => view.kind === 'agent_party').state, 'ready');
});

test('Canvas binding loss fails closed for project projections and remains diagnosable', async () => {
  const fixture = service({ getCanvasBinding: () => { throw new Error('unavailable'); } });
  const manifest = await fixture.value.getManifest({ project: 'HASHI' });
  assert.ok(manifest.warnings.some(
    (warning) => warning.code === 'MINATO_CANVAS_BINDING_DEGRADED',
  ));
  for (const kind of ['approval_queue', 'workflow_library', 'canvas_library']) {
    assert.equal(manifest.views.find((view) => view.kind === kind).state, 'degraded');
  }
  const completed = fixture.events.find((entry) => entry.event === 'minato.surface.build.completed');
  assert.equal(completed.details.canvas_binding_error_count, 1);
  assert.equal(JSON.stringify(fixture.events).includes('unavailable'), false);
});

test('Bridge status loss preserves configured Agents and reports degraded presence', async () => {
  const fixture = service({
    listAgents: () => ({
      agents: [{ id: 'akane', displayName: 'Akane', isActive: true, online: false }],
      degraded: true,
    }),
  });
  const manifest = await fixture.value.getManifest({ project: 'HASHI' });
  assert.equal(manifest.views.find((view) => view.kind === 'agent_party').items.length, 1);
  assert.ok(manifest.warnings.some((warning) => warning.code === 'MINATO_AGENT_STATUS_DEGRADED'));
});

test('workflow and activity projections keep stable deduplicated semantic ids', async () => {
  const entries = [{
    ts: '2026-08-01T04:00:00.000Z',
    session_id: 'session-1',
    type: 'milestone',
    project: 'HASHI',
    nagare_workflows: ['research-review'],
    summary: 'First milestone',
  }];
  const fixture = service({
    readProjectEntries: () => entries,
    getCanvasBinding: () => ({
      project_ref: 'HASHI',
      source: { kind: 'nagare', id: 'research-review', revision: 'r2' },
    }),
  });
  const before = await fixture.value.getManifest({ project: 'HASHI' });
  assert.equal(before.views.find((view) => view.kind === 'workflow_library').items.length, 1);
  const activityId = before.views.find((view) => view.kind === 'activity_timeline').items[0].id;

  entries.push({
    ts: '2026-08-01T04:01:00.000Z',
    session_id: 'session-2',
    type: 'note',
    project: 'HASHI',
    summary: 'Later note',
  });
  const after = await fixture.value.getManifest({ project: 'HASHI' });
  assert.equal(
    after.views.find((view) => view.kind === 'activity_timeline').items
      .find((item) => item.title === 'First milestone').id,
    activityId,
  );
});

test('workflow runs project immutable identity, progress, and pending approvals', async () => {
  const fixture = service({
    listWorkflowRuns: () => [{
      run_id: 'wr-00000000-0000-4000-8000-000000000000',
      canvas_id: 'canvas-1',
      canvas_revision: 4,
      package_sha256: 'a'.repeat(64),
      mode: 'deterministic',
      status: 'paused',
      updated_at: '2026-08-01T04:02:00.000Z',
      steps: { write: { status: 'waiting_approval' }, prepare: { status: 'completed' } },
      approvals: [{ approval_id: 'owner-gate', status: 'pending' }],
    }],
  });
  const manifest = await fixture.value.getManifest({ project: 'HASHI' });
  const item = manifest.views.find((view) => view.kind === 'workflow_runs').items[0];
  assert.equal(item.status, 'paused');
  assert.equal(item.ref.revision, 'a'.repeat(64));
  assert.equal(item.metadata.run_id, 'wr-00000000-0000-4000-8000-000000000000');
  assert.equal(item.metadata.package_sha256, 'a'.repeat(64));
  assert.equal(item.metadata.completed_step_count, 1);
  assert.deepEqual(item.metadata.pending_approval_ids, ['owner-gate']);
});

test('an explicit Minato primary workflow Binding scopes Canvas-derived views without changing Canvas', async () => {
  const fixture = service({
    listCanvases: () => [{
      id: 'canvas-1', title: 'First workflow', revision: 2, node_count: 1,
      updated_at: '2026-08-01T03:00:00.000Z',
    }, {
      id: 'canvas-2', title: 'Bound workflow', revision: 7, node_count: 4,
      updated_at: '2026-08-01T04:00:00.000Z',
    }],
    getCanvasBinding: (canvasId) => ({
      project_ref: 'HASHI',
      source: { kind: 'superloop', id: `${canvasId}-source`, revision: 'r1' },
    }),
    getMinatoInstance: () => ({
      bindings: [{
        slot_id: 'primary_workflow',
        target_ref: { system: 'canvas', kind: 'canvas', id: 'canvas-2' },
      }],
    }),
    readCanvas: (canvasId) => ({
      document: {
        nodes: [{
          id: `${canvasId}-gate`, type: 'approval',
          data: { title: canvasId, approval_status: 'waiting', approval_request: { revision: 1 } },
        }],
      },
    }),
    listWorkflowRuns: () => [{
      run_id: 'wr-00000000-0000-4000-8000-000000000001', canvas_id: 'canvas-1', status: 'running',
    }, {
      run_id: 'wr-00000000-0000-4000-8000-000000000002', canvas_id: 'canvas-2', status: 'running',
    }],
  });
  const manifest = await fixture.value.getManifest({ project: 'HASHI' });
  const canvases = manifest.views.find((view) => view.kind === 'canvas_library').items;
  assert.deepEqual(canvases.map((item) => item.ref.id), ['canvas-2']);
  assert.equal(canvases[0].metadata.minato_bound, true);
  assert.deepEqual(
    manifest.views.find((view) => view.kind === 'approval_queue').items
      .map((item) => item.metadata.canvas_id),
    ['canvas-2'],
  );
  assert.deepEqual(
    manifest.views.find((view) => view.kind === 'workflow_runs').items
      .map((item) => item.metadata.run_id),
    ['wr-00000000-0000-4000-8000-000000000002'],
  );
  assert.deepEqual(
    manifest.views.find((view) => view.kind === 'workflow_library').items
      .map((item) => item.title),
    ['canvas-2-source'],
  );
});

test('a missing explicit workflow target degrades only dependent Minato views', async () => {
  const fixture = service({
    getMinatoInstance: () => ({
      bindings: [{
        slot_id: 'primary_workflow',
        target_ref: { system: 'canvas', kind: 'canvas', id: 'removed-canvas' },
      }],
    }),
  });
  const manifest = await fixture.value.getManifest({ project: 'HASHI' });
  assert.ok(manifest.warnings.some((warning) => warning.code === 'MINATO_WORKFLOW_BINDING_MISSING'));
  for (const kind of ['approval_queue', 'workflow_library', 'workflow_runs', 'canvas_library']) {
    assert.equal(manifest.views.find((view) => view.kind === kind).state, 'degraded');
  }
  assert.equal(manifest.views.find((view) => view.kind === 'agent_party').state, 'ready');
});

test('an unreadable source degrades its own view instead of blanking the surface', async () => {
  const fixture = service({
    listWorkflowRuns: () => { throw new Error('workflow_run_unreadable'); },
    listArtefacts: () => { throw new Error('artefact_store_unreadable'); },
  });
  const manifest = await fixture.value.getManifest({ project: 'HASHI' });
  assert.equal(manifest.context.project.title, 'HASHI', 'the healthy sources still build the surface');
  assert.deepEqual(
    manifest.views.find((view) => view.kind === 'workflow_runs').items.map((item) => item.ref.id),
    [],
    'the failed source contributes an empty view, not a failed request',
  );
  assert.equal(manifest.views.find((view) => view.kind === 'canvas_library').items.length, 1,
    'a healthy source keeps rendering');
  assert.deepEqual(
    manifest.warnings.map((warning) => warning.code).sort(),
    ['MINATO_ARTEFACT_INVENTORY_DEGRADED', 'MINATO_WORKFLOW_RUNS_DEGRADED'],
  );
  const completed = fixture.events.find((entry) => entry.event === 'minato.surface.build.completed');
  assert.equal(completed.details.warning_count, 2);
});

test('a source that fails never has its error text leak into the manifest', async () => {
  const fixture = service({
    listProjects: () => { throw new Error('project_ledger_read_failed'); },
  });
  const manifest = await fixture.value.getManifest({ scope: 'workspace' });
  assert.deepEqual(manifest.warnings, [{ code: 'MINATO_PROJECTS_DEGRADED' }]);
  assert.equal(JSON.stringify(manifest).includes('project_ledger_read_failed'), false);
  assert.equal(manifest.views.find((view) => view.kind === 'agent_party').items.length, 1,
    'the rest of the surface is still served');
});

test('an unreadable project index keeps a project request scoped instead of widening it', async () => {
  const canvas = (id, project, gate) => {
    const record = {
      id,
      title: `${project} map`,
      revision: 1,
      node_count: 2,
      updated_at: '2026-08-01T03:50:00.000Z',
      project,
      gate,
    };
    return record;
  };
  const canvases = [canvas('canvas-alpha', 'Alpha', 'gate-alpha'), canvas('canvas-beta', 'Beta', 'gate-beta')];
  const fixture = service({
    listProjects: () => { throw new Error('project_ledger_read_failed'); },
    listCanvases: () => canvases,
    getCanvasBinding: (canvasId) => ({
      project_ref: canvases.find((record) => record.id === canvasId)?.project,
    }),
    readCanvas: (canvasId) => ({
      document: {
        nodes: [{
          id: canvases.find((record) => record.id === canvasId)?.gate,
          type: 'approval',
          data: { title: 'Approve', approval_status: 'waiting', approval_request: { revision: 1 } },
        }],
      },
    }),
  });

  const scoped = await fixture.value.getManifest({ project: 'Alpha' });
  assert.equal(scoped.surface_id, 'minato:project-unavailable',
    'the request keeps its project scope while the index is unreadable');
  assert.deepEqual(
    scoped.warnings.map((warning) => warning.code).sort(),
    ['MINATO_PROJECTS_DEGRADED', 'MINATO_PROJECT_SCOPE_DEGRADED'],
  );
  const canvasesView = scoped.views.find((view) => view.kind === 'canvas_library');
  assert.deepEqual(canvasesView.items, [], 'no other project leaks into a project request');
  assert.equal(canvasesView.scope, 'project');
  assert.equal(canvasesView.state, 'degraded', 'a view without a project basis says so');
  assert.equal(scoped.views.find((view) => view.kind === 'approval_queue').state, 'degraded');
  const objective = scoped.views.find((view) => view.kind === 'current_objective');
  assert.deepEqual(objective.items, [], 'a workspace-shaped objective is not offered in its place');
  assert.equal(objective.state, 'degraded');
  assert.deepEqual(scoped.views.find((view) => view.kind === 'approval_queue').items, []);
  const completed = fixture.events.find((entry) => entry.event === 'minato.surface.build.completed');
  assert.equal(completed.details.scope_unresolved, true);

  const workspace = await fixture.value.getManifest({ scope: 'workspace' });
  assert.equal(workspace.surface_id, 'minato:workspace');
  assert.deepEqual(
    workspace.warnings.map((warning) => warning.code),
    ['MINATO_PROJECTS_DEGRADED'],
    'an explicit workspace request still serves what it can',
  );
  assert.deepEqual(
    workspace.views.find((view) => view.kind === 'canvas_library').items
      .map((item) => item.title).sort(),
    ['Alpha map', 'Beta map'],
  );
  assert.equal(workspace.views.find((view) => view.kind === 'approval_queue').items.length, 2);
});