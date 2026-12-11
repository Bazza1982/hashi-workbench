import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MINATO_CONTEXT_SNAPSHOT_VERSION,
  MINATO_SURFACE_MANIFEST_VERSION,
  MinatoSurfaceContractError,
  normalizeMinatoSurfaceManifest,
} from './minato_surface_contract.js';

function manifest() {
  return {
    schema: MINATO_SURFACE_MANIFEST_VERSION,
    surface_id: 'minato:project:hashi',
    revision: 'snapshot-1234',
    generated_at: '2026-08-01T04:00:00.000Z',
    context: {
      schema: MINATO_CONTEXT_SNAPSHOT_VERSION,
      project: { id: 'hashi', title: 'HASHI' },
      objective: 'Ship a reliable control surface',
      shimanto_groups: [{ system: 'minato', kind: 'shimanto', id: 'planning' }],
      updated_at: '2026-08-01T03:59:00.000Z',
    },
    projects: [{ id: 'hashi', title: 'HASHI' }],
    views: [{
      id: 'agents',
      kind: 'agent_party',
      state: 'ready',
      scope: 'workspace',
      priority: 40,
      items: [{
        id: 'agent-akane',
        title: 'Akane',
        status: 'online',
        ref: { system: 'hashi', kind: 'agent', id: 'akane' },
        metadata: { backend: 'codex-cli', active: true },
        actions: [{
          id: 'chat-akane',
          kind: 'open_chat',
          target_ref: { system: 'hashi', kind: 'agent', id: 'akane' },
        }],
      }],
    }],
    warnings: [],
  };
}

test('Minato surface contract normalizes semantic views without UI geometry', () => {
  const normalized = normalizeMinatoSurfaceManifest(manifest());
  assert.equal(normalized.context.project.title, 'HASHI');
  assert.equal(normalized.views[0].kind, 'agent_party');
  assert.equal(normalized.views[0].items[0].metadata.backend, 'codex-cli');
  assert.equal('component' in normalized.views[0], false);
  assert.equal('columns' in normalized.views[0], false);
});

test('future semantic view kinds degrade forwards without weakening action safety', () => {
  const candidate = manifest();
  candidate.views[0].kind = 'research_evidence';
  assert.equal(normalizeMinatoSurfaceManifest(candidate).views[0].kind, 'research_evidence');

  candidate.views[0].items[0].actions[0].kind = 'execute_shell';
  assert.throws(
    () => normalizeMinatoSurfaceManifest(candidate),
    (error) => error instanceof MinatoSurfaceContractError
      && error.field.endsWith('.kind'),
  );
});

test('duplicate view ids and malformed references fail closed', () => {
  const duplicate = manifest();
  duplicate.views.push({ ...duplicate.views[0] });
  assert.throws(
    () => normalizeMinatoSurfaceManifest(duplicate),
    /duplicate ids/,
  );

  const malformed = manifest();
  malformed.views[0].items[0].ref.id = '../private';
  assert.throws(
    () => normalizeMinatoSurfaceManifest(malformed),
    (error) => error.code === 'MINATO_SURFACE_INVALID',
  );

  const missingTarget = manifest();
  delete missingTarget.views[0].items[0].actions[0].target_ref;
  assert.throws(
    () => normalizeMinatoSurfaceManifest(missingTarget),
    (error) => error.field.endsWith('.target_ref'),
  );
});

test('metadata accepts bounded primitives but rejects nested payloads', () => {
  const primitive = manifest();
  primitive.views[0].items[0].metadata.labels = ['safe', 2, true];
  assert.deepEqual(
    normalizeMinatoSurfaceManifest(primitive).views[0].items[0].metadata.labels,
    ['safe', 2, true],
  );

  const nested = manifest();
  nested.views[0].items[0].metadata.private = [{ arbitrary: 'payload' }];
  assert.throws(
    () => normalizeMinatoSurfaceManifest(nested),
    (error) => error.code === 'MINATO_SURFACE_INVALID'
      && error.field.endsWith('metadata.private[0]'),
  );
});

test('project, item, and action identities must remain unique within their scope', () => {
  const duplicateProject = manifest();
  duplicateProject.projects.push({ ...duplicateProject.projects[0] });
  assert.throws(
    () => normalizeMinatoSurfaceManifest(duplicateProject),
    (error) => error.field === 'manifest.projects',
  );

  const duplicateItem = manifest();
  duplicateItem.views[0].items.push({ ...duplicateItem.views[0].items[0] });
  assert.throws(
    () => normalizeMinatoSurfaceManifest(duplicateItem),
    (error) => error.field.endsWith('.items'),
  );

  const duplicateAction = manifest();
  duplicateAction.views[0].items[0].actions.push({
    ...duplicateAction.views[0].items[0].actions[0],
  });
  assert.throws(
    () => normalizeMinatoSurfaceManifest(duplicateAction),
    (error) => error.field.endsWith('.actions'),
  );
});
