import { useEffect, useState } from 'react';
import { VoiceRecorderStatus } from './VoiceRecorder.jsx';
import { fetchVoiceContext, validateVoiceDelivery, voiceFailure } from './voiceMessagePolicy.js';
import { getVoiceText } from './voiceText.js';

// Discover the existing voice Run from canonical conversation state. A status
// read never uploads a recording or creates another Run, including after refresh.
export function pendingVoiceRequest(state) {
  return Object.values(state.requestPresentations || {}).find(record =>
    record.runId && !record.executionTerminal
    && !['complete', 'failed', 'cancelled'].includes(record.phase)
    && record.sessionId === state.sessionId && record.contextGeneration === state.contextGeneration
    && (state.messages || []).some(message => message.role === 'user'
      && message.requestId === record.requestId && message.runId === record.runId
      && (message.attachments || []).some(attachment =>
        attachment.semantic_role === 'voice_message' || attachment.semanticRole === 'voice_message')));
}

export default function PendingVoiceConfirmation({ request, scope, enabled, onSend, locale }) {
  const { agentId, sessionId, contextGeneration, connectionId, scopeKey } = scope;
  const { requestId, runId } = request;
  const key = JSON.stringify([scopeKey, requestId, runId]);
  const [state, setState] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const ui = getVoiceText(locale);

  useEffect(() => {
    let stopped = false;
    let timer;
    const abort = new AbortController();
    const started = Date.now();
    // Long recordings may need hundreds of sequential inference requests.
    const deadline = started + 2 * 60 * 60 * 1000;
    let failures = 0;
    setState({ key, phase: 'transcribing' });
    const read = async () => {
      try {
        const bound = await fetchVoiceContext({ agentId, sessionId, contextGeneration, connectionId, scopeKey }, { signal: abort.signal });
        if (stopped) return;
        const response = await fetch('/api/chat/voice-status', {
          method: 'POST', signal: abort.signal,
          headers: { 'Content-Type': 'application/json', 'X-HASHI-Voice-Confirmation': '1' },
          body: JSON.stringify({ agentId, session_id: sessionId, session_context_generation: contextGeneration,
            connection_id: connectionId, connection_key: bound.connectionKey, request_id: requestId, run_id: runId }),
        });
        const result = await validateVoiceDelivery(response);
        if (stopped) return;
        if (result.request_id !== requestId || result.run_id !== runId
            || (result.voice_confirmation && (result.voice_confirmation.session_id !== sessionId
              || result.voice_confirmation.context_generation !== contextGeneration))) {
          throw voiceFailure('voice_session_changed');
        }
        failures = 0;
        if (result.voice_confirmation) {
          setState({ key, phase: 'confirmation', confirmation: result.voice_confirmation, bound });
        } else if (result.transcription_pending && Date.now() < deadline) {
          setState({ key, phase: 'transcribing' });
          timer = setTimeout(read, Date.now() - started < 60_000 ? 2500 : 10_000);
        } else {
          setState({ key, phase: result.transcription_pending ? 'lookup_failed' : 'idle' });
        }
      } catch (error) {
        if (stopped) return;
        if (++failures < 3 && Date.now() < deadline
            && !['voice_session_changed', 'voice_connection_changed'].includes(error.code)) {
          timer = setTimeout(read, 2500);
        } else setState({ key, phase: 'lookup_failed' });
      }
    };
    void read();
    return () => { stopped = true; abort.abort(); clearTimeout(timer); };
  }, [key, agentId, sessionId, contextGeneration, connectionId, scopeKey, requestId, runId, refresh]);

  const current = state?.key === key ? state : { phase: 'transcribing' };
  async function decide(decision) {
    if ((decision === 'confirm' && !enabled) || current.phase !== 'confirmation') return;
    setState({ ...current, phase: decision === 'confirm' ? 'confirming' : 'discarding', notice: '' });
    try {
      await onSend({ ...current.bound, voiceConfirmation: current.confirmation, voiceDecision: decision });
      setState({ key, phase: 'idle' });
    } catch (error) {
      setState({ ...current, phase: 'confirmation', notice: error.code || 'voice_confirmation_outcome_unknown' });
    }
  }
  if (current.phase === 'idle') return null;
  if (current.phase === 'lookup_failed') return <div className="voice-recorder-status" role="status">
    <span>{ui.voice_status_unavailable}</span>
    <button type="button" data-ui-variant="quiet" onClick={() => setRefresh(value => value + 1)}>{ui.checkVoiceStatus}</button>
  </div>;
  return <VoiceRecorderStatus locale={locale} voice={{ state: current, canConfirm: enabled,
    confirm: () => void decide('confirm'), discard: () => void decide('discard'),
    keep: () => void decide('keep') }} />;
}
