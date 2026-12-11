import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { createAgentActivityRouter } from './agent_activity_routes.js';

async function fixture(t, behavior = {}) {
  const calls = [];
  const app = express(); app.use(express.json());
  app.use('/api', createAgentActivityRouter({
    connectionForRequest(req) {
      if (behavior.stale || req.get('x-workbench-connection-id') !== 'hashi3'
          || req.get('x-workbench-connection-scope') !== 'scope3') {
        throw Object.assign(new Error('stale'), { code: 'connection_changed', status: 409 });
      }
      return { id: 'hashi3' };
    },
    bridgeForConnection(connection) {
      assert.equal(connection.id, 'hashi3');
      return async (path, options) => {
        calls.push({ path, options });
        if (behavior.bridgeStale) throw Object.assign(new Error('changed'), {code:'hashi_connection_changed',status:409});
        if (behavior.lost) throw new Error('lost reply');
        if (behavior.status) return new Response(JSON.stringify(behavior.body || {}), { status: behavior.status });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };
    },
  }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const request = (path, body, method = 'POST') => fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-workbench-connection-id': 'hashi3',
      'x-workbench-connection-scope': 'scope3', 'x-workbench-session': 'test-session' },
    body: JSON.stringify(body),
  });
  return { calls, request };
}
const revision = 'a'.repeat(64);
const confirmedJob = { kind: 'cron', expected_revision: revision, only_disabled: true,
  authorization: 'explicit_user_authorization' };

test('management failures preserve only correlated public details without replay', async t => {
  const diagnosticRef='operr_'+'c'.repeat(24);
  const message='保存结果待确认，请先核对。诊断编号：'+diagnosticRef;
  const backend={ok:false,error_code:'outcome_unknown',message,diagnostic_ref:diagnosticRef,
    failure_phase:'persist',cause_code:'sys_delete_persist_access_denied',
    effect_state:'unconfirmed',accepted:null,retry_safe:false,private_detail:'never-copy'};
  const {calls,request}=await fixture(t,{status:503,body:backend});
  const response=await request('agents/momo/system-prompts/2/delete-if-unchanged',
    {expected_revision:revision,authorization:'explicit_user_authorization'});
  const body=await response.json();
  assert.equal(response.status,503);
  assert.equal(body.message,message);
  assert.equal(body.diagnostic_ref,diagnosticRef);
  assert.equal(body.accepted,null);
  assert.equal(body.private_detail,undefined);
  assert.equal(calls.length,1);
});

test('routes task state and exact confirmed deletion to the selected Agent and connection', async t => {
  const { calls, request } = await fixture(t);
  assert.equal((await request('agents/momo/scheduler/jobs/job-a', {kind:'cron',enabled:false}, 'PATCH')).status, 200);
  assert.equal((await request('agents/momo/scheduler/jobs/job-a/delete-if-unchanged', confirmedJob)).status, 200);
  assert.equal((await request('agents/momo/system-prompts/2/delete-if-unchanged',
    {expected_revision:revision,authorization:'explicit_user_authorization'})).status, 200);
  assert.deepEqual(calls.map(call => [call.path, call.options.method]), [
    ['/api/agents/momo/scheduler/jobs/job-a','PATCH'],
    ['/api/agents/momo/scheduler/jobs/job-a/delete-if-unchanged','POST'],
    ['/api/agents/momo/system-prompts/2/delete-if-unchanged','POST'],
  ]);
  assert.deepEqual(JSON.parse(calls[1].options.body), confirmedJob);
  assert.equal(calls[2].options.headers['x-workbench-session'], 'test-session');
});

test('stale connections and invalid or unconfirmed targets never reach HASHI', async t => {
  const { calls, request } = await fixture(t);
  for (const body of [
    {...confirmedJob, authorization:'wrong'}, {...confirmedJob, expected_revision:'stale'},
    {...confirmedJob, only_disabled:'true'}, {...confirmedJob, other:'data'}
  ]) assert.equal((await request('agents/momo/scheduler/jobs/job-a/delete-if-unchanged',body)).status,400);
  assert.equal((await request('agents/momo/system-prompts/11/delete-if-unchanged',
    {expected_revision:revision,authorization:'explicit_user_authorization'})).status,400);
  assert.equal(calls.length,0);
  const stale = await fixture(t,{stale:true});
  assert.equal((await stale.request('agents/momo/scheduler/jobs/job-a/delete-if-unchanged',confirmedJob)).status,409);
  assert.equal(stale.calls.length,0);
});

test('changed snapshots pass through, unsupported routes never fall back, lost replies remain unknown', async t => {
  const changed = await fixture(t,{status:409,body:{ok:false,error_code:'snapshot_changed'}});
  const conflict = await changed.request('agents/momo/scheduler/jobs/job-a/delete-if-unchanged',confirmedJob);
  assert.equal(conflict.status,409); assert.equal((await conflict.json()).error_code,'snapshot_changed');
  const old = await fixture(t,{status:404,body:{ok:false}});
  assert.equal((await old.request('agents/momo/scheduler/jobs/job-a/delete-if-unchanged',confirmedJob)).status,404);
  assert.equal(old.calls.length,1);
  const lost = await fixture(t,{lost:true});
  const unknown = await lost.request('agents/momo/scheduler/jobs/job-a/delete-if-unchanged',confirmedJob);
  assert.equal((await unknown.json()).error_code,'outcome_unknown'); assert.equal(lost.calls.length,1);
  const ambiguousToggle = await fixture(t,{status:409,body:{ok:false}});
  assert.equal((await (await ambiguousToggle.request('agents/momo/scheduler/jobs/job-a',
    {kind:'cron',enabled:false},'PATCH')).json()).error_code,'outcome_unknown');
  const tooLarge = await fixture(t,{status:200,body:{ok:true,extra:'x'.repeat(70000)}});
  assert.equal((await (await tooLarge.request('agents/momo/scheduler/jobs/job-a/delete-if-unchanged',
    confirmedJob)).json()).error_code,'outcome_unknown');
  const changedConnection = await fixture(t,{bridgeStale:true});
  assert.equal((await (await changedConnection.request('agents/momo/scheduler/jobs/job-a/delete-if-unchanged',
    confirmedJob)).json()).error_code,'connection_changed');
});

test('parked deletion forwards only confirmed revisions for valid topic slots', async t => {
  const { calls, request } = await fixture(t);
  const confirmed = { expected_revision:revision, authorization:'explicit_user_authorization' };
  assert.equal((await request('agents/momo/parked-topics/12/delete-if-unchanged', confirmed)).status, 200);
  assert.equal(calls[0].path, '/api/agents/momo/parked-topics/12/delete-if-unchanged');
  assert.deepEqual(JSON.parse(calls[0].options.body), confirmed);
  for (const slot of ['0', '01', 'not-a-slot', '9007199254740992']) {
    assert.equal((await request(`agents/momo/parked-topics/${slot}/delete-if-unchanged`, confirmed)).status, 400);
  }
  assert.equal((await request('agents/momo/parked-topics/1/delete-if-unchanged',
    { expected_revision:revision, authorization:'wrong' })).status, 400);
  assert.equal(calls.length, 1);
  const old = await fixture(t, { status:404, body:{ok:false} });
  assert.equal((await old.request('agents/momo/parked-topics/1/delete-if-unchanged', confirmed)).status, 404);
  assert.equal(old.calls.length, 1);
});

test('workzone changes carry a valid exact revision, slot and user-confirmed removal', async t => {
  const { calls, request } = await fixture(t);
  const set = { expected_revision:7, mode:'add', path:'C:\\work\\new' };
  const remove = { expected_revision:8, authorization:'explicit_user_authorization' };
  assert.equal((await request('agents/momo/workzones/1', set, 'PUT')).status, 200);
  assert.equal((await request('agents/momo/workzones/main/delete-if-unchanged', remove)).status, 200);
  assert.deepEqual(calls.map(call => [call.path, call.options.method]), [
    ['/api/agents/momo/workzones/1', 'PUT'],
    ['/api/agents/momo/workzones/main/delete-if-unchanged', 'POST'],
  ]);
  assert.deepEqual(JSON.parse(calls[0].options.body), set);
  for (const slot of ['0', '10', 'other']) {
    assert.equal((await request(`agents/momo/workzones/${slot}`, set, 'PUT')).status, 400);
  }
  for (const bad of [
    {...set,expected_revision:-1}, {...set,expected_revision:'7'},
    {...set,mode:'unknown'}, {...set,path:' '}, {...set,path:'bad\npath'}, {...set,extra:true},
  ]) assert.equal((await request('agents/momo/workzones/1', bad, 'PUT')).status, 400);
  assert.equal((await request('agents/momo/workzones/1/delete-if-unchanged',
    {...remove,authorization:'wrong'})).status, 400);
  assert.equal(calls.length, 2);
});

test('workzone conflicts and lost replies never fall back or retry', async t => {
  const edit = {expected_revision:7,mode:'replace',path:'C:\\work\\old'};
  const changed = await fixture(t,{status:409,body:{ok:false,error_code:'workzone_revision_conflict'}});
  const conflict = await changed.request('agents/momo/workzones/1',edit,'PUT');
  assert.equal(conflict.status,409);
  assert.equal((await conflict.json()).error_code,'workzone_revision_conflict');
  assert.equal(changed.calls.length,1);
  const lost = await fixture(t,{lost:true});
  const unknown = await lost.request('agents/momo/workzones/1',edit,'PUT');
  assert.equal((await unknown.json()).error_code,'outcome_unknown');
  assert.equal(lost.calls.length,1);
  const stale = await fixture(t,{stale:true});
  assert.equal((await stale.request('agents/momo/workzones/1',edit,'PUT')).status,409);
  assert.equal(stale.calls.length,0);
});
