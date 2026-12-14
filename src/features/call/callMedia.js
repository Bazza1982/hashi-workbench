import { createSpeechDetector } from './speechDetector.js';
import { createSpeechSegments } from './speechSegments.js';
import { callErrorFacts, callNow, callDuration, noCallDiagnostics } from './callDiagnostics.js';
import { audioBufferToMono16k, createPlaybackEchoGuard } from './playbackEchoGuard.js';

const CALL_PLAYBACK_MEDIA_TYPES = new Set(['audio/mpeg','audio/wav','audio/ogg']);

function normalizedMediaType(value) {
  return String(value || '').split(';', 1)[0].trim().toLowerCase();
}

function createAudioLease(stream,id) {
  let released=false;
  return {
    id,stream,
    get released(){return released;},
    live(){return !released && Boolean(stream?.getAudioTracks?.().some(track=>track.readyState!=='ended'));},
    release(){
      if(released)return false;
      released=true;
      const stopped=new Set();
      for(const track of stream?.getTracks?.() || []){
        if(stopped.has(track))continue;
        stopped.add(track);
        try{track.stop();}catch{}
      }
      return true;
    },
  };
}

export function encodeWav(chunks, sampleRate) {
  const size = chunks.reduce((sum, c) => sum + c.length, 0);
  const joined = new Float32Array(size); let cursor = 0;
  for (const c of chunks) { joined.set(c, cursor); cursor += c.length; }
  const frames = Math.floor(size * 16000 / sampleRate);
  const buffer = new ArrayBuffer(44 + frames * 2), view = new DataView(buffer);
  const tag = (offset, s) => [...s].forEach((c, i) => view.setUint8(offset+i, c.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, 36+frames*2, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true);
  view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, frames*2, true);
  for (let i=0; i<frames; i++) {
    // Box-filter before downsampling. Portable bounded PCM, not a model.
    const begin = Math.floor(i * sampleRate / 16000), end = Math.min(size, Math.max(begin+1, Math.floor((i+1)*sampleRate/16000)));
    let sum=0; for (let j=begin; j<end; j++) sum += joined[j];
    const v = Math.max(-1, Math.min(1, sum/(end-begin)));
    view.setInt16(44+i*2, v < 0 ? v*32768 : v*32767, true);
  }
  const bytes = new Uint8Array(buffer); let binary='';
  for (let i=0; i<bytes.length; i+=8192) binary += String.fromCharCode(...bytes.subarray(i, i+8192));
  return btoa(binary);
}

export function createCallMedia({ onLevel = () => {}, onCamera = () => {}, speechDetectorFactory=createSpeechDetector,
  diagnostics=noCallDiagnostics } = {}) {
  let context, input, node, activeAudioLease, primedAudioLease, audioPrime, camera, cameraVideo, cameraOpen, workletReady, playback, finishCallback;
  let audioDeviceEpoch=0,audioLeaseSequence=0;
  let playbackToken=0;
  let cameraToken=0;
  let cameraFacing='user';
  let token=0,segments,stopping=false;
  let speechStartCallback=null,noiseBaseline=.0005;
  let inputLog, inputStats, inputTimer;
  let frameMetaQueue=[];
  let playbackGain=null,probe=null,playbackStartTime=0,playbackArmUntil=0,turnArmStartedAt=null,lastPlaybackEndedAt=null,playbackState=null;
  const playbackEchoGuard=createPlaybackEchoGuard();
  // Probe mute: during barge-in playback, suspected speech mutes the output to
  // 0.0 and pauses the source for a 220ms physical settle window. Real speech
  // confirms with the full pre-roll; if the energy collapses the trigger was
  // leftover speaker echo, so playback resumes from the paused offset instead
  // of swallowing the Agent's words.
  const PROBE_SUSPECT_WINDOW=4,PROBE_SUSPECT_MIN=3,PROBE_RETAIN_FRAMES=12,
    PROBE_ARM_FIRST_CHUNK_SECONDS=2,PROBE_ARM_CONTINUOUS_SECONDS=.1,PROBE_ARM_GAP_SECONDS=.25,
    PROBE_SUSPECT_PROBABILITY=.7,PROBE_SETTLE_SECONDS=.22,PROBE_SETTLE_RAMP=.015,
    PROBE_VERIFY_FRAMES=5,PROBE_CONFIRM_FRAMES=3,PROBE_VALID_PROBABILITY=.5,
    PROBE_RESUME_RAMP=.04,
    FALSE_PROBE_WINDOW_MS=6_000,FALSE_PROBE_LIMIT=2,COOLDOWN_MS=4_000,COOLDOWN_PROBABILITY=.8;
  const probeFacts=()=>({probe_state:!probe?'idle':probe.state==='settle'?'muted':probe.state==='confirmed'?'confirmed':'idle',
    probe_suspect_frames:probe?.suspectFrames || 0,
    false_probe_count:inputStats?.falseProbes || 0,
    probe_cooldown:Boolean(inputStats?.probeCooldownUntil && callNow()<inputStats.probeCooldownUntil)});
  const setPlaybackGain=(value,ramp=.03)=>{
    if(!playbackGain)return;
    const now=context?.currentTime || 0;
    try{
      playbackGain.gain.cancelScheduledValues(now);
      playbackGain.gain.setValueAtTime(playbackGain.gain.value,now);
      playbackGain.gain.linearRampToValueAtTime(value,now+ramp);
    }catch{
      try{playbackGain.gain.value=value;}catch{}
    }
  };
  const pausePlaybackForProbe=()=>{
    setPlaybackGain(0,PROBE_SETTLE_RAMP);
    if(!playback || !playbackState)return 0;
    const now=context?.currentTime || 0;
    const elapsed=Math.max(0,now-playbackState.startedAt);
    const offset=Math.min(playbackState.decoded.duration,playbackState.baseOffset+elapsed+PROBE_SETTLE_RAMP);
    const active=playback;playback=null;
    // Let the 15ms gain ramp finish before stopping/disconnecting the source
    // so speakers never click or hard-cut; onended only disconnects cleanly
    // without resolving play()'s done promise.
    active.onended=()=>{try{active.disconnect();}catch{}};
    try{active.stop(now+PROBE_SETTLE_RAMP);}catch{
      try{active.stop();}catch{}
      try{active.disconnect();}catch{}
    }
    return offset;
  };
  const resumeMutedPlayback=pausedOffset=>{
    const state=playbackState;
    if(!state || !context || context.state!=='running' || !playbackGain){
      setPlaybackGain(1,PROBE_RESUME_RAMP);
      return;
    }
    const offset=Math.max(0,Math.min(state.decoded.duration,Number(pausedOffset) || 0));
    if(offset>=state.decoded.duration-0.02){
      state.resolveDone?.();
      return;
    }
    const nextSource=context.createBufferSource();
    nextSource.buffer=state.decoded;
    nextSource.connect(playbackGain);
    nextSource.onended=()=>{if(playback===nextSource)state.resolveDone?.();};
    playback=nextSource;
    const now=context.currentTime;
    state.baseOffset=offset;
    state.startedAt=now;
    const sampleOffset=Math.min(state.echoReference.length,Math.floor(offset*16_000));
    playbackEchoGuard.start(state.echoReference.subarray(sampleOffset),now);
    setPlaybackGain(1,PROBE_RESUME_RAMP);
    try{nextSource.start(0,offset);}catch{nextSource.start();}
  };
  const resetProbe=()=>{probe=null;};
  const clearPlaybackGain=()=>{try{playbackGain?.disconnect?.();}catch{}playbackGain=null;playbackStartTime=0;playbackArmUntil=0;};
  const recordFalseProbe=()=>{
    if(!inputStats)return;
    inputStats.falseProbes++;
    const now=callNow();
    inputStats.falseProbeTimes=(inputStats.falseProbeTimes || []).filter(at=>now-at<FALSE_PROBE_WINDOW_MS);
    inputStats.falseProbeTimes.push(now);
    const facts={...deviceFacts(),...summary(),...probeFacts()};
    const pausedOffset=Number.isFinite(probe?.pausedOffset)?probe.pausedOffset:0;
    const wasPaused=Boolean(probe?.paused);
    probe=null;
    if(wasPaused && playbackState)resumeMutedPlayback(pausedOffset);
    else if(playbackGain)setPlaybackGain(1,PROBE_RESUME_RAMP);
    inputLog?.('input.probe_mute_recovered',facts);
    if(inputStats.falseProbeTimes.length>=FALSE_PROBE_LIMIT){
      inputStats.probeCooldownUntil=now+COOLDOWN_MS;
      inputLog?.('input.probe_cooldown',{...deviceFacts(),...summary(),...probeFacts(),cooldown_ms:COOLDOWN_MS});
    }
  };
  const audioConstraints={channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true};
  const videoConstraints={width:{ideal:1024},facingMode:'user'};
  const liveVideoTrack = source => source?.getVideoTracks?.().find(track=>track.readyState!=='ended') || null;
  const videoInputs = async () => {
    if(typeof navigator.mediaDevices?.enumerateDevices!=='function')return [];
    try{return (await navigator.mediaDevices.enumerateDevices()).filter(device=>device.kind==='videoinput');}
    catch(error){diagnostics.capture()('camera.enumerate_failed',callErrorFacts(error));return [];}
  };
  const cameraInfo = async () => {
    const track=liveVideoTrack(camera),settings=track?.getSettings?.() || {};
    const devices=track?await videoInputs():[];
    const ids=[...new Set(devices.map(device=>device.deviceId).filter(Boolean))];
    const facing=settings.facingMode || (track?cameraFacing:'');
    return {active:Boolean(track),canSwitch:Boolean(track && devices.length>1
      && (ids.length>1 || ['user','environment'].includes(facing))),
      facingMode:facing,deviceCount:devices.length};
  };
  const micState=()=>{
    const source=(activeAudioLease || primedAudioLease)?.stream;
    return source?.getAudioTracks().some(t=>t.readyState!=='ended')?'live':source?'ended':'closed';
  };
  const deviceFacts=()=>({mic_state:micState(),audio_context_state:context?.state || 'absent',camera_active:Boolean(camera)});
  const summary=()=>inputStats?{
    audio_frame_count:inputStats.frames,audio_sample_count:inputStats.samples,
    speech_frame_count:inputStats.speechFrames,
    rms_ratio:Math.sqrt(inputStats.square/Math.max(1,inputStats.samples)),peak_ratio:inputStats.peak,frame_rms_peak_ratio:inputStats.frameRmsPeak,
    clipping_ratio:inputStats.clipped/Math.max(1,inputStats.samples),
    speech_probability_min:inputStats.classified?inputStats.min:null,speech_probability_max:inputStats.classified?inputStats.max:null,
    speech_probability_mean:inputStats.sum/Math.max(1,inputStats.classified),
    detector_frame_count:inputStats.classified,
    detector_inference_max_ms:inputStats.inferenceMax,detector_roundtrip_max_ms:inputStats.roundtripMax,
    echo_frame_count:inputStats.echoFrames,echo_suppressed_frame_count:inputStats.echoSuppressedFrames,
    barge_guard_suppressed_frame_count:inputStats.bargeGuardSuppressedFrames,
    barge_guard_unknown_frame_count:inputStats.bargeGuardUnknownFrames,
    echo_correlation_max:inputStats.echoCorrelationMax,echo_delay_ms:inputStats.echoDelayMs,
    pcm_gap_ms:callDuration(inputStats.lastFrame),duration_ms:callDuration(inputStats.started),
    mic_session_sequence:inputStats.session,
    false_probe_count:inputStats.falseProbes,
    probe_mute_count:inputStats.probeMutes,
  }:{};
  const detector=speechDetectorFactory({onFrame:({audio,probability,token:mine,inference_ms=0,roundtrip_ms=0})=>{
    if(mine!==token || !finishCallback)return;
    const meta=frameMetaQueue.shift() || {
      echo:{decision:'unknown',echoOnly:false,correlation:0,delayMs:null},
      frameRms:0,capturedAt:context?.currentTime || 0,playbackToken:0,
    };
    const echo=meta.echo;
    const frameRms=meta.frameRms;
    const needsBargeDecision=inputStats.mode==='barge_in' && !inputStats.bargeInConfirmed;
    const playbackActive=Boolean(playback || playbackState);
    const stalePlaybackFrame=needsBargeDecision && meta.playbackToken!==playbackToken;
    const samePlayback=playbackActive && meta.playbackToken===playbackToken;
    const inTurnArmWindow=needsBargeDecision && turnArmStartedAt!==null && (meta.capturedAt<turnArmStartedAt+PROBE_ARM_FIRST_CHUNK_SECONDS);
    const inArmWindow=inTurnArmWindow || (needsBargeDecision && samePlayback && (meta.capturedAt<playbackArmUntil));
    const probeMuted=Boolean(probe && probe.state==='settle');
    const effectiveEcho=probeMuted?{decision:'unknown',echoOnly:false,correlation:0,delayMs:null}:echo;
    // With GainNode available, only confirmed pure echo, stale frames from a
    // prior playback generation, and the turn/chunk arming window are
    // hard-masked while probe mute verifies ambiguous frames. Without
    // GainNode, keep the strict non_echo gate.
    const strictEchoGate=needsBargeDecision && samePlayback && !playbackGain && effectiveEcho.decision!=='non_echo';
    const suppressForBarge=needsBargeDecision && (stalePlaybackFrame || inArmWindow || effectiveEcho.echoOnly || strictEchoGate);
    const admittedProbability=suppressForBarge?0:probability;
    inputStats.classified++;inputStats.sum+=probability;
    inputStats.min=Math.min(inputStats.min,probability);inputStats.max=Math.max(inputStats.max,probability);
    inputStats.inferenceMax=Math.max(inputStats.inferenceMax,inference_ms);inputStats.roundtripMax=Math.max(inputStats.roundtripMax,roundtrip_ms);
    if(admittedProbability>=.5)inputStats.speechFrames++;
    if(effectiveEcho.delayMs!==null){
      inputStats.echoFrames++;
      inputStats.echoCorrelationMax=Math.max(inputStats.echoCorrelationMax,effectiveEcho.correlation || 0);
      inputStats.echoDelayMs=effectiveEcho.delayMs;
    }
    if(suppressForBarge)inputStats.bargeGuardSuppressedFrames++;
    if(needsBargeDecision && effectiveEcho.decision==='unknown')inputStats.bargeGuardUnknownFrames++;
    if(suppressForBarge && effectiveEcho.echoOnly){
      inputStats.echoSuppressedFrames++;
      if(inputStats.echoSuppressedFrames===1)inputLog?.('input.barge_guard_suppressed',{...deviceFacts(),...summary()});
    }
    if(needsBargeDecision && inTurnArmWindow && (!samePlayback || !playbackGain)){
      const liveNoise=segments?.currentNoise?.() ?? noiseBaseline;
      const floor=Math.max(.0015,Math.min(.15,liveNoise*2));
      if(!stalePlaybackFrame && !effectiveEcho.echoOnly && probability>=PROBE_SUSPECT_PROBABILITY && frameRms>=floor){
        inputStats.armSpeechFrames=(inputStats.armSpeechFrames || 0)+1;
        inputStats.armSpeechGap=0;
      }else{
        inputStats.armSpeechGap=(inputStats.armSpeechGap || 0)+1;
        if(inputStats.armSpeechGap>3)inputStats.armSpeechFrames=0;
      }
      const chunks=segments.feed(audio,0,{freezeNoiseForFrame:true});
      if(chunks)finish(chunks);
      return;
    }
    if(needsBargeDecision && samePlayback && playbackGain){
      const allowSlowUpdate=!suppressForBarge && effectiveEcho.decision==='non_echo' && probability<.25;
      const liveNoise=segments?.currentNoise?.() ?? noiseBaseline;
      const floor=Math.max(.0015,Math.min(.15,liveNoise*2));
      if(suppressForBarge){
        inputStats.probeRecentWindow.length=0;
        if(inArmWindow && !stalePlaybackFrame && !effectiveEcho.echoOnly){
          // Track continuous suspected speech started before the 2s arm window
          // expires so confirmFromPreRoll preserves the full opening utterance.
          if(probability>=PROBE_SUSPECT_PROBABILITY && frameRms>=floor){
            inputStats.armSpeechFrames=(inputStats.armSpeechFrames || 0)+1;
            inputStats.armSpeechGap=0;
          }else{
            inputStats.armSpeechGap=(inputStats.armSpeechGap || 0)+1;
            if(inputStats.armSpeechGap>3)inputStats.armSpeechFrames=0;
          }
        }else if(!inArmWindow){
          inputStats.armSpeechFrames=0;inputStats.armSpeechGap=0;
        }
        if(probe && probe.state==='settle')recordFalseProbe();
        const chunks=segments.feed(audio,0,{freezeNoiseForFrame:true});
        if(chunks)finish(chunks);
        return;
      }
      const cooled=Boolean(inputStats.probeCooldownUntil && callNow()<inputStats.probeCooldownUntil);
      const suspectProb=cooled?COOLDOWN_PROBABILITY:PROBE_SUSPECT_PROBABILITY;
      if(!probe){
        const suspect=probability>=suspectProb && frameRms>=floor;
        inputStats.probeRecentWindow.push({suspect,rms:frameRms});
        if(inputStats.probeRecentWindow.length>PROBE_SUSPECT_WINDOW)inputStats.probeRecentWindow.shift();
        const hits=inputStats.probeRecentWindow.filter(entry=>entry.suspect);
        if(hits.length>=PROBE_SUSPECT_MIN){
          const preArmFrames=inputStats.armSpeechFrames || 0;
          const suspectFrames=inputStats.probeRecentWindow.length+preArmFrames;
          const baselineRms=hits.reduce((sum,entry)=>sum+entry.rms,0)/hits.length;
          const muteCompletedAt=(context?.currentTime || meta.capturedAt)+PROBE_SETTLE_RAMP;
          const pausedOffset=pausePlaybackForProbe();
          probe={state:'settle',suspectFrames,window:0,bufferedFrames:0,validFrames:0,
            baselineRms,muteCompletedAt,paused:Boolean(playbackState),pausedOffset};
          inputStats.probeRecentWindow.length=0;inputStats.armSpeechFrames=0;inputStats.armSpeechGap=0;inputStats.probeMutes++;
          inputLog?.('input.probe_mute',{...deviceFacts(),...summary(),...probeFacts(),
            muted_gain:0,settle_ms:Math.round(PROBE_SETTLE_SECONDS*1000),paused_offset_ms:Math.round(pausedOffset*1000)});
        }
        const chunks=segments.feed(audio,0,{freezeNoiseForFrame:true,allowSlowUpdate});
        if(chunks)finish(chunks);
        return;
      }
      if(probe.state==='settle'){
        // Always buffer into preRoll so the opening syllable is preserved.
        segments.feed(audio,0,{freezeNoiseForFrame:true});
        probe.bufferedFrames++;
        // Ignore acoustic frames captured before the 220ms physical settle
        // window elapses (old speakerphone echo still in flight).
        if(meta.capturedAt<probe.muteCompletedAt+PROBE_SETTLE_SECONDS)return;
        probe.window++;
        // Speaker is physically silent after settle: sustained VAD + dynamic
        // noise floor is the primary confirmation gate (no hard ratio veto
        // against pre-mute speakerphone echo energy).
        if(probability>=PROBE_VALID_PROBABILITY && frameRms>=floor){
          probe.validFrames++;
        }
        const remaining=PROBE_VERIFY_FRAMES-probe.window;
        if(probe.validFrames>=PROBE_CONFIRM_FRAMES){
          const keepFrames=PROBE_RETAIN_FRAMES+probe.suspectFrames+probe.bufferedFrames;
          probe.state='confirmed';
          inputLog?.('input.probe_mute_confirmed',{...deviceFacts(),...summary(),...probeFacts()});
          segments.confirmFromPreRoll(keepFrames);
        }else if(probe.validFrames+remaining<PROBE_CONFIRM_FRAMES || probe.window>=PROBE_VERIFY_FRAMES){
          recordFalseProbe();
        }
        return;
      }
    }
    const chunks=segments.feed(audio,admittedProbability,{freezeNoiseForFrame:suppressForBarge});
    if(chunks)finish(chunks);
  },onError:(error,mine)=>{
    if((mine!==undefined && mine!==token) || !finishCallback)return;
    inputLog?.('input.detector_failed',{...deviceFacts(),...summary(),...callErrorFacts(error)});
    const callback=finishCallback,captureId=token;stopMic('detector_failed');callback(null,error,captureId);
  },captureDiagnostic:()=>diagnostics.capture()});
  const stopActiveMic = (reason='controller_stop',{retainDevice=false}={}) => {
    if(activeAudioLease || finishCallback)inputLog?.('input.stopped',{reason,...deviceFacts(),...summary()});
    clearInterval(inputTimer);inputTimer=null;
    token++; node?.disconnect(); input?.disconnect(); node = input = null;
    if(probe && probe.state==='settle'){
      const pausedOffset=Number.isFinite(probe.pausedOffset)?probe.pausedOffset:0;
      const wasPaused=Boolean(probe.paused);
      probe=null;
      if(wasPaused && playbackState)resumeMutedPlayback(pausedOffset);
      else if(playbackGain)setPlaybackGain(1,PROBE_RESUME_RAMP);
    }
    frameMetaQueue=[];probe=null;turnArmStartedAt=null;
    const lease=activeAudioLease;activeAudioLease=null;
    const captured=lease?.stream;
    captured?.getAudioTracks().forEach(t=>{t.onended=t.onmute=t.onunmute=null;});
    if(retainDevice && lease?.live()){
      if(audioPrime){audioDeviceEpoch++;audioPrime=null;}
      if(primedAudioLease && primedAudioLease!==lease)primedAudioLease.release();
      primedAudioLease=lease;audioPrime=null;
    }else lease?.release();
    detector.stop();finishCallback=null;speechStartCallback=null;segments=null;inputStats=null;inputLog=null;onLevel(0);
  };
  const stopPrimedAudio = (reason='controller_stop') => {
    audioDeviceEpoch++;
    const held=primedAudioLease;primedAudioLease=null;audioPrime=null;
    if(held)diagnostics.capture()('input.primed_stopped',{reason,...deviceFacts()});
    held?.release();
  };
  const stopMic = (reason='controller_stop') => {
    stopActiveMic(reason);stopPrimedAudio(reason);
  };
  const stopPlayback = (reason='controller_stop',{preserveEchoTail=false}={}) => {
    playbackToken++;
    if(!preserveEchoTail)playbackEchoGuard.stop();
    if(playback || playbackState){
      diagnostics.capture()('playback.stopped',{reason,...deviceFacts()});
      lastPlaybackEndedAt=context?.currentTime || 0;
    }
    if(reason!=='completed' && reason!=='playback_replace')turnArmStartedAt=null;
    const resolvePending=playbackState?.resolveDone;
    playbackState=null;
    if(playback){const ended=playback.onended;playback.onended=null;try{playback.stop();}catch{}playback.disconnect();playback=null;ended?.();}
    resolvePending?.();
    clearPlaybackGain();
    resetProbe();
  };
  const stopCamera = (reason='controller_stop') => { if(camera)diagnostics.capture()('camera.stopped',{reason,...deviceFacts()});cameraToken++;cameraOpen=null;camera?.getTracks().forEach(t => t.stop()); camera=null; cameraFacing='user'; if(cameraVideo){cameraVideo.pause();cameraVideo.srcObject=null;cameraVideo=null;} onCamera(null); };
  const prepare = () => {
    const log=diagnostics.capture();
    const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContext) throw new Error('call_audio_unsupported');
    if (!context || context.state === 'closed') {
      context = new AudioContext();workletReady=null;
      const observed=context;
      observed.addEventListener?.('statechange',()=>{
        if(context===observed)diagnostics.capture()('audio_context.state_changed',deviceFacts());
      });
    }
    void context.resume().catch(error=>log('audio_context.resume_failed',callErrorFacts(error)));
    // Warm the retained local detector on the initiating click. It is reused
    // across turns and never falls back to amplitude-only admission.
    void detector.prepare().catch(()=>{});
  };
  const ensurePrimedAudio = () => {
    if(primedAudioLease?.live())return Promise.resolve(primedAudioLease);
    if(primedAudioLease){primedAudioLease.release();primedAudioLease=null;}
    if(audioPrime)return audioPrime;
    const mine=audioDeviceEpoch,log=diagnostics.capture(),started=callNow();
    log('input.prime_started',deviceFacts());
    const pending=(async()=>{
      const captured=await navigator.mediaDevices.getUserMedia({audio:audioConstraints,video:false});
      const lease=createAudioLease(captured,++audioLeaseSequence);
      if(mine!==audioDeviceEpoch){
        lease.release();
        throw Object.assign(Error('call_input_cancelled'),{name:'AbortError'});
      }
      primedAudioLease=lease;
      const track=captured.getAudioTracks()[0],settings=track?.getSettings?.() || {};
      log('input.device_primed',{duration_ms:callDuration(started),...deviceFacts(),
        sample_rate_hz:settings.sampleRate,channel_count:settings.channelCount,
        echo_cancellation:settings.echoCancellation,noise_suppression:settings.noiseSuppression,
        auto_gain_control:settings.autoGainControl});
      return lease;
    })();
    audioPrime=pending;
    void pending.catch(error=>{
      if(mine===audioDeviceEpoch)log('input.prime_failed',{duration_ms:callDuration(started),...deviceFacts(),...callErrorFacts(error)});
    });
    return pending;
  };
  const claimPrimedAudio = async () => {
    const pending=ensurePrimedAudio();
    try{
      const lease=await pending;
      if(primedAudioLease===lease)primedAudioLease=null;
      if(audioPrime===pending)audioPrime=null;
      if(!lease.live()){
        lease.release();
        throw Object.assign(Error('call_input_cancelled'),{name:'AbortError'});
      }
      lease.stream.getAudioTracks().forEach(t=>{t.enabled=true;});
      return lease;
    }catch(error){
      if(audioPrime===pending)audioPrime=null;
      throw error;
    }
  };
  const openCamera = enabled => {
    if(!enabled){stopCamera('camera_disabled');return Promise.resolve(null);}
    const live=camera?.getVideoTracks?.().some(t=>t.readyState!=='ended');
    if(live && cameraVideo)return Promise.resolve(camera);
    if(cameraOpen?.epoch===cameraToken)return cameraOpen.promise;
    const log=diagnostics.capture(),started=callNow();
    log('camera.open_started',{camera_enabled_state:'on',...deviceFacts()});
    stopCamera('camera_replace');
    const mine=cameraToken;
    const operation={epoch:mine,promise:null};
    operation.promise=(async()=>{
      try{
        const captured=await navigator.mediaDevices.getUserMedia({video:videoConstraints,audio:false});
        if(mine!==cameraToken){
          captured.getTracks().forEach(t=>t.stop());
          log('camera.open_cancelled',{reason:'camera_replaced',duration_ms:callDuration(started)});
          return null;
        }
        camera=captured;
        cameraFacing=liveVideoTrack(camera)?.getSettings?.().facingMode || 'user';
        camera.getVideoTracks?.().forEach(track=>{
          for(const type of ['ended','mute','unmute'])track.addEventListener?.(type,()=>{
            if(mine===cameraToken)log(`camera.track_${type}`,{track_type:'video',track_state:track.readyState,...deviceFacts()});
          });
        });
        cameraVideo=document.createElement('video');cameraVideo.srcObject=camera;cameraVideo.muted=true;cameraVideo.playsInline=true;
        try{await cameraVideo.play();}
        catch(error){if(mine===cameraToken)stopCamera('camera_preview_failed');throw error;}
        if(mine!==cameraToken){
          log('camera.open_cancelled',{reason:'preview_replaced',duration_ms:callDuration(started)});
          return null;
        }
        log('camera.ready',{duration_ms:callDuration(started),...deviceFacts()});
        onCamera(camera);
        return camera;
      }catch(error){
        if(mine!==cameraToken){
          log('camera.open_cancelled',{reason:'camera_replaced',duration_ms:callDuration(started)});
          return null;
        }
        log('camera.open_failed',{duration_ms:callDuration(started),...deviceFacts(),...callErrorFacts(error)});
        throw error;
      }
    })().finally(()=>{if(cameraOpen===operation)cameraOpen=null;});
    cameraOpen=operation;
    return operation.promise;
  };
  const switchCamera = async () => {
    const oldCamera=camera,oldVideo=cameraVideo,oldTrack=liveVideoTrack(oldCamera);
    if(!oldTrack || !oldVideo)throw Object.assign(Error('call_camera_unavailable'),{cameraLost:true});
    const settings=oldTrack.getSettings?.() || {};
    const devices=await videoInputs();
    const ids=[...new Set(devices.map(device=>device.deviceId).filter(Boolean))];
    const reportedFacing=settings.facingMode;
    const currentFacing=reportedFacing || cameraFacing;
    let constraints=null,targetKind='',expectedFacing='';
    if(ids.length>1){
      const index=Math.max(0,ids.indexOf(settings.deviceId));
      const next=ids[(index+1)%ids.length];
      constraints={width:{ideal:1024},deviceId:{exact:next}};targetKind='device';
      // Infer front/back only when the browser explicitly reports facing mode;
      // two desktop webcams are not necessarily opposing cameras.
      if(ids.length===2 && ['user','environment'].includes(reportedFacing))
        expectedFacing=currentFacing==='user'?'environment':'user';
    }else if(devices.length>1 && ['user','environment'].includes(currentFacing)){
      expectedFacing=currentFacing==='user'?'environment':'user';
      constraints={width:{ideal:1024},facingMode:{exact:expectedFacing}};targetKind='facing';
    }
    if(!constraints)return {changed:false,...await cameraInfo()};
    const log=diagnostics.capture(),started=callNow(),mine=++cameraToken;
    cameraOpen=null;
    log('camera.switch_started',{camera_switch_target:targetKind,camera_device_count:devices.length,
      camera_facing_state:currentFacing || 'unknown',...deviceFacts()});
    const acquire=()=>navigator.mediaDevices.getUserMedia({video:constraints,audio:false});
    let captured,released=false;
    try{captured=await acquire();}
    catch(error){
      if(mine!==cameraToken){error.cameraLost=!liveVideoTrack(oldCamera);throw error;}
      if(!['NotReadableError','AbortError'].includes(error?.name)){
        error.cameraLost=!liveVideoTrack(oldCamera);
        log('camera.switch_failed',{duration_ms:callDuration(started),camera_released:error.cameraLost,...callErrorFacts(error)});
        throw error;
      }
      oldCamera.getTracks().forEach(track=>track.stop());
      oldVideo.pause();oldVideo.srcObject=null;
      if(camera===oldCamera){camera=null;cameraVideo=null;onCamera(null);}
      released=true;
      try{captured=await acquire();}
      catch(retryError){
        retryError.cameraLost=true;
        log('camera.switch_failed',{duration_ms:callDuration(started),camera_released:true,...callErrorFacts(retryError)});
        throw retryError;
      }
    }
    if(mine!==cameraToken){
      captured.getTracks().forEach(track=>track.stop());
      throw Object.assign(Error('call_camera_cancelled'),{name:'AbortError',cameraLost:!liveVideoTrack(oldCamera)});
    }
    const nextVideo=document.createElement('video');nextVideo.srcObject=captured;nextVideo.muted=true;nextVideo.playsInline=true;
    try{await nextVideo.play();}
    catch(error){
      captured.getTracks().forEach(track=>track.stop());
      error.cameraLost=released || !liveVideoTrack(oldCamera);
      log('camera.switch_failed',{duration_ms:callDuration(started),camera_released:error.cameraLost,...callErrorFacts(error)});
      throw error;
    }
    if(mine!==cameraToken){
      nextVideo.pause();nextVideo.srcObject=null;captured.getTracks().forEach(track=>track.stop());
      throw Object.assign(Error('call_camera_cancelled'),{name:'AbortError',cameraLost:!liveVideoTrack(oldCamera)});
    }
    camera=captured;cameraVideo=nextVideo;
    cameraFacing=liveVideoTrack(camera)?.getSettings?.().facingMode || expectedFacing || currentFacing || 'user';
    camera.getVideoTracks?.().forEach(track=>{
      for(const type of ['ended','mute','unmute'])track.addEventListener?.(type,()=>{
        if(mine===cameraToken)log(`camera.track_${type}`,{track_type:'video',track_state:track.readyState,...deviceFacts()});
      });
    });
    if(!released){oldCamera.getTracks().forEach(track=>track.stop());oldVideo.pause();oldVideo.srcObject=null;}
    onCamera(camera);
    const info=await cameraInfo();
    log('camera.switch_ready',{duration_ms:callDuration(started),camera_device_count:info.deviceCount,
      camera_facing_state:info.facingMode || 'unknown',...deviceFacts()});
    return {changed:true,...info};
  };
  const prime = ({camera:withCamera=false}={}) => ({
    audio:ensurePrimedAudio().then(lease=>({ok:true,stream:lease.stream}),error=>({ok:false,error})),
    camera:withCamera
      ?openCamera(true).then(stream=>stream?{ok:true,stream}:{ok:false,error:Object.assign(Error('call_camera_cancelled'),{name:'AbortError'})},
        error=>({ok:false,error}))
      :Promise.resolve({ok:false,skipped:true}),
  });
  const finish = captured => {
    if (!finishCallback || stopping) return;
    stopping=true;
    const callback=finishCallback;
    const chunks=captured || segments?.finish();
    const data=chunks?encodeWav(chunks,16000):null;
    const captureId=token;
    inputLog?.('input.segment_completed',{...summary(),...deviceFacts(),
      reason:captured?'silence_or_duration_limit':'manual_finish',
      audio_duration_ms:chunks?Math.round(chunks.reduce((n,c)=>n+c.length,0)/16):0,
      wav_bytes:data?Math.floor(data.length*3/4):0,input_active:Boolean(data)});
    stopMic('segment_complete');
    // Reacquire while cloud work runs, so playback monitoring starts without
    // a device-open gap. close()/hangup still fences the pending acquisition.
    void ensurePrimedAudio().catch(()=>{});
    stopping=false;
    callback(data,null,captureId);
  };
  return {
    prepare, prime, stopMic, stopPlayback, stopCamera,
    pauseMic(reason='controller_pause') { stopActiveMic(reason,{retainDevice:true}); },
    stopBargeIn(reason='barge_in_monitor_stopped') { stopActiveMic(reason,{retainDevice:true}); },
    // Compatibility with the paired Call controller. Cloud STT outcomes do
    // not train or override the local acoustic gate.
    confirmInput() {},
    async listen(callback,onReady=()=>{},options={}) {
      const mode=options.mode==='barge_in'?'barge_in':'listen';
      stopActiveMic(`${mode}_replace`,{retainDevice:true});
      if(!options.preservePlayback)stopPlayback('listen_started',{preserveEchoTail:!playback});
      const mine=token;
      const log=diagnostics.capture(),started=callNow();inputLog=log;
      speechStartCallback=typeof options.onSpeechStart==='function'?options.onSpeechStart:null;
      log('input.open_started',{...deviceFacts(),input_mode:mode});
      try {
        prepare();
        const deviceStart=callNow();
        const lease = await claimPrimedAudio();
        if (mine !== token) { lease.release();log('input.open_cancelled',{reason:'capture_replaced',duration_ms:callDuration(started)}); return; }
        activeAudioLease=lease;
        const captured=lease.stream;
        const track=captured.getAudioTracks()[0],settings=track?.getSettings?.() || {};
        log('input.device_ready',{duration_ms:callDuration(deviceStart),...deviceFacts(),
          sample_rate_hz:settings.sampleRate,channel_count:settings.channelCount,
          echo_cancellation:settings.echoCancellation,noise_suppression:settings.noiseSuppression,auto_gain_control:settings.autoGainControl});
        if (!context.audioWorklet) throw new Error('call_audio_unsupported');
        const processingStart=callNow();
        workletReady ||= context.audioWorklet.addModule(new URL('./pcmWorklet.js', import.meta.url));
        await Promise.all([workletReady,detector.prepare()]);
        if (mine !== token) {log('input.open_cancelled',{reason:'processing_replaced',duration_ms:callDuration(started)});return;}
        input=context.createMediaStreamSource(captured);
        node=new AudioWorkletNode(context, 'hashi-call-pcm');
        input.connect(node); node.connect(context.destination); // Processor emits silence.
        inputStats={frames:0,samples:0,square:0,peak:0,frameRmsPeak:0,clipped:0,frameRms:0,
          speechFrames:0,classified:0,min:1,max:0,sum:0,inferenceMax:0,roundtripMax:0,
          echoFrames:0,echoSuppressedFrames:0,echoCorrelationMax:0,echoDelayMs:null,
          bargeGuardSuppressedFrames:0,bargeGuardUnknownFrames:0,
          falseProbes:0,probeRecentWindow:[],probeMutes:0,armSpeechFrames:0,armSpeechGap:0,falseProbeTimes:[],
          probeCooldownUntil:0,
          mode,bargeInConfirmed:false,started:callNow(),lastFrame:callNow(),session:lease.id};
        segments=createSpeechSegments({
          initialNoise:noiseBaseline,
          // Frozen while playback runs; adaptive tracking resumes between turns
          // and slowly during quiet playback pauses.
          freezeNoise:mode==='barge_in',
          onNoise:value=>{noiseBaseline=value;},
          preRollFrames:mode==='barge_in'?96:8,
          onsetFrames:mode==='barge_in'?8:3,
          startProbability:mode==='barge_in'?.72:.5,
          continueProbability:mode==='barge_in'?.45:.35,
          minimumSpeechRms:mode==='barge_in'?.0015:.0005,
          noiseMultiplier:mode==='barge_in'?2:1.25,
          onSpeechStart:()=>{
            if(mode!=='barge_in' || mine!==token || !speechStartCallback)return;
            inputStats.bargeInConfirmed=true;
            resetProbe();
            log('input.barge_in_confirmed',{...deviceFacts(),...summary(),...probeFacts(),noise_baseline_ratio:noiseBaseline});
            const notify=speechStartCallback;speechStartCallback=null;notify();
          },
        });finishCallback=callback;detector.start(mine);
        node.onprocessorerror=()=>{
          if(mine!==token)return;
          log('input.processor_failed',{reason:'audio_worklet_processor_error',...deviceFacts(),...summary()});
          stopMic('processor_failed');callback(null,new Error('call_input_unavailable'));
        };
        node.port.onmessageerror=()=>{if(mine===token)log('input.message_failed',{reason:'pcm_message_deserialization_failed',...deviceFacts(),...summary()});};
        node.port.onmessage = ({ data }) => {
          if (mine !== token) return;
          let square=0; for (const v of data) {square += v*v;inputStats.peak=Math.max(inputStats.peak,Math.abs(v));if(Math.abs(v)>=.99)inputStats.clipped++;}
          const frameRms=Math.sqrt(square/data.length);
          inputStats.frames++;inputStats.samples+=data.length;inputStats.square+=square;inputStats.lastFrame=callNow();
          inputStats.frameRms=frameRms;
          inputStats.frameRmsPeak=Math.max(inputStats.frameRmsPeak,frameRms);
          if(inputStats.frames===1)log('input.pcm_started',{duration_ms:callDuration(started),...deviceFacts()});
          onLevel(frameRms);
          // Classify against the reference and capture frame timing/RMS/playback
          // generation at capture time so async detector callbacks never evaluate
          // against stale state.
          const capturedAt=context.currentTime;
          const classification=playbackEchoGuard.classify(data,capturedAt);
          frameMetaQueue.push({echo:classification,frameRms,capturedAt,playbackToken});
          detector.process(data,mine);
        };
        const trackFacts=t=>({track_type:t.kind || 'audio',track_state:t.readyState || 'unknown',
          input_active:t.enabled!==false,track_muted_state:t.muted?'muted':'unmuted'});
        captured.getAudioTracks().forEach(t=>{
          t.onended=()=>{if(mine===token){log('input.track_ended',{reason:'unexpected_track_end',...trackFacts(t),...deviceFacts(),...summary()});stopMic('unexpected_track_end');callback(null);}};
          t.onmute=()=>{if(mine===token)log('input.track_muted',{...trackFacts(t),...deviceFacts()});};
          t.onunmute=()=>{if(mine===token)log('input.track_unmuted',{...trackFacts(t),...deviceFacts()});};
        });
        inputTimer=setInterval(()=>{if(mine===token)log('input.summary',{...summary(),...deviceFacts(),
          input_state:callDuration(inputStats.lastFrame)>=5000?'stalled':'streaming'});},5000);
        inputTimer.unref?.();
        log('input.ready',{duration_ms:callDuration(started),processing_ms:callDuration(processingStart),...deviceFacts()});
        onReady();
      } catch(error) { log('input.open_failed',{duration_ms:callDuration(started),...deviceFacts(),...callErrorFacts(error)});if (mine===token) stopMic('open_failed'); throw error; }
    },
    monitorBargeIn({onStart=()=>{},onSegment=()=>{}}={},onReady=()=>{}) {
      return this.listen(onSegment,onReady,{mode:'barge_in',preservePlayback:true,onSpeechStart:onStart});
    },
    finish,
    camera:openCamera, cameraInfo, switchCamera,
    async capture() {
      if (!camera || !cameraVideo) return null;
      // Draw synchronously at the turn boundary. No deferred video load after STT.
      const video=cameraVideo;
      if(!video.videoWidth)throw new Error('call_camera_not_ready');
      const scale=Math.min(1, 1024/Math.max(video.videoWidth,video.videoHeight));
      const canvas=document.createElement('canvas'); canvas.width=Math.round(video.videoWidth*scale); canvas.height=Math.round(video.videoHeight*scale);
      canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
      let value=canvas.toDataURL('image/jpeg',0.8).split(',')[1];
      if (value.length > 699052) value=canvas.toDataURL('image/jpeg',0.55).split(',')[1];
      if (value.length > 699052) throw new Error('call_image_too_large');
      return { image_b64:value, captured_at:new Date().toISOString() };
    },
    async play(asset,onStarted=()=>{},{turnFirstChunk=false,continuous=false}={}) {
      const log=diagnostics.capture(),started=callNow();
      stopPlayback('playback_replace');
      const mine=playbackToken;
      log('playback.prepare_started',deviceFacts());
      try {
      if (!CALL_PLAYBACK_MEDIA_TYPES.has(normalizedMediaType(asset.media_type)) || typeof asset.content_b64 !== 'string' || asset.content_b64.length > 5592408) throw new Error('call_audio_invalid');
      const bytes=Uint8Array.from(atob(asset.content_b64), c=>c.charCodeAt(0));
      if(!context || context.state!=='running')throw new Error('call_playback_blocked');
      const decoded=await context.decodeAudioData(bytes.buffer);
      if(mine!==playbackToken)return;
      if(context.state!=='running' || !decoded.duration)throw new Error('call_playback_blocked');
      const echoReference=audioBufferToMono16k(decoded);
      const source=context.createBufferSource();source.buffer=decoded;
      // Route playback through a gain node so probe mute can silence the
      // output instead of stopping it. Older contexts without createGain keep
      // the direct connection.
      if(typeof context.createGain==='function'){
        playbackGain=context.createGain();playbackGain.gain.value=1;
        source.connect(playbackGain);playbackGain.connect(context.destination);
      }else source.connect(context.destination);
      let resolveDone;
      const done=new Promise(resolve=>{resolveDone=resolve;});
      source.onended=()=>{if(playback===source)resolveDone();};
      playback=source;
      try {
        playbackStartTime=context.currentTime;
        if(turnFirstChunk)turnArmStartedAt=playbackStartTime;
        const isContinuous=Boolean(continuous) && lastPlaybackEndedAt!==null && (playbackStartTime-lastPlaybackEndedAt)<.25;
        const chunkArmUntil=playbackStartTime+(isContinuous?PROBE_ARM_CONTINUOUS_SECONDS:PROBE_ARM_GAP_SECONDS);
        const turnArmUntil=turnArmStartedAt!==null?turnArmStartedAt+PROBE_ARM_FIRST_CHUNK_SECONDS:0;
        playbackArmUntil=Math.max(turnArmUntil,chunkArmUntil);
        playbackState={decoded,echoReference,baseOffset:0,startedAt:playbackStartTime,resolveDone};
        playbackEchoGuard.start(echoReference,playbackStartTime);
        source.start();
        log('playback.started',{duration_ms:callDuration(started),audio_duration_ms:Math.round(decoded.duration*1000),
          arm_delay_ms:Math.round(Math.max(0,playbackArmUntil-playbackStartTime)*1000),...deviceFacts()});
        onStarted();await done;
      }
      finally {if(mine===playbackToken){log('playback.completed',{duration_ms:callDuration(started)});stopPlayback('completed',{preserveEchoTail:true});}}
      }catch(error){log('playback.failed',{duration_ms:callDuration(started),...deviceFacts(),...callErrorFacts(error)});throw error;}
    },
    close() { diagnostics.capture()('media.closed',deviceFacts());stopMic('media_close'); stopPlayback('media_close'); stopCamera('media_close');detector.close();void context?.close();context=null;segments=null; },
  };
}
