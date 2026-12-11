import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { compileCanvasWorkflow, materializeWorkflowPackage } from './workflow_package.js';
import { WorkflowRunStore } from './workflow_run_store.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('../', import.meta.url));

async function waitFor(predicate, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('timed out waiting for concurrent workflow runs');
}

test('ten concurrent deterministic runs remain isolated and leave no runner alive', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workflow-concurrent-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const packageRoot = path.join(root, 'packages');
  const built = compileCanvasWorkflow({
    schema_version: 3,
    id: 'concurrent-golden',
    title: 'Concurrent golden',
    revision: 1,
    nodes: [
      { id: 'agent', type: 'agent', data: { agent_id: 'worker', title: 'Worker' } },
      { id: 'task', type: 'task', data: { agent_id: 'worker', title: 'Task', text: 'Work.' } },
      { id: 'result', type: 'result', data: { artefact_id: 'result', title: 'Result' } },
    ],
    edges: [{ id: 'result-output', source: 'result', target: 'task', relation: 'derived_from' }],
  });
  materializeWorkflowPackage(built, packageRoot);
  const store = new WorkflowRunStore({
    packageRoot,
    runsRoot: path.join(root, 'runs'),
    repositoryRoot: REPOSITORY_ROOT,
  });
  const submitted = Array.from({ length: 10 }, (_, index) => store.submit({
    submission_id: `concurrent-${index}`,
    package_sha256: built.manifest.package_sha256,
    mode: 'deterministic',
  }));
  assert.equal(new Set(submitted.map((item) => item.run_id)).size, 10);
  const completed = await waitFor(() => {
    const runs = submitted.map((item) => store.get(item.run_id));
    return runs.every((run) => run.status === 'completed' && !run.runner_alive) ? runs : null;
  });
  for (const run of completed) {
    assert.equal(run.steps.task.status, 'completed');
    assert.deepEqual(store.artifacts(run.run_id).artifacts.map((item) => item.key), ['result']);
    const events = store.events(run.run_id).events;
    assert.deepEqual(events.map((event) => event.sequence), events.map((_, index) => index + 1));
    assert.equal(events.at(-1).event, 'run.completed');
  }
});
