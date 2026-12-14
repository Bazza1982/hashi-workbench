import ProgressiveAudioPlayer from './ProgressiveAudioPlayer.jsx';
import { previewLimit } from './useVoicePeaks.js';
import VoiceBubble, { readVoiceMedia } from './VoiceBubble.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';

// Ordinary attachments keep their URL deferred until a user gesture. A caller
// with an explicit playback intent (such as Read aloud) can opt into autoPlay.
function automaticPlaybackFailure(error, ui) {
  if (error?.name === 'NotAllowedError') {
    return ui.messageReadAloudPlaybackBlocked
      || 'Audio is ready, but the browser blocked automatic playback. Select Play in the player to allow sound.';
  }
  const reason = String(error?.message || error?.name || 'the browser did not provide a reason');
  return (ui.messageReadAloudPlaybackFailed
    || 'Audio is ready, but playback could not start: {reason}. Select Play to retry.')
    .replace('{reason}', reason);
}

export default function DeferredAudioPlayer(props) {
  if (props.stream) return <ProgressiveAudioPlayer {...props} />;
  if (props.voice) return <VoiceAttachmentPlayer {...props} />;
  return <CompleteAudioPlayer {...props} />;
}

function CompleteAudioPlayer({ sourceUrl, name, ui, autoPlay = false }) {
  const player = useRef(null);
  const playbackAttempt = useRef(0);
  const loadingRef = useRef(false);
  const [loading, setLoading] = useState(Boolean(autoPlay));
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [playbackError, setPlaybackError] = useState(null);
  useEffect(() => {
    const audio = player.current;
    return () => {
      playbackAttempt.current += 1;
      audio?.pause();
      audio?.removeAttribute('src');
      audio?.load();
    };
  }, []);
  const start = useCallback(() => {
    const audio = player.current;
    if (!audio || loadingRef.current) return;
    const attempt = ++playbackAttempt.current;
    loadingRef.current = true;
    setLoading(true); setFailed(false);
    setPlaybackError(null);
    audio.src = sourceUrl;
    let result;
    try { result = audio.play(); }
    catch (error) {
      loadingRef.current = false;
      setLoading(false);
      if (autoPlay) setPlaybackError(error);
      return;
    }
    void Promise.resolve(result).then(() => {
      if (playbackAttempt.current === attempt) {
        loadingRef.current = false;
        setLoading(false);
      }
    }).catch((error) => {
      if (playbackAttempt.current !== attempt) return;
      loadingRef.current = false;
      setLoading(false);
      if (autoPlay) setPlaybackError(error);
    });
  }, [autoPlay, sourceUrl]);
  useEffect(() => {
    if (!autoPlay || !sourceUrl) return;
    start();
  }, [autoPlay, sourceUrl, start]);
  return <div className="msg-deferred-audio">
    <audio ref={player} className="msg-voice-player" controls={ready} preload="none"
      style={ready ? undefined : { display: 'none' }} aria-label={name}
      onLoadedMetadata={() => { loadingRef.current = false; setReady(true); setLoading(false); }}
      onError={() => { loadingRef.current = false; setFailed(true); setReady(false); setLoading(false); }} />
    {!ready && (!autoPlay || playbackError) ? <button type="button" className="msg-audio-start" data-ui-variant="quiet"
      aria-label={ui.chatAudioPlay + ': ' + name} disabled={loading} onClick={start}>
      <span aria-hidden="true">▶</span> {loading ? ui.attachmentViewerLoading : ui.chatAudioPlay}
    </button> : null}
    {failed ? <span role="status">{ui.attachmentViewerLoadFailed}</span> : null}
    {!failed && playbackError ? <span className="msg-read-aloud-status is-failed" role="status">
      {automaticPlaybackFailure(playbackError, ui)}
    </span> : null}
  </div>;
}

function VoiceAttachmentPlayer({ sourceUrl, durationMs, sizeBytes, timestamp, transcript, ui, autoPlay, onDetails, visible = true }) {
  const player = useRef(null);
  const [media, setMedia] = useState({ duration: 0, position: 0, rate: 1 });
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState(null);
  const sync = event => setMedia(readVoiceMedia(event.currentTarget));
  useEffect(() => {
    const audio = player.current;
    const view = audio.ownerDocument.defaultView;
    const pause = event => { if (event.detail !== audio) audio.pause(); };
    view.addEventListener('hashi-speech-start', pause);
    return () => {
      view.removeEventListener('hashi-speech-start', pause);
      if (!audio.paused) audio.pause();
      if (audio.hasAttribute('src')) {
        audio.removeAttribute('src');
        audio.load();
      }
    };
  }, [sourceUrl]);

  useEffect(() => {
    if (!visible && player.current && !player.current.paused) player.current.pause();
  }, [visible]);
  const toggle = useCallback(async () => {
    const audio = player.current;
    if (!audio?.isConnected) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    setError(null);
    if (!audio.hasAttribute('src') || audio.error) audio.src = sourceUrl;
    const view = audio.ownerDocument.defaultView;
    view.dispatchEvent(new view.CustomEvent('hashi-speech-start', { detail: audio }));
    try {
      await audio.play();
    } catch (failure) {
      if (failure.name !== 'AbortError') setError(failure);
    }
  }, [sourceUrl]);
  useEffect(() => { if (autoPlay && sourceUrl) void toggle(); }, [autoPlay, sourceUrl, toggle]);
  return <VoiceBubble ui={ui} transcript={transcript} onDetails={onDetails} timestamp={timestamp}
    previewUrl={sizeBytes > 0 && sizeBytes <= previewLimit && durationMs > 0 && durationMs <= 120000 ? sourceUrl : null}
    {...media} playing={playing}
    duration={media.duration || (Number(durationMs) > 0 ? Number(durationMs) / 1000 : 0)}
    onToggle={sourceUrl ? toggle : undefined}
    onSeek={media.duration > 0 ? seconds => {
      player.current.currentTime = seconds;
      setMedia(readVoiceMedia(player.current));
    } : undefined}
    onRate={rate => { player.current.defaultPlaybackRate = rate; player.current.playbackRate = rate; }}
    status={(!sourceUrl || error) ? ui.attachmentViewerLoadFailed : null}>
    <audio ref={player} className="msg-voice-player" hidden preload="none"
      onLoadedMetadata={sync} onDurationChange={sync} onTimeUpdate={sync} onRateChange={sync}
      onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onError={() => setError(player.current?.error)} />
  </VoiceBubble>;
}
