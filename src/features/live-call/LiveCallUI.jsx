import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import AgentAvatar from '../agent-avatar/AgentAvatar.jsx';
import { elapsedLabel, liveCallControlsDisabled, PREVIEW_CONFIRMATION_GRACE_MS,
  projectTranscriptRows, liveCallAvailability, hasDurableCallBinding, TERMINAL_PHASES } from './liveCallPolicy.js';
import { isLiveTranscriptNearLatest, scrollLiveTranscriptToLatest } from './liveCallScrollPolicy.js';
import { LIVE_CALL_REVEAL_EVENT } from './useLiveCallWindow.js';
import {
  liveCallActionStatusText,
  liveCallAvailabilityText,

  liveCallEmptyTranscriptText,
  liveCallStatusText,
  liveCallText,
} from './liveCallText.js';
import './liveCall.css';
import { getCallText } from '../call/callText.js';
import { phoneVoiceCost } from './voiceBilling.js';
import { translateText, translationDirectionLabel } from '../translate/translateText.js';
import { TranslationIcon } from '../translate/TranslationUI.jsx';
import { serviceSetupText } from '../call/serviceSetupText.js';

export function CameraIcon({off=false}) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M3 6h12v12H3z M15 10l6-3v10l-6-3"/>{off?<path d="M3 3l18 18"/>:null}</svg>;
}
export function LiveVideoButton({language,available,active=false,configured=available || active,busy=false,onStart}) {
  const t=getCallText(language),label=active?t.restore:'/call · '+serviceSetupText(language).title;
  return <button type="button" className="live-call-button" data-ui-variant="quiet" aria-label={label} title={label}
    data-capability-state={configured?'ready':'loading'}
    onClick={()=>void onStart?.()}><CameraIcon/></button>;
}

export function PhoneIcon({ ended = false }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ended ? <path d="M3 16v-4c5-5 13-5 18 0v4h-5v-4M8 12v4H3" />
      : <path d="M7 3H3v4c0 8 6 14 14 14h4v-4l-5-2-2 3c-4-2-6-4-8-8l3-2-2-5Z" />}
  </svg>;
}

function MicrophoneIcon({ muted = false }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 10.5a6.5 6.5 0 0 0 11.7 3.9M12 19v2M9 21h6" />
    {muted ? <path d="M4 4l16 16" /> : null}
  </svg>;
}

function SpeakerIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 10v4h4l5 4V6l-5 4H5Z" /><path d="M17 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12" />
  </svg>;
}

export function LiveCallButton({ language, available, active = false, configured = available || active, busy = false, capability, onStart, onReturn }) {
  const t = liveCallText(language);
  const service = liveCallAvailability(capability);
  const label = active ? t.returnCall : '/phone · '+serviceSetupText(language).title;
  const handleClick = active ? (() => {
    const view = globalThis.window;
    view?.dispatchEvent(new view.Event(LIVE_CALL_REVEAL_EVENT));
    onReturn?.();
  }) : onStart;
  return <span className="live-call-entry">
    <button type="button" className="live-call-button" data-ui-variant="quiet"
      data-capability-state={capability ? service.state : configured ? 'ready' : 'loading'}
      aria-label={label} title={label}
      onClick={() => { void handleClick?.(); }}>
      <PhoneIcon /><span className="live-call-visually-hidden">{label}</span>
    </button>

  </span>;
}

function CallControl({ label, className = '', pressed, disabled, onClick, icon }) {
  return <button type="button" className={`live-call-control-button ${className}`.trim()}
    aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    <span className="live-call-control-icon">{icon}</span>
    <span className="live-call-control-label">{label}</span>
  </button>;
}

export function LiveCallControls({ language, muted, ending, callPhase = 'active', hangupRetryAvailable = false,
  reconnecting = false, onReconnect = null, onMute, onEnd, playbackBlocked = false, onEnablePlayback = null,
  cameraOn=false,cameraAvailable=false,onCamera=null,hideCamera=false,text=null }) {
  const t = text || liveCallText(language);
  const ct=getCallText(language);
  const disabled = liveCallControlsDisabled(callPhase, ending, hangupRetryAvailable);
  return <>
    {playbackBlocked && onEnablePlayback ? <button className="live-call-playback live-call-expanded-content"
      disabled={disabled.other} onClick={onEnablePlayback}>{t.play}</button> : null}
    {callPhase === 'recovering' && onReconnect ? <button className="live-call-reconnect live-call-expanded-content"
      disabled={disabled.other || reconnecting} onClick={onReconnect}>{t.reconnect}</button> : null}
    <div className="live-call-controls">
    <CallControl className={muted ? 'is-muted' : ''} label={muted ? t.unmute : t.mute}
      pressed={muted} disabled={disabled.other} onClick={() => onMute(!muted)} icon={<MicrophoneIcon muted={muted} />} />
    {!hideCamera?<CallControl className="live-call-camera" label={!cameraAvailable?ct.videoUnavailable:cameraOn?ct.cameraOff:ct.camera}
      pressed={cameraOn} disabled={disabled.other || !cameraAvailable} onClick={onCamera} icon={<CameraIcon off={!cameraOn}/>}/>:null}
    <CallControl className="live-call-end" label={t.end} disabled={disabled.hangup}
      onClick={() => onEnd?.()} icon={<PhoneIcon ended />} />
    </div>
  </>;
}

export function LiveCallCard({ projection, displayName, agent = null, connectionId = '', connectionScope = '', instanceLabel = '',
  language = 'en', elapsedMs = 0, muted = false, ending = false, hangupRetryAvailable = false,
  reconnecting = false, onReconnect = null, onMute, onEnd, onMinimize = null, finalizing = false,
  playbackBlocked = false, onEnablePlayback = null, onDismiss = null, onOpenSetup = null, callWindow = null }) {
  const interpreting = projection.phone?.entrypoint === 'translate';
  const t = interpreting ? translateText(language) : liveCallText(language);
  const transcriptId = useId();
  const titleId = useId();
  const moveHelpId = useId();
  const [captionRefresh, setCaptionRefresh] = useState(0);
  const rows = useMemo(() => projectTranscriptRows(projection), [projection, captionRefresh]);
  useEffect(() => {
    const now = Date.now();
    const deadlines = Object.values(projection.fragments || {})
      .filter(part => !part.durable && Number.isFinite(part.previewObservedAtMs))
      .map(part => part.previewObservedAtMs + PREVIEW_CONFIRMATION_GRACE_MS)
      .filter(deadline => deadline > now);
    if (!deadlines.length) return undefined;
    const timer = setTimeout(() => setCaptionRefresh(value => value + 1), Math.min(...deadlines) - now);
    return () => clearTimeout(timer);
  }, [projection, captionRefresh]);
  const transcriptRef = useRef(null);
  const [followLatest,setFollowLatest]=useState(true);
  const visibleRows = rows.slice(-24);
  useEffect(()=>setFollowLatest(true),[projection.scope.call_id]);
  useLayoutEffect(() => {
    if(followLatest)scrollLiveTranscriptToLatest(transcriptRef.current);
  }, [projection.scope.call_id, projection.revision, followLatest]);
  const returnToLatest=()=>{
    setFollowLatest(true);
    scrollLiveTranscriptToLatest(transcriptRef.current);
  };
  const terminal = TERMINAL_PHASES.has(projection.phase);
  const showSetup = typeof onOpenSetup === 'function'
    && (projection.phase === 'failed' || projection.phase === 'interrupted')
    && projection.failureKind !== 'cancelled';
  const status = liveCallStatusText(projection.phase, language, projection.failureKind, t);
  const voiceCost = hasDurableCallBinding(projection.scope)
    ? phoneVoiceCost(elapsedMs, projection.phone?.billing, projection.usage) : null;
  const avatarAgent = agent || {
    id: projection.scope.agent_id,
    displayName,
  };
  const stateClasses = [
    'live-call-card',
    `is-${projection.phase}`,
    terminal ? 'is-terminal' : '',
    projection.failureKind === 'busy' ? 'is-busy' : '',
    callWindow?.collapsed ? 'is-collapsed' : '',
    callWindow?.mobile ? 'is-mobile-window' : '',
    callWindow?.short ? 'is-short-window' : '',
  ].filter(Boolean).join(' ');
  const actions = (Array.isArray(projection.actions) ? projection.actions : [])
    .filter(action => action?.id && liveCallActionStatusText(action.status, language));

  return <article ref={callWindow?.panelRef} className={stateClasses} data-call-id={projection.scope.call_id}
    data-live-call-panel="true" tabIndex={-1} role="region" aria-labelledby={titleId}>
    <header className="live-call-heading">
      <button type="button" className="live-call-drag-handle" data-ui-variant="quiet"
        aria-label={callWindow?.mobile ? t.callTitle : t.moveWindow}
        aria-describedby={callWindow?.mobile ? undefined : moveHelpId}
        title={callWindow?.mobile ? undefined : t.moveHelp} {...callWindow?.dragHandle}>
        {interpreting?<TranslationIcon/>:<PhoneIcon />}
        <span className="live-call-heading-label">
          <span className="live-call-heading-expanded" dir="auto">{displayName}</span>
          <span className="live-call-heading-collapsed" dir="auto">{displayName}</span>
          <span className="live-call-compact-status">{status} · {elapsedLabel(elapsedMs)}{voiceCost?` · ${voiceCost.label}`:''}</span>
        </span>
      </button>
      <span id={moveHelpId} className="live-call-visually-hidden">{t.moveHelp}</span>
      {callWindow ? <button type="button" className="live-call-window-toggle" data-ui-variant="quiet"
        aria-label={callWindow.collapsed ? t.expand : t.minimize}
        aria-expanded={!callWindow.collapsed} title={callWindow.collapsed ? t.expand : t.minimize}
        onClick={callWindow.toggle}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          {callWindow.collapsed ? <path d="M5 15V5h14v14H9M5 19l8-8M8 11h5v5" /> : <path d="M5 16h14" />}
        </svg>
      </button> : null}
    </header>

    <div className="live-call-identity live-call-expanded-content">
      <div className={`live-call-avatar${interpreting?' live-call-translation-icon':''}`} aria-hidden="true">
        {interpreting?<TranslationIcon/>:<AgentAvatar agent={avatarAgent} connectionId={connectionId || projection.scope.connection_id}
          connectionScope={connectionScope || projection.scope.connection_scope || ''} fallbackLabel={displayName} />}
      </div>
      <h2 id={titleId} dir="auto">{displayName}</h2>
      {interpreting?<p className="translation-direction">{translationDirectionLabel(projection.phone?.direction,language)}</p>:null}
      <p className="live-call-status" role="status">{status}{voiceCost?<span className="live-call-voice-cost" title={t.voiceCostHint}> · {voiceCost.label}</span>:null}</p>
      <time className="live-call-duration">{elapsedLabel(elapsedMs)}</time>
    </div>

    {finalizing ? <p className="live-call-finalizing live-call-expanded-content" role="status">{hangupRetryAvailable ? t.hangupRetry : t.finalizing}</p> : null}
    {!interpreting && actions.length ? <section className="live-call-actions live-call-expanded-content" aria-label={t.requests}>
      <ul>{actions.map(action => <li key={action.id} data-action-state={action.status}>
        <span className="live-call-action-status">{liveCallActionStatusText(action.status, language)}</span>
        {action.summary ? <span dir="auto">{String(action.summary)}</span> : null}
      </li>)}</ul>
    </section> : null}
    <div id={transcriptId} className="live-call-transcript-shell live-call-expanded-content">
      <div className="live-call-transcript-heading">
        <span>{t.transcript}</span>
      </div>
      {/* Deliberately NOT an aria-live token stream. Announce finalized state changes separately. */}
        {!followLatest && visibleRows.length?<button type="button" className="live-call-return" onClick={returnToLatest}>{t.latest}</button>:null}
      <div ref={transcriptRef} className="live-call-transcript" aria-label={t.transcript}
        onScroll={event=>setFollowLatest(isLiveTranscriptNearLatest(event.currentTarget))}>
        {!visibleRows.length ? <p className="live-call-transcript-empty">{liveCallEmptyTranscriptText(projection.phase, language, t)}</p>
          : visibleRows.map(row => <div className="live-call-row" key={row.key}>
            <div className="live-call-speaker">
              {interpreting
                ? (row.speaker === 'user' ? <b>{t.source}</b> : null)
                : <b>{row.speaker === 'user' ? t.me : displayName}</b>}
              <time>{elapsedLabel(row.start_ms)}</time>
            </div>
            <p dir="auto">{row.text}</p>{!row.durable ? <small>{row.unconfirmed ? t.unconfirmed : t.pending}</small> : null}
          </div>)}
      </div>
      {visibleRows.length ? <p className="live-call-note">{t.note}</p> : null}
    </div>

    {!terminal ? <LiveCallControls text={t} hideCamera={interpreting} {...{ language, muted, ending, callPhase: projection.phase,
      hangupRetryAvailable, reconnecting, onReconnect, onMute, onEnd, playbackBlocked, onEnablePlayback }} /> : null}
    {terminal && (showSetup || onDismiss) ? <div className="live-call-terminal-actions live-call-expanded-content">
      {showSetup ? <button type="button" className="live-call-open-setup" data-ui-variant="secondary"
        data-testid="live-call-open-setup"
        onClick={() => onOpenSetup(interpreting ? 'translate' : 'phone')}>{t.openSetup}</button> : null}
      {onDismiss ? <button type="button" className="live-call-dismiss"
        onClick={onDismiss}>{t.dismiss}</button> : null}
    </div> : null}
  </article>;
}
