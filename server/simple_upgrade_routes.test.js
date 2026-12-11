import test from 'node:test';import assert from 'node:assert/strict';import express from 'express';
import {createSimpleUpgradeRouter} from './simple_upgrade_routes.js';
const session={session_id:'s',agent_id:'a',context_generation:2,title:'Test',revision:1};
const capabilities={ok:true,session_api_version:'1.0',message_freshness:{capability:'message_freshness_v1',pending_receipt_supported:true},frontend_connector:{atomic_run_admission:true,content_types:['text']}};
async function serve(t,bridge){const app=express();app.use(express.json());app.use('/api/simple',createSimpleUpgradeRouter({captureBridge:req=>{
 if(req.get('x-workbench-connection-id')!=='c')throw Object.assign(new Error('hashi_connection_changed'),{status:409});
 return {connection:{id:'c',remote_url:'http://hashi'},request:bridge};
}}));const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
return (route,options={})=>fetch(`http://127.0.0.1:${server.address().port}/api/simple${route}`,{...options,headers:{'Content-Type':'application/json','x-workbench-connection-id':'c',...options.headers}});}
const response=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
test('lists canonical sessions without a parallel store',async t=>{const seen=[];const call=await serve(t,async route=>{seen.push(route);return response(route.includes('primary-session')?{ok:true,session}:{ok:true,sessions:[session]});});
const result=await (await call('/sessions/a')).json();assert.deepEqual(result.sessions,[session]);assert.equal(result.primary.session_id,'s');assert.equal(seen.length,2);
});
test('rejects cross-agent rename and stale selected connection',async t=>{let mutations=0;const call=await serve(t,async(route,options)=>{if(options?.method)mutations++;return response({ok:true,session:{...session,agent_id:'other'}});});
assert.equal((await call('/sessions/a/s',{method:'PATCH',body:JSON.stringify({title:'new',expected_revision:1})})).status,404);assert.equal(mutations,0);
assert.equal((await call('/sessions/a',{headers:{'x-workbench-connection-id':'stale'}})).status,409);
});
test('rejects handoff after context generation changed',async t=>{const call=await serve(t,async()=>response({ok:true,session}));const result=await call('/browser/handoff',{method:'POST',body:JSON.stringify({agent_id:'a',session_id:'s',context_generation:1,handoff_id:'h',tab_id:'t',task:'Read this page'})});assert.equal(result.status,409);});
test('admission uses canonical Run API and retains explicit browser scope',async t=>{const sent=[];const call=await serve(t,async(route,options)=>{
 if(route==='/api/v1/sessions/s')return response({ok:true,session});if(route==='/api/v1/capabilities')return response(capabilities);
 if(route==='/api/v1/sessions/s/runs'){sent.push(JSON.parse(options.body));return response({ok:true,session_id:'s',context_generation:2,run_id:'run',request_id:'request',message_id:'message',state:'queued'});}
 throw new Error(`Unexpected route ${route}`);
});const result=await call('/browser/handoff',{method:'POST',body:JSON.stringify({agent_id:'a',session_id:'s',context_generation:2,handoff_id:'h',tab_id:'t',permission:'read',task:'Read this page'})});
assert.equal(result.status,202);assert.equal((await result.json()).request_id,'request');assert.equal(sent.length,1);assert.match(JSON.stringify(sent[0]),/embedded/);assert.match(JSON.stringify(sent[0]),/handoff_id/);assert.equal(sent[0].source_message_id,'browser-handoff:h');assert.equal(Number.isNaN(Date.parse(sent[0].originated_at)),false);
});

test('selected-session native context and browser handoff never resolve or change primary',async t=>{
 const secondary={...session,session_id:'selected'};const paths=[];const sent=[];
 const call=await serve(t,async(route,options)=>{
  paths.push(route);
  if(route==='/api/v1/sessions/selected')return response({ok:true,session:secondary});
  if(route==='/api/v1/agents/a/primary-session')return response({ok:true,session});
  if(route==='/api/health')return response({ok:true,instance_id:'HASHI3'});
  if(route==='/api/v1/capabilities')return response(capabilities);
  if(route==='/api/v1/sessions/selected/runs'){sent.push(JSON.parse(options.body));return response({ok:true,session_id:'selected',context_generation:2,run_id:'selected-run',request_id:'selected-request',message_id:'selected-message',state:'queued'});}
  throw new Error(`Unexpected route ${route}`);
 });
 const context=await call('/context/a?session_id=selected&context_generation=2');
 assert.equal(context.status,200);assert.equal((await context.json()).session_id,'selected');
 const admission=await call('/browser/handoff',{method:'POST',body:JSON.stringify({agent_id:'a',session_id:'selected',context_generation:2,handoff_id:'h-selected',tab_id:'t-selected',task:'Read this selected conversation page'})});
 assert.equal(admission.status,202);assert.equal(sent.length,1);assert.equal(sent[0].session_context_generation,2);
 assert.ok(!paths.some(route=>route.includes('primary-session')));
});

test('selected native context refuses foreign Agent and stale generation before browser admission',async t=>{
 let posts=0;const call=await serve(t,async(route,options)=>{
  if(options?.method)posts++;
  if(route==='/api/health')return response({ok:true,instance_id:'HASHI3'});
  return response({ok:true,session:{...session,session_id:'selected',agent_id:route.includes('foreign')?'other':'a'}});
 });
 assert.equal((await call('/context/a?session_id=foreign&context_generation=2')).status,404);
 assert.equal((await call('/context/a?session_id=selected&context_generation=1')).status,409);
 assert.equal((await call('/browser/handoff',{method:'POST',body:JSON.stringify({agent_id:'a',session_id:'foreign',context_generation:2,handoff_id:'h',tab_id:'t',task:'Read'})})).status,404);
 assert.equal(posts,0);
});

test('selected native context fails closed when context generation is omitted',async t=>{
 let calls=0;
 const call=await serve(t,async()=>{calls++;return response({ok:true,session});});
 const result=await call('/context/a?session_id=s');
 assert.equal(result.status,400);
 assert.equal((await result.json()).error_code,'browser_context_required');
 assert.equal(calls,0);
});

test('new Session uses the canonical HASHI default unless the user supplies a title',async t=>{
 const bodies=[];
 const call=await serve(t,async(_route,options)=>{
  const body=JSON.parse(options.body);
  bodies.push(body);
  return response({ok:true,session:{...session,title:body.title}});
 });
 assert.equal((await call('/sessions/a',{method:'POST',body:JSON.stringify({})})).status,201);
 assert.deepEqual(bodies[0],{agent_id:'a'});
 assert.equal((await call('/sessions/a',{method:'POST',body:JSON.stringify({title:'  User title  '})})).status,201);
 assert.deepEqual(bodies[1],{agent_id:'a',title:'User title'});
});

test('passes archived listing and revision-checked status changes to HASHI',async t=>{
 const paths=[];let update;
 const call=await serve(t,async(route,options={})=>{
  paths.push(route);
  if(options.method==='PATCH'){update=JSON.parse(options.body);return response({ok:true,session:{...session,status:update.status,revision:2}});}
  if(route.includes('primary-session'))return response({ok:true,session});
  if(route==='/api/v1/sessions/s')return response({ok:true,session});
  return response({ok:true,sessions:[session]});
 });
 assert.equal((await call('/sessions/a?include_archived=1')).status,200);
 assert.ok(paths.some(route=>route.includes('include_archived=1')));
 assert.equal((await call('/sessions/a/s',{method:'PATCH',body:JSON.stringify({status:'archived',expected_revision:1})})).status,200);
 assert.deepEqual(update,{status:'archived',expected_revision:1});
});
test('settings context exposes the selected HASHI capability contract',async t=>{
 const paths=[];
 const call=await serve(t,async route=>{
  paths.push(route);
  if(route==='/api/health')return response({ok:true,instance_id:'HASHI3'});
  if(route==='/api/v1/capabilities')return response({ok:true,settings:{version:1,operations:['privacy.read']}});
  if(route==='/api/v1/agents')return response({ok:true,agents:[{agent_id:'a'}]});
  throw new Error('Unexpected route '+route);
 });
 const result=await (await call('/settings/context')).json();
 assert.equal(result.instance_id,'HASHI3');
 assert.deepEqual(result.settings.operations,['privacy.read']);
 assert.deepEqual(result.agents,[{agent_id:'a'}]);
 assert.equal(paths.length,3);
});

test('settings adapter forwards only typed operations to the explicit instance and Agent',async t=>{
 const seen=[];
 const call=await serve(t,async(route,options={})=>{
  seen.push({route,options});
  return response({ok:true,target:{instance_id:'HASHI3',agent_id:'a'},result:{}});
 });
 const envelope={
  type:'hashi.frontend-settings-operation',version:1,request_id:'settings-test-1',
  target:{instance_id:'HASHI3',agent_id:'a'},
  operation:'activity.scheduler.create',
  payload:{kind:'cron',task_id:'daily',schedule:'0 9 * * *',prompt:'Review work'},
 };
 const result=await call('/settings/a/activity',{method:'POST',body:JSON.stringify(envelope)});
 assert.equal(result.status,201);
 assert.equal(seen[0].route,'/api/v1/agents/a/settings/activity');
 assert.deepEqual(JSON.parse(seen[0].options.body),envelope);

 const foreign={...envelope,target:{instance_id:'HASHI3',agent_id:'other'}};
 assert.equal((await call('/settings/a/activity',{method:'POST',body:JSON.stringify(foreign)})).status,400);
 assert.equal(seen.length,1);
 const permissionRead=await call('/settings/a/permissions?instance_id=HASHI3');
 assert.equal(permissionRead.status,200);
 assert.equal(seen[1].route,'/api/v1/agents/a/settings/permissions?instance_id=HASHI3');
 const permissionEnvelope={...envelope,request_id:'settings-permission-1',
  operation:'permissions.set_access_scope',
  payload:{backend:'codex-cli',expected_current_scope:'project',access_scope:'workspace',confirm_scope_expansion:false}};
 const permissionWrite=await call('/settings/a/permissions',{method:'PATCH',body:JSON.stringify(permissionEnvelope)});
 assert.equal(permissionWrite.status,200);
 assert.equal(seen[2].route,'/api/v1/agents/a/settings/permissions');
 assert.deepEqual(JSON.parse(seen[2].options.body),permissionEnvelope);

});

test('settings adapter requires explicit target and confirms destructive Scheduler changes',async t=>{
 let calls=0;
 const call=await serve(t,async()=>{calls++;return response({ok:true});});
 assert.equal((await call('/settings/a/privacy')).status,400);
 const envelope={
  type:'hashi.frontend-settings-operation',version:1,request_id:'settings-delete-1',
  target:{instance_id:'HASHI3',agent_id:'a'},
  operation:'activity.scheduler.delete',payload:{kind:'cron'},
 };
 const denied=await call('/settings/a/activity/jobs/daily',{method:'DELETE',body:JSON.stringify(envelope)});
 assert.equal(denied.status,403);
 assert.equal(calls,0);
});

test('optional capabilities and primary session failures keep the main data', async t => {
  const optionalFailure = payload => new Response(JSON.stringify(payload), {
    status: 503, headers: { 'Content-Type': 'application/json' },
  });
  const call = await serve(t, async route => {
    if (route === '/api/health') return response({ ok: true, instance_id: 'HASHI3' });
    if (route === '/api/v1/agents') return response({ ok: true, agents: [{ id: 'a', name: 'Agent A' }] });
    if (route === '/api/v1/capabilities') return optionalFailure({ ok: false, error_code: 'capabilities_unavailable' });
    if (route.startsWith('/api/v1/sessions?')) return response({ ok: true, sessions: [session] });
    if (route === '/api/v1/agents/a/primary-session') return optionalFailure({ ok: false, error_code: 'primary_session_unavailable' });
    throw new Error(`Unexpected route ${route}`);
  });

  const settings = await call('/settings/context');
  assert.equal(settings.status, 200, 'a missing capabilities route must not blank the settings page');
  const settingsBody = await settings.json();
  assert.equal(settingsBody.settings, null);
  assert.deepEqual(settingsBody.agents, [{ id: 'a', name: 'Agent A' }]);
  assert.equal(settingsBody.instance_id, 'HASHI3');

  const sessions = await call('/sessions/a');
  assert.equal(sessions.status, 200, 'a missing primary session must not hide the conversation list');
  const sessionBody = await sessions.json();
  assert.deepEqual(sessionBody.sessions, [session]);
  assert.equal(sessionBody.primary, null);
});

test('a never-answering optional request cannot hold back the main data', async t => {
  const call = await serve(t, async (route) => {
    if (route === '/api/health') return response({ ok: true, instance_id: 'HASHI3' });
    if (route === '/api/v1/agents') return response({ ok: true, agents: [{ id: 'a', name: 'Agent A' }] });
    if (route === '/api/v1/sessions?agent_id=a&limit=100') return response({ ok: true, sessions: [session] });
    if (route === '/api/v1/capabilities'
        || route === '/api/v1/agents/a/primary-session') {
      // Never settles: the optional context is still pending when the answer leaves.
      return new Promise(() => {});
    }
    throw new Error(`Unexpected route ${route}`);
  });

  const startedSettings = Date.now();
  const settings = await call('/settings/context');
  const settingsMs = Date.now() - startedSettings;
  assert.equal(settings.status, 200, 'the settings page is answered while capabilities is still pending');
  assert.ok(settingsMs < 3000, `the answer is not held by the pending capabilities (${settingsMs}ms)`);
  const settingsBody = await settings.json();
  assert.equal(settingsBody.instance_id, 'HASHI3');
  assert.deepEqual(settingsBody.agents, [{ id: 'a', name: 'Agent A' }]);
  assert.equal(settingsBody.settings, null);

  const startedSessions = Date.now();
  const sessions = await call('/sessions/a');
  const sessionsMs = Date.now() - startedSessions;
  assert.equal(sessions.status, 200, 'the session list is answered while primary-session is still pending');
  assert.ok(sessionsMs < 3000, `the answer is not held by the pending primary session (${sessionsMs}ms)`);
  const sessionBody = await sessions.json();
  assert.deepEqual(sessionBody.sessions, [session]);
  assert.equal(sessionBody.primary, null);
});