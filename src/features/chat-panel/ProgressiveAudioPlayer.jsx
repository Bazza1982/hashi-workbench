import { useCallback, useEffect, useRef, useState } from 'react';
import VoiceBubble, { readVoiceMedia } from './VoiceBubble.jsx';
import { formatSpeechFailure } from './speechPresentation.js';

const clock = value => {
  const seconds=Math.max(0,Math.floor(value||0));
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
};

// Each source is a complete validated Opus file. The next is prefetched while
// this one plays. Small completed readings can also seek across parts.
export default function ProgressiveAudioPlayer({stream,name,ui,autoPlay=true,command,onPlayback,voice=false,reading,transcript,timestamp,visible=true}) {
  const player=useRef(null), preload=useRef(null), current=useRef(0);
  const pending=useRef(null), intent=useRef(autoPlay), attempt=useRef(0);
  const elapsed=useRef(0), cleanup=useRef(null);
  const [state,setState]=useState('ready'), [error,setError]=useState(null);
  const [position,setPosition]=useState(0);
  const [media,setMedia]=useState({duration:0,position:0,rate:1});
  const [timeline,setTimeline]=useState(null);
  const complete=reading?.reason!=='voice_reply' && reading?.state==='completed' && reading.parts?.length>1;
  const visibleRef=useRef(visible);
  visibleRef.current=visible;
  const syncMedia=event=>{ if(voice)setMedia(readVoiceMedia(event.currentTarget)); };
  const report=useCallback((phase,extra={})=>{
    onPlayback?.(phase);
    const audio=player.current;
    const EventClass=audio?.ownerDocument.defaultView.CustomEvent;
    if (audio) audio.dispatchEvent(new EventClass('hashi-speech-progress',{
      bubbles:true,detail:{phase,index:current.current,elapsed:elapsed.current,...extra},
    }));
  },[onPlayback]);
  const stop=useCallback(()=>{
    attempt.current+=1;intent.current=false;player.current?.pause();
    stream.dispose();setState('stopped');report('stopped');
    for(const audio of [player.current,preload.current]) {
      audio?.removeAttribute('src');audio?.load();
    }
  },[report,stream]);
  const prefetch=useCallback(index=>{
    // Attach a rejection handler immediately: the current part may last minutes.
    pending.current=stream.part(index).then(part=>{
      if(part && preload.current) preload.current.src=part.url;
      return {part};
    },failure=>({failure}));
  },[stream]);
  const play=useCallback(async()=>{
    const audio=player.current;
    if(!audio || stream.stopped || (voice && (!audio.isConnected || !visibleRef.current)))return;
    intent.current=true;setError(null);
    const view=audio.ownerDocument.defaultView;
    view.dispatchEvent(new view.CustomEvent('hashi-speech-start',{detail:stream.path}));
    try { await audio.play(); }
    catch(failure){setError(failure);setState('blocked');}
  },[stream,voice]);
  useEffect(()=>{
    clearTimeout(cleanup.current);
    const audio=player.current, first=stream.cache.get(0);
    if(!audio||!first)return undefined;
    audio.src=first.url;
    prefetch(1);
    if(autoPlay)void play();
    return ()=>{
      attempt.current+=1;audio.pause();
      // A development StrictMode remount must not dispose a live stream.
      cleanup.current=setTimeout(()=>{
        stream.dispose(); audio.removeAttribute('src');audio.load();
        preload.current?.removeAttribute('src');preload.current?.load();
      },0);
    };
  },[autoPlay,play,prefetch,stream]);
  useEffect(()=>{
    const view=player.current?.ownerDocument.defaultView;
    const replace=event=>{
      if(event.detail!==stream.path && !stream.stopped)stop();
    };
    view?.addEventListener('hashi-speech-start',replace);
    return ()=>view?.removeEventListener('hashi-speech-start',replace);
  },[stop,stream]);
  useEffect(()=>{
    if (voice && !visible) { intent.current=false;player.current?.pause(); }
  },[voice,visible]);
  const advance=useCallback(async({retry=false}={})=>{
    const number=++attempt.current;
    setError(null);setState('waiting');
    report('waiting');
    try {
      if(retry)await stream.retry();
      const result=retry ? await stream.part(current.current).then(part=>({part}))
        : await pending.current;
      if(number!==attempt.current)return;
      if(result?.failure)throw result.failure;
      const part=result?.part;
      if(!part){
        setState('ended');intent.current=false;report('ended');return;
      }
      const audio=player.current;
      const rate=audio.playbackRate;
      audio.src=part.url;
      audio.playbackRate=rate;
      setState('ready');
      prefetch(current.current+1);
      if(intent.current)await play();
      else audio.load();
    } catch(failure){
      if(number!==attempt.current || stream.stopped)return;
      setError(failure);setState('failed');report('failed',{code:failure.code});
    }
  },[play,prefetch,report,stream]);
  const ended=useCallback(()=>{
    const audio=player.current;
    elapsed.current+=Number.isFinite(audio.duration)?audio.duration:0;
    setPosition(elapsed.current);
    report('part-ended');
    current.current+=1;
    stream.acknowledge(current.current);
    void advance();
  },[advance,report,stream]);
  const restart=useCallback(()=>{
    current.current=0;elapsed.current=0;setPosition(0);
    const first=stream.cache.get(0);
    if(!first)return;
    player.current.src=first.url;
    prefetch(1);setState('ready');void play();
  },[play,prefetch,stream]);
  useEffect(()=>{
    if(command?.action==='stop')stop();
    if(command?.action==='play')void play();
    if(command?.action==='replay')restart();
    if(command?.action==='pause'){intent.current=false;player.current?.pause();setState('paused');report('paused');}
  },[command,play,restart,report,stop]);
  const audioElement = <audio ref={player} className="msg-voice-player"
      hidden={voice} controls={!voice && !['waiting','failed','ended','stopped'].includes(state)} preload="auto" aria-label={name}
      data-speech-part={current.current}
      onPlaying={()=>{
        if (voice && (!player.current?.isConnected || !visibleRef.current)) {
          intent.current=false;player.current?.pause();return;
        }
        intent.current=true;setState('playing');report('playing');
      }}
      onPause={()=>{if(player.current?.paused&&!player.current.ended&&!stream.stopped){intent.current=false;setState('paused');report('paused');}}}
      onEmptied={syncMedia} onLoadedMetadata={syncMedia} onDurationChange={syncMedia} onRateChange={syncMedia}
      onTimeUpdate={event=>{syncMedia(event);setPosition(elapsed.current+event.currentTarget.currentTime);}}
      onEnded={ended}
      onError={()=>{if(!stream.stopped){setError(new Error(ui.attachmentViewerLoadFailed));setState('media-failed');}}} />;
  const preloadElement = <audio ref={preload} preload="auto" hidden aria-hidden="true" />;
  const failure = ['blocked','failed','media-failed'].includes(state)
    ? (error?.name==='NotAllowedError' ? ui.messageReadAloudPlaybackBlocked : formatSpeechFailure(error,ui)) : '';
  if (voice) {
    const toggle = () => {
      if (state==='ended') restart();
      else if (state==='failed') void advance({retry:true});
      else if (state==='playing') player.current?.pause();
      else void play();
    };
    const waiting = state==='waiting';
    const finished = state==='ended';
    const completedDuration = Math.round(position);
    const partNumber = !timeline && !finished && stream.total!==1 ? current.current + 1 : undefined;
    return <div className="voice-bubble-attachment" data-speech-state={state}>
      <VoiceBubble ui={ui} timestamp={timestamp} expandedInitially
        reading={complete ? reading : null} onTimeline={setTimeline}
        previewUrl={complete ? undefined : stream.cache.get(current.current)?.url} transcript={transcript} playing={state==='playing'}
        busy={waiting || state==='stopped' || (state==='failed' && stream.persistent && !stream.canRetry)}
        onToggle={toggle} {...media} partNumber={partNumber} partCount={stream.total}
        position={timeline ? (finished ? timeline.duration : position) : waiting ? 0 : finished ? completedDuration : media.position}
        duration={timeline ? timeline.duration : waiting ? 0 : finished ? completedDuration : media.duration}
        onSeek={finished || waiting ? undefined : async seconds=>{
          const audio=player.current;
          if (!audio) return;
          let index=0, offset=0;
          const durations=timeline?.durations;
          while (durations && index+1<durations.length && offset+durations[index]<=seconds)
            offset+=durations[index++];
          const token=++attempt.current;
          if (durations && index!==current.current) {
            try {
              const part=await stream.part(index);
              if (token!==attempt.current || stream.stopped || !part) return;
              const resume=intent.current;
              current.current=index;
              elapsed.current=offset;
              audio.src=part.url;
              audio.playbackRate=audio.defaultPlaybackRate;
              prefetch(index+1);
              if(resume) void play();
            } catch(failure) {
              if(token===attempt.current){setError(failure);setState('media-failed');}
              return;
            }
          }
          audio.currentTime=seconds-offset;
          setPosition(elapsed.current+audio.currentTime);
          setMedia(readVoiceMedia(audio));
        }}
        onRate={rate=>{
          if (!player.current) return;
          player.current.defaultPlaybackRate=rate;player.current.playbackRate=rate;
        }}
        status={waiting ? ui.messageReadAloudPreparing : failure}>
        {audioElement}{preloadElement}
      </VoiceBubble>
    </div>;
  }
  return <div className="msg-deferred-audio msg-progressive-audio" data-speech-state={state}>
    {audioElement}{preloadElement}
    <span className="msg-speech-elapsed" aria-live="off">{clock(position)}</span>
    {state==='waiting'?<span role="status">{ui.messageReadAloudPreparing}</span>:null}
    {!['ended','stopped'].includes(state)?<button type="button" data-ui-variant="quiet" onClick={stop}>
      {ui.speechStop}
    </button>:null}
    {state==='ended'?<button type="button" className="msg-audio-start" data-ui-variant="quiet" onClick={restart}>
      {ui.chatAudioPlay}
    </button>:null}
    {['blocked','failed','media-failed'].includes(state)?<>
      <span role="status" className="msg-read-aloud-status is-failed">{failure}</span>
      {state!=='failed'||!stream.persistent||stream.canRetry?<button type="button" className="msg-audio-retry" data-ui-variant="quiet"
        onClick={()=>state==='blocked'||state==='media-failed'?void play():void advance({retry:true})}>
        {ui.speechRetry}
      </button>:null}
    </>:null}
  </div>;
}
