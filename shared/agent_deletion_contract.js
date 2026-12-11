/**
 * Result interpretation shared by the Workbench proxy and browser.
 * A deletion is not complete merely because HASHI accepted the request.
 */
export const AGENT_DELETION_SUCCESS_STATUSES = Object.freeze([
  'succeeded', 'success', 'completed', 'complete', 'deleted',
]);

export const AGENT_DELETION_FAILURE_STATUSES = Object.freeze([
  'failed', 'failure', 'error', 'cancelled', 'canceled', 'rejected',
]);

function recordFor(payload) {
  if (payload?.receipt && typeof payload.receipt === 'object') return payload.receipt;
  if (payload?.operation && typeof payload.operation === 'object') return payload.operation;
  return payload && typeof payload === 'object' ? payload : {};
}

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizedCode(value) {
  return nonEmpty(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '');
}

const PREVIEW_FACT_CODES = Object.freeze({
  configuration: 'configuration',
  configuration_in_agents_json: 'configuration',
  workspace: 'workspace',
  managed_workspace: 'workspace',
  managed_workspace_directory: 'workspace',
  managed_workspace_files: 'workspace',
  schedules: 'schedules',
  scheduled_tasks_in_tasks_json: 'schedules',
  agent_secrets: 'agent_secrets',
  agent_owned_unshared_secrets: 'agent_secrets',
  agent_owned_unshared_secrets_in_secrets_json: 'agent_secrets',
  audit_receipt: 'audit_receipt',
  operation_audit_receipt: 'audit_receipt',
  archived_conversations: 'archived_conversations',
  archived_conversation_history: 'archived_conversations',
});

/** Return the operation identity and whether its cleanup has reached a terminal state. */
export function agentDeletionOperationOutcome(payload) {
  const record = recordFor(payload);
  const status = nonEmpty(record.status || payload?.status).toLowerCase();
  const operationId = nonEmpty(
    record.operation_id || record.operationId || payload?.operation_id || payload?.operationId,
  );
  let phase = 'pending';
  if (AGENT_DELETION_SUCCESS_STATUSES.includes(status)) phase = 'succeeded';
  if (AGENT_DELETION_FAILURE_STATUSES.includes(status)) phase = 'failed';
  return { operationId, phase, status };
}

/** Preview facts are HASHI-owned facts; Workbench only renders what it receives. */
export function agentDeletionPreviewFacts(preview, field) {
  const facts = preview?.[field];
  return Array.isArray(facts) ? facts.filter((fact) => fact !== null && fact !== undefined) : [];
}

export function agentDeletionFactText(fact) {
  if (typeof fact === 'string') return fact.trim();
  if (!fact || typeof fact !== 'object') return '';
  return nonEmpty(fact.label || fact.text || fact.description || fact.id || fact.code);
}

/** Normalize blocker codes across HASHI generations (for example AGENT_ACTIVE). */
export function agentDeletionReasonCode(reason) {
  if (typeof reason === 'string') return normalizedCode(reason);
  if (!reason || typeof reason !== 'object') return '';
  return normalizedCode(reason.code || reason.id || reason.reason || reason.label || reason.text);
}

export function agentDeletionBlockedReasons(preview) {
  const reasons = Array.isArray(preview?.blocked_reasons) ? preview.blocked_reasons : [];
  return [...new Set(reasons.map(agentDeletionReasonCode).filter(Boolean))];
}

/**
 * Older HASHI previews did not expose can_delete. A preview is actionable only
 * when HASHI supplied a token and no blocker; an explicit false always wins.
 */
export function agentDeletionCanProceed(preview) {
  if (!preview || typeof preview !== 'object') return false;
  if (preview.can_delete === false) return false;
  if (agentDeletionBlockedReasons(preview).length > 0) return false;
  return Boolean(nonEmpty(preview.preview_token));
}

/** Return a stable renderer code without replacing the HASHI-owned fact text. */
export function agentDeletionFactCode(fact) {
  const raw = typeof fact === 'object' && fact
    ? fact.code || fact.id || fact.label || fact.text || fact.description
    : fact;
  const code = normalizedCode(raw);
  return PREVIEW_FACT_CODES[code] || code;
}

/** Support both the current HASHI field and the earlier Workbench draft name. */
export function agentDeletionRecoveryDays(preview) {
  if (!preview || typeof preview !== 'object') return null;
  const raw = Object.hasOwn(preview, 'recovery_retention_days')
    ? preview.recovery_retention_days
    : Object.hasOwn(preview, 'recovery_window_days')
      ? preview.recovery_window_days
      : null;
  if (raw === null || raw === undefined || raw === '') return null;
  const days = Number(raw);
  return Number.isFinite(days) ? Math.max(0, Math.trunc(days)) : null;
}
