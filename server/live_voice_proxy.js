/** Fixed-operation proxy for the existing normal Workbench server.
 * Inject commandConnectionKey from ./command_ui_proxy.js when mounting.
 * The existing global provenance middleware MUST run before body parsing.
 */
import express from 'express';

export function registerLiveVoiceRoutes(app, options) {
  for (const [path, entrypoint] of [['/api/live-voice/operation', 'phone'], ['/api/translate/operation', 'translate']]) {
    app.post(path, express.json({ limit: '96kb' }), createLiveVoiceProxy({ ...options, entrypoint }),
      (error, _req, res, next) => {
        if (!['entity.too.large', 'entity.parse.failed'].includes(error?.type)) return next(error);
        const large = error.type === 'entity.too.large';
        return res.set('Cache-Control', 'no-store').status(large ? 413 : 400).json({
          ok: false, error_code: large ? 'live_body_limit' : 'live_body_invalid', accepted: false,
        });
      });
  }
}
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const COMMON = ['operation', 'connection_id', 'connection_key', 'call_epoch', 'agent_id', 'session_id', 'context_generation', 'instance_id', 'instance_generation'];
const EXTRA = {
  context: [], start: ['sdp', 'idempotency_key', 'phone_revision'], resume: ['call_id', 'sdp', 'idempotency_key', 'phone_revision'], cancel_start: ['idempotency_key', 'termination_initiator', 'termination_reason'], attempt: ['idempotency_key'],
  snapshot: ['call_id'], events: ['call_id', 'after', 'limit'],
  observe: ['call_id', 'event', 'event_id', 'observed_at', 'client_sequence', 'detail'],
  control: ['call_id', 'action', 'idempotency_key', 'termination_initiator', 'termination_reason'],
};
const ROOTS = Object.freeze({ phone: '/api/v1/live-voice', translate: '/api/v1/translate' });
const OBSERVATION_EVENTS = new Set([
  'client.data_channel_state', 'client.event_poll_failed', 'client.event_poll_recovered',
  'client.heartbeat_failed', 'client.heartbeat_recovered', 'client.ice_connection_state',
  'client.ice_gathering_state', 'client.media_track_state', 'client.network_state',
  'client.page_visibility', 'client.peer_connection_state', 'client.playback_blocked',
  'client.scope_departure', 'client.session_started', 'client.start_failed',
  'client.termination_requested', 'client.transport_recovery_started',
  'client.transport_recovery_waiting', 'client.transport_recovery_completed',
  'client.transport_resume_started', 'client.transport_resume_failed', 'client.recovery_notice_failed',
  'client.media_ready', 'client.user_speech_started', 'client.playback_started', 'client.playback_progress',
]);
const OBSERVATION_DETAIL_KEYS = new Set([
  'call_epoch', 'consecutive_failures', 'error_code', 'initiator', 'online', 'reason', 'server_phase', 'state', 'visible',
  'input_active', 'playback_unlocked', 'current_time_ms', 'opening_id',
]);
const TERMINATION_INITIATORS = new Set(['client_fault', 'system', 'unknown', 'user']);
const TERMINATION_REASONS = new Set([
  'component_dispose', 'data_channel_closed', 'data_channel_error', 'legacy_unspecified',
  'media_track_ended', 'network_offline', 'page_unload', 'peer_connection_closed', 'peer_connection_failed',
  'scope_departure', 'startup_failed', 'transport_resume_failed', 'user_hangup',
]);
const fail = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }); };
function checkId(value) { if (typeof value !== 'string' || !ID.test(value)) fail('live_id_invalid'); return value; }
export function prepareLiveVoiceOperation(body, entrypoint = 'phone') {
  if (!Object.hasOwn(ROOTS, entrypoint)) fail('live_entrypoint_invalid');
  const ROOT = ROOTS[entrypoint];
  if (!body || !Object.hasOwn(EXTRA, body.operation)) fail('live_operation_invalid');
  const allowed = new Set([...COMMON, ...EXTRA[body.operation]]);
  if (Object.keys(body).some(key => !allowed.has(key))) fail('live_field_invalid');
  ['connection_id', 'agent_id', 'session_id'].forEach(key => checkId(body[key]));
  if (!Number.isSafeInteger(body.context_generation) || body.context_generation < 1) fail('live_generation_invalid');
  if (body.call_epoch !== undefined && (!Number.isSafeInteger(body.call_epoch) || body.call_epoch < 1)) fail('live_transport_epoch_invalid');
  if (['resume', 'observe', 'control'].includes(body.operation) && body.call_epoch === undefined) {
    fail('live_transport_epoch_required', 409);
  }
  if (body.operation !== 'context') {
    checkId(body.instance_id); checkId(body.instance_generation);
    const keyMayBeRefreshed = ['snapshot', 'attempt'].includes(body.operation);
    if ((!keyMayBeRefreshed && (typeof body.connection_key !== 'string' || !body.connection_key))
        || (body.connection_key !== undefined && (typeof body.connection_key !== 'string' || body.connection_key.length > 256))) {
      fail('live_connection_key_invalid');
    }
  }
  const payload = Object.fromEntries(['agent_id', 'session_id', 'context_generation', 'instance_id', 'instance_generation', 'call_epoch']
    .filter(key => body[key] !== undefined).map(key => [key, body[key]]));
  const quoted = value => encodeURIComponent(checkId(value));
  let path, method = 'POST';
  switch (body.operation) {
    case 'context': method = 'GET'; path = `${ROOT}/context`; break;
    case 'start':
      if (typeof body.sdp !== 'string' || !body.sdp.startsWith('v=0') || Buffer.byteLength(body.sdp) > 65536) fail('live_sdp_invalid');
      if (!/^[a-f0-9]{64}$/.test(body.phone_revision || '')) fail('live_phone_revision_invalid');
      path = `${ROOT}/calls`; Object.assign(payload, { sdp: body.sdp, idempotency_key: checkId(body.idempotency_key),
        phone_revision: body.phone_revision }); break;
    case 'resume':
      if (typeof body.sdp !== 'string' || !body.sdp.startsWith('v=0') || Buffer.byteLength(body.sdp) > 65536) fail('live_sdp_invalid');
      if (!/^[a-f0-9]{64}$/.test(body.phone_revision || '')) fail('live_phone_revision_invalid');
      path = `${ROOT}/calls/${quoted(body.call_id)}/resume`;
      Object.assign(payload, { sdp: body.sdp, idempotency_key: checkId(body.idempotency_key),
        phone_revision: body.phone_revision }); break;
    case 'cancel_start': {
      const initiator = body.termination_initiator || 'unknown';
      const reason = body.termination_reason || 'legacy_unspecified';
      if (!TERMINATION_INITIATORS.has(initiator) || !TERMINATION_REASONS.has(reason)
          || ((initiator === 'user') !== (reason === 'user_hangup'))) fail('live_termination_invalid');
      path = `${ROOT}/attempts/${quoted(body.idempotency_key)}/cancel`;
      Object.assign(payload, { termination_initiator: initiator, termination_reason: reason }); break;
    }
    case 'attempt': path = `${ROOT}/attempts/${quoted(body.idempotency_key)}`; method = 'GET'; break;
    case 'snapshot': path = `${ROOT}/calls/${quoted(body.call_id)}`; method = 'GET'; break;
    case 'events': {
      const after = body.after ?? 0, limit = body.limit ?? 200;
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) fail('live_page_invalid');
      path = `${ROOT}/calls/${quoted(body.call_id)}/events?after=${after}&limit=${limit}`; method = 'GET'; break;
    }
    case 'observe': {
      if (!OBSERVATION_EVENTS.has(body.event)) fail('live_observation_invalid');
      checkId(body.event_id);
      if (typeof body.observed_at !== 'string' || body.observed_at.length > 40
          || !Number.isFinite(Date.parse(body.observed_at))) fail('live_observation_invalid');
      if (!Number.isSafeInteger(body.client_sequence) || body.client_sequence < 0) fail('live_observation_invalid');
      if (!body.detail || typeof body.detail !== 'object' || Array.isArray(body.detail)
          || Object.keys(body.detail).some(key => !OBSERVATION_DETAIL_KEYS.has(key))) fail('live_observation_invalid');
      for (const value of Object.values(body.detail)) {
        if (!['string', 'number', 'boolean'].includes(typeof value)
            || (typeof value === 'string' && value.length > 160)
            || (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0))) fail('live_observation_invalid');
      }
      path = `${ROOT}/calls/${quoted(body.call_id)}/observations`;
      Object.assign(payload, { event: body.event, event_id: body.event_id,
        observed_at: body.observed_at, client_sequence: body.client_sequence, detail: body.detail }); break;
    }
    case 'control':
      if (!['mute', 'unmute', 'end', 'heartbeat'].includes(body.action)) fail('live_action_invalid');
      path = `${ROOT}/calls/${quoted(body.call_id)}/controls`;
      Object.assign(payload, { action: body.action, idempotency_key: checkId(body.idempotency_key) });
      if (body.action === 'end') {
        const initiator = body.termination_initiator || 'unknown';
        const reason = body.termination_reason || 'legacy_unspecified';
        if (!TERMINATION_INITIATORS.has(initiator) || !TERMINATION_REASONS.has(reason)
            || ((initiator === 'user') !== (reason === 'user_hangup'))) fail('live_termination_invalid');
        Object.assign(payload, { termination_initiator: initiator, termination_reason: reason });
      } else if (body.termination_initiator !== undefined || body.termination_reason !== undefined) {
        fail('live_termination_invalid');
      }
      break;
  }
  if (method === 'GET') {
    // Fencing expectations travel as query fields, never raw SDP or transcript text.
    const params = new URLSearchParams(Object.entries(payload).map(([k, v]) => [k, String(v)]));
    path += `${path.includes('?') ? '&' : '?'}${params}`;
  }
  return { path, method, payload, write: method !== 'GET' && body.operation !== 'context' };
}
async function readBoundedJson(response) {
  if (!(response.headers.get('content-type') || '').includes('application/json')) fail('live_upstream_invalid', 502);
  const reader = response.body.getReader(); const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 1048576) { await reader.cancel(); fail('live_upstream_too_large', 502); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail('live_upstream_invalid', 502); }
}
const PUBLIC_FIELDS = new Set(['ok', 'capability', 'binding', 'call_id', 'sdp_answer', 'sideband_ready',
  'provider_session_id', 'snapshot', 'events', 'next_after', 'reset_required', 'attempt', 'applied', 'phase',
  'accepted', 'run_id', 'message_id', 'request_id', 'expires_at', 'duration_ms', 'usage', 'local_audio_closed',
  'action', 'renewed', 'cancelled', 'phone', 'foreground_call', 'media', 'opening',
  'provider_close_state', 'usage_finalization']);
export function createLiveVoiceProxy({ registry, gateway, connectionKeyFor, featureEnabled = true, entrypoint = 'phone' }) {
  if (!Object.hasOwn(ROOTS, entrypoint)) throw new TypeError('live_entrypoint_invalid');
  if (typeof connectionKeyFor !== 'function') throw new TypeError('connectionKeyFor is required');
  return async (req, res) => {
    const reply = (status, data) => res.status(status).set('Cache-Control', 'no-store').json(data);
    let attempted = false;
    try {
      if (!featureEnabled) return reply(503, { ok: false, error_code: 'live_not_enabled', accepted: false });
      if (req.headers['sec-fetch-site'] === 'cross-site'
          || !(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) fail('live_provenance_rejected', 403);
      const operation = prepareLiveVoiceOperation(req.body, entrypoint);
      const connection = registry.get(req.body.connection_id);
      if (!connection.enabled) fail('live_connection_unavailable', 503);
      const key = connectionKeyFor(connection, gateway.fromInstance);
      if (req.body.operation !== 'context' && req.body.connection_key !== undefined
          && key !== req.body.connection_key) fail('live_connection_changed', 409);
      if (['context', 'start'].includes(req.body.operation) && registry.active()?.id !== connection.id) fail('live_connection_changed', 409);
      attempted = operation.write;
      let upstream = await gateway.request(operation.path, {
        method: operation.method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        ...(operation.method === 'GET' ? {} : { body: JSON.stringify(operation.payload) }),
      }, connection.id); // Explicitly pin; never use whichever connection later becomes active.
      // Compatibility only for a pre-GET HASHI router. Never retry a typed
      // Session/authority error, and never replay a state-changing operation.
      if (req.body.operation === 'context' && [404, 405].includes(upstream.status)
          && !(upstream.headers.get('content-type') || '').includes('application/json')) {
        await upstream.body?.cancel();
        upstream = await gateway.request(operation.path.split('?')[0], {
          method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify(operation.payload),
        }, connection.id);
      }
      // A pre-Translate HASHI returns a plain router 404. Report the entry as
      // unavailable without fabricating a canonical Session/foreground binding.
      // Typed application errors and all write outcomes keep their normal path.
      if (entrypoint === 'translate' && req.body.operation === 'context'
          && upstream.status === 404
          && !(upstream.headers.get('content-type') || '').includes('application/json')) {
        await upstream.body?.cancel();
        return reply(200, { ok: true, capability: { protocol_version: '1.0',
          available: false, configuration_error: 'live_entry_unavailable' } });
      }
      const payload = await readBoundedJson(upstream);
      if (!upstream.ok || payload.ok !== true) {
        const code = /^[a-z0-9_]{1,100}$/.test(payload.error_code || '') ? payload.error_code : 'live_upstream_failed';
        return reply(upstream.status >= 400 ? upstream.status : 502, { ok: false, error_code: code,
          accepted: Object.hasOwn(payload, 'accepted') ? payload.accepted : attempted && upstream.status >= 500 ? null : false });
      }
      const publicValue = Object.fromEntries(Object.entries(payload).filter(([name]) => PUBLIC_FIELDS.has(name)));
      return reply(upstream.status, { ...publicValue, connection_id: connection.id, connection_key: key });
    } catch (error) {
      const status = Number(error.status) || 502;
      return reply(status, { ok: false, error_code: attempted && status >= 500 ? 'live_outcome_unknown' : error.code || 'live_request_failed',
        accepted: attempted && status >= 500 ? null : false });
    }
  };
}
