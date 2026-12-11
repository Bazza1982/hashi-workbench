import {
  CANVAS_DEFAULT_ID,
  canvasMessageReference,
  nextCanvasPosition,
  readStoredActiveCanvasId,
} from './canvasPolicy.js';
import { createBrowserUuid } from '../../browserId.js';

const canvasMutationQueues = new Map();

export function queueCanvasMutation(canvasId, operation) {
  const previous = canvasMutationQueues.get(canvasId) || Promise.resolve();
  const result = previous.then(operation, operation);
  const settled = result.catch(() => undefined);
  canvasMutationQueues.set(canvasId, settled);
  settled.then(() => {
    if (canvasMutationQueues.get(canvasId) === settled) canvasMutationQueues.delete(canvasId);
  });
  return result;
}

export async function waitForCanvasMutations(canvasId) {
  await (canvasMutationQueues.get(canvasId) || Promise.resolve());
}

function requestId(prefix = 'canvas') {
  return `${prefix}-${createBrowserUuid()}`;
}

async function readResponse(response) {
  let body = {};
  try {
    body = await response.json();
  } catch {
    body = { error: `HTTP ${response.status}` };
  }
  if (!response.ok) {
    let code = body.error_code || 'canvas_request_failed';
    // Map bare HTTP failures when the server body is empty or legacy.
    if (!body.error_code) {
      if (response.status === 404) code = 'canvas_export_unavailable';
      else if (response.status === 403) code = 'canvas_origin_denied';
      else if (response.status === 413) code = 'canvas_limit_exceeded';
      else if (response.status >= 500) code = 'canvas_internal_error';
    }
    const error = new Error(body.error || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = code;
    error.body = body;
    throw error;
  }
  return body;
}

export async function loadCanvas(canvasId = CANVAS_DEFAULT_ID) {
  return readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}`, {
    cache: 'no-store',
  }));
}

export async function loadRecentCanvasSelection() {
  const response = await fetch('/api/canvases/selection/recent', { cache: 'no-store' });
  return (await readResponse(response)).canvas_id;
}

const selectionQueue = Symbol('Canvas selection');

export function rememberCanvasSelection(canvasId) {
  return queueCanvasMutation(selectionQueue, async () => {
    const response = await fetch('/api/canvases/selection/recent', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canvas_id: canvasId }),
    });
    return readResponse(response);
  });
}

export async function listCanvases() {
  return readResponse(await fetch('/api/canvases', { cache: 'no-store' }));
}

export async function createCanvas({ title = 'Canvas' } = {}) {
  return readResponse(await fetch('/api/canvases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  }));
}

export async function listCanvasTemplates() {
  return readResponse(await fetch('/api/canvases/templates', { cache: 'no-store' }));
}

export async function createCanvasFromTemplate({ templateId, title } = {}) {
  return readResponse(await fetch('/api/canvases/from-template', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      template_id: templateId,
      title,
    }),
  }));
}

export async function packageCanvasBluebox({
  canvasId,
  groupId,
  name,
  purpose = '',
  inputHint = '',
  outputHint = '',
  note = '',
} = {}) {
  return readResponse(await fetch('/api/canvas-blueboxes/package', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operation_id: requestId('canvas-bluebox-package'),
      canvas_id: canvasId,
      scope: groupId ? 'group' : 'whole',
      ...(groupId ? { group_id: groupId } : {}),
      name,
      purpose,
      input_hint: inputHint,
      output_hint: outputHint,
      note,
    }),
  }));
}

export async function saveCanvasBlueboxVersion(blueboxRef, {
  name,
  purpose = '',
  inputHint = '',
  outputHint = '',
  note = '',
} = {}) {
  return readResponse(await fetch(
    `/api/canvas-blueboxes/${encodeURIComponent(blueboxRef)}/versions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation_id: requestId('canvas-bluebox-version'),
        name,
        purpose,
        input_hint: inputHint,
        output_hint: outputHint,
        note,
      }),
    },
  ));
}

export async function exportCanvasBluebox(blueboxRef, {
  format = 'public_json',
  localeHint,
  recoveryKey,
  recoveryHint,
} = {}) {
  return readResponse(await fetch(
    `/api/canvas-blueboxes/${encodeURIComponent(blueboxRef)}/export`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format,
        locale_hint: localeHint,
        recovery_key: recoveryKey,
        recovery_hint: recoveryHint,
      }),
    },
  ));
}

export async function previewCanvasBluebox(portable, { recoveryKey } = {}) {
  return readResponse(await fetch('/api/canvas-blueboxes/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      portable,
      recovery_key: recoveryKey,
      preview: true,
      mode: 'preview',
    }),
  }));
}

export async function importCanvasBluebox(portable, {
  mode,
  operationId = requestId('canvas-bluebox-import'),
  targetCanvasId,
  expectedRevision,
  title,
  recoveryKey,
} = {}) {
  return readResponse(await fetch('/api/canvas-blueboxes/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      portable,
      recovery_key: recoveryKey,
      operation_id: operationId,
      mode,
      target_canvas_id: targetCanvasId,
      expected_revision: expectedRevision,
      title,
    }),
  }));
}

export async function listCanvasAgentProposals(canvasId) {
  return readResponse(await fetch(
    `/api/canvas-agent/proposals/canvas/${encodeURIComponent(canvasId)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  ));
}

export async function loadCanvasAgentProposal(proposalId) {
  return readResponse(await fetch(
    `/api/canvas-agent/proposals/${encodeURIComponent(proposalId)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  ));
}

export async function applyCanvasAgentProposal(proposalId, {
  expectedRevision,
  idempotencyKey = requestId('canvas-proposal-apply'),
  confirmed = false,
} = {}) {
  return readResponse(await fetch(
    `/api/canvas-agent/proposals/${encodeURIComponent(proposalId)}/apply`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expected_revision: expectedRevision,
        idempotency_key: idempotencyKey,
        confirmed,
      }),
    },
  ));
}

export async function rebaseCanvasAgentProposal(proposalId, {
  compatibilityMode = false,
} = {}) {
  return readResponse(await fetch(
    `/api/canvas-agent/proposals/${encodeURIComponent(proposalId)}/rebase`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ compatibility_mode: compatibilityMode }),
    },
  ));
}

export async function discardCanvasAgentProposal(proposalId) {
  return readResponse(await fetch(
    `/api/canvas-agent/proposals/${encodeURIComponent(proposalId)}/discard`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    },
  ));
}

export async function listCanvasAgentGrants(canvasId) {
  const query = new URLSearchParams({ canvas_id: canvasId });
  return readResponse(await fetch(`/api/canvas-agent/grants?${query}`, {
    cache: 'no-store',
    credentials: 'same-origin',
  }));
}

export async function issueCanvasAgentGrant({
  canvasId,
  principalId,
  scope,
  operations,
  expiresAt,
}) {
  return readResponse(await fetch('/api/canvas-agent/grants', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      principal_type: 'agent',
      principal_id: principalId,
      canvas_id: canvasId,
      scope,
      operations,
      expires_at: expiresAt,
    }),
  }));
}

export async function revokeCanvasAgentGrant(grantId) {
  return readResponse(await fetch(
    `/api/canvas-agent/grants/${encodeURIComponent(grantId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
    },
  ));
}

export async function loadCanvasSourceStatus(canvasId) {
  return readResponse(await fetch(
    `/api/canvas-agent/sources/${encodeURIComponent(canvasId)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  ));
}

export async function checkCanvasSourceStatus(canvasId) {
  return readResponse(await fetch(
    `/api/canvas-agent/sources/${encodeURIComponent(canvasId)}/check`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    },
  ));
}

export async function detachCanvasSource(canvasId) {
  return readResponse(await fetch(
    `/api/canvas-agent/sources/${encodeURIComponent(canvasId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
    },
  ));
}

export async function saveCanvasCopy(canvasId, document, title) {
  return readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/copies`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ document, title }),
  }));
}

export async function convertCanvasPackage(canvasId, {
  target = 'generic',
  scope = 'whole',
  operatorNote = '',
  includePortable = true,
  localeHint,
  items,
  nodeIds,
} = {}) {
  return readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      target,
      scope: scope === 'selection' ? 'selection' : 'whole',
      operator_note: operatorNote,
      include_portable: includePortable,
      locale_hint: localeHint,
      items,
      node_ids: nodeIds,
    }),
  }));
}

export async function compileCanvasWorkflow(canvasId, expectedRevision) {
  return readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/compile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expected_revision: expectedRevision }),
  }));
}

export async function submitCanvasWorkflowRun({
  submissionId,
  packageSha256,
  mode = 'deterministic',
  confirmed = false,
  invocationScope = null,
  canvasId = null,
}) {
  return readResponse(await fetch('/api/workflow-runs', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(invocationScope ? {
        'X-Workbench-Connection-Id': invocationScope.connection_id,
        'X-Workbench-Connection-Scope': invocationScope.endpoint_fingerprint,
      } : {}),
    },
    body: JSON.stringify({
      submission_id: submissionId,
      package_sha256: packageSha256,
      mode,
      confirmed,
      ...(canvasId ? { canvas_id: canvasId } : {}),
      ...(invocationScope ? { invocation_scope: invocationScope } : {}),
    }),
  }));
}

export async function loadCanvasWorkflowRun(runId) {
  return readResponse(await fetch(`/api/workflow-runs/${encodeURIComponent(runId)}`));
}

export async function listCanvasWorkflowRuns(canvasId = null, limit = 100) {
  const query = new URLSearchParams({ limit: String(limit) });
  // F48: filter by Canvas on the server instead of scanning the global newest
  // runs client-side, so an older run still restores for its own Canvas.
  if (canvasId) query.set('canvas_id', canvasId);
  return readResponse(await fetch(`/api/workflow-runs?${query}`));
}

export async function loadCanvasWorkflowArtifacts(runId) {
  return readResponse(await fetch(`/api/workflow-runs/${encodeURIComponent(runId)}/artifacts`));
}

export async function controlCanvasWorkflowRun(runId, action, reason = '') {
  return readResponse(await fetch(
    `/api/workflow-runs/${encodeURIComponent(runId)}/${encodeURIComponent(action)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    },
  ));
}

export async function decideCanvasWorkflowApproval(runId, approvalId, outcome) {
  return readResponse(await fetch(
    `/api/workflow-runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}/${encodeURIComponent(outcome)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
  ));
}

export async function exportCanvasWorkflowPackage(packageSha256) {
  return readResponse(await fetch(
    `/api/workflow-packages/${encodeURIComponent(packageSha256)}/export`,
  ));
}

export async function importCanvasWorkflowPackage(workflowPackage) {
  return readResponse(await fetch('/api/workflow-packages/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ package: workflowPackage }),
  }));
}

export async function exportCanvasPortable(canvasId, {
  format = 'public_json',
  localeHint,
  recoveryKey,
  recoveryHint,
} = {}) {
  let response;
  try {
    response = await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format,
        locale_hint: localeHint,
        recovery_key: recoveryKey,
        recovery_hint: recoveryHint,
      }),
    });
  } catch (error) {
    const wrapped = new Error(error?.message || 'Network request failed');
    wrapped.code = 'canvas_network_failed';
    wrapped.status = 0;
    wrapped.cause = error;
    throw wrapped;
  }
  return readResponse(response);
}

export async function previewCanvasPortable(portable, { title, recoveryKey } = {}) {
  return readResponse(await fetch('/api/canvases/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      portable,
      title,
      recovery_key: recoveryKey,
      preview: true,
      mode: 'preview',
    }),
  }));
}

export async function importCanvasPortable(portable, {
  title,
  mode = 'create',
  targetCanvasId,
  expectedRevision,
  recoveryKey,
} = {}) {
  return readResponse(await fetch('/api/canvases/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      portable,
      title,
      mode,
      target_canvas_id: targetCanvasId,
      expected_revision: expectedRevision,
      recovery_key: recoveryKey,
    }),
  }));
}

export async function getEnterpriseStatus() {
  return readResponse(await fetch('/api/canvases/enterprise', { cache: 'no-store' }));
}

export async function enrollEnterprise({
  orgId,
  enterpriseSecret,
  adminLabel,
} = {}) {
  return readResponse(await fetch('/api/canvases/enterprise/enroll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      org_id: orgId,
      enterprise_secret: enterpriseSecret,
      admin_label: adminLabel,
    }),
  }));
}

export async function unenrollEnterprise({ confirm = true } = {}) {
  return readResponse(await fetch('/api/canvases/enterprise/unenroll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm }),
  }));
}

export async function rewrapProtectedCanvasClient(protectedContainer, {
  action,
  recoveryKey,
  adminApproval,
} = {}) {
  return readResponse(await fetch('/api/canvases/protected/rewrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protected: protectedContainer,
      action,
      recovery_key: recoveryKey,
      admin_approval: adminApproval,
    }),
  }));
}

export function downloadPortableText(filename, text, contentType = 'application/json') {
  try {
    if (typeof text !== 'string' || !text) {
      const error = new Error('Export payload was empty.');
      error.code = 'canvas_download_failed';
      throw error;
    }
    const blob = new Blob([text], { type: contentType || 'application/json' });
    const url = URL.createObjectURL(blob);
    try {
      const anchor = globalThis.document.createElement('a');
      anchor.href = url;
      anchor.download = filename || 'canvas.hashi-canvas.json';
      anchor.rel = 'noopener';
      globalThis.document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    if (error?.code) throw error;
    const wrapped = new Error(error?.message || 'Browser download failed.');
    wrapped.code = 'canvas_download_failed';
    wrapped.cause = error;
    throw wrapped;
  }
}

export async function savePortableText(filename, text, contentType = 'application/json') {
  const nativeSave = globalThis.hashiWorkbench?.saveTextFile;
  if (typeof nativeSave === 'function') {
    const result = await nativeSave({ filename, text, content_type: contentType });
    if (!result?.ok) {
      const error = new Error('Native save failed.');
      error.code = result?.error_code || 'canvas_download_failed';
      throw error;
    }
    return {
      saved: !result.canceled,
      canceled: Boolean(result.canceled),
      native: true,
      filename: result.filename || filename,
    };
  }
  downloadPortableText(filename, text, contentType);
  return { saved: true, canceled: false, native: false, filename };
}

export async function runCanvasCommand(canvasId, expectedRevision, command, id = requestId()) {
  return readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: id,
      expected_revision: expectedRevision,
      command,
    }),
  }));
}

export async function tidyCanvasLayout(
  canvasId,
  expectedRevision,
  selectedNodeIds = null,
  nodeMeasurements = null,
  id = requestId('canvas-tidy'),
) {
  return readResponse(await fetch(
    `/api/canvases/${encodeURIComponent(canvasId)}/layout/tidy`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_id: id,
        expected_revision: expectedRevision,
        ...(Array.isArray(selectedNodeIds) && selectedNodeIds.length
          ? { selected_node_ids: selectedNodeIds }
          : {}),
        ...(Array.isArray(nodeMeasurements) && nodeMeasurements.length
          ? { node_measurements: nodeMeasurements }
          : {}),
      }),
    },
  ));
}

async function stepCanvasHistory(canvasId, direction, expectedRevision) {
  return readResponse(await fetch(
    `/api/canvases/${encodeURIComponent(canvasId)}/history/${direction}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_id: requestId(`canvas-${direction}`),
        expected_revision: expectedRevision,
      }),
    },
  ));
}

export function undoCanvasEdit(canvasId, expectedRevision) {
  return stepCanvasHistory(canvasId, 'undo', expectedRevision);
}

export function redoCanvasEdit(canvasId, expectedRevision) {
  return stepCanvasHistory(canvasId, 'redo', expectedRevision);
}

async function runApprovalRequest(canvasId, nodeId, path, expectedRevision, payload = {}) {
  return readResponse(await fetch(
    `/api/canvases/${encodeURIComponent(canvasId)}/approvals/${encodeURIComponent(nodeId)}${path}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_id: requestId('canvas-approval'),
        expected_revision: expectedRevision,
        ...payload,
      }),
    },
  ));
}

export function requestCanvasApproval(canvasId, nodeId, expectedRevision, request) {
  return runApprovalRequest(canvasId, nodeId, '/request', expectedRevision, request);
}

export function dispatchCanvasApprovalRequester(canvasId, nodeId, expectedRevision) {
  return runApprovalRequest(canvasId, nodeId, '/requester/dispatch', expectedRevision);
}

export function dispatchCanvasApprovalApprover(
  canvasId,
  nodeId,
  slotId,
  expectedRevision,
) {
  return runApprovalRequest(
    canvasId,
    nodeId,
    `/approvers/${encodeURIComponent(slotId)}/dispatch`,
    expectedRevision,
  );
}

export function decideCanvasApproval(canvasId, nodeId, expectedRevision, decision) {
  return runApprovalRequest(canvasId, nodeId, '/decision', expectedRevision, decision);
}

export function resetCanvasApproval(canvasId, nodeId, expectedRevision) {
  return runApprovalRequest(canvasId, nodeId, '/reset', expectedRevision);
}

export function syncCanvasApproval(canvasId, nodeId, expectedRevision) {
  return runApprovalRequest(canvasId, nodeId, '/sync', expectedRevision);
}

export async function sendCanvasSelection({
  agentId,
  canvasId,
  expectedRevision,
  instruction,
  items,
  nodeIds,
  scope = 'selection',
  request_id: existingRequestId,
}) {
  const deliveryRequestId = existingRequestId || requestId('canvas-delivery');
  try {
    const body = await readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_id: deliveryRequestId,
        expected_revision: expectedRevision,
        agent_id: agentId,
        items,
        node_ids: nodeIds,
        instruction,
        scope: scope === 'whole' ? 'whole' : 'selection',
      }),
    }));
    return { ...body, request_id: deliveryRequestId };
  } catch (error) {
    error.request_id = deliveryRequestId;
    throw error;
  }
}

export async function prepareCanvasPolish(canvasId, {
  scope = 'whole',
  instruction = '',
  items,
  nodeIds,
} = {}) {
  return readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/polish/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope: scope === 'selection' ? 'selection' : 'whole',
      instruction,
      items,
      node_ids: nodeIds,
    }),
  }));
}

export async function parseCanvasPolish(canvasId, text) {
  return readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/polish/parse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  }));
}

export async function applyCanvasPolish(canvasId, {
  expectedRevision,
  commands,
  request_id: existingRequestId,
} = {}) {
  const polishRequestId = existingRequestId || requestId('canvas-polish');
  try {
    const body = await readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/polish/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request_id: polishRequestId,
        expected_revision: expectedRevision,
        commands,
      }),
    }));
    return { ...body, request_id: polishRequestId };
  } catch (error) {
    error.request_id = polishRequestId;
    throw error;
  }
}

export async function pinPolishAdvice(canvasId, {
  expectedRevision,
  naturalLanguage,
  summary,
  agentId,
  request_id: existingRequestId,
} = {}) {
  const pinRequestId = existingRequestId || requestId('canvas-polish-pin');
  return readResponse(await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/polish/pin-advice`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: pinRequestId,
      expected_revision: expectedRevision,
      natural_language: naturalLanguage,
      summary,
      agent_id: agentId,
    }),
  }));
}

async function contentHash(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function resolvePinCanvasId(explicitId) {
  const fromArg = String(explicitId || '').trim();
  if (fromArg) return fromArg;
  return readStoredActiveCanvasId() || CANVAS_DEFAULT_ID;
}

async function pinMessage(agent, message, { title, canvasId: explicitCanvasId } = {}) {
  const canvasId = resolvePinCanvasId(explicitCanvasId);
  const messageRef = canvasMessageReference(agent.id, message);
  let loaded = await loadCanvas(canvasId);
  const existing = loaded.document.nodes.find(
    (node) => node.type === 'message' && node.data?.source?.message_ref === messageRef,
  );
  if (existing) return { document: loaded.document, node: existing, idempotent: true, canvasId };

  const node = {
    id: `message-${createBrowserUuid()}`,
    type: 'message',
    position: nextCanvasPosition(loaded.document.nodes.length),
    data: {
      title: title || (message.role === 'user'
        ? 'User'
        : agent.displayName || agent.name || agent.id),
      text: message.content,
      source: {
        agent_id: agent.id,
        role: message.role,
        session_id: message.sessionId || '',
        timestamp: message.timestamp || '',
        message_ref: messageRef,
        content_hash: await contentHash(message.content),
      },
    },
  };

  const command = { type: 'create_node', payload: { node } };
  const pinRequestId = requestId('canvas-pin');
  try {
    const result = await runCanvasCommand(
      canvasId,
      loaded.document.revision,
      command,
      pinRequestId,
    );
    return { ...result, node, canvasId };
  } catch (error) {
    if (error.status !== 409) throw error;
    loaded = await loadCanvas(canvasId);
    const concurrent = loaded.document.nodes.find(
      (candidate) => candidate.type === 'message'
        && candidate.data?.source?.message_ref === messageRef,
    );
    if (concurrent) {
      return { document: loaded.document, node: concurrent, idempotent: true, canvasId };
    }
    const retried = await runCanvasCommand(
      canvasId,
      loaded.document.revision,
      command,
      pinRequestId,
    );
    return { ...retried, node, canvasId };
  }
}

/**
 * Pin a chat message to the active Intent Canvas (last opened), falling back to default.
 * COMPAT_SHIM: canvas-default-pin-export-alias
 * Export name kept for compatibility with App.jsx.
 */
export function pinMessageToDefaultCanvas(agent, message, options = {}) {
  const canvasId = resolvePinCanvasId(options.canvasId);
  return queueCanvasMutation(
    canvasId,
    () => pinMessage(agent, message, { ...options, canvasId }),
  );
}

export function pinMessageToCanvas(canvasId, agent, message, options = {}) {
  return pinMessageToDefaultCanvas(agent, message, { ...options, canvasId });
}

export function pinSharedFileToCanvas(file, explicitCanvasId) {
  const canvasId = resolvePinCanvasId(explicitCanvasId);
  return queueCanvasMutation(canvasId, async () => {
    const loaded = await loadCanvas(canvasId);
    const nodeId = 'shared-file-' + file.file_id;
    const existing = loaded.document.nodes.find(node => node.id === nodeId);
    if (existing) return { canvasId, node:existing, idempotent:true };
    const node = { id:nodeId, type:'note', position:nextCanvasPosition(loaded.document.nodes.length),
      data:{ title:file.name, text:file.name, shared_file_id:file.file_id } };
    const result = await runCanvasCommand(canvasId, loaded.document.revision,
      { type:'create_node', payload:{ node } }, requestId('fileshare-canvas'));
    return { ...result, canvasId, node };
  });
}
