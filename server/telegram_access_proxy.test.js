import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeTelegramAccessBody, publicTelegramAccessPayload, requestTelegramAccessViaBridge,
} from './telegram_access_proxy.js';
import { containsPrivateRequestContent, containsPrivateUpstreamContent } from './request_privacy_policy.js';

const revision='a'.repeat(64);
const valid={expected_revision:revision,scope:'agent',action:'add',user_id:'3001'};
const payload={ok:true,management_supported:true,agent_id:'momo',revision,
  primary_user_id:'1001',global_user_ids:['1001'],agent_user_ids:['2001']};
const response=(body,status=200)=>new Response(JSON.stringify(body),{status});

test('mutations accept canonical Telegram IDs and a narrow revision-bound action',()=>{
  assert.deepEqual(sanitizeTelegramAccessBody({...valid,user_id:' 003001 '}),valid);
  for (const bad of [
    {...valid,user_id:'-2'}, {...valid,user_id:'4503599627370496'},
    {...valid,user_id:3001}, {...valid,expected_revision:'old'},
    {...valid,scope:'other'}, {...valid,action:'replace'}, {...valid,extra:true},
  ]) assert.equal(sanitizeTelegramAccessBody(bad),null);
});

test('projection requires an explicit supported Agent snapshot and strips unknown fields',()=>{
  assert.deepEqual(publicTelegramAccessPayload({...payload,secret:'do-not-return'},200,'momo'),
    {...payload,global_management_supported:true});
  assert.equal(publicTelegramAccessPayload({...payload,global_management_supported:false},200,'momo')
    .global_management_supported,false);
  assert.equal(publicTelegramAccessPayload({...payload,global_management_supported:true},200,'momo')
    .global_management_supported,true);
  assert.equal(publicTelegramAccessPayload({...payload,global_management_supported:'false'},200,'momo')
    .ok,false);
  assert.equal(publicTelegramAccessPayload({...payload,agent_id:'other'},200,'momo').ok,false);
  assert.equal(publicTelegramAccessPayload({...payload,management_supported:false},200,'momo').ok,false);
  assert.equal(publicTelegramAccessPayload({...payload,global_user_ids:['1','1']},200,'momo').ok,false);
  assert.equal(publicTelegramAccessPayload({...payload,primary_user_id:'999'},200,'momo').ok,false);
  assert.equal(publicTelegramAccessPayload({...payload,primary_user_id:null},200,'momo').ok,false);
});

test('bridge request preserves the exact scope and safe conflict without logging IDs',async()=>{
  const calls=[], logs=[];
  const bridgeRequest=async (url,options)=>{
    calls.push({url,options});
    return response({ok:false,error_code:'telegram_access_changed',error:'private details'},409);
  };
  const result=await requestTelegramAccessViaBridge({bridgeRequest,agentId:'momo',
    body:valid,debugLog:{record:(...args)=>logs.push(args)}});
  assert.equal(result.status,409);
  assert.equal(result.payload.error_code,'telegram_access_changed');
  assert.doesNotMatch(JSON.stringify(result),/private details/);
  assert.equal(calls[0].url,'/api/admin/agents/momo/telegram-access');
  assert.deepEqual(JSON.parse(calls[0].options.body),valid);
  assert.doesNotMatch(JSON.stringify(logs),/3001|2001|1001/);
});

test('unsupported backends do not advertise a functional control',async()=>{
  const result=await requestTelegramAccessViaBridge({
    bridgeRequest:async()=>response({},404),agentId:'momo',
  });
  assert.equal(result.status,404);
  assert.equal(result.payload.ok,false);
  assert.equal(result.payload.error_code,'telegram_access_unavailable');
});

test('access IDs are private in browser and upstream observability',()=>{
  assert.equal(containsPrivateRequestContent('/api/agents/momo/telegram-access'),true);
  assert.equal(containsPrivateUpstreamContent('https://host/workbench/v1/proxy/api/admin/agents/momo/telegram-access'),true);
  assert.equal(containsPrivateUpstreamContent('http://127.0.0.1:18800/api/admin/agents/momo/telegram-access'),true);
});
