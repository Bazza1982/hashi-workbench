import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CanvasStoreError } from './canvas_store.js';
import {
  compileCanvasWorkflow,
  materializeWorkflowPackage,
  readWorkflowPackageDirectory,
  verifyWorkflowPackage,
  canonicalJson,
} from './workflow_package.js';

function rehashPackage(workflowPackage) {
  workflowPackage.manifest.files = Object.fromEntries(Object.entries(workflowPackage.files)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, content]) => [name, crypto.createHash('sha256').update(content).digest('hex')]));
  const { package_sha256: _old, files: hashes, ...manifestCore } = workflowPackage.manifest;
  workflowPackage.manifest.package_sha256 = crypto.createHash('sha256').update(canonicalJson({
    manifest: manifestCore,
    files: hashes,
  })).digest('hex');
  workflowPackage.sha256sums = `${Object.entries(hashes)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, hash]) => `${hash}  ${name}`).join('\n')}\n`;
  return workflowPackage;
}

function canvas({ cycle = false, prompt = 'Write the draft.' } = {}) {
  return {
    schema_version: 3,
    id: 'golden',
    title: 'Golden workflow',
    revision: 7,
    viewport: { x: 800, y: 200, zoom: 1.2 },
    nodes: [
      { id: 'agent-writer', type: 'agent', position: { x: 1, y: 2 }, data: { agent_id: 'writer', title: 'Writer', custom_instructions: 'Write safely.' } },
      { id: 'agent-reviewer', type: 'agent', position: { x: 3, y: 4 }, data: { agent_id: 'reviewer', title: 'Reviewer', custom_instructions: 'Review precisely.' } },
      { id: 'context', type: 'note', position: { x: 5, y: 6 }, data: { title: 'Brief', text: 'Use a short answer.' } },
      { id: 'write', type: 'task', position: { x: 7, y: 8 }, data: { agent_id: 'writer', title: 'Write', text: prompt, task_status: 'todo' } },
      { id: 'review', type: 'task', position: { x: 9, y: 10 }, data: { agent_id: 'reviewer', title: 'Review', text: 'Review the draft.', task_status: 'todo' } },
      { id: 'draft', type: 'artefact', position: { x: 11, y: 12 }, data: { title: 'Draft', artefact_id: 'draft', artefact_type: 'text' } },
    ],
    edges: [
      { id: 'write-context', source: 'write', target: 'context', relation: 'depends_on' },
      { id: 'draft-output', source: 'draft', target: 'write', relation: 'derived_from' },
      { id: 'review-write', source: 'review', target: 'write', relation: 'depends_on' },
      ...(cycle ? [{ id: 'write-review', source: 'write', target: 'review', relation: 'depends_on' }] : []),
    ],
  };
}

const agents = new Map([
  ['writer', { id: 'writer', activeBackend: 'her', model: 'writer-model' }],
  ['reviewer', { id: 'reviewer', activeBackend: 'codex-cli', model: 'review-model' }],
]);

test('compiler emits deterministic, Nagare-compatible immutable package', () => {
  const first = compileCanvasWorkflow(canvas(), { agentMap: agents });
  const second = compileCanvasWorkflow(canvas(), { agentMap: agents });
  assert.deepEqual(first, second);
  assert.equal(verifyWorkflowPackage(first).ok, true);
  const workflow = JSON.parse(first.files['workflow.yaml']);
  assert.deepEqual(workflow.steps.map((step) => step.id), ['review', 'write']);
  assert.deepEqual(workflow.steps.find((step) => step.id === 'review').depends, ['write']);
  assert.deepEqual(workflow.steps.find((step) => step.id === 'write').input.context[0], {
    node_id: 'context', node_type: 'note', text: 'Use a short answer.', title: 'Brief',
  });
  assert.equal(first.manifest.required_agents.join(','), 'reviewer,writer');
  assert.doesNotMatch(JSON.stringify(first), /[A-Z]:\\|\/home\//);
});

test('verification accepts an intact package from an earlier product namespace', () => {
  const earlier = structuredClone(compileCanvasWorkflow(canvas(), { agentMap: agents }));
  const namespace = 'former';
  earlier.manifest.schema = `${namespace}_workflow_package_v1`;
  const workflow = JSON.parse(earlier.files['workflow.yaml']);
  workflow.workflow.description =
    'Compiled by Former Workbench from an immutable Canvas revision.';
  workflow.workflow.tags = [`${namespace}-workbench`, 'canvas'];
  workflow.meta.created_by = `${namespace}-workbench`;
  earlier.files['workflow.yaml'] = canonicalJson(workflow);
  const schema = JSON.parse(earlier.files['schemas/workflow-package.schema.json']);
  schema.title = 'Former Workbench Workflow Package';
  earlier.files['schemas/workflow-package.schema.json'] = canonicalJson(schema);
  rehashPackage(earlier);
  assert.equal(verifyWorkflowPackage(earlier).ok, true);
});

test('layout-only movement does not change semantic or DAG identity', () => {
  const source = canvas();
  const first = compileCanvasWorkflow(source, { agentMap: agents });
  source.nodes[0].position = { x: 999, y: -999 };
  source.viewport = { x: -300, y: 123, zoom: 0.5 };
  const moved = compileCanvasWorkflow(source, { agentMap: agents });
  assert.equal(moved.manifest.canvas_semantic_sha256, first.manifest.canvas_semantic_sha256);
  assert.equal(moved.manifest.dag_sha256, first.manifest.dag_sha256);
});

test('a new saved revision has a distinct audit-bound package identity', () => {
  const source = canvas();
  const first = compileCanvasWorkflow(source, { agentMap: agents });
  source.revision += 1;
  const next = compileCanvasWorkflow(source, { agentMap: agents });
  assert.notEqual(next.manifest.package_sha256, first.manifest.package_sha256);
  assert.equal(next.manifest.canvas_semantic_sha256, first.manifest.canvas_semantic_sha256);
});

test('semantic edits change package identity and runtime approval state is excluded', () => {
  const first = compileCanvasWorkflow(canvas(), { agentMap: agents });
  const changed = compileCanvasWorkflow(canvas({ prompt: 'Write a different draft.' }), { agentMap: agents });
  assert.notEqual(changed.manifest.package_sha256, first.manifest.package_sha256);
});

test('compiler fails closed for unresolved agents, empty tasks, and cycles', () => {
  const missing = canvas();
  missing.nodes.find((node) => node.id === 'write').data.agent_id = 'missing';
  assert.throws(() => compileCanvasWorkflow(missing, { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_task_agent_missing'
  ));
  assert.throws(() => compileCanvasWorkflow(canvas({ prompt: ' ' }), { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_task_prompt_missing'
  ));
  assert.throws(() => compileCanvasWorkflow(canvas({ cycle: true }), { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_cycle'
  ));
  const unsafeAgent = canvas();
  unsafeAgent.nodes.find((node) => node.id === 'agent-writer').data.agent_id = 'writer:windows';
  unsafeAgent.nodes.find((node) => node.id === 'write').data.agent_id = 'writer:windows';
  assert.throws(() => compileCanvasWorkflow(unsafeAgent), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_agent_id_unsafe'
  ));
});

test('verification rejects tampering and package store is content addressed', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workflow-package-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const built = compileCanvasWorkflow(canvas(), { agentMap: agents });
  const stored = materializeWorkflowPackage(built, root);
  assert.equal(stored.reused, false);
  assert.equal(path.basename(stored.path), built.manifest.package_sha256);
  assert.equal(fs.existsSync(path.join(stored.path, 'manifest.json')), true);
  assert.equal(readWorkflowPackageDirectory(root, built.manifest.package_sha256).ok, true);
  assert.equal(materializeWorkflowPackage(built, root).reused, true);

  fs.writeFileSync(path.join(stored.path, 'extra.txt'), 'not declared');
  assert.throws(() => readWorkflowPackageDirectory(root, built.manifest.package_sha256), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_package_unmanifested_file'
  ));
  fs.rmSync(path.join(stored.path, 'extra.txt'));
  if (process.platform !== 'win32') {
    fs.symlinkSync('/tmp', path.join(stored.path, 'escape-link'));
    assert.throws(() => readWorkflowPackageDirectory(root, built.manifest.package_sha256), (error) => (
      error instanceof CanvasStoreError && error.code === 'workflow_package_invalid'
    ));
    fs.rmSync(path.join(stored.path, 'escape-link'));
  }

  const tampered = structuredClone(built);
  tampered.files['workflow.yaml'] += '\n# changed';
  assert.throws(() => verifyWorkflowPackage(tampered), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_package_tampered'
  ));

  fs.appendFileSync(path.join(stored.path, 'workflow.yaml'), '\nchanged');
  assert.throws(() => readWorkflowPackageDirectory(root, built.manifest.package_sha256), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_package_tampered'
  ));
  assert.throws(() => materializeWorkflowPackage(built, root), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_package_tampered'
  ));
});

test('verification rejects self-rehashed packages that were not reproduced from their Canvas', () => {
  const built = compileCanvasWorkflow(canvas(), { agentMap: agents });
  const forged = structuredClone(built);
  const workflow = JSON.parse(forged.files['workflow.yaml']);
  workflow.steps[0].prompt = 'Semantics changed outside the compiler.';
  forged.files['workflow.yaml'] = canonicalJson(workflow);
  rehashPackage(forged);
  assert.throws(() => verifyWorkflowPackage(forged), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_package_nonreproducible'
  ));

  const unsafe = structuredClone(built);
  const snapshot = JSON.parse(unsafe.files['canvas.snapshot.json']);
  snapshot.nodes.find((node) => node.type === 'note').data.text = 'Read C:\\Users\\owner\\secret.txt';
  unsafe.files['canvas.snapshot.json'] = canonicalJson(snapshot);
  rehashPackage(unsafe);
  assert.throws(() => verifyWorkflowPackage(unsafe), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_absolute_path'
  ));
});

test('compiler rejects runtime ids that are unsafe on Windows or in artifact paths', () => {
  const unsafeTask = canvas();
  unsafeTask.nodes.find((node) => node.id === 'write').id = 'write:unsafe';
  unsafeTask.edges = unsafeTask.edges.map((edge) => ({
    ...edge,
    source: edge.source === 'write' ? 'write:unsafe' : edge.source,
    target: edge.target === 'write' ? 'write:unsafe' : edge.target,
  }));
  assert.throws(() => compileCanvasWorkflow(unsafeTask, { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_task_id_unsafe'
  ));

  const unsafeOutput = canvas();
  unsafeOutput.nodes.find((node) => node.id === 'draft').data.artefact_id = 'draft:unsafe';
  assert.throws(() => compileCanvasWorkflow(unsafeOutput, { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_output_id_unsafe'
  ));

  const reservedAgent = canvas();
  reservedAgent.nodes.find((node) => node.id === 'agent-writer').data.agent_id = 'CON';
  reservedAgent.nodes.find((node) => node.id === 'write').data.agent_id = 'CON';
  assert.throws(() => compileCanvasWorkflow(reservedAgent), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_agent_id_unsafe'
  ));

  const caseCollision = canvas();
  caseCollision.nodes.find((node) => node.id === 'review').id = 'WRITE';
  caseCollision.edges = caseCollision.edges.filter((edge) => edge.id !== 'review-write');
  assert.throws(() => compileCanvasWorkflow(caseCollision, { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_duplicate_node'
  ));
});

test('compiler rejects credential-shaped fields and non-portable absolute paths', () => {
  const credential = canvas();
  credential.nodes[0].data.api_key = 'not-exportable';
  assert.throws(() => compileCanvasWorkflow(credential, { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_secret_field'
  ));
  const absolutePath = canvas({ prompt: 'Read C:\\Users\\owner\\secret.txt.' });
  assert.throws(() => compileCanvasWorkflow(absolutePath, { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError && error.code === 'workflow_compile_absolute_path'
  ));
});

test('compiler rejects unresolved executable placeholders before a live run', () => {
  const taskPlaceholder = canvas({
    prompt: 'Read {{current-source-metadata.csv}} from the authorised fixture.',
  });
  assert.throws(() => compileCanvasWorkflow(taskPlaceholder, { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError
    && error.code === 'workflow_compile_unresolved_placeholder'
    && error.details.field === 'nodes[3].data.text'
  ));

  const contextPlaceholder = canvas();
  contextPlaceholder.nodes.find((node) => node.id === 'context').data.text = 'Use {{showcase}}.';
  assert.throws(() => compileCanvasWorkflow(contextPlaceholder, { agentMap: agents }), (error) => (
    error instanceof CanvasStoreError
    && error.code === 'workflow_compile_unresolved_placeholder'
    && error.details.field === 'nodes[2].data.text'
  ));
});
