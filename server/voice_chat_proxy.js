import { commandConnectionKey } from './command_ui_proxy.js';
import { deliverFrontendMessage } from './hashi_session_chat.js';
import { recordingExtension, VOICE_LIMITS } from '../shared/voiceFormatPolicy.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const SESSION_CLIENT_ID = 'hashi-workbench-v2';
const VOICE_DECISION_FIELDS = new Set([
  'agentId', 'session_id', 'session_context_generation', 'connection_id',
  'connection_key', 'pending_id', 'decision',
]);
const fail = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }); };

export function voiceConnectionContext(connection, clientId, requestedId) {
  if (!connection?.enabled) fail('voice_connection_unavailable', 503);
  if (requestedId !== connection.id) fail('voice_connection_changed', 409);
  return { ok: true, connection_id: connection.id, connection_key: commandConnectionKey(connection, clientId) };
}

export async function resolveVoiceConnectionContext(registry, gateway, requestedId, agentId) {
  const connection = registry.active();
  const context = voiceConnectionContext(connection, gateway.fromInstance, requestedId);
  if (typeof agentId !== 'string' || !ID.test(agentId)) fail('invalid_voice_message');
  const [response, capabilitiesResponse] = await Promise.all([
    gateway.request('/api/v1/agents', { headers: { Accept: 'application/json' } }, connection.id),
    gateway.request('/api/v1/capabilities', { headers: { Accept: 'application/json' } }, connection.id),
  ]);
  const [result, capabilities] = await Promise.all([response.json(), capabilitiesResponse.json()]);
  if (!response.ok || result?.ok !== true || !Array.isArray(result.agents)
      || !capabilitiesResponse.ok || capabilities?.ok !== true) fail('voice_connection_unavailable', 503);
  const current = registry.active();
  if (commandConnectionKey(current, gateway.fromInstance) !== context.connection_key) fail('voice_connection_changed', 409);
  const agent = result.agents.find(item => item.agent_id === agentId);
  if (!agent) fail('voice_session_changed', 409);
  if (agent.available !== true) fail('voice_connection_unavailable', 503);
  // Native model audio is an optional input/output route. Recording admission
  // also supports PAO transcription and comes from the FC capability contract.
  return { ...context, audio_supported: capabilities.audio?.input === true
    && Array.isArray(capabilities.audio.semantic_roles)
    && capabilities.audio.semantic_roles.includes('voice_message') };
}

export function prepareVoiceUpload(body, files, connection, clientId) {
  const context = voiceConnectionContext(connection, clientId, body?.connection_id);
  if (body.connection_key !== context.connection_key) fail('voice_connection_changed', 409);
  const agentId = body.agentId || body.agent;
  const contextGeneration = Number(body.session_context_generation);
  if (!ID.test(String(agentId || '')) || !ID.test(String(body.session_id || ''))
      || !ID.test(String(body.idempotency_key || '')) || body.media_type !== 'voice'
      || typeof body.originated_at !== 'string' || !body.originated_at.trim()
      || !ID.test(String(body.source_message_id || ''))
      || !Number.isSafeInteger(contextGeneration) || contextGeneration < 1
      || files?.length !== 1 || body.text || body.caption || body.path_attachments) fail('invalid_voice_message');
  const file = files[0];
  const extension = recordingExtension(file.mimetype);
  if (!file.buffer?.length || file.buffer.length > VOICE_LIMITS.maxBytes
      || !String(file.originalname || '').toLowerCase().endsWith(`.${extension}`)) fail('invalid_voice_message');
  return {
    context, agentId, sessionId: body.session_id,
    contextGeneration,
    idempotencyKey: body.idempotency_key,
    originatedAt: body.originated_at,
    sourceMessageId: body.source_message_id,
    audioFile: {
      buffer: file.buffer,
      size: file.buffer.length,
      originalname: file.originalname,
      mimetype: file.mimetype,
      semanticRole: 'voice_message',
    },
  };
}

function validConfirmation(value, expected) {
  return value?.version === 1 && value.state === 'pending_confirmation'
    && ID.test(String(value.pending_id || ''))
    && typeof value.transcript === 'string' && value.transcript.trim().length > 0
    && value.transcript.length <= 262144
    && value.session_id === expected.sessionId
    && Number.isSafeInteger(value.context_generation)
    && (expected.contextGeneration === null || value.context_generation === expected.contextGeneration)
    && (value.expires_at === undefined
      || (typeof value.expires_at === 'string' && Number.isFinite(Date.parse(value.expires_at))));
}

async function sessionJsonRequest(gateway, connection, path, { method = 'GET', body } = {}) {
  const response = await gateway.request(path, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, connection.id);
  if (!String(response.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
    fail('voice_outcome_unknown', 502);
  }
  let result;
  try { result = await response.json(); }
  catch { fail('voice_outcome_unknown', 502); }
  if (!response.ok || result?.ok !== true) {
    fail(String(result?.error_code || 'voice_session_request_failed'), response.status || 502);
  }
  return result;
}

async function verifyVoiceSession(gateway, connection, prepared) {
  const result = await sessionJsonRequest(
    gateway,
    connection,
    `/api/v1/sessions/${encodeURIComponent(prepared.sessionId)}`,
  );
  const session = result?.session;
  if (session?.session_id !== prepared.sessionId
      || session?.agent_id !== prepared.agentId
      || session?.context_generation !== prepared.contextGeneration) {
    fail('voice_session_changed', 409);
  }
  return session;
}

export async function readVoiceTranscript(gateway, connection, prepared, delivery) {
  const path = `/api/v1/sessions/${encodeURIComponent(prepared.sessionId)}/events`
    + `?run_id=${encodeURIComponent(delivery.run_id)}&after_sequence=0&limit=2000`;
  const result = await sessionJsonRequest(gateway, connection, path);
  const events = (result.events || []).filter(event => event?.run_id === delivery.run_id);
  for (const event of events.slice().reverse()) {
    const detail = event?.detail || {};
    if (event.kind === 'voice.input.transcript_pending_confirmation') {
      const confirmation = {
        version: 1, state: 'pending_confirmation', pending_id: String(detail.transcript_id || ''),
        transcript: String(detail.text || ''), session_id: prepared.sessionId,
        context_generation: prepared.contextGeneration,
        ...(typeof detail.expires_at === 'string' ? { expires_at: detail.expires_at } : {}),
      };
      if (!validConfirmation(confirmation, prepared)) fail('voice_confirmation_invalid', 502);
      return { confirmation };
    }
    if (['voice.input.transcript_unavailable', 'voice.input.transcript_released',
      'voice.input.transcript_confirmed', 'voice.input.transcript_discarded', 'voice.input.transcript_draft',
      'run.completed', 'run.failed', 'run.cancelled',
      'run.stopped', 'run.interrupted'].includes(event.kind)) return { confirmation: null };
  }
  return { confirmation: null, pending: true };
}

async function waitForVoiceTranscript(gateway, connection, prepared, delivery) {
  const deadline = Date.now() + 20000;
  do {
    const state = await readVoiceTranscript(gateway, connection, prepared, delivery);
    if (!state.pending) return state;
    if (Date.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  return { confirmation: null, pending: true };
}

export function prepareVoiceDecision(body, connection, clientId) {
  const context = voiceConnectionContext(connection, clientId, body?.connection_id);
  if (!body || Object.keys(body).some(key => !VOICE_DECISION_FIELDS.has(key))
      || body.connection_key !== context.connection_key
      || !ID.test(String(body.agentId || '')) || !ID.test(String(body.session_id || ''))
      || !ID.test(String(body.pending_id || '')) || !['confirm', 'discard', 'keep'].includes(body.decision)
      || !Number.isSafeInteger(body.session_context_generation)
      || body.session_context_generation < 1) fail('invalid_voice_confirmation');
  return {
    context,
    agentId: body.agentId,
    pendingId: body.pending_id,
    decision: body.decision,
    sessionId: body.session_id,
    contextGeneration: body.session_context_generation,
  };
}

export async function handleVoiceUpload(req, res, { registry, gateway }) {
  const reply = (status, payload) => res.status(status).set('Cache-Control', 'no-store').json(payload);
  let attempted = false;
  let delivery = null;
  try {
    if (req.headers['sec-fetch-site'] === 'cross-site') fail('invalid_voice_message', 403);
    const connection = registry.active();
    const prepared = prepareVoiceUpload(req.body, req.files, connection, gateway.fromInstance);
    await verifyVoiceSession(gateway, connection, prepared);
    const bridgeRequest = async (path, options = {}) => {
      if (path.endsWith('/runs') && String(options.method || 'GET').toUpperCase() === 'POST') {
        attempted = true;
      }
      return gateway.request(path, options, connection.id);
    };
    delivery = await deliverFrontendMessage({
      bridgeRequest,
      agentId: prepared.agentId,
      sessionId: prepared.sessionId,
      contextGeneration: prepared.contextGeneration,
      files: [prepared.audioFile],
      idempotencyKey: prepared.idempotencyKey,
      originatedAt: prepared.originatedAt,
      sourceMessageId: prepared.sourceMessageId,
      surface: 'workbench',
      clientId: SESSION_CLIENT_ID,
      deliveryPolicy: {
        type: 'hashi.frontend-delivery-policy',
        version: 2,
        scope: 'run',
        connector_id: 'session_api',
        client_id: SESSION_CLIENT_ID,
        targets: [{ connector_id: 'telegram', role: 'mirror', enabled: true }],
      },
    });
    const delayedMessageStates = new Set([
      'awaiting_confirmation', 'confirming', 'discarded', 'expired', 'superseded',
    ]);
    if (delivery?.accepted === false && delayedMessageStates.has(delivery?.state)
        && delivery?.confirmation) {
      return reply(delivery.confirmation_required === true ? 202 : 200, delivery);
    }
    if (!ID.test(String(delivery?.run_id || ''))
        || !ID.test(String(delivery?.request_id || ''))
        || delivery.session_id !== prepared.sessionId) {
      fail('voice_outcome_unknown', 502);
    }
    const current = registry.active();
    if (!current || !current.enabled || prepared.context.connection_key !== commandConnectionKey(current, gateway.fromInstance)) {
      return reply(409, {
        ok: false, error_code: 'voice_connection_changed', accepted: true,
        request_id: delivery.request_id, run_id: delivery.run_id,
      });
    }
    const transcript = await waitForVoiceTranscript(gateway, connection, prepared, delivery);
    const latest = registry.active();
    if (!latest || !latest.enabled
        || prepared.context.connection_key !== commandConnectionKey(latest, gateway.fromInstance)) {
      return reply(409, {
        ok: false, error_code: 'voice_connection_changed', accepted: true,
        request_id: delivery.request_id, run_id: delivery.run_id,
      });
    }
    if (transcript.confirmation) {
      return reply(200, {
        ok: true, accepted: false, confirmation_required: true,
        request_id: delivery.request_id,
        run_id: delivery.run_id,
        voice_confirmation: transcript.confirmation,
      });
    }
    if (transcript.pending) {
      return reply(202, {
        ok: true, accepted: true, transcription_pending: true,
        request_id: delivery.request_id, run_id: delivery.run_id,
        session_id: prepared.sessionId,
      });
    }
    return reply(202, { ...delivery, accepted: true });
  } catch (error) {
    const status = Number(error.status) || 502;
    const explicitRejection = status >= 400 && status < 500;
    return reply(status, {
      ok: false,
      error_code: attempted && !explicitRejection ? 'voice_outcome_unknown'
        : error.code || 'invalid_voice_message',
      accepted: delivery ? true : attempted && !explicitRejection ? null : false,
      ...(delivery?.request_id ? { request_id: delivery.request_id } : {}),
      ...(delivery?.run_id ? { run_id: delivery.run_id } : {}),
    });
  }
}

export async function handleVoiceStatus(req, res, { registry, gateway }) {
  const reply = (status, payload) => res.status(status).set('Cache-Control', 'no-store, private').json(payload);
  try {
    const body = req.body;
    const fields = new Set(['agentId', 'session_id', 'session_context_generation',
      'connection_id', 'connection_key', 'run_id', 'request_id']);
    if (!body || Object.keys(body).some(key => !fields.has(key))
        || !['agentId','session_id','run_id','request_id'].every(key => ID.test(body[key] || ''))
        || !Number.isSafeInteger(body.session_context_generation) || body.session_context_generation < 1) {
      fail('invalid_voice_message');
    }
    const connection = registry.active();
    const context = voiceConnectionContext(connection, gateway.fromInstance, body.connection_id);
    if (body.connection_key !== context.connection_key) fail('voice_connection_changed', 409);
    const prepared = { agentId: body.agentId, sessionId: body.session_id,
      contextGeneration: body.session_context_generation };
    await verifyVoiceSession(gateway, connection, prepared);
    const result = await sessionJsonRequest(gateway, connection,
      `/api/v1/sessions/${encodeURIComponent(body.session_id)}/runs/${encodeURIComponent(body.run_id)}`);
    if (result.run?.run_id !== body.run_id || result.run?.request_id !== body.request_id
        || result.run?.session_id !== body.session_id) fail('voice_session_changed', 409);
    const state = await readVoiceTranscript(gateway, connection, prepared, body);
    if (context.connection_key !== commandConnectionKey(registry.active(), gateway.fromInstance)) {
      fail('voice_connection_changed', 409);
    }
    if (state.confirmation) return reply(200, { ok: true, accepted: false,
      confirmation_required: true, voice_confirmation: state.confirmation,
      request_id: body.request_id, run_id: body.run_id });
    return reply(200, { ok: true, accepted: true, request_id: body.request_id, run_id: body.run_id,
      transcription_pending: Boolean(state.pending), state: result.run.state });
  } catch (error) {
    return reply(Number(error.status) || 503, { ok: false,
      error_code: error.code || 'voice_outcome_unknown', accepted: true });
  }
}

export async function handleVoiceDecision(req, res, { registry, gateway }) {
  const reply = (status, payload) => res.status(status).set('Cache-Control', 'no-store').json(payload);
  let attempted = false;
  try {
    if (req.headers['sec-fetch-site'] === 'cross-site'
        || req.headers['x-hashi-voice-confirmation'] !== '1'
        || !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      return reply(403, { ok: false, accepted: false, error_code: 'voice_confirmation_forbidden' });
    }
    const connection = registry.active();
    const prepared = prepareVoiceDecision(req.body, connection, gateway.fromInstance);
    await verifyVoiceSession(gateway, connection, prepared);
    attempted = true;
    const result = await sessionJsonRequest(
      gateway,
      connection,
      `/api/v1/sessions/${encodeURIComponent(prepared.sessionId)}`
        + `/voice-transcripts/${encodeURIComponent(prepared.pendingId)}`,
      {
        method: 'POST',
        body: {
          decision: prepared.decision,
          session_context_generation: prepared.contextGeneration,
        },
      },
    );
    const current = registry.active();
    if (!current || !current.enabled
        || prepared.context.connection_key !== commandConnectionKey(current, gateway.fromInstance)) {
      return reply(409, {
        ok: false, accepted: prepared.decision === 'confirm',
        error_code: 'voice_connection_changed',
      });
    }
    if (result.session_id !== prepared.sessionId
        || result.context_generation !== prepared.contextGeneration) {
      return reply(409, {
        ok: false, accepted: prepared.decision === 'confirm',
        error_code: 'voice_session_changed',
      });
    }
    if (prepared.decision === 'confirm'
        && result.state === 'confirmed' && ID.test(String(result.request_id || ''))) {
      return reply(200, { ...result, accepted: true });
    }
    if ((prepared.decision === 'discard' && result.state === 'discarded')
        || (prepared.decision === 'keep' && result.state === 'draft')) {
      return reply(200, { ...result, accepted: false });
    }
    return reply(502, {
      ok: false, accepted: prepared.decision === 'confirm' ? null : false,
      error_code: 'voice_confirmation_outcome_unknown',
    });
  } catch (error) {
    const status = Number(error.status) || 502;
    const explicitRejection = status >= 400 && status < 500;
    return reply(status, {
      ok: false,
      accepted: attempted && !explicitRejection ? null : false,
      error_code: attempted && !explicitRejection ? 'voice_confirmation_outcome_unknown'
        : error.code || 'voice_confirmation_outcome_unknown',
    });
  }
}
