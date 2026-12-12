import express from 'express';

// Workbench-side proxy for the HASHI supervision surface. The browser only
// talks to its own origin; this router forwards to the HASHI instance the page
// was opened on, through the same gateway the HAL proxy uses.
//
// Nothing here decides what supervision means: HASHI validates every write and
// owns the snapshot. The router only binds the instance and turns transport
// failures into machine-readable codes so the console can degrade honestly.

const MAX_BODY = '128kb';

function text(value, limit = 80) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > limit ? '' : trimmed;
}

function connectionIdOf(source) {
  const value = typeof source === 'function' ? source() : source;
  if (!value) return '';
  if (typeof value === 'string') return value;
  return String(value.id || value.connection_id || '');
}

const KEYS = ['id', 'display_name', 'instance', 'instance_id', 'hashi_instance_id'];

function matchesInstance(connection, name) {
  if (!connection || !name) return false;
  return KEYS
    .map((key) => connection[key])
    .filter((value) => typeof value === 'string' && value.trim())
    .some((value) => value.trim().toLowerCase() === name);
}

// Writes the console can reach. HASHI owns the payload shape; the router only
// forwards to the matching path, so a new HASHI route cannot be hit by accident.
const FORWARD = [
  { method: 'post', local: '/switches', remote: '/api/v1/supervision/switches' },
  { method: 'post', local: '/invite', remote: '/api/v1/supervision/invite' },
  { method: 'post', local: '/pair', remote: '/api/v1/supervision/pair' },
  { method: 'post', local: '/dispatch', remote: '/api/v1/supervision/dispatch' },
  { method: 'delete', local: '/management', remote: '/api/v1/supervision/management' },
];

export function createSupervisionRouter({
  gateway,
  getActiveConnection,
  listConnections = () => [],
  debugLog = { record: () => {} },
} = {}) {
  const router = express.Router();
  const json = express.json({ limit: MAX_BODY });

  function bindInstance(req, res) {
    const raw = req.query.instance || (req.body && req.body.instance) || req.get('x-hashi-instance') || '';
    const wanted = text(raw);
    if (!wanted) {
      res.status(400).json({ ok: false, error_code: 'supervision_instance_required' });
      return null;
    }
    const wantedLower = wanted.toLowerCase();
    const connections = (listConnections() || []).filter(Boolean);
    const byAlias = connections.find((entry) => matchesInstance(entry, wantedLower));
    const activeId = connectionIdOf(getActiveConnection);
    if (byAlias) return String(byAlias.id || byAlias.connection_id || activeId || '');
    if (activeId && (activeId.toLowerCase() === wantedLower || matchesInstance(connections.find((entry) => String(entry.id || '') === activeId), wantedLower))) {
      return activeId;
    }
    debugLog.record('supervision.instance.unknown', { instance: wanted });
    res.status(409).json({ ok: false, error_code: 'supervision_instance_unknown' });
    return null;
  }

  async function forward(req, res, connectionId, path, method, query = '') {
    if (!connectionId || !gateway || typeof gateway.request !== 'function') {
      return res.status(503).json({ ok: false, error_code: 'supervision_backend_unavailable' });
    }
    let response;
    try {
      const init = { method, headers: { Accept: 'application/json' } };
      if (method !== 'GET' && method !== 'DELETE') {
        init.headers['Content-Type'] = 'application/json';
        const body = { ...(req.body || {}) };
        delete body.instance;
        init.body = JSON.stringify(body);
      }
      response = await gateway.request(query ? path + '?' + query : path, init, connectionId);
    } catch (error) {
      debugLog.record('supervision.request.failed', { path, message: String((error && error.message) || error) });
      return res.status(502).json({ ok: false, error_code: 'supervision_backend_unreachable' });
    }
    const payload = await response.text();
    let parsed = null;
    try {
      parsed = JSON.parse(payload);
    } catch (error) {
      parsed = null;
    }
    if (!response.ok) {
      // Pass HASHI's own refusal through: the console shows its wording and the
      // reviewer keeps the real status.
      if (parsed && typeof parsed === 'object') return res.status(response.status).json(parsed);
      return res.status(502).json({ ok: false, error_code: 'supervision_response_invalid', status: response.status });
    }
    if (!parsed || typeof parsed !== 'object') {
      return res.status(502).json({ ok: false, error_code: 'supervision_response_invalid', status: response.status });
    }
    return res.status(200).json(parsed);
  }

  router.get('/', async (req, res) => {
    const connectionId = bindInstance(req, res);
    if (!connectionId) return undefined;
    return forward(req, res, connectionId, '/api/v1/supervision', 'GET');
  });

  // Reports read one window of the summary. HASHI owns the window bounds and the
  // wording it refuses with, so the value goes through untouched.
  router.get('/summary', async (req, res) => {
    const connectionId = bindInstance(req, res);
    if (!connectionId) return undefined;
    const raw = String(req.query.window ?? '').trim();
    const query = raw ? 'window=' + encodeURIComponent(raw) : '';
    return forward(req, res, connectionId, '/api/v1/supervision/summary', 'GET', query);
  });

  for (const entry of FORWARD) {
    router[entry.method](entry.local, json, async (req, res) => {
      const connectionId = bindInstance(req, res);
      if (!connectionId) return undefined;
      return forward(req, res, connectionId, entry.remote, entry.method.toUpperCase());
    });
  }

  router.post('/managed/:instance/removal', json, async (req, res) => {
    const target = text(req.params.instance);
    if (!target) return res.status(400).json({ ok: false, error_code: 'supervision_instance_required' });
    const connectionId = bindInstance(req, res);
    if (!connectionId) return undefined;
    return forward(req, res, connectionId, `/api/v1/supervision/managed/${encodeURIComponent(target)}/removal`, 'POST');
  });

  return router;
}

export default createSupervisionRouter;