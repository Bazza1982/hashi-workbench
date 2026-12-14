import { useId, useState } from 'react';
import { getChatMessageText } from './chatMessageText.js';
import './voice-bubble.css';

const levels = [20, 36, 56, 32, 72, 94, 58, 82, 45, 28, 46, 72, 91, 64, 34, 56,
  76, 52, 25, 42, 68, 88, 75, 46, 28, 61, 83, 59, 37, 66, 48, 24];
const rates = [1, 1.5, 2];

function clock(value) {
  const seconds = Math.max(0, Math.floor(value || 0));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export function readVoiceMedia(audio) {
  return {
    duration: Number.isFinite(audio.duration) ? audio.duration : 0,
    position: audio.currentTime || 0,
    rate: audio.playbackRate,
  };
}

export default function VoiceBubble({ ui, transcript, busy = false, playing = false, onToggle,
  duration = 0, position = 0, partNumber, partCount, rate = 1, onSeek, onRate, onDetails, status, children }) {
  const labels = getChatMessageText(ui.chatMessageLocale);
  const transcriptId = useId();
  const [expanded, setExpanded] = useState(false);
  const progress = duration ? Math.min(1, position / duration) : 0;
  const partLabel = partNumber
    ? (partCount ? labels.chatAudioPartOf : labels.chatAudioPart)
      .replace('{part}', partNumber).replace('{count}', partCount)
    : '';
  const seekLabel = partLabel ? labels.chatAudioPosition + ' · ' + partLabel : labels.chatAudioPosition;

  return <div className="voice-bubble">
    <button className="voice-bubble-toggle" type="button" onClick={onToggle} disabled={busy || !onToggle}
      aria-label={playing ? labels.chatAudioPause : labels.chatAudioPlay}>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
        {playing ? <path d="M6 4h4v16H6zm8 0h4v16h-4z" /> : <path d="M8 4v16l13-8z" />}
      </svg>
    </button>
    <div className="voice-bubble-main">
      <div className="voice-bubble-track">
        <div className="voice-bubble-wave" aria-hidden="true">
          {levels.map((level, index) => <span key={index} className={(index + 1) / levels.length <= progress ? 'is-played' : ''}
            style={{ '--voice-bar-height': level + '%' }} />)}
        </div>
        {onSeek && duration > 0 ? <input type="range" min="0" max={duration} step="0.01"
          value={Math.min(position, duration)} aria-label={seekLabel}
          aria-valuetext={clock(position)} onInput={event => onSeek(event.currentTarget.valueAsNumber)} /> : null}
      </div>
      <div className="voice-bubble-meta">
        <span className="voice-bubble-time">{partLabel ? partLabel + ' · ' : ''}{clock(position)}{duration > 0 ? ' / ' + clock(Math.round(duration)) : ''}</span>
        <button className="voice-bubble-rate" type="button" disabled={!onRate}
          aria-label={labels.chatAudioSpeed + ' ' + rate + '×'}
          onClick={() => onRate(rates[(rates.indexOf(rate) + 1) % rates.length])}>{rate}×</button>
        {onDetails ? <button type="button" className="voice-bubble-details" aria-label={labels.chatAudioDetails}
          onClick={onDetails}>…</button> : null}
        {transcript ? <button type="button" className="voice-bubble-text-toggle" aria-controls={transcriptId}
          aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{labels.chatAudioTranscript}</button> : null}
      </div>
    </div>
    {transcript ? <div id={transcriptId} className="voice-bubble-transcript" hidden={!expanded}>{transcript}</div> : null}
    {status ? <div className="voice-bubble-status" role="status">{status}</div> : null}
    {children}
  </div>;
}
