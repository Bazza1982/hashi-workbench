import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import { createCallAudioFeedback } from './callAudioFeedback.js';
import { callErrorFacts, callNow, callDuration, noCallDiagnostics } from './callDiagnostics.js';
import { createBrowserUuid } from '../../browserId.js';

const AUTHORITATIVE_CALL_END = new Set(['call_ended', 'call_not_found']);
const STALE_CALL_BINDING = new Set(['call_generation_changed', 'call_scope_changed']);
const OUTPUT_PROTOCOL = 'call-output/1';
const PRESENTATION_TIMEOUT_MS = 180000;
const DEFAULT_SPEECH_WAIT_MS = 45000;
const MAX_SPEECH_WAIT_MS = 240000;
const FILLER_TIER_SIZE = 10;
const FILLER_DELAYS = [3500, 6000, 9000];

function optionalFiniteNumber(value) {
  if(value===null || value===undefined)return null;
  const number=Number(value);
  return Number.isFinite(number)?number:null;
}

export function speechPollTiming(response, previousDeadline=0, now=callNow()) {
  const reported=optionalFiniteNumber(response?.wait_remaining_ms);
  const previous=Number(previousDeadline);
  const remaining=reported!==null
    ?Math.max(0,Math.min(MAX_SPEECH_WAIT_MS,reported))
    :null;
  // The first waiting response owns this segment's total budget. Later
  // responses may tune the retry interval, but cannot move the deadline.
  const deadline=Number.isFinite(previous) && previous>0
    ?previous
    :now+(remaining===null?DEFAULT_SPEECH_WAIT_MS:remaining+(remaining>0?2000:0));
  const retry=optionalFiniteNumber(response?.retry_after_ms);
  const delay=retry!==null?Math.max(100,Math.min(1500,retry)):350;
  return{deadline,delay,expired:now>=deadline};
}

export function isAuthoritativeCallEnd(error) {
  return error?.status === 410 && AUTHORITATIVE_CALL_END.has(String(error?.message || ''));
}

export function isStaleCallBinding(error) {
  return error?.status === 409 && STALE_CALL_BINDING.has(String(error?.message || ''));
}

function equalBoundedProjection(left, right, budget = { remaining: 4096 }) {
  if (Object.is(left, right)) return true;
  if (budget.remaining-- <= 0 || left === null || right === null
      || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!equalBoundedProjection(left[index], right[index], budget)) return false;
    }
    return true;
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !equalBoundedProjection(left[key], right[key], budget)) return false;
  }
  return true;
}

function transcriptProjection(value = {}) {
  const turn = value.turn || {};
  return {
    call_id: value.call_id || '',
    phase: value.phase || '',
    turn: {
      turn_id: turn.turn_id || '', sequence: turn.sequence ?? null,
      run_id: turn.run_id || '', request_id: turn.request_id || '', message_id: turn.message_id || '',
      phase: turn.phase || '', kind: turn.kind || '', text: turn.text || '', answer: turn.answer || '',
      error: turn.error || '', speech_segments: turn.speech_segments || [],
    },
    rows: (value.rows || []).map(row => ({
      event_id: row?.event_id || '', turn_id: row?.turn_id || '', kind: row?.kind || '',
      speaker: row?.speaker || '', text: row?.text || '', phase: row?.phase || '',
    })),
  };
}

/** One media session. Presentation and selected chat never own its lifetime. */
export function createCallController({ api, media, onChange = () => {}, onTranscript = () => {},
  onDuration = () => {},
  feedback=createCallAudioFeedback(),diagnostics=noCallDiagnostics,language=()=> 'en',
  makeId = createBrowserUuid, speechNow=callNow, schedule = setTimeout, cancelTimer = clearTimeout,
  fillerSchedule=setTimeout, fillerCancel=clearTimeout } = {}) {
  let state = { visible: false, active: false, minimized: false, stage: 'idle', rows: [], muted: false,
    video: false, error: '', errorDetail:null, context: null, agent: null, billing:null, tts:null, cameraOffPending:false, endUnconfirmed:false,
    cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',output:null,
    // Scrolling caption timeline: playingIndex tracks the segment being spoken
    // (-1 = none); captionHistory keeps the last 40 spoken/user captions so old
    // lines fade upward instead of vanishing; interruptedTurnId drops unplayed
    // segments of an interrupted turn even if later snapshots still carry them.
    playingIndex:-1,captionHistory:[],interruptedTurnId:'' };
  // A new call clears the caption timeline (start and close both call open()).
  const resetCaptionHistory = () => publish({captionHistory:[],playingIndex:-1,interruptedTurnId:''});
  // Each spoken agent segment is archived independently by (turnId, role, segmentIndex)
  // so it never collides with the user's transcript for the same turnId and never
  // reverts to `queued` once playback finishes.
  const archiveCaptionSegment = (turnId, segmentIndex, textOverride = '') => {
    if(!turnId || !Number.isInteger(segmentIndex) || segmentIndex<0)return;
    const raw=textOverride || (state.turn?.turn_id===turnId ? state.turn?.speech_segments?.[segmentIndex] : '');
    const text=String(raw || '').trim();
    if(!text)return;
    const id=`agent-${turnId}-${segmentIndex}`;
    const history=state.captionHistory;
    if(history.some(item=>item.id===id))return;
    publish({captionHistory:[...history,{id,turnId,role:'agent',segmentIndex,text,state:'spoken'}].slice(-40)});
  };
  let externalFence=null;
  const externalInterruptions=new Map();
  const externalOutput=()=>state.output?.mode==='external_av';
  let scope, binding, attempt, timer, epoch=0, playbackEpoch=0, completed='', speechIndex=0, disposed=false, suspended=false;
  let speechRun=null,speechTurn='',speechPrefetch=null,playingIndex=-1,speechSkipTurn='';
  let fillerTimer=null,fillerTurn='',fillerStage=0,fillerTurnSlots=[],fillerPlaying=false,speechBridgePlaying=false,fillerSkipTurn='',fillerLocale='';
  const fillerAssets=new Map(),fillerRequests=new Map();
  let fillerQueues=[[],[],[]];
  let backgroundSuspended=false,backgroundResume='',networkSuspended=false,networkResume='',snapshotFailures=0;
  let transcriptSeen=null,transcriptPending=false,foregroundResumePending=false,foregroundResumeReason='',foregroundSnapshotReady=false;
  let pollPromise=null,resumeOperation=null;
  let uncertainInput=null,inputSubmission=null;
  let openingPending=false,openingHandled='',failedTurn='',connectingStarted=0,startupMedia=null;
  let ignoredSequence=0,inputConfirmedSequence=0;
  const inputCaptures=new Map();
  let bargeMonitor=null,bargeMonitorSequence=0;
  let cameraTimer, cameraEpoch=0, frameSequence=0, cameraChanging=false,connectedPending=false,endCuePending=false;
  let cameraOperation=Promise.resolve(),cameraCloseOperation=null,startingOperation=Promise.resolve(),endingRequest=null;
  const clientId=makeId();
  const fillerSeed = value => (parseInt(fingerprintText(String(value || '')).slice(0, 8), 16) >>> 0);
  const resetFillerRotation = seed => {
    fillerQueues=[0,1,2].map(tier=>{
      const offset=fillerSeed(`${seed}:${tier}`)%FILLER_TIER_SIZE;
      return Array.from({length:FILLER_TIER_SIZE},(_,index)=>
        tier*FILLER_TIER_SIZE+(index+offset)%FILLER_TIER_SIZE);
    });
  };
  const fillerSlotForStage = stage => {
    if(stage<0 || stage>=fillerQueues.length)return undefined;
    if(Number.isInteger(fillerTurnSlots[stage]))return fillerTurnSlots[stage];
    const queue=fillerQueues[stage];
    const slot=queue.shift();
    queue.push(slot);
    fillerTurnSlots[stage]=slot;
    return slot;
  };
  resetFillerRotation(clientId);
  let attemptId;
  const log=(event,facts={})=>diagnostics.capture()(event,facts);
  const correlate=(turnId)=>diagnostics.bind({...scope,...binding,client_id:clientId,attempt_id:attemptId,turn_id:turnId});
  // Keep the persistent call hold coextensive with the live call. Every state
  // change reconciles it, so a settings panel, a failed or cancelled start and
  // a terminal call all hand the audio session back without extra call sites.
  const syncCallAudioOutput=()=>feedback.setCallActive?.(Boolean(state.active || state.stage==='connecting'));
  const publish = patch => {
    const before=state,nextPatch={};
    const incomingPatch=Object.hasOwn(patch || {},'error') && !Object.hasOwn(patch,'errorDetail')
      ? {...patch,errorDetail:null} : patch;
    let changed=false;
    for(const [key,incoming] of Object.entries(incomingPatch || {})){
      const stable=['rows','turn','cameraStatus','billing','tts','output'].includes(key)
        && equalBoundedProjection(before[key],incoming) ? before[key] : incoming;
      nextPatch[key]=stable;
      if(!Object.is(before[key],stable))changed=true;
    }
    if(!changed){syncCallAudioOutput();return false;}
    state={...state,...nextPatch};
    syncCallAudioOutput();
    if(before.stage!==state.stage || before.active!==state.active || before.video!==state.video || before.cameraOffPending!==state.cameraOffPending) {
      log('state.changed',{previous_state:before.stage,stage_state:state.stage,call_active:state.active,
        camera_enabled_state:state.video?'on':'off',camera_close_state:state.cameraOffPending?'pending':'settled',
        input_muted_state:state.muted?'muted':'unmuted'});
    }
    if(!disposed) onChange(state);
    return true;
  };
  const send = async body => {
    const record=diagnostics.capture(),started=callNow();
    const facts={operation:body.operation,turn_id:body.turn_id,turn_sequence:body.sequence,
      frame_sequence:body.frame_sequence,speech_segment_sequence:body.segment,
      ...(body.operation==='camera'?{camera_enabled_state:body.enabled?'on':'off'}:{})};
    const routine=['snapshot','observe','speech','speech_status','filler'].includes(body.operation);
    if(!routine)record('request.started',facts);
    try {
      const value=await api(body);
      if(!routine || (body.operation==='speech' && value.ready))record('request.completed',{
        ...facts,duration_ms:callDuration(started),status:value.transportDiagnostics?.status || 200,
        server_correlation_id:value.transportDiagnostics?.correlation_id,server_phase:value.phase,
        camera_state:value.camera?.state,camera_epoch:value.camera?.epoch,
        camera_reason:value.camera?.reason,
        camera_enabled_state:value.camera?value.camera.enabled?'on':'off':undefined,
        server_turn_state:value.turn?.phase});
      return value;
    }catch(error){record('request.failed',{...facts,duration_ms:callDuration(started),status:error?.status,
      server_correlation_id:error?.correlation_id,...callErrorFacts(error)});throw error;}
  };
  const request = (operation, payload={}) => send({ ...scope, ...binding, client_id:clientId, operation, ...payload });
  const retryableSpeechRead = error => {
    const code=String(error?.code || error?.message || '');
    if(['call_request_timeout','call_speech_timeout'].includes(code))return false;
    return code==='call_connection_lost' || (Number.isFinite(error?.status) && error.status>=500);
  };
  const requestSpeech = async payload => {
    const requestEpoch=epoch,requestPlayback=playbackEpoch;
    try{return await request('speech',payload);}
    catch(error){
      if(!retryableSpeechRead(error))throw error;
      log('speech.transport_retry',{speech_segment_sequence:payload.segment,...callErrorFacts(error)});
      await sleep(200);
      if(requestEpoch!==epoch || requestPlayback!==playbackEpoch || !state.active)throw error;
      return request('speech',payload);
    }
  };
  const requireExternalOutput = value => {
    const output=value?.output;
    if(output?.mode!=='external_av' || output.protocol!==OUTPUT_PROTOCOL
      || output.audio_owner!=='agentpresence' || output.active===false)
      throw Error('call_video_output_invalid');
    return output;
  };
  const interruptExternal = (turnId,reason) => {
    if(!externalOutput() || !turnId)return Promise.resolve();
    const existing=externalInterruptions.get(turnId);
    if(existing)return existing;
    log('speech.external_interrupt',{turn_id:turnId,reason});
    const pending=request('interrupt',{turn_id:turnId});
    externalInterruptions.set(turnId,pending);externalFence=pending;
    return pending;
  };
  async function presentExternal(asset,turnId,segment,valid,onStarted) {
    requireExternalOutput(asset);
    const expected=asset.presentation;
    if(!expected?.utterance_id || expected.call_id!==binding?.call_id
      || !expected.context_id || !Number.isSafeInteger(expected.generation))
      throw Error('call_video_output_invalid');
    const receipt=value=>{
      requireExternalOutput(value);
      const found=value.presentation;
      if(!found)return null;
      if(found.utterance_id!==expected.utterance_id || found.call_id!==expected.call_id
        || found.context_id!==expected.context_id || found.generation!==expected.generation)
        throw Error('call_video_output_invalid');
      return found;
    };
    if(externalFence)await externalFence;
    if(!valid())return false;
    // AP audio is outside this browser's echo-reference clock. Disconnect the
    // input pipeline until authoritative completion, but retain the already
    // authorised device lease so the next turn does not need to reacquire it.
    // Full stop/hangup still releases the device; manual Stop remains available.
    if(typeof media.pauseMic==='function')media.pauseMic('external_output');
    else media.stopMic('external_output');
    media.stopPlayback('external_output');
    feedback.stopConnecting();feedback.yieldOutput?.();
    publish({stage:'preparing',spokenText:'',spokenKind:''});
    const committed=await request('speech_commit',{turn_id:turnId,segment,output_protocol:OUTPUT_PROTOCOL});
    if(!valid())return false;
    let current=receipt(committed),started=false;
    const deadline=callNow()+PRESENTATION_TIMEOUT_MS;
    while(valid()){
      if(current?.state==='completed')return true;
      if(['interrupted','cancelled','failed'].includes(current?.state))throw Error('call_video_'+current.state);
      if(current?.state==='playing' && !started){started=true;onStarted();}
      if(callNow()>deadline)throw Error('call_video_presentation_timeout');
      await sleep(250);
      if(!valid())return false;
      const value=await request('speech_status',{turn_id:turnId,segment});
      if(!valid())return false;
      current=receipt(value);
    }
    return false;
  }
  const stopTimer = () => { if(timer) cancelTimer(timer); timer=null; };
  const stopCameraTimer = () => { cameraEpoch++; if(cameraTimer)cancelTimer(cameraTimer);cameraTimer=null; };
  const cameraResponseFacts = camera => ({
    response_camera_state:camera?.state,
    response_camera_epoch:camera?.epoch,
    response_camera_reason:camera?.reason,
    response_camera_enabled_state:camera?camera.enabled?'on':'off':undefined,
  });
  const authoritativeCameraPatch = (camera,{source='response'}={}) => {
    if(!camera)return {};
    const fallback=camera.enabled===false &&
      ['startup_unavailable','observation_unavailable','frame_unavailable'].includes(camera.reason);
    if(fallback){
      if(state.cameraStatus?.epoch!==camera.epoch || state.cameraStatus?.reason!==camera.reason)
        log('camera.authoritative_fallback',{response_source:source,...cameraResponseFacts(camera)});
      stopCameraTimer();
      if(state.video || cameraChanging)media.stopCamera('camera_unavailable');
      return {cameraStatus:camera,video:false,cameraOffPending:false,cameraSwitching:false,
        cameraCanSwitch:false,cameraFacing:'',error:'call_camera_temporarily_unavailable'};
    }
    return {cameraStatus:camera,
      ...(camera.enabled && state.error==='call_camera_temporarily_unavailable'?{error:''}:{})};
  };
  const detachCameraOperation = () => { cameraChanging=false;cameraOperation=Promise.resolve();cameraCloseOperation=null; };
  const refreshCameraInfo = async mine => {
    if(typeof media.cameraInfo!=='function')return null;
    try{
      const info=await media.cameraInfo();
      if(mine===epoch && state.active && state.video)publish({
        cameraCanSwitch:Boolean(info?.active && info?.canSwitch),cameraFacing:info?.facingMode || '',
      });
      return info;
    }catch(error){
      log('camera.devices_unavailable',{...callErrorFacts(error)});
      return null;
    }
  };
  const fail = error => {log('controller.failed',{stage_state:state.stage,...callErrorFacts(error)});publish({error: String(error?.message || error || 'call_failed'),errorDetail:error?.failureDetail || null});};
  const stopFiller = (reset=false) => {
    if(fillerTimer!==null)fillerCancel(fillerTimer);
    fillerTimer=null;
    if(reset){fillerTurn='';fillerStage=0;fillerTurnSlots=[];}
  };
  // The backend may report the filler language per turn (STT-following). Older
  // backends omit it, so the cache falls back to this call's locale; keying by
  // locale keeps one language's slot audio from playing under another.
  const currentFillerLocale = () => fillerLocale || language() || 'en';
  async function preparedFiller(slot,turnId) {
    const fillerLocaleKey=`${currentFillerLocale()}:${slot}`;
    const cached=fillerAssets.get(fillerLocaleKey);
    if(cached?.ready)return cached;
    const existing=fillerRequests.get(fillerLocaleKey);
    if(existing)return existing;
    const mine=epoch;
    const requestedLocale=currentFillerLocale();
    const pending=request('filler',{slot,locale:requestedLocale}).then(asset=>{
      if(mine!==epoch)return null;
      // The backend may echo the language it actually synthesized as
      // filler_locale; older backends use locale. An asset whose receipt
      // disagrees with the key it is about to be cached under (e.g. a late
      // old-language reply after a mid-call switch) must not enter the new
      // locale's cache nor be played as if it matched. Re-check the live turn
      // and locale at receipt time, not just the cached key.
      const receiptLocale=asset?.filler_locale ?? asset?.locale;
      const matches=Boolean(asset?.ready) && (!receiptLocale || receiptLocale===requestedLocale)
        && state.turn?.turn_id===turnId && currentFillerLocale()===requestedLocale;
      if(matches)fillerAssets.set(fillerLocaleKey,asset);
      return matches?asset:null;
    }).finally(()=>{if(fillerRequests.get(fillerLocaleKey)===pending)fillerRequests.delete(fillerLocaleKey);});
    fillerRequests.set(fillerLocaleKey,pending);
    return pending;
  }
  const prefetchFiller = (slot,turnId) => {
    void preparedFiller(slot,turnId).catch(error=>log('filler.prefetch_unavailable',{filler_sequence:slot,...callErrorFacts(error)}));
  };
  const prefetchBridgeFillers = (turnId) => {
    if(externalOutput())return;
    const slot=fillerSlotForStage(fillerStage);
    if(Number.isInteger(slot))prefetchFiller(slot,turnId);
  };
  function armFiller(turnId,delay) {
    if(externalOutput() || fillerTimer!==null || fillerPlaying || suspended || !state.active
      || state.turn?.turn_id!==turnId || state.turn?.kind==='opening'
      || fillerSkipTurn===turnId || state.turn?.phase!=='thinking'
      || (state.turn?.speech_segments || []).length)return;
    const wait=delay ?? FILLER_DELAYS[fillerStage];
    if(wait===undefined)return;
    fillerTimer=fillerSchedule(()=>{
      fillerTimer=null;
      void playFiller(turnId,fillerStage);
    },wait);
  }
  async function playFiller(turnId,stage) {
    if(externalOutput() || suspended || !state.active || state.turn?.turn_id!==turnId
      || state.turn?.kind==='opening' || state.turn?.phase!=='thinking'
      || (state.turn?.speech_segments || []).length || speechRun || fillerPlaying)return;
    const slot=fillerSlotForStage(stage);
    if(!Number.isInteger(slot))return;
    const mine=epoch,playback=++playbackEpoch;
    try{
      const asset=await preparedFiller(slot,turnId);
      if(!asset?.ready){
        if(mine===epoch && state.turn?.turn_id===turnId)armFiller(turnId,1500);
        return;
      }
      if(mine!==epoch || playback!==playbackEpoch || suspended || !state.active
        || state.turn?.turn_id!==turnId || state.turn?.phase!=='thinking'
        || (state.turn?.speech_segments || []).length || speechRun)return;
      fillerPlaying=true;
      publish({spokenText:asset.text || '',spokenKind:'filler',stage:'preparing'});
      const monitor=await beginPlaybackMonitor(turnId,'filler');
      if(mine!==epoch || playback!==playbackEpoch || !state.active)return;
      try{
        await media.play(asset,()=>{
          if(mine===epoch && playback===playbackEpoch && state.active)publish({stage:'speaking'});
        },{turnFirstChunk:true});
      }finally{endPlaybackMonitor(monitor,'filler_completed');}
      if(mine===epoch && playback===playbackEpoch)fillerStage=stage+1;
    }catch(error){
      if(mine===epoch)log('filler.unavailable',{filler_sequence:stage,filler:slot,...callErrorFacts(error)});
      if(mine===epoch)fillerStage=stage+1;
    }finally{
      if(mine===epoch)fillerPlaying=false;
      if(mine===epoch && state.turn?.turn_id===turnId && state.spokenKind==='filler')publish({spokenText:'',spokenKind:''});
      if(mine===epoch && playback===playbackEpoch && state.turn?.turn_id===turnId
        && state.turn?.phase==='thinking' && !(state.turn?.speech_segments || []).length){
        prefetchBridgeFillers(turnId);armFiller(turnId);
      }
      else if(mine===epoch && (state.turn?.speech_segments || []).length)ensureSpeech();
    }
  }
  const beginConnecting = () => {
    publish({stage:'connecting',error:''});
    if(connectingStarted)return;
    connectingStarted=callNow();
    feedback.connecting();
  };
  const flushTranscript = (reason,force=false) => {
    const agentId=scope?.agent_id;
    if(!agentId || (!force && !transcriptPending))return false;
    transcriptPending=false;
    onTranscript(agentId,{...scope},reason);
    return true;
  };
  const observeTranscript = value => {
    const turn=value?.turn || {};
    // The user's transcript enters the caption timeline the moment it arrives,
    // deduped by stable (turnId, role) id so it never collides with agent segments.
    const text=String(turn.text || '').trim();
    const userCaptionId=turn.turn_id ? `user-${turn.turn_id}` : '';
    if(text && userCaptionId && turn.phase!=='ignored'
      && !state.captionHistory.some(item=>item.id===userCaptionId)){
      publish({captionHistory:[...state.captionHistory,
        {id:userCaptionId,turnId:turn.turn_id,role:'user',segmentIndex:null,text,state:'spoken'}].slice(-40)});
    }
    const hasProgress=Boolean(turn.run_id || turn.request_id || turn.message_id
      || (turn.turn_id && ['complete','failed'].includes(turn.phase)));
    if(!hasProgress)return false;
    const projection=transcriptProjection(value);
    if(transcriptSeen && equalBoundedProjection(transcriptSeen,projection))return false;
    transcriptSeen=projection;
    if(backgroundSuspended){transcriptPending=true;return true;}
    onTranscript(scope?.agent_id,{...scope},'call_progress');
    return true;
  };
  function finishLocalTerminal(reason,{error='',endedCue=false,notify=true}={}) {
    if(!state.active && state.stage==='ended')return false;
    epoch++;playbackEpoch++;bargeMonitorSequence++;bargeMonitor=null;inputSubmission=null;
    connectedPending=false;openingPending=false;openingHandled='';failedTurn='';connectingStarted=0;startupMedia=null;
    stopTimer();stopCameraTimer();stopFiller(true);fillerPlaying=false;speechBridgePlaying=false;
    speechRun=null;speechTurn='';speechPrefetch=null;playingIndex=-1;speechSkipTurn='';fillerSkipTurn='';fillerLocale='';
    feedback.stopConnecting();media.close();
    inputCaptures.clear();uncertainInput=null;snapshotFailures=0;networkSuspended=false;networkResume='';
    detachCameraOperation();
    backgroundSuspended=false;backgroundResume='';foregroundResumePending=false;foregroundSnapshotReady=false;
    suspended=true;binding=null;attempt=null;
    onDuration(null,{active:false,terminal:true});
    publish({active:false,stage:'ended',video:false,spokenText:'',spokenKind:'',canRetrySpeech:false,
      playingIndex:-1,cameraOffPending:false,cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',
      endUnconfirmed:false,error,terminalReason:reason});
    if(endedCue && !disposed)feedback.ended();
    if(notify)flushTranscript('call_terminal',true);
    return true;
  }
  function pollSoon(delayOverride=null) {
    const fast=['transcribing','observing','submitting','thinking'].includes(state.turn?.phase);
    stopTimer();
    const delay=delayOverride ?? (backgroundSuspended?10000:fast?300:900);
    if(state.active && !disposed)timer=schedule(()=>{timer=null;return poll();},delay);
  }
  async function runPoll() {
    const mine=epoch,cameraMine=cameraEpoch;
    const cameraTransitioning=cameraChanging || state.cameraSwitching || state.cameraOffPending;
    try {
      const value=await request('snapshot');
      if(mine!==epoch || !state.active) return false;
      const recovered=networkSuspended,resume=networkResume;
      snapshotFailures=0;networkSuspended=false;networkResume='';
      if(recovered){
        suspended=backgroundSuspended;
        publish({error:''});
        if(backgroundSuspended && resume && !backgroundResume)backgroundResume=resume;
      }
      apply(value,{cameraCurrent:cameraMine===cameraEpoch && !cameraTransitioning,
        cameraSource:'snapshot'});
      foregroundSnapshotReady=true;
      if(recovered && !backgroundSuspended && state.active && !state.muted && state.stage!=='ending'){
        if(resume==='opening' && state.turn?.kind==='opening' && state.turn?.phase==='complete')void finishOpening();
        else if(resume==='speech' && ['thinking','complete'].includes(state.turn?.phase))void ensureSpeech(true);
        else if(state.stage==='paused')void listen('snapshot_recovered');
      }
      if(foregroundResumePending)queueMicrotask(()=>{void completeForegroundResume();});
      return true;
    } catch(error) {
      if(mine!==epoch) return false;
      foregroundSnapshotReady=false;
      if(isAuthoritativeCallEnd(error)){
        log('snapshot.authoritative_end',{...callErrorFacts(error)});
        finishLocalTerminal(error.message,{endedCue:true});
        return false;
      }
      if(isStaleCallBinding(error)){
        log('snapshot.binding_invalidated',{...callErrorFacts(error)});
        feedback.failed(error);
        finishLocalTerminal(error.message,{error:error.message});
        return false;
      }
      snapshotFailures++;
      log('snapshot.failed',{failure_count:snapshotFailures,...callErrorFacts(error)});
      // Snapshot is a read. Keep media running through brief tunnel failures;
      // only suspend after repeated failures, then recover from the next
      // authoritative snapshot without replaying any mutation.
      if(snapshotFailures>=3 && !networkSuspended){
        networkSuspended=true;
        networkResume=openingPending?'opening':['speaking','preparing'].includes(state.stage)?'speech':
          ['listening','openingMic'].includes(state.stage)?'listen':'';
        if(externalOutput() && ['speaking','preparing'].includes(state.stage)){
          const turnId=state.turn?.turn_id;speechSkipTurn=turnId || speechSkipTurn;
          networkResume='listen';
          void interruptExternal(turnId,'snapshot_failed').catch(async failure=>{
            if(mine===epoch && state.active){await end('external_interrupt_failed');fail(failure);}
          });
        }
        media.stopMic('snapshot_failed');media.stopPlayback('snapshot_failed');media.stopCamera('snapshot_failed');
        feedback.stopConnecting();feedback.failed(error);stopCameraTimer();playbackEpoch++;
        speechRun=null;speechPrefetch=null;playingIndex=-1;stopFiller(true);fillerPlaying=false;speechBridgePlaying=false;
        suspended=true;publish({stage:'paused',playingIndex:-1});fail(error);
        if(state.video || cameraChanging || state.cameraOffPending)void cameraOff();
      }
      return false;
    }
  }
  function poll() {
    if(pollPromise)return pollPromise;
    const running=runPoll().finally(()=>{
      if(pollPromise===running)pollPromise=null;
      if(state.active && !disposed)pollSoon();
    });
    pollPromise=running;
    return running;
  }
  function apply(value,{cameraCurrent=true,cameraSource='response'}={}) {
    const duration=value.duration_seconds === null || value.duration_seconds === undefined
      ? null : Number(value.duration_seconds);
    if(Number.isFinite(duration) && duration>=0)onDuration(duration,{active:value.phase!=='ended',terminal:value.phase==='ended'});
    if(value.phase === 'ended') {
      log('server.ended_observed',{server_turn_state:value.turn?.phase});
      finishLocalTerminal('server_ended',{endedCue:true});
      return;
    }
    const turn=value.turn || {};
    const isOpening=turn.kind==='opening';
    if(inputSubmission){
      const observed=turn.turn_id===inputSubmission.turnId ||
        (Number.isInteger(turn.sequence) && turn.sequence>=inputSubmission.sequence);
      if(observed)inputSubmission=null;
    }
    if(isOpening && !['complete','failed'].includes(turn.phase))openingPending=true;
    if(!isOpening && Number.isInteger(turn.sequence) && turn.sequence<=ignoredSequence && turn.phase!=='ignored')return;
    // An older poll can finish after the next turn's upload. It must neither
    // rewind that sequence nor reopen a microphone already resumed for noise.
    if(turn.phase==='ignored' && (!Number.isInteger(turn.sequence) || turn.sequence<(state.turn?.sequence || 0)))return;
    let resumeUnacceptedInput=false;
    if(uncertainInput){
      const accepted=turn.turn_id===uncertainInput.turnId ||
        (Number.isInteger(turn.sequence) && turn.sequence>=uncertainInput.sequence);
      if(accepted)uncertainInput=null;
      else if(++uncertainInput.absentSnapshots>=2){
        inputCaptures.delete(uncertainInput.turnId);uncertainInput=null;resumeUnacceptedInput=true;
      }
    }
    if(turn.sequence>inputConfirmedSequence && (turn.phase==='ignored' || (typeof turn.text==='string' && turn.text.trim()))){
      media.confirmInput?.(turn.phase!=='ignored',inputCaptures.get(turn.turn_id));
      inputCaptures.delete(turn.turn_id);inputConfirmedSequence=turn.sequence;
    }
    if(!cameraCurrent && value.camera)log('camera.authoritative_stale_ignored',{
      response_source:cameraSource,...cameraResponseFacts(value.camera),
      camera_operation_epoch:cameraEpoch,
    });
    const patch={rows:value.rows || [], turn,
      ...(value.output?{output:value.output}:{}),
      billing:value.billing || state.billing,tts:value.tts || state.tts,callId:value.call_id,
      ...(cameraCurrent?authoritativeCameraPatch(value.camera,{source:cameraSource}):{})};
    // Hold the reported locale until the turn reset below; applying it before
    // the reset would let it be wiped, so the first snapshot after a language
    // switch would prefetch under the wrong locale.
    const reportedFillerLocale=typeof value.filler_locale==='string' && value.filler_locale
      ? value.filler_locale : '';
    if(turn.phase==='ignored') {
      const fresh=turn.sequence>ignoredSequence;
      const alreadyListening=['listening','openingMic'].includes(state.stage);
      if(fresh){ignoredSequence=turn.sequence;if(!alreadyListening)patch.stage='paused';patch.error='';}
      publish(patch);
      if(fresh && !alreadyListening)void listen('non_speech_ignored');
      return;
    }
    if(turn.turn_id && turn.turn_id!==speechTurn){
      // The previous turn ends here: archive any currently playing segment as
      // spoken and drop its remaining queued (unspoken) segments.
      if(speechTurn && state.turn?.turn_id===speechTurn && playingIndex>=0)
        archiveCaptionSegment(speechTurn,playingIndex,state.spokenText);
      playbackEpoch++;
      media.stopPlayback('turn_changed');
      if(bargeMonitor && !bargeMonitor.confirmed)media.stopBargeIn?.('turn_changed');
      bargeMonitor=null;
      stopFiller(true);
      speechRun=null;speechTurn=turn.turn_id;speechIndex=0;speechPrefetch=null;playingIndex=-1;
      speechSkipTurn='';fillerSkipTurn='';fillerLocale='';fillerPlaying=false;speechBridgePlaying=false;
      Object.assign(patch,{spokenText:'',spokenKind:'',canRetrySpeech:false,playingIndex:-1,interruptedTurnId:''});
    }
    // Reset the turn first, then apply this turn's filler locale, so the first
    // prefetch after a mid-call language switch keys on the new locale instead
    // of being cleared (or playing the previous language's cached audio).
    // Older backends omit filler_locale; the cache then keys on this call's
    // locale, which is exactly the previous behavior.
    if(reportedFillerLocale)fillerLocale=reportedFillerLocale;
    const parts=turn.speech_segments || [];
    const waiting=['transcribing','observing','submitting','thinking'].includes(turn.phase);
    if(waiting && !speechRun && !fillerPlaying && !['listening','openingMic'].includes(state.stage))patch.stage=turn.phase;
    if(turn.phase==='failed') { patch.stage='paused'; patch.error=turn.error; }
    publish(patch);
    observeTranscript(value);
    if(!isOpening && turn.phase==='thinking' && Number(turn.sequence)>0 && !parts.length){
      if(fillerTurn!==turn.turn_id){
        stopFiller(true);fillerTurn=turn.turn_id;
      }
      prefetchBridgeFillers(turn.turn_id);armFiller(turn.turn_id);
    }
    // Text seconds, voice later: the moment segments arrive they join the
    // caption stream, so the UI can show the not-yet-spoken ones as queued.
    if(parts.length)publish({playingIndex:Math.max(-1,playingIndex)});
    if(parts.length>speechIndex && speechSkipTurn!==turn.turn_id){
      stopFiller();
      if(fillerPlaying){
        const queued=speechPrefetch?.turnId===turn.turn_id && speechPrefetch.index===speechIndex;
        if(!queued)startSpeechPrefetch(turn.turn_id,speechIndex,false,{preserveAcrossPlayback:true});
      }
      if(playingIndex>=0 && parts.length>playingIndex+1)startSpeechPrefetch(turn.turn_id,playingIndex+1);
      if(!isOpening && !suspended)ensureSpeech();
    }
    if(turn.phase==='complete' && completed!==turn.turn_id) {
      completed=turn.turn_id;stopFiller(true);
      if(suspended) {
        if(backgroundSuspended)backgroundResume=isOpening?'opening':'speech';
        publish({stage:'paused'});
      } else if(isOpening)void finishOpening();
      else if(speechSkipTurn===turn.turn_id || !parts.length){
        if(!speechRun && !fillerPlaying && !bargeMonitor?.confirmed){
          publish({stage:'paused',spokenText:'',spokenKind:''});
          void listen();
        }
      } else ensureSpeech();
    }
    if(turn.phase==='failed' && failedTurn!==turn.turn_id){
      failedTurn=turn.turn_id;stopFiller(true);
      if(isOpening){openingPending=false;openingHandled=turn.turn_id;connectedPending=false;feedback.stopConnecting();}
      feedback.failed(Object.assign(Error(turn.error || 'call_turn_failed'),{code:turn.error}));
      void (async()=>{await sleep(2900);if(!suspended && state.active && !state.muted)await listen('turn_failed');})();
    }
    if(resumeUnacceptedInput && !suspended && !state.muted &&
      !['listening','openingMic','ending'].includes(state.stage)){
      publish({stage:'paused',error:''});void listen('turn_not_observed');
    }
  }
  async function submitCapturedInput(audio,inputError,captureId,{source='listen',captureEpoch=epoch,echoReferenceText=''}={}) {
    if(captureEpoch!==epoch || !state.active)return;
    if(!audio){
      log('input.unavailable',{source,...callErrorFacts(inputError),reason:inputError?'capture_error':'no_audio'});
      if(source==='barge_in' && !inputError){
        publish({stage:'paused',error:''});void listen('barge_in_no_audio');return;
      }
      publish({stage:'paused',error:inputError?.message || 'call_no_speech',errorDetail:inputError?.failureDetail || null});
      return;
    }
    const turnId=makeId();
    if(captureEpoch!==epoch || !state.active || state.cameraOffPending || state.stage==='ending')return;
    const next=(state.turn?.sequence || 0)+1;
    inputCaptures.set(turnId,captureId);
    if(inputCaptures.size>8)inputCaptures.delete(inputCaptures.keys().next().value);
    correlate(turnId);log('input.turn_submitted',{source,turn_id:turnId,turn_sequence:next,wav_encoded_bytes:audio.length,
      queue_priority:source==='barge_in'?'user_input':'normal'});
    inputSubmission={turnId,sequence:next};
    publish({stage:'transcribing',error:''});
    try{
      const turnBody={turn_id:turnId,sequence:next,audio_b64:audio};
      if(source==='barge_in'){
        turnBody.input_source='barge_in';
        const refText=String(echoReferenceText || '').trim().slice(0,1000);
        if(refText)turnBody.echo_reference_text=refText;
      }
      const value=await request('turn',turnBody);
      if(captureEpoch===epoch){
        uncertainInput=null;
        if(inputSubmission?.turnId===turnId)inputSubmission=null;
        apply(value);
      }
    }catch(error){
      if(captureEpoch!==epoch)return;
      if(Number.isFinite(error?.status) && error.status>=400 && error.status<500){
        if(inputSubmission?.turnId===turnId)inputSubmission=null;
        inputCaptures.delete(turnId);publish({stage:'paused'});fail(error);return;
      }
      // A lost 5xx response does not prove whether the turn was accepted.
      uncertainInput={turnId,sequence:next,absentSnapshots:0};
      if(inputSubmission?.turnId===turnId)inputSubmission=null;
      log('input.turn_uncertain',{source,turn_id:turnId,turn_sequence:next,...callErrorFacts(error)});
      publish({stage:'transcribing',error:''});
    }
  }
  async function beginPlaybackMonitor(turnId,spokenKind) {
    if(typeof media.monitorBargeIn!=='function'){
      media.stopMic('speech_started');
      return null;
    }
    if(bargeMonitor && !bargeMonitor.confirmed)media.stopBargeIn?.('barge_in_replaced');
    const session={sequence:++bargeMonitorSequence,turnId,spokenKind,confirmed:false,captureEpoch:epoch,echoReferenceText:''};
    bargeMonitor=session;
    try{
      await media.monitorBargeIn({
        onStart(){
          if(bargeMonitor!==session || session.captureEpoch!==epoch || !state.active)return;
          session.confirmed=true;
          // Capture the Agent's spoken text BEFORE clearing state.spokenText so
          // the backend Layer-3 self-echo guard has the exact reference snapshot.
          session.echoReferenceText=String(state.spokenText || '').trim().slice(0,1000);
          // Clean interruption: archive the segment currently being spoken (earlier
          // segments were already archived on completion), clear playingIndex, and
          // mark this turn interrupted so unplayed queued segments drop out.
          if(playingIndex>=0)archiveCaptionSegment(turnId,playingIndex,state.spokenText);
          speechSkipTurn=turnId;fillerSkipTurn=turnId;stopFiller(true);
          fillerPlaying=false;speechBridgePlaying=false;
          playbackEpoch++;speechRun=null;speechPrefetch=null;playingIndex=-1;
          media.stopPlayback('user_barge_in');
          log('input.barge_in_started',{turn_id:turnId,spoken_kind:spokenKind,queue_priority:'user_input'});
          publish({stage:'listening',spokenText:'',spokenKind:'',canRetrySpeech:false,playingIndex:-1,
            interruptedTurnId:turnId || state.interruptedTurnId,error:''});
        },
        onSegment(audio,error,captureId){
          if(bargeMonitor===session)bargeMonitor=null;
          void submitCapturedInput(audio,error,captureId,{source:'barge_in',captureEpoch:session.captureEpoch,echoReferenceText:session.echoReferenceText});
        },
      });
      if(bargeMonitor!==session || session.captureEpoch!==epoch || !state.active)return null;
      return session;
    }catch(error){
      if(bargeMonitor===session)bargeMonitor=null;
      log('input.barge_in_unavailable',{turn_id:turnId,spoken_kind:spokenKind,...callErrorFacts(error)});
      return null;
    }
  }
  function endPlaybackMonitor(session,reason='playback_completed') {
    if(!session || bargeMonitor!==session || session.confirmed)return;
    bargeMonitor=null;media.stopBargeIn?.(reason);
  }
  async function listen(reason='automatic') {
    const openingEpoch=epoch;
    if(externalFence){
      try{await externalFence;}
      catch(error){if(openingEpoch===epoch && state.active){await end('external_interrupt_failed');fail(error);}return;}
      if(openingEpoch!==epoch)return;
    }
    const waiting=['transcribing','observing','submitting','thinking'].includes(state.turn?.phase);
    if(!state.active || state.muted || suspended || openingPending || uncertainInput || inputSubmission
      || state.cameraOffPending || state.stage==='ending' || waiting) return;
    correlate();log('input.resume_requested',{reason,stage_state:state.stage});
    playbackEpoch++; media.stopPlayback('listen_started'); const mine=epoch;
    publish({stage:'openingMic', error:''});
    let readyOperation=null;
    const ready=()=>readyOperation ||= (async()=>{
      const remaining=connectedPending?Math.max(0,1400-callDuration(connectingStarted)):0;
      if(remaining)await sleep(remaining);
      if(mine!==epoch || !state.active || suspended || state.muted || state.stage!=='openingMic')return false;
      if(connectedPending){connectedPending=false;feedback.stopConnecting();feedback.connected();}
      publish({stage:'listening'});
      return true;
    })();
    try {
      await media.listen((audio,inputError,captureId)=>
        submitCapturedInput(audio,inputError,captureId,{source:'listen',captureEpoch:mine}),ready);
      // Compatible media adapters may report readiness by resolving listen().
      await ready();
    } catch(error) { if(mine===epoch) {if(connectedPending){connectedPending=false;feedback.stopConnecting();feedback.failed(error);}publish({stage:'paused'});fail(error);} }
  }
  const retryableCameraObservation = error => {
    const code=String(error?.diagnostic_code || error?.code || error?.message || '');
    return ['call_frame_stale','call_browser_failed','call_request_timeout','call_connection_lost'].includes(code)
      || (Number.isFinite(error?.status) && (error.status===409 || error.status>=500));
  };
  async function observeCamera() {
    const mine=epoch, cameraMine=cameraEpoch;
    const record=diagnostics.capture();let observedFrameSequence=frameSequence;
    const interval=state.context?.video_policy?.interval_ms || 2000;
    let nextDelay=interval;
    if(!state.active || !state.video || suspended)return;
    try {
      const frame=await media.capture();
      if(mine!==epoch || cameraMine!==cameraEpoch || !state.video)return;
      if(frame) {
        observedFrameSequence=++frameSequence;
        const result=await request('observe',{...frame,frame_sequence:observedFrameSequence});
        if(mine===epoch && cameraMine===cameraEpoch)publish({...authoritativeCameraPatch(result.camera,{source:'observe'}),cameraSwitching:false,
          ...(state.error==='call_camera_unavailable'?{error:''}:{})});
      }
    } catch(error) {
      record('camera.observe_failed',{frame_sequence:observedFrameSequence,...callErrorFacts(error)});
      const retryable=retryableCameraObservation(error);
      if(retryable)nextDelay=Math.min(interval,250);
      // Preserve the last authoritative server state through a transient
      // upload/provider failure. A local preview never proves Agent visibility.
      if(mine===epoch && cameraMine===cameraEpoch && state.error==='call_camera_unavailable')publish({error:''});
    }
    if(mine===epoch && cameraMine===cameraEpoch && state.video && !disposed) {
      cameraTimer=schedule(observeCamera,nextDelay);
    }
  }
  const sleep = ms => new Promise(resolve=>schedule(resolve,ms));
  async function finishOpening(){
    const turn=state.turn,mine=epoch;
    if(!state.active || turn?.kind!=='opening' || turn.phase!=='complete' || openingHandled===turn.turn_id)return;
    openingHandled=turn.turn_id;openingPending=true;
    const remaining=Math.max(0,1400-callDuration(connectingStarted));
    if(remaining)await sleep(remaining);
    if(mine!==epoch || !state.active || state.turn?.turn_id!==turn.turn_id)return;
    if(suspended){
      openingHandled='';
      if(backgroundSuspended)backgroundResume='opening';
      publish({stage:'paused'});
      return;
    }
    openingPending=false;
    if(connectedPending){connectedPending=false;feedback.stopConnecting();feedback.connected();}
    const run=ensureSpeech();
    if(run)await run;
    else if(!(state.turn?.speech_segments || []).length)await listen('opening_complete');
  }
  function startSpeechPrefetch(turnId,index,retry=false,{preserveAcrossPlayback=false}={}) {
    if(speechPrefetch?.turnId===turnId && speechPrefetch.index===index)return speechPrefetch;
    const mine=epoch,playback=playbackEpoch;
    const valid=()=>mine===epoch && state.active && !suspended
      && state.turn?.turn_id===turnId && speechSkipTurn!==turnId
      && (preserveAcrossPlayback || playback===playbackEpoch);
    speechPrefetch={
      turnId,index,
      promise:(async()=>{
        let waitDeadline=0,wantsRetry=retry;
        try{
          while(valid()){
            const asset=await requestSpeech({turn_id:turnId,segment:index,...(wantsRetry?{retry:true}:{})});
            wantsRetry=false;
            if(!valid())return {};
            // F83: accept audio that became ready on this poll even when the
            // deadline has just expired; otherwise finished audio is thrown away.
            if(asset?.ready)return {asset};
            const timing=speechPollTiming(asset,waitDeadline,speechNow());
            if(timing)waitDeadline=timing.deadline;
            if(timing?.expired)throw new Error('call_speech_timeout');
            await sleep(timing.delay);
          }
          return {};
        }catch(error){return {error};}
      })(),
    };
    return speechPrefetch;
  }
  async function waitForSpeechWithBridge(turnId,index,pending,playback) {
    if(externalOutput())return pending;
    let settled=false,settledValue;
    const observed=pending.then(value=>{settled=true;settledValue=value;return value;});
    const early=await Promise.race([
      observed.then(value=>({settled:true,value})),
      sleep(250).then(()=>({settled:false})),
    ]);
    if(early.settled)return early.value;
    if(playback!==playbackEpoch || suspended || !state.active || state.turn?.turn_id!==turnId)return observed;
    speechBridgePlaying=true;
    try{
      for(let stage=fillerStage;stage<FILLER_DELAYS.length;stage++){
        const slot=fillerSlotForStage(stage);
        if(settled)return settledValue;
        if(fillerSkipTurn===turnId)return observed;
        if(playback!==playbackEpoch || suspended || !state.active || state.turn?.turn_id!==turnId)return observed;
        const prepared=await Promise.race([
          observed.then(value=>({kind:'speech',value})),
          preparedFiller(slot,turnId).then(asset=>({kind:'filler',asset}),error=>({kind:'error',error})),
        ]);
        if(prepared.kind==='speech')return prepared.value;
        if(prepared.kind==='error'){
          fillerStage=stage+1;
          log('filler.unavailable',{filler_sequence:stage,filler:slot,...callErrorFacts(prepared.error)});
          continue;
        }
        const filler=prepared.asset;
        if(!filler?.ready){fillerStage=stage+1;continue;}
        if(settled)return settledValue;
        if(playback!==playbackEpoch || suspended || !state.active || state.turn?.turn_id!==turnId)return observed;
        publish({spokenText:filler.text || '',spokenKind:'filler',stage:'preparing'});
        const monitor=await beginPlaybackMonitor(turnId,'filler');
        if(playback!==playbackEpoch || suspended || !state.active || state.turn?.turn_id!==turnId)return observed;
        const fillerPlayback=media.play(filler,()=>{
          if(playback===playbackEpoch && state.active)publish({stage:'speaking'});
        }).then(()=>({kind:'filler'}),error=>{
          log('filler.unavailable',{filler_sequence:stage,filler:slot,...callErrorFacts(error)});
          return{kind:'filler'};
        }).finally(()=>endPlaybackMonitor(monitor,'filler_bridge_completed'));
        const winner=await Promise.race([observed.then(value=>({kind:'speech',value})),fillerPlayback]);
        fillerStage=stage+1;
        if(winner.kind==='speech'){
          await fillerPlayback;
          return winner.value;
        }
        if(playback===playbackEpoch && state.turn?.turn_id===turnId && state.spokenKind==='filler')
          publish({spokenText:'',spokenKind:'',stage:'preparing'});
      }
      return observed;
    }finally{
      speechBridgePlaying=false;
      if(playback===playbackEpoch && state.turn?.turn_id===turnId && state.spokenKind==='filler')
        publish({spokenText:'',spokenKind:'',stage:'preparing'});
    }
  }
  function ensureSpeech(retry=false) {
    const turn=state.turn,parts=turn?.speech_segments || [];
    if(speechRun || fillerPlaying || suspended || !state.active || !turn?.turn_id
      || !['thinking','complete'].includes(turn.phase)
      || speechSkipTurn===turn.turn_id || state.canRetrySpeech && !retry
      || (!parts.length && turn.phase!=='complete'))return speechRun;
    const run=speak(retry);
    speechRun=run;
    void run.finally(()=>{if(speechRun===run){speechRun=null;playingIndex=-1;publish({playingIndex:-1});}});
    return run;
  }
  async function speak(retry=false) {
    const turnId=state.turn?.turn_id;
    if(!turnId || !state.active)return;
    const mine=epoch,playback=++playbackEpoch;
    correlate(turnId);
    log('speech.requested',{turn_id:turnId,
      segment_count:(state.turn?.speech_segments || []).length,
      speech_segment_sequence:speechIndex});
    publish({stage:'preparing',error:'',canRetrySpeech:false});
    let answerMonitor=null;
    try{
      while(mine===epoch && playback===playbackEpoch && state.active){
        const turn=state.turn || {},parts=turn.speech_segments || [];
        if(turn.turn_id!==turnId || speechSkipTurn===turnId)return;
        if(speechIndex>=parts.length){
          if(turn.phase==='complete'){
            endPlaybackMonitor(answerMonitor,'answer_turn_completed');answerMonitor=null;
            publish({stage:'paused',spokenText:'',spokenKind:'',playingIndex:-1});
            await listen('speech_complete');
            return;
          }
          if(!['thinking','transcribing','observing','submitting'].includes(turn.phase))return;
          publish({stage:'preparing',spokenText:'',spokenKind:''});
          await sleep(150);
          continue;
        }
        let asset,waitDeadline=0;
        if(speechIndex>0 && !(speechPrefetch?.turnId===turnId && speechPrefetch.index===speechIndex))
          startSpeechPrefetch(turnId,speechIndex,retry);
        if(speechPrefetch?.turnId===turnId && speechPrefetch.index===speechIndex){
          const pending=speechPrefetch;speechPrefetch=null;
          const result=speechIndex>0
            ?await waitForSpeechWithBridge(turnId,speechIndex,pending.promise,playback)
            :await pending.promise;
          if(mine!==epoch || playback!==playbackEpoch || !state.active)return;
          if(result.error)throw result.error;
          asset=result.asset;
        }
        while(!asset?.ready && mine===epoch && playback===playbackEpoch && state.active){
          asset=await requestSpeech({turn_id:turnId,segment:speechIndex,...(retry?{retry:true}:{})});
          retry=false;
          // F83: audio that arrived on the poll that crossed the deadline is used.
          if(asset?.ready)break;
          const timing=speechPollTiming(asset,waitDeadline,speechNow());
          if(timing)waitDeadline=timing.deadline;
          if(timing?.expired)throw new Error('call_speech_timeout');
          await sleep(timing.delay);
        }
        if(mine!==epoch || playback!==playbackEpoch || !state.active)return;
        if(asset?.output || asset?.tts)publish({
          ...(asset.output?{output:asset.output}:{}),
          ...(asset.tts?{tts:asset.tts}:{}),
        });
        const currentParts=state.turn?.speech_segments || parts;
        const text=currentParts[speechIndex] || parts[speechIndex] || '';
        const external=(asset?.output || state.output)?.mode==='external_av';
        if(!external)publish({spokenText:text,spokenKind:'answer'});
        prefetchBridgeFillers(turnId);
        if(speechIndex+1<currentParts.length)startSpeechPrefetch(turnId,speechIndex+1);
        if(external){
          endPlaybackMonitor(answerMonitor,'external_output_started');answerMonitor=null;
          const valid=()=>mine===epoch && playback===playbackEpoch && state.active && !suspended;
          const complete=await presentExternal(asset,turnId,speechIndex,valid,()=>{
            if(mine===epoch && playback===playbackEpoch){
              playingIndex=speechIndex;
              publish({stage:'speaking',playingIndex:speechIndex,spokenText:text,spokenKind:'answer'});
            }
          });
          if(!complete)return;
        }else{
          if(!answerMonitor || bargeMonitor!==answerMonitor){
            answerMonitor=await beginPlaybackMonitor(turnId,'answer');
            if(mine!==epoch || playback!==playbackEpoch || !state.active)return;
          }
          await media.play(asset,()=>{
            if(mine===epoch && playback===playbackEpoch){
              playingIndex=speechIndex;
              publish({stage:'speaking',playingIndex:speechIndex});
            }
          },{turnFirstChunk:speechIndex===0,continuous:speechIndex>0});
        }
        if(playback!==playbackEpoch)return;
        archiveCaptionSegment(turnId,speechIndex,text);
        speechIndex++;playingIndex=-1;
        publish({playingIndex:-1});
      }
    }catch(error){
      endPlaybackMonitor(answerMonitor,'answer_failed');answerMonitor=null;
      speechPrefetch=null;
      if(mine===epoch && playback===playbackEpoch){
        const externalFailure=externalOutput();
        if(externalFailure){
          try{await interruptExternal(turnId,'external_output_failed');}
          catch(interruptError){log('speech.external_interrupt_failed',{...callErrorFacts(interruptError)});}
        }
        publish({stage:'paused',canRetrySpeech:true});
        fail(error);
        if(externalFailure)return;
        void (async()=>{
          await sleep(2900);
          if(mine===epoch && state.active && !suspended && !state.muted && state.canRetrySpeech)
            await listen('speech_failed');
        })();
      }
    }finally{
      if(answerMonitor){endPlaybackMonitor(answerMonitor,'answer_loop_exit');answerMonitor=null;}
    }
  }  async function end(reason='user_hangup') {
    if(endingRequest)return endingRequest;
    const record=diagnostics.capture(),started=callNow();record('end.requested',{reason,stage_state:state.stage,call_active:state.active});
    const body=scope && binding && {...scope,...binding,client_id:clientId,operation:'end'};
    const agentId=scope?.agent_id;
    endCuePending ||= state.active && state.stage!=='ending';
    const endingEpoch=epoch+1;
    epoch++;playbackEpoch++;bargeMonitorSequence++;bargeMonitor=null;inputSubmission=null;connectedPending=false;openingPending=false;openingHandled='';failedTurn='';connectingStarted=0;startupMedia=null;
    stopTimer();stopCameraTimer();stopFiller(true);fillerPlaying=false;speechBridgePlaying=false;
    speechRun=null;speechTurn='';speechPrefetch=null;playingIndex=-1;speechSkipTurn='';fillerSkipTurn='';fillerLocale='';
    feedback.stopConnecting();media.close();
    inputCaptures.clear();uncertainInput=null;snapshotFailures=0;networkSuspended=false;networkResume='';
    detachCameraOperation();
    backgroundSuspended=false;backgroundResume='';suspended=true;
    foregroundResumePending=false;foregroundSnapshotReady=false;
    onDuration(null,{active:false,terminal:false});
    publish({active:Boolean(body),stage:body?'ending':'ended',video:false,spokenText:'',spokenKind:'',canRetrySpeech:false,
      cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',endUnconfirmed:false});
    const finish=async()=>{
      let confirmed=!body,endError=null;
      if(body){
        await startingOperation;
        try{const result=await send(body);confirmed=result.phase==='ended';}
        catch(error){endError=error;confirmed=error.message==='call_not_found';}
      }
      if(epoch===endingEpoch){
        record(confirmed?'end.confirmed':'end.unconfirmed',{reason,duration_ms:callDuration(started)});
        if(confirmed){binding=null;attempt=null;if(endCuePending && !disposed)feedback.ended();endCuePending=false;publish({active:false,stage:'ended',cameraOffPending:false,cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',endUnconfirmed:false,error:'',terminalReason:reason});}
        else publish({active:true,stage:'ending',endUnconfirmed:true,error:'call_end_unconfirmed',errorDetail:endError?.failureDetail || null});
      }
      if(agentId)flushTranscript('call_end',true);
    };
    endingRequest=finish();
    try{await endingRequest;}finally{endingRequest=null;}
  }
  function cameraOff() {
    if(cameraCloseOperation?.epoch===epoch)return cameraCloseOperation.promise;
    const operation={epoch,promise:null};
    operation.promise=performCameraOff().finally(()=>{if(cameraCloseOperation===operation)cameraCloseOperation=null;});
    cameraCloseOperation=operation;return operation.promise;
  }
  async function performCameraOff() {
    const mine=epoch;
    log('camera.close_requested',{stage_state:state.stage});
    stopCameraTimer();media.stopCamera('camera_off');
    const listening=['listening','openingMic'].includes(state.stage);
    if(listening)media.stopMic('camera_off');
    publish({video:false,cameraOffPending:true,cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',cameraStatus:{state:'closing'},...(listening?{stage:'paused'}:{})});
    await cameraOperation;
    if(mine!==epoch || !state.active || state.stage==='ending')return false;
    try{
      const value=await request('camera',{enabled:false});
      if(mine!==epoch)return false;
      if(value.camera?.state!=='off' || value.camera?.enabled!==false)throw Error('call_camera_close_unconfirmed');
      publish({cameraOffPending:false,cameraStatus:value.camera,error:''});return true;
    }catch(error){if(mine===epoch)fail(error);return false;}
  }
  async function changeVideo(wantEnabled,{degradeToAudio=false,primeResult=null}={}) {
    if(!state.active || state.stage==='ending')return false;
    if(!state.context?.camera_available){
      media.stopCamera('camera_not_configured');
      publish({video:false,cameraOffPending:false,cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',
        cameraStatus:{state:'unavailable'},...(degradeToAudio?{error:''}:{})});
      if(!degradeToAudio)fail('call_vision_not_configured');
      return false;
    }
    if(cameraChanging)return false;
    const mine=epoch,enabled=typeof wantEnabled==='boolean'?wantEnabled:!state.video;
    log('camera.change_requested',{camera_enabled_state:enabled?'on':'off',stage_state:state.stage});
    if(!enabled){
      const resume=['listening','openingMic'].includes(state.stage);
      const closed=await cameraOff();
      if(closed && resume && state.stage==='paused' && !state.muted)await listen('camera_off_resume');
      return closed;
    }
    if((state.cameraOffPending || cameraCloseOperation?.epoch===epoch) && !await cameraOff())return false;
    if(enabled===state.video)return true;
    const primeError=primeResult && !primeResult.ok?primeResult.error:null;
    if(primeError){
      const cameraFailure=['NotAllowedError','SecurityError'].includes(primeError?.name)?'call_camera_permission_denied':'call_camera_unavailable';
      media.stopCamera('camera_prime_failed');
      publish({video:false,cameraOffPending:false,cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',
        cameraStatus:{state:'unavailable'},...(degradeToAudio?{error:cameraFailure}:{})});
      if(degradeToAudio)log('camera.degraded_to_audio',{...callErrorFacts(primeError)});
      else fail(Object.assign(Error(cameraFailure),{name:primeError?.name || 'Error'}));
      return false;
    }
    cameraChanging=true;
    let releaseCamera;cameraOperation=new Promise(resolve=>{releaseCamera=resolve;});
    stopCameraTimer();const cameraMine=cameraEpoch;
    let cleanup=false,serverEnableAttempted=false,resumeAfterCleanup=false;
    try{
      await media.camera(true);
      if(mine!==epoch)return false;
      if(cameraMine!==cameraEpoch || suspended){media.stopCamera('camera_state_changed');cleanup=true;return false;}
      serverEnableAttempted=true;
      const result=await request('camera',{enabled:true});
      if(mine!==epoch)return false;
      if(cameraMine!==cameraEpoch || suspended){media.stopCamera('camera_state_changed');cleanup=true;return false;}
      publish({video:true,minimized:false,error:'',cameraSwitching:false,cameraStatus:result.camera});
      await refreshCameraInfo(mine);
      if(mine!==epoch || cameraMine!==cameraEpoch || !state.video)return false;
      void observeCamera();
      return true;
    }catch(error){
      if(mine===epoch){
        const cameraFailure=['NotAllowedError','SecurityError'].includes(error?.name)?'call_camera_permission_denied':'call_camera_unavailable';
        media.stopCamera('camera_open_failed');stopCameraTimer();
        if(serverEnableAttempted){
          cleanup=true;
          resumeAfterCleanup=['listening','openingMic'].includes(state.stage);
          publish({video:false,cameraOffPending:true,cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',
            cameraStatus:{state:'closing'},errorDetail:error?.failureDetail || null,...(degradeToAudio?{error:cameraFailure}:{})});
        }else{
          publish({video:false,cameraOffPending:false,cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',
            cameraStatus:{state:'unavailable'},errorDetail:error?.failureDetail || null,...(degradeToAudio?{error:cameraFailure}:{})});
        }
        if(degradeToAudio)log('camera.degraded_to_audio',{...callErrorFacts(error)});
        else fail(Object.assign(Error(cameraFailure),{name:error?.name || 'Error',failureDetail:error?.failureDetail}));
      }
      return false;
    }finally{
      if(mine===epoch)cameraChanging=false;
      releaseCamera();
      if(cleanup && mine===epoch && state.active){
        const closed=await cameraOff();
        if(closed && resumeAfterCleanup && state.stage==='paused' && !state.muted)await listen('camera_failure_resume');
      }
    }
  }
  async function switchCamera() {
    if(!state.active || !state.video || suspended || state.stage==='ending' || state.cameraOffPending
      || cameraChanging || state.cameraSwitching || typeof media.switchCamera!=='function')return false;
    const mine=epoch;
    stopCameraTimer();
    publish({cameraSwitching:true,error:''});
    log('camera.switch_requested',{stage_state:state.stage});
    try{
      const result=await media.switchCamera();
      if(mine!==epoch || !state.active || !state.video)return false;
      const info=result || await refreshCameraInfo(mine);
      if(result?.changed===false){
        publish({cameraSwitching:false,cameraCanSwitch:Boolean(info?.active && info?.canSwitch),
          cameraFacing:info?.facingMode || state.cameraFacing,error:'call_camera_switch_unavailable'});
        void observeCamera();
        return false;
      }
      publish({cameraCanSwitch:Boolean(info?.active && info?.canSwitch),cameraFacing:info?.facingMode || ''});
      log('camera.switch_ready',{camera_facing_mode:info?.facingMode || 'unknown'});
      await observeCamera();
      return true;
    }catch(error){
      if(mine!==epoch || !state.active)return false;
      const info=await refreshCameraInfo(mine);
      const active=error?.cameraLost!==true && info?.active!==false;
      log('camera.switch_failed',{camera_preserved:active,...callErrorFacts(error)});
      if(active && state.video){
        publish({cameraSwitching:false,cameraCanSwitch:Boolean(info?.canSwitch),
          cameraFacing:info?.facingMode || state.cameraFacing,error:'call_camera_switch_failed'});
        void observeCamera();
        return false;
      }
      const resume=['listening','openingMic'].includes(state.stage);
      publish({cameraSwitching:false,cameraCanSwitch:false,cameraFacing:''});
      const closed=await cameraOff();
      if(closed && resume && state.stage==='paused' && !state.muted)await listen('camera_switch_audio_fallback');
      if(closed && mine===epoch)publish({error:'call_camera_temporarily_unavailable'});
      return false;
    }
  }
  async function completeForegroundResume() {
    if(resumeOperation)return resumeOperation;
    const operation=(async()=>{
      if(!foregroundResumePending || !foregroundSnapshotReady || !backgroundSuspended
        || !state.active || state.stage==='ending')return false;
      const resume=backgroundResume;
      foregroundResumePending=false;foregroundSnapshotReady=false;
      backgroundSuspended=false;backgroundResume='';suspended=networkSuspended;
      stopTimer();
      flushTranscript('call_foreground');
      if(state.muted || networkSuspended){pollSoon();return false;}
      try{media.prepare();}
      catch(error){publish({stage:'paused'});fail(error);pollSoon();return false;}
      if(resume==='opening' && state.turn?.kind==='opening' && state.turn?.phase==='complete')await finishOpening();
      else if(resume==='speech' && ['thinking','complete'].includes(state.turn?.phase))await ensureSpeech(true);
      else if(resume==='listen' && state.stage==='paused')await listen(foregroundResumeReason || 'visibility_visible');
      pollSoon();
      return true;
    })();
    resumeOperation=operation;
    try{return await operation;}finally{if(resumeOperation===operation)resumeOperation=null;}
  }
  return {
    get state(){return state;},
    get scope(){return scope;},
    prepare:({camera=false}={})=>{
      if(!state.active)diagnostics.bind({});
      media.prepare();feedback.prepare();
      startupMedia=media.prime?.({camera}) || null;
      return startupMedia;
    },
    launchFailed(error,agent){
      feedback.stopConnecting();feedback.failed(error);startupMedia=null;
      media.close();
      publish({visible:true,minimized:false,stage:'settings',agent});fail(error);
    },
    async open(nextScope, agent, connecting=false) {
      if(state.active) { publish({visible:true,minimized:false}); return true; }
      if(!nextScope) {
        epoch++;scope=null;binding=null;attempt=null;startupMedia=null;connectingStarted=0;externalFence=null;externalInterruptions.clear();
        feedback.stopConnecting();media.close();
        publish({visible:true,minimized:false,error:'call_session_required',stage:'settings',context:null,agent,rows:[],turn:null,billing:null,tts:null,output:null,
          video:false,cameraOffPending:false,cameraSwitching:false,cameraCanSwitch:false,cameraFacing:''});
        stopFiller(true);fillerPlaying=false;speechBridgePlaying=false;fillerSkipTurn='';fillerLocale='';fillerAssets.clear();fillerRequests.clear();
        speechRun=null;speechTurn='';speechIndex=0;speechPrefetch=null;playingIndex=-1;speechSkipTurn='';
        return false;
      }
      const mine=++epoch;bargeMonitorSequence++;bargeMonitor=null;inputSubmission=null; scope={...nextScope}; binding=null; attempt=null; completed='';openingPending=false;openingHandled='';failedTurn='';connectingStarted=0;ignoredSequence=0;inputConfirmedSequence=0;inputCaptures.clear();
      uncertainInput=null;snapshotFailures=0;networkSuspended=false;networkResume='';transcriptSeen=null;transcriptPending=false;
      externalFence=null;externalInterruptions.clear();
      foregroundResumePending=false;foregroundSnapshotReady=false;foregroundResumeReason='';attemptId=makeId();correlate();
      onDuration(0,{active:false,terminal:false,reset:true});
      resetCaptionHistory(); // A new call starts with an empty caption timeline.
      stopFiller(true);fillerPlaying=false;speechBridgePlaying=false;fillerSkipTurn='';fillerLocale='';fillerAssets.clear();fillerRequests.clear();
      speechRun=null;speechTurn='';speechIndex=0;speechPrefetch=null;playingIndex=-1;speechSkipTurn='';
      log('opened');
      detachCameraOperation();
      publish({visible:true,minimized:false,stage:'settings',error:'',context:null,agent,rows:[],turn:null,billing:null,tts:null,output:null,
        video:false,cameraOffPending:false,cameraSwitching:false,cameraCanSwitch:false,cameraFacing:''});
      if(connecting)beginConnecting();
      try {
        const context=await request('context');
        if(mine!==epoch) return false;
        scope.connection_key=context.connection_key;
        publish({context});
        return true;
      } catch(error){
        if(mine===epoch){
          feedback.stopConnecting();feedback.failed(error);
          startupMedia=null;media.close();
          publish({stage:'settings'});fail(error);
        }
        return false;
      }
    },
    async start(withCamera=false,options={}) {
      const checkAdmission=()=>{
        if(typeof options?.admissionGuard==='function' && options.admissionGuard()!==true)
          throw Object.assign(new Error('desktop_intent_expired'),{code:'desktop_intent_expired'});
      };
      if(state.active || !scope || !state.context)return false;
      try{
        checkAdmission();
        media.prepare();
        if(withCamera && !startupMedia)startupMedia=media.prime?.({camera:true}) || null;
      }catch(error){startupMedia=null;media.close();fail(error);return error?.code==='desktop_intent_expired'?{ok:false,error_code:error.code}:false;}
      const mine=epoch,locale=String(language?.() || 'en');
      beginConnecting();
      let releaseStart;startingOperation=new Promise(resolve=>{releaseStart=resolve;});
      try {
        const cameraPrime=startupMedia?.camera;
        let primeResult=null;
        if(withCamera && cameraPrime){
          try{primeResult=await cameraPrime;}
          catch(error){primeResult={ok:false,error};}
        }
        if(mine!==epoch)return false;
        if(typeof options?.beforeAdmission==='function' && await options.beforeAdmission()!==true)
          throw Object.assign(new Error('desktop_intent_expired'),{code:'desktop_intent_expired'});
        checkAdmission();
        const preparedVideo=Boolean(withCamera && state.context.camera_available
          && (cameraPrime?primeResult?.ok:true));
        attempt ||= {call_id:makeId(),generation:state.context.generation,revision:state.context.revision,
          ...(state.context.output_protocols?.includes(OUTPUT_PROTOCOL)?{output_protocol:OUTPUT_PROTOCOL}:{}),
          ...(locale?{locale}:{}),...(withCamera?{video_requested:preparedVideo}:{})};
        resetFillerRotation(attempt.call_id);fillerStage=0;fillerTurnSlots=[];
        binding={call_id:attempt.call_id,generation:attempt.generation};
        correlate();
        let result;
        try{
          result=await request('start',attempt);
        }catch(error){
          if(error?.status!==400 || error?.message!=='call_unknown_field'
            || !['locale','video_requested'].some(key=>Object.hasOwn(attempt,key)))throw error;
          const compatibleAttempt={...attempt};delete compatibleAttempt.locale;
          delete compatibleAttempt.video_requested;
          log('start.optional_field_compatibility_fallback',{error_code:error.message});
          if(typeof options?.beforeAdmission==='function' && await options.beforeAdmission()!==true)
            throw Object.assign(new Error('desktop_intent_expired'),{code:'desktop_intent_expired'});
          checkAdmission();
          result=await request('start',compatibleAttempt);
        }
        releaseStart(); // Do not wait for a browser device prompt to confirm hangup.
        if(mine!==epoch)return; // The pending end owns cancellation after startup settles.
        if(result.phase!=='active') throw new Error('call_ended');
        connectedPending=true;
        backgroundSuspended=false;backgroundResume='';networkSuspended=false;networkResume='';snapshotFailures=0;uncertainInput=null;
        suspended=false;frameSequence=0;
        publish({visible:true,minimized:false,active:true,stage:'paused',muted:false,video:false,cameraOffPending:false,
          cameraSwitching:false,cameraCanSwitch:false,cameraFacing:'',endUnconfirmed:false});
        apply(result);pollSoon();
        const startCamera=async()=>{
          if(!withCamera)return false;
          if(mine!==epoch || !state.active)return false;
          return changeVideo(true,{degradeToAudio:true,primeResult});
        };
        await Promise.all([listen('startup'),startCamera()]);
        startupMedia=null;
        return mine===epoch && state.active;
      }catch(error){
        if(mine===epoch){
          feedback.stopConnecting();feedback.failed(error);
          startupMedia=null;media.close();
          publish({stage:'settings'});fail(error);
        }
        return error?.code==='desktop_intent_expired'?{ok:false,error_code:error.code}:false;
      }
      finally{releaseStart();}
    },
    listen:async()=>{if(uncertainInput || networkSuspended)return false;if(state.cameraOffPending && !await cameraOff())return;backgroundSuspended=false;backgroundResume='';suspended=false;return listen('manual_resume');},
    async mute() {
      const muted=!state.muted;
      log('input.mute_requested',{input_muted_state:muted?'muted':'unmuted'});
      if(muted){bargeMonitorSequence++;bargeMonitor=null;media.stopMic('user_muted');}
      publish({muted,...(['listening','openingMic'].includes(state.stage)?{stage:'paused'}:{})});
      if(!muted && state.stage==='paused') await listen();
    },
    stopSpeech() {
      const turn=state.turn,mine=epoch;
      if(externalOutput() && speechSkipTurn===turn?.turn_id)return;
      if(speechBridgePlaying && turn?.turn_id){
        fillerSkipTurn=turn.turn_id;speechBridgePlaying=false;
        media.stopPlayback('user_stopped_filler');
        publish({stage:'preparing',spokenText:'',spokenKind:'',canRetrySpeech:false});
        return;
      }
      if((state.spokenKind==='filler' || fillerPlaying) && turn?.turn_id){
        fillerSkipTurn=turn.turn_id;stopFiller();fillerPlaying=false;playbackEpoch++;
        media.stopPlayback('user_stopped_filler');
        publish({stage:turn.phase || 'paused',spokenText:'',spokenKind:'',canRetrySpeech:false});
        return;
      }
      // Stop-speaking is a clean interruption: archive the on-screen segment
      // (earlier segments were already archived on completion), clear playingIndex,
      // and mark this turn interrupted so unplayed queued segments drop out.
      if(playingIndex>=0)archiveCaptionSegment(turn?.turn_id,playingIndex,state.spokenText);
      speechSkipTurn=turn?.turn_id || speechSkipTurn;
      playbackEpoch++;speechRun=null;speechPrefetch=null;playingIndex=-1;stopFiller(true);
      media.stopPlayback('user_stopped');
      publish({stage:'paused',spokenText:'',spokenKind:'',canRetrySpeech:false,playingIndex:-1,
        interruptedTurnId:turn?.turn_id || state.interruptedTurnId});
      if(externalOutput()){
        void interruptExternal(turn?.turn_id,'user_stopped').then(()=>{
          if(mine===epoch && state.active && turn?.phase==='complete')void listen('speech_stopped');
        }).catch(async error=>{if(mine===epoch && state.active){await end('external_interrupt_failed');fail(error);}});
      }else if(turn?.phase==='complete')void listen('speech_stopped');
    },
    retrySpeech:()=>{
      media.prepare();
      speechSkipTurn='';
      if(state.interruptedTurnId && state.interruptedTurnId===state.turn?.turn_id)publish({interruptedTurnId:''});
      return ensureSpeech(true);
    },
    video:changeVideo,
    switchCamera,
    minimize(){publish({minimized:!state.minimized});},
    hide(){if(!state.active){if(state.stage==='connecting')void end('startup_cancelled');publish({visible:false});}else publish({minimized:true});},
    pauseForBackground(reason='visibility_hidden'){
      if(!state.active || state.stage==='ending')return;
      log('lifecycle.background',{reason,stage_state:state.stage});
      backgroundSuspended=true;
      backgroundResume=openingPending?'opening':['speaking','preparing'].includes(state.stage)?'speech':
        ['listening','openingMic'].includes(state.stage)?'listen':'';
      if(externalOutput() && ['speaking','preparing'].includes(state.stage)){
        const mine=epoch;const turnId=state.turn?.turn_id;speechSkipTurn=turnId || speechSkipTurn;
        backgroundResume='listen';
        void interruptExternal(turnId,'page_background').catch(async error=>{
          if(mine===epoch && state.active){await end('external_interrupt_failed');fail(error);}
        });
      }
      if(playingIndex>=0)archiveCaptionSegment(state.turn?.turn_id,playingIndex,state.spokenText);
      suspended=true;playbackEpoch++;bargeMonitorSequence++;bargeMonitor=null;speechRun=null;speechPrefetch=null;playingIndex=-1;
      stopFiller(true);fillerPlaying=false;speechBridgePlaying=false;
      feedback.stopConnecting();media.stopMic('page_background');media.stopPlayback('page_background');
      stopCameraTimer();media.stopCamera('page_background');
      if(state.video || cameraChanging || state.cameraOffPending)void cameraOff();
      publish({playingIndex:-1,...(['listening','openingMic','speaking','preparing'].includes(state.stage)?{stage:'paused'}:{})});
      pollSoon(10000);
    },
    async resumeFromBackground(reason='visibility_visible'){
      if(!backgroundSuspended)return false;
      foregroundResumePending=true;foregroundResumeReason=reason;foregroundSnapshotReady=false;
      log('lifecycle.foreground',{reason,stage_state:state.stage,resume:backgroundResume});
      if(!state.active || state.stage==='ending')return false;
      stopTimer();
      const refreshed=await poll();
      return refreshed ? completeForegroundResume() : false;
    },
    end,
    dispose(){disposed=true;feedback.close();void end('controller_disposed');},
  };
}
