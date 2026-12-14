import test from 'node:test';
import assert from 'node:assert/strict';
import { callScope, createCallApi } from './callApi.js';
import { encodeWav } from './callMedia.js';
import { createCallController } from './callController.js';
import { getCallText } from './callText.js';
import { createCallDiagnostics } from './callDiagnostics.js';
import { callEnabled, prepareCallOperation, createCallProxy, createCallAvailability } from '../../../server/call_proxy.js';
import { containsPrivateRequestContent, containsPrivateUpstreamContent } from '../../../server/request_privacy_policy.js';

const deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return{promise,resolve,reject};};
const scope={connection_id:'local',agent_id:'lily',session_id:'s1',context_generation:1};
const context={ok:true,generation:'g1',revision:'r1',connection_key:'k1',camera_available:true};
test('Call is default-enabled for every connected instance and ignores retired per-instance restrictions', () => {
  const registry = {active: () => ({id: 'hashi3', enabled: true}),
    get: id => ({id, enabled: true})};
  const availability = createCallAvailability({registry, enabled: id => callEnabled({}, id)});
  const result = {set() {return this;}, json(body) {this.body = body; return this;}};
  availability({query: {connection_id: 'hashi4'}}, result);
  assert.equal(result.body.enabled, true);
  const retiredRestriction = createCallAvailability({registry,
    enabled: id => callEnabled({HASHI_WORKBENCH_CALL_CONNECTIONS: 'hashi3'}, id)});
  retiredRestriction({query: {connection_id: 'hashi4'}}, result);
  assert.equal(result.body.enabled, true);
});
function rig(onRequest=()=>undefined,feedback,diagnostics,controllerOptions={}){
  const requests=[],events=[],scheduled=[];let poll,callback,seq=0,turn={},camera={state:'off',enabled:false};
  const media={prepare(){},stopMic(){events.push('stopMic');},stopPlayback(){},stopCamera(){},close(){events.push('close');},
    async listen(cb){callback=cb;events.push('listen');},finish(){},async camera(){},async capture(){events.push('capture');return{image_b64:'image',captured_at:'now'};},async play(){}};
  const controller=createCallController({media,feedback,diagnostics,makeId:()=>`id-${++seq}`,schedule:(fn,ms)=>{scheduled.push(ms);if([300,900,10000].includes(ms))poll=fn;else if(ms!==2000)queueMicrotask(fn);return 1;},cancelTimer(){},
    api:async body=>{requests.push(body);const custom=await onRequest(body);if(custom!==undefined)return custom;if(body.operation==='context')return context;
      if(body.operation==='camera')camera={state:body.enabled?'pending':'off',enabled:body.enabled};
      if(body.operation==='turn'){turn={sequence:body.sequence,turn_id:body.turn_id,phase:'thinking',text:'hello'};}
      return {ok:true,phase:body.operation==='end'?'ended':'active',sequence:turn.sequence||0,turn,camera,rows:[],duration_seconds:1};},
    ...controllerOptions});
  return {controller,requests,events,scheduled,media,say:async()=>callback('wav-audio'),poll:async()=>poll?.()};
}

test('uncertain hangup retains its API cause and does not report a completed end',async()=>{
  const diagnosticRef='operr_'+'b'.repeat(24);
  const detail={ok:false,message:'Check the call before retrying. '+diagnosticRef,diagnostic_ref:diagnosticRef,
    cause_code:'call_dispatch_timed_out',failure_phase:'dispatch',effect_state:'unconfirmed',
    accepted:null,retry_safe:false};
  const r=rig(body=>{if(body.operation==='end')throw Object.assign(Error('call_internal_error'),{failureDetail:detail});});
  await r.controller.open(scope,{},true);await r.controller.start();await r.controller.end();
  assert.equal(r.controller.state.stage,'ending');
  assert.equal(r.controller.state.endUnconfirmed,true);
  assert.equal(r.controller.state.errorDetail.message,detail.message);
  assert.equal(r.requests.filter(row=>row.operation==='end').length,1);
});

test('session identity is canonical',()=>{
  assert.equal(callScope('x','a',{sessionId:'s',contextGeneration:1}).session_id,'s');
  assert.equal(callScope('x','a',{sessionId:'s',contextGeneration:0}),null);
});

test('a missing Agent session clears the ended call binding and fences late context',async()=>{
  let delay=false;
  const pending=deferred(),r=rig(body=>delay && body.operation==='context'?pending.promise:undefined);
  await r.controller.open(scope,{id:'lily'});await r.controller.start();await r.controller.end();
  await r.controller.open(null,{id:'other'});await r.controller.start();
  assert.equal(r.requests.filter(body=>body.operation==='start').length,1,'never redial the previous Agent');
  assert.equal(r.controller.scope,null);assert.equal(r.controller.state.context,null);
  assert.equal(r.controller.state.agent.id,'other');assert.equal(r.controller.state.error,'call_session_required');
  delay=true;
  const opening=r.controller.open(scope,{id:'lily'});
  await r.controller.open(null,{id:'other'});
  pending.resolve(context);assert.equal(await opening,false);
  await r.controller.start();assert.equal(r.controller.state.context,null);
  assert.equal(r.requests.filter(body=>body.operation==='start').length,1);
  delay=false;
  await r.controller.open({...scope,agent_id:'other',session_id:'other-session'},{id:'other'});await r.controller.start();
  assert.deepEqual(r.requests.filter(body=>body.operation==='start').map(body=>body.agent_id),['lily','other']);
  assert.equal(r.controller.state.video,false);await r.controller.end();
});

test('camera API failures and lifecycle hangup retain their exact diagnostic causes',async()=>{
  const observations=[];
  const diagnostics={bind(){},capture:()=> (event,detail)=>observations.push({event,...detail})};
  const r=rig(body=>{if(body.operation==='camera' && body.enabled===false)throw Object.assign(Error('call_generation_changed'),{status:409});},undefined,diagnostics);
  await r.controller.open(scope,{});await r.controller.start();await r.controller.video(true);
  await r.controller.video(false);
  const failure=observations.find(x=>x.event==='request.failed' && x.operation==='camera');
  assert.equal(failure?.error_code,'call_generation_changed');assert.equal(failure?.status,409);
  assert.equal(r.controller.state.cameraOffPending,true);assert.equal(r.controller.state.active,true);
  await r.controller.end('pagehide');
  assert.equal(observations.find(x=>x.event==='end.requested')?.reason,'pagehide');
  assert.equal(observations.find(x=>x.event==='end.confirmed')?.reason,'pagehide');
});

test('a failed diagnostic observer cannot prevent connection or confirmed hangup',async()=>{
  const diagnostics=createCallDiagnostics({makeId:()=> 'media-1',emit(){throw Error('journal unavailable');}});
  const r=rig(undefined,undefined,diagnostics);
  await r.controller.open(scope,{});await r.controller.start();
  assert.equal(r.controller.state.active,true);assert.equal(r.controller.state.stage,'listening');
  await r.controller.end();assert.equal(r.controller.state.active,false);assert.equal(r.controller.state.stage,'ended');
});

test('authoritative Call responses project the effective TTS downgrade',async()=>{
  const tts={selected_service_id:'premium',selected_service_label:'Compute Premium',
    effective_service_id:'kokoro',effective_service_label:'Compute Kokoro',degraded:true,
    reason_code:'tts_provider_failed',error_code:null};
  const r=rig(body=>['start','snapshot'].includes(body.operation)
    ?{ok:true,phase:'active',turn:{},rows:[],camera:{state:'off',enabled:false},tts}:undefined);
  await r.controller.open(scope,{});await r.controller.start();
  assert.deepEqual(r.controller.state.tts,tts);
  await r.poll();
  assert.deepEqual(r.controller.state.tts,tts);
});

test('preparing an inactive redial clears the previous Call identity before device prompts start',async()=>{
  const observations=[];
  const diagnostics=createCallDiagnostics({makeId:()=> 'media-1',emit:(event,details)=>observations.push({event,...details})});
  const r=rig(undefined,undefined,diagnostics);
  await r.controller.open(scope,{});await r.controller.start();await r.controller.end();
  r.media.prime=()=>{
    diagnostics.capture()('camera.open_started',{camera_enabled_state:'on'});
    return {
      audio:Promise.resolve({ok:true}),
      camera:Promise.resolve({ok:false,skipped:true}),
    };
  };
  r.controller.prepare({camera:true});
  const prepared=observations.findLast(x=>x.event==='call.camera.open_started');
  assert.equal(prepared?.agent_id,undefined);
  assert.equal(prepared?.call_id,undefined);
});

test('prepared startup media is closed on launcher, context, and device setup failures',async()=>{
  const launcher=rig();
  launcher.controller.prepare();
  launcher.controller.launchFailed(Error('launcher_cancelled'),{id:'lily'});
  assert.equal(launcher.events.filter(event=>event==='close').length,1);

  const contextFailure=rig(body=>{
    if(body.operation==='context')throw Error('context_unavailable');
  });
  contextFailure.controller.prepare();
  assert.equal(await contextFailure.controller.open(scope,{id:'lily'}),false);
  assert.equal(contextFailure.events.filter(event=>event==='close').length,1);

  const deviceFailure=rig();
  await deviceFailure.controller.open(scope,{id:'lily'});
  deviceFailure.media.prepare=()=>{throw Error('device_unavailable');};
  assert.equal(await deviceFailure.controller.start(),false);
  assert.equal(deviceFailure.events.filter(event=>event==='close').length,1);
});

test('an Agent opening keeps call progress audio active and speaks before opening the microphone',async()=>{
  const tones=[];
  const feedback={prepare(){},connecting(){tones.push('dialing');},stopConnecting(){tones.push('dialing-stopped');},
    connected(){tones.push('connected');},ended(){tones.push('ended');},failed(error){tones.push(`failed:${error?.message}`);},close(){}};
  let opening={turn_id:'opening-call-1',sequence:0,kind:'opening',phase:'thinking'};
  const r=rig(body=>{
    if(body.operation==='start' || body.operation==='snapshot')return{phase:'active',turn:opening,rows:[]};
    if(body.operation==='speech')return{ready:true,media_type:'audio/wav',content_b64:'audio'};
  },feedback);
  r.media.play=async(_asset,onStarted)=>{r.events.push('play-opening');onStarted?.();};
  await r.controller.open(scope,{});await r.controller.start();
  assert.deepEqual(tones,['dialing']);
  assert.equal(r.events.filter(x=>x==='listen').length,0,'the microphone waits for the greeting');

  opening={...opening,phase:'complete',answer:'您好，我接到您的电话了。请讲。',
    speech_segments:['您好，我接到您的电话了。请讲。']};
  await r.poll();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(r.requests.filter(x=>x.operation==='speech').length,1);
  assert.deepEqual(tones.slice(0,3),['dialing','dialing-stopped','connected']);
  assert.deepEqual(r.events.filter(x=>['play-opening','listen'].includes(x)),['play-opening','listen']);

  await r.poll();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(r.requests.filter(x=>x.operation==='speech').length,1,'the once-only opening is not replayed');
  await r.controller.end();
});

test('a late camera rejection keeps the old call and frame even after redial',async()=>{
  const events=[],pending=deferred();
  const diagnostics=createCallDiagnostics({makeId:()=> 'media-1',emit:(event,details)=>events.push({event,...details})});
  const r=rig(body=>body.operation==='observe'?pending.promise:undefined,undefined,diagnostics);
  await r.controller.open(scope,{});await r.controller.start();await r.controller.video(true);
  await new Promise(resolve=>setImmediate(resolve));
  const old=r.requests.find(body=>body.operation==='observe');assert.ok(old);
  await r.controller.end();await r.controller.open({...scope,session_id:'new-session'},{});await r.controller.start();
  pending.reject(Error('call_frame_stale'));await new Promise(resolve=>setImmediate(resolve));
  const failure=events.find(x=>x.event==='call.camera.observe_failed');
  assert.equal(failure?.call_id,old.call_id);assert.equal(failure?.session_id,old.session_id);
  assert.equal(failure?.frame_sequence,old.frame_sequence);
  await r.controller.end();
});
test('a transient remote observation failure keeps the local preview and retries a fresh frame',async()=>{
  let attempts=0;
  const r=rig(body=>{
    if(body.operation!=='observe')return undefined;
    attempts++;
    if(attempts===1)throw Object.assign(Error('call_frame_stale'),{status:409});
    return {ok:true,phase:'active',camera:{state:'fresh',enabled:true},rows:[]};
  });
  await r.controller.open(scope,{});await r.controller.start();await r.controller.video(true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(attempts,2,'a stale upload must promptly yield to a newly captured frame');
  assert.equal(r.controller.state.video,true,'remote observation failure never tears down a working preview');
  assert.equal(r.controller.state.cameraStatus.state,'fresh');
  assert.equal(r.controller.state.error,'');
  await r.controller.end();
});
test('camera switching keeps the Call binding and immediately hands the replacement image to the Agent',async()=>{
  const r=rig();
  r.media.cameraInfo=async()=>({active:true,canSwitch:true,facingMode:'user',deviceCount:2});
  r.media.switchCamera=async()=>({changed:true,active:true,canSwitch:true,facingMode:'environment',deviceCount:2});
  await r.controller.open(scope,{});await r.controller.start();await r.controller.video(true);
  await new Promise(resolve=>setImmediate(resolve));
  const cameraRequests=r.requests.filter(x=>x.operation==='camera').length;
  const observations=r.requests.filter(x=>x.operation==='observe').length;
  assert.equal(await r.controller.switchCamera(),true);
  assert.equal(r.controller.state.active,true);assert.equal(r.controller.state.video,true);
  assert.equal(r.controller.state.cameraSwitching,false);assert.equal(r.controller.state.cameraFacing,'environment');
  assert.equal(r.requests.filter(x=>x.operation==='camera').length,cameraRequests,'a successful switch does not toggle server video');
  assert.equal(r.requests.filter(x=>x.operation==='observe').length,observations+1,'the replacement camera is observed immediately');
  assert.equal(r.requests.filter(x=>x.operation==='start').length,1,'the Call is never redialled');
  await r.controller.end();
});
test('a rejected camera switch preserves the working camera and Call',async()=>{
  const r=rig();
  r.media.cameraInfo=async()=>({active:true,canSwitch:true,facingMode:'user',deviceCount:2});
  r.media.switchCamera=async()=>{throw Object.assign(Error('replacement failed'),{cameraLost:false});};
  await r.controller.open(scope,{});await r.controller.start();await r.controller.video(true);
  await new Promise(resolve=>setImmediate(resolve));
  const cameraRequests=r.requests.filter(x=>x.operation==='camera').length;
  assert.equal(await r.controller.switchCamera(),false);
  assert.equal(r.controller.state.active,true);assert.equal(r.controller.state.video,true);
  assert.equal(r.controller.state.cameraSwitching,false);assert.equal(r.controller.state.error,'call_camera_switch_failed');
  assert.equal(r.requests.filter(x=>x.operation==='camera').length,cameraRequests,'the preserved camera is not toggled off');
  await r.controller.end();
});
test('losing the camera during a switch degrades the same Call to audio and resumes listening',async()=>{
  const r=rig();let cameraActive=true;
  r.media.cameraInfo=async()=>({active:cameraActive,canSwitch:false,facingMode:'',deviceCount:2});
  r.media.switchCamera=async()=>{cameraActive=false;throw Object.assign(Error('camera lost'),{cameraLost:true});};
  await r.controller.open(scope,{});await r.controller.start();await r.controller.video(true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(await r.controller.switchCamera(),false);
  assert.equal(r.controller.state.active,true);assert.equal(r.controller.state.video,false);
  assert.equal(r.controller.state.stage,'listening');assert.equal(r.controller.state.cameraSwitching,false);
  assert.equal(r.controller.state.error,'call_camera_temporarily_unavailable');
  assert.equal(r.requests.filter(x=>x.operation==='camera' && x.enabled===false).length,1);
  assert.equal(r.requests.filter(x=>x.operation==='start').length,1,'voice fallback stays in the original Call');
  await r.controller.end();
});
test('camera observation transport yields before an eight-second frame can become stale',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let signal;
  const request=createCallApi((_url,options)=>{
    signal=options.signal;
    return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error('aborted'),{name:'AbortError'}))));
  });
  const pending=request({operation:'observe'});pending.catch(()=>{});
  t.mock.timers.tick(6500);
  assert.equal(signal.aborted,true);
  await assert.rejects(pending,error=>error.diagnostic_code==='call_request_timeout');
});
test('PCM input becomes mono 16k WAV with bounded sample amplitude',()=>{
  const bytes=Buffer.from(encodeWav([new Float32Array(4800).fill(2)],48000),'base64');
  assert.equal(bytes.subarray(0,4).toString(),'RIFF');assert.equal(bytes.readUInt32LE(24),16000);
  assert.equal(bytes.length,44+3200);assert.equal(bytes.readInt16LE(44),32767);
});
test('independent camera upload continues while silent, minimize never opens another call',async()=>{
  const r=rig();await r.controller.open(scope,{name:'lily'});await r.controller.start(false);
  await r.controller.video();r.controller.minimize();assert.equal(r.controller.state.active,true);
  await r.say();assert.equal(r.requests.filter(x=>x.operation==='start').length,1);
  const turn=r.requests.find(x=>x.operation==='turn');assert.equal(turn.image_b64,undefined);assert.equal(turn.sequence,1);
  assert.ok(r.requests.some(x=>x.operation==='observe' && x.image_b64==='image'));
  assert.ok(r.events.includes('capture'));assert.equal(r.controller.state.minimized,true);
  await r.controller.end();assert.equal(r.controller.state.active,false);
});
test('selecting another chat does not migrate the active media session',async()=>{
  const r=rig();await r.controller.open(scope,{});await r.controller.start(false);
  await r.controller.open({...scope,agent_id:'other'},{});assert.equal(r.controller.scope.agent_id,'lily');
  await r.controller.end();assert.equal(r.requests.at(-1).agent_id,'lily');
});
test('background suspends mic without silently starting a new session',async()=>{
  const r=rig();await r.controller.open(scope,{});await r.controller.start(false);
  const count=r.events.filter(x=>x==='listen').length;r.controller.pauseForBackground();await r.poll();
  assert.equal(r.events.filter(x=>x==='listen').length,count);assert.equal(r.controller.state.stage,'paused');
  await r.controller.resumeFromBackground();
  assert.equal(r.events.filter(x=>x==='listen').length,count+1);
  assert.equal(r.controller.state.stage,'listening');
  await r.controller.resumeFromBackground();
  assert.equal(r.events.filter(x=>x==='listen').length,count+1,'one foreground event resumes once');
  assert.equal(r.requests.filter(x=>x.operation==='start').length,1);await r.controller.end();
});

test('identical completed snapshots stabilize after the first apply while real content still advances',async()=>{
  let snapshot={phase:'active',call_id:'call-1',duration_seconds:4,rows:[{event_id:'row-1',text:'Answer'}],
    turn:{turn_id:'turn-1',sequence:1,run_id:'run-1',phase:'complete',answer:'Answer',speech_segments:[]}};
  const views=[],transcripts=[],durations=[];
  const r=rig(body=>body.operation==='snapshot'?snapshot:undefined,undefined,undefined,{
    onChange:value=>views.push(value),
    onTranscript:(agentId,pinnedScope,reason)=>transcripts.push({agentId,pinnedScope,reason}),
    onDuration:(seconds,options)=>durations.push({seconds,options}),
  });
  await r.controller.open(scope,{});await r.controller.start();
  const viewBaseline=views.length,transcriptBaseline=transcripts.length;
  await r.poll();
  const firstViews=views.length,firstTranscripts=transcripts.length;
  for(let index=0;index<9;index++)await r.poll();
  assert.ok(firstViews>viewBaseline,'the first authority snapshot updates the view');
  assert.equal(firstTranscripts,transcriptBaseline+1);
  assert.equal(views.length,firstViews,'same rows and turn preserve the published projection');
  assert.equal(transcripts.length,firstTranscripts,'same completed run is not invalidated repeatedly');
  snapshot={...snapshot,duration_seconds:9};
  await r.poll();
  assert.equal(views.length,firstViews,'duration is owned by the local clock, not the App projection');
  assert.equal(transcripts.length,firstTranscripts,'duration alone is not chat progress');
  assert.equal(durations.at(-1).seconds,9);
  const durationCount=durations.length;
  snapshot={...snapshot};
  delete snapshot.duration_seconds;
  await r.poll();
  assert.equal(durations.length,durationCount,'an omitted duration never resets the local clock to zero');
  snapshot={...snapshot,turn:{...snapshot.turn,answer:'Answer extended'},
    rows:[{event_id:'row-1',text:'Answer extended'}]};
  await r.poll();
  assert.equal(views.length,firstViews+1);
  assert.equal(transcripts.length,firstTranscripts+1);
  assert.equal(transcripts.at(-1).pinnedScope.session_id,scope.session_id);
  await r.controller.end();
});

test('authoritative 410 ends the bound call locally without retrying or sending another end mutation',async()=>{
  for(const code of ['call_ended','call_not_found']){
    let terminal=false;const transcripts=[];
    const r=rig(body=>{
      if(body.operation==='snapshot' && terminal)throw Object.assign(Error(code),{status:410});
    },undefined,undefined,{onTranscript:(id,pinnedScope,reason)=>transcripts.push({id,pinnedScope,reason})});
    await r.controller.open(scope,{});await r.controller.start();terminal=true;
    await r.poll();
    assert.equal(r.controller.state.active,false,code);
    assert.equal(r.controller.state.stage,'ended',code);
    assert.equal(r.controller.state.terminalReason,code);
    assert.equal(r.requests.filter(body=>body.operation==='end').length,0,code);
    assert.equal(r.events.filter(event=>event==='close').length,1,code);
    assert.equal(transcripts.length,1,code);
  }
});

test('stale 409 bindings stop only the old local media scope and preserve their exact reason',async()=>{
  for(const code of ['call_generation_changed','call_scope_changed']){
    let stale=false;
    const r=rig(body=>{
      if(body.operation==='snapshot' && stale)throw Object.assign(Error(code),{status:409});
    });
    await r.controller.open(scope,{});await r.controller.start();stale=true;
    await r.poll();
    assert.equal(r.controller.state.active,false,code);
    assert.equal(r.controller.state.terminalReason,code);
    assert.equal(r.controller.state.error,code);
    assert.equal(r.requests.filter(body=>body.operation==='end').length,0,code);
    assert.equal(r.events.filter(event=>event==='close').length,1,code);
  }
});

test('background polling uses one ten-second lease read and resumes media only after an authoritative snapshot',async()=>{
  const order=[];let failNext=false;
  const r=rig(body=>{
    if(body.operation==='snapshot'){
      order.push('snapshot');
      if(failNext){failNext=false;throw Error('temporary_network_loss');}
    }
  });
  r.media.prepare=()=>order.push('prepare');
  r.media.listen=async callback=>{order.push('listen');r.callback=callback;};
  await r.controller.open(scope,{});await r.controller.start();
  order.length=0;r.controller.pauseForBackground();
  assert.equal(r.scheduled.at(-1),10000);
  failNext=true;
  assert.equal(await r.controller.resumeFromBackground(),false);
  assert.deepEqual(order,['snapshot'],'failed validation keeps devices paused');
  await r.poll();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(order.slice(0,3),['snapshot','snapshot','prepare']);
  assert.ok(order.includes('listen'));
  assert.equal(r.scheduled.at(-1),900);
  await r.controller.end();
});

test('a 410 received by the foreground validation leaves media closed and never resumes it',async()=>{
  let terminal=false;const order=[];
  const r=rig(body=>{
    if(body.operation==='snapshot' && terminal){order.push('snapshot');throw Object.assign(Error('call_ended'),{status:410});}
  });
  r.media.prepare=()=>order.push('prepare');
  await r.controller.open(scope,{});await r.controller.start();
  order.length=0;r.controller.pauseForBackground();terminal=true;
  assert.equal(await r.controller.resumeFromBackground(),false);
  assert.deepEqual(order,['snapshot']);
  assert.equal(r.controller.state.active,false);
  assert.equal(r.events.filter(event=>event==='close').length,1);
});

test('snapshot reads tolerate a brief outage and recover after a repeated outage without foreground redial',async()=>{
  let fail=false;
  const r=rig(body=>{if(fail && body.operation==='snapshot')throw Error('network_lost');});
  await r.controller.open(scope,{});await r.controller.start(false);
  const count=r.events.filter(x=>x==='listen').length;fail=true;
  await r.poll();await r.poll();
  assert.equal(r.controller.state.stage,'listening');
  assert.equal(r.events.filter(x=>x==='listen').length,count);
  await r.poll();
  assert.equal(r.controller.state.stage,'paused');
  await r.controller.resumeFromBackground();
  assert.equal(r.events.filter(x=>x==='listen').length,count);
  fail=false;await r.poll();
  assert.equal(r.controller.state.stage,'listening');
  assert.equal(r.events.filter(x=>x==='listen').length,count+1);
  await r.controller.end();
});

test('an uncertain rejected turn resumes capture only after two authoritative snapshots and never replays audio',async()=>{
  let submitted,callback,captures=0;
  const r=rig(body=>{
    if(body.operation==='turn'){submitted=body;throw Object.assign(Error('call_upstream_failed'),{status:502});}
    if(body.operation==='snapshot' && submitted)return{phase:'active',rows:[],turn:{}};
  });
  r.media.listen=async cb=>{callback=cb;captures++;};
  try{
    await r.controller.open(scope,{});await r.controller.start();
    await callback('wav-audio',null,101);
    assert.equal(r.controller.state.stage,'transcribing');assert.equal(captures,1);
    await r.poll();assert.equal(r.controller.state.stage,'transcribing');assert.equal(captures,1);
    await r.poll();
    assert.equal(r.controller.state.stage,'listening');assert.equal(captures,2);
    assert.equal(r.requests.filter(x=>x.operation==='turn').length,1);
  }finally{await r.controller.end();}
});

test('ignored noise resumes listening once and the next utterance uses the next sequence',async()=>{
  let latest;
  const r=rig(body=>{
    if(body.operation==='turn')latest={phase:body.sequence===1?'ignored':'thinking',
      ignore_reason:body.sequence===1?'non_speech_annotation':undefined,turn_id:body.turn_id,sequence:body.sequence};
    if(latest && ['turn','snapshot'].includes(body.operation))return{phase:'active',turn:latest,rows:[]};
  });
  try{
    await r.controller.open(scope,{});await r.controller.start();await r.say();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(r.controller.state.stage,'listening');assert.equal(r.controller.state.error,'');
    assert.equal(r.controller.state.active,true);assert.deepEqual(r.controller.state.rows,[]);
    assert.equal(r.events.filter(x=>x==='listen').length,2);
    const ignored=latest;
    await r.poll();await r.poll();
    assert.equal(r.events.filter(x=>x==='listen').length,2);
    assert.equal(r.requests.filter(x=>x.operation==='speech').length,0);
    await r.say();assert.equal(r.controller.state.stage,'thinking');
    assert.deepEqual(r.requests.filter(x=>x.operation==='turn').map(x=>x.sequence),[1,2]);
    latest=ignored;await r.poll();
    assert.equal(r.controller.state.turn.sequence,2);
    assert.equal(r.controller.state.stage,'thinking');
    assert.equal(r.events.filter(x=>x==='listen').length,2);
  }finally{await r.controller.end();}
});

test('an older upload reply cannot rewind ignored cloud input or prevent unmuting',async()=>{
  const upload=deferred();let latest;
  const r=rig(body=>{
    if(body.operation==='turn'){
      latest={phase:'ignored',ignore_reason:'no_speech',turn_id:body.turn_id,sequence:body.sequence};
      return upload.promise;
    }
    if(body.operation==='snapshot' && latest)return{phase:'active',turn:latest,rows:[]};
  });
  try{
    await r.controller.open(scope,{});await r.controller.start();
    const sending=r.say();await new Promise(resolve=>setImmediate(resolve));
    await r.poll();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(r.events.filter(x=>x==='listen').length,2);
    await r.controller.mute();
    upload.resolve({phase:'active',turn:{...latest,phase:'transcribing'},rows:[]});
    await sending;await r.poll();
    await r.controller.mute();
    assert.equal(r.controller.state.muted,false);
    assert.equal(r.controller.state.stage,'listening');
    assert.equal(r.events.filter(x=>x==='listen').length,3);
  }finally{upload.resolve({phase:'active',turn:latest,rows:[]});await r.controller.end();}
});

test('a late turn reply from an ended call cannot update or speak in a redialled call',async()=>{
  const firstTurn=deferred();let submitted;
  const r=rig(body=>{
    if(body.operation==='turn' && !submitted){submitted=body;return firstTurn.promise;}
  });
  r.media.play=async()=>{r.events.push('play');};
  await r.controller.open(scope,{});await r.controller.start();
  const staleSubmission=r.say();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(r.controller.state.stage,'transcribing');
  await r.controller.end();

  const nextScope={...scope,session_id:'s2',context_generation:2};
  await r.controller.open(nextScope,{});await r.controller.start();
  assert.equal(r.controller.state.stage,'listening');
  firstTurn.resolve({phase:'active',rows:[],turn:{
    turn_id:submitted.turn_id,sequence:submitted.sequence,phase:'complete',
    answer:'stale answer',speech_segments:['stale answer'],
  }});
  await staleSubmission;
  await new Promise(resolve=>setImmediate(resolve));

  assert.equal(r.controller.state.stage,'listening');
  assert.equal(r.controller.state.turn?.answer,undefined);
  assert.equal(r.events.includes('play'),false);
  assert.equal(r.requests.filter(body=>body.operation==='speech').length,0);
  await r.controller.end();
});

for(const boundary of ['muted','background','hangup']){
  test(`ignored noise cannot reopen the microphone across ${boundary}`,async()=>{
    let latest,pending;
    const r=rig(body=>{
      if(body.operation==='turn')latest={phase:'thinking',turn_id:body.turn_id,sequence:body.sequence};
      if(body.operation==='snapshot' && latest){pending=deferred();return pending.promise;}
      if(body.operation==='turn')return{phase:'active',turn:latest,rows:[]};
    });
    try{
      await r.controller.open(scope,{});await r.controller.start();await r.say();
      const polling=r.poll();await new Promise(resolve=>setImmediate(resolve));
      if(boundary==='muted')await r.controller.mute();
      if(boundary==='background')r.controller.pauseForBackground();
      if(boundary==='hangup')await r.controller.end();
      pending.resolve({phase:'active',turn:{...latest,phase:'ignored',ignore_reason:'non_speech_annotation'},rows:[]});
      await polling;
      assert.equal(r.events.filter(x=>x==='listen').length,1);
      assert.equal(r.requests.filter(x=>x.operation==='speech').length,0);
      assert.equal(r.controller.state.stage,boundary==='hangup'?'ended':'paused');
    }finally{await r.controller.end();}
  });
}

test('unknown camera close blocks speech admission until the bound camera is confirmed off',async()=>{
  let broken=true;
  const r=rig(body=>{if(body.operation==='camera' && body.enabled===false && broken)throw Error('network_lost');});
  await r.controller.open(scope,{});await r.controller.start();await r.controller.video(true);
  await r.controller.video(false);assert.equal(r.controller.state.cameraOffPending,true);
  await r.say();assert.equal(r.requests.filter(x=>x.operation==='turn').length,0);
  broken=false;await r.controller.listen();assert.equal(r.controller.state.cameraOffPending,false);
  await r.say();assert.equal(r.requests.filter(x=>x.operation==='turn').length,1);await r.controller.end();
});

test('unknown hangup keeps the original binding and retries the same end instead of starting a call',async()=>{
  let broken=true;
  const r=rig(body=>{if(body.operation==='end' && broken)throw Error('network_lost');});
  await r.controller.open(scope,{});await r.controller.start();await r.controller.end();
  assert.equal(r.controller.state.active,true);assert.equal(r.controller.state.endUnconfirmed,true);
  await r.controller.start();assert.equal(r.requests.filter(x=>x.operation==='start').length,1);
  broken=false;await r.controller.end();assert.equal(r.controller.state.active,false);
  const ends=r.requests.filter(x=>x.operation==='end');assert.deepEqual(ends[0],ends[1]);
});

test('background during a camera permission prompt confirms off before resuming the same call',async()=>{
  const r=rig(),permission=deferred();await r.controller.open(scope,{});await r.controller.start();
  r.media.camera=()=>permission.promise;
  const opening=r.controller.video(true);r.controller.pauseForBackground();
  assert.equal(r.controller.state.cameraOffPending,true);
  permission.resolve();await opening;await r.controller.listen();
  assert.equal(r.controller.state.video,false);assert.equal(r.controller.state.cameraOffPending,false);
  assert.ok(r.requests.filter(x=>x.operation==='camera').every(x=>x.enabled===false));
  assert.equal(r.requests.filter(x=>x.operation==='start').length,1);await r.controller.end();
});

test('refused camera permission keeps voice listening and explains the denied camera',async()=>{
  const r=rig();await r.controller.open(scope,{});await r.controller.start();
  r.media.camera=async()=>{throw new DOMException('Permission denied','NotAllowedError');};
  await r.controller.video(true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(r.controller.state.active,true);
  assert.equal(r.controller.state.video,false);
  assert.equal(r.controller.state.cameraOffPending,false);
  assert.equal(r.controller.state.stage,'listening','camera refusal cannot pause an existing voice conversation');
  assert.equal(r.controller.state.error,'call_camera_permission_denied');
  assert.ok(r.requests.filter(body=>body.operation==='camera').every(body=>body.enabled===false));
  await r.controller.end();
});

test('hangup waits for uncertain startup and then closes that exact call id',async()=>{
  const accepted=deferred(),r=rig(body=>body.operation==='start'?accepted.promise:undefined);
  await r.controller.open(scope,{});const starting=r.controller.start();const ending=r.controller.end();
  assert.equal(r.controller.state.stage,'ending');assert.equal(r.requests.filter(x=>x.operation==='end').length,0);
  accepted.resolve({phase:'active',camera:{state:'off',enabled:false}});await starting;await ending;
  assert.equal(r.controller.state.stage,'ended');assert.equal(r.events.filter(x=>x==='listen').length,0);
  assert.equal(r.requests.find(x=>x.operation==='start').call_id,r.requests.find(x=>x.operation==='end').call_id);
});

test('a pending camera from an ended call cannot block or close a new call',async()=>{
  const r=rig(),oldPermission=deferred(),newPermission=deferred();let cameraCalls=0,cameraStops=0;
  r.media.camera=()=>++cameraCalls===1?oldPermission.promise:newPermission.promise;
  r.media.stopCamera=()=>cameraStops++;
  await r.controller.open(scope,{});await r.controller.start();
  const oldOpening=r.controller.video(true);
  await r.controller.end();await r.controller.open(scope,{});await r.controller.start();
  r.controller.pauseForBackground();const resuming=r.controller.listen();
  await new Promise(resolve=>setImmediate(resolve));
  try{
    assert.equal(r.controller.state.cameraOffPending,false);
    assert.equal(r.controller.state.stage,'listening');
    await resuming;
    const newOpening=r.controller.video(true),stopsBefore=cameraStops;
    oldPermission.reject(Error('old_permission_denied'));await oldOpening;
    assert.equal(cameraStops,stopsBefore);
    await r.controller.video(true);assert.equal(cameraCalls,2);
    newPermission.resolve();await newOpening;
    assert.equal(r.controller.state.video,true);
    const starts=r.requests.filter(x=>x.operation==='start');
    assert.notEqual(starts[0].call_id,starts[1].call_id);
    assert.equal(r.requests.filter(x=>x.operation==='camera' && x.enabled).length,1);
    assert.equal(r.requests.find(x=>x.operation==='camera' && x.enabled).call_id,starts[1].call_id);
  }finally{oldPermission.resolve();newPermission.resolve();await oldOpening;await resuming;await r.controller.end();}
});
test('unknown fields and missing binding key cannot cross the proxy',()=>{
  const base={...scope,client_id:'client',operation:'context'};
  assert.equal(prepareCallOperation(base).connection_id,undefined);
  const started=prepareCallOperation({...base,operation:'start',connection_key:'k1',generation:'g1',
    revision:'r1',call_id:'call-1',video_requested:true});
  assert.equal(started.video_requested,true);
  for(const k of ['owner_id','url','api_key'])assert.throws(()=>prepareCallOperation({...base,[k]:'bad'}));
  assert.throws(()=>prepareCallOperation({...base,operation:'snapshot'}));
  assert.throws(()=>prepareCallOperation({...base,operation:'save_profile',profile:{}}));
});
test('proxy pins existing Remote connection and redacts upstream errors',async()=>{
  const calls=[];const connection={id:'local',enabled:true};
  const proxy=createCallProxy({registry:{get:()=>connection,active:()=>connection},gateway:{fromInstance:'wb',request:async(path,init,id)=>{
    calls.push({path,init,id});return new Response(JSON.stringify({ok:true,protocol:1,api_key:'never-output',profile:{voice:'private'},targets:[{model:'private'}]}),{headers:{'content-type':'application/json'}});}},connectionKeyFor:()=> 'k1',enabled:true});
  const result={status(n){this.statusCode=n;return this;},set(){return this;},json(body){this.body=body;return this;}};
  await proxy({headers:{'content-type':'application/json'},body:{...scope,client_id:'client',operation:'context'}},result);
  assert.equal(result.statusCode,200);assert.equal(new URL(calls[0].path,'http://local').pathname,'/api/v1/call/context');assert.equal(calls[0].init.method,'GET');assert.equal(calls[0].init.body,undefined);assert.equal(calls[0].id,'local');
  assert.equal(result.body.api_key,undefined);assert.equal(result.body.profile,undefined);assert.equal(result.body.targets,undefined);assert.equal(result.body.connection_key,'k1');
});

test('disabled call flag hides availability and blocks the proxy immediately in-process',async()=>{
  assert.equal(callEnabled({}, 'hashi3'), true);
  assert.equal(callEnabled({}, 'hashi4'), true);
  const env={HASHI_WORKBENCH_CALL:'1'};
  assert.equal(callEnabled(env),true);
  env.HASHI_WORKBENCH_CALL='0';
  assert.equal(callEnabled(env),false);
  const proxy=createCallProxy({enabled:()=>callEnabled(env)});
  const result={status(n){this.statusCode=n;return this;},set(){return this;},json(body){this.body=body;return this;}};
  await proxy({headers:{},body:{}},result);
  assert.equal(result.statusCode,503);
  assert.equal(result.body.error_code,'call_disabled');
});

test('proxy records exact upstream and local rejection without recording request content',async()=>{
  const rows=[];
  const debugLog={record(event,details,options){rows.push({event,...details,correlation_id:options?.correlationId});}};
  const connection={id:'local',enabled:true};
  const proxy=createCallProxy({enabled:true,debugLog,registry:{get:()=>connection,active:()=>connection},connectionKeyFor:()=> 'k1',
    gateway:{fromInstance:'wb',request:async()=>new Response(JSON.stringify({ok:false,error_code:'call_camera_off',private_detail:'private-response'}),{status:409,headers:{'content-type':'application/json'}})}});
  const reply=()=>({status(n){this.statusCode=n;return this;},set(){return this;},json(body){this.body=body;return this;}});
  const req={headers:{'content-type':'application/json'},hashiCorrelationId:'corr-1',body:{...scope,client_id:'client',connection_key:'k1',generation:'g1',call_id:'call-1',operation:'observe',frame_sequence:1,image_b64:'private-image',captured_at:'now'}};
  const upstream=reply();await proxy(req,upstream);
  const failure=rows.find(x=>x.event==='call.proxy.completed');
  assert.equal(failure?.error_code,'call_camera_off');assert.equal(failure?.status,409);
  assert.equal(failure?.call_id,'call-1');assert.equal(failure?.operation,'observe');assert.equal(failure?.correlation_id,'corr-1');
  assert.ok(!JSON.stringify(rows).includes('private-image'));assert.ok(!JSON.stringify(rows).includes('private-response'));
  const disabled=createCallProxy({enabled:false,debugLog});const local=reply();await disabled(req,local);
  assert.equal(rows.at(-1).error_code,'call_disabled');assert.equal(rows.at(-1).status,503);
});
test('a global Call opt-out blocks new work for every connection and still permits cleanup',async()=>{
  const env={HASHI_WORKBENCH_CALL:'1',HASHI_WORKBENCH_CALL_CONNECTIONS:'hashi2'};
  assert.equal(callEnabled(env,'hashi2'),true);
  assert.equal(callEnabled(env,'hashi4'),true);
  assert.equal(callEnabled(env),true);
  const disabledEnv={HASHI_WORKBENCH_CALL:'0'};
  const calls=[],connections=new Map(['hashi2','hashi4'].map(id=>[id,{id,enabled:true}]));
  const proxy=createCallProxy({enabled:id=>callEnabled(disabledEnv,id),
    registry:{get:id=>connections.get(id),active:()=>connections.get('hashi2')},
    gateway:{fromInstance:'wb',request:async(_path,_init,id)=>{
      calls.push(id);return new Response(JSON.stringify({ok:true}),{headers:{'content-type':'application/json'}});
    }},connectionKeyFor:()=> 'k1'});
  const reply=()=>({status(n){this.statusCode=n;return this;},set(){return this;},json(body){this.body=body;return this;}});
  const request={headers:{'content-type':'application/json'},body:{...scope,client_id:'client',operation:'context',connection_id:'hashi4'}};
  const denied=reply();await proxy(request,denied);
  assert.equal(denied.statusCode,503);assert.equal(denied.body.error_code,'call_disabled');assert.deepEqual(calls,[]);
  const ended=reply();await proxy({...request,body:{...request.body,operation:'end',connection_key:'k1',generation:'g1',call_id:'call-1'}},ended);
  assert.equal(ended.statusCode,200);assert.deepEqual(calls,['hashi4']);
});

function soundRig(onRequest) {
  const sounds=[];
  const feedback={prepare(){},connecting(){sounds.push('dial');},stopConnecting(){sounds.push('stop');},
    connected(){sounds.push('connected');},ended(){sounds.push('ended');},failed(error){sounds.push(error.message==='call_busy'?'busy':'failure');},close(){sounds.push('close');}};
  return {...rig(onRequest,feedback),sounds};
}

test('video Call primes both devices and rings while context is still loading',async()=>{
  const waiting=deferred(),r=soundRig(body=>body.operation==='context'?waiting.promise:undefined);
  const denied=new DOMException('private camera label','NotAllowedError');
  r.media.prime=({camera})=>{
    r.events.push(`prime:${camera}`);
    return {
      audio:Promise.resolve({ok:true}),
      camera:Promise.resolve({ok:false,error:denied}),
    };
  };
  r.controller.prepare({camera:true});
  const opening=r.controller.open(scope,{},true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(r.events.filter(x=>x.startsWith('prime:')),['prime:true']);
  assert.equal(r.controller.state.stage,'connecting');
  assert.deepEqual(r.sounds,['dial']);
  waiting.resolve(context);
  assert.equal(await opening,true);
  await r.controller.start(true);
  assert.equal(r.controller.state.active,true);
  assert.equal(r.controller.state.stage,'listening');
  assert.equal(r.controller.state.video,false);
  assert.equal(r.controller.state.error,'call_camera_permission_denied');
  const starts=r.requests.filter(x=>x.operation==='start');
  assert.equal(starts.length,1);
  assert.equal(starts[0].video_requested,false);
  assert.equal(r.requests.filter(x=>x.operation==='camera').length,0);
  assert.ok(r.sounds.indexOf('stop')<r.sounds.indexOf('connected'));
  await r.controller.end();
});

test('video Call waits for the prepared camera before starting the Agent opening',async()=>{
  const cameraReady=deferred(),r=soundRig(body=>body.operation==='start'?{phase:'active',rows:[],
    turn:{turn_id:'opening-call-1',sequence:0,kind:'opening',phase:'thinking'}}:undefined);
  r.media.prime=()=>({
    audio:Promise.resolve({ok:true}),
    camera:cameraReady.promise,
  });
  r.controller.prepare({camera:true});
  await r.controller.open(scope,{},true);
  const starting=r.controller.start(true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(r.requests.filter(x=>x.operation==='start').length,0);
  assert.deepEqual(r.sounds,['dial']);

  cameraReady.resolve({ok:true,stream:{id:'camera-1'}});
  assert.equal(await starting,true);
  const startRequest=r.requests.find(x=>x.operation==='start');
  assert.equal(startRequest.video_requested,true);
  assert.ok(r.requests.some(x=>x.operation==='observe'),
    'the first frame is uploaded while the opening remains in progress');
  await r.controller.end();
});

test('video Call enables, disables, and re-enables the camera on one call binding',async()=>{
  const r=rig();
  r.media.prime=()=>({
    audio:Promise.resolve({ok:true}),
    camera:Promise.resolve({ok:true,stream:{id:'camera-1'}}),
  });
  r.controller.prepare({camera:true});
  await r.controller.open(scope,{},true);
  await r.controller.start(true);
  assert.equal(r.controller.state.video,true);
  await r.controller.video(false);
  await r.controller.video(true);
  const starts=r.requests.filter(x=>x.operation==='start');
  const cameras=r.requests.filter(x=>x.operation==='camera');
  assert.equal(starts.length,1);
  assert.equal(starts[0].video_requested,true);
  assert.deepEqual(cameras.map(x=>x.enabled),[true,false,true]);
  assert.ok(cameras.every(x=>x.call_id===starts[0].call_id));
  await r.controller.end();
});

test('authoritative video fallback turns off local preview but keeps the voice call active',async()=>{
  let fallback=false;
  const r=rig(body=>{
    if(body.operation==='snapshot' && fallback)return{ok:true,phase:'active',rows:[],turn:{},
      camera:{state:'off',enabled:false,reason:'startup_unavailable'}};
  });
  r.media.stopCamera=reason=>r.events.push(`stopCamera:${reason}`);
  await r.controller.open(scope,{});
  await r.controller.start();
  await r.controller.video(true);
  assert.equal(r.controller.state.video,true);

  fallback=true;
  await r.poll();
  assert.equal(r.controller.state.active,true);
  assert.equal(r.controller.state.video,false);
  assert.equal(r.controller.state.cameraStatus.reason,'startup_unavailable');
  assert.equal(r.controller.state.error,'call_camera_temporarily_unavailable');
  assert.ok(r.events.includes('stopCamera:camera_unavailable'));
  await r.controller.end();
});

test('a snapshot predating camera enable cannot tear down the new preview',async()=>{
  const snapshot=deferred(),started=deferred(),observations=[];let block=false;
  const diagnostics=createCallDiagnostics({makeId:()=> 'media-1',
    emit:(event,details)=>observations.push({event,...details})});
  const r=rig(body=>{
    if(body.operation==='snapshot' && block){started.resolve();return snapshot.promise;}
  },undefined,diagnostics);
  r.media.stopCamera=reason=>r.events.push(`stopCamera:${reason}`);
  await r.controller.open(scope,{});
  await r.controller.start();
  block=true;
  const polling=r.poll();
  await started.promise;
  assert.equal(await r.controller.video(true),true);
  assert.equal(r.controller.state.video,true);

  snapshot.resolve({ok:true,phase:'active',rows:[],turn:{},
    camera:{state:'off',enabled:false,epoch:2,reason:'startup_unavailable'}});
  await polling;

  assert.equal(r.controller.state.video,true);
  assert.ok(!r.events.includes('stopCamera:camera_unavailable'));
  const ignored=observations.find(row=>row.event==='call.camera.authoritative_stale_ignored');
  assert.equal(ignored?.response_camera_state,'off');
  assert.equal(ignored?.response_camera_reason,'startup_unavailable');
  assert.equal(ignored?.response_camera_epoch,2);
  await r.controller.end();
});

test('a late ignored upload confirms its original capture without replacing a manual recording',async()=>{
  let submitted,callback,captures=0,snapshots=0;
  const confirmations=[];
  const r=rig(body=>{
    if(body.operation==='turn'){submitted=body;throw Error('network_lost');}
    if(body.operation==='snapshot' && submitted)return{phase:'active',rows:[],turn:{
      sequence:submitted.sequence,turn_id:submitted.turn_id,phase:++snapshots===1?'transcribing':'ignored'}};
  });
  r.media.listen=async cb=>{callback=cb;captures++;};
  r.media.confirmInput=(hasSpeech,capture)=>confirmations.push({hasSpeech,capture});
  try{
    await r.controller.open(scope,{});await r.controller.start();
    await callback('wav-audio',null,101);
    assert.equal(r.controller.state.stage,'transcribing');assert.equal(captures,1);
    await r.poll();assert.equal(r.controller.state.stage,'transcribing');assert.equal(captures,1);
    await r.poll();await r.poll();
    assert.deepEqual(confirmations,[{hasSpeech:false,capture:101}]);
    assert.equal(captures,2,'the accepted verdict restarted exactly one recording');
    assert.equal(r.controller.state.stage,'listening');
  }finally{await r.controller.end();}
});

test('call sounds follow connection and confirmed hangup without changing the media turn',async()=>{
  const waiting=deferred(),r=soundRig(body=>body.operation==='start'?waiting.promise:undefined);
  await r.controller.open(scope,{});const start=r.controller.start();
  assert.ok(r.sounds.includes('dial'));assert.ok(!r.sounds.includes('connected'));
  waiting.resolve({phase:'active'});await start;
  assert.ok(r.sounds.indexOf('stop')<r.sounds.indexOf('connected'));
  assert.equal(r.events.filter(x=>x==='listen').length,1);
  await r.controller.end();await r.controller.end();
  assert.equal(r.sounds.filter(x=>x==='ended').length,1);
  assert.equal(r.requests.filter(x=>x.operation==='turn').length,0);
});

test('cancelling during connection stops ringing and cannot play a late connected cue',async()=>{
  const waiting=deferred(),r=soundRig(body=>body.operation==='start'?waiting.promise:undefined);
  await r.controller.open(scope,{});const start=r.controller.start(),end=r.controller.end();
  assert.ok(r.sounds.includes('stop'));
  waiting.resolve({phase:'active'});await start;await end;
  assert.ok(!r.sounds.includes('connected'));assert.ok(!r.sounds.includes('ended'));
});

test('a rejected busy call stops ringing and uses the existing busy feedback',async()=>{
  const r=soundRig(body=>{if(body.operation==='start')throw Error('call_busy');});
  await r.controller.open(scope,{});await r.controller.start();
  assert.ok(r.sounds.includes('stop'));assert.ok(r.sounds.includes('busy'));
  assert.ok(!r.sounds.includes('connected'));await r.controller.end();
});

test('hangup feedback waits for confirmation and still plays once after a failed end retry',async()=>{
  let failEnd=true;
  const r=soundRig(body=>{if(body.operation==='end' && failEnd)throw Error('network_lost');});
  await r.controller.open(scope,{});await r.controller.start();await r.controller.end();
  assert.equal(r.controller.state.endUnconfirmed,true);assert.ok(!r.sounds.includes('ended'));
  failEnd=false;await r.controller.end();await r.controller.end();
  assert.equal(r.sounds.filter(x=>x==='ended').length,1);
});

test('dialing continues during microphone setup and connected feedback waits for actual readiness',async()=>{
  const r=soundRig(),device=deferred();r.media.listen=()=>device.promise;
  await r.controller.open(scope,{});const starting=r.controller.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(r.controller.state.stage,'openingMic');
  assert.ok(r.sounds.includes('dial'));assert.ok(!r.sounds.includes('stop'));assert.ok(!r.sounds.includes('connected'));
  device.resolve();await starting;
  assert.ok(r.sounds.indexOf('stop')<r.sounds.indexOf('connected'));await r.controller.end();
});
test('disabling call still allows the active media session to end',async()=>{
  const connection={id:'local',enabled:true};
  const proxy=createCallProxy({enabled:()=>false,registry:{get:()=>connection,active:()=>connection},
    gateway:{fromInstance:'wb',request:async()=>new Response(JSON.stringify({ok:true,phase:'ended'}),{headers:{'content-type':'application/json'}})},
    connectionKeyFor:()=> 'k1'});
  const result={status(n){this.statusCode=n;return this;},set(){return this;},json(body){this.body=body;return this;}};
  await proxy({headers:{'content-type':'application/json'},body:{...scope,client_id:'client',operation:'end',
    connection_key:'k1',generation:'g1',call_id:'call-1'}},result);
  assert.equal(result.statusCode,200);
  assert.equal(result.body.phase,'ended');
});
test('media request and HMAC upstream paths are excluded from body logging',()=>{
  assert.equal(containsPrivateRequestContent('/api/call/operation'),true);
  assert.equal(containsPrivateUpstreamContent('https://host/workbench/v1/proxy/api/v1/call/operation'),true);
});
test('all four active locales supply the same UI fields',()=>{
  const keys=Object.keys(getCallText('en')).sort();for(const lang of ['ja','zh-CN','zh-TW'])assert.deepEqual(Object.keys(getCallText(lang)).sort(),keys);
  assert.equal(getCallText('not-supported').open,getCallText('en').open);
});

test('an expired desktop intent after camera permission never admits direct Call',async()=>{
  const camera=deferred(),r=rig();let allowed=true;
  r.media.prime=()=>({camera:camera.promise});
  await r.controller.open(scope,{},true);
  const starting=r.controller.start(true,{admissionGuard:()=>allowed});
  allowed=false;camera.resolve({ok:true});
  try {await starting;assert.equal(r.requests.some(row=>row.operation==='start'),false);assert.ok(r.events.includes('close'));}
  finally {await r.controller.end();}
});

test('the final asynchronous desktop context check can cancel direct Call before admission',async()=>{
  const r=rig(),check=deferred();
  await r.controller.open(scope,{},true);
  const starting=r.controller.start(false,{admissionGuard:()=>true,beforeAdmission:()=>check.promise});
  await Promise.resolve();assert.equal(r.requests.some(row=>row.operation==='start'),false);
  check.resolve(false);await starting;
  assert.equal(r.requests.some(row=>row.operation==='start'),false);assert.ok(r.events.includes('close'));
});

test('filler cache keys isolate same-slot assets across languages and fall back when an old backend omits filler_locale',async()=>{
  const fetched=[],spoken=[],timers=new Map();let seq=0,poll=null,turn={},callback;
  const feedback={prepare(){},connecting(){},stopConnecting(){},connected(){},ended(){},failed(){},close(){},
    setCallActive(){}};
  const media={prepare(){},stopMic(){},stopPlayback(){},stopCamera(){},close(){},
    async listen(cb){callback=cb;},finish(){},
    async camera(){},async capture(){return{image_b64:'image',captured_at:'now'};},
    async play(asset){spoken.push(asset.text);}};
  let locale='zh-CN',localeOverride=null;
  const controller=createCallController({api:async body=>{
      if(body.operation==='filler'){fetched.push(body.slot);return{ready:true,media_type:'audio/wav',
        content_b64:'audio',text:`filler-${body.slot}`};}
      if(body.operation==='turn'){turn={sequence:body.sequence,turn_id:body.turn_id,phase:'thinking'};return turn;}
      if(body.operation==='context')return context;
      if(body.operation==='end')return{ok:true,phase:'ended',sequence:turn.sequence||0,turn,
        camera:{state:'off',enabled:false},rows:[],duration_seconds:1};
      return{ok:true,phase:'active',sequence:turn.sequence||0,turn,camera:{state:'off',enabled:false},
        rows:[],duration_seconds:1,...(localeOverride?{filler_locale:localeOverride}:{})};
    },media,feedback,makeId:()=>`id-${++seq}`,
    schedule:(fn,ms)=>{if([300,900,10000].includes(ms))poll=fn;else if(ms!==2000)queueMicrotask(fn);return 1;},
    cancelTimer(){},fillerSchedule:(fn,ms)=>{timers.set(`filler-${ms}`,fn);return `filler-${ms}`;},
    fillerCancel:id=>timers.delete(id),language:()=>locale});
  await controller.open(scope,{id:'lily'});await controller.start();
  let utterCount=0;
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  // Drain one utterance: poll to publish the thinking turn (which also
  // prefetches the bridge fillers), then play every armed filler stage.
  const utter=async()=>{
    // A fresh turn each utterance so filler slots never collide across turns.
    turn={sequence:++utterCount,turn_id:`t${utterCount}`,phase:'thinking'};
    await settle();
    await poll();await settle();
    for(;;){
      const entry=[...timers].find(([key])=>key.startsWith('filler-'));
      if(!entry)break;
      timers.delete(entry[0]);await entry[1]();await settle();
    }
  };
  // Turn 1: an old backend that omits filler_locale; the cache keys on the call
  // locale, so each rotation stage is fetched exactly once and spoken.
  await callback('wav-audio');await utter();
  const firstSlots=fetched.slice();
  assert.ok(firstSlots.length>=1,'the fallback locale fetches its slots');
  assert.deepEqual(spoken.slice(0,fetched.length),firstSlots.map(slot=>`filler-${slot}`));
  // Turn 2: the backend reports the caller switched language mid-call. The new
  // locale must fetch under its own keys and never serve the old language's
  // cached audio for the same slot.
  localeOverride='en';
  const fetchedBeforeEn=fetched.length;
  await callback('wav-audio');await utter();
  const enFetches=fetched.slice(fetchedBeforeEn);
  assert.ok(enFetches.length>=1,'the new locale fetches its slots');
  const spokenBeforeEn=spoken.slice();
  for(const slot of enFetches)assert.ok(!spokenBeforeEn.includes(`filler-${slot}`) || !firstSlots.includes(slot),
    'the new locale refetches instead of serving the old language cache');
  // Turn 3: back under the call locale. The cached entries survived the switch,
  // so a slot already cached for this locale is reused; only stages whose slots
  // were never cached under this locale may fetch again.
  localeOverride=null;locale='zh-CN';
  const fetchedBefore=fetched.length;
  await callback('wav-audio');await utter();
  const zhFetches=fetched.slice(fetchedBefore);
  for(const slot of zhFetches)assert.ok(!firstSlots.includes(slot),
    'returning to the original locale never refetches a slot it already cached');
  await controller.end();
});

test('the first snapshot after a mid-call language switch prefetches and plays the new locale, never the old cache',async()=>{
  const fetched=[],spoken=[],timers=new Map();let seq=0,poll=null,turn={},callback;
  const feedback={prepare(){},connecting(){},stopConnecting(){},connected(){},ended(){},failed(){},close(){},
    setCallActive(){}};
  const media={prepare(){},stopMic(){},stopPlayback(){},stopCamera(){},close(){},
    async listen(cb){callback=cb;},finish(){},
    async camera(){},async capture(){return{image_b64:'image',captured_at:'now'};},
    async play(asset){spoken.push(asset.text);}};
  // The call starts in zh-CN without any backend override; the backend then
  // reports the caller switched to en on the next turn.
  let localeOverride=null;
  const controller=createCallController({api:async body=>{
      if(body.operation==='filler'){
        fetched.push({slot:body.slot,locale:body.locale});
        return{ready:true,media_type:'audio/wav',content_b64:'audio',
          locale:body.locale,text:`filler-${body.locale}-${body.slot}`};
      }
      if(body.operation==='turn'){turn={sequence:body.sequence,turn_id:body.turn_id,phase:'thinking'};return turn;}
      if(body.operation==='context')return context;
      if(body.operation==='end')return{ok:true,phase:'ended',sequence:turn.sequence||0,turn,
        camera:{state:'off',enabled:false},rows:[],duration_seconds:1};
      return{ok:true,phase:'active',sequence:turn.sequence||0,turn,camera:{state:'off',enabled:false},
        rows:[],duration_seconds:1,...(localeOverride?{filler_locale:localeOverride}:{})};
    },media,feedback,makeId:()=>`id-${++seq}`,
    schedule:(fn,ms)=>{if([300,900,10000].includes(ms))poll=fn;else if(ms!==2000)queueMicrotask(fn);return 1;},
    cancelTimer(){},fillerSchedule:(fn,ms)=>{timers.set(`filler-${ms}`,fn);return `filler-${ms}`;},
    fillerCancel:id=>timers.delete(id),language:()=>'zh-CN'});
  await controller.open(scope,{id:'lily'});await controller.start();
  let utterCount=0;
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const utter=async()=>{
    turn={sequence:++utterCount,turn_id:`t${utterCount}`,phase:'thinking'};
    await settle();
    await poll();await settle();
    for(;;){
      const entry=[...timers].find(([key])=>key.startsWith('filler-'));
      if(!entry)break;
      timers.delete(entry[0]);await entry[1]();await settle();
    }
  };
  // Turn 1 under the call locale: the baseline cache is populated for zh-CN.
  await callback('wav-audio');await utter();
  const zhFetched=fetched.length,zhSpoken=spoken.length;
  assert.ok(zhFetched>=1,'the call locale populates its cache first');
  // Turn 2: the backend reports the switch to en. The reset must not wipe the
  // locale, so this turn's first snapshot prefetches under en.
  localeOverride='en';
  await callback('wav-audio');await utter();
  const enFetched=fetched.slice(zhFetched);
  assert.ok(enFetched.length>=1,'the switched locale fetches instead of reusing the old cache');
  for(const row of enFetched){
    assert.equal(row.locale,'en','the filler request names the new locale');
    assert.ok(spoken.includes(`filler-en-${row.slot}`),`the new locale's audio is played, not the old one: slot ${row.slot}`);
  }
  // The old language's cached audio may still serve later zh-CN turns, but it
  // must never have been played during this en turn: every spoken asset from
  // the switch onward is an en asset.
  const enSpoken=spoken.slice(zhSpoken).filter(text=>text.startsWith('filler-'));
  assert.ok(enSpoken.length>=1 && enSpoken.every(text=>text.startsWith('filler-en-')),
    'nothing from the old-locale cache plays under the new locale');
  await controller.end();
});

test('a mismatched filler receipt (filler_locale zh-CN on an en turn) is neither cached nor played',async()=>{
  const fetched=[],spoken=[],timers=new Map();let seq=0,poll=null,turn={},callback;
  const feedback={prepare(){},connecting(){},stopConnecting(){},connected(){},ended(){},failed(){},close(){},
    setCallActive(){}};
  const media={prepare(){},stopMic(){},stopPlayback(){},stopCamera(){},close(){},
    async listen(cb){callback=cb;},finish(){},
    async camera(){},async capture(){return{image_b64:'image',captured_at:'now'};},
    async play(asset){spoken.push(asset.text);}};
  // The call runs in en, but the backend synthesizes the filler in zh-CN and
  // echoes that language on the receipt as filler_locale.
  const controller=createCallController({api:async body=>{
      if(body.operation==='filler'){fetched.push({slot:body.slot,locale:body.locale});
        return{ready:true,media_type:'audio/wav',content_b64:'audio',
          filler_locale:'zh-CN',text:'filler-zh-CN'};}
      if(body.operation==='turn'){turn={sequence:body.sequence,turn_id:body.turn_id,phase:'thinking'};return turn;}
      if(body.operation==='context')return context;
      if(body.operation==='end')return{ok:true,phase:'ended',sequence:turn.sequence||0,turn,
        camera:{state:'off',enabled:false},rows:[],duration_seconds:1};
      return{ok:true,phase:'active',sequence:turn.sequence||0,turn,camera:{state:'off',enabled:false},
        rows:[],duration_seconds:1};
    },media,feedback,makeId:()=>`id-${++seq}`,
    schedule:(fn,ms)=>{if([300,900,10000].includes(ms))poll=fn;else if(ms!==2000)queueMicrotask(fn);return 1;},
    cancelTimer(){},fillerSchedule:(fn,ms)=>{timers.set(`filler-${ms}`,fn);return `filler-${ms}`;},
    fillerCancel:id=>timers.delete(id),language:()=>'en'});
  await controller.open(scope,{id:'lily'});await controller.start();
  turn={sequence:1,turn_id:'t1',phase:'thinking'};
  await new Promise(resolve=>setImmediate(resolve));
  await poll();await new Promise(resolve=>setImmediate(resolve));
  // Fire every armed filler stage: each fetch returns a zh-CN receipt under
  // the en turn, so nothing may be spoken. A mismatched receipt never advances
  // the stage, so the controller re-arms; bound the drain to a few retries.
  for(let attempt=0;attempt<6;attempt++){
    const entry=[...timers].find(([key])=>key.startsWith('filler-'));
    if(!entry)break;
    timers.delete(entry[0]);await entry[1]();await new Promise(resolve=>setImmediate(resolve));
  }
  assert.ok(fetched.length>=1,'the en turn does request its filler audio');
  assert.ok(fetched.every(row=>row.locale==='en'),'the request is still made under the active en locale');
  assert.deepEqual(spoken,[],'the mismatched zh-CN audio is never played');
  // The receipt must also not have entered the en cache: a later en turn whose
  // receipt matches still fetches fresh instead of serving the poisoned entry.
  fetched.length=0;
  turn={sequence:2,turn_id:'t2',phase:'thinking'};
  await new Promise(resolve=>setImmediate(resolve));
  await poll();await new Promise(resolve=>setImmediate(resolve));
  for(let attempt=0;attempt<6;attempt++){
    const entry=[...timers].find(([key])=>key.startsWith('filler-'));
    if(!entry)break;
    timers.delete(entry[0]);await entry[1]();await new Promise(resolve=>setImmediate(resolve));
  }
  assert.ok(fetched.length>=1,'the mismatched receipt never entered the en cache');
  assert.deepEqual(spoken,[],'the mismatched zh-CN audio is still never played');
  await controller.end();
});

test('controller archives each spoken segment independently without colliding with user transcript on the same turnId',async()=>{
  let turn={sequence:1,turn_id:'t1',phase:'complete',text:'hello',speech_segments:['first','second']};
  const r=rig(body=>{
    if(body.operation==='speech')return{ok:true,ready:true,mime_type:'audio/wav',audio_b64:'QQ=='};
    if(body.operation==='snapshot')return{ok:true,phase:'active',sequence:turn.sequence,turn,camera:{state:'off',enabled:false},rows:[],duration_seconds:1};
  });
  await r.controller.open(scope,{id:'lily'});await r.controller.start();
  await r.poll();
  for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(r.controller.state.playingIndex,-1);
  assert.deepEqual(
    r.controller.state.captionHistory.map(item=>({id:item.id,role:item.role,text:item.text,segmentIndex:item.segmentIndex})),
    [
      {id:'user-t1',role:'user',text:'hello',segmentIndex:null},
      {id:'agent-t1-0',role:'agent',text:'first',segmentIndex:0},
      {id:'agent-t1-1',role:'agent',text:'second',segmentIndex:1},
    ],
  );
  // Entering turn 2 preserves both agent segments in captionHistory.
  turn={sequence:2,turn_id:'t2',phase:'transcribing',text:'next',speech_segments:[]};
  await r.poll();
  assert.deepEqual(r.controller.state.captionHistory.map(item=>item.text),['hello','first','second','next']);
  await r.controller.end();
});

test('controller stopSpeech archives only the currently playing segment, clears playingIndex and marks the turn interrupted',async()=>{
  const firstAudio=deferred();
  let turn={sequence:1,turn_id:'t1',phase:'complete',text:'hello',speech_segments:['first','second']};
  const r=rig(body=>{
    if(body.operation==='speech')return{ok:true,ready:true,mime_type:'audio/wav',audio_b64:'QQ=='};
    if(body.operation==='snapshot')return{ok:true,phase:'active',sequence:turn.sequence,turn,camera:{state:'off',enabled:false},rows:[],duration_seconds:1};
  });
  r.media.play=async(_asset,onStart)=>{onStart?.();await firstAudio.promise;};
  await r.controller.open(scope,{id:'lily'});await r.controller.start();
  await r.poll();
  for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(r.controller.state.playingIndex,0,'segment 0 is currently playing');
  r.controller.stopSpeech();
  assert.equal(r.controller.state.playingIndex,-1,'stopSpeech clears public playingIndex');
  assert.equal(r.controller.state.interruptedTurnId,'t1','stopSpeech marks the turn interrupted');
  assert.deepEqual(
    r.controller.state.captionHistory.map(item=>({id:item.id,text:item.text})),
    [{id:'user-t1',text:'hello'},{id:'agent-t1-0',text:'first'}],
    'only the started segment is archived; the unplayed second segment is excluded',
  );
  firstAudio.resolve();
  await r.controller.end();
});

test('controller stopSpeech during next-segment decode before onStarted does not archive the unstarted segment',async()=>{
  const secondDecoding=deferred();
  let playCalls=0;
  let turn={sequence:1,turn_id:'t1',phase:'complete',text:'hello',speech_segments:['first','second']};
  const r=rig(body=>{
    if(body.operation==='speech')return{ok:true,ready:true,mime_type:'audio/wav',audio_b64:'QQ=='};
    if(body.operation==='snapshot')return{ok:true,phase:'active',sequence:turn.sequence,turn,camera:{state:'off',enabled:false},rows:[],duration_seconds:1};
  });
  r.media.play=async(_asset,onStart)=>{
    playCalls++;
    if(playCalls===1){onStart?.();return;}
    // Segment 2 is still decoding audio: onStart has NOT fired yet.
    await secondDecoding.promise;
  };
  await r.controller.open(scope,{id:'lily'});await r.controller.start();
  await r.poll();
  for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(playCalls,2,'segment 2 has entered media.play() decode');
  assert.equal(r.controller.state.playingIndex,-1,'playingIndex stays -1 until onStart actually fires');
  r.controller.stopSpeech();
  assert.equal(r.controller.state.playingIndex,-1);
  assert.equal(r.controller.state.interruptedTurnId,'t1');
  assert.deepEqual(
    r.controller.state.captionHistory.map(item=>item.text),
    ['hello','first'],
    'unstarted segment 2 is never archived as spoken when interrupted during decode',
  );
  secondDecoding.resolve();
  await r.controller.end();
});

