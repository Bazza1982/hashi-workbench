import { useCallback, useEffect, useRef, useState } from 'react';
import { formatSpeechFailure } from './speechPresentation.js';

const clock = value => {
  const seconds=Math.max(0,Math.floor(value||0));
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
};

// Each source is a complete validated Opus file. The next is prefetched while
// this one plays; changing sources happens only at natural sentence boundaries.
// Native controls preserve volume, playback rate, pause, and per-part seeking.
export default function ProgressiveAudioPlayer({stream,name,ui,autoPlay=true,command,onPlayback}) {
  const player=useRef(null), preload=useRef(null), current=useRef(0);
  const pending=useRef(null), intent=useRef(autoPlay), attempt=useRef(0);
  const elapsed=useRef(0), cleanup=useRef(null);
  const [state,setState]=useState('ready'), [error,setError]=useState(null);
  const [position,setPosition]=useState(0);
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
    if(!audio || stream.stopped)return;
    intent.current=true;setError(null);
    const view=audio.ownerDocument.defaultView;
    view.dispatchEvent(new view.CustomEvent('hashi-speech-start',{detail:stream.path}));
    try { await audio.play(); }
    catch(failure){setError(failure);setState('blocked');}
  },[stream]);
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
  return <div className="msg-deferred-audio msg-progressive-audio" data-speech-state={state}>
    <audio ref={player} className="msg-voice-player"
      controls={!['waiting','failed','ended','stopped'].includes(state)} preload="auto" aria-label={name}
      data-speech-part={current.current}
      onPlaying={()=>{intent.current=true;setState('playing');report('playing');}}
      onPause={()=>{if(!player.current?.ended&&!stream.stopped){intent.current=false;setState('paused');report('paused');}}}
      onTimeUpdate={()=>setPosition(elapsed.current+(player.current?.currentTime||0))}
      onEnded={ended}
      onError={()=>{if(!stream.stopped){setError(new Error(ui.attachmentViewerLoadFailed));setState('media-failed');}}} />
    <audio ref={preload} preload="auto" style={{display:'none'}} aria-hidden="true" />
    <span className="msg-speech-elapsed" aria-live="off">{clock(position)}</span>
    {state==='waiting'?<span role="status">{ui.messageReadAloudPreparing}</span>:null}
    {!['ended','stopped'].includes(state)?<button type="button" data-ui-variant="quiet" onClick={stop}>
      {ui.speechStop}
    </button>:null}
    {state==='ended'?<button type="button" className="msg-audio-start" data-ui-variant="quiet" onClick={restart}>
      {ui.chatAudioPlay}
    </button>:null}
    {['blocked','failed','media-failed'].includes(state)?<>
      <span role="status" className="msg-read-aloud-status is-failed">{error?.name==='NotAllowedError' ? ui.messageReadAloudPlaybackBlocked : formatSpeechFailure(error,ui)}</span>
      {state!=='failed'||!stream.persistent||stream.canRetry?<button type="button" className="msg-audio-retry" data-ui-variant="quiet"
        onClick={()=>state==='blocked'||state==='media-failed'?void play():void advance({retry:true})}>
        {ui.speechRetry}
      </button>:null}
    </>:null}
  </div>;
}
