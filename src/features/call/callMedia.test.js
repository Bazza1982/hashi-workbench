import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallMedia } from './callMedia.js';

const deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return{promise,resolve,reject};};
const videoStream=(deviceId,facingMode='')=>{
  const track={kind:'video',readyState:'live',enabled:true,muted:false,stopped:false,
    stop(){this.stopped=true;this.readyState='ended';},addEventListener(){},
    getSettings(){return{deviceId,...(facingMode?{facingMode}:{})};}};
  return {track,stream:{getTracks:()=>[track],getVideoTracks:()=>[track]}};
};
function patternedAudio(length, seed = 1) {
  const values = new Float32Array(length);
  let state = seed >>> 0;
  for(let i=0;i<length;i++){
    state=(Math.imul(state,1_664_525)+1_013_904_223)>>>0;
    values[i]=((state/0x1_0000_0000)*2-1)*.08;
  }
  return values;
}
function ambiguousPlaybackFrame(reference,start,seed) {
  const frame=new Float32Array(512),independent=patternedAudio(frame.length,seed);
  let referenceMean=0,independentMean=0;
  for(let i=0;i<frame.length;i++){referenceMean+=reference[start+i] || 0;independentMean+=independent[i];}
  referenceMean/=frame.length;independentMean/=frame.length;
  let dot=0,referenceEnergy=0;
  for(let i=0;i<frame.length;i++){
    const known=(reference[start+i] || 0)-referenceMean;
    dot+=(independent[i]-independentMean)*known;referenceEnergy+=known*known;
  }
  const projection=dot/referenceEnergy;let residualEnergy=0;
  for(let i=0;i<frame.length;i++){
    const known=(reference[start+i] || 0)-referenceMean;
    const residual=independent[i]-independentMean-projection*known;
    frame[i]=residual;residualEnergy+=residual*residual;
  }
  const scale=Math.sqrt(referenceEnergy/residualEnergy);
  for(let i=0;i<frame.length;i++)frame[i]=(reference[start+i] || 0)-referenceMean+frame[i]*scale;
  return frame;
}
function captureRig(t, { detectorPrepareError, workletError, cameraError, cameraRequest, audioRequest, cameraDevices=[], onCamera,
  playbackSamples=patternedAudio(64_000,17) } = {}) {
  let node, playbackSource, playbackGain, tick=0, detectorFrame, detectorError, detectorToken, detectorInstance;
  const observations=[];
  const mediaRequests=[];
  const tracks=[];
  const createAudioStream=()=>{
    const track={kind:'audio',readyState:'live',enabled:true,muted:false,stopped:false,stopCount:0,
      stop(){this.stopCount++;this.stopped=true;this.readyState='ended';}};
    tracks.push(track);
    return {getTracks:()=>[track],getAudioTracks:()=>[track]};
  };
  const videoTracks=[{kind:'video',readyState:'live',enabled:true,muted:false,stopped:false,stop(){this.stopped=true;this.readyState='ended';},addEventListener(){}}];
  class Context {
    sampleRate=16000; state='running'; destination={};
    audioWorklet={async addModule(){if(workletError)throw workletError;}};
    get currentTime(){return tick/1000;}
    resume(){return Promise.resolve();}
    createMediaStreamSource(){return {connect(){},disconnect(){}};}
    async decodeAudioData(){return {
      sampleRate:16000,length:playbackSamples.length,numberOfChannels:1,
      duration:playbackSamples.length/16000,
      getChannelData(){return playbackSamples;},
    };}
    createBufferSource(){
      playbackSource={buffer:null,onended:null,connect(){},disconnect(){},start(){},stop(){}};
      return playbackSource;
    }
    createGain(){
      playbackGain={connect(){},disconnect(){},gain:{value:1,
        cancelScheduledValues(){},setValueAtTime(v){this.value=v;},
        linearRampToValueAtTime(v){this.value=v;}}};
      return playbackGain;
    }
    close(){this.state='closed';}
  }
  class Node {
    port={onmessage:null};
    constructor(){node=this;}
    connect(){} disconnect(){}
  }
  for(const [key,value] of Object.entries({AudioContext:Context,AudioWorkletNode:Node,
    navigator:{mediaDevices:{async getUserMedia(constraints){
      mediaRequests.push(constraints);
      if(constraints.video){
        if(cameraError)throw cameraError;
        if(cameraRequest)return cameraRequest(constraints);
        return {getTracks:()=>videoTracks,getVideoTracks:()=>videoTracks};
      }
      const captured=createAudioStream();
      return audioRequest?audioRequest(captured,constraints,tracks.length-1):captured;
    },async enumerateDevices(){return cameraDevices;}}},
    document:{createElement:()=>({srcObject:null,muted:false,playsInline:false,async play(){},pause(){}})},
    performance:{now:()=>tick}})) {
    const prior=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>prior?Object.defineProperty(globalThis,key,prior):delete globalThis[key]);
  }
  const turns=[];
  const speechDetectorFactory=({onFrame,onError})=>{
    detectorFrame=onFrame;detectorError=onError;
    detectorInstance={
      probability:.95,
      async prepare(){if(detectorPrepareError)throw detectorPrepareError;},
      start(value){detectorToken=value;},
      process(audio,value){detectorFrame({audio,probability:this.probability,token:value,inference_ms:1,roundtrip_ms:2});},
      stop(){detectorToken=null;},close(){detectorToken=null;},
    };
    return detectorInstance;
  };
  const media=createCallMedia({speechDetectorFactory,onCamera,diagnostics:{capture:()=> (event,detail)=>observations.push({event,...detail})}});
  t.after(()=>media.close());
  const emitFrames=(count,factory,probability)=>{
    detectorInstance.probability=probability;
    for(let i=0;i<count;i++){
      tick+=32;
      node?.port.onmessage?.({data:factory({index:i,tick,timeSeconds:tick/1000})});
    }
  };
  return {media,turns,tracks,videoTracks,mediaRequests,observations,get detectorToken(){return detectorToken;},get node(){return node;},
    get playbackGain(){return playbackGain;},
    listen:()=>media.listen((audio,error,captureId)=>turns.push({audio,error,captureId})),
    failDetector(error=Error('call_input_unavailable')){detectorError(error,detectorToken);},
    feed(count,amplitude,probability=.95){emitFrames(count,()=>new Float32Array(512).fill(amplitude),probability);},
    feedFrames(count,factory,probability=.95){emitFrames(count,factory,probability);},
    startPlayback(options){
      let notifyStarted;
      const started=new Promise(resolve=>{notifyStarted=resolve;});
      const done=media.play({media_type:'audio/wav',content_b64:btoa('test')},notifyStarted,options);
      return {started,done};
    },
  };
}

test('local speech probability admits a spoken turn and retains its audio',async t=>{
  const r=captureRig(t);await r.listen();
  r.feed(4,.06,.95);r.feed(25,0,.01);
  assert.equal(r.turns.length,1);
  const wav=Buffer.from(r.turns[0].audio,'base64');
  assert.ok(wav.length>44);
  assert.equal(r.tracks[0].stopped,true);
});

test('silence stays local and does not end listening',async t=>{
  const r=captureRig(t);await r.listen();r.feed(500,0,.01);
  assert.deepEqual(r.turns,[]);assert.equal(r.tracks[0].stopped,false);
});

test('sub-millipercent steady microphone noise stays local on the first capture',async t=>{
  const r=captureRig(t);await r.listen();r.feed(120,.0008,.01);
  assert.deepEqual(r.turns,[]);assert.equal(r.tracks[0].stopped,false);
});

test('isolated microphone spikes do not become cloud turns',async t=>{
  const r=captureRig(t);await r.listen();
  r.feed(40,.0008,.01);r.feed(1,.015,.01);r.feed(40,.0008,.01);
  assert.deepEqual(r.turns,[]);assert.equal(r.tracks[0].stopped,false);
});

test('loud non-speech remains local instead of becoming a cloud turn',async t=>{
  const r=captureRig(t);await r.listen();
  r.feed(40,.001,.01);r.feed(60,.03,.01);r.feed(40,.001,.01);
  assert.deepEqual(r.turns,[]);assert.equal(r.tracks[0].stopped,false);
});

test('a quiet short utterance keeps its opening and ends after the existing 800 ms silence',async t=>{
  const r=captureRig(t);await r.listen();
  r.feed(8,.0001,0.01);r.feed(4,.003,.95);r.feed(24,0,0.01);
  assert.equal(r.turns.length,0);
  r.feed(1,0,0.01);
  assert.equal(r.turns.length,1);
  const wav=Buffer.from(r.turns[0].audio,'base64');
  assert.equal(wav.readUInt32LE(24),16000);
  const samples=new Int16Array(wav.buffer,wav.byteOffset+44,(wav.length-44)/2);
  assert.ok(samples.some(x=>x>=90),'quiet first syllable missing');
  assert.equal(r.tracks[0].stopped,true);
});

test('unavailable PCM capture closes the microphone without sending partial audio',async t=>{
  const r=captureRig(t,{workletError:Error('call_input_unavailable')});
  await assert.rejects(r.listen(),/call_input_unavailable/);
  assert.equal(r.tracks[0].stopped,true);
  assert.deepEqual(r.turns,[]);
});

test('unavailable local speech detector fails closed instead of degrading to amplitude-only capture',async t=>{
  const r=captureRig(t,{detectorPrepareError:Error('call_input_unavailable')});
  await assert.rejects(r.listen(),/call_input_unavailable/);
  assert.equal(r.tracks[0].stopped,true);
  assert.deepEqual(r.turns,[]);
});

test('each microphone acquisition owns a fresh track and releases every track exactly once',async t=>{
  const r=captureRig(t);
  await r.listen();
  const first=r.tracks[0];
  r.media.stopMic('test_first_capture_complete');
  r.media.stopMic('test_duplicate_stop');
  assert.equal(first.stopCount,1);

  await r.listen();
  const second=r.tracks[1];
  assert.notEqual(second,first);
  assert.equal(second.stopped,false);
  r.media.close();
  r.media.close();
  assert.equal(first.stopCount,1);
  assert.equal(second.stopCount,1);
});

test('pausing microphone processing retains one authorised device lease for the next turn',async t=>{
  const r=captureRig(t);
  await r.listen();
  const track=r.tracks[0];

  r.media.pauseMic('external_output');
  assert.equal(r.detectorToken,null,'paused input must not keep local speech detection active');
  assert.equal(track.stopCount,0,'pausing must retain the authorised device lease');
  r.feed(30,.06,.95);
  assert.deepEqual(r.turns,[],'paused input must not submit microphone frames');

  await r.listen();
  assert.equal(r.tracks.length,1,'the next turn must reuse the retained device lease');
  assert.equal(r.mediaRequests.filter(x=>x.audio && x.video===false).length,1);
  r.media.stopMic('call_ended');
  assert.equal(track.stopCount,1,'full stop still releases the retained device exactly once');
});

test('a late microphone acquisition releases only its own track after a replacement starts',async t=>{
  const first=deferred(),second=deferred();
  const requests=[];
  const r=captureRig(t,{audioRequest:(stream,_constraints,index)=>{
    const request=index===0?first:second;
    requests.push({request,stream});
    return request.promise;
  }});
  const staleResult=r.listen().then(()=>null,error=>error);
  await new Promise(resolve=>setImmediate(resolve));
  r.media.stopMic('test_replace_pending_capture');
  const current=r.listen();
  await new Promise(resolve=>setImmediate(resolve));

  second.resolve(requests[1].stream);
  await current;
  first.resolve(requests[0].stream);
  const staleError=await staleResult;
  assert.equal(staleError?.name,'AbortError');
  assert.equal(r.tracks[0].stopCount,1);
  assert.equal(r.tracks[1].stopCount,0);

  r.media.close();
  r.media.close();
  assert.equal(r.tracks[0].stopCount,1);
  assert.equal(r.tracks[1].stopCount,1);
});

test('barge-in to listening mode transfers one microphone lease and closes it once',async t=>{
  const r=captureRig(t);
  await r.media.monitorBargeIn();
  const track=r.tracks[0];
  r.media.stopBargeIn('test_mode_switch');
  assert.equal(track.stopCount,0);
  await r.listen();
  assert.equal(r.tracks.length,1);
  r.media.close();
  r.media.close();
  assert.equal(track.stopCount,1);
});

test('a mode transfer cancels a competing prewarm without replacing its retained lease',async t=>{
  const prewarm=deferred();let pendingStream;
  const r=captureRig(t,{audioRequest:(stream,_constraints,index)=>{
    if(index===0)return stream;
    pendingStream=stream;return prewarm.promise;
  }});
  await r.media.monitorBargeIn();
  const retained=r.tracks[0];
  const priming=r.media.prime();
  await new Promise(resolve=>setImmediate(resolve));
  r.media.stopBargeIn('test_mode_transfer');
  await r.listen();
  assert.equal(r.tracks[0],retained);
  assert.equal(retained.stopCount,0);

  prewarm.resolve(pendingStream);
  const result=await priming.audio;
  assert.equal(result.ok,false);
  assert.equal(result.error?.name,'AbortError');
  assert.equal(r.tracks[1].stopCount,1);
  assert.equal(retained.stopCount,0);
  r.media.close();
  assert.equal(retained.stopCount,1);
});

test('a PCM processor failure cannot submit buffered audio or accept stale frames',async t=>{
  const r=captureRig(t);await r.listen();r.feed(4,.03,.99);
  const stale=r.node.port.onmessage;
  r.node.onprocessorerror();
  assert.equal(r.observations.find(x=>x.event==='input.processor_failed')?.reason,'audio_worklet_processor_error');
  assert.equal(r.tracks[0].stopped,true);
  assert.equal(r.turns.length,1);assert.equal(r.turns[0].audio,null);
  assert.equal(r.turns[0].error.message,'call_input_unavailable');
  stale({data:new Float32Array(512).fill(.03)});
  assert.equal(r.turns.length,1);
});

test('video-call priming requests microphone and camera together and reuses both devices',async t=>{
  const r=captureRig(t);
  const primed=r.media.prime({camera:true});
  assert.equal(r.mediaRequests.length,2,'both device requests begin in the click stack');
  assert.equal(Boolean(r.mediaRequests.find(x=>x.audio && x.video===false)),true);
  assert.equal(Boolean(r.mediaRequests.find(x=>x.video && x.audio===false)),true);
  const [audio,camera]=await Promise.all([primed.audio,primed.camera]);
  assert.equal(audio.ok,true);assert.equal(camera.ok,true);
  await r.listen();
  assert.equal(r.mediaRequests.filter(x=>x.audio && x.video===false).length,1,'listening must reuse the primed microphone');
  assert.equal(await r.media.camera(true),camera.stream,'camera enable must reuse the primed preview');
  assert.equal(r.mediaRequests.filter(x=>x.video && x.audio===false).length,1);
});

test('camera switching discovers alternatives after startup and flips mobile facing mode without opening a second default camera',async t=>{
  const front=videoStream('front','user'),back=videoStream('back','environment');
  const devices=[{kind:'videoinput',deviceId:'front'},{kind:'videoinput',deviceId:'back'}];
  const r=captureRig(t,{cameraDevices:devices,cameraRequest:constraints=>{
    const facing=constraints.video.facingMode?.exact || constraints.video.facingMode;
    const deviceId=constraints.video.deviceId?.exact;
    return facing==='environment' || deviceId==='back'?back.stream:front.stream;
  }});
  await r.media.camera(true);
  assert.equal(r.mediaRequests.filter(x=>x.video).length,1,'startup opens only the default camera');
  const before=await r.media.cameraInfo();
  assert.equal(before.active,true);assert.equal(before.canSwitch,true);assert.equal(before.facingMode,'user');
  assert.equal(r.mediaRequests.filter(x=>x.video).length,1,'device discovery must not open another camera');
  const switched=await r.media.switchCamera();
  assert.equal(switched.changed,true);assert.equal(switched.facingMode,'environment');
  assert.equal(r.mediaRequests[1].video.deviceId.exact,'back');
  assert.equal(front.track.stopped,true);assert.equal(back.track.stopped,false);
});

test('camera switching cycles desktop device ids without inventing a rear-facing camera',async t=>{
  const first=videoStream('desk-1'),second=videoStream('desk-2'),third=videoStream('desk-3');
  const byId={'desk-1':first,'desk-2':second,'desk-3':third};
  const r=captureRig(t,{cameraDevices:Object.keys(byId).map(deviceId=>({kind:'videoinput',deviceId})),
    cameraRequest:constraints=>byId[constraints.video.deviceId?.exact || 'desk-1'].stream});
  await r.media.camera(true);
  assert.equal((await r.media.switchCamera()).facingMode,'user');
  assert.equal(r.mediaRequests[1].video.deviceId.exact,'desk-2');
  assert.equal((await r.media.switchCamera()).facingMode,'user');
  assert.equal(r.mediaRequests[2].video.deviceId.exact,'desk-3');
  assert.equal(first.track.stopped,true);assert.equal(second.track.stopped,true);assert.equal(third.track.stopped,false);
});

test('camera switching releases and retries when a mobile browser rejects concurrent facing modes',async t=>{
  const front=videoStream('front','user'),back=videoStream('back','environment');let opens=0;
  const r=captureRig(t,{cameraDevices:[{kind:'videoinput',deviceId:'front'},{kind:'videoinput',deviceId:'back'}],
    cameraRequest:()=>{
      opens++;
      if(opens===1)return front.stream;
      if(opens===2)throw new DOMException('camera busy','NotReadableError');
      assert.equal(front.track.stopped,true,'retry starts only after the current camera is released');
      return back.stream;
    }});
  await r.media.camera(true);
  const switched=await r.media.switchCamera();
  assert.equal(opens,3);assert.equal(switched.changed,true);assert.equal(switched.facingMode,'environment');
  assert.equal(back.track.stopped,false);
});

test('a failed camera switch keeps the current camera when the browser has not released it',async t=>{
  const front=videoStream('front','user');let opens=0;
  const r=captureRig(t,{cameraDevices:[{kind:'videoinput',deviceId:'front'},{kind:'videoinput',deviceId:'back'}],
    cameraRequest:()=>{if(++opens===1)return front.stream;throw new DOMException('missing camera','NotFoundError');}});
  await r.media.camera(true);
  await assert.rejects(r.media.switchCamera(),error=>error.name==='NotFoundError' && error.cameraLost===false);
  const current=await r.media.cameraInfo();
  assert.equal(current.active,true);assert.equal(current.facingMode,'user');assert.equal(front.track.stopped,false);
});

test('a failed stop-first camera retry reports that video was lost so the controller can keep voice active',async t=>{
  const front=videoStream('front','user');let opens=0;
  const r=captureRig(t,{cameraDevices:[{kind:'videoinput',deviceId:'front'},{kind:'videoinput',deviceId:'back'}],
    cameraRequest:()=>{if(++opens===1)return front.stream;throw new DOMException('camera busy','NotReadableError');}});
  await r.media.camera(true);
  await assert.rejects(r.media.switchCamera(),error=>error.name==='NotReadableError' && error.cameraLost===true);
  const current=await r.media.cameraInfo();
  assert.equal(current.active,false);assert.equal(front.track.stopped,true);assert.equal(opens,3);
});

test('camera priming failure preserves the primed microphone for audio-only degradation',async t=>{
  const denied=new DOMException('private device label','NotAllowedError');
  const r=captureRig(t,{cameraError:denied});
  const primed=r.media.prime({camera:true});
  const [audio,camera]=await Promise.all([primed.audio,primed.camera]);
  assert.equal(audio.ok,true);assert.equal(camera.ok,false);
  assert.equal(camera.error.name,'NotAllowedError');
  await r.listen();
  assert.equal(r.mediaRequests.filter(x=>x.audio && x.video===false).length,1);
  assert.equal(r.tracks[0].stopped,false);
});

test('camera failure and unexpected microphone end retain separate content-free evidence',async t=>{
  const r=captureRig(t,{cameraError:new DOMException('private device label','NotReadableError')});
  await r.listen();
  await assert.rejects(r.media.camera(true),/private device label/);
  assert.equal(r.tracks[0].stopped,false,'camera failure changed microphone lifetime');
  const camera=r.observations.find(x=>x.event==='camera.open_failed');
  assert.equal(camera?.error_type,'NotReadableError');
  assert.equal(camera?.mic_state,'live');
  r.tracks[0].onended();
  assert.equal(r.turns.length,1);assert.equal(r.turns[0].audio,null);
  const ended=r.observations.find(x=>x.event==='input.track_ended');
  assert.equal(ended?.reason,'unexpected_track_end');
  assert.equal(ended?.track_type,'audio');
  assert.ok(!JSON.stringify(r.observations).includes('private device label'));
});

test('a camera request rejected after hangup is recorded as cancellation instead of a device failure',async t=>{
  const pending=deferred();
  const r=captureRig(t,{cameraRequest:()=>pending.promise});
  const opening=r.media.camera(true);
  r.media.stopCamera('call_ended');
  pending.reject(new DOMException('device request aborted','AbortError'));
  assert.equal(await opening,null);
  const cancelled=r.observations.find(x=>x.event==='camera.open_cancelled');
  assert.equal(cancelled?.reason,'camera_replaced');
  assert.equal(r.observations.some(x=>x.event==='camera.open_failed'),false);
  assert.ok(!JSON.stringify(r.observations).includes('device request aborted'));
});

test('captured sound records local speech evidence without recording audio in diagnostics',async t=>{
  const r=captureRig(t);await r.listen();
  r.feed(4,.003,.95);r.feed(25,0,.01);
  const summary=r.observations.find(x=>x.event==='input.segment_completed');
  assert.ok(summary?.audio_frame_count>=29);
  assert.equal(summary?.speech_frame_count,4);
  assert.equal(summary?.detector_frame_count,29);
  assert.ok(summary?.peak_ratio>0);
  assert.ok(summary?.frame_rms_peak_ratio>=.003);
  assert.ok(summary?.audio_duration_ms>=29*32);
  assert.ok(!JSON.stringify(r.observations).includes(r.turns[0].audio));
});

test('continuous sound remains bounded and a fresh capture can send the next turn',async t=>{
  const r=captureRig(t);await r.listen();r.feed(1900,.04,.95);
  assert.equal(r.turns.length,1);
  const wav=Buffer.from(r.turns[0].audio,'base64');
  assert.ok((wav.length-44)/32<=59840);
  await r.listen();r.feed(4,.003,.95);r.feed(25,0,.01);
  assert.equal(r.turns.length,2);
});

test('adaptive local gate ignores moderate room noise, ends speech promptly, and still hears a quiet next turn',async t=>{
  const r=captureRig(t);await r.listen();
  r.feed(8,.008,.01);r.feed(12,.04,.95);r.feed(24,.008,.01);
  assert.equal(r.turns.length,0,'the endpoint fired before the established 800 ms quiet tail');
  r.feed(1,.008,.01);
  assert.equal(r.turns.length,1,'steady post-speech room noise held the turn open');
  const wav=Buffer.from(r.turns[0].audio,'base64');
  assert.ok((wav.length-44)/32<5000,'capture approached the one-minute safety limit');
  await r.listen();r.feed(50,.008,.01);
  assert.equal(r.turns.length,1,'room floor started another turn');
  r.feed(4,.02,.95);r.feed(25,.008,.01);
  assert.equal(r.turns.length,2,'a later quiet word was hidden by the room floor');
});

test('steady active sound without a preceding speech peak is not a false endpoint',async t=>{
  const r=captureRig(t);await r.listen();r.feed(40,.01,.95);
  assert.equal(r.turns.length,0,'steady active speech was cut off as room noise');
  r.feed(25,0,.01);
  assert.equal(r.turns.length,1);
});

test('barge-in keeps listening during playback and admits confirmed speech with its first syllable',async t=>{
  const playbackSamples=patternedAudio(64_000,17);
  const r=captureRig(t,{playbackSamples});let started=0;
  await r.media.monitorBargeIn({
    onStart(){started++;},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });

  const humanFrame=({tick})=>patternedAudio(512,10_000+tick);
  r.feedFrames(2,humanFrame,.95);
  assert.equal(started,0,'brief sound before playback must not trigger a barge-in');

  const playback=r.startPlayback();
  await playback.started;
  // Default gap chunk has 250ms arm window (7 frames = 224ms < 250ms); then
  // 3 suspicious frames mute playback to 0.0 instead of interrupting.
  r.feedFrames(7,humanFrame,.95);
  assert.equal(started,0,'the playback-start arm window must keep listening');
  r.feedFrames(3,humanFrame,.95);
  assert.equal(started,0,'suspected speech mutes playback instead of interrupting it');
  assert.equal(r.observations.some(x=>x.event==='input.probe_mute'),true,'barge-in suspicion must record a probe mute');
  assert.equal(r.playbackGain.gain.value,0,'probe mute must silence the playback gain to 0.0');
  // 220ms settle window (after 15ms ramp -> 235ms -> 8 frames = 256ms) + 2 valid frames still wait for 3rd valid frame.
  r.feedFrames(9,humanFrame,.95);
  assert.equal(started,0,'sustained speech must satisfy settle + verify frames before interrupting');
  r.feedFrames(1,humanFrame,.95);
  assert.equal(started,1,'confirmed human speech did not request immediate interruption');
  r.media.stopPlayback('test_user_barge_in');

  r.feedFrames(5,humanFrame,.95);
  r.feed(25,0,.01);
  await playback.done;
  assert.equal(r.turns.length,1);
  const wav=Buffer.from(r.turns[0].audio,'base64');
  const samples=new Int16Array(wav.buffer,wav.byteOffset+44,(wav.length-44)/2);
  assert.ok(samples.some(x=>Math.abs(x)>=90),'barge-in pre-roll lost the opening syllable');
  assert.equal(r.observations.some(x=>x.event==='input.barge_in_confirmed'),true);
});

test('barge-in keeps listening to known playback echo and never turns it into speech',async t=>{
  const playbackSamples=patternedAudio(64_000,29);
  const r=captureRig(t,{playbackSamples});let started=0;
  await r.media.monitorBargeIn({
    onStart(){started++;},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  const playback=r.startPlayback();
  await playback.started;
  const delaySamples=1_600;
  r.feedFrames(75,({timeSeconds})=>{
    const currentStart=Math.round(timeSeconds*16_000)-512;
    const referenceStart=currentStart-delaySamples;
    const frame=new Float32Array(512);
    for(let i=0;i<frame.length;i++)frame[i]=(playbackSamples[referenceStart+i] || 0)*.72;
    return frame;
  },.95);
  assert.equal(started,0,'known echo must never interrupt playback');
  assert.deepEqual(r.turns,[]);
  assert.equal(r.observations.some(x=>x.event==='input.barge_guard_suppressed'),true,'identified echo frames must be masked');
  assert.equal(r.observations.some(x=>x.event==='input.probe_mute'),false,'identified echo must not probe-mute');
  r.media.stopPlayback('test_playback_complete');
  await playback.done;
  r.media.stopBargeIn('test_complete');
});

test('residual echo collapses after the 220ms probe-mute settle window and resumes playback',async t=>{
  const playbackSamples=patternedAudio(64_000,17);
  const r=captureRig(t,{playbackSamples});let started=0;
  await r.media.monitorBargeIn({
    onStart(){started++;},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  const playback=r.startPlayback();
  await playback.started;
  // Pass 250ms arm window (8 frames), then 3 suspicious frames trigger probe mute.
  r.feedFrames(8,()=>new Float32Array(512),.01);
  r.feedFrames(3,({tick})=>patternedAudio(512,20_000+tick),.95);
  assert.equal(started,0,'suspected speech must not interrupt playback');
  assert.equal(r.playbackGain.gain.value,0,'probe mute must silence the playback gain');
  assert.equal(r.observations.some(x=>x.event==='input.probe_mute'),true);
  // Echo still in flight during the 220ms settle window (7 frames = 224ms) must NOT confirm barge-in.
  r.feedFrames(7,({tick})=>patternedAudio(512,21_000+tick),.95);
  assert.equal(started,0,'in-flight echo during 220ms settle window must not interrupt playback');
  // Once settled, echo collapses -> gain recovers to 1.0 and playback resumes.
  r.feedFrames(3,()=>new Float32Array(512),.01);
  assert.equal(started,0,'residual echo must not interrupt playback');
  assert.equal(r.playbackGain.gain.value,1,'probe mute must recover to full volume');
  assert.equal(r.observations.some(x=>x.event==='input.probe_mute_recovered'),true);
  const summaryEvent=r.observations.filter(x=>x.event==='input.probe_mute_recovered').at(-1);
  assert.equal(summaryEvent?.false_probe_count,1);
  r.media.stopPlayback('test_playback_complete');
  await playback.done;
  r.media.stopBargeIn('test_complete');
});

test('quiet-room barge-in keeps the opening syllable of the spoken turn',async t=>{
  const playbackSamples=patternedAudio(64_000,17);
  const r=captureRig(t,{playbackSamples});let started=0;
  await r.media.monitorBargeIn({
    onStart(){started++;r.media.stopPlayback('test_user_barge_in');},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  r.feed(30,0,.01);
  const playback=r.startPlayback();
  await playback.started;
  const humanFrame=({tick})=>patternedAudio(512,30_000+tick);
  // 8 arm frames + 3 suspect + 7 settle + 3 verify = 13 speech frames confirm barge-in.
  r.feedFrames(8,()=>new Float32Array(512),.01);
  r.feedFrames(13,humanFrame,.95);
  assert.equal(started,1,'quiet-room barge-in did not interrupt playback');
  r.feed(25,0,.01);
  await playback.done;
  assert.equal(r.turns.length,1,'the quiet-room turn was not delivered');
  const wav=Buffer.from(r.turns[0].audio,'base64');
  const samples=new Int16Array(wav.buffer,wav.byteOffset+44,(wav.length-44)/2);
  assert.ok(samples.some(x=>Math.abs(x)>=90),'quiet-room barge-in lost the first syllable');
  const frames=(wav.length-44)/2/512;
  assert.ok(frames>=20 && frames<=70,`quiet-room barge-in retained unexpected frame count: ${frames}`);
});

test('barge-in noise floor adapts in both directions without false turns or swallowed speech',async t=>{
  const r=captureRig(t);
  await r.listen();
  r.feed(40,.0008,.01);
  assert.deepEqual(r.turns,[],'quiet room noise must not become a turn');
  r.feed(80,.05,.01);
  assert.deepEqual(r.turns,[],'a noisier room must not become a turn');
  r.feed(80,.002,.01);
  assert.deepEqual(r.turns,[],'quieting room noise must not become a turn');
  r.feed(6,.006,.95);
  r.feed(25,0,.01);
  assert.equal(r.turns.length,1,'a soft utterance was swallowed by the adapted floor');
  const wav=Buffer.from(r.turns[0].audio,'base64');
  const samples=new Int16Array(wav.buffer,wav.byteOffset+44,(wav.length-44)/2);
  assert.ok(samples.some(x=>Math.abs(x)>=90),'barge-in lost the first syllable');
});

test('two unconfirmed false probes raise the probe threshold for a cooldown window',async t=>{
  const playbackSamples=patternedAudio(64_000,17);
  const r=captureRig(t,{playbackSamples});let started=0;
  await r.media.monitorBargeIn({
    onStart(){started++;},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  const playback=r.startPlayback();
  await playback.started;
  const humanFrame=({tick})=>patternedAudio(512,40_000+tick);
  // Pass 250ms arm window.
  r.feedFrames(8,()=>new Float32Array(512),.01);
  // First false probe: 3 suspect + 7 settle + 3 collapsed verify frames.
  r.feedFrames(3,humanFrame,.95);
  r.feedFrames(10,()=>new Float32Array(512),.01);
  assert.equal(started,0,'suspicious frames must not interrupt before confirmation');
  assert.equal(r.playbackGain.gain.value,1);
  // Second false probe within the six-second window arms the cooldown.
  r.feedFrames(3,humanFrame,.95);
  r.feedFrames(10,()=>new Float32Array(512),.01);
  const cooldown=r.observations.find(x=>x.event==='input.probe_cooldown');
  assert.ok(cooldown,'two false probes must trigger the anti-pumping cooldown');
  assert.equal(cooldown.cooldown_ms,4000);
  // During cooldown threshold rises to 0.80, so marginal 0.72 frames do not probe-mute.
  r.feedFrames(4,({tick})=>patternedAudio(512,50_000+tick),.72);
  assert.equal(r.observations.filter(x=>x.event==='input.probe_mute').length,2,
    'cooldown must suppress marginal probe mute');
  assert.equal(started,0);
  assert.equal(r.playbackGain.gain.value,1);
  // Strong speech (0.95) still mutes, settles, and confirms interruption during cooldown.
  r.feedFrames(13,({tick})=>patternedAudio(512,60_000+tick),.95);
  assert.equal(started,1,'strong speech must still interrupt during the cooldown');
  r.media.stopPlayback('test_playback_complete');
  await playback.done;
  r.media.stopBargeIn('test_complete');
});

test('turn first chunk enforces 2s arming delay while continuous follow-up chunk arms in 100ms',async t=>{
  const playbackSamples=patternedAudio(96_000,19);
  const r=captureRig(t,{playbackSamples});let started=0;
  await r.media.monitorBargeIn({
    onStart(){started++;r.media.stopPlayback('test_user_barge_in');},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  const humanFrame=({tick})=>patternedAudio(512,90_000+tick);
  // First chunk of a turn: 2000ms arming delay (even across a short first chunk!).
  const p1=r.startPlayback({turnFirstChunk:true});
  await p1.started;
  r.feedFrames(20,humanFrame,.95); // 640ms
  assert.equal(started,0,'first chunk must stay disarmed for the first 2 seconds');
  assert.equal(r.observations.some(x=>x.event==='input.probe_mute'),false,'first chunk must not probe-mute before 2s');
  // Simulate chunk 1 ending naturally (reason='completed') and chunk 2 starting immediately:
  // the remaining 2s Turn arming window must still protect chunk 2!
  const p2=r.startPlayback({continuous:true});
  await p2.started;
  r.feedFrames(40,humanFrame,.95); // cumulative 1920ms < 2000ms
  assert.equal(started,0,'short first chunk must inherit remaining 2s Turn arming window into chunk 2');
  // Now cross 2000ms and confirm barge-in with pre-arm opening speech retained.
  r.feedFrames(15,humanFrame,.95);
  assert.equal(started,1,'continuous follow-up chunk must confirm barge-in once 2s Turn window expires');
  await p2.done;
  await p1.done;
  r.media.stopBargeIn('test_complete');
});

test('inter-chunk wait after a short first chunk still enforces remaining 2s Turn arming window',async t=>{
  const playbackSamples=patternedAudio(32_000,23);
  const r=captureRig(t,{playbackSamples});let started=0;
  await r.media.monitorBargeIn({
    onStart(){started++;r.media.stopPlayback('test_user_barge_in');},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  const humanFrame=({tick})=>patternedAudio(512,95_000+tick);
  const p1=r.startPlayback({turnFirstChunk:true});
  await p1.started;
  r.feedFrames(20,()=>new Float32Array(512),.01); // 640ms
  // Simulate chunk 1 completing naturally while chunk 2 has not arrived yet.
  r.media.stopPlayback('completed');
  await p1.done;
  // Feed 9 speech frames during inter-chunk wait (640ms..928ms < 2000ms):
  // Turn-level 2s protection must NOT be bypassed during inter-chunk wait.
  r.feedFrames(9,humanFrame,.95);
  assert.equal(started,0,'inter-chunk wait must still enforce remaining 2s Turn arming window');
  r.media.stopBargeIn('test_complete');
});

test('soft human voice after loud mixed echo still confirms after 220ms physical settle',async t=>{
  const playbackSamples=patternedAudio(64_000,17);
  const r=captureRig(t,{playbackSamples});let started=0;
  await r.media.monitorBargeIn({
    onStart(){started++;r.media.stopPlayback('test_user_barge_in');},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  const playback=r.startPlayback();
  await playback.started;
  r.feedFrames(8,()=>new Float32Array(512),.01);
  // Loud mixed echo + speech (RMS ~0.08) triggers Probe-Mute.
  r.feedFrames(3,()=>new Float32Array(512).fill(.08),.95);
  assert.equal(r.playbackGain.gain.value,0,'probe mute must silence output');
  // After 220ms settle, soft human voice (RMS 0.012, < 35% of 0.08) still confirms!
  r.feedFrames(10,()=>new Float32Array(512).fill(.012),.95);
  assert.equal(started,1,'soft human voice after silence must confirm without a hard ratio veto');
  await playback.done;
  r.media.stopBargeIn('test_complete');
});

test('ambiguous playback frames keep barge-in listening without a false turn when ducking is unavailable',async t=>{
  const playbackSamples=patternedAudio(64_000,41);
  const r=captureRig(t,{playbackSamples});let started=0;
  // Simulate an AudioContext without createGain: strict non_echo gate applies.
  const origProto=globalThis.AudioContext.prototype.createGain;
  globalThis.AudioContext.prototype.createGain=undefined;
  t.after(()=>{if(globalThis.AudioContext)globalThis.AudioContext.prototype.createGain=origProto;});
  await r.media.monitorBargeIn({
    onStart(){started++;},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  const playback=r.startPlayback();
  await playback.started;
  r.feedFrames(75,({tick,timeSeconds})=>{
    const currentStart=Math.round(timeSeconds*16_000)-512;
    return ambiguousPlaybackFrame(playbackSamples,currentStart,2_000+tick);
  },.95);
  r.feed(25,0,.01);
  assert.equal(started,0,'ambiguous playback frames must not trigger barge-in without GainNode');
  assert.deepEqual(r.turns,[]);
  r.media.stopPlayback('test_playback_complete');
  await playback.done;
  r.media.stopBargeIn('test_complete');
});


test('stopping barge-in during probe ducking restores playback gain to full volume',async t=>{
  const playbackSamples=patternedAudio(64_000,17);
  const r=captureRig(t,{playbackSamples});
  await r.media.monitorBargeIn({
    onStart(){},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  const playback=r.startPlayback();
  await playback.started;
  r.feedFrames(8,()=>new Float32Array(512),.01);
  r.feedFrames(3,({tick})=>patternedAudio(512,70_000+tick),.95);
  assert.equal(r.playbackGain.gain.value,0,'probe mute must silence playback gain');
  r.media.stopBargeIn('test_stop_while_ducking');
  assert.equal(r.playbackGain.gain.value,1,'stopBargeIn must restore playback gain while audio is still playing');
  r.media.stopPlayback('test_playback_complete');
  await playback.done;
});

test('intermittent suspect frames do not inflate baseline RMS before sustained barge-in',async t=>{
  const playbackSamples=patternedAudio(64_000,17);
  const r=captureRig(t,{playbackSamples});let started=0;
  await r.media.monitorBargeIn({
    onStart(){started++;r.media.stopPlayback('test_user_barge_in');},
    onSegment(audio,error,captureId){r.turns.push({audio,error,captureId});},
  });
  const playback=r.startPlayback();
  await playback.started;
  const humanFrame=({tick})=>patternedAudio(512,80_000+tick);
  r.feedFrames(8,()=>new Float32Array(512),.01);
  // Two suspect frames, one dip, then sustained speech of the exact same amplitude.
  r.feedFrames(2,humanFrame,.95);
  r.feedFrames(1,()=>new Float32Array(512),.01);
  r.feedFrames(12,humanFrame,.95);
  assert.equal(started,1,'sustained speech after intermittent dips must confirm barge-in');
  await playback.done;
  r.media.stopBargeIn('test_complete');
});

test('NaN audio frame does not poison the adaptive noise floor',async t=>{
  const r=captureRig(t);
  await r.listen();
  r.feed(10,.001,.01);
  const bad=new Float32Array(512);bad[0]=Number.NaN;
  r.feedFrames(1,()=>bad,.01);
  r.feed(6,.01,.95);
  r.feed(25,0,.01);
  assert.equal(r.turns.length,1,'valid speech after a NaN frame must still be captured');
});
