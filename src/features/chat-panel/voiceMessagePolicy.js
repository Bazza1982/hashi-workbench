import { recordingExtension, VOICE_LIMITS } from '../../../shared/voiceFormatPolicy.js';
import { requestIdFromChatDelivery } from './chatRequestPolicy.js';

export function voiceFailure(code, uncertain = false) {
  return Object.assign(new Error(code), { code, uncertain });
}

export function makeVoiceForm(recording) {
  const { agentId, sessionId, connectionId, connectionKey, blob, idempotencyKey,
    originatedAt, sourceMessageId } = recording || {};
  if (!agentId || !sessionId || !connectionId || !connectionKey || !idempotencyKey
      || !originatedAt || !sourceMessageId
      || !blob?.size || blob.size > VOICE_LIMITS.maxBytes) throw voiceFailure('invalid_voice_message');
  const form = new FormData();
  form.append('agentId', agentId);
  form.append('session_id', sessionId);
  if (Number.isSafeInteger(recording.contextGeneration)) {
    form.append('session_context_generation', String(recording.contextGeneration));
  }
  form.append('connection_id', connectionId);
  form.append('connection_key', connectionKey);
  form.append('media_type', 'voice');
  form.append('idempotency_key', idempotencyKey);
  form.append('originated_at', originatedAt);
  form.append('source_message_id', sourceMessageId);
  form.append('files', blob, `voice.${recordingExtension(blob.type)}`);
  return form;
}

export function makeVoiceDecision(recording) {
  const confirmation = recording?.voiceConfirmation;
  const decision = recording?.voiceDecision;
  if (!recording?.agentId || !recording.sessionId || !recording.connectionId
      || !recording.connectionKey || !Number.isSafeInteger(recording.contextGeneration)
      || !confirmation?.pending_id || !['confirm', 'discard', 'keep'].includes(decision)) {
    throw voiceFailure('invalid_voice_confirmation');
  }
  return {
    agentId: recording.agentId,
    session_id: recording.sessionId,
    session_context_generation: recording.contextGeneration,
    connection_id: recording.connectionId,
    connection_key: recording.connectionKey,
    pending_id: confirmation.pending_id,
    decision,
  };
}

function pendingConfirmation(result) {
  const value = result?.voice_confirmation;
  return result?.ok === true && result.accepted === false
    && result.confirmation_required === true && value?.version === 1
    && value.state === 'pending_confirmation' && typeof value.pending_id === 'string'
    && typeof value.transcript === 'string' && value.transcript.trim()
    && typeof value.session_id === 'string' && Number.isSafeInteger(value.context_generation)
    && (value.expires_at === undefined
      || (typeof value.expires_at === 'string' && Number.isFinite(Date.parse(value.expires_at))));
}

export async function validateVoiceDelivery(response) {
  let result;
  try {
    if (!String(response.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
      throw voiceFailure('voice_outcome_unknown', true);
    }
    result = await response.json();
  } catch { throw voiceFailure('voice_outcome_unknown', true); }
  if (!response.ok || result?.ok !== true) {
    throw voiceFailure(result?.error_code || 'voice_upload_failed', result?.accepted !== false);
  }
  if (pendingConfirmation(result)) return result;
  if (result?.accepted === false
      && ['awaiting_confirmation','confirming','discarded','expired','superseded'].includes(result?.state)
      && result?.confirmation_required === ['awaiting_confirmation','confirming'].includes(result.state)
      && typeof result?.confirmation?.confirmation_id === 'string') return result;
  if (!requestIdFromChatDelivery(result)) throw voiceFailure('voice_outcome_unknown', true);
  return result;
}

export async function validateVoiceDecision(response, decision) {
  let result;
  try {
    if (!String(response.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
      throw voiceFailure('voice_confirmation_outcome_unknown', decision === 'confirm');
    }
    result = await response.json();
  } catch { throw voiceFailure('voice_confirmation_outcome_unknown', decision === 'confirm'); }
  if (!response.ok || result?.ok !== true) {
    throw voiceFailure(result?.error_code || 'voice_confirmation_outcome_unknown',
      decision === 'confirm' && result?.accepted !== false);
  }
  if (decision === 'confirm' && result.state === 'confirmed' && requestIdFromChatDelivery(result)) return result;
  if (decision === 'discard' && result.state === 'discarded' && result.accepted === false) return result;
  if (decision === 'keep' && result.state === 'draft' && result.accepted === false) return result;
  throw voiceFailure('voice_confirmation_outcome_unknown', decision === 'confirm');
}

export async function fetchVoiceContext(scope, { fetchImpl = fetch, signal } = {}) {
  const query = new URLSearchParams({ connection_id: scope.connectionId || '', agent_id: scope.agentId || '' });
  const response = await fetchImpl(`/api/chat/voice-context?${query}`, { signal });
  let result;
  const failure = code => Object.assign(voiceFailure(code), { status: response.status,
    diagnosticId: typeof result?.diagnostic_id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(result.diagnostic_id)
      ? result.diagnostic_id : null });
  try { result = await response.json(); } catch { throw failure('voice_connection_unavailable'); }
  if (!response.ok || result?.ok !== true || result.connection_id !== scope.connectionId
      || !result.connection_key) throw failure(result?.error_code || 'voice_connection_changed');
  if (result.audio_supported === false) throw voiceFailure('voice_not_supported');
  if (result.audio_supported !== true) throw voiceFailure('voice_connection_unavailable');
  return { ...scope, connectionKey: result.connection_key };
}
