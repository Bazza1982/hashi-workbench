/**
 * Narrow Workbench proxy for HERV3 Provider administration.
 *
 * API keys travel only in request bodies. They are never logged, never placed
 * in URLs, and never echoed back: HASHI owns validation and persistence, and
 * every response is re-shaped here so a key cannot leak through this hop even
 * if upstream returned one by mistake.
 */

export const HER_PROVIDER_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/u;

export const HER_PROVIDER_BODY_FIELDS = Object.freeze([
  'name',
  'engine',
  'base_url',
  'api_key',
  'models',
  'default_model',
  'fast_model',
  'pro_model',
  'efforts',
  'model_efforts',
  'default_reasoning',
  'default_effort',
  'reasoning_style',
  'status',
  'clear_secret',
]);

export const HER_PROVIDER_TEST_FIELDS = Object.freeze([
  'name',
  'provider',
  'engine',
  'base_url',
  'api_key',
  'default_model',
]);

const SAFE_ERROR_MESSAGES = Object.freeze({
  admin_auth_failed: 'HASHI rejected the Provider request.',
  invalid_provider_name: 'Provider names use 2-64 characters of a-z, 0-9, dot, underscore or dash.',
  invalid_provider_engine: 'Choose a supported Provider engine.',
  invalid_provider: 'The Provider settings are not valid.',
  provider_not_found: 'That Provider no longer exists.',
  config_conflict: 'The configuration changed meanwhile. Reload and try again.',
  her_provider_unavailable: 'HERV3 Provider settings are unavailable on this instance.',
  provider_unreachable: 'The endpoint did not answer.',
  provider_not_verified: 'The endpoint answered but no model list was confirmed.',
  provider_unauthorized: 'The endpoint rejected the credential.',
  provider_test_failed: 'The connection test failed.',
});

function safeErrorCode(value) {
  const code = String(value || '').trim();
  return /^[a-z0-9_]{1,80}$/u.test(code) ? code : 'provider_request_failed';
}

function trimmed(value, limit) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length > limit) return null;
  return text;
}

function stringList(value, limit = 200, max = 200) {
  if (!Array.isArray(value) || value.length > max) return null;
  const out = [];
  for (const item of value) {
    const text = trimmed(item, limit);
    if (text === null) return null;
    if (text) out.push(text);
  }
  return out;
}

function effortMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const [key, tiers] of Object.entries(value)) {
    const model = trimmed(key, 200);
    const list = stringList(tiers, 40, 40);
    if (!model || list === null) return null;
    out[model] = list;
  }
  return out;
}

/**
 * Validate and narrow a create/update body.
 *
 * Returns `null` when the shape is not acceptable; the caller answers 400 and
 * nothing is forwarded. `api_key` may be absent (edit keeps the stored key) but
 * must be a string when present. It is never echoed in any response.
 */
export function sanitizeHerProviderBody(raw, { requireName = false, requireEngine = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Object.keys(raw).some((key) => !HER_PROVIDER_BODY_FIELDS.includes(key))) return null;

  const body = {};

  if (raw.name !== undefined) {
    const name = trimmed(raw.name, 64).toLowerCase();
    if (!name || !HER_PROVIDER_NAME_PATTERN.test(name)) return null;
    body.name = name;
  } else if (requireName) {
    return null;
  }

  if (raw.engine !== undefined) {
    const engine = trimmed(raw.engine, 64).toLowerCase();
    if (!engine) return null;
    body.engine = engine;
  } else if (requireEngine) {
    return null;
  }

  if (raw.base_url !== undefined) {
    const baseUrl = trimmed(raw.base_url, 500);
    if (baseUrl === null) return null;
    body.base_url = baseUrl;
  }

  if (raw.api_key !== undefined) {
    const apiKey = trimmed(raw.api_key, 512);
    if (apiKey === null) return null;
    if (apiKey) body.api_key = apiKey;
  }

  for (const field of ['models', 'efforts']) {
    if (raw[field] === undefined) continue;
    const list = stringList(raw[field]);
    if (list === null) return null;
    body[field] = list;
  }

  if (raw.model_efforts !== undefined) {
    const mapped = effortMap(raw.model_efforts);
    if (mapped === null) return null;
    body.model_efforts = mapped;
  }

  for (const field of ['default_model', 'fast_model', 'pro_model', 'default_reasoning', 'default_effort']) {
    if (raw[field] === undefined) continue;
    const value = trimmed(raw[field], 200);
    if (value === null) return null;
    body[field] = value;
  }

  for (const field of ['reasoning_style', 'status']) {
    if (raw[field] === undefined) continue;
    const value = trimmed(raw[field], 40).toLowerCase();
    if (!value) return null;
    body[field] = value;
  }

  if (raw.clear_secret !== undefined) {
    // Clearing a stored key is its own explicit action; a blank api_key must
    // keep meaning "keep the stored key". Sending both is ambiguous.
    if (raw.clear_secret !== true) return null;
    if (body.api_key !== undefined) return null;
    body.clear_secret = true;
  }

  return body;
}

export function sanitizeHerProviderTestBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Object.keys(raw).some((key) => !HER_PROVIDER_TEST_FIELDS.includes(key))) return null;
  const engine = trimmed(raw.engine, 64);
  const baseUrl = trimmed(raw.base_url, 500);
  if (!engine || !baseUrl) return null;
  const body = { engine: engine.toLowerCase(), base_url: baseUrl };
  const apiKey = raw.api_key === undefined ? '' : trimmed(raw.api_key, 512);
  if (apiKey === null) return null;
  if (apiKey) body.api_key = apiKey;
  for (const field of ['name', 'provider', 'default_model']) {
    if (raw[field] === undefined) continue;
    const value = trimmed(raw[field], 200);
    if (!value) continue;
    body[field] = value;
  }
  return body;
}

function sanitizeProviderView(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const view = {};
  // Explicit allow-list: anything not named here (api_key, secret, any future
  // credential field) is dropped rather than passed through.
  view.name = String(value.name || '').slice(0, 64);
  view.engine = String(value.engine || '').slice(0, 64);
  view.base_url = String(value.base_url || '').slice(0, 500);
  view.models = Array.isArray(value.models) ? value.models.slice(0, 200).map((m) => String(m).slice(0, 200)) : [];
  for (const field of ['default_model', 'fast_model', 'pro_model', 'default_reasoning', 'reasoning_style']) {
    if (typeof value[field] === 'string' && value[field]) view[field] = value[field].slice(0, 200);
  }
  view.efforts = Array.isArray(value.efforts) ? value.efforts.slice(0, 40).map((e) => String(e).slice(0, 40)) : [];
  view.status = String(value.status || 'stable').slice(0, 20);
  view.secret_configured = value.secret_configured === true;
  return view;
}

function failure(status, code) {
  const errorCode = safeErrorCode(code);
  return {
    ok: false,
    error_code: errorCode,
    error: SAFE_ERROR_MESSAGES[errorCode] || `Provider request failed (HTTP ${Number(status) || 500}).`,
  };
}

export function publicHerProviderListPayload(payload, status) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.ok !== true) {
    const raw = String(payload?.error_code || '').trim();
    return failure(status, Number(status) === 404 && !raw ? 'her_provider_unavailable' : raw);
  }
  const providers = Array.isArray(payload.providers) ? payload.providers : [];
  return {
    ok: true,
    schema_version: 1,
    providers: providers.map(sanitizeProviderView).filter(Boolean),
    engines: Array.isArray(payload.engines) ? payload.engines.map((v) => String(v).slice(0, 64)) : [],
    reasoning_styles: Array.isArray(payload.reasoning_styles)
      ? payload.reasoning_styles.map((v) => String(v).slice(0, 40)) : [],
    statuses: Array.isArray(payload.statuses) ? payload.statuses.map((v) => String(v).slice(0, 20)) : [],
  };
}

export function publicHerProviderMutationPayload(payload, status) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.ok !== true) {
    const raw = String(payload?.error_code || '').trim();
    return failure(status, Number(status) === 404 && !raw ? 'provider_not_found' : raw);
  }
  const result = {
    ok: true,
    schema_version: 1,
    requires_worker_restart: payload.requires_worker_restart === true,
  };
  if (typeof payload.deleted === 'string') result.deleted = payload.deleted.slice(0, 64);
  if (typeof payload.created === 'boolean') result.created = payload.created;
  const provider = sanitizeProviderView(payload.provider);
  if (provider) result.provider = provider;
  return result;
}

export function publicHerProviderTestPayload(payload, status) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return failure(status, 'provider_test_failed');
  }
  const result = {
    ok: payload.ok === true,
    reachable: payload.reachable === true,
    verified: payload.verified === true,
    latency_ms: Number.isFinite(Number(payload.latency_ms)) ? Number(payload.latency_ms) : null,
    models: Array.isArray(payload.models)
      ? payload.models.slice(0, 500).map((m) => (typeof m === 'string' ? m.slice(0, 200) : '')).filter(Boolean)
      : [],
  };
  for (const field of ['engine', 'base_url', 'model_source', 'credential_source']) {
    if (typeof payload[field] === 'string' && payload[field]) result[field] = payload[field].slice(0, 500);
  }
  if (!result.ok) {
    const code = safeErrorCode(payload.error_code);
    result.error_code = code;
    result.error = SAFE_ERROR_MESSAGES[code]
      || (typeof payload.error === 'string'
        ? payload.error.replace(/sk-[A-Za-z0-9_-]+/gu, '[redacted]').slice(0, 200)
        : 'The connection test failed.');
  }
  return result;
}

export async function listHerProvidersViaBridge({ bridgeRequest }) {
  const response = await bridgeRequest('/api/admin/her-providers', { method: 'GET', cache: 'no-store' });
  const upstream = await response.json().catch(() => ({}));
  return { status: response.status, payload: publicHerProviderListPayload(upstream, response.status) };
}

export async function createHerProviderViaBridge({ bridgeRequest, body }) {
  const response = await bridgeRequest('/api/admin/her-providers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const upstream = await response.json().catch(() => ({}));
  return { status: response.status, payload: publicHerProviderMutationPayload(upstream, response.status) };
}

export async function updateHerProviderViaBridge({ bridgeRequest, name, body }) {
  const response = await bridgeRequest(`/api/admin/her-providers/${encodeURIComponent(name)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const upstream = await response.json().catch(() => ({}));
  return { status: response.status, payload: publicHerProviderMutationPayload(upstream, response.status) };
}

export async function deleteHerProviderViaBridge({ bridgeRequest, name }) {
  const response = await bridgeRequest(`/api/admin/her-providers/${encodeURIComponent(name)}`, {
    method: 'DELETE',
    cache: 'no-store',
  });
  const upstream = await response.json().catch(() => ({}));
  return { status: response.status, payload: publicHerProviderMutationPayload(upstream, response.status) };
}

export async function testHerProviderViaBridge({ bridgeRequest, body }) {
  const response = await bridgeRequest('/api/admin/her-providers/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const upstream = await response.json().catch(() => ({}));
  return { status: response.status, payload: publicHerProviderTestPayload(upstream, response.status) };
}
