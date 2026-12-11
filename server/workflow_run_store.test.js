import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { compileCanvasWorkflow, materializeWorkflowPackage } from './workflow_package.js';
import { WorkflowRunError, WorkflowRunStore } from './workflow_run_store.js';
import { defaultApprovalPolicy } from '../shared/canvas_approval_contract.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('../', import.meta.url));

function sourceCanvas({ approval = false, approvalPolicy = undefined } = {}) {
  return {
    schema_version: 3,
    id: 'runner-golden',
    title: 'Runner golden',
    revision: 2,
    nodes: [
      { id: 'agent-writer', type: 'agent', data: { agent_id: 'writer', title: 'Writer' } },
      { id: 'write', type: 'task', data: { agent_id: 'writer', title: 'Write', text: 'Write.' } },
      { id: 'review', type: 'task', data: { agent_id: 'writer', title: 'Review', text: 'Review.' } },
      { id: 'draft', type: 'artefact', data: { artefact_id: 'draft', title: 'Draft' } },
      { id: 'reviewed', type: 'result', data: { artefact_id: 'reviewed', title: 'Reviewed' } },
      ...(approval ? [{
        id: 'owner-gate',
        type: 'approval',
        data: {
          title: 'Owner gate',
          approval_question: 'Allow the writer to continue?',
          ...(approvalPolicy ? { approval_policy: approvalPolicy } : {}),
        },
      }] : []),
    ],
    edges: [
      { id: 'draft-output', source: 'draft', target: 'write', relation: 'derived_from' },
      { id: 'review-dependency', source: 'review', target: 'write', relation: 'depends_on' },
      { id: 'reviewed-output', source: 'reviewed', target: 'review', relation: 'derived_from' },
      ...(approval ? [{
        id: 'write-approval', source: 'write', target: 'owner-gate', relation: 'depends_on',
      }] : []),
    ],
  };
}

async function waitFor(predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('timed out waiting for workflow run');
}

test('immutable package runs through Nagare with idempotent submission, events, and artifacts', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workflow-run-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const packageRoot = path.join(root, 'packages');
  const runsRoot = path.join(root, 'runs');
  const built = compileCanvasWorkflow(sourceCanvas());
  materializeWorkflowPackage(built, packageRoot);
  const store = new WorkflowRunStore({ packageRoot, runsRoot, repositoryRoot: REPOSITORY_ROOT });

  const submitted = store.submit({
    submission_id: 'submission-golden',
    package_sha256: built.manifest.package_sha256,
    mode: 'deterministic',
  });
  assert.equal(submitted.reused, false);
  const repeated = store.submit({
    submission_id: 'submission-golden',
    package_sha256: built.manifest.package_sha256,
    mode: 'deterministic',
  });
  assert.equal(repeated.reused, true);
  assert.equal(repeated.run_id, submitted.run_id);

  const completed = await waitFor(() => {
    const value = store.get(submitted.run_id);
    return value.status === 'completed' ? value : null;
  });
  assert.equal(completed.package_sha256, built.manifest.package_sha256);
  assert.equal(completed.canvas_revision, 2);
  assert.deepEqual(Object.fromEntries(Object.entries(completed.steps).map(([key, value]) => [key, value.status])), {
    review: 'completed',
    write: 'completed',
  });
  const events = store.events(submitted.run_id);
  assert.equal(events.events[0].sequence, 1);
  assert.equal(events.events.at(-1).event, 'run.completed');
  assert.equal(events.next_sequence, events.events.length);
  assert.deepEqual(store.events(submitted.run_id, { after: events.next_sequence }).events, []);
  const artifacts = store.artifacts(submitted.run_id).artifacts;
  assert.deepEqual(artifacts.map((item) => item.key), ['draft', 'reviewed']);
  assert.ok(artifacts.every((item) => /^[a-f0-9]{64}$/.test(item.sha256)));
  assert.ok(artifacts.every((item) => !path.isAbsolute(item.relative_path)));

  assert.throws(() => store.submit({
    submission_id: 'submission-golden',
    package_sha256: built.manifest.package_sha256,
    mode: 'live',
    confirmed: true,
  }), (error) => error instanceof WorkflowRunError && error.code === 'workflow_submission_conflict');
  assert.throws(() => store.control(submitted.run_id, 'pause'), (error) => (
    error instanceof WorkflowRunError && error.code === 'workflow_run_terminal'
  ));
});

test('live execution fails closed without explicit confirmation', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workflow-live-confirm-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const packageRoot = path.join(root, 'packages');
  const built = compileCanvasWorkflow(sourceCanvas());
  materializeWorkflowPackage(built, packageRoot);
  const store = new WorkflowRunStore({
    packageRoot,
    runsRoot: path.join(root, 'runs'),
    repositoryRoot: REPOSITORY_ROOT,
  });
  assert.throws(() => store.submit({
    submission_id: 'live-without-confirmation',
    package_sha256: built.manifest.package_sha256,
    mode: 'live',
  }), (error) => error instanceof WorkflowRunError && error.code === 'workflow_run_confirmation_required');
});

test('run-scoped Approval Gate blocks execution and rejects replayed conflicting decisions', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workflow-approval-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const packageRoot = path.join(root, 'packages');
  const built = compileCanvasWorkflow(sourceCanvas({ approval: true }));
  materializeWorkflowPackage(built, packageRoot);
  const store = new WorkflowRunStore({
    packageRoot,
    runsRoot: path.join(root, 'runs'),
    repositoryRoot: REPOSITORY_ROOT,
  });
  const submitted = store.submit({
    submission_id: 'approval-golden',
    package_sha256: built.manifest.package_sha256,
    mode: 'deterministic',
  });
  const waiting = await waitFor(() => {
    const current = store.get(submitted.run_id);
    return current.status === 'paused'
      && current.approvals.some((item) => item.status === 'pending') ? current : null;
  });
  assert.equal(waiting.steps.write.status, 'waiting_approval');
  assert.equal(waiting.steps.review.status, 'pending');
  const request = waiting.approvals[0];
  assert.equal(request.package_sha256, built.manifest.package_sha256);
  assert.match(request.operation_sha256, /^[a-f0-9]{64}$/);
  assert.equal(store.decide(submitted.run_id, request.approval_id, 'approve').reused, false);
  assert.equal(store.decide(submitted.run_id, request.approval_id, 'approve').reused, true);
  assert.throws(() => store.decide(submitted.run_id, request.approval_id, 'reject'), (error) => (
    error instanceof WorkflowRunError && error.code === 'workflow_approval_conflict'
  ));
  const completed = await waitFor(() => {
    const current = store.get(submitted.run_id);
    return current.status === 'completed' ? current : null;
  });
  assert.equal(completed.approvals[0].status, 'approved');
  assert.ok(store.events(submitted.run_id).events.some((event) => event.event === 'approval.decided'));

  const rejectedRun = store.submit({
    submission_id: 'approval-rejected',
    package_sha256: built.manifest.package_sha256,
    mode: 'deterministic',
  });
  const rejectedWaiting = await waitFor(() => {
    const current = store.get(rejectedRun.run_id);
    return current.approvals?.some((item) => item.status === 'pending') ? current : null;
  });
  store.decide(rejectedRun.run_id, rejectedWaiting.approvals[0].approval_id, 'reject');
  const failed = await waitFor(() => {
    const current = store.get(rejectedRun.run_id);
    return current.status === 'failed' ? current : null;
  });
  assert.equal(failed.steps.write.status, 'failed');
  assert.equal(failed.steps.review.status, 'pending');
});

test('agent-then-human approval enforces quorum and rejects self-approval', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workflow-quorum-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const packageRoot = path.join(root, 'packages');
  const built = compileCanvasWorkflow(sourceCanvas({
    approval: true,
    approvalPolicy: defaultApprovalPolicy('agent_then_human', { agentId: 'reviewer' }),
  }));
  materializeWorkflowPackage(built, packageRoot);
  const store = new WorkflowRunStore({
    packageRoot,
    runsRoot: path.join(root, 'runs'),
    repositoryRoot: REPOSITORY_ROOT,
  });
  const submitted = store.submit({
    submission_id: 'approval-quorum',
    package_sha256: built.manifest.package_sha256,
    mode: 'deterministic',
  });
  const waiting = await waitFor(() => {
    const current = store.get(submitted.run_id);
    return current.approvals?.some((item) => item.status === 'pending') ? current : null;
  });
  const request = waiting.approvals[0];

  assert.throws(() => store.decide(
    submitted.run_id,
    request.approval_id,
    'approve',
    { principal_type: 'agent', principal_id: 'writer' },
  ), (error) => (
    error instanceof WorkflowRunError && error.code === 'workflow_approval_principal_denied'
  ));

  assert.throws(() => store.decide(submitted.run_id, request.approval_id, 'approve'), (error) => (
    error instanceof WorkflowRunError && error.code === 'workflow_approval_principal_denied'
  ));
  const agent = store.decide(
    submitted.run_id,
    request.approval_id,
    'approve',
    { principal_type: 'agent', principal_id: 'reviewer' },
  );
  assert.equal(agent.approval.status, 'pending');
  assert.equal(agent.approval.decision.decision_count, 1);
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(store.get(submitted.run_id).status, 'paused');

  const human = store.decide(submitted.run_id, request.approval_id, 'approve');
  assert.equal(human.approval.status, 'approved');
  assert.equal(human.approval.decision.decision_count, 2);
  const completed = await waitFor(() => {
    const current = store.get(submitted.run_id);
    return current.status === 'completed' ? current : null;
  });
  assert.equal(completed.approvals[0].status, 'approved');
  assert.equal(
    store.events(submitted.run_id).events.filter((event) => event.event === 'approval.decided').length,
    1,
  );
});

test('one unreadable run record never hides the healthy runs from the surface', () => {
  // A submission whose run directory is gone (or unreadable) used to take the
  // whole Minato surface down through Promise.all. It must be skipped instead.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-run-list-'));
  const runsRoot = path.join(root, 'runs');
  const packageRoot = path.join(root, 'packages');
  const healthy = 'wr-11111111-1111-4111-8111-111111111111';
  const missing = 'wr-22222222-2222-4222-8222-222222222222';
  fs.mkdirSync(path.join(runsRoot, healthy), { recursive: true });
  fs.writeFileSync(path.join(runsRoot, healthy, 'launch.json'), JSON.stringify({
    run_id: healthy,
    submission_id: 'sub-healthy',
    mode: 'dry_run',
    launched_at: '2026-08-01T00:00:00.000Z',
  }), 'utf8');
  fs.writeFileSync(path.join(runsRoot, 'submissions.json'), JSON.stringify({
    schema_version: 1,
    submissions: {
      'sub-healthy': {
        run_id: healthy,
        submission_id: 'sub-healthy',
        mode: 'dry_run',
        created_at: '2026-08-01T00:00:00.000Z',
      },
      'sub-missing': {
        run_id: missing,
        submission_id: 'sub-missing',
        mode: 'dry_run',
        created_at: '2026-08-01T00:00:01.000Z',
      },
    },
  }), 'utf8');
  try {
    const events = [];
    const store = new WorkflowRunStore({
      packageRoot,
      runsRoot,
      repositoryRoot: REPOSITORY_ROOT,
      debugLog: { record: (event, details) => events.push({ event, details }) },
    });
    assert.deepEqual(store.list().map((run) => run.run_id), [healthy]);
    assert.deepEqual(events.map((entry) => entry.event), ['workflow_run.list.degraded']);
    assert.equal(events[0].details.skipped_count, 1);
    assert.equal(events[0].details.returned_count, 1);

    // A store built without a logger still serves the healthy run.
    const bare = new WorkflowRunStore({ packageRoot, runsRoot, repositoryRoot: REPOSITORY_ROOT });
    assert.deepEqual(bare.list().map((run) => run.run_id), [healthy]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
