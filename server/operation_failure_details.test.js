import assert from 'node:assert/strict';
import test from 'node:test';
import { operationFailureDetails } from '../shared/operation_failure_contract.js';
import { createRemoteDesktopProxy } from './remote_desktop_proxy.js';
import { createCallProxy } from './call_proxy.js';
import { createRemoteDesktopApi } from '../src/features/remote-desktop/remoteDesktopApi.js';
import { RemoteDesktopClient } from '../src/features/remote-desktop/remoteDesktopClient.js';
import { remoteDesktopErrorMessage, remoteDesktopText } from '../src/features/remote-desktop/remoteDesktopText.js';
import { createCallApi } from '../src/features/call/callApi.js';
import { createCallController } from '../src/features/call/callController.js';

const key='a'.repeat(64),target={id:'fixture',enabled:true};
const reference='operr_'+'a'.repeat(24);
const message='操作结果待确认，请先核对。\n步骤：请求服务；原因：访问被拒绝。诊断编号：'+reference;
const receipt={ok:false,error_code:'desktop_unavailable',cause_code:'desktop_dispatch_access_denied',
  failure_phase:'dispatch',diagnostic_ref:reference,effect_state:'unconfirmed',accepted:null,retry_safe:false,message};
const result=()=>({code:200,headers:{},status(v){this.code=v;return this;},set(k,v){this.headers[k]=v;return this;},json(v){this.body=v;return this;}});
const upstream=value=>new Response(JSON.stringify(value),{status:503,headers:{'content-type':'application/json'}});
const registry={get:()=>target,active:()=>target};

test('desktop proxy, client error and visible explanation retain the correlated cause',async()=>{
  const proxy=createRemoteDesktopProxy({registry,connectionKeyFor:()=>key,enabled:true,
    gateway:{fromInstance:'fixture',request:async()=>upstream({...receipt,private_detail:'never-copy'})}});
  const response=result();
  await proxy({body:{operation:'input',connection_id:'fixture',connection_key:key,client_id:'fixture',
    session_id:'session-fixture'},get:k=>({'host':'localhost','content-type':'application/json'}[k]||'')},response);
  assert.equal(response.body.private_detail,undefined);
  assert.equal(response.body.message,message);
  assert.equal(response.body.retryable,false);
  const api=createRemoteDesktopApi({connectionId:'fixture',clientId:'fixture',fetchImpl:async()=>upstream(response.body)});
  await assert.rejects(api('input',{session_id:'session-fixture'}),error=>{
    assert.equal(error.message,'desktop_unavailable');
    assert.equal(remoteDesktopErrorMessage(remoteDesktopText('zh-CN'),error.message,error.failureDetail),message);
    return true;
  });
});

test('call proxy and client keep failure details through the real controller state',async()=>{
  const callReceipt={...receipt,error_code:'call_internal_error',cause_code:'call_dispatch_access_denied'};
  const proxy=createCallProxy({registry,connectionKeyFor:()=>key,enabled:true,
    gateway:{fromInstance:'fixture',request:async()=>upstream({...callReceipt,private_detail:'never-copy'})}});
  const response=result();
  await proxy({body:{operation:'context',connection_id:'fixture',client_id:'fixture',agent_id:'agent-fixture',
    session_id:'session-fixture',context_generation:1},headers:{'content-type':'application/json'}},response);
  assert.equal(response.body.private_detail,undefined);
  assert.equal(response.body.message,message);
  const api=createCallApi(async()=>upstream(response.body),{makeId:()=> 'fixture-request'});
  const controller=createCallController({api,media:{prepare(){},close(){},stopMic(){},stopCamera(){},stopPlayback(){}},
    feedback:{stopConnecting(){},connecting(){},failed(){},close(){}}});
  await controller.open({connection_id:'fixture',agent_id:'agent-fixture',session_id:'session-fixture',context_generation:1},
    {id:'agent-fixture'},true);
  assert.equal(controller.state.error,'call_internal_error');
  assert.equal(controller.state.errorDetail.message,message);
  assert.equal(controller.state.errorDetail.diagnostic_ref,reference);
  controller.launchFailed(Error('call_camera_permission_denied'),{id:'agent-fixture'});
  assert.equal(controller.state.errorDetail,null,'the next local error cannot inherit an older API reason');
});

test('a later desktop discovery error cannot inherit an earlier failure detail',async()=>{
  let reads=0;
  const error=Object.assign(Error('desktop_unavailable'),{retryable:false,failureDetail:operationFailureDetails(receipt)});
  const client=new RemoteDesktopClient(async operation=>{
    if(++reads===1)throw error;
    if(operation==='targets')return {targets:[{capability_id:'one'},{capability_id:'two'}]};
    if(operation==='open')return {session_id:'session-a',displays:[{id:'display-a'}]};
    return {ok:true};
  },()=>{});
  try{
    await client.discover();
    assert.equal(client.state.errorDetail.message,message);
    await client.discover();
    assert.equal(client.state.error,'');
    assert.equal(client.state.errorDetail,null);
  }finally{await client.disconnect();}
});

test('uncorrelated or contradictory upstream error text is not a public detail',()=>{
  for(const bad of [{...receipt,diagnostic_ref:'invalid'},{...receipt,message:'private-uncorrelated'},
    {...receipt,message:message+'\u0000unsafe'},{...receipt,accepted:false},{...receipt,retry_safe:true},
    {...receipt,cause_code:'private/http-url'},{...receipt,message:'x'.repeat(2801)+reference}]) {
    assert.deepEqual(operationFailureDetails(bad),{});
  }
  assert.equal(operationFailureDetails(receipt).message,message);
});
