/**
 * Thin Workbench proxy for HASHI runtime settings (HASHI PR #460).
 *
 * The schema lives entirely on the HASHI side: Workbench forwards the fixed
 * operations to the active connection's `/api/v1/settings*` routes and echoes
 * the snapshot back. No setting key is known or hardcoded here.
 *
 * Mutations are fenced to the connection the browser saw, exactly like every
 * other mutation on this server: the request must name the active connection
 * and its scope, or the connection moved and the mutation is refused (409).
 */

const MAX_BODY_BYTES = 16 * 1024;
const UPSTREAM_TIMEOUT_MS = 15_000;

function fail(code, status = 400) {
  return Object.assign(new Error(code), { code, status });
}

/** A browser request is same-origin here: cross-site origins are refused. */
export function isSameOriginRequest(req) {
  const site = String(req?.headers?.['sec-fetch-site'] || '').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return true;
}

/**
 * PATCH body: `{ expected_revision: string|null, updates: { [key]: number } }`.
 * Only plain JSON values travel; the HASHI side owns validation and bounds.
 */
export function preparePatchBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw fail('runtime_settings_body_invalid');
  }
  const expected = body.expected_revision ?? null;
  if (expected !== null && typeof expected !== 'string') {
    throw fail('runtime_settings_body_invalid');
  }
  const updates = body.updates;
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    throw fail('runtime_settings_body_invalid');
  }
  const keys = Object.keys(updates);
  if (keys.length === 0 || keys.length > 64) {
    throw fail('runtime_settings_body_invalid');
  }
  const clean = {};
  for (const key of keys) {
    const value = updates[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw fail('runtime_settings_body_invalid');
    }
    clean[String(key).slice(0, 128)] = value;
  }
  return { expected_revision: expected, updates: clean };
}

/** Reset body: `{ expected_revision: string|null, scope: 'key'|'group'|'all', target? }`. */
export function prepareResetBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw fail('runtime_settings_body_invalid');
  }
  const expected = body.expected_revision ?? null;
  if (expected !== null && typeof expected !== 'string') {
    throw fail('runtime_settings_body_invalid');
  }
  const scope = String(body.scope ?? '');
  if (!['key', 'group', 'all'].includes(scope)) {
    throw fail('runtime_settings_reset_scope_invalid');
  }
  const target = body.target == null ? null : String(body.target);
  if (scope !== 'all' && !String(target || '').trim()) {
    throw fail('runtime_settings_reset_target_invalid');
  }
  if (target && target.length > 128) {
    throw fail('runtime_settings_reset_target_invalid');
  }
  return scope === 'all'
    ? { expected_revision: expected, scope }
    : { expected_revision: expected, scope, target: target.trim() };
}

/** Copy only the credentials the gateway layer needs; never invent any. */
export function runtimeSettingsHeaders(request, adminToken = '') {
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  const authorization = String(request?.headers?.authorization || '').trim();
  if (authorization) headers.Authorization = authorization;
  if (adminToken) headers['X-Workbench-Token'] = adminToken;
  return headers;
}

/**
 * One forward to the connected HASHI instance. Upstream status codes and the
 * error JSON pass through unchanged; only transport problems are translated.
 */
export async function forwardRuntimeSettings({ gateway, connectionId, method, path, body, headers }) {
  if (!connectionId || !gateway || typeof gateway.request !== 'function') {
    throw fail('runtime_settings_backend_unavailable', 503);
  }
  const timeout = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  let response;
  try {
    response = await gateway.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeout,
    }, connectionId);
  } catch (error) {
    if (Number(error.status)) throw error;
    throw fail('runtime_settings_backend_unavailable', 503);
  }
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) {
    const status = response.status === 404 ? 404 : (Number(response.status) || 502);
    if (payload && typeof payload === 'object') {
      // Keep the upstream error contract (error/code) but mark it as a
      // Workbench-forwarded failure so the UI can offer a graceful fallback.
      return { status, payload: { ...payload, ok: payload.ok === true, forwarded: false } };
    }
    return { status, payload: { ok: false, error_code: `runtime_settings_http_${status}` } };
  }
  if (!payload || typeof payload !== 'object') {
    throw fail('runtime_settings_invalid_response', 502);
  }
  return { status: response.status || 200, payload };
}

/**
 * Mount the three fixed routes. `connectionForRequest(req, label)` must return
 * `{ id, scope }` for the connection the browser saw (409 on a moved
 * connection), mirroring the existing mutation fencing on this server.
 */
export function registerRuntimeSettingsRoutes(app, options = {}) {
  const {
    gateway,
    connectionForRequest,
    adminTokenFor = () => '',
    debugLog = null,
  } = options;
  if (!app || typeof app.get !== 'function') return;
  const reply = (res, status, payload) => res
    .status(status)
    .set('Cache-Control', 'no-store')
    .json(payload);

  const run = async (req, res, { method, path, body }) => {
    if (!isSameOriginRequest(req)) {
      return reply(res, 403, { ok: false, error_code: 'runtime_settings_origin_denied' });
    }
    let connection;
    try {
      connection = connectionForRequest(req, 'runtime settings');
    } catch (error) {
      return reply(res, Number(error.status) || 409, { ok: false, error_code: error.code || 'runtime_settings_connection_changed' });
    }
    try {
      const headers = runtimeSettingsHeaders(req, adminTokenFor(connection.id));
      const { status, payload } = await forwardRuntimeSettings({
        gateway,
        connectionId: connection.id,
        method,
        path,
        body,
        headers,
      });
      return reply(res, status, payload);
    } catch (error) {
      debugLog?.record?.('runtime_settings.proxy_failed', {
        method,
        error_code: error?.code || 'runtime_settings_proxy_failed',
      });
      return reply(res, Number(error.status) || 503, {
        ok: false,
        error_code: error?.code || 'runtime_settings_proxy_failed',
      });
    }
  };

  app.get('/api/runtime-settings', (req, res) => run(req, res, {
    method: 'GET', path: '/api/v1/settings',
  }));

  app.patch('/api/runtime-settings', expressJsonGuard(), (req, res) => {
    let prepared;
    try { prepared = preparePatchBody(req.body); } catch (error) {
      return reply(res, Number(error.status) || 400, { ok: false, error_code: error.code });
    }
    return run(req, res, { method: 'PATCH', path: '/api/v1/settings', body: prepared });
  });

  app.post('/api/runtime-settings/reset', expressJsonGuard(), (req, res) => {
    let prepared;
    try { prepared = prepareResetBody(req.body); } catch (error) {
      return reply(res, Number(error.status) || 400, { ok: false, error_code: error.code });
    }
    return run(req, res, { method: 'POST', path: '/api/v1/settings/reset', body: prepared });
  });
}

/**
 * Bounded JSON parsing for the mutation routes only. A malformed or oversized
 * body answers 400/413 before any gateway call; oversized bodies are refused
 * rather than silently truncated (a partial settings body is not a settings
 * body).
 */
function expressJsonGuard() {
  // The parser is local on purpose: the module never depends on the caller's
  // mount order, so a malformed or oversized body cannot reach the gateway.
  return jsonParser;
}

async function jsonParser(req, res, next) {
  const length = Number(req.headers?.['content-length'] || 0);
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return res.status(413).set('Cache-Control', 'no-store')
      .json({ ok: false, error_code: 'runtime_settings_body_limit' });
  }
  const chunks = [];
  let size = 0;
  let aborted = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      aborted = true;
      req.destroy?.();
      return res.status(413).set('Cache-Control', 'no-store')
        .json({ ok: false, error_code: 'runtime_settings_body_limit' });
    }
    chunks.push(chunk);
  }
  if (aborted) return;
  if (size === 0) {
    req.body = {};
    return next();
  }
  try {
    req.body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return res.status(400).set('Cache-Control', 'no-store')
      .json({ ok: false, error_code: 'runtime_settings_body_invalid' });
  }
  return next();
}

export const __MAX_BODY_BYTES = MAX_BODY_BYTES;