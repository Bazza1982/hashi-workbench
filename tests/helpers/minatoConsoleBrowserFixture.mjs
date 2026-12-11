// Serves the real Operations Console page with a manifest produced by the real
// Minato surface service and a fixture HAL, so the console's three panels are
// measured the way they are painted. Nothing here talks to a HASHI instance.
//
// The manifest is rebuilt per request from the live fixture state: that is how
// the console's "a decision is only ever recorded against the proposal it shows"
// guard becomes observable (drift the proposal, then press approve).
import { fileURLToPath } from 'node:url';
import express from 'express';
import { build } from 'esbuild';

import { MinatoModuleRegistry } from '../../server/minato/module_registry.js';
import { MinatoSurfaceService } from '../../server/minato/surface_service.js';
import { MinatoSurfaceV3Service } from '../../server/minato/surface_v3_service.js';
import { createOfficialMinatoModuleProvider } from '../../server/minato/module_catalog.js';
import { BUILT_IN_MINATO_PROFILES, DEFAULT_MINATO_PROFILE_ID } from '../../server/minato/profiles.js';

const CANVASES = [
  { id: 'canvas-a', title: 'Release board', node_count: 6, revision: 4 },
  { id: 'canvas-b', title: 'Ops board', node_count: 3, revision: 2 },
];

const HAL_RULES = [
  { rule_id: 'r1', canvas_id: 'canvas-a', node_id: 'n1', enabled: true, revision: 3 },
  { rule_id: 'r2', canvas_id: 'canvas-a', node_id: 'n2', enabled: false, revision: 1 },
  { rule_id: 'r3', canvas_id: 'canvas-b', node_id: 'n3', enabled: true, revision: 2 },
];

// The proposal each gate is asking about. `POST /__drift` replaces the first one
// the way a requester would.
function createApprovals() {
  return [
    {
      canvasId: 'canvas-a',
      nodeId: 'node-7',
      title: 'Deploy release 12',
      question: 'Ship release 12 to production now?',
      request: {
        revision: 2,
        proposal_hash: 'a'.repeat(64),
        proposed_action: 'Deploy release 12 to production',
      },
    },
    {
      canvasId: 'canvas-b',
      nodeId: 'node-9',
      title: 'Rotate shared token',
      question: 'Rotate the shared token for every Agent?',
      request: {
        revision: 1,
        proposal_hash: 'c'.repeat(64),
        proposed_action: 'Rotate the shared token for every Agent',
      },
    },
  ];
}

const LATER = () => Math.floor(Date.now() / 1000) + 3600;

const PERMISSION_REQUEST = {
  request_id: 'a'.repeat(32),
  revision: 3,
  session_id: 'sess-kqs',
  agent_id: 'kqs',
  context_generation: 2,
  summary: {
    version: 1,
    task_id: 'task-fixture-1',
    purpose: 'Package the nightly build',
    resources: [{ resource: 'D:\\work\\release\\nightly', name: 'nightly', actions: ['write', 'exec'] }],
  },
};

// A second Agent decision, added mid-read by the queue test: it exercises what
// happens when the list grows while one request's menu is still in flight.
const YUN_REQUEST = {
  request_id: 'b'.repeat(32),
  revision: 1,
  session_id: 'sess-yun',
  agent_id: 'yun',
  context_generation: 1,
  summary: {
    version: 1,
    task_id: 'task-fixture-2',
    purpose: 'Rewrite the release notes',
    resources: [{ resource: 'D:\\work\\notes', name: 'notes', actions: ['write'] }],
  },
};

const RUN_QUESTION = {
  question_id: 'question-fixture-1',
  session_id: 'sess-kqs',
  agent_id: 'kqs',
  context_generation: 2,
  state: 'pending',
  question: 'Ship the hotfix before the weekend?',
  options: [
    { id: 'ship', label: 'Ship it' },
    { id: 'hold', label: 'Hold' },
    { id: 'review', label: 'After review' },
    { id: 'ask', label: 'Ask the reviewer', description: 'Leave it to 月如' },
  ],
  allow_free_text: true,
};

const MENU_APPROVE = 'button_fixture_approve_0001';
const MENU_DENY = 'button_fixture_deny_0001';

function nowMs() {
  return Date.now();
}

async function buildManifest(state) {
  const base = new MinatoSurfaceService({
    // Workspace-wide: one project would scope every Canvas to a project binding,
    // and the console is meant to work without one.
    listProjects: () => [],
    readProjectEntries: () => [],
    listAgents: () => [{ id: 'kqs', name: 'kqs', online: true }],
    listCanvases: () => CANVASES,
    readCanvas: (canvasId) => readCanvas(state, canvasId),
    getCanvasBinding: () => null,
    listArtefacts: () => [],
    listWorkflowRuns: () => [],
    now: () => '2026-12-03T09:00:00.000Z',
  });
  // The console reads ids, titles and approval questions; the navigation
  // actions of the legacy views are not what this fixture exercises, and the
  // module contract validates them separately. Drop them so the manifest
  // describes exactly what the console consumes.
  const stripped = {
    getManifest: async (options = {}) => {
      const manifest = await base.getManifest(options);
      const profile = BUILT_IN_MINATO_PROFILES.find(
        (candidate) => candidate.id === DEFAULT_MINATO_PROFILE_ID,
      );
      return {
        ...manifest,
        profile,
        profiles: BUILT_IN_MINATO_PROFILES,
        profile_revision: 1,
        operations: [],
        views: manifest.views.map((view) => ({
          ...view,
          items: view.items.map((item) => ({ ...item, actions: [] })),
        })),
      };
    },
  };
  const service = new MinatoSurfaceV3Service({
    baseService: stripped,
    moduleRegistry: new MinatoModuleRegistry({
      providers: [createOfficialMinatoModuleProvider()],
    }),
  });
  return service.getManifest({});
}

function readCanvas(state, canvasId) {
  const canvas = CANVASES.find((candidate) => candidate.id === canvasId);
  if (!canvas) return null;
  return {
    document: {
      id: canvas.id,
      revision: canvas.revision,
      nodes: state.approvals
        .filter((approval) => approval.canvasId === canvas.id)
        .map((approval) => ({
          id: approval.nodeId,
          type: 'approval',
          data: {
            title: approval.title,
            approval_status: 'waiting',
            approval_question: approval.question,
            approval_request: {
              request_id: `request-${approval.nodeId}`,
              revision: approval.request.revision,
              proposal_hash: approval.request.proposal_hash,
              question: approval.question,
              summary: approval.question,
              proposed_action: approval.request.proposed_action,
              risk_summary: 'Production change',
              requested_at: '2026-12-03T09:00:00.000Z',
            },
          },
        })),
    },
  };
}

export async function createMinatoConsoleBrowserFixture() {
  const state = {
    approvals: createApprovals(),
    permission: true,
    question: true,
    yunPermission: false,
    // What the workbench answers when a person (or an Agent) ignores an issue.
    dismissStatus: 200,
    // Announcements the workbench reports. Empty by default so panel layout is unchanged.
    announcements: [],
    // The issues this workbench reports, when a test needs its own list. Null
    // means "the fixture's built-in three", so every other test is unaffected.
    issues: null,
    // Menu reads held open by request id, so a test can add a second decision
    // while the first one is still waiting for its buttons.
    menuHold: new Set(),
    menuReleases: new Map(),
    // Menu reads that answer with a transient gateway failure, per request id.
    menuFailures: new Map(),
    // A slow Agent: its run-question read keeps the console waiting, per session.
    questionDelay: new Map(),
  };
  const calls = [];

  const built = await build({
    entryPoints: [fileURLToPath(new URL('../fixtures/minatoConsoleBrowser.jsx', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
    outdir: 'fixture-build', entryNames: 'bundle',
    loader: {
      '.css': 'css', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl',
      '.svg': 'dataurl', '.gif': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl',
    },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const bundle = built.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const styles = built.outputFiles.find((file) => file.path.endsWith('.css'))?.text || '';

  const app = express();
  app.use(express.json());
  app.get('/bundle.js', (_req, res) => res.type('js').send(bundle));
  app.get('/bundle.css', (_req, res) => res.type('css').send(styles));
  app.get('/__calls', (_req, res) => res.json(calls));
  app.post('/__drift', (_req, res) => {
    state.approvals[0].request = {
      revision: state.approvals[0].request.revision + 1,
      proposal_hash: 'b'.repeat(64),
      proposed_action: 'Deploy release 13 to production',
    };
    res.json({ ok: true });
  });
  app.post('/__add-request', (_req, res) => {
    state.yunPermission = true;
    res.json({ ok: true });
  });
  app.post('/__release-menu', (req, res) => {
    const id = String(req.body?.id || '');
    state.menuHold.delete(id);
    const release = state.menuReleases.get(id);
    state.menuReleases.delete(id);
    res.json({ ok: true, released: Boolean(release) });
    release?.();
  });
  app.post('/__clear', (_req, res) => {
    state.permission = false;
    state.question = false;
    res.json({ ok: true });
  });
  app.post('/api/system/issues/dismiss', (req, res) => {
    calls.push({ method: 'POST', path: req.path, body: req.body });
    if (state.dismissStatus === 409) {
      // The occurrence lapsed between the page's read and the click: the
      // workbench records nothing and says so.
      return res.status(409).json({ ok: false, error_code: 'issue_occurrence_not_active' });
    }
    if (state.dismissStatus !== 200) {
      return res.status(state.dismissStatus).json({ ok: false, error_code: 'issue_dismiss_unavailable' });
    }
    const body = req.body || {};
    return res.json({ ok: true, instance: String(body.instance || '') });
  });
  app.get('/api/minato/surface/v3', async (_req, res) => res.json(await buildManifest(state)));
  app.get('/api/minato/surface/v2', (_req, res) => res.status(404).json({ error: { code: 'not_found' } }));
  app.get('/api/hal/rules', (_req, res) => res.json({ ok: true, rules: HAL_RULES }));
  app.get('/api/hal/connection', (_req, res) => res.json({ ok: true, instance_id: 'inst-fixture' }));
  app.get('/api/canvases/:canvasId', (req, res) => {
    const canvas = readCanvas(state, req.params.canvasId);
    if (!canvas) return res.status(404).json({ error: { code: 'canvas_not_found' } });
    return res.json({ ok: true, ...canvas });
  });
  app.post('/api/canvases/:canvasId/approvals/:nodeId/decision', (req, res) => {
    calls.push({ method: 'POST', path: req.path, body: req.body });
    res.json({ ok: true, document: { id: req.params.canvasId, revision: 6, nodes: [] }, history: [] });
  });
  app.post('/api/hal/rules/:ruleId/:action', (req, res) => {
    calls.push({ method: 'POST', path: req.path, body: req.body });
    res.json({ ok: true });
  });
  // The chat panel's own discovery route, served here so the console reads the
  // same records through the same shape.
  app.get('/api/permission-requests/:sessionId', (req, res) => {
    const live = [
      ...(state.permission ? [PERMISSION_REQUEST] : []),
      ...(state.yunPermission ? [YUN_REQUEST] : []),
    ].filter((request) => request.session_id === req.params.sessionId);
    const own = live[0]
      || (req.params.sessionId === YUN_REQUEST.session_id ? YUN_REQUEST : PERMISSION_REQUEST);
    return res.json({
      ok: true,
      session_id: req.params.sessionId,
      agent_id: own.agent_id,
      context_generation: own.context_generation,
      requests: live.map((request) => ({ ...request, expires_at: LATER() })),
      next_before: null,
    });
  });
  app.post('/api/agents/:agentId/command', async (req, res) => {
    const operation = req.body?.command_ui || {};
    calls.push({ method: 'POST', path: req.path, body: req.body });
    if (operation.op === 'open') {
      const requestId = String(req.body?.command || '').trim().split(/\s+/).pop();
      const remaining = state.menuFailures.get(requestId) || 0;
      if (remaining > 0) {
        // A transient gateway failure: the read must be retried rather than
        // reported as a request nobody can decide.
        state.menuFailures.set(requestId, remaining - 1);
        return res.status(502).json({ ok: false, error: { code: 'gateway_unavailable' } });
      }
      if (state.menuHold.has(requestId)) {
        await new Promise((resolve) => state.menuReleases.set(requestId, resolve));
      }
      return res.json({
        ok: true,
        messages: [{
          role: 'assistant',
          text: 'Permission required',
          command_ui: {
            version: 1,
            menu_id: 'menu_fixture_permission_0001',
            revision: 1,
            expires_at: nowMs() + 3600000,
            connection_key: 'connection-fixture',
            rows: [
              [{ text: 'Approve for 30 minutes', button_id: MENU_APPROVE, disabled: false }],
              [{ text: 'Deny', button_id: MENU_DENY, disabled: false }],
            ],
          },
        }],
      });
    }
    return res.json({ ok: true, messages: [{ role: 'assistant', text: 'Decision recorded.' }] });
  });
  app.get('/api/run-questions/:sessionId', async (req, res) => {
    const delay = state.questionDelay.get(req.params.sessionId) || 0;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    if (!state.question || req.params.sessionId !== RUN_QUESTION.session_id) {
      return res.json({ ok: true, questions: [] });
    }
    return res.json({ ok: true, questions: [{ ...RUN_QUESTION }] });
  });
  app.post('/api/run-questions/:sessionId/:questionId/answer', (req, res) => {
    calls.push({ method: 'POST', path: req.path, body: req.body });
    state.question = false;
    return res.json({
      ok: true,
      question: { ...RUN_QUESTION, state: 'answered' },
    });
  });
  app.post('/__set-issues', (req, res) => {
    state.issues = Array.isArray(req.body?.issues) ? req.body.issues : null;
    return res.json({ ok: true });
  });
  app.use((_req, res) => res.type('html').send(
    '<!doctype html><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<link rel="stylesheet" href="/bundle.css">'
    + '<style>html,body,#root{height:100%;margin:0}#root{display:flex;min-height:0}</style>'
    + '<script>window.__fixtureIssues = '
    + JSON.stringify(state.issues).replace(/</g, '\\u003c')
    + ';</script>'
    + '<script>window.__fixtureAnnouncements = '
    + JSON.stringify(Array.isArray(state.announcements) ? state.announcements : []).replace(/</g, '\\u003c')
    + ';</script>'
    + '<div id="root"></div><script type="module" src="/bundle.js"></script>'));

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    calls,
    state,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
