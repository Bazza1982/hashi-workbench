import ProgressiveAudioPlayer from './ProgressiveAudioPlayer.jsx';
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
