import React from 'react';
import { recordingExtension } from '../../../shared/voiceFormatPolicy.js';
import { getVoiceText } from './voiceText.js';
import { getChatRuntimeText } from './chatRuntimeText.js';
import { NoticeDismiss } from '../shared/NoticeDismiss.jsx';
import { useComposerNotice } from './useComposerNotice.js';
import './voice-recorder.css';

export function VoiceRecorderButton({ voice, locale, disabled = false, hidden = false }) {
  const ui = getVoiceText(locale);
  const { phase } = voice.state;
  // The composer holds this microphone and the send arrow at the same time and
  // only hides the inactive one, so the action row keeps its nodes for a whole
  // input session. The microphone is not a send button, so it stays out of the
  // `.send` selector that names the one action a person can see.
  return <button type="button" hidden={hidden}
    className={`voice-recorder-button ${phase === 'recording' ? 'recording' : ''}`}
    data-ui-variant="primary" {...voice.buttonProps}
    disabled={disabled || voice.supported === false || ['stopping', 'uploading', 'retained', 'failed', 'confirmation', 'confirming', 'discarding'].includes(phase)}
    aria-label={phase === 'recording' ? ui.recording : ui.microphone}
    aria-pressed={phase === 'recording'} title={ui[voice.availability?.notice] || ui.microphone}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10v2a7 7 0 0014 0v-2M12 19v3M8 22h8" />
    </svg>
  </button>;
}

export function VoiceRecorderStatus({ voice, locale }) {
  const ui = getVoiceText(locale);
  const { phase, notice, elapsedMs = 0, recording, confirmation, uncertain } = voice.state;
  const idle = phase === 'idle' && !recording && !confirmation;
  const silent = !notice || ['sent', 'cancelled', 'confirmation_discarded'].includes(notice);
  // A delayed message already has a persistent decision card in the transcript.
  const temporary = ['too_short', 'scope_changed', 'message_confirmation_required'].includes(notice);
  const feedback = useComposerNotice(idle && !silent ? voice.state : null, temporary);
  if (idle && !feedback.visible) return null;
  const runtime = getChatRuntimeText(locale);
  if (confirmation && ['confirmation', 'confirming', 'discarding'].includes(phase)) {
    const outcome = notice && notice !== 'voice_confirmation_required' ? ui[notice] || ui.voice_confirmation_outcome_unknown : '';
    return <div className="voice-recorder-status voice-confirmation" role="group" aria-label={ui.confirmationTitle}>
      <strong>{ui.confirmationTitle}</strong>
      <p className="voice-confirmation-transcript" aria-label={ui.transcriptLabel}>{confirmation.transcript}</p>
      <span role="status" aria-live="polite">{outcome || ui[phase] || ui.confirmationInstruction}</span>
      <div className="voice-confirmation-actions">
        <button type="button" data-ui-variant="primary"
          disabled={(voice.canConfirm ?? voice.canSend) === false || phase !== 'confirmation'} onClick={voice.confirm}>{ui.confirmTranscript}</button>
        {voice.keep ? <button type="button" data-ui-variant="secondary"
          disabled={voice.canKeep === false || phase !== 'confirmation'} onClick={voice.keep}>{ui.keepTranscript}</button> : null}
        <button type="button" data-ui-variant="quiet"
          disabled={phase !== 'confirmation'} onClick={voice.discard}>{ui.discardTranscript}</button>
      </div>
    </div>;
  }
  const seconds = Math.floor(elapsedMs / 1000);
  const duration = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .slice(seconds >= 3600 ? 0 : 1)
    .map((value, index) => String(value).padStart(index ? 2 : 1, '0')).join(':');
  const text = phase === 'recording' ? `${ui.recording} ${duration} · ${ui.toggleHint}`
    : notice === 'message_confirmation_required' ? runtime.message_confirmation_required
    : phase === 'failed' && uncertain ? ui.voice_outcome_unknown
      : ui[notice] || ui[phase] || ui.voice_upload_failed;
  // F63: an oversized recording cannot be sent, so offer a plain Blob download
  // instead of a Send action that would refuse to run.
  const download = () => {
    const blob = recording?.blob;
    if (!blob || typeof URL?.createObjectURL !== 'function') return;
    let extension = 'webm';
    try { extension = recordingExtension(blob.type); } catch { /* unknown type: keep the fallback name */ }
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = `voice-message.${extension}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL?.(href), 1000);
  };
  return <div className="voice-recorder-status">
    <span role="status" aria-live={phase === 'recording' ? 'off' : 'polite'}>{text}</span>
    {idle && !temporary ?
      <NoticeDismiss label={runtime.dismissNotice} onDismiss={feedback.dismiss} /> : null}
    {phase === 'recording' ? <button type="button" data-ui-variant="primary" onClick={voice.finish}>{ui.send}</button> : null}
    {['permission_pending', 'recording', 'stopping'].includes(phase)
      ? <button type="button" data-ui-variant="quiet" onClick={voice.cancel}>{ui.cancel}</button> : null}
    {recording && ['retained', 'failed'].includes(phase) ? <>
      {notice === 'too_large'
        ? <button type="button" data-ui-variant="secondary" onClick={download}>{ui.download}</button>
        : notice !== 'voice_not_supported' ? <button type="button" data-ui-variant="secondary" disabled={voice.canSend === false} onClick={voice.retry}>{uncertain ? ui.uncertainRetry : phase === 'retained' ? ui.send : ui.retry}</button> : null}
      <button type="button" data-ui-variant="quiet" onClick={voice.discard}>{ui.discard}</button>
    </> : null}
  </div>;
}
