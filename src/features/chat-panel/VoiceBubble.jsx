import { useEffect, useId, useState } from 'react';
import { getChatMessageText } from './chatMessageText.js';
import { useVoicePeaks } from './useVoicePeaks.js';
import './voice-bubble.css';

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

export default function VoiceBubble({ ui, transcript, timestamp, previewUrl, reading, onTimeline, expandedInitially = false, busy = false, playing = false, onToggle,
  duration = 0, position = 0, partNumber, partCount, rate = 1, onSeek, onRate, onDetails, status, children }) {
  const labels = getChatMessageText(ui.chatMessageLocale);
  const transcriptId = useId();
  const [expanded, setExpanded] = useState(expandedInitially);
  const [waveRef, preview] = useVoicePeaks(previewUrl, reading);
  const timeline = reading ? preview : null;
  useEffect(() => { onTimeline?.(timeline); }, [onTimeline, timeline]);
  const levels = preview?.levels || [];
  const length = duration || preview?.duration;
  const total = length ? clock(Math.max(1, Math.round(length))) : '–:––';
  const progress = duration ? Math.min(1, position / duration) : 0;
  const partLabel = partNumber && !(preview?.durations.length > 1)
    ? (partCount ? labels.chatAudioPartOf : labels.chatAudioPart)
      .replace('{part}', partNumber).replace('{count}', partCount)
    : '';
  const seekLabel = partLabel ? labels.chatAudioPosition + ' · ' + partLabel : labels.chatAudioPosition;

  const showRate = onRate && (playing || position > 0 || rate !== 1);
  const compactWidth = Math.min(280, 178 + Math.round(length || 0) * 3);
  const width = (expanded && transcript) || partLabel ? 280 : Math.max(compactWidth, showRate ? 240 : 0);

  return <div className="voice-bubble" style={{ '--voice-width': width + 'px' }}>
    <button className="voice-bubble-toggle" type="button" onClick={onToggle} disabled={busy || !onToggle}
      aria-label={playing ? labels.chatAudioPause : labels.chatAudioPlay}>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
        {playing ? <path d="M6 4h4v16H6zm8 0h4v16h-4z" /> : <path d="M8 4v16l13-8z" />}
      </svg>
    </button>
    <div className="voice-bubble-main">
      <div className="voice-bubble-track">
        <div ref={waveRef} className="voice-bubble-wave" style={{ '--played': progress * 100 + '%' }} aria-hidden="true">
          {levels.map((level, index) => <span key={index} className={(index + 1) / levels.length <= progress ? 'is-played' : ''}
            style={{ '--voice-bar-height': level + '%' }} />)}
        </div>
        {onSeek && duration > 0 ? <input type="range" min="0" max={duration} step="0.01"
          value={Math.min(position, duration)} aria-label={seekLabel}
          aria-valuetext={clock(position)} onInput={event => onSeek(event.currentTarget.valueAsNumber)} /> : null}
      </div>
      <div className="voice-bubble-meta">
        <span className="voice-bubble-time">{partLabel ? partLabel + ' · ' : ''}{position || playing ? clock(position) + ' / ' : ''}{total}</span>
        {showRate ? <button className="voice-bubble-rate" type="button"
          aria-label={labels.chatAudioSpeed + ' ' + rate + '×'}
          onClick={() => onRate(rates[(rates.indexOf(rate) + 1) % rates.length])}>{rate}×</button> : null}
        {onDetails ? <button type="button" className="voice-bubble-details" aria-label={labels.chatAudioDetails}
          onClick={onDetails}>…</button> : null}
        {transcript ? <button type="button" className="voice-bubble-text-toggle" aria-controls={transcriptId}
          aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? labels.chatAudioCollapse : labels.chatAudioTranscript}</button> : null}
        {timestamp}
      </div>
    </div>
    {transcript ? <div id={transcriptId} className="voice-bubble-transcript" hidden={!expanded}>{transcript}</div> : null}
    {status ? <div className="voice-bubble-status" role="status">{status}</div> : null}
    {children}
  </div>;
}
