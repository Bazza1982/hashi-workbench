import {useEffect,useRef} from 'react';
import {presenceCaptionCandidate,wireCaption} from './presenceCaptionProjection.js';
import {presenceMediaSnapshot} from './presenceIntentController.js';

const scopeOf=target=>[String(target.instance_id).toLowerCase(),target.agent_id,target.session_id,
  target.context_generation,target.route_revision].join('|');
const pendingEnd=sent=>({sent,attempts:0,retryAt:0});

/** One coalesced presentation adapter. Existing text and media owners remain authoritative. */
export function usePresenceCaptions(latest,readContext) {
  const ref=useRef({sequence:0,sent:null,signature:'',baseline:new Map(),scope:null,terminal:null,
    lastAudioTime:0,audioAdvancedAt:0});
  const reader=useRef(readContext);reader.current=readContext;
  useEffect(()=>{
    const bridge=globalThis.hashiPresence,p=ref.current;
    if(!bridge?.caption)return;
    let closed=false,timer=null;
    const end=async(force=false)=>{
      const sent=p.sent;if(!sent)return true;
      if(p.terminal?.sent!==sent)p.terminal=pendingEnd(sent);
      const terminal=p.terminal;
      if(!force && Date.now()<terminal.retryAt)return false;
      terminal.attempts++;
      try{
        const receipt=await bridge.caption({...sent,phase:'ended',text:'',sequence:++p.sequence});
        if(receipt?.ok===true && receipt.applied===true){
          if(p.sent===sent){p.sent=null;p.signature='';}
          if(p.terminal===terminal)p.terminal=null;
          return true;
        }
      }catch{/* An unknown outcome is not confirmation that the caption ended. */}
      // Three attempts per burst, then a cooldown. Retain the uncertain snapshot;
      // recovery remains autonomous without spinning at the refresh frequency.
      if(p.terminal===terminal){
        terminal.retryAt=Date.now()+(terminal.attempts>=3?10000:500*2**(terminal.attempts-1));
        if(terminal.attempts>=3)terminal.attempts=0;
      }
      return false;
    };
    const refresh=async()=>{
      if(closed)return;
      try {
        const s=latest.current,h=s.hashi,connection=h?.active_connection,instance=h?.authenticated_instance_id;
        if(s.offline || !connection || !instance){await end();return;}
        const frozen=s.connectionScope;
        const target=await reader.current(connection,instance);
        if(closed || latest.current.connectionScope!==frozen ||
          latest.current.hashi.active_connection!==connection ||
          latest.current.hashi.authenticated_instance_id!==instance)return;
        const current=latest.current;
        const audio=current.phone?.audioRef?.current,now=Date.now();
        if(audio && !audio.paused && !audio.ended && audio.currentTime>p.lastAudioTime)p.audioAdvancedAt=now;
        p.lastAudioTime=audio?.currentTime||0;
        const candidate=presenceCaptionCandidate(current,target,{phonePlaying:Boolean(audio && !audio.paused && now-p.audioAdvancedAt<1200)});
        const media=presenceMediaSnapshot(current),scope=scopeOf(target);
        if(p.scope!==scope){
          p.scope=scope;p.baseline.delete(scope);
          if(p.sent?.source==='text')p.terminal=pendingEnd(p.sent);
        }
        const first=!p.baseline.has(scope),view=current.states?.[target.agent_id];
        const historyReady=view?.sessionId===target.session_id && view?.contextGeneration===target.context_generation &&
          (!view.historyStatus || view.historyStatus==='ready');
        if(first && historyReady && (candidate?.source==='text' || !media?.active))
          p.baseline.set(scope,candidate?.source==='text'?candidate.caption_id:'');
        while(p.baseline.size>32)p.baseline.delete(p.baseline.keys().next().value);
        // Close the old text even while the new view is empty or still loading.
        // Keep that obligation after an uncertain receipt, including a switch back.
        if(p.sent?.source==='text' && (scopeOf(p.sent.target)!==scope || p.terminal?.sent===p.sent))await end();
        if(!media?.active && p.sent?.source!=='text')await end();
        if(!candidate)return;
        if(candidate.source==='text'){
          if(first || !p.baseline.has(scope))return;
          const currentText=p.sent?.source==='text' && scopeOf(p.sent.target)===scope &&
            p.sent.caption_id===candidate.caption_id;
          if(p.baseline.get(scope)===candidate.caption_id && !currentText)return;
        }
        const value=wireCaption(candidate,target,0),signature=JSON.stringify(value);
        if(signature===p.signature)return;
        if(p.sent && (p.sent.caption_id!==value.caption_id ||
          JSON.stringify(p.sent.target)!==JSON.stringify(value.target)))await end();
        value.sequence=++p.sequence;
        const receipt=await bridge.caption(value);
        if(!closed && receipt?.ok===true && receipt.applied===true){
          // A confirmed replacement also retires an uncertain old terminal request.
          p.signature=signature;p.sent=value;p.terminal=null;
          if(candidate.source==='text')p.baseline.set(scope,candidate.caption_id);
        }
      }catch{/* Optional captions never change conversation delivery or media admission. */}
      finally{
        // One serial refresh loop: slow context/API calls never overlap.
        if(!closed)timer=setTimeout(refresh,500);
      }
    };
    timer=setTimeout(refresh,120);
    return()=>{
      closed=true;clearTimeout(timer);
      if(p.sent)void end(true);
    };
  },[latest]);
}
