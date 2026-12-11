import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { normalizeMinatoProfile } from '../../shared/minato_profile_contract.js';
import {
  MINATO_SURFACE_BUILT_IN_PROFILE_LIMIT,
  MINATO_SURFACE_CUSTOM_PROFILE_LIMIT,
  MINATO_SURFACE_MANIFEST_V2,
  MINATO_SURFACE_PROFILE_LIMIT,
  normalizeMinatoSurfaceManifestV2,
} from '../../shared/minato_surface_v2_contract.js';
import { MINATO_SURFACE_WARNING_LIMIT } from '../../shared/minato_surface_v3_contract.js';
import {
  OFFICIAL_MINATO_MODULE_DEFINITIONS,
  createOfficialMinatoModuleFromView,
} from './module_catalog.js';
import { MinatoModuleRegistry } from './module_registry.js';
import { MinatoProfileStore } from './profile_store.js';
import { BUILT_IN_MINATO_PROFILES } from './profiles.js';
import { MinatoSurfacePortabilityService } from './surface_portability_service.js';
import { MinatoSurfaceService } from './surface_service.js';
import { MinatoSurfaceV2Service } from './surface_v2_service.js';
import { MinatoSurfaceV3Service, minatoCompatibilityWarnings } from './surface_v3_service.js';

const INSTANCE_TEMPLATE = createOfficialMinatoModuleFromView({
  id: 'seed',
  kind: 'current_objective',
  state: 'ready',
  scope: 'project',
  priority: 100,
  items: [],
}, {});

function moduleDefinitions(prefix, count) {
  const template = OFFICIAL_MINATO_MODULE_DEFINITIONS[0];
  return Array.from({ length: count }, (_, index) => ({
    ...template,
    type: `${prefix}.entry${index}`,
  }));
}

function moduleInstance(type, id) {
  return { ...INSTANCE_TEMPLATE, id, type };
}

function profileRecord(index) {
  return normalizeMinatoProfile({
    id: `profile-${index}`,
    title: `Profile ${index}`,
    source: 'proposal',
    density: 'comfortable',
    device: 'adaptive',
    view_order: ['current_objective'],
    hidden_views: [],
    emphasis: [],
    accessibility: {},
  });
}

function seededStore(profiles, now = '2026-11-27T10:00:00.000Z') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-pit-profile-'));
  fs.writeFileSync(path.join(root, 'surface_profiles.json'), JSON.stringify({
    schema: 'hashi_minato_profile_store/v1',
    revision: 0,
    profiles,
    selections: {},
    proposals: [],
  }));
  return { root, store: new MinatoProfileStore({ root, now: () => now }) };
}

// The optional-provider timeout in module_registry.js is an unref'd timer on
// purpose, so a manifest that waits for a provider which never settles is a
// promise with no handle behind it. Awaiting that in a test runner lets the event
// loop drain first: node reports the file as "Promise resolution is still pending
// but the event loop has already resolved" and cancels every case after it (Node
// 22 on Linux, which is what CI runs). Hold one ref'd handle for exactly as long
// as the awaited work is in flight. The same helper, for the same reason, lives
// in server/debug_log_write_recovery.test.js.
async function keepLoopAlive(work) {
  const hold = setInterval(() => {}, 1000);
  try {
    return await (typeof work === 'function' ? work() : work);
  } finally {
    clearInterval(hold);
  }
}

test('F76: every Canvas in the library is offered and can be bound, whatever its position', () => {
  const canvases = Array.from({ length: 1200 }, (_, index) => ({
    id: `canvas-${index}`, title: `Canvas ${index}`, revision: 3, node_count: 2,
  }));
  const bindings = [];
  const service = new MinatoSurfacePortabilityService({
    instanceStore: {
      get: () => ({ instance_id: 'surface-1', revision: 1, bindings: [] }),
      setBinding: (slotId, target) => {
        bindings.push([slotId, target]);
        return { slot_id: slotId, target_ref: target };
      },
    },
    profileStore: {},
    moduleRegistry: {},
    listCanvases: () => canvases,
    getCanvasBinding: () => ({ source: { system: 'hashi', kind: 'project', id: 'local' } }),
    getSurface: async () => ({}),
  });

  const setup = service.setup('Local');
  assert.equal(setup.candidates.length, canvases.length, 'the setup payload carries the whole library');
  assert.equal(setup.candidates.at(-1).target_ref.id, 'canvas-1199');

  const bound = service.updateBinding({
    project: 'Local',
    slot_id: 'primary_workflow',
    canvas_id: 'canvas-1150',
    expected_revision: 1,
  });
  assert.equal(bound.target_ref.id, 'canvas-1150', 'the 1151st Canvas is a valid binding target');
  assert.equal(bindings.length, 1);

  assert.equal(service.hasCanvasTarget('canvas-1199'), true);
  assert.equal(
    service.canvasTargetIds().has('canvas-1199'),
    true,
    'import binding hints resolve against the whole library, not the payload window',
  );

  assert.throws(
    () => service.updateBinding({
      project: 'Local',
      slot_id: 'primary_workflow',
      canvas_id: 'canvas-missing',
      expected_revision: 1,
    }),
    (error) => error.code === 'MINATO_BINDING_TARGET_NOT_FOUND',
    'an unknown Canvas is still rejected',
  );
});

test('F77: a store full of previously valid custom Profiles still produces a valid manifest', async (t) => {
  assert.equal(
    BUILT_IN_MINATO_PROFILES.length,
    MINATO_SURFACE_BUILT_IN_PROFILE_LIMIT,
    'the manifest capacity accounts for every built-in Profile',
  );
  // 196-200 custom Profiles were valid before the change; they must keep
  // working, so the manifest has to carry them beside the built-ins.
  const { root, store } = seededStore(
    Array.from({ length: MINATO_SURFACE_CUSTOM_PROFILE_LIMIT }, (_, index) => profileRecord(index)),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const base = new MinatoSurfaceService({
    listProjects: () => [],
    readProjectEntries: () => [],
    listAgents: () => ({ agents: [], degraded: false }),
    listCanvases: () => [],
    getCanvasBinding: () => null,
    listArtefacts: () => [],
  });
  const service = new MinatoSurfaceV2Service({
    baseService: base,
    profileStore: store,
    shimantoStore: { list: () => [], listProposals: () => [], revision: () => 0 },
    operationRegistry: { list: () => [], descriptor: () => null },
  });

  const manifest = await service.getManifest({ project: 'Local' });
  assert.equal(manifest.profiles.length, MINATO_SURFACE_PROFILE_LIMIT);
  assert.equal(
    manifest.profiles.filter((profile) => profile.source !== 'built_in').length,
    MINATO_SURFACE_CUSTOM_PROFILE_LIMIT,
    'all 200 custom Profiles survive into the manifest',
  );
  assert.ok(manifest.profiles.some((profile) => profile.id === 'profile-199'));

  const proposal = store.propose({ base_profile_id: 'operator', title: 'One profile too many' });
  assert.throws(
    () => store.apply(proposal.proposal_id, { confirmed: true }),
    (error) => error.code === 'MINATO_PROFILE_LIMIT',
    'the store keeps its 200-custom capacity instead of growing past it',
  );
  assert.equal(store.listProfiles().length, MINATO_SURFACE_PROFILE_LIMIT);
});

test('F91: providers share one manifest module budget', async () => {
  const definitions = new MinatoModuleRegistry({
    providers: [{ id: 'provider-a', definitions: moduleDefinitions('pita', 150) }],
  });
  assert.throws(
    () => definitions.registerProvider({ id: 'provider-b', definitions: moduleDefinitions('pitb', 100) }),
    (error) => error.code === 'MINATO_MODULE_DEFINITION_LIMIT',
  );
  assert.equal(
    definitions.listDefinitions().length,
    150,
    'the rejected provider leaves no partial definitions behind',
  );

  const instances = new MinatoModuleRegistry({
    providers: [
      {
        id: 'provider-a',
        definitions: moduleDefinitions('pita', 100),
        instances: () => Array.from({ length: 120 }, (_, index) => moduleInstance(
          `pita.entry${index % 100}`, `pita-instance-${index}`,
        )),
      },
      {
        id: 'provider-b',
        definitions: moduleDefinitions('pitb', 100),
        instances: () => Array.from({ length: 120 }, (_, index) => moduleInstance(
          `pitb.entry${index % 100}`, `pitb-instance-${index}`,
        )),
      },
    ],
  });
  await assert.rejects(
    () => instances.createInstances({}),
    (error) => error.code === 'MINATO_MODULE_INSTANCE_LIMIT',
  );
});

test('F78: an optional provider that never settles cannot hold the manifest open', async () => {
  const registry = new MinatoModuleRegistry({
    optionalProviderTimeoutMs: 25,
    providers: [
      {
        id: 'core',
        definitions: moduleDefinitions('pitcore', 1),
        instances: () => [moduleInstance('pitcore.entry0', 'core-instance')],
      },
      {
        id: 'hung',
        optional: true,
        definitions: moduleDefinitions('pithung', 1),
        instances: () => new Promise(() => {}),
      },
    ],
  });

  const started = Date.now();
  const modules = await keepLoopAlive(() => registry.createInstances({}));
  assert.equal(modules.length, 1);
  assert.equal(modules[0].id, 'core-instance');
  assert.ok(Date.now() - started < 1000, 'the manifest does not wait for the stuck provider');
  const failure = registry.listFailures().find((record) => record.provider_id === 'hung');
  assert.equal(failure?.code, 'MINATO_MODULE_PROVIDER_TIMEOUT');
});

test('F98: accumulated provider failures collapse into one manifest compatibility warning', async () => {
  const failures = Array.from({ length: 80 }, (_, index) => ({
    provider_id: `provider-${index}`,
    code: 'MINATO_OPTIONAL_MODULE_PROVIDER_FAILED',
  }));
  assert.ok(
    failures.length > MINATO_SURFACE_WARNING_LIMIT,
    'the raw failure history is larger than the manifest warning budget',
  );
  assert.deepEqual(minatoCompatibilityWarnings([]), []);

  const base = new MinatoSurfaceService({
    listProjects: () => [],
    readProjectEntries: () => [],
    listAgents: () => ({ agents: [], degraded: false }),
    listCanvases: () => [],
    getCanvasBinding: () => null,
    listArtefacts: () => [],
  });
  const baseManifest = normalizeMinatoSurfaceManifestV2({
    ...await base.getManifest({}),
    schema: MINATO_SURFACE_MANIFEST_V2,
    profile: BUILT_IN_MINATO_PROFILES[0],
    profiles: BUILT_IN_MINATO_PROFILES,
    profile_revision: 0,
    operations: [],
  });
  const service = new MinatoSurfaceV3Service({
    baseService: { getManifest: async () => baseManifest },
    moduleRegistry: {
      listDefinitions: () => [],
      createInstances: async () => [],
      listProviders: () => failures.map((failure) => ({ id: failure.provider_id, healthy: false })),
      listFailures: () => failures,
    },
  });

  const manifest = await service.getManifest({});
  assert.equal(manifest.compatibility_warnings.length, 1, 'the surface still renders');
  assert.ok(manifest.compatibility_warnings.length <= MINATO_SURFACE_WARNING_LIMIT);
});
