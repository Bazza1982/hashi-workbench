import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createNagareSourceAdapter } from './nagare.js';
import { createSopSourceAdapter } from './sop.js';
import { createSuperloopSourceAdapter } from './superloop.js';
import { createSuperloopSourceReader } from './superloop_reader.js';
import { CanvasSemanticCompiler } from '../compiler.js';

const source = {
  system: 'example',
  kind: 'workflow',
  id: 'release',
  revision: 'r1',
  content_hash: 'sha256:example',
};

test('Nagare, SOP, and Superloop adapters produce semantic specs without execution fields', async () => {
  const nagare = createNagareSourceAdapter({
    readWorkflow: async () => ({
      workflow_id: 'release',
      version: 'r1',
      name: 'Release',
      steps: [
        { id: 'prepare', name: 'Prepare', agent: 'writer' },
        { id: 'publish', name: 'Publish', depends: ['prepare'] },
      ],
      pre_flight_questions: [{ key: 'confirm', question: 'Proceed?', required: true }],
    }),
  });
  const nagareSnapshot = await nagare.readSnapshot({ id: 'release' });
  const nagareSpec = nagare.toAgentSpec(nagareSnapshot, { source });
  assert.equal(nagareSpec.items.length, 3);
  assert.deepEqual(nagareSpec.relations[0], {
    key: 'depends.step.publish.step.prepare',
    from: 'step.publish',
    to: 'step.prepare',
    relation: 'depends_on',
  });

  const sop = createSopSourceAdapter({
    readSop: async () => ({
      title: 'Deploy SOP',
      revision: 'r1',
      content: '# Deploy\n- [ ] Prepare\n- [x] Verify',
    }),
  });
  const sopSnapshot = await sop.readSnapshot({ id: 'deploy' });
  const sopSpec = sop.toAgentSpec(sopSnapshot, { source });
  assert.deepEqual(sopSpec.items.map((item) => item.state), ['todo', 'done']);
  assert.equal(sopSpec.relations.length, 1);

  const superloop = createSuperloopSourceAdapter({
    readSuperloop: async () => ({
      id: 'loop-1',
      updated_at: '2026-07-30T00:00:00Z',
      goal: 'Ship safely',
      tasks: [
        { task_id: 'one', title: 'One', status: 'completed' },
        { task_id: 'two', title: 'Two', dependencies: ['one'] },
      ],
    }),
  });
  const superloopSnapshot = await superloop.readSnapshot({ id: 'loop-1' });
  const superloopSpec = superloop.toAgentSpec(superloopSnapshot, { source });
  assert.equal(superloopSpec.items[0].state, 'done');
  assert.equal(superloopSpec.relations[0].relation, 'depends_on');
  assert.deepEqual(superloop.getDiagnostics(superloopSnapshot), [{
    code: 'SUPERLOOP_CANVAS_SEMANTICS_MISSING',
    count: 2,
  }]);

  for (const spec of [nagareSpec, sopSpec, superloopSpec]) {
    const serialized = JSON.stringify(spec);
    assert.equal('execute' in spec, false);
    assert.equal('run' in spec, false);
    assert.doesNotMatch(serialized, /(?:absolute_path|access_token|cookie)/i);
  }
});

test('Superloop reader is contained to registered IDs and exposes curated fields only', (t) => {
  assert.throws(
    () => createSuperloopSourceReader(),
    /requires root/,
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-superloop-source-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const directory = path.join(root, 'loops', 'release-loop');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify({
    title: 'Release loop',
    goal: 'Ship',
    status: 'active',
    token: 'must-not-project',
    path: '/private/source',
  }));
  fs.writeFileSync(path.join(directory, 'taskboard.json'), JSON.stringify([{
    task_id: 'prepare',
    title: 'Prepare',
    owner_agent: 'writer',
    status: 'running',
    private_prompt: 'must-not-project',
  }]));
  const reader = createSuperloopSourceReader({ root });
  assert.throws(
    () => reader({ id: '../escape', kind: 'loop' }),
    (error) => error.code === 'CANVAS_SPEC_INVALID',
  );
  const snapshot = reader({ id: 'release-loop', kind: 'loop' });
  assert.equal(snapshot.tasks[0].owner, 'writer');
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes('must-not-project'), false);
  assert.equal(serialized.includes('/private/source'), false);
  fs.writeFileSync(path.join(root, 'outside-canvas.json'), '{}');
  let symlinkCreated = false;
  try {
    fs.symlinkSync(
      path.join(root, 'outside-canvas.json'),
      path.join(directory, 'canvas.json'),
    );
    symlinkCreated = true;
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
  }
  if (symlinkCreated) {
    assert.throws(
      () => reader({ id: 'release-loop', kind: 'loop' }),
      (error) => error.code === 'CANVAS_PERMISSION_DENIED',
    );
  }
});

test('Superloop reader fails closed for malformed optional Canvas semantics', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-superloop-invalid-semantics-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const directory = path.join(root, 'templates', 'unsafe');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'taskboard.template.json'), '[]');
  fs.writeFileSync(path.join(directory, 'canvas.template.json'), JSON.stringify({
    schema: 'hashi_superloop_canvas_semantics/v1',
    title: 'Unsafe',
    stages: [],
    roles: [],
    tasks: {},
    token: 'must-not-project',
  }));
  const reader = createSuperloopSourceReader({ root });
  assert.throws(
    () => reader({ id: 'unsafe', kind: 'template' }),
    (error) => error.code === 'CANVAS_SOURCE_UNAVAILABLE'
      && error.details?.field === 'semantics.token',
  );
});

test('Superloop diagnostics report unresolved semantic references without source content', () => {
  const adapter = createSuperloopSourceAdapter({ readSuperloop: async () => ({}) });
  const diagnostics = adapter.getDiagnostics({
    tasks: [{ task_id: 'one', title: 'Private task title' }],
    semantics: {
      tasks: {
        one: { stage: 'stage', kind: 'task', order: 1, retry_to: ['missing'] },
        ghost: { stage: 'stage', kind: 'task', order: 2, retry_to: [] },
      },
    },
  });
  assert.deepEqual(diagnostics, [
    { code: 'SUPERLOOP_RETRY_TARGET_UNRESOLVED', count: 1 },
    { code: 'SUPERLOOP_SEMANTICS_TASK_UNRESOLVED', count: 1 },
  ]);
  assert.equal(JSON.stringify(diagnostics).includes('Private task title'), false);
});

test('auto_debug projects stages, roles, approval gates, evidence, dependencies, and retry semantics', () => {
  const root = path.resolve(import.meta.dirname, '../../../../superloops');
  const reader = createSuperloopSourceReader({ root });
  const adapter = createSuperloopSourceAdapter({ readSuperloop: reader });
  const snapshot = reader({ id: 'auto_debug', kind: 'template' });
  const spec = adapter.toAgentSpec(snapshot, {
    source: { system: 'superloop', kind: 'template', id: 'auto_debug' },
  });
  assert.equal(adapter.version, '1.1.0');
  assert.deepEqual(adapter.getDiagnostics(snapshot), []);
  assert.equal(spec.items.filter((item) => item.kind === 'task').length, 9);
  assert.equal(spec.items.filter((item) => item.kind === 'approval').length, 4);
  assert.equal(spec.items.filter((item) => item.kind === 'role').length, 5);
  assert.equal(spec.relations.filter((item) => item.relation === 'depends_on').length, 12);
  assert.equal(spec.relations.filter((item) => item.relation === 'related').length, 1);
  assert.match(spec.items.find((item) => item.key === 'task.step-010').body, /Required evidence:/);
  assert.equal(
    spec.items.find((item) => item.key === 'task.step-013').policy.preset,
    'agent_then_human',
  );
  assert.match(
    spec.items.find((item) => item.key === 'task.step-013').question,
    /Required evidence:/,
  );
  const compiled = new CanvasSemanticCompiler().compile(spec, {
    bindingId: 'preview-auto-debug',
    canvasId: 'preview-auto-debug',
  });
  assert.equal(compiled.document.nodes.length, 26);
  assert.equal(compiled.document.edges.length, 13);
  assert.deepEqual(
    compiled.document.nodes.filter((node) => node.type === 'group').map((node) => node.data.title),
    [
      'Intake', 'Diagnosis', 'Review and Scope', 'Implementation', 'Verification',
      'Runtime Acceptance', 'Closeout', 'Actors',
    ],
  );
});

test('F109: a missing taskboard falls back to state candidate steps', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-superloop-fallback-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const directory = path.join(root, 'loops', 'fallback-loop');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify({
    title: 'Fallback loop',
    goal: 'Continue',
    status: 'active',
    candidate_steps: [
      { task_id: 'step-1', title: 'Step one', status: 'pending' },
    ],
  }));
  const reader = createSuperloopSourceReader({ root });
  const snapshot = reader({ id: 'fallback-loop', kind: 'loop' });
  assert.equal(snapshot.tasks.length, 1);
  assert.equal(snapshot.tasks[0].title, 'Step one');
});
test('F110: SOP truncation is reported by adapter diagnostics', () => {
  const content = ['# Procedures', ...Array.from({ length: 1005 }, (_, index) => `- Step ${index + 1}`)].join('\n');
  const sop = createSopSourceAdapter({ readSop: async () => ({ title: 'Big', revision: 'r1', content }) });
  assert.deepEqual(sop.getDiagnostics({ content }), [{ code: 'SOP_ITEMS_TRUNCATED', count: 5 }]);
});

test('F110: + markers are recognised and fallback body truncation is reported', () => {
  const plus = ['# Steps', '+ First', '+ Second'].join('\n');
  const sop = createSopSourceAdapter({ readSop: async () => ({ title: 'Plus', revision: 'r1', content: plus }) });
  const spec = sop.toAgentSpec({ content: plus }, { source: { id: 'plus' } });
  assert.deepEqual(spec.items.map((item) => item.title), ['First', 'Second']);

  const body = 'x'.repeat(200_005);
  const bigSop = createSopSourceAdapter({ readSop: async () => ({ title: 'Body', revision: 'r1', content: body }) });
  assert.deepEqual(bigSop.getDiagnostics({ content: body }), [{ code: 'SOP_BODY_TRUNCATED', count: 5 }]);
});