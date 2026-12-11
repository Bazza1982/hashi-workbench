/**
 * Narrow Workbench proxy for per-Agent Telegram Bot credentials.
 *
 * Tokens are accepted only in PUT request bodies, never logged, never returned,
 * and never placed in URLs.  HASHI owns verification and persistence.
 */

export const TELEGRAM_CREDENTIAL_FIELDS = Object.freeze([
  'token',
  'expected_revision',
  'replace_existing',
]);
export const TELEGRAM_MIRROR_POLICIES = Object.freeze([
  'inherit',
  'always_on',
  'always_off',
]);

const SAFE_ERROR_MESSAGES = Object.freeze({
  admin_auth_failed: 'HASHI rejected the credential request.',
  invalid_agent_id: 'The Agent ID is invalid.',
  agent_not_found: 'The Agent no longer exists.',
  invalid_request: 'The Telegram credential request is invalid.',
  telegram_token_invalid: 'Enter a valid Telegram Bot token.',
  telegram_token_rejected: 'Telegram rejected this Bot token.',
  telegram_verification_unavailable: 'Telegram could not verify this Bot token.',
  telegram_owner_not_configured: 'Configure the authorized Telegram user locally first.',
  telegram_credential_shared: 'This credential is shared by multiple Agents and cannot be replaced here.',
  telegram_replace_confirmation_required: 'Reload the credential status before replacing it.',
  credential_state_changed: 'The credential changed. Reload and try again.',
  telegram_mirror_policy_changed: 'The Telegram mirror policy changed. Reload and try again.',
  telegram_mirror_policy_save_failed: 'HASHI could not save the Telegram mirror policy.',
  telegram_credential_save_failed: 'HASHI could not save the Telegram credential.',
  telegram_credential_unavailable: 'Telegram credential status is unavailable.',
});

function safeErrorCode(value) {
  const code = String(value || '').trim();
  return /^[a-z0-9_]{1,80}$/u.test(code) ? code : 'telegram_credential_failed';
}

function publicBot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const id = Number(value.id);
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  const result = { id };
  const username = String(value.username || '').trim();
  const firstName = String(value.first_name || '').trim();
  if (username) result.username = username.slice(0, 64);
  if (firstName) result.first_name = firstName.slice(0, 128);
  return result;
}

export function sanitizeTelegramCredentialBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Object.keys(raw).some((key) => !TELEGRAM_CREDENTIAL_FIELDS.includes(key))) return null;
  if (typeof raw.token !== 'string' || typeof raw.expected_revision !== 'string') return null;
  if (raw.replace_existing !== undefined && typeof raw.replace_existing !== 'boolean') return null;
  const token = raw.token.trim();
  const revision = raw.expected_revision.trim().toLowerCase();
  if (!token || token.length > 256 || /\s|\//u.test(token)) return null;
  if (!/^[0-9a-f]{64}$/u.test(revision)) return null;
  return {
    token,
    expected_revision: revision,
    replace_existing: raw.replace_existing === true,
  };
}

export function sanitizeTelegramActivationBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Object.keys(raw).length !== 2
      || typeof raw.expected_revision !== 'string'
      || typeof raw.expected_lifecycle_id !== 'string') return null;
  const revision = raw.expected_revision.trim().toLowerCase();
  const lifecycle = raw.expected_lifecycle_id.trim();
  if (!/^[0-9a-f]{64}$/u.test(revision) || !/^[A-Za-z0-9_.:-]{1,160}$/u.test(lifecycle)) return null;
  return { expected_revision: revision, expected_lifecycle_id: lifecycle };
}

export function sanitizeTelegramDisconnectBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Object.keys(raw).length !== 1 || typeof raw.expected_revision !== 'string') return null;
  const revision = raw.expected_revision.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/u.test(revision)) return null;
  return { expected_revision: revision };
}

export function sanitizeTelegramMirrorPolicyBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Object.keys(raw).length !== 2
      || !Object.hasOwn(raw, 'policy')
      || !Object.hasOwn(raw, 'expected_revision')) return null;
  const policy = String(raw.policy || '').trim().toLowerCase();
  const revision = String(raw.expected_revision || '').trim().toLowerCase();
  if (!TELEGRAM_MIRROR_POLICIES.includes(policy)) return null;
  if (!/^[0-9a-f]{64}$/u.test(revision)) return null;
  return { policy, expected_revision: revision };
}

export function publicTelegramCredentialPayload(payload, status) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.ok !== true) {
    const upstreamErrorCode = String(payload?.error_code || '').trim();
    const errorCode = Number(status) === 404 && !upstreamErrorCode
      ? 'telegram_credential_unavailable'
      : safeErrorCode(upstreamErrorCode);
    return {
      ok: false,
      error_code: errorCode,
      error: SAFE_ERROR_MESSAGES[errorCode]
        || `Telegram credential request failed (HTTP ${Number(status) || 500}).`,
    };
  }
  const revision = String(payload.credential_revision || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/u.test(revision)) {
    return {
      ok: false,
      error_code: 'telegram_credential_invalid_response',
      error: 'HASHI returned an invalid Telegram credential response.',
    };
  }
  const result = {
    ok: true,
    schema_version: 1,
    agent_id: String(payload.agent_id || '').slice(0, 160),
    configured: payload.configured === true,
    authorized_user_configured: payload.authorized_user_configured === true,
    manageable: payload.manageable === true,
    shared_reference: payload.shared_reference === true,
    credential_revision: revision,
    runtime_active: payload.runtime_active === true,
    activation_required: ['agent_restart', 'agent_idle'].includes(payload.activation_required)
      ? payload.activation_required : null,
  };
  if (typeof payload.activation_waiting === 'boolean') {
    result.activation_waiting = payload.activation_status === 'pending'
      && payload.activation_required === 'agent_idle' && payload.activation_waiting === true;
  }
  if (typeof payload.activation_retry_allowed === 'boolean') {
    result.activation_retry_allowed = payload.activation_status === 'pending'
      && payload.activation_retry_allowed === true;
  }
  if (['unconfigured', 'inactive', 'pending', 'activating', 'connecting', 'connected', 'user_required']
    .includes(payload.activation_status)) {
    result.activation_status = payload.activation_status;
    result.inbound_connected = payload.inbound_connected === true;
    result.outbound_connected = payload.outbound_connected === true;
    result.bidirectional_ready = result.configured && result.runtime_active
      && result.authorized_user_configured
      && result.activation_status === 'connected'
      && result.inbound_connected && result.outbound_connected
      && payload.bidirectional_ready === true;
  }
  if (payload.connection_reason === 'bot_identity_mismatch' && !result.bidirectional_ready) {
    result.connection_reason = 'bot_identity_mismatch';
  }
  const lifecycle = String(payload.activation_lifecycle_id || '').trim();
  if (/^[A-Za-z0-9_.:-]{1,160}$/u.test(lifecycle)) result.activation_lifecycle_id = lifecycle;
  const operation = String(payload.activation_operation_id || '').trim();
  if (/^[0-9a-f]{32}$/u.test(operation)) result.activation_operation_id = operation;
  if (['AGENT_BUSY', 'telegram_activation_unavailable', 'credential_state_changed', 'telegram_activation_wait_expired']
    .includes(payload.activation_error_code)) {
    result.activation_error_code = payload.activation_error_code;
  }
  const mirrorPolicy = String(payload.mirror_policy || '').trim().toLowerCase();
  const mirrorRevision = String(payload.mirror_policy_revision || '').trim().toLowerCase();
  if (TELEGRAM_MIRROR_POLICIES.includes(mirrorPolicy)
      && /^[0-9a-f]{64}$/u.test(mirrorRevision)) {
    result.mirror_policy = mirrorPolicy;
    result.mirror_policy_revision = mirrorRevision;
    result.instance_mirror_enabled = payload.instance_mirror_enabled === true;
    result.resolved_mirror_enabled = payload.resolved_mirror_enabled === true;
    result.mirror_delivery_ready = result.configured && result.runtime_active
      && result.authorized_user_configured && result.outbound_connected === true
      && payload.mirror_delivery_ready === true;
  }
  if (typeof payload.replaced === 'boolean') result.replaced = payload.replaced;
  if (typeof payload.disconnected === 'boolean') result.disconnected = payload.disconnected;
  if (typeof payload.runtime_disconnect_confirmed === 'boolean') {
    result.runtime_disconnect_confirmed = payload.runtime_disconnect_confirmed;
  }
  const bot = publicBot(payload.verified_bot);
  if (bot) result.verified_bot = bot;
  if (payload.warning_code === 'credential_saved_durability_unconfirmed') {
    result.warning_code = payload.warning_code;
  }
  if (payload.warning_code === 'mirror_policy_saved_durability_unconfirmed') {
    result.warning_code = payload.warning_code;
  }
  if (payload.warning_code === 'credential_removed_durability_unconfirmed') {
    result.warning_code = payload.warning_code;
  }
  if (payload.warning_code === 'runtime_disconnect_unconfirmed') {
    result.warning_code = payload.warning_code;
  }
  if (Array.isArray(payload.warning_codes) && payload.warning_codes.length
      && payload.warning_codes.every((code) => typeof code === 'string'
        && /^[a-z0-9_]{1,80}$/u.test(code))) {
    result.warning_codes = [...new Set(payload.warning_codes)];
    if (!result.warning_code && result.warning_codes.length) {
      result.warning_code = result.warning_codes[0];
    }
  }
  if (payload.warning_code === 'mirror_policy_saved_durability_unconfirmed') {
    result.warning_code = payload.warning_code;
  }
  if (payload.mirror_policy_updated === true) result.mirror_policy_updated = true;
  return result;
}

export async function getAgentTelegramCredentialViaBridge({
  bridgeRequest,
  agentId,
  debugLog,
}) {
  const normalizedId = String(agentId || '').trim();
  if (!normalizedId) {
    return {
      status: 400,
      payload: {
        ok: false,
        error_code: 'invalid_agent_id',
        error: SAFE_ERROR_MESSAGES.invalid_agent_id,
      },
    };
  }
  const response = await bridgeRequest(
    `/api/admin/agents/${encodeURIComponent(normalizedId)}/telegram-credential`,
    { method: 'GET', cache: 'no-store' },
  );
  const upstream = await response.json().catch(() => ({}));
  const payload = publicTelegramCredentialPayload(upstream, response.status);
  debugLog?.record('agent.telegram_credential.status', {
    agent_id: normalizedId,
    status: response.status,
    error_code: payload.ok ? null : payload.error_code,
  });
  return { status: response.status, payload };
}

export async function replaceAgentTelegramCredentialViaBridge({
  bridgeRequest,
  agentId,
  body,
  debugLog,
}) {
  const normalizedId = String(agentId || '').trim();
  if (!normalizedId) {
    return {
      status: 400,
      payload: {
        ok: false,
        error_code: 'invalid_agent_id',
        error: SAFE_ERROR_MESSAGES.invalid_agent_id,
      },
    };
  }
  debugLog?.record('agent.telegram_credential.replace_requested', {
    agent_id: normalizedId,
    replace_existing: body?.replace_existing === true,
  });
  const response = await bridgeRequest(
    `/api/admin/agents/${encodeURIComponent(normalizedId)}/telegram-credential`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    },
  );
  const upstream = await response.json().catch(() => ({}));
  const payload = publicTelegramCredentialPayload(upstream, response.status);
  debugLog?.record(
    payload.ok
      ? 'agent.telegram_credential.replace_succeeded'
      : 'agent.telegram_credential.replace_rejected',
    {
      agent_id: normalizedId,
      status: response.status,
      error_code: payload.ok ? null : payload.error_code,
    },
  );
  return { status: response.status, payload };
}

export async function activateAgentTelegramCredentialViaBridge({
  bridgeRequest, agentId, body, debugLog,
}) {
  const normalizedId = String(agentId || '').trim();
  const sanitized = sanitizeTelegramActivationBody(body);
  if (!normalizedId || !sanitized) {
    return { status: 400, payload: { ok: false, error_code: 'invalid_request',
      error: SAFE_ERROR_MESSAGES.invalid_request } };
  }
  const response = await bridgeRequest(
    `/api/admin/agents/${encodeURIComponent(normalizedId)}/telegram-activation`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sanitized), cache: 'no-store' },
  );
  const upstream = await response.json().catch(() => ({}));
  const payload = publicTelegramCredentialPayload(upstream, response.status);
  debugLog?.record('agent.telegram_credential.activation', {
    agent_id: normalizedId, status: response.status, error_code: payload.ok ? null : payload.error_code,
  });
  return { status: response.status, payload };
}

export async function disconnectAgentTelegramCredentialViaBridge({
  bridgeRequest,
  agentId,
  body,
  debugLog,
}) {
  const normalizedId = String(agentId || '').trim();
  const sanitized = sanitizeTelegramDisconnectBody(body);
  if (!normalizedId || !sanitized) {
    return {
      status: 400,
      payload: {
        ok: false,
        error_code: 'invalid_request',
        error: SAFE_ERROR_MESSAGES.invalid_request,
      },
    };
  }
  debugLog?.record('agent.telegram_credential.disconnect_requested', {
    agent_id: normalizedId,
  });
  const response = await bridgeRequest(
    `/api/admin/agents/${encodeURIComponent(normalizedId)}/telegram-disconnect`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sanitized),
      cache: 'no-store',
    },
  );
  const upstream = await response.json().catch(() => ({}));
  const payload = publicTelegramCredentialPayload(upstream, response.status);
  debugLog?.record(
    payload.ok
      ? 'agent.telegram_credential.disconnect_succeeded'
      : 'agent.telegram_credential.disconnect_rejected',
    {
      agent_id: normalizedId,
      status: response.status,
      error_code: payload.ok ? null : payload.error_code,
    },
  );
  return { status: response.status, payload };
}

export async function updateAgentTelegramMirrorPolicyViaBridge({
  bridgeRequest,
  agentId,
  body,
  debugLog,
}) {
  const normalizedId = String(agentId || '').trim();
  if (!normalizedId) {
    return {
      status: 400,
      payload: {
        ok: false,
        error_code: 'invalid_agent_id',
        error: SAFE_ERROR_MESSAGES.invalid_agent_id,
      },
    };
  }
  debugLog?.record('agent.telegram_mirror_policy.update_requested', {
    agent_id: normalizedId,
    policy: body?.policy,
  });
  const response = await bridgeRequest(
    `/api/admin/agents/${encodeURIComponent(normalizedId)}/telegram-mirror-policy`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    },
  );
  const upstream = await response.json().catch(() => ({}));
  const payload = publicTelegramCredentialPayload(upstream, response.status);
  debugLog?.record(
    payload.ok
      ? 'agent.telegram_mirror_policy.update_succeeded'
      : 'agent.telegram_mirror_policy.update_rejected',
    {
      agent_id: normalizedId,
      policy: payload.ok ? payload.mirror_policy : body?.policy,
      status: response.status,
      error_code: payload.ok ? null : payload.error_code,
    },
  );
  return { status: response.status, payload };
}
