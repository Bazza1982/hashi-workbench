import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MINATO_CONTEXT_SNAPSHOT_VERSION,
} from '../../../shared/minato_surface_contract.js';
import {
  MINATO_MODULE_CONTRACT_VERSION,
  MINATO_MODULE_DEFINITION_VERSION,
} from '../../../shared/minato_module_contract.js';
import { MINATO_SURFACE_MANIFEST_V2 } from '../../../shared/minato_surface_v2_contract.js';
import {
  MINATO_MODULE_HOST_CAPABILITIES,
  MINATO_SURFACE_MANIFEST_V3,
} from '../../../shared/minato_surface_v3_contract.js';
import { MINATO_PROFILE_CONTRACT } from '../../../shared/minato_profile_contract.js';
import {
  MINATO_SURFACE_BINDING_CONTRACT,
  MINATO_SURFACE_INSTANCE_CONTRACT,
  MINATO_SURFACE_PACKAGE_CONTRACT,
} from '../../../shared/minato_surface_package_contract.js';
import {
  exportMinatoSurfacePackage,
  importMinatoSurfacePackage,
  invokeMinatoOperation,
  loadMinatoSurface,
  loadMinatoSurfaceSetup,
  loadMinatoWorkflowArtifacts,
  loadMinatoWorkflowRun,
  MinatoApiError,
} from './minatoApi.js';

function validPortablePackage() {
  return {
    schema: MINATO_SURFACE_PACKAGE_CONTRACT,
    created_at: '2026-08-08T10:00:00.000Z',
    profile: {
      title: 'Operator', base_profile_id: 'operator', density: 'comfortable',
      device: 'adaptive', view_order: [], hidden_views: [], emphasis: [],
      module_order: [], hidden_modules: [], module_emphasis: [], accessibility: {},
    },
    binding_slots: [{
      id: 'primary_workflow', required: false,
      accepts: [{ system: 'canvas', kind: 'canvas' }],
    }],
    module_requirements: [{ type: 'hashi.summary', version: '1.0.0' }],
    binding_hints: [],
    source_contracts: {
      surface: 'hashi_minato_surface_manifest/v3',
      profile: MINATO_PROFILE_CONTRACT,
      module: '1.0.0',
      binding: MINATO_SURFACE_BINDING_CONTRACT,
    },
    package_sha256: 'a'.repeat(64),
  };
}

function validManifest(schema = MINATO_SURFACE_MANIFEST_V3) {
  return {
    schema,
    surface_id: 'minato:workspace',
    revision: 'snapshot-1',
    generated_at: '2026-08-01T05:00:00.000Z',
    context: {
      schema: MINATO_CONTEXT_SNAPSHOT_VERSION,
      project: null,
      objective: '',
      shimanto_groups: [],
    },
    projects: [],
    views: [],
    warnings: [],
    profile: {
      schema: MINATO_PROFILE_CONTRACT,
      id: 'operator', title: 'Operator', source: 'built_in', density: 'comfortable',
      device: 'adaptive', view_order: [], hidden_views: [], emphasis: [], accessibility: {},
    },
    profiles: [{
      schema: MINATO_PROFILE_CONTRACT,
      id: 'operator', title: 'Operator', source: 'built_in', density: 'comfortable',
      device: 'adaptive', view_order: [], hidden_views: [], emphasis: [], accessibility: {},
    }],
    profile_revision: 0,
    operations: [],
    ...(schema === MINATO_SURFACE_MANIFEST_V3 ? {
      module_contract: MINATO_MODULE_CONTRACT_VERSION,
      host_capabilities: MINATO_MODULE_HOST_CAPABILITIES,
      module_definitions: [{
        schema: MINATO_MODULE_DEFINITION_VERSION,
        type: 'hashi.collection',
        version: '1.0.0',
        contract_range: '^1.0.0',
        renderer_kind: 'hashi.collection',
        fallback_type: 'hashi.collection',
        render_mode: 'declarative',
        required_capabilities: [],
        optional_capabilities: [],
        payload_schema: { type: 'object', additionalProperties: true },
        publisher: { id: 'hashi.core', name: 'HASHI', version: '1.0.0' },
      }],
      modules: [],
      compatibility_warnings: [],
    } : {}),
  };
}

test('Minato API URL-encodes project context and validates the semantic response', async () => {
  const requests = [];
  const manifest = await loadMinatoSurface('Research & Safety', {
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200, json: async () => validManifest() };
    },
  });
  assert.equal(requests[0].url, '/api/minato/surface/v3?project=Research+%26+Safety');
  assert.equal(requests[0].options.method, 'GET');
  assert.equal(manifest.schema, MINATO_SURFACE_MANIFEST_V3);
});

test('the console reads the whole workspace by name instead of by omission', async () => {
  const requests = [];
  await loadMinatoSurface('', {
    scope: 'workspace',
    fetchImpl: async (url) => {
      requests.push(url);
      return { ok: true, status: 200, json: async () => validManifest() };
    },
  });
  assert.equal(requests[0], '/api/minato/surface/v3?scope=workspace');
});

test('Minato API falls back to Surface v2 only when a compatible older server lacks v3', async () => {
  const requests = [];
  const manifest = await loadMinatoSurface('', {
    fetchImpl: async (url) => {
      requests.push(url);
      if (requests.length === 1) {
        return { ok: false, status: 404, json: async () => ({ error: { code: 'NOT_FOUND' } }) };
      }
      return { ok: true, status: 200, json: async () => validManifest(MINATO_SURFACE_MANIFEST_V2) };
    },
  });
  assert.deepEqual(requests, ['/api/minato/surface/v3', '/api/minato/surface/v2']);
  assert.equal(manifest.schema, MINATO_SURFACE_MANIFEST_V2);
});

test('Minato operation API sends only typed operation arguments and explicit confirmation', async () => {
  let request;
  const result = await invokeMinatoOperation({
    kind: 'invoke_operation', operation_id: 'minato.surface_proposal.apply',
    invocation_id: 'ui-apply-1',
    arguments: { proposal_id: 'mprop-1' },
  }, {
    confirmed: true,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    },
  });
  assert.equal(request.url, '/api/minato/operations/v1/invoke');
  assert.deepEqual(JSON.parse(request.options.body), {
    invocation_id: 'ui-apply-1',
    operation_id: 'minato.surface_proposal.apply',
    input: { proposal_id: 'mprop-1' },
    confirmed: true,
  });
  assert.equal(result.ok, true);
});

test('Minato Surface setup validates Instance-owned bindings and every Canvas candidate', async () => {
  const requests = [];
  const candidates = Array.from({ length: 512 }, (_, index) => ({
    target_ref: { system: 'canvas', kind: 'canvas', id: `canvas-${index}`, revision: '4' },
    title: `Workflow ${index}`, revision: 4, node_count: 8,
  }));
  const setup = await loadMinatoSurfaceSetup('Research & Safety', {
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          schema: 'hashi_minato_surface_setup/v1',
          instance: {
            schema: MINATO_SURFACE_INSTANCE_CONTRACT,
            instance_id: 'minato:project:abc', project: 'Research & Safety', revision: 2,
            bindings: [{
              schema: MINATO_SURFACE_BINDING_CONTRACT,
              slot_id: 'primary_workflow',
              target_ref: { system: 'canvas', kind: 'canvas', id: 'canvas-1' },
            }],
          },
          binding_slots: [{
            id: 'primary_workflow', required: false,
            accepts: [{ system: 'canvas', kind: 'canvas' }],
          }],
          candidates,
        }),
      };
    },
  });
  assert.equal(requests[0].url, '/api/minato/portability/v1/setup?project=Research+%26+Safety');
  assert.equal(setup.instance.bindings[0].target_ref.id, 'canvas-1');
  assert.equal(setup.candidates.length, candidates.length, 'no client-side candidate cap');
  assert.equal(setup.candidates.at(-1).target_ref.id, 'canvas-511');
  assert.equal(setup.candidates[0].node_count, 8);
});

test('Minato Surface export and import remain separate and import only creates a proposal', async () => {
  const requests = [];
  const portablePackage = validPortablePackage();
  const exported = await exportMinatoSurfacePackage('HASHI', {
    includeBindingHints: true,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true, status: 200,
        json: async () => ({ ok: true, filename: 'operator.hashisurface', package: portablePackage }),
      };
    },
  });
  assert.equal(requests[0].url, '/api/minato/portability/v1/export?project=HASHI&include_binding_hints=1');
  assert.equal(exported.package.schema, MINATO_SURFACE_PACKAGE_CONTRACT);

  const imported = await importMinatoSurfacePackage(exported.package, 'Destination', {
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true, status: 201,
        json: async () => ({
          ok: true,
          proposal: { proposal_id: 'mprop-1', status: 'pending' },
          preview: { package_sha256: 'a'.repeat(64) },
        }),
      };
    },
  });
  assert.equal(requests[1].url, '/api/minato/portability/v1/imports');
  assert.equal(requests[1].options.method, 'POST');
  assert.equal(JSON.parse(requests[1].options.body).project, 'Destination');
  assert.equal(imported.proposal.status, 'pending');
});

test('Minato API exposes stable codes without internal response content', async () => {
  await assert.rejects(
    loadMinatoSurface('', {
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        json: async () => ({
          error: { code: 'MINATO_SURFACE_UNAVAILABLE', detail: 'private path' },
        }),
      }),
    }),
    (error) => error instanceof MinatoApiError
      && error.code === 'MINATO_SURFACE_UNAVAILABLE'
      && !error.message.includes('private path'),
  );

  await assert.rejects(
    loadMinatoSurface('', {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ invalid: true }) }),
    }),
    (error) => error.code === 'MINATO_SURFACE_RESPONSE_INVALID',
  );
});

test('Minato reads an exact workflow run and its independently addressed artefacts', async () => {
  const runId = 'wr-00000000-0000-4000-8000-000000000000';
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/artifacts')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, artifacts: [{ key: 'register', sha256: 'b'.repeat(64) }] }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, run_id: runId, package_sha256: 'a'.repeat(64) }),
    };
  };

  const run = await loadMinatoWorkflowRun(runId, { fetchImpl });
  const artifacts = await loadMinatoWorkflowArtifacts(runId, { fetchImpl });
  assert.equal(run.run_id, runId);
  assert.equal(artifacts[0].key, 'register');
  assert.deepEqual(requests.map((request) => request.url), [
    `/api/workflow-runs/${runId}`,
    `/api/workflow-runs/${runId}/artifacts`,
  ]);
  assert.ok(requests.every((request) => request.options.method === 'GET'));
});

test('Minato workflow inspection rejects untrusted identities and malformed resources', async () => {
  await assert.rejects(
    loadMinatoWorkflowRun('../private'),
    (error) => error instanceof MinatoApiError
      && error.code === 'MINATO_WORKFLOW_RUN_ID_INVALID',
  );
  await assert.rejects(
    loadMinatoWorkflowArtifacts('wr-00000000-0000-4000-8000-000000000000', {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    }),
    (error) => error instanceof MinatoApiError
      && error.code === 'MINATO_WORKFLOW_ARTIFACTS_RESPONSE_INVALID',
  );
});
