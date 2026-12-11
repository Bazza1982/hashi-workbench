import { normalizeMinatoSurfaceManifestV2 } from '../../../shared/minato_surface_v2_contract.js';
import { normalizeMinatoSurfaceManifestV3 } from '../../../shared/minato_surface_v3_contract.js';
import { createBrowserCorrelationId } from '../../browserId.js';
import {
  MINATO_SURFACE_PACKAGE_CONTRACT,
  normalizeMinatoBindingSlot,
  normalizeMinatoBindingTarget,
  normalizeMinatoSurfaceInstance,
  normalizeMinatoSurfacePackage,
} from '../../../shared/minato_surface_package_contract.js';

export class MinatoApiError extends Error {
  constructor(code, status = 0) {
    super(code);
    this.name = 'MinatoApiError';
    this.code = code;
    this.status = status;
  }
}

export async function loadMinatoSurface(project = '', {
  signal,
  scope = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const query = new URLSearchParams();
  if (project) query.set('project', project);
  // The console reads the whole workspace on purpose; see useMinatoSurface.
  if (scope === 'workspace') query.set('scope', 'workspace');
  const suffix = query.size ? `?${query}` : '';
  let response = await fetchImpl(`/api/minato/surface/v3${suffix}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });
  let normalizer = normalizeMinatoSurfaceManifestV3;
  if ([404, 501].includes(response.status)) {
    response = await fetchImpl(`/api/minato/surface/v2${suffix}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });
    normalizer = normalizeMinatoSurfaceManifestV2;
  }
  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    try {
      const payload = await response.json();
      code = String(payload?.error?.code || code).slice(0, 120);
    } catch {}
    throw new MinatoApiError(code, response.status);
  }
  try {
    return normalizer(await response.json());
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new MinatoApiError('MINATO_SURFACE_RESPONSE_INVALID', response.status);
  }
}

export async function invokeMinatoOperation(action, {
  confirmed = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const operationId = String(action?.operation_id || '');
  if (!operationId || action?.kind !== 'invoke_operation') {
    throw new MinatoApiError('MINATO_OPERATION_ACTION_INVALID');
  }
  const invocationId = String(
    action?.invocation_id
    || createBrowserCorrelationId('ui'),
  ).slice(0, 160);
  const response = await fetchImpl('/api/minato/operations/v1/invoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      invocation_id: invocationId,
      operation_id: operationId,
      input: action.arguments || {},
      confirmed,
    }),
  });
  let payload = null;
  try { payload = await response.json(); } catch {}
  if (!response.ok || payload?.ok !== true) {
    throw new MinatoApiError(
      String(payload?.error_code || `HTTP_${response.status}`).slice(0, 120),
      response.status,
    );
  }
  return payload;
}

function boundedProjectQuery(project) {
  const value = String(project || '').trim();
  if (value.length > 240) throw new MinatoApiError('MINATO_PROJECT_INVALID');
  const query = new URLSearchParams();
  if (value) query.set('project', value);
  return query;
}

async function minatoJsonResponse(response) {
  let payload = null;
  try { payload = await response.json(); } catch {}
  if (!response.ok || payload?.ok !== true) {
    throw new MinatoApiError(
      String(payload?.error_code || `HTTP_${response.status}`).slice(0, 120),
      response.status,
    );
  }
  return payload;
}

function normalizeSetupCandidate(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MinatoApiError('MINATO_SURFACE_SETUP_RESPONSE_INVALID');
  }
  const revision = Number(value.revision);
  const nodeCount = Number(value.node_count);
  if (!Number.isSafeInteger(revision) || revision < 0
    || !Number.isSafeInteger(nodeCount) || nodeCount < 0) {
    throw new MinatoApiError('MINATO_SURFACE_SETUP_RESPONSE_INVALID');
  }
  try {
    return Object.freeze({
      target_ref: normalizeMinatoBindingTarget(value.target_ref, `${field}.target_ref`),
      title: String(value.title || '').trim().slice(0, 240),
      revision,
      node_count: nodeCount,
      recovered: value.recovered === true,
      source_state: value.source_state === 'degraded' ? 'degraded' : 'available',
      ...(value.source_ref ? {
        source_ref: normalizeMinatoBindingTarget(value.source_ref, `${field}.source_ref`),
      } : {}),
    });
  } catch {
    throw new MinatoApiError('MINATO_SURFACE_SETUP_RESPONSE_INVALID');
  }
}

export async function loadMinatoSurfaceSetup(project = '', {
  signal,
  fetchImpl = globalThis.fetch,
} = {}) {
  const query = boundedProjectQuery(project);
  const suffix = query.size ? `?${query}` : '';
  const payload = await minatoJsonResponse(await fetchImpl(
    `/api/minato/portability/v1/setup${suffix}`,
    { method: 'GET', headers: { Accept: 'application/json' }, signal },
  ));
  try {
    if (payload.schema !== 'hashi_minato_surface_setup/v1'
      || !Array.isArray(payload.binding_slots) || payload.binding_slots.length > 64
      || !Array.isArray(payload.candidates)) {
      throw new Error('invalid setup');
    }
    return Object.freeze({
      schema: payload.schema,
      instance: normalizeMinatoSurfaceInstance(payload.instance),
      binding_slots: Object.freeze(payload.binding_slots.map((slot, index) => (
        normalizeMinatoBindingSlot(slot, `setup.binding_slots[${index}]`)
      ))),
      candidates: Object.freeze(payload.candidates.map((candidate, index) => (
        normalizeSetupCandidate(candidate, `setup.candidates[${index}]`)
      ))),
    });
  } catch (error) {
    if (error instanceof MinatoApiError) throw error;
    throw new MinatoApiError('MINATO_SURFACE_SETUP_RESPONSE_INVALID');
  }
}

export async function exportMinatoSurfacePackage(project = '', {
  includeBindingHints = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const query = boundedProjectQuery(project);
  if (includeBindingHints) query.set('include_binding_hints', '1');
  const suffix = query.size ? `?${query}` : '';
  const payload = await minatoJsonResponse(await fetchImpl(
    `/api/minato/portability/v1/export${suffix}`,
    { method: 'GET', headers: { Accept: 'application/json' } },
  ));
  try {
    const filename = String(payload.filename || '').trim();
    if (!filename.endsWith('.hashisurface') || filename.length > 180) throw new Error('invalid filename');
    const portablePackage = normalizeMinatoSurfacePackage(payload.package);
    if (portablePackage.schema !== MINATO_SURFACE_PACKAGE_CONTRACT) throw new Error('invalid package');
    return Object.freeze({ filename, package: portablePackage });
  } catch {
    throw new MinatoApiError('MINATO_SURFACE_EXPORT_RESPONSE_INVALID');
  }
}

export async function importMinatoSurfacePackage(portablePackage, project = '', {
  fetchImpl = globalThis.fetch,
} = {}) {
  const projectValue = String(project || '').trim();
  if (projectValue.length > 240) throw new MinatoApiError('MINATO_PROJECT_INVALID');
  let normalized;
  try {
    normalized = normalizeMinatoSurfacePackage(portablePackage);
  } catch {
    throw new MinatoApiError('MINATO_SURFACE_PACKAGE_INVALID');
  }
  const payload = await minatoJsonResponse(await fetchImpl('/api/minato/portability/v1/imports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ project: projectValue, package: normalized }),
  }));
  if (!payload.proposal?.proposal_id || !payload.preview?.package_sha256) {
    throw new MinatoApiError('MINATO_SURFACE_IMPORT_RESPONSE_INVALID');
  }
  return Object.freeze({ proposal: payload.proposal, preview: payload.preview });
}

export function downloadMinatoSurfacePackage(filename, portablePackage) {
  try {
    const normalized = normalizeMinatoSurfacePackage(portablePackage);
    const blob = new Blob([`${JSON.stringify(normalized, null, 2)}\n`], {
      type: 'application/vnd.hashi.surface+json',
    });
    const url = URL.createObjectURL(blob);
    try {
      const anchor = globalThis.document.createElement('a');
      anchor.href = url;
      anchor.download = String(filename || 'minato-surface.hashisurface').slice(0, 180);
      anchor.rel = 'noopener';
      globalThis.document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    if (error instanceof MinatoApiError) throw error;
    throw new MinatoApiError('MINATO_SURFACE_DOWNLOAD_FAILED');
  }
}

function workflowRunId(value) {
  const runId = String(value || '').trim();
  if (!/^wr-[a-f0-9-]{36}$/.test(runId)) {
    throw new MinatoApiError('MINATO_WORKFLOW_RUN_ID_INVALID');
  }
  return runId;
}

async function loadWorkflowRunResource(runId, suffix, {
  signal,
  fetchImpl = globalThis.fetch,
} = {}) {
  const identity = workflowRunId(runId);
  const response = await fetchImpl(
    `/api/workflow-runs/${encodeURIComponent(identity)}${suffix}`,
    { method: 'GET', headers: { Accept: 'application/json' }, signal },
  );
  let payload = null;
  try { payload = await response.json(); } catch {}
  if (!response.ok || payload?.ok !== true) {
    throw new MinatoApiError(
      String(payload?.error_code || `HTTP_${response.status}`).slice(0, 120),
      response.status,
    );
  }
  return payload;
}

export async function loadMinatoWorkflowRun(runId, options = {}) {
  const payload = await loadWorkflowRunResource(runId, '', options);
  if (payload.run_id !== String(runId || '').trim() || !payload.package_sha256) {
    throw new MinatoApiError('MINATO_WORKFLOW_RUN_RESPONSE_INVALID');
  }
  return payload;
}

export async function loadMinatoWorkflowArtifacts(runId, options = {}) {
  const payload = await loadWorkflowRunResource(runId, '/artifacts', options);
  if (!Array.isArray(payload.artifacts)) {
    throw new MinatoApiError('MINATO_WORKFLOW_ARTIFACTS_RESPONSE_INVALID');
  }
  return payload.artifacts;
}
