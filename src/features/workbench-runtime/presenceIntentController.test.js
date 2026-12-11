import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as next} from 'node:timers/promises';
import {createPresenceIntentController,validPresenceIntent,presenceMediaSnapshot} from './presenceIntentController.js';
function fixture({deferOpen=false}={}) {
  let clock=Date.now(),starts=0,opened=0,ends=0,reads=0;
  const target={instance_id:'TEST',agent_id:'agent',session_id:'ses_primary',context_generation:2,route_revision:3};
  const state={hashi:{active_connection:'c',connections:[{id:'c',enabled:true,authenticated_instance_id:'TEST'}]},
    connectionScope:'scope-a',states:{agent:{sessionId:'ses_primary',contextGeneration:2}},activeAgentId:deferOpen?'other':'agent',offline:false,selecting:false,
    phone:{activeCall:false,boundScope:null,endCall:async()=>{ends++;},toggleMute:async()=>{ends++;}},call:{active:false},
    launcher:{canStart:true,canStartDirect:true}};
  const scope={connection_id:'c',instance_id:'TEST',agent_id:'agent',session_id:'ses_primary',context_generation:2,call_id:'call1'};
  state.launcher.startCall=async()=>{starts++;state.phone.activeCall=true;state.phone.boundScope=scope;state.phone.projection={scope,phase:'active'};return {ok:true};};
  state.launcher.startDirectCall=async()=>{starts++;state.call={active:true,scope,callId:'call1',stage:'listening'};return true;};
  let context=target;
  const machine=createPresenceIntentController({getSnapshot:()=>state,now:()=>clock,
    selectConnection:async id=>{state.hashi.active_connection=id;return true;},
    selectSession:async(agent,id)=>{state.states[agent]={sessionId:id,contextGeneration:2};},
    openAgent:id=>{opened++;if(!deferOpen)state.activeAgentId=id;},
    readContext:async()=>{reads++;return typeof context==='function'?context(reads):context;}});
  return {machine,state,target,scope,intent:(action='start_phone',id='req1')=>({request_id:id,action,target:{...target},expires_at:new Date(clock+20_000).toISOString(),call_id:''}),
    counts:()=>({starts,opened,ends,reads}),context:v=>{context=v;},advance:n=>{clock+=n;machine.update();}};
}
test('opening a different Agent waits for its actual Session and dials once',async()=>{
  const f=fixture({deferOpen:true}),intent=f.intent();
  const task=f.machine.handle(intent),duplicate=f.machine.handle(intent);
  await next();assert.equal(f.counts().opened,1);assert.equal(f.counts().starts,0);
  f.state.activeAgentId='agent';f.machine.update();
  assert.equal((await task).result,'accepted');assert.equal((await duplicate).result,'accepted');
  assert.equal(f.counts().starts,1);assert.equal(f.counts().reads,2);f.machine.dispose();
});
test('instance identity casing remains compatible with the existing gateway',async()=>{
  const f=fixture();f.state.hashi.connections[0].authenticated_instance_id='test';
  assert.equal((await f.machine.handle(f.intent())).result,'accepted');f.machine.dispose();
});
test('direct entry invokes the direct launcher without Phone fallback',async()=>{
  const f=fixture();assert.equal((await f.machine.handle(f.intent('start_call'))).result,'accepted');
  assert.equal(f.state.call.active,true);assert.equal(f.state.phone.activeCall,false);f.machine.dispose();
});
test('camera control uses only the exact active direct Call owner',async()=>{
  const f=fixture();await f.machine.handle(f.intent('start_call'));let toggles=0;
  f.state.call.videoToggle=async()=>{toggles++;return true;};
  const action={...f.intent('toggle_camera','camera'),call_id:'call1'};
  assert.equal((await f.machine.handle(action)).result,'accepted');assert.equal(toggles,1);
  assert.equal((await f.machine.handle({...action,request_id:'wrong',call_id:'different'})).error_code,'desktop_call_changed');
  assert.equal(toggles,1);f.machine.dispose();
  const phone=fixture();await phone.machine.handle(phone.intent());
  assert.equal((await phone.machine.handle({...phone.intent('toggle_camera','no-camera'),call_id:'call1'})).error_code,'desktop_camera_unavailable');
  assert.equal(phone.counts().starts,1);phone.machine.dispose();
});
test('same id cannot switch from Phone to video',async()=>{
  const f=fixture();await f.machine.handle(f.intent());
  assert.equal((await f.machine.handle(f.intent('start_call'))).error_code,'desktop_request_id_reused');
  assert.equal(f.counts().starts,1);f.machine.dispose();
});
test('primary or route changed during navigation never dials',async()=>{
  const f=fixture();f.context({...f.target,route_revision:4});
  assert.equal((await f.machine.handle(f.intent())).error_code,'desktop_target_changed');
  assert.equal(f.counts().starts,0);assert.equal(f.counts().opened,0);f.machine.dispose();
});
test('a previously read historical Session selects the HASHI-owned primary before dialing',async()=>{
  const f=fixture();f.state.states.agent.sessionId='ses_old';
  assert.equal((await f.machine.handle(f.intent())).result,'accepted');
  assert.equal(f.state.states.agent.sessionId,f.target.session_id);assert.equal(f.counts().starts,1);f.machine.dispose();
});
test('expired and malformed intents do no work',async()=>{
  const f=fixture();const i=f.intent();i.expires_at=new Date(0).toISOString();
  assert.equal(validPresenceIntent(i),false);assert.equal((await f.machine.handle(i)).result,'failed');
  assert.deepEqual(f.counts(),{starts:0,opened:0,ends:0,reads:0});f.machine.dispose();
});
test('two connections to the same instance are ambiguous',async()=>{
  const f=fixture();f.state.hashi.connections.push({id:'d',authenticated_instance_id:'TEST',enabled:true});
  assert.equal((await f.machine.handle(f.intent())).error_code,'desktop_connection_ambiguous');assert.equal(f.counts().starts,0);f.machine.dispose();
});
test('a second distinct dial cannot race an unresolved intent',async()=>{
  const f=fixture({deferOpen:true});const pending=f.machine.handle(f.intent());await next();
  assert.equal((await f.machine.handle(f.intent('start_call','req2'))).error_code,'desktop_intent_busy');
  f.machine.dispose();assert.equal((await pending).error_code,'desktop_bridge_closed');assert.equal(f.counts().starts,0);
});
test('hangup stays on the exact live call when reading another Agent',async()=>{
  const f=fixture();await f.machine.handle(f.intent());f.state.activeAgentId='other';
  const wrong={...f.intent('hangup','end1'),call_id:'other_call'};
  assert.equal((await f.machine.handle(wrong)).error_code,'desktop_call_changed');assert.equal(f.counts().ends,0);
  assert.equal((await f.machine.handle({...wrong,request_id:'end2',call_id:'call1'})).result,'accepted');
  assert.equal(f.counts().ends,1);assert.equal(f.counts().starts,1);f.machine.dispose();
});
test('open conversation acknowledges opening without dialing or claiming connection',async()=>{
  const f=fixture();assert.equal((await f.machine.handle(f.intent('open_workbench'))).result,'opened');
  assert.equal(f.counts().starts,0);assert.equal(presenceMediaSnapshot(f.state),null);f.machine.dispose();
});
test('F29: an offline HASHI cannot block opening Workbench',async()=>{
  const f=fixture();f.state.offline=true;f.state.hashi.connections=[];f.state.hashi.active_connection='';
  let settled;const task=f.machine.handle(f.intent('open_workbench')).then(value=>{settled=value;return value;});
  try {
    await next();await next();
    assert.equal(settled?.result,'opened');assert.equal(f.counts().opened,1);
    assert.equal(f.counts().reads,0);
  } finally {f.machine.dispose();await task;}
});
test('F29: an offline request for a different visible instance fails fast, not at expiry',async()=>{
  const f=fixture();f.state.offline=true;f.state.hashi.connections[0].authenticated_instance_id='other';
  let settled;const task=f.machine.handle(f.intent('open_workbench')).then(value=>{settled=value;return value;});
  try {
    await next();await next();
    assert.equal(settled?.error_code,'desktop_connection_unavailable');assert.equal(f.counts().opened,0);
  } finally {f.machine.dispose();await task;}
});

test('switching connection while final preflight is pending never starts another instance',async()=>{
  const f=fixture();f.context(reads=>{if(reads===2)f.state.hashi.active_connection='other';return f.target;});
  assert.equal((await f.machine.handle(f.intent())).result,'failed');assert.equal(f.counts().starts,0);f.machine.dispose();
});
test('same connection id with a changed authorization epoch cannot consume the prior intent',async()=>{
  const f=fixture();f.context(reads=>{if(reads===2)f.state.connectionScope='scope-b';return f.target;});
  assert.equal((await f.machine.handle(f.intent())).result,'failed');assert.equal(f.counts().starts,0);f.machine.dispose();
});

test('confirmed unavailable Phone fails before admitting media instead of waiting to expiry',async()=>{
  const f=fixture();f.state.launcher.canStart=false;
  f.state.phone.capability={available:false};
  f.state.phone.configurationScope={...f.target,connection_id:'c',connection_scope:'scope-a'};
  let result;const task=f.machine.handle(f.intent()).then(value=>{result=value;return value;});
  try {
    await next();
    assert.equal(result?.error_code,'desktop_phone_unavailable');
    assert.equal(f.counts().starts,0);
  } finally {f.machine.dispose();await task;}
});
test('unavailability from a previously viewed Session cannot reject the current target',async()=>{
  const f=fixture();f.state.launcher.canStart=false;f.state.phone.capability={available:false};
  f.state.phone.configurationScope={...f.target,session_id:'older',connection_id:'c',connection_scope:'scope-a'};
  let result;const task=f.machine.handle(f.intent()).then(value=>{result=value;return value;});
  try {
    await next();assert.equal(result,undefined);assert.equal(f.counts().starts,0);
    f.state.phone.configurationScope={...f.target,connection_id:'c',connection_scope:'scope-a'};
    f.state.phone.capability={available:true};f.state.launcher.canStart=true;f.machine.update();
    assert.equal((await task).result,'accepted');assert.equal(f.counts().starts,1);
  } finally {f.machine.dispose();await task;}
});

test('a confirmed unsupported direct route fails before starting either call owner',async()=>{
  const f=fixture();f.state.launcher.canStartDirect=false;
  f.state.call.route={call_ready:false,configuration_scope:{connection_id:'c',connection_scope:'scope-a',
    agent_id:f.target.agent_id,session_id:f.target.session_id,context_generation:f.target.context_generation}};
  let result;const task=f.machine.handle(f.intent('start_call')).then(value=>{result=value;return value;});
  try {
    await next();assert.equal(result?.error_code,'desktop_call_unavailable');
    assert.equal(f.counts().starts,0);assert.equal(f.state.phone.activeCall,false);
  } finally {f.machine.dispose();await task;}
});

test('the exact unavailable service cause reaches AP without a dial or microphone admission',async()=>{
  const f=fixture();f.state.launcher.canStart=false;
  f.state.phone.capability={available:false,configuration_error:null,
    unavailable_reason:'live_provider_key_expired',
    availability:{state:'unavailable',reason:'live_provider_key_expired'}};
  f.state.phone.configurationScope={...f.target,connection_id:'c',connection_scope:'scope-a'};
  try {
    assert.equal((await f.machine.handle(f.intent())).error_code,'live_provider_key_expired');
    assert.equal(f.counts().starts,0);
  } finally {f.machine.dispose();}
});
