import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import VoiceBubble from './VoiceBubble.jsx';
import ProgressiveAudioPlayer from './ProgressiveAudioPlayer.jsx';
import { subscribeReadings, readingSnapshot, configureReadingConnection, loadReadings,
  playSavedReading, deleteReading, readingPhase, closeReadingDock } from './readingPlayback.js';
import { readingText } from './readingText.js';
import { useReadingDockPosition } from './useReadingDockPosition.js';
import './readings.css';
import { formatSpeechFallback } from './speechPresentation.js';
import { getChatMessageText } from './chatMessageText.js';
export function isVisibleSavedReading(record, agent, connectionId) {
  if (!record || record.agent !== agent || record.connection_id !== connectionId) return false;
  if (record.result?.skipped) return false;
  if (record.state !== 'running' && !(record.parts?.length)) return false;
  return true;
}
// The failure line belongs to the "show more readings" action: the transcript
// only reports it while that action is still on offer. A silent preload failure
// has no action behind it, so it never reaches the chat.
export function savedReadingsLoadErrorVisible({ readOnly = false, loadError = false, hasMore = false } = {}) {
  return Boolean(!readOnly && loadError && hasMore);
}
export function useSavedReadings(agent, { readOnly = false } = {}) {
  const state = useSyncExternalStore(subscribeReadings, readingSnapshot, readingSnapshot);
  const [next, setNext] = useState(null), [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let stale = false;
    setNext(null);
    setLoadError(false);
    if (readOnly) return;
    // Background preload: nobody asked for this list yet, so a failure here stays
    // silent instead of painting an error under an ordinary chat transcript.
    void loadReadings(agent).then(page => { if (!stale) setNext(page?.next || null); })
      .catch(() => {});
    return () => { stale = true; };
  }, [agent, state.connectionId, readOnly]);
  const more = async () => {
    if (readOnly) return;
    setLoadError(false);
    try {
      const page = await loadReadings(agent, { before: next });
      if (page) setNext(page.next || null);
    } catch {
      setLoadError(true);
    }
  };
  return { state, records:state.entries.filter(record => isVisibleSavedReading(record, agent, state.connectionId)), next, more, loadError };
}
// Move the stable portal host, never recreate the media element on navigation.
function placeHost(host, target) {
  if (!host || !target || host.parentNode === target) return;
  const audio = host.querySelector('audio.msg-voice-player');
  const resume = audio && !audio.paused, position = audio?.currentTime, rate = audio?.playbackRate;
  if (target.moveBefore && host.isConnected && target.isConnected) target.moveBefore(host, null);
  else {
    target.appendChild(host);
    if (audio && Number.isFinite(position)) audio.currentTime = position;
    if (audio && rate) audio.playbackRate = rate;
    if (resume) void audio.play().catch(() => {});
  }
}
export function ReadingCard({ reading, language='en', transcript, timestamp, portalActions }) {
  const state = useSyncExternalStore(subscribeReadings, readingSnapshot, readingSnapshot);
  const text=readingText(language), [error,setError]=useState('');
  const slotRef = useRef(null);
  const [bodyTarget, setBodyTarget] = useState(null);
  const playerSlot = useCallback(node => {
    const doc = node?.ownerDocument || slotRef.current?.ownerDocument;
    if (!node && slotRef.current) {
      const host = slotRef.current.querySelector('.reading-player-host');
      // Move a manual reading before React removes the slot from the document.
      if (host?.readingFallback?.isConnected) placeHost(host, host.readingFallback);
      else {
        host?.querySelector('audio.msg-voice-player')?.pause();
        host?.remove();
      }
    }
    slotRef.current = node;
    if(doc) queueMicrotask(() => doc.dispatchEvent(new doc.defaultView.Event('hashi-reading-slots')));
  }, []);
  const active=state.active?.id===reading.id, count=reading.parts?.length||0;
  // The shared player only owns a slot while it has audio to show; a failed or
  // not-yet-started reading keeps its own playable entry instead of an empty bar.
  const playerReady=active && Boolean(state.active?.asset) && state.phase!=='stopped';
  // Keep rich text in the message's React tree (including mobile resource
  // actions) even when the shared player moves into or out of this slot.
  const showBody = playerReady && Boolean(transcript);
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!showBody || !slot) {
      setBodyTarget(null);
      return;
    }
    const locate = () => setBodyTarget(slot.querySelector('[data-voice-body]'));
    const observer = new slot.ownerDocument.defaultView.MutationObserver(locate);
    observer.observe(slot, { childList: true, subtree: true });
    locate();
    return () => observer.disconnect();
  }, [showBody]);
  // The active player is a portal owned by ReadingDock. Its React events
  // bypass the transcript, so receive them at the physical message slot.
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot || !playerReady || !portalActions) return;
    const listeners = Object.entries(portalActions);
    for (const [type, fn] of listeners) slot.addEventListener(type, fn);
    return () => {
      for (const [type, fn] of listeners) slot.removeEventListener(type, fn);
    };
  }, [playerReady, portalActions]);
  if (reading.state !== 'running' && !count && !(active && state.active?.asset)) return null;
  const busy=reading.state==='running' && !count;
  const phase=active ? state.phase : '';
  const action=async fn => { setError(''); try { await fn(); } catch(failure) { setError(failure.message); } };
  const first=reading.parts?.[0]||{};
  const notice=first.notice||formatSpeechFallback({fallbackFrom:first.fallback_from,provider:first.provider,
    fallbackReason:first.fallback_reason,fallbackReasonCode:first.fallback_reason_code},getChatMessageText(language));
  const standalone = !reading.source?.message_key && reading.reason !== 'voice_reply';
  return <div className="reading-card is-voice-line"
    data-reading-id={reading.id} data-reading-state={reading.state} data-reading-line={reading.reason}>
    <div className="reading-player-slot" ref={playerSlot} data-voice-time={timestamp?.props.children}
      data-has-body={transcript ? 'true' : undefined}>
    {/* Keep the message at full height until the shared player has a transcript slot. */}
    {showBody ? (bodyTarget ? createPortal(transcript, bodyTarget) :
      <div className="voice-bubble-transcript">{transcript}</div>) : null}
    {playerReady ? null : <VoiceBubble ui={{chatMessageLocale:language}} transcript={transcript} expandedInitially timestamp={timestamp}
      reading={reading} duration={count === 1 ? first.duration_ms / 1000 || 0 : 0}
      partNumber={count > 1 ? 1 : undefined} partCount={count}
      onToggle={count ? () => void action(() => playSavedReading(reading)) : undefined}
      busy={active && phase==='preparing'} status={error || (active && phase==='failed' ? text.failed : busy ? text.preparing : null)} />}
    </div>
    {standalone && count > 0 ? <div className="reading-actions">
      <button type="button" data-ui-variant="quiet" onClick={() => {
        if (window.confirm(text.confirmVoiceDelete)) void action(() => deleteReading(reading));
      }}>{text.remove}</button>
    </div> : null}
    {notice ? <span role="status" className="reading-notice">{notice}</span> : null}
    {reading.state === 'failed' && count > 0 ? <span role="status">{text.partial}</span> : null}
  </div>;
}
export default function ReadingDock({ connectionId, ui, language='en', activeAgentId, onOpenAgent, outsideChat=false }) {
  const state=useSyncExternalStore(subscribeReadings,readingSnapshot,readingSnapshot);
  const active=state.active, text=readingText(language);
  const fallback=useRef(null);
  const [host]=useState(()=>typeof document==='undefined'?null:document.createElement('div'));
  const [inlineId,setInlineId]=useState(null);
  const [presentedVoiceId,setPresentedVoiceId]=useState(null);
  const [voiceTime,setVoiceTime]=useState('');
  const [hasBody,setHasBody]=useState(false);
  const voiced=active?.reason==='voice_reply';
  // An already presented reply can travel to other pages. Switching chats still pauses it.
  const inlineOnly=voiced && !(outsideChat && active.id && presentedVoiceId===active.id
    && (!activeAgentId || activeAgentId===active.agent));
  useEffect(()=>{configureReadingConnection(connectionId);return()=>configureReadingConnection('');},[connectionId]);
  const phase=useCallback(value=>{if(active?.id)readingPhase(active.id,value);},[active?.id]);
  useLayoutEffect(()=>{
    if(!host)return undefined;
    if(!active){host.remove();setPresentedVoiceId(null);setInlineId(null);return undefined;}
    host.className='reading-player-host';
    host.readingFallback=inlineOnly ? null : fallback.current;
    const locate=()=>{
      const slots=[...document.querySelectorAll('[data-reading-line] .reading-player-slot')];
      const target=slots.find(slot=>active.connectionId===state.connectionId && slot.parentElement.dataset.readingId===active.id
        && (!activeAgentId || activeAgentId===active.agent) && slot.parentElement.getClientRects().length
        && !slot.closest('[hidden], [data-voice-transcript="inactive"]'));
      if (target) {
        placeHost(host,target);
        setVoiceTime(target.dataset.voiceTime);
        setHasBody(target.dataset.hasBody === 'true');
        setPresentedVoiceId(active.id);
        setInlineId(active.id);
      } else {
        setInlineId(null);
        if (inlineOnly) {
          host.querySelector('audio.msg-voice-player')?.pause();
          host.remove();
        } else {
          placeHost(host,fallback.current);
          setPresentedVoiceId(active.id);
          setHasBody(false);
          setVoiceTime('');
        }
      }
    };
    locate();
    const observer=new host.ownerDocument.defaultView.MutationObserver(locate);
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','style','class','data-voice-transcript','data-voice-time','data-has-body']});
    document.addEventListener('hashi-reading-slots',locate);
    return()=>{observer.disconnect();document.removeEventListener('hashi-reading-slots',locate);};
  },[host,active?.id,active?.agent,active?.connectionId,activeAgentId,state.connectionId,inlineOnly]);
  useEffect(()=>()=>host?.remove(),[host]);
  const record=state.entries.find(item=>item.id===active?.id && item.connection_id===active.connectionId) || active?.record;
  const inline=active?.id && inlineId===active.id && (Boolean(active.asset) || state.phase==='preparing');
  const floating=active && !inlineOnly && !inline && !['stopped','ended'].includes(state.phase);
  const handle=useReadingDockPosition(fallback, floating, active?.id, placeHost);
  const ready=active?.asset && state.phase!=='stopped' && presentedVoiceId===active.id;
  return <>
    <div data-reading-fallback className="reading-fallback">
      {active && !inlineOnly ? <aside className="reading-dock is-compact" hidden={!floating}
        aria-label={text.title} data-global-reading={active.id || 'preparing'}>
        <button type="button" className="reading-grip" aria-label={text.move} title={text.move} {...handle}>
          <svg width="16" height="22" viewBox="0 0 16 22" fill="currentColor" aria-hidden="true">
            <path d="M4 4h3v3H4zm5 0h3v3H9zM4 10h3v3H4zm5 0h3v3H9zM4 16h3v3H4zm5 0h3v3H9z"/>
          </svg>
        </button>
        <div className="reading-mini-slot" ref={fallback} />
        {!active.asset ? <span role="status">{state.phase==='failed' ? text.failed : text.preparing}</span> : null}
        {active.connectionId===state.connectionId ? <button type="button" className="reading-return"
          onClick={()=>onOpenAgent?.(active.agent)} aria-label={text.returnTo + ' · ' + active.agent} title={text.returnTo + ' · ' + active.agent}>
          <span>↩ {active.agent}</span>
        </button> : null}
        <button type="button" aria-label={text.close} onClick={closeReadingDock}>×</button>
      </aside> : null}
    </div>
    {host && ready ? createPortal(<>
      <ProgressiveAudioPlayer key={active.id} stream={active.asset.stream} ui={ui} voice
        reading={voiced ? null : record} name={voiced ? ui.speechReply : text.title}
        autoPlay command={state.command} onPlayback={phase} timestamp={voiceTime ? <time>{voiceTime}</time> : null}
        transcript={hasBody ? <div data-voice-body="" /> : null}/>
      {active.storageDegraded ? <p className="reading-notice" role="status">{text.notSaved}</p> : null}
    </>,host) : null}
  </>;
}
