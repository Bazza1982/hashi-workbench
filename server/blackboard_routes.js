import express from 'express';

import { CAPTURE_FOREIGN, CAPTURE_WAIT_MS, createCaptureRequests } from './blackboard_capture.js';

// Workbench-side proxy for the Blackboard REST surface. The browser only talks
// to its own origin; this router forwards to the active HASHI connection through
// the same gateway the HAL proxy uses (no new port, no new credentials).
//
// The HASHI side (card 443e8388) may not be deployed yet: every failure is
// answered as a machine-readable `error_code` so the mode can degrade honestly
// instead of showing a stack trace.

const MAX_BODY = '128kb';

function idSegment(value) {
  const text = String(value || '');
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(text) && !text.includes('..') ? text : '';
}

function connectionIdOf(source) {
  const value = typeof source === 'function' ? source() : source;
  if (!value) return '';
  if (typeof value === 'string') return value;
  return String(value.id || value.connection_id || '');
}

function unavailable(res, detail = 'blackboard_backend_unavailable') {
  return res.status(503).json({ ok: false, error_code: detail });
}

export function createBlackboardRouter({
  gateway,
  getActiveConnection,
  listConnections = () => [],
  debugLog = { record: () => {} },
  captureRequests = createCaptureRequests(),
  captureWaitMs = CAPTURE_WAIT_MS,
} = {}) {
  // Audio ids HASHI writes are short hex names with an extension.
  const AUDIO_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/u;

  const router = express.Router();
  const json = express.json({ limit: MAX_BODY });

  // Binding: every Blackboard request names the HASHI instance the board was
  // opened on, and the router resolves *that* instance to its own connection.
  // A later connection switch therefore cannot redirect a read, a state report
  // or a sentence to another instance, and a document that comes back from a
  // different instance is refused instead of rendered under the wrong name.
  // Real connection records carry id/display_name/remote_url/enabled only; the
// HASHI instance name lives in the gateway's verified identity. A deep link
// that names an instance therefore resolves through the same verification the
// HAL proxy uses instead of trusting fields the registry does not have.
async function matchVerifiedInstance(connections, wanted) {
  const list = Array.isArray(connections) ? connections : [];
  const name = String(wanted || '').trim().toLowerCase();
  if (!name) return null;
  if (!gateway || typeof gateway.verifiedInstanceId !== 'function') return null;
  for (const connection of list) {
    if (!connection || connection.enabled === false) continue;
    const identity = await gateway.verifiedInstanceId(connection.id).catch(() => null);
    // HASHI publishes its instance id in its own casing ("HASHI3") while a deep
    // link may use another. Both sides are normalised, exactly like instanceMatches.
    if (identity && String(identity).trim().toLowerCase() === name) return connection;
  }
  return null;
}

function instanceMatches(connection, wanted) {
    const name = String(wanted || '').trim().toLowerCase();
    if (!name) return false;
    return ['id', 'display_name', 'instance', 'instance_id', 'hashi_instance_id']
      .map((key) => (connection ? connection[key] : ''))
      .filter((value) => typeof value === 'string' && value.trim())
      .some((value) => value.trim().toLowerCase() === name);
  }

  async function bindInstance(req, res, next) {
    const raw = req.method === 'GET'
      ? (req.query && req.query.instance)
      : ((req.body && req.body.instance) || (req.query && req.query.instance));
    const wanted = String(raw || '').trim();
    req.blackboardInstance = wanted;
    // Binding narrows *which* connection; it never invents one. With no HASHI
    // connection selected the proxy still answers the machine-readable 503.
    if (!connectionIdOf(getActiveConnection)) {
      return res.status(503).json({ ok: false, error_code: 'blackboard_backend_unavailable' });
    }
    if (!wanted) {
      return res.status(400).json({ ok: false, error_code: 'blackboard_instance_required' });
    }
    const connections = typeof listConnections === 'function' ? listConnections() : [];
    let match = (Array.isArray(connections) ? connections : []).find((c) => instanceMatches(c, wanted));
    if (!match) match = await matchVerifiedInstance(connections, wanted);
    if (!match) {
      return res.status(409).json({ ok: false, error_code: 'blackboard_instance_unknown', instance: wanted });
    }
    req.blackboardInstance = wanted;
    req.blackboardConnectionId = match.id;
    if (req.body && typeof req.body === 'object' && 'instance' in req.body) delete req.body.instance;
    const send = res.json.bind(res);
    res.json = (payload) => {
      const doc = payload && typeof payload === 'object' ? (payload.blackboard || payload) : null;
      const owner = doc && typeof doc === 'object' && typeof doc.instance === 'string' ? doc.instance : '';
      if (res.statusCode < 400 && owner && owner.trim().toLowerCase() !== wanted.toLowerCase()) {
        res.status(409);
        return send({ ok: false, error_code: 'blackboard_instance_mismatch', instance: wanted, board_instance: owner });
      }
      return send(payload);
    };
    return next();
  }

  // A picture taken by a board that was really open is real even when HASHI
  // cannot store it yet (that route belongs to the HASHI side). The caller that
  // asked for the picture still gets it, together with the reason it was not
  // stored; only a plain screenshot send keeps the old hard-failure answers.
  const settledOr = (res, status, code) => {
    const requestId = res.locals.blackboardCaptureRequestId;
    if (requestId) {
      return res.status(200).json({ ok: true, request_id: requestId, forwarded: false, error_code: code });
    }
    return res.status(status).json({ ok: false, error_code: code });
  };

  const forward = async (req, res, { method, path, body }) => {
    const connectionId = req.blackboardConnectionId || connectionIdOf(getActiveConnection);
    if (!connectionId || !gateway || typeof gateway.request !== 'function') {
      return settledOr(res, 503, 'blackboard_backend_unavailable');
    }
    let response;
    try {
      response = await gateway.request(
        path,
        {
          method,
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        connectionId,
      );
    } catch (error) {
      debugLog.record?.('blackboard.proxy.failed', {
        path,
        exception_type: error && error.name ? error.name : 'Error',
      });
      return settledOr(res, 503, 'blackboard_backend_unavailable');
    }
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (response.status === 404) {
      return settledOr(res, 404, 'blackboard_not_found');
    }
    if (!response.ok) {
      const code = (payload && (payload.error_code || payload.code)) || `blackboard_http_${response.status}`;
      return settledOr(res, response.status, String(code));
    }
    if (payload === null) {
      return settledOr(res, 502, 'blackboard_invalid_response');
    }
    return res.status(200).json(payload);
  };

  // A list that names an instance is answered by *that* instance, exactly like
  // every other Blackboard request. Without a name the old behaviour stands and
  // the active connection answers.
  function bindInstanceIfAsked(req, res, next) {
    const raw = req.query && req.query.instance;
    if (!String(raw || '').trim()) return next();
    return bindInstance(req, res, next);
  }

  router.get('/', bindInstanceIfAsked, (req, res) => {
    const query = new URLSearchParams();
    const agent = String(req.query.agent || '');
    const sessionId = String(req.query.session_id || '');
    if (agent) query.set('agent', agent);
    if (sessionId) query.set('session_id', sessionId);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return forward(req, res, { method: 'GET', path: `/api/v1/blackboards${suffix}` });
  });

  router.get('/:blackboardId', bindInstance, (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    return forward(req, res, { method: 'GET', path: `/api/v1/blackboards/${encodeURIComponent(blackboardId)}` });
  });

  router.delete('/:blackboardId', bindInstance, (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    return forward(req, res, { method: 'DELETE', path: `/api/v1/blackboards/${encodeURIComponent(blackboardId)}` });
  });

  router.post('/:blackboardId/state', json, bindInstance, (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    const state = req.body && typeof req.body === 'object' ? req.body.state : null;
    const events = Array.isArray(req.body.events) ? req.body.events.slice(0, 20) : [];
    // A report either carries a state this document really changed, or only
    // named events. An events-only report must not carry a state: this page's
    // copy is older than whatever HASHI holds (another viewer may have saved
    // since) and sending it would overwrite that newer save.
    if ((state === undefined || state === null) && events.length === 0) {
      return res.status(400).json({ ok: false, error_code: 'blackboard_state_required' });
    }
    return forward(req, res, {
      method: 'POST',
      path: `/api/v1/blackboards/${encodeURIComponent(blackboardId)}/state`,
      body: state === undefined || state === null ? { events } : { state, events },
    });
  });

  // HASHI answers synthesis with a URL relative to its own origin
  // ("/api/v1/.../audio/<id>.ogg"); the page plays it from this origin, so the
  // read has to travel the same connection and instance binding as the rest of
  // the surface instead of 404ing here.
  router.get('/:blackboardId/audio/:file', bindInstance, async (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    const file = String(req.params.file || '');
    if (!AUDIO_FILE.test(file) || file.includes('..')) {
      return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_audio' });
    }
    const path = `/api/v1/blackboards/${encodeURIComponent(blackboardId)}/audio/${encodeURIComponent(file)}`;
    const connectionId = req.blackboardConnectionId || connectionIdOf(getActiveConnection);
    if (!connectionId || typeof gateway.request !== 'function') return unavailable(res);
    let response;
    try {
      response = await gateway.request(path, { method: 'GET', headers: { Accept: 'audio/*' } }, connectionId);
    } catch (error) {
      debugLog.record?.('blackboard.proxy.failed', {
        path,
        exception_type: error && error.name ? error.name : 'Error',
      });
      return unavailable(res);
    }
    if (response.status === 404) {
      return res.status(404).json({ ok: false, error_code: 'blackboard_audio_not_found' });
    }
    if (!response.ok) {
      return res.status(response.status).json({ ok: false, error_code: `blackboard_http_${response.status}` });
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) return res.status(502).json({ ok: false, error_code: 'blackboard_invalid_response' });
    res.status(200);
    res.set('Content-Type', String(response.headers?.get?.('content-type') || 'audio/ogg'));
    res.set('Cache-Control', 'private, max-age=300');
    res.set('Content-Length', String(bytes.length));
    return res.end(bytes);
  });

  router.post('/:blackboardId/tts', json, bindInstance, (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    const text = String((req.body && req.body.text) || '');
    if (!text.trim()) return res.status(400).json({ ok: false, error_code: 'blackboard_tts_text_required' });
    return forward(req, res, {
      method: 'POST',
      path: `/api/v1/blackboards/${encodeURIComponent(blackboardId)}/tts`,
      body: {
        text: text.slice(0, 2000),
        language: String((req.body && req.body.language) || ''),
        voice: String((req.body && req.body.voice) || ''),
      },
    });
  });

  // A picture the board took of itself (card 0e7d9182). The frame is the only
  // party that can read its own pixels, so it hands the host a data URL; a board
  // that cannot be captured sends `null` plus the reason and the Agent is told so
  // On-demand capture: an Agent wants one picture of a board that is open *right
  // now*. The request parks until the page showing that board claims it, so a
  // board that is not open is reported as such instead of being answered with a
  // picture of some other board (or of nothing).
  router.post('/:blackboardId/capture-requests', bindInstance, (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    const request = captureRequests.open({ blackboardId, instance: req.blackboardInstance });
    return res.status(202).json({ ok: true, request_id: request.requestId, expires_in_ms: request.expiresInMs });
  });

  router.get('/:blackboardId/capture-requests', bindInstance, (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    // The mounted page asks what to capture; an empty id means "nothing waiting".
    const claim = captureRequests.pending({ blackboardId, instance: req.blackboardInstance });
    return res.status(200).json({ ok: true, request_id: claim.requestId });
  });

  router.get('/:blackboardId/capture-requests/:requestId', bindInstance, async (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    const wait = String((req.query && req.query.wait) || '') === '1';
    const answer = wait
      ? await captureRequests.waitFor(req.params.requestId, captureWaitMs, {
        blackboardId,
        instance: req.blackboardInstance,
      })
      : captureRequests.read(req.params.requestId, { blackboardId, instance: req.blackboardInstance });
    return res.status(200).json({ ok: answer.status === 'ready', ...answer });
  });

  // One request for an Agent that wants a picture now (card 0e7d9182, round 4):
  // opening the request and waiting for the page are the same call, so the Agent
  // side cannot drift between two steps and does not poll Workbench itself.
  router.post('/:blackboardId/capture', bindInstance, async (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    const request = captureRequests.open({ blackboardId, instance: req.blackboardInstance });
    const answer = await captureRequests.waitFor(request.requestId, captureWaitMs, {
      blackboardId,
      instance: req.blackboardInstance,
    });
    // This caller has its answer now: forget the request, or a board opened a
    // moment later claims a dead one and photographs itself for nobody.
    captureRequests.close(request.requestId);
    return res.status(200).json({
      ok: answer.status === 'ready' && Boolean(answer.screenshot),
      request_id: request.requestId,
      status: answer.status,
      screenshot: answer.screenshot,
      reason: answer.reason,
    });
  });

  // instead of receiving a stale or blank image. This route only validates and
  // forwards — the picture never touches disk here.
  router.post('/:blackboardId/screenshot', express.json({ limit: '6mb' }), bindInstance, (req, res) => {
    const blackboardId = idSegment(req.params.blackboardId);
    if (!blackboardId) return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_id' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const requestId = String(body.request_id || '').slice(0, 64);
    const raw = typeof body.screenshot === 'string' ? body.screenshot.trim() : '';
    if (raw && !/^data:image\/(?:png|jpeg|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(raw)) {
      return res.status(400).json({ ok: false, error_code: 'blackboard_invalid_screenshot' });
    }
    if (raw.length > 4 * 1024 * 1024) {
      return res.status(413).json({ ok: false, error_code: 'blackboard_screenshot_too_large' });
    }
    // The page settled the request it claimed: answer that caller even when
    // HASHI cannot store a picture yet.
    const settled = requestId
      ? captureRequests.settle({
        requestId,
        blackboardId,
        instance: req.blackboardInstance,
        screenshot: raw || null,
        reason: String(body.reason || '').slice(0, 64),
      })
      : null;
    if (settled === CAPTURE_FOREIGN) {
      // The id belongs to another board (or instance): refuse it here, so the
      // picture is never filed as an answer that page never asked for.
      return res.status(409).json({ ok: false, error_code: 'blackboard_capture_request_foreign' });
    }
    if (settled) res.locals.blackboardCaptureRequestId = requestId;

    return forward(req, res, {
      method: 'POST',
      path: `/api/v1/blackboards/${encodeURIComponent(blackboardId)}/screenshot`,
      body: {
        request_id: String(body.request_id || '').slice(0, 64),
        screenshot: raw || null,
        reason: String(body.reason || '').slice(0, 64),
      },
    });
  });

  return router;
}
