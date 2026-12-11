import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatSearchService } from './chat_search_service.js';
import { normalizeSearchMessage, readSearchJson } from './chat_search_source.js';

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const query = { connection_id: 'connection-a', query: 'needle' };
function environment(t, options = {}) {
  let connection = { id: 'connection-a', enabled: true, remote_url: 'https://remote.example' }, secret = 'synthetic-secret';
  let clock = 1000;
  const sessions = [{ session_id: 'current-a', agent_id: 'a', status: 'active', context_generation: 2, next_message_ordinal: 503 },
    { session_id: 'old-a', agent_id: 'a', status: 'archived', context_generation: 1, next_message_ordinal: 2 },
    { session_id: 'current-b', agent_id: 'b', status: 'active', context_generation: 1, next_message_ordinal: 2 }];
  const row = (sessionId, ordinal, text, extra = {}) => ({ session_id: sessionId, message_id: `${sessionId}-${ordinal}`,
    ordinal, context_generation: sessionId === 'current-a' && ordinal > 250 ? 2 : 1,
    role: 'assistant', visibility: 'visible', text, created_at: new Date(Date.UTC(2026, 8, 16, 0, 0, ordinal)).toISOString(), ...extra });
  const messages = { 'current-a': Array.from({ length: 502 }, (_, index) => row('current-a', index + 1, index % 2 ? 'needle repeated' : 'ordinary')),
    'old-a': [row('old-a', 1, 'old needle 棉被 C:\\example\\workspace [x].*')], 'current-b': [row('current-b', 1, 'inactive needle')] };
  const calls = [], logs = [];
  const registry = { active: () => connection, sharedToken: () => secret };
  const gateway = { fromInstance: 'WB', async request(path, init) {
    calls.push({ path, init });
    if (options.beforeRead) await options.beforeRead(path, init);
    if (path === '/api/agents?include_inactive=1') return json({ agents: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta', is_active: false }] });
    if (path === '/api/v1/capabilities') return options.capabilityStatus ? json({}, options.capabilityStatus) : json({
      session_api_version: options.primaryOnly ? null : '1.0',
      ...(options.historyApi ? { agent_history_api_version: '1.0' } : {}),
      ...(options.nativeContract ? { limits: {agent_history:{version:'1.0',scope:'owner_agent',opaque_cursor:true}} } : {}),
    });
    const url = new URL(path, 'http://local');
    const historyMatch = /^\/api\/v1\/agents\/([^/]+)\/history$/.exec(url.pathname);
    if (historyMatch) {
      const agentId = decodeURIComponent(historyMatch[1]);
      const limit = Number(url.searchParams.get('limit') || 200);
      const start = Number(url.searchParams.get('cursor') || 0);
      const descending = sessions
        .filter(session => session.agent_id === agentId && session.status !== 'deleted')
        .flatMap(session => messages[session.session_id] || [])
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.message_id.localeCompare(a.message_id));
      const page = descending.slice(start, start + limit);
      const next = start + page.length < descending.length ? String(start + page.length) : null;
      return json({ ok: true, messages: [...page].reverse(), next_cursor: next, history_complete: next === null });
    }
    if (url.pathname === '/api/v1/sessions') {
      const limit = Number(url.searchParams.get('limit') || 100);
      return json({ sessions: sessions.filter(item => item.agent_id === url.searchParams.get('agent_id')).slice(0, limit), next_cursor: null });
    }
    const match = /^\/api\/v1\/sessions\/([^/]+)(\/messages)?$/.exec(url.pathname);
    assert.ok(match, path);
    const id = decodeURIComponent(match[1]);
    if (!match[2]) return json({ session: sessions.find(item => item.session_id === id) });
    return json({ messages: messages[id].filter(item => item.ordinal > Number(url.searchParams.get('after_ordinal') || 0)).slice(0, Number(url.searchParams.get('limit'))), next_cursor: null });
  } };
  const readProjection = async ({ agent, offset }) => {
    if (options.projectionStatus) return json({}, options.projectionStatus);
    const session = sessions.find(item => item.session_id === `current-${agent.id}`);
    return json({ session_id: session.session_id, context_generation: session.context_generation, offset: 1000, message_cursor: 502, history_complete: true,
      messages: offset === undefined ? [] : messages[session.session_id].filter(item => item.context_generation === session.context_generation)
        .map(item => ({ ...item, message_ref: `run:${item.message_id}:${item.role}` })) });
  };
  const service = new ChatSearchService({ registry, gateway, readProjection, now: () => clock, pageBudget: 2,
    debugLog: { record: (event, details) => logs.push({ event, details }) }, ...options.service });
  t.after(() => { for (const id of service.jobs.keys()) service.dispose(id); });
  return { service, sessions, messages, calls, logs, row, readProjection,
    change: patch => { connection = { ...connection, ...patch }; }, rotate: () => { secret = 'rotated'; }, clock: value => { clock = value; } };
}
async function finish(env, options = {}) {
  let result = await env.service.start({ ...query, ...options });
  for (let i = 0; i < 100 && !result.done; i += 1) result = await env.service.advance('connection-a', result.search_id);
  assert.equal(result.done, true);
  return result;
}
async function allResults(service, result) {
  const rows = [...result.results];
  while (result.next_offset != null) {
    result = service.page('connection-a', result.search_id, result.next_offset); rows.push(...result.results);
  }
  return rows;
}

test('global search pages beyond the display window across generations, archived sessions and inactive agents', async t => {
  const env = environment(t); const result = await finish(env); const rows = await allResults(env.service, result);
  assert.equal(result.coverage.complete, true); assert.equal(rows.length, 253);
  assert.ok(rows.some(row => row.session_id === 'old-a'));
  assert.ok(rows.some(row => row.agent_id === 'b'));
  assert.ok(rows.some(row => row.context_generation === 1 && row.session_id === 'current-a'));
  assert.equal(new Set(rows.map(row => row.result_id)).size, rows.length);
  assert.ok(env.calls.some(call => call.path.includes('after_ordinal=400')));
  assert.ok(rows.every(row => !('text' in row) && !('message_context' in row)));
  assert.ok(env.calls.every(call => !call.init.method || call.init.method === 'GET'));
});
test('global search uses Agent history cursors beyond the Session-list ceiling', async t => {
  const env = environment(t, { historyApi: true });
  for (let index = 0; index < 230; index += 1) {
    const sessionId = `deep-history-${index}`;
    env.sessions.push({ session_id: sessionId, agent_id: 'a', status: 'archived', context_generation: 1, next_message_ordinal: 2 });
    env.messages[sessionId] = [env.row(sessionId, 1, `deep-history-needle ${index}`)];
  }
  const result = await finish(env, { agent_id: 'a', query: 'deep-history-needle' });
  const rows = await allResults(env.service, result);
  assert.equal(result.coverage.mode, 'history');
  assert.equal(result.coverage.complete, true);
  assert.equal(rows.length, 230);
  assert.ok(env.calls.some(call => call.path.includes('/api/v1/agents/a/history') && call.path.includes('cursor=')));
  assert.ok(!env.calls.some(call => call.path.startsWith('/api/v1/sessions?')));
});
test('per-agent/current-conversation/sender/date filters compose without changing any Session binding', async t => {
  const env = environment(t);
  env.messages['current-a'][501].role = 'user';
  const result = await finish(env, { agent_id: 'a', current_only: true, sender: 'user' });
  assert.equal(result.found_count, 1); assert.equal(result.results[0].ordinal, 502);
  const dated = await finish(env, { from_ms: Date.UTC(2026, 8, 16, 0, 8), to_ms: Date.UTC(2026, 8, 16, 0, 9) });
  assert.ok(dated.results.every(row => Date.parse(row.timestamp) >= Date.UTC(2026, 8, 16, 0, 8)));
  assert.equal(env.sessions[0].context_generation, 2);
});
test('Session projection excludes hidden/internal records and never forwards content blocks or local path metadata', async t => {
  const env = environment(t);
  const session = env.sessions[0];
  for (const extra of [{ visibility: 'hidden' }, { role: 'tool' }, { role: 'thinking' }, { kind: 'tool_result' }, { deleted: true }, { presentation_enabled: false }]) {
    assert.equal(normalizeSearchMessage(env.row('current-a', 1, 'needle', extra), { agentId: 'a', session }), null);
  }
  assert.equal(normalizeSearchMessage({ role: 'assistant', text: 'missing identity', visibility: 'visible' }, { agentId: 'a', session }), null);
  const row = normalizeSearchMessage(env.row('current-a', 1, 'needle', { history_eligible: false, content: [{ privateToken: 'never' }], message_context: { password: 'never' } }), { agentId: 'a', session });
  assert.equal(row.text, 'needle'); assert.equal(JSON.stringify(row).includes('never'), false);
  const { CHAT_PATH_PREFIX, CHAT_PATH_SUFFIX } = await import('./chat_path_attachments.js');
  const privateRow = normalizeSearchMessage(env.row('current-a', 1, `${CHAT_PATH_PREFIX}{"private":"hidden-needle"}${CHAT_PATH_SUFFIX}visible body`), { agentId: 'a', session });
  assert.equal(privateRow.text, 'visible body');
});
test('context is independently re-read, generation-scoped and read-only; revoked or deleted results fail closed', async t => {
  const env = environment(t); const result = await finish(env);
  const old = (await allResults(env.service, result)).find(row => row.session_id === 'old-a');
  const context = await env.service.context('connection-a', result.search_id, old.result_id);
  assert.equal(context.read_only, true); assert.equal(context.session_id, 'old-a'); assert.equal(context.messages[0].text, env.messages['old-a'][0].text);
  env.messages['old-a'][0].visibility = 'hidden';
  await assert.rejects(env.service.context('connection-a', result.search_id, old.result_id), { code: 'search_result_unavailable' });
  env.sessions[1].status = 'deleted';
  await assert.rejects(env.service.context('connection-a', result.search_id, old.result_id), { code: 'search_result_unavailable' });
});
test('scope changes, URL edits and credential rotation invalidate every cached result operation', async t => {
  for (const mutation of [env => env.change({ id: 'connection-b' }), env => env.change({ remote_url: 'https://different.example' }), env => env.rotate()]) {
    const env = environment(t); const result = await finish(env); mutation(env);
    assert.throws(() => env.service.page('connection-a', result.search_id), { code: 'search_connection_changed' });
    await assert.rejects(env.service.context('connection-a', result.search_id, result.results[0].result_id), { code: 'search_connection_changed' });
  }
});
test('connection change while an upstream read is pending cannot return another backend’s history', async t => {
  let release; let env;
  env = environment(t, { beforeRead: path => path.includes('/messages?') ? new Promise(resolve => { release = resolve; }) : undefined });
  const first = await env.service.start(query);
  const pending = (async () => { let result = first; while (!result.done) result = await env.service.advance('connection-a', result.search_id); })();
  while (!release) await new Promise(resolve => setImmediate(resolve));
  env.change({ remote_url: 'https://replacement.example' }); release();
  await assert.rejects(pending, { code: 'search_connection_changed' });
});
test('an unsupported Session API degrades explicitly to primary history; authorization errors never downgrade', async t => {
  const env = environment(t, { primaryOnly: true }); const result = await finish(env);
  assert.equal(result.coverage.mode, 'primary'); assert.equal(result.coverage.complete, false);
  assert.ok(result.coverage.reasons.includes('search_primary_only')); assert.ok(result.found_count > 0);
  const denied = environment(t, { capabilityStatus: 403 });
  await assert.rejects(finish(denied), { code: 'search_forbidden' });
  const projectedDenied = environment(t, { projectionStatus: 403 });
  await assert.rejects(finish(projectedDenied), { code: 'search_forbidden' });
});
test('truncated upstream session enumeration is never reported as complete', async t => {
  const env = environment(t); env.sessions.splice(1);
  env.messages['current-a'] = [];
  for (let i = 0; i < 99; i++) {
    env.sessions.push({ ...env.sessions[0], session_id: `history-${i}` }); env.messages[`history-${i}`] = [];
  }
  const result = await finish(env, { agent_id: 'a' });
  assert.equal(result.coverage.complete, false); assert.ok(result.coverage.reasons.includes('search_session_limit'));
});
test('bounded result snapshots expire, reject forged cursors and do not grow after new messages arrive', async t => {
  const env = environment(t); const result = await finish(env);
  assert.throws(() => env.service.page('connection-a', result.search_id, -1), { code: 'search_cursor_invalid' });
  env.messages['current-b'].push(env.row('current-b', 2, 'new needle'));
  assert.equal(env.service.page('connection-a', result.search_id).found_count, result.found_count);
  env.clock(400000);
  assert.throws(() => env.service.page('connection-a', result.search_id), { code: 'search_expired' });
  const limited = environment(t, { service: { resultLimit: 3 } });
  const capped = await finish(limited);
  assert.equal(capped.found_count, 3); assert.equal(capped.coverage.complete, false);
});
test('search cancellation is abortable and malformed input is rejected before touching the gateway', async t => {
  const env = environment(t);
  for (const patch of [{ query: '' }, { query: 'a'.repeat(257) }, { path: '/etc/passwd' }, { sender: 'tool' }, { from_ms: NaN }, { current_only: true }]) {
    await assert.rejects(env.service.start({ ...query, ...patch }));
  }
  assert.equal(env.calls.length, 0);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(env.service.start(query, controller.signal), { name: 'AbortError' });
});
test('search diagnostics retain useful counts and timing, never a keyword, snippet or secret', async t => {
  const env = environment(t); await finish(env, { query: 'PRIVATE_QUERY_NEVER_LOG' });
  const dump = JSON.stringify(env.logs);
  assert.match(dump, /query_length/); assert.match(dump, /duration_ms/);
  assert.doesNotMatch(dump, /PRIVATE_QUERY_NEVER_LOG|synthetic-secret|old needle|privateToken/);
});
test('bounded JSON reads reject content-length lies and streaming overflow without reading the rest', async () => {
  const response = new Response('x'.repeat(1000), { headers: { 'content-length': '2' } });
  await assert.rejects(readSearchJson(response, 100), { code: 'search_source_too_large' });
  await assert.rejects(readSearchJson(new Response('<html>login</html>')), { code: 'search_source_invalid' });
});

test('primary-only context continues through canonical pages to locate an older hit beyond the first 200', async t => {
  const env = environment(t, { primaryOnly: true });
  env.service.readProjection = async ({ agent, offset, messageCursor = 0 }) => {
    const session = env.sessions.find(row => row.agent_id === agent.id);
    const rows = Array.from({ length: 301 }, (_, i) => env.row(session.session_id, i + 1, 'needle', { context_generation: session.context_generation,
      message_ref: `legacy:${i + 1}` }));
    return json({ session_id: session.session_id, context_generation: session.context_generation, offset: 1,
      message_cursor: offset === undefined ? 301 : Math.min(301, messageCursor + 200), history_complete: offset === undefined || messageCursor >= 200,
      messages: offset === undefined ? rows.slice(-1) : rows.slice(messageCursor, messageCursor + 200) });
  };
  const result = await finish(env, { agent_id: 'a' });
  const all = await allResults(env.service, result); const target = all.find(row => row.ordinal === 290);
  const context = await env.service.context('connection-a', result.search_id, target.result_id);
  assert.equal(context.target_ref, target.message_ref); assert.ok(context.messages.some(row => row.message_ref === target.message_ref));
  assert.ok(context.messages.length <= 41);
});

test('native advertised history contract avoids the capped Session enumerator', async t => {
  const env=environment(t,{nativeContract:true});
  const result=await finish(env,{agent_id:'a'});
  assert.equal(result.coverage.mode,'history');
  assert.ok(env.calls.some(call=>call.path.startsWith('/api/v1/agents/a/history?')));
  assert.ok(!env.calls.some(call=>call.path.startsWith('/api/v1/sessions?')));
});

test('qualified native filtering returns early, preserves primary-only receipts and keeps query in private POST', async t=>{
  let active={id:'connection-a',enabled:true,remote_url:'https://remote.example'},histories=0,projections=0;
  const calls=[];
  const primary={session_id:'s1',context_generation:1};
  const message={...primary,message_id:'hit',ordinal:1,role:'assistant',visibility:'visible',
    text:'needle',created_at:'2026-01-01T00:00:00Z'};
  const service=new ChatSearchService({registry:{active:()=>active,sharedToken:()=> 'synthetic-only'},
    gateway:{fromInstance:'WB',async request(path,init){
      calls.push({path,init});
      if(path==='/api/agents?include_inactive=1')return json({agents:[{id:'a'}]});
      if(path==='/api/v1/capabilities')return json({session_api_version:'1.0',
        limits:{agent_history:{version:'1.0'}},
        agent_history_search:{version:'1.0',candidate_filter:'literal_superset_v1',method:'POST'}});
      assert.equal(path,'/api/v1/agents/a/history/search');
      assert.equal(init.method,'POST');
      assert.equal(JSON.parse(init.body).query,'needle');
      histories++;
      return json({ok:true,candidate_filter_version:1,messages:[message],scanned_messages:4000,
        history_complete:true,next_cursor:null});
    }},
    async readProjection({limit}){
      projections++;
      return json({...primary,messages:limit?[]:[{...message,message_id:null,message_ref:'command:old',
        text:'legacy needle command receipt'}],history_complete:true,offset:1,message_cursor:1});
    },pageBudget:10});
  t.after(()=>{for(const id of service.jobs.keys())service.dispose(id);});
  const first=await service.start({...query,agent_id:'a'});
  assert.equal(first.found_count,1);assert.equal(projections,0);
  let result=first;
  for(let i=0;i<10&&!result.done;i++)result=await service.advance('connection-a',result.search_id);
  assert.equal(result.done,true);assert.equal(result.coverage.complete,true);
  assert.equal(result.found_count,2);assert.equal(histories,1);assert.equal(projections,2);
  assert.equal(result.coverage.scanned_messages,4001);
  const {containsPrivateUpstreamContent}=await import('./request_privacy_policy.js');
  assert.equal(containsPrivateUpstreamContent('https://remote/workbench/v1/proxy/api/v1/agents/a/history/search'),true);
  assert.equal(calls.some(call=>call.path.includes('needle')),false);
  active={...active,remote_url:'https://changed.example'};
  assert.throws(()=>service.page('connection-a',result.search_id),{code:'search_connection_changed'});
});
