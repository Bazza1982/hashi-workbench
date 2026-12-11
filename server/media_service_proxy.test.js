import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareMediaServiceOperation,createMediaServiceProxy} from './media_service_proxy.js';
const base={connection_id:'np',agent_id:'agent',session_id:'session',context_generation:1,entrypoint:'phone',operation:'status'};
const revision='a'.repeat(64);
const run=async(body,gateway,headers={})=>{
  let status,value;
  const res={status(n){status=n;return this;},set(){return this;},json(v){value=v;return this;}};
  await createMediaServiceProxy({registry:{get:()=>({id:'np',enabled:true})},gateway,connectionKeyFor:()=> 'current'})(
    {body,headers:{'content-type':'application/json',...headers}},res);
  return {status,value};
};
test('setup only accepts fixed operations and canonical scope; never arbitrary destinations or secret names',()=>{
  for(const extra of [{url:'https://other.test'}, {owner_id:'other'}, {api_key:'secret'}])
    assert.throws(()=>prepareMediaServiceOperation({...base,...extra}));
  assert.throws(()=>prepareMediaServiceOperation({...base,operation:'start'}));
  assert.throws(()=>prepareMediaServiceOperation({...base,context_generation:0}));
  const payload=prepareMediaServiceOperation({...base,operation:'save_key',expected_revision:revision,service_id:'openai',api_key:'private'});
  assert.equal(payload.api_key,'private');assert.equal(payload.connection_id,undefined);
});
test('setup proxy keeps keys out of responses and uses only the selected fixed Remote endpoint',async()=>{
  const calls=[];
  const gateway={fromInstance:'wb',async request(...args){calls.push(args);return Response.json({
    ok:true,revision,services:[{id:'openai',credential_editable:true,api_key:'do-not-return',credential_ref:'private'}],
    api_key:'do-not-return',
  });}};
  const result=await run({...base,operation:'save_key',expected_revision:revision,service_id:'openai',api_key:'private',connection_key:'current'},gateway);
  assert.equal(result.status,200);assert.equal(calls[0][0],'/api/v1/media-services/operation');
  assert.equal(calls[0][2],'np');assert.equal(JSON.parse(calls[0][1].body).api_key,'private');
  assert.equal(JSON.stringify(result.value).includes('do-not-return'),false);
  assert.equal(JSON.stringify(result.value).includes('credential_ref'),false);
});
test('stale connection and cross-site requests never reach the API',async()=>{
  let calls=0;const gateway={request(){calls++;throw Error();}};
  assert.equal((await run({...base,operation:'test',expected_revision:revision,connection_key:'old'},gateway)).status,409);
  assert.equal((await run(base,gateway,{'sec-fetch-site':'cross-site'})).status,403);
  assert.equal(calls,0);
});
test('a lost save response remains uncertain and is never retried or echoed',async()=>{
  let calls=0;
  const result=await run({...base,operation:'save_key',expected_revision:revision,service_id:'openai',api_key:'private',connection_key:'current'},
    {request(){calls++;throw Error('private provider details');}});
  assert.equal(result.value.error_code,'setup_outcome_unknown');assert.equal(calls,1);
  assert.equal(JSON.stringify(result.value).includes('private'),false);
});
