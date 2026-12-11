import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createHttpObservability} from './http_observability.js';
function memoryLog(){return {rows:[],contentLogging:true,record(event,details={},options={}){this.rows.push({event,details,options});}};}
test('media API keys and translation media never enter opt-in upstream body logs',async()=>{
  for(const path of ['/api/v1/media-services/operation','/workbench/v1/proxy/api/v1/media-services/operation',
    '/api/v1/translate/calls','/workbench/v1/proxy/api/v1/translate/calls',
    '/workbench/v1/proxy/api/v1/live-voice/calls']){
    const log=memoryLog();let cloned=false;
    const response={ok:true,status:200,headers:new Headers({'content-type':'application/json'}),
      clone(){cloned=true;throw Error('private response must not be read by diagnostics');}};
    await createHttpObservability({debugLog:log}).observedFetch(async()=>response)('https://hashi.test'+path,{
      method:'POST',body:JSON.stringify({api_key:'fixture-private-key',sdp:'fixture-private-media'})});
    assert.equal(cloned,false,path);
    assert.equal(JSON.stringify(log.rows).includes('fixture-private'),false,path);
    assert.equal(log.rows.find(r=>r.event==='upstream.request.completed').details.body_capture,'skipped_private',path);
  }
});
test('actual JSON ingress excludes new service credentials even when content logging is enabled',async t=>{
  const log=memoryLog(),observed=createHttpObservability({debugLog:log});
  const restore=observed.patchExpressJson(express);t.after(restore);
  const app=express();app.use(express.json());app.post('/api/media-services/operation',(_req,res)=>res.json({ok:true}));
  const server=await new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/media-services/operation',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({api_key:'fixture-ingress-private-key'})});
  assert.equal(response.status,200);
  assert.equal(JSON.stringify(log.rows).includes('fixture-ingress-private-key'),false);
});
