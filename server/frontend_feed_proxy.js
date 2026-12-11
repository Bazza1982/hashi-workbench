import { FrontendConnectorError } from './hashi_session_chat.js';

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const CLIENT_ID = 'hashi-workbench-v2';

function requiredToken(value, field) {
  const token = String(value || '').trim();
  if (!TOKEN.test(token)) {
    throw new FrontendConnectorError(
      'frontend_feed_scope_invalid',
      `Frontend feed ${field} is invalid.`,
      400,
    );
  }
  return token;
}

function cursor(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

async function responsePayload(response) {
  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new FrontendConnectorError(
      'frontend_feed_response_invalid',
      'HASHI returned an invalid Frontend Connector feed response.',
      502,
    );
  }
  if (!response.ok || payload?.ok !== true) {
    throw new FrontendConnectorError(
      String(payload?.code || payload?.error_code || 'frontend_feed_unavailable'),
      String(payload?.error || payload?.detail || 'The Frontend Connector feed is unavailable.'),
      Number(response.status) || 502,
    );
  }
  return payload;
}

function validateFeed(payload, sessionId) {
  if (payload?.connector_id !== 'backend_api'
      || !/^ep_[a-f0-9]{24}$/.test(String(payload?.endpoint_id || ''))
      || payload?.session_id !== sessionId
      || !Array.isArray(payload?.durable_events)
      || !Array.isArray(payload?.ephemeral_events)) {
    throw new FrontendConnectorError(
      'frontend_feed_contract_invalid',
      'HASHI returned a response outside the Frontend Connector feed contract.',
      502,
    );
  }
  return payload;
}

export async function readFrontendFeed({
  bridgeRequest,
  connectionId,
  sessionId,
  requestId,
  runId,
  afterDurableSequence = 0,
  afterEphemeralSequence = 0,
  ephemeralEpoch = null,
  limit = 128,
  signal,
} = {}) {
  if (typeof bridgeRequest !== 'function') throw new TypeError('bridgeRequest is required');
  const session = requiredToken(sessionId, 'session identity');
  const request = requiredToken(requestId, 'request identity');
  const run = requiredToken(runId, 'run identity');
  const connection = requiredToken(connectionId, 'connection identity');
  // Chat admission freezes this connection-scoped client as the FC endpoint.
  const clientId = requiredToken(`${CLIENT_ID}:${connection}`, 'client identity');
  const query = new URLSearchParams({
    surface: 'workbench',
    client_id: clientId,
    request_id: request,
    run_id: run,
    after_durable_sequence: String(cursor(afterDurableSequence)),
    after_ephemeral_sequence: String(cursor(afterEphemeralSequence)),
    limit: String(Math.max(1, Math.min(cursor(limit, 128), 256))),
  });
  if (ephemeralEpoch !== null && ephemeralEpoch !== undefined && ephemeralEpoch !== ''
      && Number.isSafeInteger(Number(ephemeralEpoch)) && Number(ephemeralEpoch) >= 0) {
    query.set('ephemeral_epoch', String(Number(ephemeralEpoch)));
  }
  const response = await bridgeRequest(
    `/api/v2/frontend/sessions/${encodeURIComponent(session)}/feed?${query}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    },
  );
  return validateFeed(await responsePayload(response), session);
}
