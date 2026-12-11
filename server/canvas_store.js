import crypto from 'node:crypto';
import { FILESHARE_ID } from '../shared/fileshare_contract.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ArtefactPreviewContractError,
  artefactPreviewText,
  normalizeArtefactPreview,
} from '../shared/artefact_preview_contract.js';
import { matchesNamespacedContract } from '../shared/namespaced_contract.js';
import { resetHalNodeBinding } from '../shared/canvas_hal_binding.js';
import {
  APPROVAL_STATUSES,
  ApprovalContractError,
  approvalStatus,
  defaultApprovalPolicy,
  evaluateApproval,
  normalizeApprovalDecision,
  normalizeApprovalDecisions,
  normalizeApprovalPolicy,
  normalizeApprovalRequest,
  resetApprovalRuntimeData,
} from '../shared/canvas_approval_contract.js';
import {
  approvalConfigurationHash,
  approvalDependencyBlockers,
  approvalGateIntentEnvelope,
  approvalProposalHash,
} from './canvas_approval.js';
import {
  clearCanvasHistory,
  emptyCanvasHistory,
  normalizeCanvasHistory,
  publicCanvasHistory,
  recordCanvasHistory,
  stepCanvasHistory,
} from './canvas/canvas_history.js';

export const CANVAS_SCHEMA_VERSION = 3;
export const INTENT_BRIEF_SCHEMA_VERSION = 2;
export const CANVAS_LIMITS = Object.freeze({
  documentBytes: 8 * 1024 * 1024,
  // F99: the whole persisted envelope (document + history + recent requests +
  // deliveries) must stay within the read limit, otherwise a successful write
  // could never be read back.
  envelopeBytes: 16 * 1024 * 1024,
  // F70: a protected container is a Base64 envelope (~4/3 of the plaintext)
  // plus KDF metadata, so the import request cap must not be smaller than a
  // legal maximum document in that form.
  portableImportBytes: Math.ceil((8 * 1024 * 1024) * 4 / 3) + 64 * 1024,
  edges: 2000,
  nodeTextCharacters: 200_000,
  workflowInstructionCharacters: 20_000,
  nodes: 1000,
  recentDeliveries: 128,
  recentRequests: 256,
  intentBriefCharacters: 120_000,
});

const CANVAS_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const NODE_TYPES = new Set([
  'note', 'agent', 'group', 'message', 'result', 'artefact', 'task', 'approval', 'hal',
]);
const EDGE_RELATIONS = new Set(['related', 'derived_from', 'sent_to', 'depends_on']);
const DELIVERY_MODES = new Set(['full', 'summary', 'reference']);
const INTENT_SCOPES = new Set(['selection', 'whole']);
const TASK_STATUSES = new Set(['todo', 'doing', 'done']);
const ARTEFACT_DISPLAY_MODES = new Set(['card', 'preview', 'editor']);
const ARTEFACT_ACCESS = new Set(['read', 'edit']);
const APPROVAL_DISPATCH_STATUSES = new Set(['pending', 'accepted', 'failed', 'unknown']);
const HISTORY_PRESERVING_COMMANDS = new Set(['set_viewport']);
const HISTORY_RESETTING_COMMANDS = new Set([
  'request_approval',
  'record_approval_decision',
  'record_approval_requester_dispatch',
  'finish_approval_requester_dispatch',
  'record_approval_dispatch',
  'finish_approval_dispatch',
  'reset_approval',
]);
const BLUEBOX_INSTANCE_SCHEMA = 'hashi_canvas_bluebox_instance/v1';
const BLUEBOX_ORIGIN_SCHEMA = 'hashi_canvas_bluebox_origin/v1';
const ARTEFACT_CAPABILITIES = new Set([
  'read', 'edit', 'preview', 'branch', 'export', 'select', 'agent-context',
]);
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = path.resolve(SERVER_DIR, '..', 'state', 'workbench');

export class CanvasStoreError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'CanvasStoreError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function asString(value, maximum, field, { allowEmpty = true } = {}) {
  const output = String(value ?? '');
  if (!allowEmpty && !output.trim()) {
    throw new CanvasStoreError('canvas_invalid', `${field} is required`);
  }
  if (output.length > maximum) {
    throw new CanvasStoreError('canvas_limit_exceeded', `${field} is too long`, 413);
  }
  return output;
}

function asRecordId(value, field) {
  const output = asString(value, 160, field, { allowEmpty: false });
  if (!RECORD_ID.test(output)) {
    throw new CanvasStoreError('canvas_invalid', `${field} is invalid`);
  }
  return output;
}

function finiteNumber(value, field, { minimum = -1_000_000, maximum = 1_000_000 } = {}) {
  const output = Number(value);
  if (!Number.isFinite(output) || output < minimum || output > maximum) {
    throw new CanvasStoreError('canvas_invalid', `${field} is invalid`);
  }
  return output;
}

function optionalString(value, maximum, field) {
  return value === undefined || value === null ? undefined : asString(value, maximum, field);
}

function normalizeSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined;
  const output = {};
  for (const [key, maximum] of Object.entries({
    agent_id: 160,
    content_hash: 128,
    message_ref: 200,
    role: 40,
    session_id: 160,
    timestamp: 80,
  })) {
    const value = optionalString(source[key], maximum, `source.${key}`);
    if (value !== undefined) output[key] = value;
  }
  return Object.keys(output).length ? output : undefined;
}

function normalizeStringArray(value, {
  field,
  maximumItems = 32,
  maximumLength = 160,
  allow = null,
} = {}) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new CanvasStoreError('canvas_invalid', `${field} must be an array`);
  }
  const output = [];
  const seen = new Set();
  for (const raw of value.slice(0, maximumItems)) {
    const item = asString(raw, maximumLength, field, { allowEmpty: false });
    if (allow && !allow.has(item)) {
      throw new CanvasStoreError('canvas_invalid', `${field} contains an unsupported value`);
    }
    if (!seen.has(item)) output.push(item);
    seen.add(item);
  }
  return output;
}

function normalizeBlueboxProvenance(value, {
  field,
  schema,
} = {}) {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CanvasStoreError('canvas_invalid', `${field} must be an object`);
  }
  if (!matchesNamespacedContract(value.schema, schema)) {
    throw new CanvasStoreError('canvas_invalid', `${field}.schema is unsupported`);
  }
  const id = asString(value.bluebox_id, 104, `${field}.bluebox_id`, { allowEmpty: false });
  if (!/^bluebox-[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(id)) {
    throw new CanvasStoreError('canvas_invalid', `${field}.bluebox_id is invalid`);
  }
  const version = Math.floor(finiteNumber(value.version, `${field}.version`, {
    minimum: 1,
    maximum: 1000,
  }));
  const reference = asString(value.reference, 240, `${field}.reference`, { allowEmpty: false });
  if (reference !== `bluebox:${id}@${version}`) {
    throw new CanvasStoreError('canvas_invalid', `${field}.reference does not match identity`);
  }
  const semanticHash = asString(
    value.semantic_hash,
    64,
    `${field}.semantic_hash`,
    { allowEmpty: false },
  ).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(semanticHash)) {
    throw new CanvasStoreError('canvas_invalid', `${field}.semantic_hash is invalid`);
  }
  return {
    schema,
    import_id: asRecordId(value.import_id, `${field}.import_id`),
    bluebox_id: id,
    version,
    reference,
    name: asString(value.name || 'Bluebox', 240, `${field}.name`, { allowEmpty: false }),
    purpose: asString(value.purpose || '', 4_000, `${field}.purpose`),
    input_hint: asString(value.input_hint || '', 2_000, `${field}.input_hint`),
    output_hint: asString(value.output_hint || '', 2_000, `${field}.output_hint`),
    semantic_hash: semanticHash,
    imported_at: asString(value.imported_at, 80, `${field}.imported_at`, { allowEmpty: false }),
  };
}

function normalizeArtefactSelection(selection) {
  if (selection === undefined || selection === null) return undefined;
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
    throw new CanvasStoreError('canvas_invalid', 'node.data.selection must be an object');
  }
  const output = {};
  for (const [key, maximum] of Object.entries({
    kind: 40,
    sheet: 160,
    range: 160,
    section_id: 160,
    block_id: 160,
    label: 240,
  })) {
    const value = optionalString(selection[key], maximum, `node.data.selection.${key}`);
    if (value !== undefined) output[key] = value;
  }
  return Object.keys(output).length ? output : undefined;
}

function normalizeNodePreview(preview, data) {
  try {
    return normalizeArtefactPreview(preview, {
      fallbackTitle: data.title,
      revision: data.artefact_revision,
    });
  } catch (error) {
    if (!(error instanceof ArtefactPreviewContractError)) throw error;
    throw new CanvasStoreError(
      error.code === 'artefact_preview_limit_exceeded'
        ? 'canvas_limit_exceeded'
        : 'canvas_invalid',
      error.message,
      error.code === 'artefact_preview_limit_exceeded' ? 413 : 400,
      { preview_field: error.field },
    );
  }
}

function approvalContract(operation) {
  try {
    return operation();
  } catch (error) {
    if (!(error instanceof ApprovalContractError)) throw error;
    throw new CanvasStoreError(
      'canvas_approval_invalid',
      error.message,
      400,
      error.field ? { field: error.field } : {},
    );
  }
}

function normalizeApprovalRequesterDispatch(value) {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CanvasStoreError(
      'canvas_approval_invalid',
      'node.data.approval_requester_dispatch must be an object',
    );
  }
  const configurationHash = asString(
    value.configuration_hash,
    128,
    'node.data.approval_requester_dispatch.configuration_hash',
    { allowEmpty: false },
  );
  if (!/^[a-f0-9]{64}$/i.test(configurationHash)) {
    throw new CanvasStoreError(
      'canvas_approval_invalid',
      'node.data.approval_requester_dispatch.configuration_hash is invalid',
    );
  }
  return {
    configuration_hash: configurationHash.toLowerCase(),
    agent_id: asRecordId(
      value.agent_id,
      'node.data.approval_requester_dispatch.agent_id',
    ),
    dispatched_at: asString(
      value.dispatched_at,
      80,
      'node.data.approval_requester_dispatch.dispatched_at',
      { allowEmpty: false },
    ),
    status: APPROVAL_DISPATCH_STATUSES.has(value.status) ? value.status : 'accepted',
    ...(Number.isSafeInteger(Number(value.upstream_status))
      ? { upstream_status: Number(value.upstream_status) }
      : {}),
  };
}

function normalizeApprovalDispatches(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 64) {
    throw new CanvasStoreError(
      'canvas_approval_invalid',
      'node.data.approval_dispatches must contain at most 64 entries',
    );
  }
  const ids = new Set();
  return value.map((record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new CanvasStoreError(
        'canvas_approval_invalid',
        'node.data.approval_dispatches entries must be objects',
      );
    }
    const dispatchId = asRecordId(
      record.dispatch_id,
      'node.data.approval_dispatches.dispatch_id',
    );
    if (ids.has(dispatchId)) {
      throw new CanvasStoreError(
        'canvas_approval_invalid',
        'node.data.approval_dispatches contains duplicate ids',
      );
    }
    ids.add(dispatchId);
    const proposalHash = asString(
      record.proposal_hash,
      128,
      'node.data.approval_dispatches.proposal_hash',
      { allowEmpty: false },
    );
    if (!/^[a-f0-9]{64}$/i.test(proposalHash)) {
      throw new CanvasStoreError(
        'canvas_approval_invalid',
        'node.data.approval_dispatches.proposal_hash is invalid',
      );
    }
    return {
      dispatch_id: dispatchId,
      request_id: asRecordId(
        record.request_id,
        'node.data.approval_dispatches.request_id',
      ),
      request_revision: Math.floor(finiteNumber(
        record.request_revision,
        'node.data.approval_dispatches.request_revision',
        { minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      )),
      proposal_hash: proposalHash.toLowerCase(),
      approver_slot_id: asRecordId(
        record.approver_slot_id,
        'node.data.approval_dispatches.approver_slot_id',
      ),
      agent_id: asRecordId(
        record.agent_id,
        'node.data.approval_dispatches.agent_id',
      ),
      dispatched_at: asString(
        record.dispatched_at,
        80,
        'node.data.approval_dispatches.dispatched_at',
        { allowEmpty: false },
      ),
      status: APPROVAL_DISPATCH_STATUSES.has(record.status) ? record.status : 'accepted',
      ...(Number.isSafeInteger(Number(record.upstream_status))
        ? { upstream_status: Number(record.upstream_status) }
        : {}),
    };
  });
}

function normalizeApprovalHistory(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 32) {
    throw new CanvasStoreError(
      'canvas_approval_invalid',
      'node.data.approval_history must contain at most 32 cycles',
    );
  }
  return value.map((cycle) => {
    if (!cycle || typeof cycle !== 'object' || Array.isArray(cycle)) {
      throw new CanvasStoreError(
        'canvas_approval_invalid',
        'node.data.approval_history entries must be objects',
      );
    }
    const request = approvalContract(() => normalizeApprovalRequest(cycle.request));
    if (!request) {
      throw new CanvasStoreError(
        'canvas_approval_invalid',
        'node.data.approval_history.request is required',
      );
    }
    const decisions = approvalContract(() => normalizeApprovalDecisions(cycle.decisions));
    if (decisions.some((decision) => (
      decision.request_id !== request.request_id
      || decision.request_revision !== request.revision
      || decision.proposal_hash !== request.proposal_hash
    ))) {
      throw new CanvasStoreError(
        'canvas_approval_invalid',
        'node.data.approval_history decisions do not match their request',
      );
    }
    const finalStatus = asString(
      cycle.final_status,
      40,
      'node.data.approval_history.final_status',
      { allowEmpty: false },
    );
    if (!APPROVAL_STATUSES.includes(finalStatus)) {
      throw new CanvasStoreError(
        'canvas_approval_invalid',
        'node.data.approval_history.final_status is unsupported',
      );
    }
    return {
      request,
      decisions,
      final_status: finalStatus,
      closed_reason: asString(
        cycle.closed_reason || 'reset',
        80,
        'node.data.approval_history.closed_reason',
        { allowEmpty: false },
      ),
      closed_at: asString(
        cycle.closed_at,
        80,
        'node.data.approval_history.closed_at',
        { allowEmpty: false },
      ),
    };
  });
}

function normalizeNodeData(data = {}, nodeType = '') {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new CanvasStoreError('canvas_invalid', 'node data must be an object');
  }
  const output = {};
  for (const [key, maximum] of Object.entries({
    agent_id: 160,
    approval_question: 4_000,
    artefact_type: 80,
    display_name: 200,
    display_mode: 20,
    emoji: 32,
    provider_id: 80,
    preview_text: 2_000,
    status: 80,
    task_status: 80,
    title: 240,
    requester_agent_id: 160,
  })) {
    const value = optionalString(data[key], maximum, `node.data.${key}`);
    if (value !== undefined) output[key] = value;
  }
  if (data.shared_file_id !== undefined) {
    if (!FILESHARE_ID.test(String(data.shared_file_id))) throw new CanvasStoreError('canvas_invalid', 'Invalid shared file reference');
    output.shared_file_id = data.shared_file_id;
  }
  if (data.artefact_id !== undefined && data.artefact_id !== null) {
    const artefactId = asString(data.artefact_id, 160, 'node.data.artefact_id');
    output.artefact_id = artefactId ? asRecordId(artefactId, 'node.data.artefact_id') : '';
  }
  if (data.artefact_revision !== undefined && data.artefact_revision !== null) {
    output.artefact_revision = Math.max(0, Math.floor(finiteNumber(
      data.artefact_revision,
      'node.data.artefact_revision',
      { minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    )));
  }
  if (data.preview !== undefined && data.preview !== null) {
    output.preview = normalizeNodePreview(data.preview, output);
  }
  if (data.display_mode !== undefined && !ARTEFACT_DISPLAY_MODES.has(output.display_mode)) {
    throw new CanvasStoreError('canvas_invalid', 'node.data.display_mode is invalid');
  }
  if (data.access !== undefined && data.access !== null) {
    const access = asString(data.access, 20, 'node.data.access', { allowEmpty: false });
    if (!ARTEFACT_ACCESS.has(access)) {
      throw new CanvasStoreError('canvas_invalid', 'node.data.access is invalid');
    }
    output.access = access;
  }
  const capabilities = normalizeStringArray(data.capabilities, {
    field: 'node.data.capabilities',
    maximumItems: ARTEFACT_CAPABILITIES.size,
    maximumLength: 40,
    allow: ARTEFACT_CAPABILITIES,
  });
  if (capabilities) output.capabilities = capabilities;
  const sourceArtefactIds = normalizeStringArray(data.source_artefact_ids, {
    field: 'node.data.source_artefact_ids',
    maximumItems: 32,
  });
  if (sourceArtefactIds) {
    output.source_artefact_ids = sourceArtefactIds.map((id) => asRecordId(
      id,
      'node.data.source_artefact_ids',
    ));
  }
  const selection = normalizeArtefactSelection(data.selection);
  if (selection) output.selection = selection;
  const text = optionalString(
    data.text,
    CANVAS_LIMITS.nodeTextCharacters,
    'node.data.text',
  );
  if (text !== undefined) output.text = text;
  const customInstructions = optionalString(
    data.custom_instructions,
    CANVAS_LIMITS.workflowInstructionCharacters,
    'node.data.custom_instructions',
  );
  if (customInstructions !== undefined) output.custom_instructions = customInstructions;
  if (data.online !== undefined) output.online = Boolean(data.online);
  if (data.collapsed !== undefined) output.collapsed = Boolean(data.collapsed);
  if (data.resource_missing !== undefined) output.resource_missing = Boolean(data.resource_missing);
  if (nodeType === 'group') {
    for (const field of ['layout_width', 'layout_height']) {
      if (data[field] === undefined || data[field] === null) continue;
      output[field] = Math.round(finiteNumber(
        data[field],
        `node.data.${field}`,
        { minimum: 1, maximum: 1_000_000 },
      ));
    }
    const blueboxInstance = normalizeBlueboxProvenance(data.bluebox_instance, {
      field: 'node.data.bluebox_instance',
      schema: BLUEBOX_INSTANCE_SCHEMA,
    });
    if (blueboxInstance) output.bluebox_instance = blueboxInstance;
  }
  const source = normalizeSource(data.source);
  if (source) output.source = source;
  if (nodeType === 'hal') {
    // HAL node association with the HASHI-side rule (never an execution
    // engine: Workbench only stores the rule identity and script).
    if (data.hal_rule_id !== undefined && data.hal_rule_id !== null) {
      output.hal_rule_id = asRecordId(asString(data.hal_rule_id, 160, 'node.data.hal_rule_id'), 'node.data.hal_rule_id');
    }
    if (data.hal_revision !== undefined && data.hal_revision !== null) {
      output.hal_revision = Math.max(1, Math.floor(finiteNumber(
        data.hal_revision,
        'node.data.hal_revision',
        { minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      )));
    }
    // Target HASHI instance identity: operations must verify the active
    // connection matches, so switching HASHI never mis-saves/mis-runs the rule.
    if (data.hal_instance_id !== undefined && data.hal_instance_id !== null) {
      output.hal_instance_id = asString(data.hal_instance_id, 160, 'node.data.hal_instance_id');
    }
    // The exact script HASHI confirmed for this node. Comparing the Canvas copy
    // against it separates a local edit from a stale copy after a HAL-side save,
    // so an unedited board can never overwrite the newer rule.
    if (data.hal_saved_text !== undefined && data.hal_saved_text !== null) {
      output.hal_saved_text = optionalString(
        data.hal_saved_text,
        CANVAS_LIMITS.nodeTextCharacters,
        'node.data.hal_saved_text',
      );
    }
    // Idempotent migration bookkeeping: hea rule id -> hal rule id. Retrying a
    // migration reuses the existing HAL draft instead of creating a duplicate.
    if (data.hal_migrated_hea !== undefined && data.hal_migrated_hea !== null) {
      const migrated = {};
      if (data.hal_migrated_hea && typeof data.hal_migrated_hea === 'object' && !Array.isArray(data.hal_migrated_hea)) {
        for (const [heaId, halId] of Object.entries(data.hal_migrated_hea)) {
          if (!heaId || !halId) continue;
          const key = asString(heaId, 160, 'node.data.hal_migrated_hea.key');
          const value = asString(halId, 160, 'node.data.hal_migrated_hea.value');
          if (key && value) migrated[key] = value;
        }
      }
      output.hal_migrated_hea = migrated;
    }
  }
  if (nodeType === 'approval') {
    output.approval_policy = approvalContract(() => normalizeApprovalPolicy(
      data.approval_policy || defaultApprovalPolicy(),
    ));
    const approvalRequest = approvalContract(() => normalizeApprovalRequest(
      data.approval_request,
    ));
    if (approvalRequest) output.approval_request = approvalRequest;
    output.approval_decisions = approvalContract(() => normalizeApprovalDecisions(
      data.approval_decisions,
    ));
    const requesterDispatch = normalizeApprovalRequesterDispatch(
      data.approval_requester_dispatch,
    );
    if (requesterDispatch) output.approval_requester_dispatch = requesterDispatch;
    output.approval_dispatches = normalizeApprovalDispatches(data.approval_dispatches);
    output.approval_history = normalizeApprovalHistory(data.approval_history);
    output.approval_status = approvalStatus(output);
  }
  return output;
}

export function normalizeCanvasNode(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    throw new CanvasStoreError('canvas_invalid', 'node must be an object');
  }
  const type = asString(node.type, 40, 'node.type', { allowEmpty: false });
  if (!NODE_TYPES.has(type)) {
    throw new CanvasStoreError('canvas_invalid', `unsupported node type: ${type}`);
  }
  const position = node.position || {};
  const output = {
    id: asRecordId(node.id, 'node.id'),
    type,
    position: {
      x: finiteNumber(position.x, 'node.position.x'),
      y: finiteNumber(position.y, 'node.position.y'),
    },
    data: normalizeNodeData(node.data, type),
  };
  if (type === 'task') {
    const taskStatus = output.data.task_status || 'todo';
    if (!TASK_STATUSES.has(taskStatus)) {
      throw new CanvasStoreError('canvas_invalid', 'node.data.task_status is invalid');
    }
    output.data.task_status = taskStatus;
  }
  if (node.parentId !== undefined && node.parentId !== null) {
    output.parentId = asRecordId(node.parentId, 'node.parentId');
  }
  return output;
}

export function normalizeCanvasEdge(edge) {
  if (!edge || typeof edge !== 'object' || Array.isArray(edge)) {
    throw new CanvasStoreError('canvas_invalid', 'edge must be an object');
  }
  const relation = asString(edge.relation || 'related', 40, 'edge.relation');
  if (!EDGE_RELATIONS.has(relation)) {
    throw new CanvasStoreError('canvas_invalid', `unsupported edge relation: ${relation}`);
  }
  return {
    id: asRecordId(edge.id, 'edge.id'),
    source: asRecordId(edge.source, 'edge.source'),
    target: asRecordId(edge.target, 'edge.target'),
    relation,
  };
}

function normalizeViewport(viewport = {}) {
  return {
    x: finiteNumber(viewport.x ?? 0, 'viewport.x'),
    y: finiteNumber(viewport.y ?? 0, 'viewport.y'),
    zoom: finiteNumber(viewport.zoom ?? 1, 'viewport.zoom', { minimum: 0.1, maximum: 4 }),
  };
}

export function createCanvasDocument(id = 'default', title = 'Canvas', now = new Date().toISOString()) {
  validateCanvasId(id);
  return {
    schema_version: CANVAS_SCHEMA_VERSION,
    id,
    title: asString(title, 240, 'canvas.title', { allowEmpty: false }),
    revision: 0,
    created_at: now,
    updated_at: now,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
  };
}

export function normalizeCanvasDocument(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new CanvasStoreError('canvas_corrupt', 'canvas document is not an object', 500);
  }
  const sourceSchemaVersion = Number(document.schema_version);
  if (![1, 2, CANVAS_SCHEMA_VERSION].includes(sourceSchemaVersion)) {
    throw new CanvasStoreError('canvas_schema_unsupported', 'canvas schema is unsupported', 409);
  }
  const nodes = (document.nodes || []).map(normalizeCanvasNode);
  const edges = (document.edges || []).map(normalizeCanvasEdge);
  if (nodes.length > CANVAS_LIMITS.nodes || edges.length > CANVAS_LIMITS.edges) {
    throw new CanvasStoreError('canvas_limit_exceeded', 'canvas item limit exceeded', 413);
  }
  const nodeIds = new Set();
  const nodesById = new Map();
  for (const node of nodes) {
    if (nodeIds.has(node.id)) throw new CanvasStoreError('canvas_corrupt', 'duplicate node id', 500);
    nodeIds.add(node.id);
    nodesById.set(node.id, node);
  }
  for (const node of nodes) {
    if (!node.parentId) continue;
    const parent = nodesById.get(node.parentId);
    if (!parent) {
      throw new CanvasStoreError('canvas_corrupt', 'node references a missing parent', 500);
    }
    if (parent.id === node.id || parent.type !== 'group') {
      throw new CanvasStoreError('canvas_corrupt', 'node parent must be a different group', 500);
    }
    if (node.type === 'group') {
      throw new CanvasStoreError('canvas_corrupt', 'nested groups are not supported', 500);
    }
  }
  const edgeIds = new Set();
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) throw new CanvasStoreError('canvas_corrupt', 'duplicate edge id', 500);
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      throw new CanvasStoreError('canvas_corrupt', 'edge references a missing node', 500);
    }
    edgeIds.add(edge.id);
  }
  const blueboxOrigin = normalizeBlueboxProvenance(document.bluebox_origin, {
    field: 'canvas.bluebox_origin',
    schema: BLUEBOX_ORIGIN_SCHEMA,
  });
  return {
    schema_version: CANVAS_SCHEMA_VERSION,
    id: validateCanvasId(document.id),
    title: asString(document.title, 240, 'canvas.title', { allowEmpty: false }),
    revision: Math.max(0, Math.floor(finiteNumber(document.revision, 'canvas.revision', {
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
    }))),
    created_at: asString(document.created_at, 80, 'canvas.created_at', { allowEmpty: false }),
    updated_at: asString(document.updated_at, 80, 'canvas.updated_at', { allowEmpty: false }),
    viewport: normalizeViewport(document.viewport),
    ...(blueboxOrigin ? { bluebox_origin: blueboxOrigin } : {}),
    nodes,
    edges,
  };
}

export function validateCanvasId(value) {
  const id = String(value || '');
  if (!CANVAS_ID.test(id)) {
    throw new CanvasStoreError('canvas_id_invalid', 'canvas id is invalid');
  }
  return id;
}

function commandPayload(command) {
  if (!command || typeof command !== 'object' || Array.isArray(command)) {
    throw new CanvasStoreError('canvas_invalid', 'command must be an object');
  }
  return command.payload && typeof command.payload === 'object' ? command.payload : {};
}

export function applyCanvasCommand(document, command, now = new Date().toISOString()) {
  const current = normalizeCanvasDocument(document);
  const type = asString(command?.type, 80, 'command.type', { allowEmpty: false });
  const payload = commandPayload(command);
  let next = {
    ...current,
    nodes: [...current.nodes],
    edges: [...current.edges],
  };

  if (type === 'create_node') {
    const sourceNode = payload.node;
    const node = normalizeCanvasNode(sourceNode?.type === 'approval'
      ? {
        ...sourceNode,
        data: resetApprovalRuntimeData(sourceNode.data),
      }
      : sourceNode);
    if (next.nodes.some((candidate) => candidate.id === node.id)) {
      throw new CanvasStoreError('canvas_conflict', 'node already exists', 409);
    }
    if (node.parentId) {
      const parent = next.nodes.find((candidate) => candidate.id === node.parentId);
      if (!parent) throw new CanvasStoreError('canvas_not_found', 'parent group not found', 404);
      if (node.type === 'group' || parent.type !== 'group') {
        throw new CanvasStoreError('canvas_group_invalid', 'parent must be a group', 409);
      }
    }
    next.nodes.push(node);
  } else if (type === 'update_node') {
    const nodeId = asRecordId(payload.node_id, 'payload.node_id');
    const index = next.nodes.findIndex((candidate) => candidate.id === nodeId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'node not found', 404);
    const existing = next.nodes[index];
    const patch = payload.patch && typeof payload.patch === 'object' ? payload.patch : {};
    if (
      existing.type === 'message'
      && patch.data
      && Object.keys(patch.data).some((key) => key !== 'title')
    ) {
      throw new CanvasStoreError('canvas_immutable', 'pinned message snapshots are immutable', 409);
    }
    if (existing.type === 'approval' && patch.data) {
      const runtimeFields = new Set([
        'approval_decisions',
        'approval_dispatches',
        'approval_history',
        'approval_request',
        'approval_requester_dispatch',
        'approval_status',
      ]);
      if (Object.keys(patch.data).some((key) => runtimeFields.has(key))) {
        throw new CanvasStoreError(
          'canvas_approval_immutable',
          'approval runtime state must use approval commands',
          409,
        );
      }
      if (
        existing.data.approval_request
        && Object.keys(patch.data).some((key) => [
          'approval_policy',
          'approval_question',
          'requester_agent_id',
        ].includes(key))
      ) {
        throw new CanvasStoreError(
          'canvas_approval_locked',
          'approval configuration is locked while a request exists',
          409,
        );
      }
    }
    const updatedNode = {
      ...existing,
      position: patch.position ? { ...existing.position, ...patch.position } : existing.position,
      data: patch.data ? { ...existing.data, ...patch.data } : existing.data,
    };
    if (
      existing.type === 'approval'
      && patch.data
      && Object.keys(patch.data).some((key) => [
        'approval_policy',
        'approval_question',
        'requester_agent_id',
      ].includes(key))
    ) {
      delete updatedNode.data.approval_requester_dispatch;
      updatedNode.data.approval_dispatches = [];
    }
    if (Object.hasOwn(patch, 'parentId')) {
      if (patch.parentId === null) delete updatedNode.parentId;
      else updatedNode.parentId = patch.parentId;
    }
    const normalizedUpdate = normalizeCanvasNode(updatedNode);
    if (normalizedUpdate.parentId) {
      const parent = next.nodes.find((candidate) => candidate.id === normalizedUpdate.parentId);
      if (!parent) throw new CanvasStoreError('canvas_not_found', 'parent group not found', 404);
      if (normalizedUpdate.type === 'group' || parent.type !== 'group') {
        throw new CanvasStoreError('canvas_group_invalid', 'parent must be a group', 409);
      }
    }
    next.nodes[index] = normalizedUpdate;
  } else if (type === 'move_nodes') {
    const positions = Array.isArray(payload.positions) ? payload.positions : [];
    const byId = new Map(positions.map((item) => [
      asRecordId(item.id, 'position.id'),
      {
        x: finiteNumber(item.position?.x, 'position.x'),
        y: finiteNumber(item.position?.y, 'position.y'),
      },
    ]));
    next.nodes = next.nodes.map((node) => (
      byId.has(node.id) ? { ...node, position: byId.get(node.id) } : node
    ));
  } else if (type === 'tidy_layout') {
    const positions = Array.isArray(payload.positions) ? payload.positions : [];
    const groups = Array.isArray(payload.groups) ? payload.groups : [];
    if (!positions.length && !groups.length) {
      throw new CanvasStoreError('canvas_invalid', 'tidy layout plan is empty');
    }
    const knownNodes = new Map(next.nodes.map((node) => [node.id, node]));
    const byId = new Map();
    for (const item of positions) {
      const nodeId = asRecordId(item?.id, 'payload.positions.id');
      if (!knownNodes.has(nodeId)) {
        throw new CanvasStoreError('canvas_not_found', 'tidy layout node not found', 404);
      }
      if (byId.has(nodeId)) {
        throw new CanvasStoreError('canvas_invalid', 'tidy layout contains duplicate nodes');
      }
      byId.set(nodeId, {
        x: finiteNumber(item?.position?.x, 'payload.positions.position.x'),
        y: finiteNumber(item?.position?.y, 'payload.positions.position.y'),
      });
    }
    const groupById = new Map();
    for (const item of groups) {
      const groupId = asRecordId(item?.id, 'payload.groups.id');
      const group = knownNodes.get(groupId);
      if (!group) throw new CanvasStoreError('canvas_not_found', 'tidy layout group not found', 404);
      if (group.type !== 'group') {
        throw new CanvasStoreError('canvas_group_invalid', 'tidy layout size target must be a group');
      }
      if (groupById.has(groupId)) {
        throw new CanvasStoreError('canvas_invalid', 'tidy layout contains duplicate groups');
      }
      groupById.set(groupId, {
        width: Math.round(finiteNumber(item?.width, 'payload.groups.width', {
          minimum: 1,
          maximum: 1_000_000,
        })),
        height: Math.round(finiteNumber(item?.height, 'payload.groups.height', {
          minimum: 1,
          maximum: 1_000_000,
        })),
      });
    }
    next.nodes = next.nodes.map((node) => {
      const groupSize = groupById.get(node.id);
      return {
        ...node,
        ...(byId.has(node.id) ? { position: byId.get(node.id) } : {}),
        ...(groupSize ? {
          data: {
            ...node.data,
            layout_width: groupSize.width,
            layout_height: groupSize.height,
          },
        } : {}),
      };
    });
  } else if (type === 'reparent_nodes') {
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (!items.length) {
      throw new CanvasStoreError('canvas_invalid', 'payload.items is required');
    }
    const nodesById = new Map(next.nodes.map((node) => [node.id, node]));
    const updates = new Map();
    for (const raw of items) {
      const nodeId = asRecordId(raw?.node_id, 'payload.items.node_id');
      if (updates.has(nodeId)) {
        throw new CanvasStoreError('canvas_invalid', 'payload.items contains duplicate nodes');
      }
      const node = nodesById.get(nodeId);
      if (!node) throw new CanvasStoreError('canvas_not_found', 'node not found', 404);
      const parentId = raw?.parent_id === null || raw?.parent_id === undefined
        ? null
        : asRecordId(raw.parent_id, 'payload.items.parent_id');
      if (node.type === 'group' && parentId) {
        throw new CanvasStoreError('canvas_group_invalid', 'groups cannot be nested', 409);
      }
      if (parentId) {
        const parent = nodesById.get(parentId);
        if (!parent) throw new CanvasStoreError('canvas_not_found', 'parent group not found', 404);
        if (parent.type !== 'group' || parent.id === node.id) {
          throw new CanvasStoreError('canvas_group_invalid', 'parent must be a different group', 409);
        }
      }
      updates.set(nodeId, {
        parentId,
        position: {
          x: finiteNumber(raw?.position?.x, 'payload.items.position.x'),
          y: finiteNumber(raw?.position?.y, 'payload.items.position.y'),
        },
      });
    }
    next.nodes = next.nodes.map((node) => {
      const update = updates.get(node.id);
      if (!update) return node;
      const changed = { ...node, position: update.position };
      if (update.parentId) changed.parentId = update.parentId;
      else delete changed.parentId;
      return changed;
    });
  } else if (type === 'dissolve_group') {
    const groupId = asRecordId(payload.group_id, 'payload.group_id');
    const group = next.nodes.find((node) => node.id === groupId);
    if (!group) throw new CanvasStoreError('canvas_not_found', 'group not found', 404);
    if (group.type !== 'group') {
      throw new CanvasStoreError('canvas_group_invalid', 'node is not a group', 409);
    }
    next.nodes = next.nodes
      .filter((node) => node.id !== groupId)
      .map((node) => {
        if (node.parentId !== groupId) return node;
        const detached = {
          ...node,
          position: {
            x: group.position.x + node.position.x,
            y: group.position.y + node.position.y,
          },
        };
        delete detached.parentId;
        return detached;
      });
    next.edges = next.edges.filter((edge) => edge.source !== groupId && edge.target !== groupId);
  } else if (type === 'restore_group') {
    const group = normalizeCanvasNode(payload.group);
    if (group.type !== 'group' || group.parentId) {
      throw new CanvasStoreError('canvas_group_invalid', 'restored node must be a top-level group', 409);
    }
    if (next.nodes.some((node) => node.id === group.id)) {
      throw new CanvasStoreError('canvas_conflict', 'group already exists', 409);
    }
    const children = (Array.isArray(payload.children) ? payload.children : [])
      .map(normalizeCanvasNode);
    const childIds = new Set();
    for (const child of children) {
      if (childIds.has(child.id) || child.type === 'group' || child.parentId !== group.id) {
        throw new CanvasStoreError('canvas_group_invalid', 'restored group children are invalid', 409);
      }
      if (!next.nodes.some((node) => node.id === child.id)) {
        throw new CanvasStoreError('canvas_not_found', 'group child not found', 404);
      }
      childIds.add(child.id);
    }
    next.nodes = [
      group,
      ...next.nodes.map((node) => (
        childIds.has(node.id)
          ? {
            ...node,
            parentId: group.id,
            position: children.find((child) => child.id === node.id).position,
          }
          : node
      )),
    ];
    const edges = (Array.isArray(payload.edges) ? payload.edges : []).map(normalizeCanvasEdge);
    const nodeIds = new Set(next.nodes.map((node) => node.id));
    const edgeIds = new Set(next.edges.map((edge) => edge.id));
    for (const edge of edges) {
      if (!edgeIds.has(edge.id) && nodeIds.has(edge.source) && nodeIds.has(edge.target)) {
        next.edges.push(edge);
      }
      edgeIds.add(edge.id);
    }
  } else if (type === 'delete_nodes') {
    const ids = new Set((Array.isArray(payload.node_ids) ? payload.node_ids : [])
      .map((id) => asRecordId(id, 'payload.node_ids')));
    const retainedChildren = next.nodes.filter((node) => (
      node.parentId && ids.has(node.parentId) && !ids.has(node.id)
    ));
    if (retainedChildren.length) {
      throw new CanvasStoreError(
        'canvas_group_not_empty',
        'dissolve the group or delete all of its members',
        409,
        { child_ids: retainedChildren.map((node) => node.id) },
      );
    }
    next.nodes = next.nodes.filter((node) => !ids.has(node.id));
    next.edges = next.edges.filter((edge) => !ids.has(edge.source) && !ids.has(edge.target));
  } else if (type === 'restore_items') {
    const nodes = (Array.isArray(payload.nodes) ? payload.nodes : []).map(normalizeCanvasNode);
    const nodeIds = new Set(next.nodes.map((node) => node.id));
    for (const node of nodes) {
      if (!nodeIds.has(node.id)) next.nodes.push(node);
      nodeIds.add(node.id);
    }
    const edges = (Array.isArray(payload.edges) ? payload.edges : []).map(normalizeCanvasEdge);
    const edgeIds = new Set(next.edges.map((edge) => edge.id));
    for (const edge of edges) {
      if (!edgeIds.has(edge.id) && nodeIds.has(edge.source) && nodeIds.has(edge.target)) {
        next.edges.push(edge);
      }
      edgeIds.add(edge.id);
    }
  } else if (type === 'create_edge') {
    const edge = normalizeCanvasEdge(payload.edge);
    if (!next.nodes.some((node) => node.id === edge.source)
      || !next.nodes.some((node) => node.id === edge.target)) {
      throw new CanvasStoreError('canvas_invalid', 'edge references a missing node');
    }
    if (!next.edges.some((candidate) => candidate.id === edge.id)) next.edges.push(edge);
  } else if (type === 'update_edge') {
    const edgeId = asRecordId(payload.edge_id, 'payload.edge_id');
    const index = next.edges.findIndex((candidate) => candidate.id === edgeId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'edge not found', 404);
    next.edges[index] = normalizeCanvasEdge({
      ...next.edges[index],
      relation: payload.relation,
    });
  } else if (type === 'delete_edges') {
    const ids = new Set((Array.isArray(payload.edge_ids) ? payload.edge_ids : [])
      .map((id) => asRecordId(id, 'payload.edge_ids')));
    next.edges = next.edges.filter((edge) => !ids.has(edge.id));
  } else if (type === 'set_viewport') {
    next.viewport = normalizeViewport(payload.viewport);
  } else if (type === 'rename_canvas') {
    next.title = asString(payload.title, 240, 'payload.title', { allowEmpty: false });
  } else if (type === 'clear_canvas') {
    // Remove every node and edge; keep id/title/viewport for a blank working surface.
    next.nodes = [];
    next.edges = [];
  } else if (type === 'request_approval') {
    const nodeId = asRecordId(payload.node_id, 'payload.node_id');
    const index = next.nodes.findIndex((candidate) => candidate.id === nodeId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'approval node not found', 404);
    const existing = next.nodes[index];
    if (existing.type !== 'approval') {
      throw new CanvasStoreError('canvas_approval_invalid', 'node is not an approval gate');
    }
    const currentStatus = approvalStatus(existing.data);
    if (!['ready', 'changes_requested'].includes(currentStatus)) {
      throw new CanvasStoreError(
        'canvas_approval_state_conflict',
        'approval request cannot be opened from the current state',
        409,
        { approval_status: currentStatus },
      );
    }
    const question = asString(
      payload.question || existing.data.approval_question,
      4_000,
      'payload.question',
      { allowEmpty: false },
    );
    const summary = asString(
      payload.summary,
      20_000,
      'payload.summary',
      { allowEmpty: false },
    );
    const proposedAction = asString(
      payload.proposed_action,
      20_000,
      'payload.proposed_action',
      { allowEmpty: false },
    );
    const riskSummary = asString(
      payload.risk_summary,
      12_000,
      'payload.risk_summary',
      { allowEmpty: false },
    );
    const evidenceNodeIds = normalizeStringArray(payload.evidence_node_ids, {
      field: 'payload.evidence_node_ids',
      maximumItems: 64,
    }) || [];
    const knownIds = new Set(next.nodes.map((node) => node.id));
    if (evidenceNodeIds.some((id) => !knownIds.has(id))) {
      throw new CanvasStoreError(
        'canvas_not_found',
        'approval evidence node not found',
        404,
      );
    }
    const revision = (existing.data.approval_request?.revision || 0) + 1;
    const requestFields = {
      question,
      summary,
      proposed_action: proposedAction,
      risk_summary: riskSummary,
      evidence_node_ids: evidenceNodeIds,
    };
    const request = approvalContract(() => normalizeApprovalRequest({
      request_id: payload.approval_request_id
        || `approval-request-${crypto.randomUUID()}`,
      revision,
      proposal_hash: approvalProposalHash(existing, requestFields),
      ...requestFields,
      requested_by: payload.requested_by,
      requested_at: payload.requested_at || now,
    }));
    const previousEvaluation = existing.data.approval_request
      ? evaluateApproval(existing.data)
      : null;
    const previousCycle = existing.data.approval_request
      ? {
        request: existing.data.approval_request,
        decisions: previousEvaluation.decisions,
        final_status: previousEvaluation.status,
        closed_reason: 'superseded',
        closed_at: now,
      }
      : null;
    const updated = {
      ...existing,
      data: {
        ...existing.data,
        approval_question: question,
        approval_request: request,
        approval_decisions: [],
        approval_dispatches: [],
        approval_history: previousCycle
          ? [...(existing.data.approval_history || []), previousCycle].slice(-32)
          : (existing.data.approval_history || []),
      },
    };
    delete updated.data.approval_requester_dispatch;
    next.nodes[index] = normalizeCanvasNode(updated);
  } else if (type === 'record_approval_decision') {
    const nodeId = asRecordId(payload.node_id, 'payload.node_id');
    const index = next.nodes.findIndex((candidate) => candidate.id === nodeId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'approval node not found', 404);
    const existing = next.nodes[index];
    if (existing.type !== 'approval' || !existing.data.approval_request) {
      throw new CanvasStoreError(
        'canvas_approval_state_conflict',
        'approval gate is not waiting for a decision',
        409,
      );
    }
    const request = existing.data.approval_request;
    if (
      Number(payload.request_revision) !== request.revision
      || String(payload.proposal_hash || '') !== request.proposal_hash
    ) {
      throw new CanvasStoreError(
        'canvas_approval_stale',
        'approval decision does not match the active proposal',
        409,
      );
    }
    const evaluation = evaluateApproval(existing.data);
    if (!['waiting', 'escalated'].includes(evaluation.status)) {
      throw new CanvasStoreError(
        'canvas_approval_state_conflict',
        'approval gate is already resolved',
        409,
        { approval_status: evaluation.status },
      );
    }
    const slotId = asRecordId(payload.approver_slot_id, 'payload.approver_slot_id');
    const slot = existing.data.approval_policy.approvers.find(
      (candidate) => candidate.slot_id === slotId,
    );
    if (!slot || !evaluation.next_slots.some((candidate) => candidate.slot_id === slotId)) {
      throw new CanvasStoreError(
        'canvas_approval_wrong_approver',
        'approver is not eligible at this stage',
        409,
      );
    }
    const principal = payload.principal;
    if (
      !principal
      || principal.principal_type !== slot.principal_type
      || (slot.principal_id && principal.principal_id !== slot.principal_id)
    ) {
      throw new CanvasStoreError(
        'canvas_approval_wrong_approver',
        'decision principal does not match the approval policy',
        403,
      );
    }
    if (
      slot.distinct_from_requester
      && principal.principal_type === 'agent'
      && request.requested_by.principal_type === 'agent'
      && principal.principal_id === request.requested_by.principal_id
    ) {
      throw new CanvasStoreError(
        'canvas_approval_self_review',
        'the requester agent cannot approve its own proposal',
        409,
      );
    }
    const decision = approvalContract(() => normalizeApprovalDecision({
      decision_id: payload.decision_id || `approval-decision-${crypto.randomUUID()}`,
      request_id: request.request_id,
      request_revision: request.revision,
      proposal_hash: request.proposal_hash,
      approver_slot_id: slotId,
      principal,
      outcome: payload.outcome,
      rationale: payload.rationale || '',
      findings: payload.findings || [],
      evidence_node_ids: payload.evidence_node_ids || [],
      confidence: payload.confidence,
      decided_at: payload.decided_at || now,
    }));
    if (existing.data.approval_decisions.some(
      (candidate) => candidate.decision_id === decision.decision_id,
    )) {
      throw new CanvasStoreError(
        'canvas_approval_decision_exists',
        'approval decision already exists',
        409,
      );
    }
    if (evaluation.decisions.some(
      (candidate) => candidate.approver_slot_id === decision.approver_slot_id,
    )) {
      throw new CanvasStoreError(
        'canvas_approval_decision_exists',
        'this approver slot already decided',
        409,
      );
    }
    next.nodes[index] = normalizeCanvasNode({
      ...existing,
      data: {
        ...existing.data,
        approval_decisions: [...existing.data.approval_decisions, decision],
      },
    });
  } else if (type === 'record_approval_requester_dispatch') {
    const nodeId = asRecordId(payload.node_id, 'payload.node_id');
    const index = next.nodes.findIndex((candidate) => candidate.id === nodeId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'approval node not found', 404);
    const existing = next.nodes[index];
    if (
      existing.type !== 'approval'
      || approvalStatus(existing.data) !== 'ready'
      || payload.configuration_hash !== approvalConfigurationHash(existing)
    ) {
      throw new CanvasStoreError(
        'canvas_approval_stale',
        'approval requester dispatch is stale',
        409,
      );
    }
    next.nodes[index] = normalizeCanvasNode({
      ...existing,
      data: {
        ...existing.data,
        approval_requester_dispatch: {
          configuration_hash: payload.configuration_hash,
          agent_id: payload.agent_id,
          dispatched_at: payload.dispatched_at || now,
          status: APPROVAL_DISPATCH_STATUSES.has(payload.status) ? payload.status : 'pending',
        },
      },
    });
  } else if (type === 'finish_approval_requester_dispatch') {
    const nodeId = asRecordId(payload.node_id, 'payload.node_id');
    const index = next.nodes.findIndex((candidate) => candidate.id === nodeId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'approval node not found', 404);
    const existing = next.nodes[index];
    const dispatch = existing.data?.approval_requester_dispatch;
    if (
      existing.type !== 'approval'
      || !dispatch
      || dispatch.configuration_hash !== payload.configuration_hash
      || dispatch.agent_id !== payload.agent_id
      || dispatch.dispatched_at !== payload.dispatched_at
    ) {
      throw new CanvasStoreError(
        'canvas_approval_stale',
        'approval requester dispatch completion is stale',
        409,
      );
    }
    if (!APPROVAL_DISPATCH_STATUSES.has(payload.status) || payload.status === 'pending') {
      throw new CanvasStoreError(
        'canvas_approval_invalid',
        'approval requester dispatch status is invalid',
      );
    }
    next.nodes[index] = normalizeCanvasNode({
      ...existing,
      data: {
        ...existing.data,
        approval_requester_dispatch: {
          ...dispatch,
          status: payload.status,
          ...(Number.isSafeInteger(Number(payload.upstream_status))
            ? { upstream_status: Number(payload.upstream_status) }
            : {}),
        },
      },
    });
  } else if (type === 'record_approval_dispatch') {
    const nodeId = asRecordId(payload.node_id, 'payload.node_id');
    const index = next.nodes.findIndex((candidate) => candidate.id === nodeId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'approval node not found', 404);
    const existing = next.nodes[index];
    const request = existing.data?.approval_request;
    if (existing.type !== 'approval' || !request) {
      throw new CanvasStoreError(
        'canvas_approval_state_conflict',
        'approval gate is not ready to dispatch',
        409,
      );
    }
    if (
      payload.request_id !== request.request_id
      || Number(payload.request_revision) !== request.revision
      || payload.proposal_hash !== request.proposal_hash
    ) {
      throw new CanvasStoreError(
        'canvas_approval_stale',
        'approval dispatch does not match the active request',
        409,
      );
    }
    const evaluation = evaluateApproval(existing.data);
    const slot = evaluation.next_slots.find(
      (candidate) => candidate.slot_id === payload.approver_slot_id,
    );
    if (!slot || slot.principal_type !== 'agent' || slot.principal_id !== payload.agent_id) {
      throw new CanvasStoreError(
        'canvas_approval_wrong_approver',
        'approval agent is not eligible at this stage',
        409,
      );
    }
    const existingDispatchIndex = existing.data.approval_dispatches.findIndex((record) => (
      record.request_id === request.request_id
      && record.request_revision === request.revision
      && record.proposal_hash === request.proposal_hash
      && record.approver_slot_id === slot.slot_id
    ));
    if (existingDispatchIndex < 0 || existing.data.approval_dispatches[existingDispatchIndex].status === 'failed') {
      const dispatchRecord = {
        dispatch_id: payload.dispatch_id || `approval-dispatch-${crypto.randomUUID()}`,
        request_id: request.request_id,
        request_revision: request.revision,
        proposal_hash: request.proposal_hash,
        approver_slot_id: slot.slot_id,
        agent_id: slot.principal_id,
        dispatched_at: payload.dispatched_at || now,
        status: APPROVAL_DISPATCH_STATUSES.has(payload.status) ? payload.status : 'pending',
      };
      const approvalDispatches = [...existing.data.approval_dispatches];
      if (existingDispatchIndex < 0) approvalDispatches.push(dispatchRecord);
      else approvalDispatches[existingDispatchIndex] = dispatchRecord;
      next.nodes[index] = normalizeCanvasNode({
        ...existing,
        data: {
          ...existing.data,
          approval_dispatches: approvalDispatches,
        },
      });
    }
  } else if (type === 'finish_approval_dispatch') {
    const nodeId = asRecordId(payload.node_id, 'payload.node_id');
    const index = next.nodes.findIndex((candidate) => candidate.id === nodeId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'approval node not found', 404);
    const existing = next.nodes[index];
    const dispatchIndex = (existing.data?.approval_dispatches || []).findIndex(
      (record) => record.dispatch_id === payload.dispatch_id,
    );
    if (existing.type !== 'approval' || dispatchIndex < 0) {
      throw new CanvasStoreError(
        'canvas_approval_stale',
        'approval dispatch completion is stale',
        409,
      );
    }
    if (!APPROVAL_DISPATCH_STATUSES.has(payload.status) || payload.status === 'pending') {
      throw new CanvasStoreError(
        'canvas_approval_invalid',
        'approval dispatch status is invalid',
      );
    }
    const approvalDispatches = [...existing.data.approval_dispatches];
    approvalDispatches[dispatchIndex] = {
      ...approvalDispatches[dispatchIndex],
      status: payload.status,
      ...(Number.isSafeInteger(Number(payload.upstream_status))
        ? { upstream_status: Number(payload.upstream_status) }
        : {}),
    };
    next.nodes[index] = normalizeCanvasNode({
      ...existing,
      data: {
        ...existing.data,
        approval_dispatches: approvalDispatches,
      },
    });
  } else if (type === 'reset_approval') {
    const nodeId = asRecordId(payload.node_id, 'payload.node_id');
    const index = next.nodes.findIndex((candidate) => candidate.id === nodeId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'approval node not found', 404);
    const existing = next.nodes[index];
    if (existing.type !== 'approval') {
      throw new CanvasStoreError('canvas_approval_invalid', 'node is not an approval gate');
    }
    const evaluation = evaluateApproval(existing.data);
    const archivedCycle = existing.data.approval_request
      ? {
        request: existing.data.approval_request,
        decisions: evaluation.decisions,
        final_status: evaluation.status,
        closed_reason: 'reset',
        closed_at: now,
      }
      : null;
    const data = {
      ...existing.data,
      approval_decisions: [],
      approval_dispatches: [],
      approval_history: archivedCycle
        ? [...(existing.data.approval_history || []), archivedCycle].slice(-32)
        : (existing.data.approval_history || []),
    };
    delete data.approval_request;
    delete data.approval_requester_dispatch;
    delete data.approval_status;
    next.nodes[index] = normalizeCanvasNode({ ...existing, data });
  } else {
    throw new CanvasStoreError('canvas_command_unsupported', `unsupported command: ${type}`);
  }

  next = normalizeCanvasDocument({
    ...next,
    revision: current.revision + 1,
    updated_at: now,
  });
  const bytes = Buffer.byteLength(JSON.stringify(next), 'utf8');
  if (bytes > CANVAS_LIMITS.documentBytes) {
    throw new CanvasStoreError('canvas_limit_exceeded', 'canvas document is too large', 413);
  }
  return next;
}

function normalizeRequestId(value) {
  const requestId = asString(value, 160, 'request_id', { allowEmpty: false });
  if (!RECORD_ID.test(requestId)) {
    throw new CanvasStoreError('canvas_invalid', 'request_id is invalid');
  }
  return requestId;
}

function historyAfterCommands(previousEnvelope, commandTypes, at) {
  const types = commandTypes.map((value) => String(value || '').slice(0, 80));
  if (types.some((type) => HISTORY_RESETTING_COMMANDS.has(type))) {
    return clearCanvasHistory();
  }
  if (types.length && types.every((type) => HISTORY_PRESERVING_COMMANDS.has(type))) {
    return previousEnvelope.history;
  }
  const label = types.length === 1
    ? types[0]
    : `batch:${types.filter(Boolean).slice(0, 4).join(',')}`.slice(0, 80);
  return recordCanvasHistory(
    previousEnvelope.history,
    previousEnvelope.document,
    label || 'canvas_edit',
    at,
  );
}

function normalizeDeliveryItems(itemsValue, nodeIdsValue) {
  const source = Array.isArray(itemsValue) && itemsValue.length
    ? itemsValue
    : (Array.isArray(nodeIdsValue) ? nodeIdsValue : []).map((nodeId) => ({
      node_id: nodeId,
      mode: 'full',
    }));
  const items = [];
  const seen = new Set();
  for (const raw of source) {
    const nodeId = asRecordId(raw?.node_id, 'items.node_id');
    const mode = asString(raw?.mode || 'full', 20, 'items.mode');
    if (!DELIVERY_MODES.has(mode)) {
      throw new CanvasStoreError('canvas_invalid', 'items.mode is invalid');
    }
    if (seen.has(nodeId)) continue;
    seen.add(nodeId);
    items.push({ node_id: nodeId, mode });
  }
  if (!items.length) throw new CanvasStoreError('canvas_invalid', 'selected items are required');
  return items;
}

export function normalizeIntentScope(value) {
  const scope = asString(value || 'selection', 20, 'scope');
  if (!INTENT_SCOPES.has(scope)) {
    throw new CanvasStoreError('canvas_invalid', 'scope is invalid');
  }
  return scope;
}

export function defaultDeliveryModeForNode(node) {
  return node?.type === 'artefact' ? 'reference' : 'full';
}

export function resolveDeliveryItems(document, {
  scope: scopeValue = 'selection',
  items: itemsValue,
  node_ids: nodeIdsValue,
} = {}) {
  const scope = normalizeIntentScope(scopeValue);
  const nodes = Array.isArray(document?.nodes) ? document.nodes : [];
  const hasExplicit = (Array.isArray(itemsValue) && itemsValue.length)
    || (Array.isArray(nodeIdsValue) && nodeIdsValue.length);
  if (scope === 'whole' && !hasExplicit) {
    if (!nodes.length) {
      throw new CanvasStoreError(
        'canvas_invalid_selection',
        'canvas does not contain sendable content',
      );
    }
    return {
      scope,
      items: nodes.map((node) => ({
        node_id: node.id,
        mode: defaultDeliveryModeForNode(node),
      })),
    };
  }
  return { scope, items: normalizeDeliveryItems(itemsValue, nodeIdsValue) };
}

export function collectIntentHygiene(document, items) {
  const nodeMap = new Map((document?.nodes || []).map((node) => [node.id, node]));
  const selectedNodeIds = new Set(items.map((item) => item.node_id));
  const hints = [];
  for (const item of items) {
    const node = nodeMap.get(item.node_id);
    if (!node) {
      hints.push({ code: 'node_missing', node_id: item.node_id });
      continue;
    }
    if (node.type === 'agent' && !String(node.data?.agent_id || '').trim()) {
      hints.push({ code: 'missing_agent_id', node_id: node.id });
    }
    if (node.type === 'artefact' && !String(node.data?.artefact_id || '').trim()) {
      hints.push({ code: 'missing_artefact_id', node_id: node.id });
    }
    if (node.type === 'approval') {
      if (!String(node.data?.approval_question || '').trim()) {
        hints.push({ code: 'missing_approval_question', node_id: node.id });
      }
      const policy = normalizeApprovalPolicy(node.data?.approval_policy);
      for (const slot of policy.approvers) {
        if (slot.principal_type === 'agent' && !slot.principal_id) {
          hints.push({
            code: 'missing_approval_agent',
            node_id: node.id,
            approver_slot_id: slot.slot_id,
          });
        }
      }
    }
    if (node.data?.resource_missing) {
      hints.push({ code: 'resource_missing', node_id: node.id });
    }
  }
  const selectedEdges = (Array.isArray(document?.edges) ? document.edges : []).filter(
    (edge) => selectedNodeIds.has(edge.source) && selectedNodeIds.has(edge.target),
  );
  if (items.length >= 2 && !selectedEdges.length) {
    hints.push({ code: 'no_internal_edges', node_id: null });
  }
  return hints;
}

function serializeNodeBody(node, mode) {
  const previewText = node.data.resource_missing
    ? ''
    : artefactPreviewText(node.data.preview) || node.data.preview_text || '';
  const artefactHandle = node.type === 'artefact'
    ? [
      '[HASHI ARTEFACT HANDLE v1]',
      `ID: ${node.data.artefact_id || 'unavailable'}`,
      `Type: ${node.data.artefact_type || 'resource'}`,
      `Provider: ${node.data.provider_id || 'hashi'}`,
      `Revision: ${Number.isSafeInteger(node.data.artefact_revision) ? node.data.artefact_revision : 0}`,
      `Access: ${node.data.access || 'read'}`,
      `Capabilities: ${(node.data.capabilities || ['read']).join(', ')}`,
      node.data.selection ? `Selection: ${JSON.stringify(node.data.selection)}` : null,
      previewText ? `Preview: ${previewText}` : null,
      '[/HASHI ARTEFACT HANDLE]',
    ].filter(Boolean).join('\n')
    : null;
  const bluebox = node.type === 'group' && node.data?.bluebox
    ? node.data.bluebox
    : node.type === 'group' && node.data?.bluebox_instance
      ? node.data.bluebox_instance
    : null;
  const blueboxHandle = bluebox
    ? [
      '[HASHI BLUEBOX REFERENCE v1]',
      `Reference: ${bluebox.reference || `bluebox:${bluebox.id}@${bluebox.version}`}`,
      `Identity: ${bluebox.id || bluebox.bluebox_id}`,
      `Version: ${bluebox.version}`,
      `Name: ${bluebox.name || node.data.title || 'Bluebox'}`,
      `Purpose: ${bluebox.purpose || 'Not specified'}`,
      `Input: ${bluebox.input_hint || 'Not specified'}`,
      `Output: ${bluebox.output_hint || 'Not specified'}`,
      node.data?.bluebox_instance
        ? 'Saved state: imported editable copy; changes do not alter the source Bluebox version.'
        : `Saved state: ${bluebox.modified ? 'modified since this version' : 'matches saved version'}`,
      'Meaning: reusable versioned Canvas intent; this Group envelope does not itself execute a Nagare or workflow.',
      '[/HASHI BLUEBOX REFERENCE]',
      node.data.text || null,
    ].filter(Boolean).join('\n')
    : null;
  const fullBody = node.type === 'approval'
    ? approvalGateIntentEnvelope(node)
    : blueboxHandle
    || artefactHandle
    || (node.type === 'agent'
      ? [
        `Agent ID: ${node.data.agent_id || 'unavailable'}`,
        node.data.custom_instructions
          ? `Workflow instructions:\n${node.data.custom_instructions}`
          : null,
      ].filter(Boolean).join('\n')
      : node.data.text || '');
  if (mode === 'reference') {
    return node.type === 'artefact' ? fullBody : `Canvas node reference: ${node.id}`;
  }
  if (mode === 'summary' && fullBody.length > 600) {
    return `${fullBody.slice(0, 600)}…`;
  }
  return fullBody;
}

function buildContextParts(document, items, {
  headerLines = ['[HASHI CANVAS CONTEXT v1]'],
  footerLines = ['\n[/HASHI CANVAS CONTEXT]'],
} = {}) {
  const selectedNodeIds = new Set(items.map((item) => item.node_id));
  const nodeMap = new Map((document.nodes || []).map((node) => [node.id, node]));
  const parts = [...headerLines];
  let serializedNodes = 0;
  for (const item of items) {
    const node = nodeMap.get(item.node_id);
    if (!node) throw new CanvasStoreError('canvas_not_found', 'selected node not found', 404);
    serializedNodes += 1;
    const title = node.data.title || node.type;
    const body = serializeNodeBody(node, item.mode);
    parts.push(`\n---\nNode ${node.id}\nType: ${node.type}\nMode: ${item.mode}\nTitle: ${title}\n${body}`);
  }
  if (!serializedNodes) {
    throw new CanvasStoreError(
      'canvas_invalid_selection',
      'selected nodes do not contain sendable content',
    );
  }
  const selectedEdges = (Array.isArray(document.edges) ? document.edges : []).filter(
    (edge) => selectedNodeIds.has(edge.source) && selectedNodeIds.has(edge.target),
  );
  parts.push('\n[HASHI CANVAS SELECTED SUBGRAPH v1]');
  parts.push(`Selected nodes: ${JSON.stringify([...selectedNodeIds])}`);
  parts.push('Internal relationships:');
  if (selectedEdges.length) {
    for (const edge of selectedEdges) {
      parts.push(JSON.stringify({
        id: edge.id,
        source: edge.source,
        relation: edge.relation,
        target: edge.target,
      }));
    }
  } else {
    parts.push('(none)');
  }
  parts.push('[/HASHI CANVAS SELECTED SUBGRAPH]');
  parts.push(...footerLines);
  return parts.join('\n');
}

function enforceContextBudget(output, maximumCharacters, details = {}) {
  if (output.length <= maximumCharacters) return output;
  throw new CanvasStoreError('canvas_context_too_large', 'selected canvas context is too large', 413, {
    characters: output.length,
    maximum_characters: maximumCharacters,
    ...details,
  });
}

function degradeDeliveryItems(items) {
  const next = items.map((item) => {
    if (item.mode === 'full') return { ...item, mode: 'summary' };
    if (item.mode === 'summary') return { ...item, mode: 'reference' };
    return item;
  });
  const changed = next.some((item, index) => item.mode !== items[index].mode);
  return changed ? next : null;
}

function writeAtomic(filePath, value) {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(directory, 0o700); } catch {}
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch {}
    try {
      const directoryHandle = fs.openSync(directory, 'r');
      try { fs.fsyncSync(directoryHandle); } finally { fs.closeSync(directoryHandle); }
    } catch {}
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    try { fs.rmSync(temporary, { force: true }); } catch {}
  }
}

function publicDelivery(delivery) {
  if (!delivery) return null;
  return {
    request_id: delivery.request_id,
    status: delivery.status,
    agent_id: delivery.agent_id,
    items: delivery.items,
    node_ids: delivery.node_ids,
    scope: delivery.scope || 'selection',
    node_hashes: delivery.node_hashes,
    context_hash: delivery.context_hash,
    payload_bytes: delivery.payload_bytes,
    created_at: delivery.created_at,
    updated_at: delivery.updated_at,
    upstream_status: delivery.upstream_status,
  };
}

export function canvasHalBindingKey(node) {
  if (node.type !== 'hal' || !node.data?.hal_rule_id) return null;
  return JSON.stringify([node.id, node.data.hal_rule_id, node.data.hal_instance_id || '']);
}

export class CanvasStore {
  constructor({
    stateDir = process.env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
    now,
    writeFile = writeAtomic,
  } = {}) {
    this.root = path.resolve(stateDir, 'canvases');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.writeFile = writeFile;
    // One exclusive write lease per Canvas. A cascade that must talk to HAL
    // between its validation and its commit holds the lease, so a competing
    // edit cannot slip into that window and turn the cascade into a lost
    // update. Competing writers get a retryable 409 instead of silently
    // winning the revision.
    this.writeLeases = new Map();
    this.activeWriteToken = null;
  }

  recentSelection() {
    const selectionPath = path.join(this.root, '.recent-selection.json');
    try {
      return validateCanvasId(JSON.parse(fs.readFileSync(selectionPath, 'utf8')).canvas_id);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new CanvasStoreError('canvas_selection_unavailable', 'recent Canvas selection could not be read', 500);
    }
  }

  rememberSelection(id) {
    const canvasId = validateCanvasId(id);
    if (canvasId !== 'default') this.loadEnvelope(canvasId, { allowMissing: false });
    this.writeFile(path.join(this.root, '.recent-selection.json'), { canvas_id: canvasId });
    return canvasId;
  }

  paths(id) {
    const safeId = validateCanvasId(id);
    const primary = path.join(this.root, `${safeId}.json`);
    return { primary, backup: `${primary}.bak` };
  }

  emptyEnvelope(id, title = 'Canvas') {
    return {
      storage_version: 1,
      document: createCanvasDocument(id, title, this.now()),
      history: emptyCanvasHistory(),
      recent_requests: [],
      deliveries: [],
    };
  }

  parseEnvelope(filePath) {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (Buffer.byteLength(raw, 'utf8') > CANVAS_LIMITS.envelopeBytes) {
      throw new CanvasStoreError('canvas_corrupt', 'canvas storage file is too large', 500);
    }
    const parsed = JSON.parse(raw);
    if (Number(parsed.storage_version) !== 1) {
      throw new CanvasStoreError('canvas_schema_unsupported', 'canvas storage schema is unsupported', 409);
    }
    return {
      storage_version: 1,
      document: normalizeCanvasDocument(parsed.document),
      history: normalizeCanvasHistory(parsed.history, normalizeCanvasDocument),
      recent_requests: Array.isArray(parsed.recent_requests)
        ? parsed.recent_requests.slice(-CANVAS_LIMITS.recentRequests)
        : [],
      deliveries: Array.isArray(parsed.deliveries)
        ? parsed.deliveries.slice(-CANVAS_LIMITS.recentDeliveries)
        : [],
    };
  }

  loadEnvelope(id, { allowMissing = true } = {}) {
    const paths = this.paths(id);
    if (!fs.existsSync(paths.primary)) {
      if (fs.existsSync(paths.backup)) {
        return { envelope: this.parseEnvelope(paths.backup), recovered: true };
      }
      if (allowMissing) return { envelope: this.emptyEnvelope(id), recovered: false };
      throw new CanvasStoreError('canvas_not_found', 'canvas not found', 404);
    }
    try {
      return { envelope: this.parseEnvelope(paths.primary), recovered: false };
    } catch (primaryError) {
      if (fs.existsSync(paths.backup)) {
        try {
          return { envelope: this.parseEnvelope(paths.backup), recovered: true };
        } catch {}
      }
      if (primaryError instanceof CanvasStoreError) throw primaryError;
      throw new CanvasStoreError('canvas_corrupt', 'canvas could not be read', 500);
    }
  }

  /**
   * Take the exclusive write lease for one Canvas.
   *
   * A caller that must validate a command, await an external deletion and only
   * then commit holds this lease across the whole sequence. Every write that
   * lands in that window — from any route, including the ones with no await of
   * their own — is refused with a retryable 409 instead of committing a new
   * revision the cascade would then miss. The lease holder commits through
   * ``commit(fn)`` so its own write is allowed while the lease is held.
   */
  beginCanvasWrite(id) {
    const canvasId = validateCanvasId(id);
    if (this.writeLeases.has(canvasId)) {
      throw new CanvasStoreError(
        'canvas_write_in_progress',
        'another change to this Canvas is being committed; retry shortly',
        409,
        { canvas_id: canvasId, retry_safe: true },
      );
    }
    const token = Symbol(canvasId);
    this.writeLeases.set(canvasId, token);
    const store = this;
    let released = false;
    return {
      token,
      canvasId,
      commit(fn) {
        const previous = store.activeWriteToken;
        store.activeWriteToken = token;
        try {
          return fn();
        } finally {
          store.activeWriteToken = previous;
        }
      },
      release() {
        if (released) return;
        released = true;
        if (store.writeLeases.get(canvasId) === token) store.writeLeases.delete(canvasId);
        if (store.activeWriteToken === token) store.activeWriteToken = null;
      },
    };
  }

  saveEnvelope(id, envelope, previousEnvelope = null) {
    const lease = this.writeLeases.get(validateCanvasId(id));
    if (lease && lease !== this.activeWriteToken) {
      throw new CanvasStoreError(
        'canvas_write_in_progress',
        'another change to this Canvas is being committed; retry shortly',
        409,
        { canvas_id: id, retry_safe: true },
      );
    }
    const paths = this.paths(id);
    // F99: enforce the whole-envelope budget before touching the disk. The
    // persisted file is pretty-printed, so measure exactly what writeAtomic
    // will write; a document-only check let histories, request records and
    // deliveries push the envelope past the read limit and made it unreadable.
    const serialized = `${JSON.stringify(envelope, null, 2)}\n`;
    const envelopeBytes = Buffer.byteLength(serialized, 'utf8');
    if (envelopeBytes > CANVAS_LIMITS.envelopeBytes) {
      throw new CanvasStoreError('canvas_limit_exceeded', 'canvas storage envelope is too large', 413, {
        envelope_bytes: envelopeBytes,
        maximum_bytes: CANVAS_LIMITS.envelopeBytes,
        document_bytes: Buffer.byteLength(JSON.stringify(envelope?.document || {}), 'utf8'),
      });
    }
    if (previousEnvelope) this.writeFile(paths.backup, previousEnvelope);
    this.writeFile(paths.primary, envelope);
  }

  get(id, options) {
    const { envelope, recovered } = this.loadEnvelope(id, options);
    return {
      document: envelope.document,
      history: publicCanvasHistory(envelope.history),
      recovered,
    };
  }

  list() {
    if (!fs.existsSync(this.root)) return [];
    const records = [];
    for (const name of fs.readdirSync(this.root).filter((item) => CANVAS_ID.test(item.replace(/\.json$/, '')) && item.endsWith('.json'))) {
      const id = name.slice(0, -5);
      try {
        const { document, recovered } = this.get(id);
        records.push({
          id: document.id,
          title: document.title,
          revision: document.revision,
          updated_at: document.updated_at,
          node_count: document.nodes.length,
          recovered,
        });
      } catch (error) {
        // F126: an unreadable Canvas used to vanish from the listing, which
        // made the document look deleted. Keep it visible with its failure so
        // the client can surface a recovery path instead of a silent gap.
        records.push({
          id,
          title: id,
          revision: 0,
          updated_at: '',
          node_count: 0,
          recovered: false,
          unreadable: true,
          error_code: error?.code || 'canvas_corrupt',
        });
      }
    }
    return records.sort((left, right) => String(right.updated_at || '').localeCompare(String(left.updated_at || '')));
  }

  create({ id = crypto.randomUUID(), title = 'Canvas' } = {}) {
    validateCanvasId(id);
    const paths = this.paths(id);
    if (fs.existsSync(paths.primary) || fs.existsSync(paths.backup)) {
      throw new CanvasStoreError('canvas_conflict', 'canvas already exists', 409);
    }
    const envelope = this.emptyEnvelope(id, title);
    this.saveEnvelope(id, envelope);
    return envelope.document;
  }

  /**
   * Persist a fully validated document in one atomic write.
   *
   * This is the only creation primitive used by the Agent semantic compiler:
   * a failed compile or write cannot leave an empty/partial Canvas behind.
   * Approval runtime is always cleared because a newly created document must
   * never inherit an earlier request or decision cycle.
   */
  createFromDocument(document, {
    id = document?.id || `canvas-${crypto.randomUUID()}`,
    title = document?.title || 'Canvas',
  } = {}) {
    const safeId = validateCanvasId(id);
    const paths = this.paths(safeId);
    if (fs.existsSync(paths.primary) || fs.existsSync(paths.backup)) {
      throw new CanvasStoreError('canvas_conflict', 'canvas already exists', 409);
    }
    const now = this.now();
    const source = normalizeCanvasDocument({
      ...document,
      id: safeId,
      title,
      revision: Math.max(1, Number(document?.revision) || 0),
      created_at: document?.created_at || now,
      updated_at: now,
      nodes: (document?.nodes || []).map((node) => (
        node.type === 'approval'
          ? { ...node, data: resetApprovalRuntimeData(node.data) }
          : node
      )),
    });
    const bytes = Buffer.byteLength(JSON.stringify(source), 'utf8');
    if (bytes > CANVAS_LIMITS.documentBytes) {
      throw new CanvasStoreError('canvas_limit_exceeded', 'canvas document is too large', 413);
    }
    const envelope = {
      storage_version: 1,
      document: source,
      history: emptyCanvasHistory(),
      recent_requests: [],
      deliveries: [],
    };
    this.saveEnvelope(safeId, envelope);
    return source;
  }

  createCopy(document, { title } = {}) {
    const source = normalizeCanvasDocument(document);
    const id = `canvas-${crypto.randomUUID()}`;
    const now = this.now();
    const copy = normalizeCanvasDocument({
      ...source,
      id,
      title: title || `${source.title} copy`,
      revision: 0,
      created_at: now,
      updated_at: now,
      nodes: source.nodes.map((node) => {
        if (node.type === 'approval') return { ...node, data: resetApprovalRuntimeData(node.data) };
        if (node.type === 'hal') return { ...node, data: resetHalNodeBinding(node.data) };
        return node;
      }),
    });
    const bytes = Buffer.byteLength(JSON.stringify(copy), 'utf8');
    if (bytes > CANVAS_LIMITS.documentBytes) {
      throw new CanvasStoreError('canvas_limit_exceeded', 'canvas document is too large', 413);
    }
    const envelope = {
      storage_version: 1,
      document: copy,
      history: emptyCanvasHistory(),
      recent_requests: [],
      deliveries: [],
    };
    this.saveEnvelope(id, envelope);
    return copy;
  }

  /**
   * Replace an existing L0 canvas document with imported content.
   * Uses expected_revision so concurrent edits still return 409 (Save copy / Reload path).
   * Clears deliveries and recent_requests — portable import is not a runtime resume.
   */
  prepareReplacement(id, document, {
    expected_revision: expectedRevisionValue,
    title,
  } = {}) {
    const safeId = validateCanvasId(id);
    const expectedRevision = Number(expectedRevisionValue);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
    }
    const loaded = this.loadEnvelope(safeId, { allowMissing: false });
    const previousEnvelope = loaded.envelope;
    if (previousEnvelope.document.revision !== expectedRevision) {
      throw new CanvasStoreError(
        'canvas_revision_conflict',
        'Canvas revision conflict',
        409,
        {
          expected_revision: expectedRevision,
          current_revision: previousEnvelope.document.revision,
        },
      );
    }
    const source = normalizeCanvasDocument(document);
    const now = this.now();
    const next = normalizeCanvasDocument({
      ...source,
      id: safeId,
      title: title || source.title || previousEnvelope.document.title,
      nodes: source.nodes.map((node) => (
        node.type === 'hal' ? { ...node, data: resetHalNodeBinding(node.data) } : node
      )),
      revision: previousEnvelope.document.revision + 1,
      created_at: previousEnvelope.document.created_at,
      updated_at: now,
    });
    const bytes = Buffer.byteLength(JSON.stringify(next), 'utf8');
    if (bytes > CANVAS_LIMITS.documentBytes) {
      throw new CanvasStoreError('canvas_limit_exceeded', 'canvas document is too large', 413);
    }
    const envelope = {
      storage_version: 1,
      document: next,
      history: emptyCanvasHistory(),
      recent_requests: [],
      deliveries: [],
    };
    return { envelope, previousEnvelope };
  }

  preflightReplacement(id, document, options) {
    const { envelope, previousEnvelope } = this.prepareReplacement(id, document, options);
    return { document: envelope.document, previousDocument: previousEnvelope.document };
  }

  replaceDocument(id, document, options) {
    const { envelope, previousEnvelope } = this.prepareReplacement(id, document, options);
    this.saveEnvelope(envelope.document.id, envelope, previousEnvelope);
    return envelope.document;
  }

  /**
   * Commit a server-compiled target document as one revision.
   *
   * Unlike portable import replacement, this preserves the delivery ledger
   * and recent idempotency receipts. The public Agent interface never receives
   * access to this primitive; ProposalService is its sole caller.
   */
  commitDocument(id, document, {
    expected_revision: expectedRevisionValue,
    request_id: requestIdValue,
    request_hash: requestHashValue,
  } = {}) {
    const safeId = validateCanvasId(id);
    const expectedRevision = Number(expectedRevisionValue);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
    }
    const requestId = normalizeRequestId(requestIdValue);
    const source = normalizeCanvasDocument(document);
    const requestHash = String(requestHashValue || crypto.createHash('sha256').update(
      JSON.stringify({
        expected_revision: expectedRevision,
        document: source,
      }),
      'utf8',
    ).digest('hex'));
    if (!/^[a-f0-9]{64}$/i.test(requestHash)) {
      throw new CanvasStoreError('canvas_invalid', 'request_hash is invalid');
    }

    const loaded = this.loadEnvelope(safeId, { allowMissing: false });
    const previousEnvelope = loaded.envelope;
    const receipt = previousEnvelope.recent_requests.find(
      (item) => item.request_id === requestId,
    );
    if (receipt) {
      if (receipt.request_hash && receipt.request_hash !== requestHash.toLowerCase()) {
        throw new CanvasStoreError(
          'canvas_idempotency_conflict',
          'request_id was already used for a different transaction',
          409,
        );
      }
      return {
        document: previousEnvelope.document,
        history: publicCanvasHistory(previousEnvelope.history),
        idempotent: true,
        recovered: loaded.recovered,
        receipt_revision: receipt.revision,
      };
    }
    if (previousEnvelope.document.revision !== expectedRevision) {
      throw new CanvasStoreError(
        'canvas_revision_conflict',
        'canvas revision has changed',
        409,
        { actual_revision: previousEnvelope.document.revision },
      );
    }

    const now = this.now();
    const next = normalizeCanvasDocument({
      ...source,
      id: safeId,
      revision: previousEnvelope.document.revision + 1,
      created_at: previousEnvelope.document.created_at,
      updated_at: now,
    });
    const bytes = Buffer.byteLength(JSON.stringify(next), 'utf8');
    if (bytes > CANVAS_LIMITS.documentBytes) {
      throw new CanvasStoreError('canvas_limit_exceeded', 'canvas document is too large', 413);
    }
    const envelope = {
      ...previousEnvelope,
      document: next,
      history: clearCanvasHistory(),
      recent_requests: [
        ...previousEnvelope.recent_requests,
        {
          request_id: requestId,
          request_hash: requestHash.toLowerCase(),
          revision: next.revision,
          at: now,
        },
      ].slice(-CANVAS_LIMITS.recentRequests),
    };
    this.saveEnvelope(safeId, envelope, previousEnvelope);
    return {
      document: next,
      history: publicCanvasHistory(envelope.history),
      idempotent: false,
      recovered: loaded.recovered,
      receipt_revision: next.revision,
    };
  }

  titlesMatching(title, { excludeId } = {}) {
    const needle = String(title || '').trim().toLowerCase();
    if (!needle) return [];
    return this.list().filter((item) => (
      item.title.trim().toLowerCase() === needle
      && item.id !== excludeId
    ));
  }

  /**
   * Apply multiple commands as one atomic revision bump.
   * On any command failure, nothing is persisted (dry-run then single write).
   * Keeps deliveries; records one idempotent recent_request for the batch.
   */
  applyCommandBatch(id, {
    request_id: requestIdValue,
    expected_revision: expectedRevisionValue,
    commands: commandsValue,
  }) {
    const requestId = normalizeRequestId(requestIdValue);
    const expectedRevision = Number(expectedRevisionValue);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
    }
    if (!Array.isArray(commandsValue) || !commandsValue.length) {
      throw new CanvasStoreError('canvas_invalid', 'commands must be a non-empty array');
    }
    if (commandsValue.length > 200) {
      throw new CanvasStoreError('canvas_limit_exceeded', 'too many batch commands', 413);
    }
    const loaded = this.loadEnvelope(id, { allowMissing: false });
    const previousEnvelope = loaded.envelope;
    const requestHash = crypto.createHash('sha256').update(JSON.stringify({
      batch: true,
      commands: commandsValue,
      expected_revision: expectedRevision,
    }), 'utf8').digest('hex');
    const receipt = previousEnvelope.recent_requests.find((item) => item.request_id === requestId);
    if (receipt) {
      if (receipt.request_hash && receipt.request_hash !== requestHash) {
        throw new CanvasStoreError(
          'canvas_idempotency_conflict',
          'request_id was already used for a different command',
          409,
        );
      }
      return {
        document: previousEnvelope.document,
        history: publicCanvasHistory(previousEnvelope.history),
        idempotent: true,
        recovered: loaded.recovered,
        applied_count: commandsValue.length,
      };
    }
    if (previousEnvelope.document.revision !== expectedRevision) {
      throw new CanvasStoreError('canvas_revision_conflict', 'canvas revision has changed', 409, {
        actual_revision: previousEnvelope.document.revision,
      });
    }
    const now = this.now();
    let document = previousEnvelope.document;
    for (let index = 0; index < commandsValue.length; index += 1) {
      try {
        document = applyCanvasCommand(document, commandsValue[index], now);
      } catch (error) {
        if (error instanceof CanvasStoreError) {
          error.details = { ...error.details, failed_at: index, batch: true };
        }
        throw error;
      }
    }
    // Single revision bump for the atomic batch (not N bumps).
    document = normalizeCanvasDocument({
      ...document,
      revision: previousEnvelope.document.revision + 1,
      updated_at: now,
    });
    const envelope = {
      ...previousEnvelope,
      document,
      history: historyAfterCommands(
        previousEnvelope,
        commandsValue.map((command) => command?.type),
        now,
      ),
      recent_requests: [
        ...previousEnvelope.recent_requests,
        {
          request_id: requestId,
          request_hash: requestHash,
          revision: document.revision,
          at: now,
        },
      ].slice(-CANVAS_LIMITS.recentRequests),
    };
    this.saveEnvelope(id, envelope, previousEnvelope);
    return {
      document,
      history: publicCanvasHistory(envelope.history),
      idempotent: false,
      recovered: loaded.recovered,
      applied_count: commandsValue.length,
    };
  }

  /**
   * Validate a command WITHOUT writing anything, and report what it will remove.
   *
   * The command route deletes the linked HAL rules before it applies a node
   * deletion. This check runs first, so a stale revision, a reused request id
   * or an invalid command is refused while the rules still exist. The command
   * itself is dry-run through the same applyCanvasCommand, so the reported
   * node ids match exactly what apply() will delete.
   *
   * Returns `{ idempotent, document, removed_node_ids }`. `idempotent` means
   * this exact request was already applied, so its rules are already gone and
   * nothing may be deleted again.
   */
  preflightCommand(
    id,
    { request_id: requestIdValue, expected_revision: expectedRevisionValue, command } = {},
  ) {
    const requestId = normalizeRequestId(requestIdValue);
    const expectedRevision = Number(expectedRevisionValue);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
    }
    const loaded = this.loadEnvelope(id);
    const previousEnvelope = loaded.envelope;
    const requestHash = crypto.createHash('sha256').update(JSON.stringify({
      command,
      expected_revision: expectedRevision,
    }), 'utf8').digest('hex');
    const receipt = previousEnvelope.recent_requests.find((item) => item.request_id === requestId);
    if (receipt) {
      if (receipt.request_hash && receipt.request_hash !== requestHash) {
        throw new CanvasStoreError(
          'canvas_idempotency_conflict',
          'request_id was already used for a different command',
          409,
        );
      }
      return {
        idempotent: true,
        document: previousEnvelope.document,
        removed_node_ids: [],
      };
    }
    if (previousEnvelope.document.revision !== expectedRevision) {
      throw new CanvasStoreError('canvas_revision_conflict', 'canvas revision has changed', 409, {
        actual_revision: previousEnvelope.document.revision,
      });
    }
    const before = new Set(previousEnvelope.document.nodes.map((node) => node.id));
    const after = applyCanvasCommand(previousEnvelope.document, command, this.now());
    const remaining = new Set(after.nodes.map((node) => node.id));
    return {
      idempotent: false,
      document: previousEnvelope.document,
      removed_node_ids: [...before].filter((nodeId) => !remaining.has(nodeId)),
    };
  }

  apply(id, { request_id: requestIdValue, expected_revision: expectedRevisionValue, command }) {
    const requestId = normalizeRequestId(requestIdValue);
    const expectedRevision = Number(expectedRevisionValue);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
    }
    const loaded = this.loadEnvelope(id);
    const previousEnvelope = loaded.envelope;
    const requestHash = crypto.createHash('sha256').update(JSON.stringify({
      command,
      expected_revision: expectedRevision,
    }), 'utf8').digest('hex');
    const receipt = previousEnvelope.recent_requests.find((item) => item.request_id === requestId);
    if (receipt) {
      if (receipt.request_hash && receipt.request_hash !== requestHash) {
        throw new CanvasStoreError(
          'canvas_idempotency_conflict',
          'request_id was already used for a different command',
          409,
        );
      }
      return {
        document: previousEnvelope.document,
        history: publicCanvasHistory(previousEnvelope.history),
        idempotent: true,
        recovered: loaded.recovered,
      };
    }
    if (previousEnvelope.document.revision !== expectedRevision) {
      throw new CanvasStoreError('canvas_revision_conflict', 'canvas revision has changed', 409, {
        actual_revision: previousEnvelope.document.revision,
      });
    }
    const now = this.now();
    const document = applyCanvasCommand(previousEnvelope.document, command, now);
    const envelope = {
      ...previousEnvelope,
      document,
      history: historyAfterCommands(previousEnvelope, [command?.type], now),
      recent_requests: [
        ...previousEnvelope.recent_requests,
        {
          request_id: requestId,
          request_hash: requestHash,
          revision: document.revision,
          at: now,
        },
      ].slice(-CANVAS_LIMITS.recentRequests),
    };
    this.saveEnvelope(id, envelope, previousEnvelope);
    return {
      document,
      history: publicCanvasHistory(envelope.history),
      idempotent: false,
      recovered: loaded.recovered,
    };
  }

  previewHistory(id, direction, request) {
    return this.stepHistory(id, direction, request, { preview: true });
  }

  stepHistory(id, direction, {
    request_id: requestIdValue,
    expected_revision: expectedRevisionValue,
  } = {}, { preview = false } = {}) {
    if (!['undo', 'redo'].includes(direction)) {
      throw new CanvasStoreError('canvas_invalid', 'history direction is invalid');
    }
    const requestId = normalizeRequestId(requestIdValue);
    const expectedRevision = Number(expectedRevisionValue);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
    }
    const loaded = this.loadEnvelope(id, { allowMissing: false });
    const previousEnvelope = loaded.envelope;
    const requestHash = crypto.createHash('sha256').update(JSON.stringify({
      direction,
      expected_revision: expectedRevision,
    }), 'utf8').digest('hex');
    const receipt = previousEnvelope.recent_requests.find((item) => item.request_id === requestId);
    if (receipt) {
      if (receipt.request_hash && receipt.request_hash !== requestHash) {
        throw new CanvasStoreError(
          'canvas_idempotency_conflict',
          'request_id was already used for a different history action',
          409,
        );
      }
      return {
        document: previousEnvelope.document,
        history: publicCanvasHistory(previousEnvelope.history),
        idempotent: true,
        recovered: loaded.recovered,
        direction,
      };
    }
    if (previousEnvelope.document.revision !== expectedRevision) {
      throw new CanvasStoreError('canvas_revision_conflict', 'canvas revision has changed', 409, {
        actual_revision: previousEnvelope.document.revision,
      });
    }
    const now = this.now();
    const stepped = stepCanvasHistory(
      previousEnvelope.history,
      direction,
      previousEnvelope.document,
      now,
    );
    if (!stepped) {
      throw new CanvasStoreError(
        'canvas_history_empty',
        `No Canvas edit is available to ${direction}.`,
        409,
      );
    }
    const document = normalizeCanvasDocument({
      ...stepped.entry.document,
      id: previousEnvelope.document.id,
      revision: previousEnvelope.document.revision + 1,
      created_at: previousEnvelope.document.created_at,
      updated_at: now,
      // Viewport persistence is deliberately outside edit history. Undoing a
      // semantic/spatial edit must not unexpectedly move the user's camera.
      viewport: previousEnvelope.document.viewport,
    });
    if (preview) {
      return { document, previousDocument: previousEnvelope.document, idempotent: false };
    }
    const envelope = {
      ...previousEnvelope,
      document,
      history: stepped.history,
      recent_requests: [
        ...previousEnvelope.recent_requests,
        {
          request_id: requestId,
          request_hash: requestHash,
          revision: document.revision,
          at: now,
        },
      ].slice(-CANVAS_LIMITS.recentRequests),
    };
    this.saveEnvelope(id, envelope, previousEnvelope);
    return {
      document,
      history: publicCanvasHistory(envelope.history),
      idempotent: false,
      recovered: loaded.recovered,
      direction,
      command_type: stepped.entry.command_type,
      history_id: stepped.entry.history_id,
    };
  }

  undo(id, options) {
    return this.stepHistory(id, 'undo', options);
  }

  redo(id, options) {
    return this.stepHistory(id, 'redo', options);
  }

  beginDelivery(id, {
    request_id: requestIdValue,
    expected_revision: expectedRevisionValue,
    agent_id: agentIdValue,
    instruction: instructionValue,
    items: itemsValue,
    node_ids: nodeIdsValue,
    scope: scopeValue = 'selection',
  }) {
    const requestId = normalizeRequestId(requestIdValue);
    const expectedRevision = Number(expectedRevisionValue);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CanvasStoreError('canvas_invalid', 'expected_revision is invalid');
    }
    const agentId = asRecordId(agentIdValue, 'agent_id');
    const instruction = asString(instructionValue, 40_000, 'instruction');
    const loaded = this.loadEnvelope(id, { allowMissing: false });
    const previousEnvelope = loaded.envelope;
    const resolved = resolveDeliveryItems(previousEnvelope.document, {
      scope: scopeValue,
      items: itemsValue,
      node_ids: nodeIdsValue,
    });
    const items = resolved.items;
    const scope = resolved.scope;
    const nodeIds = items.map((item) => item.node_id);
    const requestHash = crypto.createHash('sha256').update(JSON.stringify({
      agent_id: agentId,
      expected_revision: expectedRevision,
      instruction_hash: crypto.createHash('sha256').update(instruction, 'utf8').digest('hex'),
      items,
      scope,
    }), 'utf8').digest('hex');
    const existing = previousEnvelope.deliveries.find((item) => item.request_id === requestId);
    if (existing) {
      if (existing.request_hash && existing.request_hash !== requestHash) {
        throw new CanvasStoreError(
          'canvas_idempotency_conflict',
          'request_id was already used for a different delivery',
          409,
        );
      }
      return { delivery: publicDelivery(existing), document: previousEnvelope.document, existing: true };
    }
    if (previousEnvelope.document.revision !== expectedRevision) {
      throw new CanvasStoreError('canvas_revision_conflict', 'canvas revision has changed', 409, {
        actual_revision: previousEnvelope.document.revision,
      });
    }
    const knownIds = new Set(previousEnvelope.document.nodes.map((node) => node.id));
    if (nodeIds.some((nodeId) => !knownIds.has(nodeId))) {
      throw new CanvasStoreError('canvas_not_found', 'selected node not found', 404);
    }
    const selectedNodes = previousEnvelope.document.nodes.filter((node) => nodeIds.includes(node.id));
    if (!selectedNodes.length) {
      throw new CanvasStoreError(
        'canvas_invalid_selection',
        'selected nodes do not contain sendable content',
      );
    }
    const approvalBlockers = approvalDependencyBlockers(
      previousEnvelope.document,
      nodeIds,
    );
    if (approvalBlockers.length) {
      throw new CanvasStoreError(
        'canvas_approval_required',
        'selected nodes depend on unresolved approval gates',
        409,
        {
          approval_node_ids: [...new Set(
            approvalBlockers.map((blocker) => blocker.approval_node_id),
          )],
          approval_blockers: approvalBlockers,
        },
      );
    }
    const now = this.now();
    const delivery = {
      request_id: requestId,
      request_hash: requestHash,
      status: 'pending',
      agent_id: agentId,
      items,
      node_ids: nodeIds,
      scope,
      node_hashes: selectedNodes.map((node) => ({
        node_id: node.id,
        sha256: crypto.createHash('sha256').update(JSON.stringify(node), 'utf8').digest('hex'),
      })),
      created_at: now,
      updated_at: now,
    };
    const envelope = {
      ...previousEnvelope,
      deliveries: [...previousEnvelope.deliveries, delivery].slice(-CANVAS_LIMITS.recentDeliveries),
    };
    this.saveEnvelope(id, envelope, previousEnvelope);
    return { delivery: publicDelivery(delivery), document: envelope.document, existing: false };
  }

  finishDelivery(id, requestIdValue, {
    status,
    upstream_status: upstreamStatus,
    context_hash: contextHash,
    payload_bytes: payloadBytes,
  } = {}) {
    const requestId = normalizeRequestId(requestIdValue);
    if (!['accepted', 'failed', 'unknown'].includes(status)) {
      throw new CanvasStoreError('canvas_invalid', 'delivery status is invalid');
    }
    const loaded = this.loadEnvelope(id, { allowMissing: false });
    const previousEnvelope = loaded.envelope;
    const index = previousEnvelope.deliveries.findIndex((item) => item.request_id === requestId);
    if (index < 0) throw new CanvasStoreError('canvas_not_found', 'delivery not found', 404);
    const deliveries = [...previousEnvelope.deliveries];
    deliveries[index] = {
      ...deliveries[index],
      status,
      updated_at: this.now(),
      upstream_status: Number.isFinite(Number(upstreamStatus)) ? Number(upstreamStatus) : undefined,
      context_hash: optionalString(contextHash, 128, 'context_hash'),
      payload_bytes: payloadBytes === undefined
        ? deliveries[index].payload_bytes
        : Math.max(0, Math.floor(finiteNumber(payloadBytes, 'payload_bytes', {
          minimum: 0,
          maximum: CANVAS_LIMITS.documentBytes,
        }))),
    };
    const envelope = { ...previousEnvelope, deliveries };
    this.saveEnvelope(id, envelope, previousEnvelope);
    return publicDelivery(deliveries[index]);
  }
}

export function serializeCanvasContext(document, selection, { maximumCharacters = 120_000 } = {}) {
  const items = normalizeDeliveryItems(
    Array.isArray(selection) && selection.some((item) => typeof item === 'object') ? selection : null,
    selection,
  );
  const output = buildContextParts(document, items);
  return enforceContextBudget(output, maximumCharacters);
}

/**
 * Intent Brief v1 — agent-readable handoff package for Intent Canvas.
 * Prefer this for Give-to-Agent; serializeCanvasContext remains the legacy
 * selection-only envelope for compatibility.
 */
export function serializeIntentBrief(document, selection, {
  maximumCharacters = CANVAS_LIMITS.intentBriefCharacters,
  scope: scopeValue = 'selection',
  generatedAt = new Date().toISOString(),
  degradeOnBudget = true,
} = {}) {
  const resolved = resolveDeliveryItems(document, {
    scope: scopeValue,
    items: Array.isArray(selection) && selection.some((item) => typeof item === 'object')
      ? selection
      : null,
    node_ids: Array.isArray(selection) && !selection.some((item) => typeof item === 'object')
      ? selection
      : undefined,
  });
  let items = resolved.items;
  const selectedIds = new Set(items.map((item) => item.node_id));
  for (const item of [...items]) {
    const node = document.nodes.find((candidate) => candidate.id === item.node_id);
    if (item.mode !== 'full' || node?.type !== 'group' || !node.data?.bluebox) continue;
    for (const child of document.nodes.filter((candidate) => candidate.parentId === node.id)) {
      if (selectedIds.has(child.id)) continue;
      selectedIds.add(child.id);
      items.push({ node_id: child.id, mode: defaultDeliveryModeForNode(child) });
    }
  }
  const scope = resolved.scope;
  const hygiene = collectIntentHygiene(document, items);
  const degradedModes = [];

  const build = (currentItems) => {
    const headerLines = [
      '[HASHI INTENT BRIEF v1]',
      `Brief schema: ${INTENT_BRIEF_SCHEMA_VERSION}`,
      `Canvas id: ${document?.id || 'unknown'}`,
      `Canvas title: ${document?.title || 'Canvas'}`,
      `Scope: ${scope}`,
      `Generated at: ${generatedAt}`,
      `Node count: ${currentItems.length}`,
      `Hygiene hints: ${hygiene.length}`,
    ];
    if (document?.bluebox_origin) {
      headerLines.push(
        `Bluebox origin: ${document.bluebox_origin.reference}`,
        `Bluebox origin name: ${document.bluebox_origin.name}`,
        'Bluebox origin state: imported editable copy; this Canvas is not live-linked to the source version.',
      );
    }
    if (hygiene.length) {
      headerLines.push('Hygiene (soft; does not block delivery):');
      for (const hint of hygiene) {
        headerLines.push(hint.node_id
          ? `- ${hint.code} @ ${hint.node_id}`
          : `- ${hint.code}`);
      }
    }
    headerLines.push(
      'Operator note: This is an intent sketch for a capable agent to read, polish, and act on.',
      'It is not a precise executable workflow program. Edges express intent relationships only.',
      'Nodes or relationships not listed below are out of scope for this handoff.',
      '[/HASHI INTENT BRIEF HEADER]',
      '',
      '[HASHI CANVAS CONTEXT v1]',
    );
    return buildContextParts(document, currentItems, {
      headerLines,
      footerLines: [
        '\n[/HASHI CANVAS CONTEXT]',
        '[/HASHI INTENT BRIEF v1]',
      ],
    });
  };

  let output = build(items);
  if (output.length > maximumCharacters && degradeOnBudget) {
    let working = items;
    while (output.length > maximumCharacters) {
      const next = degradeDeliveryItems(working);
      if (!next) break;
      working = next;
      degradedModes.push(working.map((item) => ({ node_id: item.node_id, mode: item.mode })));
      output = build(working);
    }
    items = working;
  }

  enforceContextBudget(output, maximumCharacters, {
    scope,
    node_count: items.length,
    degraded_steps: degradedModes.length,
  });

  return {
    text: output,
    scope,
    items,
    hygiene,
    degraded: degradedModes.length > 0,
    characters: output.length,
  };
}
