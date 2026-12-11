import { CanvasAgentError } from '../errors.js';
import { matchesNamespacedContract } from '../../../../shared/namespaced_contract.js';

export const SUPERLOOP_CANVAS_SEMANTICS_VERSION = 'hashi_superloop_canvas_semantics/v1';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const PRESETS = new Set(['human', 'independent_agent', 'agent_then_human']);

function invalid(field) {
  throw new CanvasAgentError(
    'CANVAS_SOURCE_UNAVAILABLE',
    `Superloop Canvas semantics field '${field}' is invalid.`,
    { details: { field }, status: 503 },
  );
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field);
  return value;
}

function exactKeys(value, allowed, field) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invalid(`${field}.${key}`);
  }
}

function text(value, maximum, field, { required = false } = {}) {
  const output = String(value ?? '').trim();
  if ((required && !output) || output.length > maximum) invalid(field);
  return output;
}

function id(value, field) {
  const output = text(value, 160, field, { required: true });
  if (!ID.test(output)) invalid(field);
  return output;
}

function integer(value, field) {
  const output = Number(value);
  if (!Number.isSafeInteger(output) || output < 0 || output > 10_000) invalid(field);
  return output;
}

function ids(value, field, maximum = 16) {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > maximum) invalid(field);
  const output = value.map((item, index) => id(item, `${field}[${index}]`));
  if (new Set(output).size !== output.length) invalid(field);
  return Object.freeze(output);
}

function approval(value, field) {
  if (value === undefined) return undefined;
  const source = object(value, field);
  exactKeys(source, new Set([
    'approver_ref', 'approver_role', 'preset', 'question', 'requester_role',
  ]), field);
  const preset = text(source.preset, 40, `${field}.preset`, { required: true });
  if (!PRESETS.has(preset)) invalid(`${field}.preset`);
  let approverRef;
  if (source.approver_ref !== undefined) {
    const reference = object(source.approver_ref, `${field}.approver_ref`);
    exactKeys(reference, new Set(['id', 'type']), `${field}.approver_ref`);
    if (reference.type !== 'agent') invalid(`${field}.approver_ref.type`);
    approverRef = Object.freeze({ type: 'agent', id: id(reference.id, `${field}.approver_ref.id`) });
  }
  return Object.freeze({
    preset,
    requester_role: id(source.requester_role, `${field}.requester_role`),
    ...(source.approver_role
      ? { approver_role: id(source.approver_role, `${field}.approver_role`) }
      : {}),
    ...(source.question
      ? { question: text(source.question, 4000, `${field}.question`) }
      : {}),
    ...(approverRef ? { approver_ref: approverRef } : {}),
  });
}

export function normalizeSuperloopTaskCanvasSemantics(value, field = 'task.canvas') {
  if (value === undefined || value === null) return undefined;
  const source = object(value, field);
  exactKeys(source, new Set([
    'approval', 'condition', 'kind', 'order', 'retry_to', 'stage',
  ]), field);
  const kind = text(source.kind || 'task', 40, `${field}.kind`, { required: true });
  if (!['task', 'approval'].includes(kind)) invalid(`${field}.kind`);
  const normalizedApproval = approval(source.approval, `${field}.approval`);
  if ((kind === 'approval') !== Boolean(normalizedApproval)) invalid(`${field}.approval`);
  return Object.freeze({
    stage: id(source.stage, `${field}.stage`),
    kind,
    order: integer(source.order ?? 1000, `${field}.order`),
    ...(source.condition
      ? { condition: text(source.condition, 2000, `${field}.condition`) }
      : {}),
    retry_to: ids(source.retry_to, `${field}.retry_to`),
    ...(normalizedApproval ? { approval: normalizedApproval } : {}),
  });
}

function normalizeStages(value) {
  if (!Array.isArray(value) || value.length > 32) invalid('semantics.stages');
  const output = value.map((raw, index) => {
    const field = `semantics.stages[${index}]`;
    const source = object(raw, field);
    exactKeys(source, new Set(['id', 'order', 'title']), field);
    return Object.freeze({
      id: id(source.id, `${field}.id`),
      title: text(source.title, 160, `${field}.title`, { required: true }),
      order: integer(source.order, `${field}.order`),
    });
  });
  if (new Set(output.map((item) => item.id)).size !== output.length) invalid('semantics.stages');
  return Object.freeze(output.sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)));
}

function normalizeRoles(value) {
  if (!Array.isArray(value) || value.length > 32) invalid('semantics.roles');
  const output = value.map((raw, index) => {
    const field = `semantics.roles[${index}]`;
    const source = object(raw, field);
    exactKeys(source, new Set(['agent_id', 'id', 'instructions', 'kind', 'title']), field);
    const kind = text(source.kind, 40, `${field}.kind`, { required: true });
    if (!['agent', 'human', 'system'].includes(kind)) invalid(`${field}.kind`);
    return Object.freeze({
      id: id(source.id, `${field}.id`),
      title: text(source.title, 160, `${field}.title`, { required: true }),
      kind,
      ...(source.agent_id ? { agent_id: id(source.agent_id, `${field}.agent_id`) } : {}),
      ...(source.instructions
        ? { instructions: text(source.instructions, 4000, `${field}.instructions`) }
        : {}),
    });
  });
  if (new Set(output.map((item) => item.id)).size !== output.length) invalid('semantics.roles');
  return Object.freeze(output);
}

export function normalizeSuperloopCanvasSemantics(value) {
  if (value === undefined || value === null) return null;
  const source = object(value, 'semantics');
  exactKeys(source, new Set(['layout', 'roles', 'schema', 'stages', 'summary', 'tasks', 'title']), 'semantics');
  if (!matchesNamespacedContract(source.schema, SUPERLOOP_CANVAS_SEMANTICS_VERSION)) invalid('semantics.schema');
  const stages = normalizeStages(source.stages);
  const roles = normalizeRoles(source.roles);
  const stageIds = new Set(stages.map((stage) => stage.id));
  const roleIds = new Set(roles.map((role) => role.id));
  const taskSource = object(source.tasks, 'semantics.tasks');
  if (Object.keys(taskSource).length > 1000) invalid('semantics.tasks');
  const tasks = {};
  for (const [taskId, raw] of Object.entries(taskSource)) {
    const taskKey = id(taskId, 'semantics.tasks key');
    const normalized = normalizeSuperloopTaskCanvasSemantics(raw, `semantics.tasks.${taskKey}`);
    if (!stageIds.has(normalized.stage)) invalid(`semantics.tasks.${taskKey}.stage`);
    if (normalized.approval) {
      if (!roleIds.has(normalized.approval.requester_role)) {
        invalid(`semantics.tasks.${taskKey}.approval.requester_role`);
      }
      if (normalized.approval.approver_role
        && !roleIds.has(normalized.approval.approver_role)) {
        invalid(`semantics.tasks.${taskKey}.approval.approver_role`);
      }
    }
    tasks[taskKey] = normalized;
  }
  const layout = source.layout === undefined ? {} : object(source.layout, 'semantics.layout');
  exactKeys(layout, new Set(['direction']), 'semantics.layout');
  const direction = text(layout.direction || 'left_to_right', 40, 'semantics.layout.direction');
  if (!['left_to_right', 'top_to_bottom'].includes(direction)) invalid('semantics.layout.direction');
  return Object.freeze({
    schema: SUPERLOOP_CANVAS_SEMANTICS_VERSION,
    title: text(source.title, 240, 'semantics.title', { required: true }),
    ...(source.summary ? { summary: text(source.summary, 4000, 'semantics.summary') } : {}),
    layout: Object.freeze({ direction }),
    stages,
    roles,
    tasks: Object.freeze(tasks),
  });
}
