/**
 * Read-only project chat view derived from HASHI canonical Session data.
 *
 * This module never writes project activity. Callers must supply an explicit,
 * accepted binding and verified source target; a recent Agent/project guess is
 * not a binding.
 */

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${label} is required`);
  }
  return value;
}

function canonicalText(message) {
  const value = message.display_text ?? message.text ?? '';
  return typeof value === 'string' ? value : '';
}

export function projectChatProjection({
  binding,
  sourceTarget,
  session,
  runs = [],
  messages = [],
} = {}) {
  for (const key of ['project_id', 'instance_id', 'owner_id', 'agent_id', 'session_id']) {
    requiredString(binding?.[key], `binding.${key}`);
  }
  if (sourceTarget?.authenticated_instance_id !== binding.instance_id) {
    throw new TypeError('Canonical instance mismatch');
  }
  for (const key of ['owner_id', 'agent_id', 'session_id']) {
    if (session?.[key] !== binding[key]) {
      throw new TypeError(`Canonical Session ${key} mismatch`);
    }
  }
  if (session?.session_kind && session.session_kind !== 'conversation') {
    throw new TypeError('Canonical Session is not a conversation');
  }
  if (!Array.isArray(binding.run_ids) || binding.run_ids.length === 0) {
    throw new TypeError('Explicit accepted run_ids are required');
  }
  if (!Array.isArray(runs) || !Array.isArray(messages)) {
    throw new TypeError('Canonical Runs and Messages must be arrays');
  }
  const allowedRuns = new Set(
    binding.run_ids.map((runId) => requiredString(runId, 'binding.run_id')),
  );
  const provenRuns = new Map();
  for (const run of runs) {
    if (!allowedRuns.has(run?.run_id)) continue;
    if (run.session_id !== binding.session_id || run.agent_id !== binding.agent_id) {
      throw new TypeError('Canonical Run binding mismatch');
    }
    const proof = JSON.stringify([run.run_id, run.session_id, run.agent_id]);
    if (provenRuns.has(run.run_id) && provenRuns.get(run.run_id) !== proof) {
      throw new TypeError('Conflicting canonical Run proof');
    }
    provenRuns.set(run.run_id, proof);
  }
  if ([...allowedRuns].some((runId) => !provenRuns.has(runId))) {
    throw new TypeError('Missing canonical Run proof');
  }

  const seen = new Map();
  for (const message of messages) {
    if (
      message?.session_id !== binding.session_id
      || !allowedRuns.has(message?.run_id)
    ) {
      continue;
    }
    if (
      (message.visibility && message.visibility !== 'visible')
      || !['user', 'assistant'].includes(message.role)
    ) {
      continue;
    }
    const messageId = requiredString(message.message_id, 'canonical message_id');
    if (!Number.isSafeInteger(message.ordinal) || message.ordinal < 1) {
      throw new TypeError('Canonical message ordinal is invalid');
    }
    const sourceKey = JSON.stringify([
      binding.instance_id,
      binding.owner_id,
      binding.session_id,
      messageId,
    ]);
    const row = {
      source_key: sourceKey,
      source_message_id: messageId,
      source_run_id: message.run_id,
      source_session_id: binding.session_id,
      source_instance_id: binding.instance_id,
      project: binding.project_id,
      agent: binding.agent_id,
      role: message.role,
      text: canonicalText(message),
      ordinal: message.ordinal,
      ts: message.created_at,
      origin: 'canonical_chat_projection',
    };
    if (seen.has(sourceKey) && JSON.stringify(seen.get(sourceKey)) !== JSON.stringify(row)) {
      throw new TypeError('Conflicting canonical message versions');
    }
    seen.set(sourceKey, row);
  }
  return [...seen.values()].sort(
    (left, right) => left.ordinal - right.ordinal
      || left.source_message_id.localeCompare(right.source_message_id),
  );
}
