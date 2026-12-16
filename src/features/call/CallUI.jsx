import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import AgentAvatar from '../agent-avatar/AgentAvatar.jsx';
import { PhoneIcon, CameraIcon, LiveCallControls } from '../live-call/LiveCallUI.jsx';
import { useLiveCallWindow } from '../live-call/useLiveCallWindow.js';
import { getCallText } from './callText.js';
import { operationFailureMessage } from '../../../shared/operation_failure_contract.js';
import { isLiveTranscriptNearLatest, scrollLiveTranscriptToLatest } from '../live-call/liveCallScrollPolicy.js';
import './call.css';

function SwitchCameraIcon(){return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
  <path d="M8.5 7 10 5h4l1.5 2H18a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2.5Z"/>
  <path d="M8.2 12.2A4 4 0 0 1 15 10.3l1.2 1.2M16.2 9.2v2.3h-2.3M15.8 13.8A4 4 0 0 1 9 15.7l-1.2-1.2M7.8 16.8v-2.3h2.3"/>
</svg>}

function durationLabel(seconds) {
  const value=Math.max(0,Math.floor(Number(seconds) || 0));
  return `${Math.floor(value/60)}:${String(value%60).padStart(2,'0')}`;
}

function CallDuration({ call, className='' }) {
  const clock=call.durationClock;
  const seconds=useSyncExternalStore(
    clock?.subscribe || (()=>()=>{}),
    clock?.getSnapshot || (()=>Math.max(0,Math.floor(call.duration || 0))),
    clock?.getSnapshot || (()=>Math.max(0,Math.floor(call.duration || 0))),
  );
  return <time className={className}>{durationLabel(seconds)}</time>;
}

// The scrolling caption timeline merges three sources without duplication:
// 1. `call.captionHistory` — archived spoken agent segments and user transcripts;
// 2. the current turn's `speech_segments` — text that arrives seconds before
//    its voice, rendered as `queued` (soft dashed frame) until `playingIndex`
//    reaches it (skipped for already-archived segments or interrupted turns);
// 3. `call.spokenText` — the legacy single-line caption, rendered as one
//    `speaking` item when the backend reports no segments.
// Deduplication uses stable (turnId, role, segmentIndex) keys — never text
// equality — and the final merged timeline is capped at 40 items.
function buildCaptionItems(call) {
  const history=Array.isArray(call.captionHistory)?call.captionHistory:[];
  const turn=call.turn || {};
  const turnId=String(turn.turn_id || '');
  const interrupted=Boolean(turnId && call.interruptedTurnId && String(call.interruptedTurnId)===turnId);
  const segments=(Array.isArray(turn.speech_segments)?turn.speech_segments:[])
    .map(String).map(text=>text.trim()).filter(Boolean);
  const spokenText=String(call.spokenText || '').trim();
  const playingIndex=Number.isInteger(call.playingIndex)?call.playingIndex:-1;
  const speaking=call.stage==='speaking';
  const archivedAgentSegments=new Set();
  const archivedAgentTurns=new Set();
  const archivedUserTurns=new Set();
  const items=[];
  for(const entry of history){
    const text=String(entry?.text || '').trim();
    if(!text)continue;
    const role=entry.role==='user'?'user':'agent';
    const entryTurnId=String(entry?.turnId || '');
    if(entryTurnId){
      if(role==='user')archivedUserTurns.add(entryTurnId);
      else{
        archivedAgentTurns.add(entryTurnId);
        if(Number.isInteger(entry?.segmentIndex))archivedAgentSegments.add(`${entryTurnId}:${entry.segmentIndex}`);
      }
    }
    items.push({key:`history-${entry.id}`,role,text,state:'spoken'});
  }
  if(segments.length && !interrupted){
    segments.forEach((text,index)=>{
      if(turnId && archivedAgentSegments.has(`${turnId}:${index}`))return;
      const state=index===playingIndex && speaking?'speaking':index<playingIndex?'spoken':'queued';
      items.push({key:`segment-${turnId || 'turn'}-${index}`,role:'agent',text,state});
    });
    return items.slice(-40);
  }
  // No active segments: fall back to the user's just-arrived transcript, then
  // to the legacy single spokenText caption.
  const userText=String(call.turn?.text || '').trim();
  if(userText){
    if(!(turnId && archivedUserTurns.has(turnId)))
      items.push({key:`user-turn-${turnId || 'current'}`,role:'user',text:userText,state:'spoken'});
    return items.slice(-40);
  }
  if(spokenText && !interrupted && !(turnId && archivedAgentTurns.has(turnId))){
    items.push({key:`spoken-text-${turnId || 'current'}`,role:'agent',text:spokenText,state:speaking?'speaking':'spoken'});
  }
  return items.slice(-40);
}

export default function CallDock({call,language='en',connectionScope='',onOpenSetup=null,slowWaitMs=8000}) {
  const t=getCallText(language),video=useRef(null),captionsRef=useRef(null);
  const [slowWait,setSlowWait]=useState(false);
  // Auto-follow pauses while the user scrolls up to read older captions, and
  // resumes once they return near the bottom, a new turn begins, or a new call starts.
  const autoScrollRef=useRef(true);
  const programmaticScrollRef=useRef(false);
  const lastScrollTopRef=useRef(0);
  const lastCallIdRef=useRef(call.callId);
  const currentTurnId=String(call.turn?.turn_id || '');
  const lastTurnIdRef=useRef(currentTurnId);
  const callWindow=useLiveCallWindow(call.visible,{expandedHeight:640});
  useEffect(()=>{if(call.minimized)callWindow.minimize();else callWindow.reveal();},[call.minimized,call.callId]);
  useEffect(()=>{if(video.current){video.current.srcObject=call.cameraStream;void Promise.resolve(video.current.play?.()).catch(()=>{});}},[call.cameraStream,call.video,callWindow.collapsed]);
  const captionItems=buildCaptionItems(call);
  // All hooks must run before any early return, so hiding/showing the dock
  // never changes the hook count between renders.
  const captionKey=captionItems.map(item=>`${item.key}:${item.state}:${item.text}`).join('|');
  useEffect(()=>{
    if(lastCallIdRef.current!==call.callId){
      lastCallIdRef.current=call.callId;
      lastTurnIdRef.current=currentTurnId;
      autoScrollRef.current=true;
      programmaticScrollRef.current=false;
    }else if(currentTurnId && lastTurnIdRef.current!==currentTurnId){
      lastTurnIdRef.current=currentTurnId;
      autoScrollRef.current=true;
      programmaticScrollRef.current=false;
    }
    const element=captionsRef.current;
    if(!element || !autoScrollRef.current)return;
    const beforeTop=Number(element.scrollTop) || 0;
    const targetTop=Math.max(0,(Number(element.scrollHeight) || 0)-(Number(element.clientHeight) || 0));
    programmaticScrollRef.current=targetTop>beforeTop;
    scrollLiveTranscriptToLatest(element,{smooth:true});
    lastScrollTopRef.current=Number(element.scrollTop) || 0;
    if(isLiveTranscriptNearLatest(element,36))programmaticScrollRef.current=false;
  },[captionKey,call.callId,currentTurnId]);
  const handleCaptionScroll=event=>{
    const element=event.currentTarget;
    const top=Number(element.scrollTop) || 0;
    const nearLatest=isLiveTranscriptNearLatest(element,36);
    if(nearLatest){
      programmaticScrollRef.current=false;
      autoScrollRef.current=true;
    }else if(top<lastScrollTopRef.current || !programmaticScrollRef.current){
      programmaticScrollRef.current=false;
      autoScrollRef.current=false;
    }
    lastScrollTopRef.current=top;
  };
  const waiting=['transcribing','observing','submitting','thinking'].includes(call.turn?.phase);
  const waitingForReply=Boolean(call.enabled && call.visible && !call.error && !['idle','speaking','ending','ended'].includes(call.stage) && (waiting || ['connecting','transcribing','observing','submitting','thinking','preparing'].includes(call.stage)));
  useEffect(()=>{
    setSlowWait(false);
    if(!waitingForReply || !(slowWaitMs>0))return undefined;
    const timer=globalThis.setTimeout(()=>setSlowWait(true),slowWaitMs);
    return()=>globalThis.clearTimeout(timer);
  },[waitingForReply,call.callId,currentTurnId,slowWaitMs]);
  const name=call.agent?.displayName || call.agent?.display_name || call.agent?.name || call.scope?.agent_id || '';
  if(!call.enabled || !call.visible || call.stage==='idle')return null;
  if(!call.active && call.stage!=='ended' && call.stage!=='connecting' && !call.error)return null;
  const status=call.stage==='ending'?t.ending:call.cameraOffPending?t.cameraClosing:call.muted && call.stage==='paused'?t.muted:t[call.stage] || t.paused;
  const cameraState=call.cameraStatus?.state;
  const cameraLabel=!call.video?t.cameraOffState:call.cameraSwitching?t.cameraSwitching:cameraState==='fresh'?t.cameraFresh:cameraState==='delayed'?t.cameraDelayed:cameraState==='pending'?t.cameraPending:t.cameraUnavailable;
  const cameraOverlay=call.video && call.cameraSwitching?t.cameraSwitchingOverlay:
    call.video && cameraState==='pending'?t.cameraConnectingOverlay:
    call.video && cameraState==='delayed'?t.cameraDelayedOverlay:
    call.video && cameraState==='unavailable'?t.cameraUnavailableOverlay:'';
  const toggle=()=>{call.minimize?.();callWindow.toggle();};
  const showStop=call.stage==='speaking';
  const showListen=call.stage==='paused' && call.active && !call.muted && !waiting;
  const showRetry=call.canRetrySpeech && call.stage==='paused';
  const showConfigure=(!call.active && call.stage!=='ended') || Boolean(call.error);
  const handleConfigure=typeof onOpenSetup==='function'?()=>onOpenSetup('call'):call.configure;
  const ttsDegraded=Boolean(call.tts?.degraded);
  const ttsDegradationReason=t.ttsFallbackReason(String(call.tts?.reason_code || ''));
  const externalOutput=Boolean(call.active && call.output?.mode==='external_av');
  const hasContextAction=showStop || showListen || showRetry || (showConfigure && Boolean(handleConfigure));
  const captionLabels={speaking:t.captionSpeaking,queued:t.captionQueued,spoken:t.captionSpoken,user:t.captionYou};
  return <aside className="live-call-global-owner" data-call-window="true" style={callWindow.style}>
    <article ref={callWindow.panelRef} className={`live-call-card call-dock${callWindow.collapsed?' is-collapsed is-minimized':''}${callWindow.mobile?' is-mobile-window':''}${callWindow.short?' is-short-window':''}${call.video?' is-video':''}${call.error || call.cameraOffPending || ttsDegraded || externalOutput || slowWait?' has-notice':''}`}
      data-call-panel="true" tabIndex={-1} role="region" aria-label={t.open}>
      <header className="live-call-heading">
        <button type="button" className="live-call-drag-handle" data-ui-variant="quiet" {...callWindow.dragHandle} title={name}>
          <PhoneIcon/><span className="live-call-heading-label"><strong dir="auto">{name}</strong>
            <span className="live-call-compact-status">{status} · <CallDuration call={call}/></span></span>
        </button>
        <CallDuration call={call} className="call-header-duration live-call-expanded-content"/>
        <button type="button" className="live-call-window-toggle" data-ui-variant="quiet" aria-label={callWindow.collapsed?t.restore:t.minimize}
          aria-expanded={!callWindow.collapsed} onClick={toggle}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d={callWindow.collapsed?'M5 15V5h14v14H9M5 19l8-8':'M5 16h14'}/></svg>
        </button>
      </header>
      <div className="call-body live-call-expanded-content">
        {call.video?<div className="call-video"><div className="call-video-frame"><video ref={video} className={call.cameraFacing==='environment'?'is-environment':''} muted playsInline autoPlay aria-label={t.localPreview}/>
          {cameraOverlay?<div className="call-video-overlay" role="status">{cameraOverlay}</div>:null}
          {call.cameraCanSwitch?<button type="button" className="call-camera-switch" aria-label={t.switchCamera} title={t.switchCamera}
            disabled={call.cameraSwitching} onClick={()=>void call.switchCamera?.()}><SwitchCameraIcon/></button>:null}
          {cameraLabel?<small className="call-video-badge" role="status"><CameraIcon/>{cameraLabel}</small>:null}</div></div>
          :null}
        {!call.video?<div className="call-identity">
          <span className="call-avatar" aria-hidden="true">
            <AgentAvatar agent={call.agent} connectionId={call.scope?.connection_id} connectionScope={connectionScope} fallbackLabel={name}/>
          </span>
        </div>:null}
        <p className="call-status" role="status">{status}</p>
        {captionItems.length?<div ref={captionsRef} className="call-captions" aria-live="polite" onScroll={handleCaptionScroll}>
          {captionItems.map(item=><div key={item.key} className={`call-caption-text is-${item.role} is-caption-${item.state}`} dir="auto">
            {item.state==='speaking'?<span className="call-caption-pulse" aria-hidden="true"/>:null}
            <span className="call-caption-body">{item.text}</span>
            {!(item.role!=='user' && item.state==='spoken')
              ?<small className="call-caption-tag">{captionLabels[item.role==='user'?'user':item.state]}</small>:null}
          </div>)}
        </div>:null}
      </div>
      {hasContextAction?<div className="call-context-actions live-call-expanded-content">
        {showStop?<button onClick={call.stop}>{t.stop}</button>:null}
        {showListen?<button onClick={()=>void call.listen()}>{t.listen}</button>:null}
        {showRetry?<button onClick={()=>void call.retrySpeech()}>{t.retry}</button>:null}
        {showConfigure && handleConfigure?<button type="button" data-testid="call-open-setup" onClick={handleConfigure}>{t.configure}</button>:null}
      </div>:null}
      {call.error || call.cameraOffPending || ttsDegraded || externalOutput || slowWait?<div className="call-notices live-call-expanded-content">
        {slowWait?<p className="call-notice" role="status">{t.slowWaitNotice}</p>:null}
        {externalOutput?<p className="call-notice" role="status">{t.externalOutputNotice}</p>:null}
        {call.error?<p className="call-notice" role="alert">{operationFailureMessage(call.errorDetail) || (call.error==='call_camera_permission_denied'?t.cameraPermissionDenied:
          call.error==='call_camera_unavailable'?t.cameraUnavailableNotice:
          call.error==='call_camera_switch_failed'?t.cameraSwitchFailedNotice:
          call.error==='call_camera_switch_unavailable'?t.cameraSwitchUnavailableNotice:
          call.error==='call_camera_temporarily_unavailable'?t.cameraTemporarilyUnavailableNotice:`${t.error} ${t.retryConnection}`)}</p>:null}
        {call.cameraOffPending?<p className="call-notice" role="status">{t.cameraClosing}</p>:null}
        {ttsDegraded?<p className="call-notice" role="status">{t.ttsFallback(
          call.tts.selected_service_label || call.tts.selected_service_id,
          call.tts.effective_service_label || call.tts.effective_service_id,
        )}{ttsDegradationReason?<><br/><code>{ttsDegradationReason}</code></>:null}</p>:null}
      </div>:null}
      {call.active?<LiveCallControls language={language} muted={call.muted} onMute={call.mute} onEnd={call.end}
        callPhase={call.stage==='ending'?'ending':'active'} hangupRetryAvailable={call.endUnconfirmed}
        cameraOn={call.video} cameraAvailable={Boolean(call.context?.camera_available)} onCamera={call.videoToggle}/>
        :<button onClick={call.hide}>{t.close}</button>}
    </article>
  </aside>;
}