import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareLiveVoiceOperation, createLiveVoiceProxy } from '../../../server/live_voice_proxy.js';
import { createLiveCallApi } from '../live-call/liveCallApi.js';
import { recoverableForegroundCall } from '../live-call/liveCallPolicy.js';
import { createCallLauncher } from '../call/callLauncher.js';

const scope = { connection_id:'test', connection_key:'bound', instance_id:'HASHI6', instance_generation:'g1',
  agent_id:'test-agent', session_id:'session-1', context_generation:1, call_epoch:1 };
const json = value => Response.json({ ok:true, ...value });

test('Translate has fixed proxy/API routes and cannot override the entry in a browser field', async () => {
  const body = { ...scope, operation:'start', sdp:'v=0\r\n', idempotency_key:'attempt-1', phone_revision:'a'.repeat(64) };
  assert.equal(prepareLiveVoiceOperation(body, 'translate').path, '/api/v1/translate/calls');
  assert.equal(prepareLiveVoiceOperation(body).path, '/api/v1/live-voice/calls');
  assert.throws(() => prepareLiveVoiceOperation({ ...body, entrypoint:'phone' }, 'translate'), /live_field_invalid/);
  assert.throws(() => prepareLiveVoiceOperation(body, 'arbitrary'), /live_entrypoint_invalid/);
  const reads = [];
  const api = createLiveCallApi(async (url, options) => { reads.push({url,body:JSON.parse(options.body)}); return json(); }, 1000, 'translate');
  await api.context(scope);
  await api.start(scope, 'v=0\r\n', 'attempt-1');
  await api.control(scope, 'call-1', 'end', 'end-1', {termination_initiator:'user',termination_reason:'user_hangup'});
  assert.ok(reads.every(r => r.url === '/api/translate/operation'));
  assert.ok(reads.every(r => !Object.hasOwn(r.body, 'entrypoint')));
  const forwarded = [];
  const connection = { id:'test', enabled:true };
  const proxy = createLiveVoiceProxy({entrypoint:'translate', registry:{get:()=>connection,active:()=>connection},
    connectionKeyFor:()=> 'bound',gateway:{fromInstance:'WB',request:async(path,options,id)=>{
      forwarded.push({path,id,method:options.method,body:options.body === undefined ? null : JSON.parse(options.body)});
      return json({capability:{available:true}});
    }}});
  const response = {status(code){this.code=code;return this;},set(){return this;},json(value){this.value=value;return this;}};
  await proxy({headers:{'content-type':'application/json'},body:{operation:'context',connection_id:'test',
    agent_id:'test-agent',session_id:'session-1',context_generation:1}},response);
  assert.equal(response.code,200);
  const forwardedUrl = new URL(forwarded[0].path, 'http://upstream.test');
  assert.equal(forwardedUrl.pathname, '/api/v1/translate/context');
  assert.equal(forwarded[0].method, 'GET');
  assert.equal(forwarded[0].body, null);
  assert.equal(forwardedUrl.searchParams.get('agent_id'), 'test-agent');
  assert.equal(forwardedUrl.searchParams.get('session_id'), 'session-1');
  assert.equal(forwardedUrl.searchParams.get('context_generation'), '1');
  assert.equal(forwarded[0].id,'test');
});

test('recovery belongs to its entry while the other entry remains blocked', () => {
  const foreground_call={call_id:'call-1',phase:'recovering',binding:{...scope,call_id:'call-1'},
    phone:{entrypoint:'translate',mode:'interpretation'}};
  assert.equal(recoverableForegroundCall({foreground_call},'phone'),null);
  assert.equal(recoverableForegroundCall({foreground_call},'translate').call_id,'call-1');
  const legacy={...foreground_call,phone:{provider:'openai'}};
  assert.equal(recoverableForegroundCall({foreground_call:legacy},'translate'),null);
  assert.equal(recoverableForegroundCall({foreground_call:legacy},'phone').call_id,'call-1');
});

test('translation starts independently and the shared admission gate prevents a second microphone', async () => {
  const calls=[];
  let release;
  const pending = new Promise(resolve=>{release=resolve;});
  const phone={canStart:true,capability:{available:true,protocol_version:'1.0'},startCall:()=>calls.push('phone')};
  const translation={canStart:true,capability:{available:true,protocol_version:'1.0'},
    startCall:async()=>{calls.push('translate');await pending;return {ok:true};}};
  const launcher=createCallLauncher({call:{},phone,translation,mediaGate:{current:false},
    activeAgentId:'test-agent',onOpenTranslation:()=>calls.push('setup')});
  assert.equal(launcher.translationConfigured,true);
  await launcher.openTranslation();
  assert.deepEqual(calls,['setup'],'opening settings must not capture media');
  const start=launcher.startTranslation();
  assert.equal(await launcher.startCall(),false);
  assert.deepEqual(calls,['setup','translate']);
  release(); await start;
  await launcher.startCall();
  assert.deepEqual(calls,['setup','translate','phone']);
  calls.length=0;
  const active=createCallLauncher({call:{},phone,translation:{...translation,activeCall:true,
    projection:{scope:{agent_id:'test-agent'}}},activeAgentId:'test-agent'});
  assert.equal(await active.startCall(),false);
  assert.equal(await active.startDirectCall(),false);
  assert.deepEqual(calls,[]);
});
