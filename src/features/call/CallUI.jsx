import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import AgentAvatar from '../agent-avatar/AgentAvatar.jsx';
import { PhoneIcon, CameraIcon, LiveCallControls } from '../live-call/LiveCallUI.jsx';
import { isLiveTranscriptNearLatest, scrollLiveTranscriptToLatest } from '../live-call/liveCallScrollPolicy.js';
import { useLiveCallWindow } from '../live-call/useLiveCallWindow.js';
import { callVoiceCost } from '../live-call/voiceBilling.js';
import { getCallText } from './callText.js';
import { operationFailureMessage } from '../../../shared/operation_failure_contract.js';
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

export default function CallDock({call,language='en',connectionScope='',onOpenSetup=null}) {
  const t=getCallText(language),video=useRef(null),transcriptRef=useRef(null);
  const [followLatest,setFollowLatest]=useState(true);
  const callWindow=useLiveCallWindow(call.visible,{expandedHeight:640});
  useEffect(()=>{if(call.minimized)callWindow.minimize();else callWindow.reveal();},[call.minimized,call.callId]);
  useEffect(()=>{if(video.current){video.current.srcObject=call.cameraStream;void video.current.play().catch(()=>{});}},[call.cameraStream,call.video,callWindow.collapsed]);
  useEffect(()=>setFollowLatest(true),[call.callId]);
  const name=call.agent?.displayName || call.agent?.display_name || call.agent?.name || call.scope?.agent_id || '';
  const captionRows=(call.rows || []).slice(-24).filter(row=>row?.text).map((row,index)=>({
    ...row,key:row.event_id || `${row.turn_id || 'call'}:${row.kind || row.speaker || 'row'}:${index}`,
  }));
  const visibleCaptions=captionRows.slice(-24);
  const captionRevision=`${call.callId || ''}:${call.turn?.turn_id || ''}:${visibleCaptions.length}:${visibleCaptions.at(-1)?.text || ''}`;
  useLayoutEffect(()=>{
    if(followLatest)scrollLiveTranscriptToLatest(transcriptRef.current);
  },[captionRevision,followLatest]);
  if(!call.enabled || !call.visible || call.stage==='idle')return null;
  if(!call.active && call.stage!=='ended' && call.stage!=='connecting' && !call.error)return null;
  const voiceCost=callVoiceCost(call.billing);
  const status=call.stage==='ending'?t.ending:call.cameraOffPending?t.cameraClosing:call.muted && call.stage==='paused'?t.muted:t[call.stage] || t.paused;
  const cameraState=call.cameraStatus?.state;
  const cameraLabel=!call.video?t.cameraOffState:call.cameraSwitching?t.cameraSwitching:cameraState==='fresh'?t.cameraFresh:cameraState==='delayed'?t.cameraDelayed:cameraState==='pending'?t.cameraPending:t.cameraUnavailable;
  const cameraOverlay=call.video && call.cameraSwitching?t.cameraSwitchingOverlay:
    call.video && cameraState==='pending'?t.cameraConnectingOverlay:
    call.video && cameraState==='delayed'?t.cameraDelayedOverlay:
    call.video && cameraState==='unavailable'?t.cameraUnavailableOverlay:'';
  const toggle=()=>{call.minimize?.();callWindow.toggle();};
  const waiting=['transcribing','observing','submitting','thinking'].includes(call.turn?.phase);
  const showStop=call.stage==='speaking';
  const showListen=call.stage==='paused' && call.active && !call.muted && !waiting;
  const showRetry=call.canRetrySpeech && call.stage==='paused';
  const showConfigure=(!call.active && call.stage!=='ended') || Boolean(call.error);
  const handleConfigure=typeof onOpenSetup==='function'?()=>onOpenSetup('call'):call.configure;
  const ttsDegraded=Boolean(call.tts?.degraded);
  const ttsDegradationReason=t.ttsFallbackReason(String(call.tts?.reason_code || ''));
  const externalOutput=Boolean(call.active && call.output?.mode==='external_av');
  const hasContextAction=showStop || showListen || showRetry || (showConfigure && Boolean(handleConfigure));
  const returnToLatest=()=>{
    setFollowLatest(true);
    scrollLiveTranscriptToLatest(transcriptRef.current);
  };
  return <aside className="live-call-global-owner" data-call-window="true" style={callWindow.style}>
    <article ref={callWindow.panelRef} className={`live-call-card call-dock${callWindow.collapsed?' is-collapsed is-minimized':''}${callWindow.mobile?' is-mobile-window':''}${callWindow.short?' is-short-window':''}${call.video?' is-video':''}${call.error || call.cameraOffPending || ttsDegraded || externalOutput?' has-notice':''}`}
      data-call-panel="true" tabIndex={-1} role="region" aria-label={t.open}>
      <header className="live-call-heading">
        <button type="button" className="live-call-drag-handle" data-ui-variant="quiet" {...callWindow.dragHandle} title={name}>
          <PhoneIcon/><span className="live-call-heading-label"><strong dir="auto">{name}</strong>
            <span className="live-call-compact-status">{status} · <CallDuration call={call}/>{voiceCost?` · ${voiceCost.label}`:''}</span></span>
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
            disabled={call.cameraSwitching} onClick={()=>void call.switchCamera?.()}><SwitchCameraIcon/></button>:null}</div>
          <small role="status"><CameraIcon/>{cameraLabel}</small></div>
          :null}
        <div className={`call-identity${call.video?' is-compact':''}`}>
          <span className="call-avatar" aria-hidden="true">
            <AgentAvatar agent={call.agent} connectionId={call.scope?.connection_id} connectionScope={connectionScope} fallbackLabel={name}/>
          </span>
          {call.video?<span className="call-identity-name" dir="auto">{name}</span>:null}
        </div>
        <p className="call-status" role="status">{status}{voiceCost?<span className="live-call-voice-cost" title={t.voiceCostHint}> · {voiceCost.label}</span>:null}</p>
        <section className="call-captions" aria-label={t.captions}>
          <div className="live-call-transcript-heading"><span>{t.captions}</span>
            {!followLatest && visibleCaptions.length?<button type="button" className="live-call-return" onClick={returnToLatest}>{t.latest}</button>:null}
          </div>
          {/* Deliberately not aria-live: streaming text changes should not interrupt screen readers. */}
          <div ref={transcriptRef} className="call-caption-scroll" aria-label={t.captions}
            onScroll={event=>setFollowLatest(isLiveTranscriptNearLatest(event.currentTarget))}>
            {!visibleCaptions.length?<p className="live-call-transcript-empty">{t.noRows}</p>
              :visibleCaptions.map(row=><div className={`live-call-row${row.kind==='filler'?' is-filler':''}`} key={row.key}>
                <div className="live-call-speaker"><b>{row.speaker==='user' || row.kind==='user'?t.you:name}</b></div>
                <p dir="auto">{row.text}</p>
              </div>)}
          </div>
        </section>
      </div>
      {hasContextAction?<div className="call-context-actions live-call-expanded-content">
        {showStop?<button onClick={call.stop}>{t.stop}</button>:null}
        {showListen?<button onClick={()=>void call.listen()}>{t.listen}</button>:null}
        {showRetry?<button onClick={()=>void call.retrySpeech()}>{t.retry}</button>:null}
        {showConfigure && handleConfigure?<button type="button" data-testid="call-open-setup" onClick={handleConfigure}>{t.configure}</button>:null}
      </div>:null}
      {call.error || call.cameraOffPending || ttsDegraded || externalOutput?<div className="call-notices live-call-expanded-content">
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
