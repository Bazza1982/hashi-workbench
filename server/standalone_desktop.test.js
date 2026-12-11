import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { WebSocket } from 'ws';
import { attachRemoteDesktopStream } from './remote_desktop_stream.js';
import { StandaloneDesktopInstallation, StandaloneDesktopService } from './standalone_desktop.js';
import { createRemoteDesktopProxy } from './remote_desktop_proxy.js';
import { StandaloneDesktopWorker, desktopRuntimePaths, parseProbeResult } from './standalone_desktop_worker.js';

const nativeBuilt=process.platform==='win32' && fs.existsSync(path.join(desktopRuntimePaths().built,'host.exe'));
const protectedBuilt=nativeBuilt && fs.existsSync(path.join(process.env.ProgramData || 'C:\\ProgramData',
  'HASHIWorkbenchStandalone',desktopRuntimePaths().digest,'ready.json'));

test('Workbench desktop serves its own session with no HASHI or Agent, and pins controls to it',async t=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-standalone-desktop-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const jpeg=await sharp({create:{width:10,height:10,channels:3,background:'#abcdef'}}).jpeg().toBuffer();
  let session=1;
  const worker={
    epoch:0,alive:false, calls:[],
    async probe(){return {session_id:session,user_sid:'S-1-5-21-1-2-3-4',is_system:false};},
    async start(){if(!this.alive){this.alive=true;this.epoch++;}},
    isAlive(){return this.alive;},
    async close(){this.alive=false;},
    async invoke(selection,operation,args,actor,id){
      this.calls.push({selection,operation,args,actor,id});
      if(operation==='desktop_info')return {protocol_version:1,displays:[{id:'screen-1',x:0,y:0,width:10,height:10,primary:true}],display_revision:'rev-1'};
      if(operation==='desktop_frame')return {meta:{frame_id:'frame-1',view_revision:'view-1',age_ms:1,width:10,height:10},jpeg:jpeg.toString('base64')};
      if(operation==='desktop_control')return {controlling:args.mode!=='release',lease_id:args.lease_id,ttl_ms:8000};
      if(operation==='desktop_input')return {seq:args.event.seq,injected:true};
      if(operation==='desktop_close')return {closed:true};
      return {};
    },
  };
  const forbidden=()=>{throw new Error('a standalone desktop must never contact HASHI');};
  const registry={get:forbidden,active:forbidden,list:forbidden};
  const gateway={request:forbidden,probe:forbidden};
  const installation=new StandaloneDesktopInstallation({worker,registry,gateway,platform:'win32',
    env:{HASHI_WORKBENCH_STATE_DIR:state}});
  const localBackend=new StandaloneDesktopService({installation,worker});
  const app=express();
  const proxy=createRemoteDesktopProxy({registry,gateway,installation,localBackend,
    connectionKeyFor:forbidden,enabled:()=>installation.config.enabled});
  app.post('/desktop',express.json(),proxy);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const stream=attachRemoteDesktopStream({server,proxy});
  t.after(async()=>{stream.close();await localBackend.reset();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base='http://127.0.0.1:'+server.address().port;
  const send=(body)=>fetch(base+'/desktop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const id='client-1',connection_id='local-desktop';
  const targets=await (await send({operation:'targets',client_id:id,connection_id})).json();
  assert.equal(targets.ok,true);
  assert.equal(targets.targets.length,1);
  const key=targets.connection_key,target=targets.targets[0];
  const opened=await (await send({operation:'open',client_id:id,connection_id,connection_key:key,target})).json();
  assert.equal(opened.ok,true);
  const common={client_id:id,connection_id,connection_key:key,session_id:opened.session_id};
  const frame=await send({...common,operation:'frame'});
  assert.equal(frame.status,200);assert.equal(frame.headers.get('content-type'),'image/jpeg');
  // The worker owns the capture engine, so the tier travels with the frame
  // request; an unknown tier is refused here instead of downstream.
  const tiered=await send({...common,operation:'frame',engine_mode:'turbo_tiles'});
  assert.equal(tiered.status,200);
  const framed=worker.calls.filter(call=>call.operation==='desktop_frame').pop();
  assert.equal(framed.args.engine_mode,'turbo_tiles');
  // The GPU tier is the third selectable engine; the local capture service must
  // forward it like the other two instead of silently downgrading to Classic.
  const gpuTier=await send({...common,operation:'frame',engine_mode:'gpu_video'});
  assert.equal(gpuTier.status,200);
  assert.equal(worker.calls.filter(call=>call.operation==='desktop_frame').pop().args.engine_mode,'gpu_video');
  // A picture preset has to reach the capture; dropping the two bounds kept
  // every preset at the worker's own ceiling.
  const sized=await send({...common,operation:'frame',max_width:1920,max_height:1080});
  assert.equal(sized.status,200);
  const sizedCall=worker.calls.filter(call=>call.operation==='desktop_frame').pop();
  assert.equal(sizedCall.args.max_width,1920);
  assert.equal(sizedCall.args.max_height,1080);
  const unknownTier=await send({...common,operation:'frame',engine_mode:'turbo_tiles_v2'});
  assert.equal(unknownTier.status,400);
  assert.equal((await unknownTier.json()).error_code,'desktop_invalid_request');
  assert.deepEqual(Buffer.from(await frame.arrayBuffer()),jpeg);
  const takeover=await (await send({...common,operation:'control',mode:'acquire'})).json();
  assert.equal(takeover.controlling,true);
  const input=await (await send({...common,operation:'input',lease_id:takeover.lease_id,event:{kind:'move',seq:1}})).json();
  assert.equal(input.injected,true);
  const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/remotedesktop/stream');
  await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
  const streamed=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('desktop stream timed out')),5000);
    let header;
    socket.on('message',(bytes,binary)=>{
      if(binary){clearTimeout(timer);resolve({header,bytes:Buffer.from(bytes)});return;}
      const message=JSON.parse(bytes.toString());
      if(message.type==='frame')header=message;
      if(message.type==='error'){clearTimeout(timer);reject(new Error(message.error_code));}
    });
  });
  socket.send(JSON.stringify({type:'start',...common,refresh_profile:'standard'}));
  const received=await streamed;
  assert.equal(received.header.encoding,'keyframe');assert.deepEqual(received.bytes,jpeg);
  socket.close();
  const foreign=await send({...common,client_id:'client-2',operation:'frame'});
  assert.equal(foreign.status,403);
  worker.alive=false;
  assert.equal((await send({...common,operation:'frame'})).status,410,'a dead worker cannot silently recreate a session');
  const oldKey=installation.key;session=2;
  const changed=await send({operation:'targets',client_id:id,connection_id,revalidate:true});
  assert.equal(changed.status,409);assert.notEqual(installation.key,oldKey);
  const next=await (await send({operation:'targets',client_id:id,connection_id})).json();
  assert.notEqual(next.targets[0].interactive_session_id,target.interactive_session_id);
  assert.ok(worker.calls.some(call=>call.operation==='desktop_input'));
});

test('desktop inputs remain ordered while an earlier input is still in flight',async()=>{
  let release;
  const seen=[];
  const worker={epoch:0,alive:false,async start(){this.alive=true;this.epoch++;},isAlive(){return this.alive;},
    async invoke(_selection,operation,args){
      if(operation==='desktop_info')return {displays:[],display_revision:'rev'};
      if(operation==='desktop_input'){
        seen.push(args.event.seq);
        if(args.event.seq===1)await new Promise(resolve=>{release=resolve;});
        return {seq:args.event.seq,injected:true};
      }
      return {};
    }};
  const binding={target:{instance_id:'workbench'},selection:{}};
  const service=new StandaloneDesktopService({installation:{worker}});
  const opened=await (await service.request({operation:'open',client_id:'client',target:binding.target},binding)).json();
  const request=seq=>service.request({operation:'input',client_id:'client',session_id:opened.session_id,
    lease_id:'lease',event:{seq}},binding);
  const first=request(1);
  await new Promise(resolve=>setImmediate(resolve));
  const second=request(2);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(seen,[1],'later input must wait for the earlier receipt');
  release();
  assert.equal((await first).status,200);
  assert.equal((await second).status,200);
  assert.deepEqual(seen,[1,2]);
});

test('an unattended console serves the sign-in screen, then re-binds once the user signs in',async()=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-standalone-prelogon-'));
  try {
    let user_sid='pre-logon';
    const calls=[];
    const worker={
      epoch:0,alive:false,closes:0,
      // Exactly the payload the SYSTEM --probe prints for this console state.
      async probe(){return parseProbeResult(JSON.stringify({session_id:1,user_sid,is_system:true}),{system:true});},
      async start(selection){this.selection=selection;if(!this.alive){this.alive=true;this.epoch++;}},
      isAlive(){return this.alive;},
      async close(){this.closes++;this.alive=false;},
      async invoke(_selection,operation,args){
        calls.push({operation,args});
        if(operation==='desktop_info')return {protocol_version:1,displays:[{id:'screen-1',x:0,y:0,width:8,height:8,primary:true}],display_revision:'rev-1'};
        if(operation==='desktop_control')return {controlling:true,lease_id:args.lease_id,ttl_ms:8000};
        if(operation==='desktop_input')return {seq:args.event.seq,injected:true};
        return {};
      },
    };
    const installation=new StandaloneDesktopInstallation({worker,platform:'win32',
      registry:{get:()=>({enabled:true})},env:{HASHI_WORKBENCH_STATE_DIR:state}});
    // Discovery must not answer desktop_not_logged_in while the console sits on
    // the Windows sign-in screen.
    const ready=await installation.prepare();
    assert.equal(ready.selection.user_sid,'pre-logon');
    assert.equal(ready.selection.is_system,true);
    const service=new StandaloneDesktopService({installation,worker});
    const binding={target:ready.target,selection:ready.selection};
    const opened=await (await service.request({operation:'open',client_id:'client-1',target:ready.target},binding)).json();
    assert.equal(opened.ok,true,'the sign-in screen opens like any other session');
    const control=await (await service.request({operation:'control',client_id:'client-1',
      session_id:opened.session_id,mode:'acquire'},binding)).json();
    assert.equal(control.controlling,true,'the sign-in screen takes input over the usual lease');
    const input=await (await service.request({operation:'input',client_id:'client-1',session_id:opened.session_id,
      lease_id:control.lease_id,event:{kind:'text',seq:1,text:'p'}},binding)).json();
    assert.equal(input.injected,true,'a remote user can type the password');
    // The remote user signs in: the same host now reports the real SID, so the
    // existing target-change path tears the unattended session down and re-binds
    // instead of serving a stale login screen.
    user_sid='S-1-5-21-9-9-9-1001';
    await assert.rejects(installation.resolve('targets',{revalidate:true}),{code:'desktop_target_changed'});
    assert.ok(worker.closes>=1,'the unattended session is torn down before rebinding');
    const next=await installation.prepare();
    assert.equal(next.selection.user_sid,'S-1-5-21-9-9-9-1001');
    assert.notEqual(next.target.interactive_session_id,ready.target.interactive_session_id);
    assert.notEqual(next.target.user_session_id,ready.target.user_session_id);
  } finally {fs.rmSync(state,{recursive:true,force:true});}
});

test('missing optional desktop files report unavailability without crashing Workbench startup', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-no-desktop-'));
  try {
    const paths=desktopRuntimePaths(root,'');
    assert.equal(paths.digest,'');
    const worker=new StandaloneDesktopWorker({paths,systemCheck:async()=>false});
    const installation=new StandaloneDesktopInstallation({worker,platform:'win32',env:{HASHI_WORKBENCH_STATE_DIR:root}});
    await assert.rejects(worker.runtime(),{code:'desktop_runtime_unavailable'});
    const expected=process.platform==='win32'
      ? 'desktop_runtime_unavailable'
      : 'desktop_platform_unsupported';
    await assert.rejects(installation.prepare(),{code:expected});
    assert.equal(installation.status().error_code,expected);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('an elevated desktop worker refuses an unprotected runtime', {skip:!protectedBuilt}, async () => {
  const worker=new StandaloneDesktopWorker({systemCheck:async()=>true});
  const trusted=await worker.runtime();
  assert.ok(fs.existsSync(trusted.host));
  const old=process.env.ProgramData;
  const fake=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-insecure-runtime-'));
  try {
    process.env.ProgramData=fake;
    const unsafe=new StandaloneDesktopWorker({systemCheck:async()=>true});
    const target=path.join(fake,'HASHIWorkbenchStandalone',unsafe.paths.digest);
    fs.mkdirSync(target,{recursive:true});
    await assert.rejects(unsafe.runtime(),{code:'desktop_runtime_unavailable'});
  } finally {
    if(old===undefined)delete process.env.ProgramData;else process.env.ProgramData=old;
    fs.rmSync(fake,{recursive:true,force:true});
  }
});

test('packaged local worker can start and stop without a desktop capture', {skip:!nativeBuilt}, async t => {
  const worker=new StandaloneDesktopWorker({systemCheck:async()=>false});
  let selection;
  try { selection=await worker.probe(); }
  catch(error) { if(error.code==='desktop_not_logged_in'){t.skip('requires an interactive user session');return;} throw error; }
  await worker.start(selection);
  await new Promise(resolve=>setTimeout(resolve,500));
  assert.equal(worker.isAlive(),true);
  const info=await worker.invoke(selection,'desktop_info',{},'diagnostic','session-diagnostic');
  assert.ok(info.displays.length>0, 'read-only monitor discovery reaches the local worker');
  await worker.close();
  assert.equal(worker.isAlive(),false);
});

test('control heartbeat and release bypass a backlog of queued input', async () => {
  let releaseInput;
  let inputStarted = false;
  const seen = [];
  const worker = {
    epoch: 0, alive: false,
    async start(){ this.alive = true; this.epoch++; },
    isAlive(){ return this.alive; },
    async invoke(_selection, operation, args) {
      if (operation === 'desktop_info') return { displays: [], display_revision: 'rev' };
      if (operation === 'desktop_input') {
        seen.push(['input', args.event.seq]);
        if (args.event.seq === 1) { inputStarted = true; await new Promise(resolve => { releaseInput = resolve; }); }
        return { seq: args.event.seq, injected: true };
      }
      if (operation === 'desktop_control') {
        seen.push(['control', args.mode]);
        return { controlling: args.mode !== 'release', lease_id: args.lease_id || 'lease', ttl_ms: 8000 };
      }
      return {};
    },
  };
  const binding = { target: { instance_id: 'workbench' }, selection: {} };
  const service = new StandaloneDesktopService({ installation: { worker } });
  const opened = await (await service.request({ operation: 'open', client_id: 'client', target: binding.target }, binding)).json();
  const sid = opened.session_id;
  const acquire = await (await service.request({ operation: 'control', client_id: 'client', session_id: sid, mode: 'acquire' }, binding)).json();
  assert.equal(acquire.controlling, true);
  // Subsequent input and release must present the lease_id the acquire actually
  // returned, not a hard-coded placeholder.
  assert.match(acquire.lease_id, /^manual-/);

  const inputReq = service.request({ operation: 'input', client_id: 'client', session_id: sid, lease_id: acquire.lease_id, event: { seq: 1, kind: 'down' } }, binding);
  for (let i = 0; i < 20 && !inputStarted; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(inputStarted, true);

  // The release must complete immediately rather than wait behind the blocked input.
  const releaseRes = await service.request({ operation: 'control', client_id: 'client', session_id: sid, mode: 'release', lease_id: acquire.lease_id }, binding);
  assert.equal(releaseRes.status, 200);
  assert.deepEqual(seen, [['control', 'acquire'], ['input', 1], ['control', 'release']], 'release must not queue behind input');

  releaseInput();
  assert.equal((await inputReq).status, 200);
});

test('a source-side patch frame crosses the bridge and the socket without a decode',async t=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-standalone-patches-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  // Deliberately not a JPEG: any decode on this path would throw.
  const patches=Buffer.from([1,2,3,4,5,6,7]);
  let session=1;
  const worker={
    epoch:0,alive:false,calls:[],
    async probe(){return {session_id:session,user_sid:'S-1-5-21-1-2-3-4',is_system:false};},
    async start(){if(!this.alive){this.alive=true;this.epoch++;}},
    isAlive(){return this.alive;},
    async close(){this.alive=false;},
    async invoke(selection,operation,args){
      this.calls.push({operation,args});
      if(operation==='desktop_info')return {protocol_version:1,displays:[{id:'screen-1',x:0,y:0,width:10,height:10,primary:true}],display_revision:'rev-1'};
      if(operation==='desktop_frame')return {meta:{frame_id:'frame-2',view_revision:'view-1',age_ms:1,width:10,height:10,encoding:'tiles',
        patches:[{x:0,y:0,width:10,height:10,offset:0,length:patches.length,mime:'image/jpeg'}],payload_length:patches.length},
        payload:patches.toString('base64')};
      if(operation==='desktop_control')return {controlling:args.mode!=='release',lease_id:args.lease_id,ttl_ms:8000};
      if(operation==='desktop_close')return {closed:true};
      return {};
    },
  };
  const forbidden=()=>{throw new Error('a standalone desktop must never contact HASHI');};
  const installation=new StandaloneDesktopInstallation({worker,registry:{get:forbidden,active:forbidden,list:forbidden},
    gateway:{request:forbidden,probe:forbidden},platform:'win32',env:{HASHI_WORKBENCH_STATE_DIR:state}});
  const localBackend=new StandaloneDesktopService({installation,worker});
  const app=express();
  const proxy=createRemoteDesktopProxy({registry:{get:forbidden,active:forbidden},gateway:{request:forbidden,probe:forbidden},
    installation,localBackend,connectionKeyFor:forbidden,enabled:()=>installation.config.enabled});
  app.post('/desktop',express.json(),proxy);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const stream=attachRemoteDesktopStream({server,proxy});
  t.after(async()=>{stream.close();await localBackend.reset();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base='http://127.0.0.1:'+server.address().port;
  const send=(body)=>fetch(base+'/desktop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const id='client-1',connection_id='local-desktop';
  const targets=await (await send({operation:'targets',client_id:id,connection_id})).json();
  const key=targets.connection_key,target=targets.targets[0];
  const opened=await (await send({operation:'open',client_id:id,connection_id,connection_key:key,target})).json();
  const common={client_id:id,connection_id,connection_key:key,session_id:opened.session_id};
  // A caller without a patch decoder must never be handed a delta, but it
  // keeps its cursor so an idle screen can answer 204 instead of re-encoding.
  const frame=await send({...common,operation:'frame',refresh_profile:'smooth',after_frame:'frame-1'});
  assert.equal(frame.status,502);
  assert.equal((await frame.json()).error_code,'desktop_invalid_frame');
  const httpArgs=worker.calls.filter(call=>call.operation==='desktop_frame').at(-1).args;
  assert.equal(httpArgs.after_frame,'frame-1','the HTTP fallback keeps its cursor');
  assert.equal(httpArgs.patches,false,'the HTTP fallback never opts in to deltas');
  const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/remotedesktop/stream');
  await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
  const streamed=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('desktop stream timed out')),5000);
    let header;
    socket.on('message',(bytes,binary)=>{
      if(binary){clearTimeout(timer);resolve({header,bytes:Buffer.from(bytes)});return;}
      const message=JSON.parse(bytes.toString());
      if(message.type==='frame')header=message;
      if(message.type==='error'){clearTimeout(timer);reject(new Error(message.error_code));}
    });
    socket.send(JSON.stringify({type:'start',...common,refresh_profile:'smooth'}));
  });
  socket.close();
  assert.equal(streamed.header.encoding,'tiles');
  assert.equal(streamed.header.payload_length,patches.length);
  assert.equal(streamed.header.meta.frame_id,'frame-2');
  assert.deepEqual(streamed.bytes,patches);
});

test('the HTTP frame fallback answers with a whole JPEG even when a cursor is sent',async t=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-standalone-httpframe-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const jpeg=await sharp({create:{width:16,height:12,channels:3,background:'navy'}}).jpeg().toBuffer();
  const worker={
    epoch:0,alive:false,calls:[],
    async probe(){return {session_id:1,user_sid:'S-1-5-21-1-2-3-4',is_system:false};},
    async start(){if(!this.alive){this.alive=true;this.epoch++;}},
    isAlive(){return this.alive;},
    async close(){this.alive=false;},
    async invoke(selection,operation,args){
      this.calls.push({operation,args});
      if(operation==='desktop_info')return {protocol_version:1,displays:[{id:'screen-1',x:0,y:0,width:16,height:12,primary:true}],display_revision:'rev-1'};
      if(operation==='desktop_frame')return {meta:{frame_id:'frame-1',view_revision:'view-1',age_ms:1,width:16,height:12,encoding:'keyframe',
        patches:[{x:0,y:0,width:16,height:12,offset:0,length:jpeg.length,mime:'image/jpeg'}],payload_length:jpeg.length},jpeg:jpeg.toString('base64')};
      if(operation==='desktop_close')return {closed:true};
      return {};
    },
  };
  const forbidden=()=>{throw new Error('a standalone desktop must never contact HASHI');};
  const installation=new StandaloneDesktopInstallation({worker,registry:{get:forbidden,active:forbidden,list:forbidden},
    gateway:{request:forbidden,probe:forbidden},platform:'win32',env:{HASHI_WORKBENCH_STATE_DIR:state}});
  const localBackend=new StandaloneDesktopService({installation,worker});
  const app=express();
  const proxy=createRemoteDesktopProxy({registry:{get:forbidden,active:forbidden},gateway:{request:forbidden,probe:forbidden},
    installation,localBackend,connectionKeyFor:forbidden,enabled:()=>installation.config.enabled});
  app.post('/desktop',express.json(),proxy);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{await localBackend.reset();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base='http://127.0.0.1:'+server.address().port;
  const send=(body)=>fetch(base+'/desktop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const id='client-1',connection_id='local-desktop';
  const targets=await (await send({operation:'targets',client_id:id,connection_id})).json();
  const key=targets.connection_key,target=targets.targets[0];
  const opened=await (await send({operation:'open',client_id:id,connection_id,connection_key:key,target})).json();
  const common={client_id:id,connection_id,connection_key:key,session_id:opened.session_id};
  const frame=await send({...common,operation:'frame',refresh_profile:'smooth',after_frame:'frame-1'});
  assert.equal(frame.status,200);
  assert.equal(frame.headers.get('content-type'),'image/jpeg');
  assert.deepEqual(Buffer.from(await frame.arrayBuffer()),jpeg);
  const args=worker.calls.filter(call=>call.operation==='desktop_frame').at(-1).args;
  assert.equal(args.after_frame,'frame-1','an HTTP client cannot apply patches, but it still keeps its cursor');
  assert.equal(args.patches,false,'the capture source must be told not to send deltas');
});

test('an unchanged screen answers 204 on the HTTP fallback instead of a fresh JPEG',async t=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-standalone-idle-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const worker={
    epoch:0,alive:false,calls:[],
    async probe(){return {session_id:1,user_sid:'S-1-5-21-1-2-3-4',is_system:false};},
    async start(){if(!this.alive){this.alive=true;this.epoch++;}},
    isAlive(){return this.alive;},
    async close(){this.alive=false;},
    async invoke(selection,operation,args){
      this.calls.push({operation,args});
      if(operation==='desktop_info')return {protocol_version:1,displays:[{id:'screen-1',x:0,y:0,width:10,height:10,primary:true}],display_revision:'rev-1'};
      // Exactly what the source-side diffuser replies for identical pixels.
      if(operation==='desktop_frame')return {meta:{frame_id:'frame-1',view_revision:'view-1',age_ms:5,width:10,height:10,
        encoding:'unchanged',changed:false,patches:[],payload_length:0,next_poll_ms:500}};
      return {};
    },
  };
  const forbidden=()=>{throw new Error('a standalone desktop must never contact HASHI');};
  const installation=new StandaloneDesktopInstallation({worker,registry:{get:forbidden,active:forbidden,list:forbidden},
    gateway:{request:forbidden,probe:forbidden},platform:'win32',env:{HASHI_WORKBENCH_STATE_DIR:state}});
  const localBackend=new StandaloneDesktopService({installation,worker});
  const app=express();
  const proxy=createRemoteDesktopProxy({registry:{get:forbidden,active:forbidden},gateway:{request:forbidden,probe:forbidden},
    installation,localBackend,connectionKeyFor:forbidden,enabled:()=>installation.config.enabled});
  app.post('/desktop',express.json(),proxy);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{await localBackend.reset();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base='http://127.0.0.1:'+server.address().port;
  const send=(body)=>fetch(base+'/desktop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const id='client-1',connection_id='local-desktop';
  const targets=await (await send({operation:'targets',client_id:id,connection_id})).json();
  const key=targets.connection_key,target=targets.targets[0];
  const opened=await (await send({operation:'open',client_id:id,connection_id,connection_key:key,target})).json();
  const common={client_id:id,connection_id,connection_key:key,session_id:opened.session_id};
  const frame=await send({...common,operation:'frame',refresh_profile:'smooth',after_frame:'frame-1'});
  assert.equal(frame.status,204,'no bytes may travel while the screen is unchanged');
  const meta=JSON.parse(frame.headers.get('x-desktop-meta'));
  assert.equal(meta.frame_id,'frame-1','the cursor must not move on an unchanged reply');
  assert.equal(meta.next_poll_ms,500,'the reply carries the backed-off poll interval');
  assert.equal(await frame.text(),'');
});
