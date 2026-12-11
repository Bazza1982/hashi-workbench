import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RosterLayoutStore, rosterConnectionContext } from './roster_layout_store.js';
import { reconcileRosterDepartures } from './roster_departures.js';
import { makeRosterMemberId, rosterWriteBody } from '../shared/roster_layout_contract.js';

test('only authenticated completed source moves retire memberships; offline, failed and wrong-source facts do not', t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'roster-departure-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const connection={id:'source',remote_url:'http://127.0.0.1:9000',enabled:true};
  const scope=rosterConnectionContext(connection).scopeId, store=new RosterLayoutStore({stateDir:directory});
  const lifecycle='a'.repeat(32);
  const moved=makeRosterMemberId('hashi',scope,'@lifecycle/'+lifecycle);
  const peer=makeRosterMemberId('hashi',scope,'@lifecycle/'+'b'.repeat(32));
  const legacy=makeRosterMemberId('hashi',scope,'kasumi');
  const first=store.put(scope,{schema_version:1,scope_id:scope,expected_revision:0,
    groups:[{id:'g',name:'Original group',member_ids:[moved,peer]}],ungrouped_member_ids:[legacy]});
  const event={package_id:'move-fixture',agent_id:'kasumi',agent_lifecycle_id:lifecycle,
    state:'source_cleaned',completed_at:'2026-11-04T00:00:00Z'};
  const facts={schema_version:1,source_instance_id:'HASHI5',events:[event]};
  const apply=(payload,options={})=>reconcileRosterDepartures({store,connection,authenticatedInstanceId:'hashi5',payload,...options});
  for(const payload of [
    {ok:true,agents:[]},
    {ok:false,agents:[],agent_departures:facts},
    {ok:true,agents:[],agent_departures:{...facts,source_instance_id:'HASHI7'}},
    ...['in_progress','failed','cancelled','source_cleanup_pending'].map(state=>({ok:true,agents:[],agent_departures:{...facts,events:[{...event,state}]}})),
    {ok:true,agents:[],agent_departures:{...facts,events:[{...event,agent_lifecycle_id:''}]}},
  ]){
    assert.equal(apply(payload),null);
    assert.deepEqual(store.get(scope),first);
  }
  const payload={ok:true,agents:[{id:'peer',online:false}],agent_departures:facts};
  assert.throws(()=>apply(payload,{assertCurrent(){throw new Error('connection changed');}}),/connection changed/);
  assert.deepEqual(store.get(scope),first);
  const retired=apply(payload);
  assert.deepEqual(retired.groups[0].member_ids,[peer]);
  assert.deepEqual(retired.ungrouped_member_ids,[]);
  assert.throws(()=>store.put(scope,rosterWriteBody(first)),{code:'roster_revision_conflict'});
  assert.deepEqual(apply(payload),retired,'replaying the same completion is idempotent');
  const returned = {...payload, agent_departures: {...facts, returns: [{
    package_id:'return-fixture',agent_id:'kasumi',agent_lifecycle_id:lifecycle,
    state:'target_completed',completed_at:'2026-11-04T01:00:00Z',
  }]}};
  const afterReturn=apply(returned);
  assert.deepEqual(afterReturn.groups[0].member_ids,[peer],'return never revives the old group');
  const assigned=store.put(scope,{...rosterWriteBody(afterReturn),
    groups:[{...afterReturn.groups[0],member_ids:[peer,moved]}]});
  assert.deepEqual(apply(returned),assigned,'a deliberate new assignment survives replay of the old departure');
  const secondMove={...returned,agent_departures:{...returned.agent_departures,
    events:[event,{...event,package_id:'second-move',completed_at:'2026-11-04T02:00:00Z'}]}};
  const leftAgain=apply(secondMove);
  assert.deepEqual(leftAgain.groups[0].member_ids,[peer],'a new departure retires that same lifecycle again');
  assert.throws(()=>store.put(scope,{...rosterWriteBody(leftAgain),
    groups:assigned.groups}),{code:'roster_revision_conflict'});
});

test('real Workbench HTTP ingestion consumes only its authenticated source departure and fences stale editors', async t=>{
  const { spawn }=await import('node:child_process');
  const { once }=await import('node:events');
  const { fileURLToPath }=await import('node:url');
  const http=await import('node:http');
  const { buildHashiAuthHeaders }=await import('./hashi_gateway_auth.js');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-departure-http-'));
  const token='isolated-departure-fixture-token', lifecycle='a'.repeat(32);
  let departed=false, child, output='', beforeAgents=null, sourceIdentity='fixture-source';
  const upstream=http.createServer(async(req,res)=>{
    const chunks=[]; for await(const chunk of req)chunks.push(chunk);
    const body=Buffer.concat(chunks);
    const signed=buildHashiAuthHeaders({sharedToken:token,method:req.method,target:req.url,body,
      fromInstance:req.headers['x-hashi-from-instance'],timestamp:req.headers['x-hashi-timestamp'],nonce:req.headers['x-hashi-nonce']});
    assert.equal(req.headers['x-hashi-digest'],signed['X-Hashi-Digest']);
    const url=new URL(req.url,'http://localhost');
    if(url.pathname.endsWith('/api/agents')&&beforeAgents)await beforeAgents();
    let payload={ok:true};
    if(url.pathname==='/workbench/v1/status')payload={ok:true,workbench_online:true,instance:{instance_id:sourceIdentity}};
    else if(url.pathname.endsWith('/api/agents'))payload={ok:true,
      agents:[{id:'peer',name:'peer',online:true,is_active:true,agent_lifecycle_id:'b'.repeat(32)},
        ...(!departed?[{id:'kasumi',name:'kasumi',online:true,is_active:true,agent_lifecycle_id:lifecycle}]:[])],
      agent_departures:{schema_version:1,source_instance_id:'fixture-source',events:departed?[{
        package_id:'completed-fixture',agent_id:'kasumi',agent_lifecycle_id:lifecycle,state:'source_cleaned',
        completed_at:'2026-11-04T00:00:00Z'}]:[]}};
    res.writeHead(200,{'Content-Type':'application/json'}); res.end(JSON.stringify(payload));
  });
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
  const reserve=http.createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');
  const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  const connection={id:'fixture-source',display_name:'Fixture',enabled:true,remote_url:'http://127.0.0.1:'+upstream.address().port};
  const context=rosterConnectionContext(connection), origin='http://127.0.0.1:'+port;
  const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  t.after(async()=>{
    if(child&&child.exitCode===null){child.kill('SIGTERM');await once(child,'exit');}
    upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));
    fs.rmSync(root,{recursive:true,force:true});
  });
  child=spawn(process.execPath,['server/index.js'],{cwd:repo,env:{...process.env,PORT:String(port),
    BRIDGE_U_API:'',HASHI_REMOTE_URL:'',HASHI_REMOTE_SHARED_TOKEN:token,
    HASHI_WORKBENCH_STATE_DIR:path.join(root,'state'),HASHI_WORKBENCH_DATA_DIR:path.join(root,'data'),
    HASHI_WORKBENCH_OBSERVABILITY_DIR:path.join(root,'logs'),
    HASHI_WORKBENCH_CONNECTIONS_JSON:JSON.stringify({active_connection:connection.id,connections:[connection]})},
    stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{output+=chunk;});
  let ready=false;const deadline=Date.now()+15000;
  while(Date.now()<deadline){
    if(child.exitCode!==null)throw new Error(output);
    try{if((await fetch(origin+'/api/config')).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.equal(ready,true,output);
  // A save must say which authority the draft was built against; this client is
  // using the local Workbench copy.
  const headers={'Content-Type':'application/json','X-Workbench-Connection-Id':connection.id,
    'X-Workbench-Group-Source':'workbench',
    'X-Workbench-Connection-Scope':context.endpointFingerprint};
  const moved=makeRosterMemberId('hashi',context.scopeId,'@lifecycle/'+lifecycle);
  const peer=makeRosterMemberId('hashi',context.scopeId,'@lifecycle/'+'b'.repeat(32));
  const legacy=makeRosterMemberId('hashi',context.scopeId,'kasumi');
  const desired={schema_version:1,scope_id:context.scopeId,expected_revision:0,
    groups:[{id:'g',name:'Engineering',member_ids:[moved,peer]}],ungrouped_member_ids:[legacy]};
  const saved=await fetch(origin+'/api/roster/v1/layout',{method:'PUT',headers,body:JSON.stringify(desired)});
  assert.equal(saved.status,200);
  const original=await saved.json();
  departed=true;
  const layoutPath=path.join(root,'state','roster-layouts.json');
  const originalBytes=fs.readFileSync(layoutPath,'utf8');
  for(const failure of ['corrupt','unavailable']){
    await t.test('healthy authenticated roster survives '+failure+' local roster storage',async()=>{
      const corrupt='{"schema_version":1,"layouts":[]}';
      if(failure==='corrupt')fs.writeFileSync(layoutPath,corrupt);
      else{
        fs.rmSync(layoutPath);
        fs.mkdirSync(layoutPath);
      }
      try{
        const response=await fetch(origin+'/api/config');
        assert.equal(response.status,200);
        const config=await response.json();
        assert.equal(config.warning,undefined,'local group failures must not fail the Agent fetch');
        assert.equal(config.hashi.authenticated_instance_id,'fixture-source');
        assert.deepEqual(config.agents.map(agent=>agent.id),['peer']);
        assert.equal(config.agents[0].online,true,'the healthy live snapshot remains available');
        const cached=await (await fetch(origin+'/api/config?local_only=1')).json();
        assert.equal(cached.agents[0].online,true);
        const layout=await fetch(origin+'/api/roster/v1/layout',{headers});
        assert.equal(layout.status,503,'saved groups remain explicitly unavailable');
        const errorCode='roster_storage_'+failure;
        assert.equal((await layout.json()).error_code,errorCode);
        if(failure==='corrupt')assert.equal(fs.readFileSync(layoutPath,'utf8'),corrupt);
        else assert.deepEqual(fs.readdirSync(layoutPath),[],'unavailable storage is not replaced');
        let warning;
        const logPath=path.join(root,'logs','workbench-server.jsonl');
        const logDeadline=Date.now()+3000;
        while(Date.now()<logDeadline&&!warning){
          if(fs.existsSync(logPath))warning=fs.readFileSync(logPath,'utf8').trim().split('\n')
            .filter(Boolean).map(line=>JSON.parse(line)).find(entry=>entry.event==='roster.reconciliation_failed'
              &&entry.details.error_code===errorCode);
          if(!warning)await new Promise(resolve=>setTimeout(resolve,25));
        }
        assert.equal(warning?.severity,'warning','the isolated reconciliation failure is reported');
      }finally{
        fs.rmSync(layoutPath,{recursive:true,force:true});
        fs.writeFileSync(layoutPath,originalBytes);
      }
      const retained=await (await fetch(origin+'/api/roster/v1/layout',{headers})).json();
      assert.deepEqual(retained,original,'failed reconciliation cannot overwrite existing groups');
    });
  }
  const config=await (await fetch(origin+'/api/config')).json();
  assert.equal(config.hashi.authenticated_instance_id,'fixture-source');
  const cleaned=await (await fetch(origin+'/api/roster/v1/layout',{headers})).json();
  assert.deepEqual(cleaned.groups[0].member_ids,[peer]);
  assert.deepEqual(cleaned.ungrouped_member_ids,[]);
  assert.equal(cleaned.revision,original.revision+1);
  const stale=await fetch(origin+'/api/roster/v1/layout',{method:'PUT',headers,body:JSON.stringify({...desired,expected_revision:original.revision})});
  assert.equal(stale.status,409);
  for(const change of ['connection','source identity']){
    await t.test(change+' changes still reject the captured roster with corrupt local storage', {timeout:5000},async()=>{
      const retainedBytes=fs.readFileSync(layoutPath,'utf8');
      const corrupt='{"schema_version":1,"layouts":[]}';
      fs.writeFileSync(layoutPath,corrupt);
      const entered=Promise.withResolvers(), release=Promise.withResolvers();
      beforeAgents=()=>{entered.resolve();return release.promise;};
      const pending=fetch(origin+'/api/config');
      const updateConnection=()=>fetch(origin+'/api/hashi/connections/'+connection.id,{
        method:'PATCH',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({remote_url:connection.remote_url}),
      });
      try{
        await entered.promise;
        beforeAgents=null;
        if(change==='connection'){
          const changed=await fetch(origin+'/api/hashi/connections/'+connection.id,{
            method:'PATCH',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({remote_url:'http://localhost:'+upstream.address().port}),
          });
          assert.equal(changed.status,200);
        }else{
          sourceIdentity='replacement-source';
          const current=await (await fetch(origin+'/api/config')).json();
          assert.equal(current.warning,undefined);
          assert.equal(current.hashi.authenticated_instance_id,sourceIdentity);
        }
        release.resolve();
        const rejected=await (await pending).json();
        assert.match(rejected.warning,/source changed|connection changed/i,
          'identity failures must not be treated as advisory storage failures');
        assert.equal(fs.readFileSync(layoutPath,'utf8'),corrupt);
      }finally{
        beforeAgents=null;
        release.resolve();
        await pending;
        sourceIdentity='fixture-source';
        assert.equal((await updateConnection()).status,200);
        fs.writeFileSync(layoutPath,retainedBytes);
      }
    });
  }
});
