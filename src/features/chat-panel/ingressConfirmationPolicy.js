const STATES = new Set([
  'awaiting_confirmation', 'confirming', 'confirmed', 'discarded', 'expired', 'superseded',
]);

const text = value => typeof value === 'string' ? value.trim() : '';

export function normalizeIngressConfirmation(value, fallback = {}) {
  const raw = value?.confirmation && typeof value.confirmation === 'object'
    ? { ...value.confirmation, state:value.state || value.confirmation.state,
      session_id:value.session_id || value.confirmation.session_id }
    : value;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = text(raw.confirmation_id || raw.id);
  const sessionId = text(raw.session_id || fallback.sessionId);
  const state = text(raw.state || fallback.state);
  if (!id || !sessionId || !STATES.has(state)) return null;
  const metadata = raw.display_metadata && typeof raw.display_metadata === 'object'
    ? raw.display_metadata : {};
  return {
    id,
    sessionId,
    state,
    reason: text(raw.reason || fallback.reason),
    originatedAt: text(raw.originated_at || fallback.originatedAt) || null,
    receivedAt: text(raw.received_at || fallback.receivedAt) || null,
    expiresAt: text(raw.expires_at || fallback.expiresAt) || null,
    delaySeconds: Number.isFinite(Number(raw.delay_seconds)) ? Number(raw.delay_seconds) : null,
    thresholdSeconds: Number.isFinite(Number(raw.threshold_seconds)) ? Number(raw.threshold_seconds) : null,
    messageKind: text(raw.message_kind || fallback.messageKind) || 'frontend_message',
    runId: text(raw.run_id || fallback.runId) || null,
    decision: text(raw.decision || fallback.decision) || null,
    error: text(raw.execution_error || raw.error || fallback.error) || null,
    preview: text(metadata.text || raw.preview || fallback.preview),
    attachmentCount: Number.isSafeInteger(Number(metadata.attachment_count))
      ? Number(metadata.attachment_count) : 0,
    attachmentNames: Array.isArray(metadata.attachment_names)
      ? metadata.attachment_names.map(item => text(item)).filter(Boolean).slice(0, 16) : [],
    isReply: raw.message_kind === 'hchat_reply' || metadata.is_reply === true,
    updatedAt: text(raw.updated_at || fallback.updatedAt) || null,
  };
}

const TERMINAL_STATES = new Set(['confirmed', 'discarded', 'expired', 'superseded']);

function confirmationTime(item) {
  const raw = text(item?.updatedAt);
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Decide whether a freshly received confirmation may replace the one already
 * on screen.
 *
 * Discovery lists and decision responses can overlap, so the same confirmation
 * may arrive twice in either order. A terminal decision is final: a late list
 * that still reports `awaiting_confirmation` must never bring the action
 * buttons back. Between two still-open states the later `updated_at` wins, and
 * a missing timestamp falls back to the newest arrival.
 */
function supersedesConfirmation(candidate, current) {
  const currentTerminal = TERMINAL_STATES.has(current?.state);
  const candidateTerminal = TERMINAL_STATES.has(candidate?.state);
  if (currentTerminal && candidateTerminal) {
    // Same terminal decision may refresh its own metadata; a different
    // terminal state must not flap after the decision is already recorded.
    return candidate.state === current.state;
  }
  if (currentTerminal) return false;
  if (candidateTerminal) return true;
  const currentTime = confirmationTime(current);
  const candidateTime = confirmationTime(candidate);
  if (currentTime !== null && candidateTime !== null) return candidateTime >= currentTime;
  return true;
}

export function mergeIngressConfirmations(previous = [], incoming = []) {
  const byId = new Map((Array.isArray(previous) ? previous : [])
    .filter(item => item?.id).map(item => [item.id, item]));
  for (const value of Array.isArray(incoming) ? incoming : []) {
    const current = byId.get(value?.confirmation_id || value?.id);
    const normalized = normalizeIngressConfirmation(value, current);
    if (!normalized) continue;
    if (current && !supersedesConfirmation(normalized, current)) continue;
    byId.set(normalized.id, normalized);
  }
  return [...byId.values()].sort((a, b) => String(a.receivedAt || a.id)
    .localeCompare(String(b.receivedAt || b.id)));
}

export function pendingIngressReceipt(delivery, sessionId) {
  const normalized = ingressConfirmationReceipt(delivery, sessionId);
  return normalized?.state === 'awaiting_confirmation' ? normalized : null;
}

export function ingressConfirmationReceipt(delivery, sessionId) {
  if (delivery?.ok !== true || delivery?.accepted !== false
      || !STATES.has(text(delivery?.state))) return null;
  const waiting = ['awaiting_confirmation', 'confirming'].includes(delivery.state);
  if (delivery?.confirmation_required !== waiting) return null;
  return normalizeIngressConfirmation(delivery, { sessionId, state:delivery.state });
}

export function ingressConfirmationTerminal(state) {
  return ['confirmed','discarded','expired','superseded'].includes(state);
}

/**
 * Keep confirmation discovery responsive without bursting one request per
 * retained Agent every five seconds. The foreground Session is always first;
 * the remaining capacity rotates through other Sessions, preferring cards
 * that are already awaiting a decision.
 */
export function selectIngressConfirmationPollTargets(targets = [], {
  foregroundAgentId = '', cursor = 0, limit = 2,
} = {}) {
  const unique = [];
  const seen = new Set();
  for (const target of Array.isArray(targets) ? targets : []) {
    const agentId = text(target?.agentId);
    const sessionId = text(target?.sessionId);
    const key = `${agentId}\u0000${sessionId}`;
    if (!agentId || !sessionId || seen.has(key)) continue;
    seen.add(key);
    unique.push({ ...target, agentId, sessionId, pending: target?.pending === true });
  }
  const capacity = Math.max(1, Math.min(4, Math.floor(Number(limit) || 2)));
  const foreground = unique.find(target => target.agentId === foregroundAgentId) || null;
  const background = unique.filter(target => target !== foreground);
  const start = background.length
    ? ((Math.floor(Number(cursor) || 0) % background.length) + background.length) % background.length
    : 0;
  const rotated = background.length
    ? [...background.slice(start), ...background.slice(0, start)] : [];
  const ordered = [
    ...(foreground ? [foreground] : []),
    ...rotated.filter(target => target.pending),
    ...rotated.filter(target => !target.pending),
  ];
  return {
    targets: ordered.slice(0, capacity),
    nextCursor: background.length ? (start + 1) % background.length : 0,
  };
}
