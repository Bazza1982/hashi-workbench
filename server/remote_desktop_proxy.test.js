import assert from 'node:assert/strict';
import test from 'node:test';
import { createRemoteDesktopProxy as createDesktopProxy, prepareRemoteDesktop as prepareDesktop } from './remote_desktop_proxy.js';
import { containsPrivateRequestContent, containsPrivateUpstreamContent } from './request_privacy_policy.js';
const key='a'.repeat(64);
const target={id:'host-a',enabled:true};
function response() { return {code:200,headers:{},status(n){this.code=n;return this;},set(k,v){this.headers[k]=v;return this;},json(v){this.body=v;return this;},type(v){this.headers['Content-Type']=v;return this;},send(v){this.body=v;return this;},end(){return this;}}; }
function request(operation='targets',more={}) {return {body:{operation,connection_id:'host-a',connection_key:key,client_id:'client-a',...more},get(k){return {'host':'localhost:3001','content-type':'application/json','sec-fetch-site':'same-origin'}[k] || '';}};}
function proxy(gateway,config={}) {return createDesktopProxy({registry:{get:()=>target,active:()=>target},gateway,connectionKeyFor:()=>key,enabled:true,...config});}

test('a temporary desktop service failure retries viewing but never replays input', async () => {
  for (const operation of ['frame','input']) {
    let calls=0; const res=response();
    await proxy({request:async()=>{ calls++; return new Response(JSON.stringify({ok:false,error_code:'desktop_secure_host_unavailable'}), {
      status:503,headers:{'Content-Type':'application/json'} }); }})(request(operation,{session_id:'session-a'}),res);
    assert.equal(calls,1);
    assert.equal(res.body.retryable,operation==='frame');
  }
});
test('feature off means no upstream call', async()=>{
  let calls=0;const res=response();await proxy({request:()=>{calls++;}},{enabled:false})(request(),res);
  assert.equal(res.code,404);assert.equal(calls,0);
});
test('external desktop works by default when desktop is enabled', async()=>{
  const req=request();const get=req.get;req.get=k=>k==='x-forwarded-host'?'workbench.example':get(k);
  const res=response();let calls=0;
  await proxy({fromInstance:'WORKBENCH',request:async()=>{calls++;return new Response(JSON.stringify({ok:true,targets:[]}),{headers:{'Content-Type':'application/json'}});}})(req,res);
  assert.equal(res.code,200);assert.equal(calls,1);assert.deepEqual(res.body.targets,[]);
});
test('explicit external desktop opt-out still blocks before upstream', async()=>{
  const req=request();const get=req.get;req.get=k=>k==='x-forwarded-host'?'workbench.example':get(k);
  const res=response();await proxy({request:()=>{throw new Error('must not call');}},{allowExternal:false})(req,res);
  assert.equal(res.code,403);assert.equal(res.body.error_code,'desktop_external_disabled');
});
test('typed proxy pins existing connection and returns only public fields',async()=>{
  const res=response();let call;
  await proxy({fromInstance:'WORKBENCH',request:async(...args)=>{call=args;return new Response(JSON.stringify({ok:true,targets:[],secret:'never return'}),{headers:{'Content-Type':'application/json'}});}})(request(),res);
  assert.equal(call[0],'/api/v1/desktop/operation');assert.equal(call[2],'host-a');
  assert.equal(res.body.secret,undefined);assert.equal(res.body.connection_key,key);
  assert.ok(res.headers['Cache-Control'].includes('no-store'));
});
test('legacy desktop bound to HASHI A remains usable while chat selects HASHI B', async () => {
  let upstream = 0;
  const registry = {
    get: (id) => id === 'host-a' ? target : null,
    active: () => ({ id: 'host-b', enabled: true }),
  };
  const gateway = { fromInstance: 'WORKBENCH', request: async (_route, _init, id) => {
    assert.equal(id, 'host-a', 'desktop remains pinned to its chosen target');
    upstream++;
    return new Response(JSON.stringify({ ok: true, controlling: true, lease_id: 'lease-a' }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } };
  const res = response();
  await proxy(gateway, { registry })(request('control', {
    session_id: 'session-a', mode: 'acquire', lease_id: 'lease-a',
  }), res);
  assert.equal(res.code, 200, 'changing active chat HASHI must not disable desktop');
  assert.equal(upstream, 1);
  assert.equal(res.body.connection_id, 'host-a');
});

test('a standalone installation still routes a named HASHI connection through its gateway', async () => {
  const localKey = 'b'.repeat(64);
  const gatewayCalls = [];
  const installation = {
    key: localKey,
    resolve: async () => ({ connection: { id: 'local-desktop', enabled: true }, target: {} }),
  };
  const gateway = { fromInstance: 'WORKBENCH', request: async (route, init, id) => {
    gatewayCalls.push({ route, id, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, targets: [] }),
      { headers: { 'Content-Type': 'application/json' } });
  } };
  const localCalls = [];
  const route = proxy(gateway, {
    installation,
    registry: { get: (id) => id === 'host-a' ? target : null },
    localBackend: { request: async (body) => {
      localCalls.push(body.operation);
      return new Response(JSON.stringify({ ok: true, targets: [] }),
        { headers: { 'Content-Type': 'application/json' } });
    } },
  });

  const remote = response();
  await route(request(), remote);
  assert.equal(remote.code, 200);
  assert.equal(remote.body.connection_key, key);
  assert.deepEqual(gatewayCalls.map(({ id, body }) => [id, body.operation]), [['host-a', 'targets']]);
  assert.deepEqual(localCalls, []);

  const wrongKey = response();
  await route(request('frame', { session_id: 'session-a', connection_key: localKey }), wrongKey);
  assert.equal(wrongKey.code, 409);
  assert.equal(gatewayCalls.length, 1);

  const local = response();
  await route(request('targets', { connection_id: 'local-desktop' }), local);
  assert.equal(local.body.connection_key, localKey);
  assert.deepEqual(localCalls, ['targets']);
  assert.equal(gatewayCalls.length, 1);
});

test('connection fencing rejects an input before upstream dispatch',async()=>{
  const req=request('input',{session_id:'session-a'});req.body.connection_key='b'.repeat(64);
  const res=response();await proxy({request:()=>{throw new Error('must not call');}})(req,res);
  assert.equal(res.code,409);assert.equal(res.body.error_code,'desktop_connection_changed');
});
test('frame relay preserves bounded binary JPEG and metadata; no base64 on public leg',async()=>{
  const res=response(),meta={frame_id:'frame-1',view_revision:'view-1',width:64,height:48,age_ms:0};let upstream;
  await proxy({request:async(_path,init)=>{upstream=JSON.parse(init.body);return new Response(Uint8Array.from([255,216,255,217]),{headers:{'Content-Type':'image/jpeg','X-Desktop-Meta':JSON.stringify(meta)}});}})(request('frame',{session_id:'session-a',refresh_profile:'smooth'}),res);
  assert.equal(res.code,200);assert.ok(Buffer.isBuffer(res.body));assert.equal(res.body.length,4);assert.equal(res.headers['X-Desktop-Meta'],JSON.stringify(meta));
  assert.equal(upstream.refresh_profile,'smooth');
});
test('ultra smooth frame reaches the upstream desktop and other operations reject the profile', async()=>{
  const res=response(), meta={frame_id:'frame-2',view_revision:'view-2',width:64,height:48,age_ms:0};
  let upstream;
  await proxy({request:async(_path,init)=>{
    upstream=JSON.parse(init.body);
    return new Response(Uint8Array.from([255,216,255,217]),{headers:{'Content-Type':'image/jpeg','X-Desktop-Meta':JSON.stringify(meta)}});
  }})(request('frame',{session_id:'session-a',refresh_profile:'ultra_smooth'}),res);
  assert.equal(res.code,200);
  assert.equal(upstream.refresh_profile,'ultra_smooth');
  assert.equal(res.headers['X-Desktop-Meta'],JSON.stringify(meta));
  assert.throws(()=>prepareDesktop(request('view',{session_id:'session-a',refresh_profile:'ultra_smooth'}).body),{code:'desktop_invalid_request'});
});
test('invalid operations/fields are refused and all desktop content is private',()=>{
  assert.throws(()=>prepareDesktop({...request().body,operation:'exec'}));
  assert.throws(()=>prepareDesktop({...request().body,hostname:'evil'}));
  assert.equal(containsPrivateRequestContent('/api/remotedesktop/operation'),true);
  assert.equal(containsPrivateRequestContent('/api/desktop/operation'),true);
  assert.equal(containsPrivateUpstreamContent('https://host/workbench/v1/proxy/api/v1/desktop/operation'),true);
});

test('failed desktop operations record their cause without private input or credentials', async()=>{
  const entries=[];
  const debugLog={record:(event,details)=>entries.push({event,details})};
  const res=response();
  await proxy({request:async()=>new Response(JSON.stringify({ok:false,error_code:'desktop_worker_unavailable',layer:'windows',retryable:true}),{
    status:503,headers:{'Content-Type':'application/json'},
  })},{debugLog})(request('input',{session_id:'private-session',lease_id:'private-lease',event:{kind:'text',text:'private-typed-content'}}),res);
  assert.equal(res.code,503);
  assert.deepEqual(entries,[{event:'desktop.operation.failed',details:{operation:'input',connection_id:'host-a',error_code:'desktop_worker_unavailable',layer:'windows',http_status:503}}]);
  assert.equal(JSON.stringify(entries).includes('private-'),false);
  assert.equal(JSON.stringify(entries).includes(key),false);
});

test('a logging failure cannot change the desktop response', async()=>{
  const res=response();
  await proxy({request:async()=>{throw Object.assign(new Error('private transport details'),{code:'desktop_connection_unavailable'});}},
    {debugLog:{record:()=>{throw new Error('disk unavailable');}}})(request(),res);
  assert.equal(res.code,503);
  assert.equal(res.body.error_code,'desktop_connection_unavailable');
});
test('independent previews preserve connection scope and only bounded public pictures',async()=>{
  const res=response(),options={display_ids:['left'],display_revision:'layout-a'};let sent;
  await proxy({request:async(_path,init)=>{
    sent=JSON.parse(init.body);
    return new Response(JSON.stringify({ok:true,display_revision:'layout-a',ttl_ms:2000,private:'do-not-forward',
      previews:[{display_id:'left',width:320,height:180,jpeg:'/9j/2Q==',lease_id:'private'}]}),
      {headers:{'Content-Type':'application/json'}});
  }})(request('previews',{session_id:'session-a',options}),res);
  assert.equal(res.code,200);assert.equal(sent.operation,'previews');assert.deepEqual(sent.options,options);
  assert.equal(JSON.stringify(res.body).includes('private'),false);
  assert.equal(res.body.connection_key,key);assert.equal(res.body.previews[0].width,320);
});
test('preview limits and connection changes fail before upstream; invalid returned pictures are rejected',async()=>{
  let calls=0;const upstream={request:async()=>{calls++;return new Response(JSON.stringify({ok:true,display_revision:'other',
    ttl_ms:2000,previews:[]}),{headers:{'Content-Type':'application/json'}});}};
  const requestBody={session_id:'session-a',options:{display_ids:['left'],display_revision:'layout-a'}};
  const tooMany=response();await proxy(upstream)(request('previews',{...requestBody,
    options:{...requestBody.options,display_ids:['a','b','c','d','e']}}),tooMany);
  assert.equal(tooMany.code,400);assert.equal(calls,0);
  const changed=request('previews',requestBody);changed.body.connection_key='b'.repeat(64);
  const denied=response();await proxy(upstream)(changed,denied);assert.equal(denied.code,409);assert.equal(calls,0);
  const invalid=response();await proxy(upstream)(request('previews',requestBody),invalid);
  assert.equal(invalid.code,502);assert.equal(invalid.body.error_code,'desktop_invalid_preview');assert.equal(calls,1);
});

test('worker-layer upstream failures keep their layer and frame reads stay retryable', async () => {
  const res=response();
  await proxy({request:async()=>new Response(JSON.stringify({ok:false,error_code:'desktop_worker_failed',layer:'worker',retryable:true}),{
    status:503,headers:{'Content-Type':'application/json'},
  })})(request('frame',{session_id:'session-a'}),res);
  assert.equal(res.code,503);
  assert.equal(res.body.error_code,'desktop_worker_failed');
  assert.equal(res.body.layer,'worker');
  assert.equal(res.body.retryable,true);
});

test('HTTP retry propagation covers only idempotent operations: reads and heartbeat/release', async () => {
  const upstream = () => new Response(JSON.stringify({ ok: false, error_code: 'desktop_worker_unavailable', retryable: true }), {
    status: 503, headers: { 'Content-Type': 'application/json' },
  });
  for (const [operation, mode, expected] of [
    ['control', 'heartbeat', true],
    ['control', 'release', true],
    ['control', 'acquire', false],
    ['input', undefined, false],
    ['frame', undefined, true],
  ]) {
    const res = response();
    await proxy({ request: async () => upstream() })(request(operation, { session_id: 'session-a', mode, lease_id: 'lease-a' }), res);
    assert.equal(res.body.retryable, expected, `${operation}/${mode || ''}`);
  }
});

test('targets -> open survives a real JSON round-trip; supported_actions arrays are compared by value', async () => {
  const bindingTarget = {
    instance_id: 'HASHI3', capability_id: 'desktop-a', device_id: 'device-a',
    user_session_id: 'user-a', worker_generation: 'generation-a',
    physical_host_id: 'host-a', interactive_session_id: 'session-a',
    supported_actions: ['desktop_close', 'desktop_control', 'desktop_frame', 'desktop_info', 'desktop_input', 'desktop_previews', 'desktop_view'],
  };
  const installation = {
    resolve: async () => ({ connection: { id: 'host-a', remote_url: 'http://hashi', enabled: true }, instanceId: 'hashi3', target: bindingTarget }),
  };
  let upstreamBody;
  const gateway = { request: async (_path, init) => {
    upstreamBody = JSON.parse(init.body);
    return new Response(JSON.stringify({ ok: true, session_id: 'session-a', binding: bindingTarget, displays: [] }), { headers: { 'Content-Type': 'application/json' } });
  } };
  const make = () => proxy(gateway, { installation, connectionKeyFor: () => key });
  const targetsRes = response();
  await make()(request('targets'), targetsRes);
  assert.equal(targetsRes.code, 200);
  // A client serializes what targets returned, then opens with it later.
  const roundTripped = JSON.parse(JSON.stringify(targetsRes.body.targets[0]));
  assert.ok(Array.isArray(roundTripped.supported_actions));
  const openRes = response();
  await make()(request('open', { target: roundTripped }), openRes);
  assert.equal(openRes.code, 200);
  assert.equal(openRes.body.session_id, 'session-a');
  assert.deepEqual(upstreamBody.target, roundTripped);
  // Changing any stable identity field is still a real target change.
  const changed = { ...roundTripped, worker_generation: 'generation-b' };
  const changedRes = response();
  await make()(request('open', { target: changed }), changedRes);
  assert.equal(changedRes.code, 409);
  assert.equal(changedRes.body.error_code, 'desktop_target_changed');
  // Reordering supported_actions is presentation-only and never a target change.
  const reordered = { ...roundTripped, supported_actions: [...roundTripped.supported_actions].reverse() };
  const reorderedRes = response();
  await make()(request('open', { target: reordered }), reorderedRes);
  assert.equal(reorderedRes.code, 200);
});

const patchMeta = (extra = {}) => ({
  frame_id: 'frame-1', view_revision: 'view-1', width: 16, height: 8, age_ms: 1, next_poll_ms: 50,
  encoding: 'tiles', payload_length: 3,
  patches: [{ x: 0, y: 0, width: 16, height: 8, offset: 0, length: 3, mime: 'image/jpeg' }],
  ...extra,
});

test('the patch-capability flag stays on the Workbench side', async () => {
  const seen = [];
  const gateway = { fromInstance: 'WORKBENCH', request: async (_url, options) => {
    seen.push(JSON.parse(options.body));
    return Response.json({ ok: true, session_id: 'session-a' });
  } };
  const res = response();
  await proxy(gateway)(request('frame', { session_id: 'session-a', refresh_profile: 'smooth', patch_capable: true }), res);
  // A HASHI gateway does not define this field, so it must never travel there.
  assert.equal(seen[0].patch_capable, undefined);
  assert.throws(() => prepareDesktop({ ...request().body, operation: 'frame', session_id: 'session-a', patch_capable: 'yes' }),
    { code: 'desktop_invalid_request' });
});

test('source-side patch payloads are forwarded byte for byte', async () => {
  const body = Buffer.from([1, 2, 3]);
  const gateway = { fromInstance: 'WORKBENCH', request: async () => new Response(body, {
    status: 200, headers: { 'Content-Type': 'application/octet-stream', 'X-Desktop-Meta': JSON.stringify(patchMeta()) } }) };
  const res = response();
  await proxy(gateway)(request('frame', { session_id: 'session-a', refresh_profile: 'smooth' }), res);
  assert.equal(res.code, 200);
  assert.equal(res.headers['Content-Type'], 'application/octet-stream');
  assert.deepEqual([...res.body], [1, 2, 3]);
  assert.equal(JSON.parse(res.headers['X-Desktop-Meta']).payload_length, 3);
});

test('a patch payload that disagrees with its metadata is rejected', async () => {
  const declared = patchMeta({ payload_length: 9, patches: [{ x: 0, y: 0, width: 16, height: 8, offset: 0, length: 9, mime: 'image/jpeg' }] });
  const gateway = { fromInstance: 'WORKBENCH', request: async () => new Response(Buffer.from([1, 2, 3]), {
    status: 200, headers: { 'Content-Type': 'application/octet-stream', 'X-Desktop-Meta': JSON.stringify(declared) } }) };
  const res = response();
  await proxy(gateway)(request('frame', { session_id: 'session-a' }), res);
  assert.equal(res.body.error_code, 'desktop_invalid_frame');
});

test('patch geometry outside the frame is rejected', async () => {
  const outside = patchMeta({ patches: [{ x: 12, y: 0, width: 16, height: 8, offset: 0, length: 3, mime: 'image/jpeg' }] });
  const gateway = { fromInstance: 'WORKBENCH', request: async () => new Response(Buffer.from([1, 2, 3]), {
    status: 200, headers: { 'Content-Type': 'application/octet-stream', 'X-Desktop-Meta': JSON.stringify(outside) } }) };
  const res = response();
  await proxy(gateway)(request('frame', { session_id: 'session-a' }), res);
  assert.equal(res.body.error_code, 'desktop_invalid_frame');
});

test('a picture preset travels with the frame and needs both bounds', () => {
  // The operator picks 2560x1440: the frame request now carries it instead of
  // dying as desktop_invalid_request, and the worker caps the capture to it.
  const base = { operation: 'frame', client_id: 'client-a', connection_id: 'conn-a', connection_key: key, session_id: 'session-a' };
  const body = prepareDesktop({ ...base, max_width: 2560, max_height: 1440 });
  assert.equal(body.max_width, 2560);
  assert.equal(body.max_height, 1440);
  for (const bad of [
    { max_width: 2560 },
    { max_height: 1440 },
    { max_width: 4000, max_height: 2160 },
    { max_width: 800, max_height: 200 },
    { max_width: '2560', max_height: 1440 },
    { max_width: 2560.5, max_height: 1440 },
  ]) {
    assert.throws(() => prepareDesktop({ ...base, ...bad }), { code: 'desktop_invalid_request' });
  }
  // Only a frame asks for pixels; a view mutation carrying them is a mistake.
  assert.throws(() => prepareDesktop({ ...base, operation: 'view', max_width: 2560, max_height: 1440 }),
    { code: 'desktop_invalid_request' });
});

test('the turbo tier engine reaches the gateway instead of being rejected as unknown', () => {
  // The WebSocket stream names the engine on every poll while Turbo is selected.
  // The validator used to treat that key as unknown, so the request died as
  // desktop_invalid_request and the picker could never prove the tier worked.
  const body = prepareDesktop({
    operation: 'frame', client_id: 'client-a', connection_id: 'conn-a',
    session_id: '11111111-2222-3333-4444-555555555555', connection_key: key,
    engine_mode: 'turbo_tiles',
  });
  assert.equal(body.engine_mode, 'turbo_tiles');
  // Workbench-local negotiation still never leaves this process.
  assert.equal('patch_capable' in body, false);
  assert.equal('connection_key' in body, false);
});

test('the turbo keyframe bundle is spliced instead of refused', async () => {
  const whole = patchMeta({ encoding: 'keyframe' });
  const gateway = { fromInstance: 'WORKBENCH', request: async () => new Response(Buffer.from([1, 2, 3]), {
    status: 200, headers: { 'Content-Type': 'application/octet-stream', 'X-Desktop-Meta': JSON.stringify(whole) } }) };
  const res = response();
  await proxy(gateway)(request('frame', { session_id: 'session-a', engine_mode: 'turbo_tiles' }), res);
  assert.equal(res.code, 200);
  assert.deepEqual([...res.body], [1, 2, 3]);
});

test('a keyframe bundle that is not one whole-frame rectangle is refused', async () => {
  const split = patchMeta({ encoding: 'keyframe', payload_length: 3, patches: [
    { x: 0, y: 0, width: 8, height: 8, offset: 0, length: 2, mime: 'image/jpeg' },
    { x: 8, y: 0, width: 8, height: 8, offset: 2, length: 1, mime: 'image/jpeg' }] });
  const gateway = { fromInstance: 'WORKBENCH', request: async () => new Response(Buffer.from([1, 2, 3]), {
    status: 200, headers: { 'Content-Type': 'application/octet-stream', 'X-Desktop-Meta': JSON.stringify(split) } }) };
  const res = response();
  await proxy(gateway)(request('frame', { session_id: 'session-a' }), res);
  assert.equal(res.body.error_code, 'desktop_invalid_frame');
});

test('a capture tier this build does not know is a bad request, never forwarded', async () => {
  let calls = 0;
  const gateway = { fromInstance: 'WORKBENCH', request: async () => { calls += 1; return new Response('{}', { status: 200 }); } };
  const res = response();
  await proxy(gateway)(request('frame', { session_id: 'session-a', engine_mode: 'turbo_tiles_v2' }), res);
  assert.equal(res.body.error_code, 'desktop_invalid_request');
  assert.equal(calls, 0);
  // The tier is a frame-only field: on any other operation it is refused too.
  const offFrame = response();
  await proxy(gateway)(request('update', { engine_mode: 'turbo_tiles' }), offFrame);
  assert.equal(offFrame.body.error_code, 'desktop_invalid_request');
  assert.equal(calls, 0);
});

test('a full-HD frame from the local capture is accepted', async () => {
  const bytes = new Uint8Array(12508); bytes[0] = 255; bytes[1] = 216;
  const meta = { frame_id: 'frame-hd', view_revision: 'view-hd', width: 1920, height: 1080, age_ms: 0 };
  const gateway = { fromInstance: 'WORKBENCH', request: async () => new Response(bytes, { headers: { 'Content-Type': 'image/jpeg', 'X-Desktop-Meta': JSON.stringify(meta) } }) };
  const res = response();
  await proxy(gateway)(request('frame', { session_id: 'session-a' }), res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(res.headers['Content-Type'], 'image/jpeg');
});

test('a frame past the native ceiling is still refused', async () => {
  const bytes = new Uint8Array(4); bytes[0] = 255; bytes[1] = 216;
  const meta = { frame_id: 'frame-huge', view_revision: 'view-huge', width: 4000, height: 2160, age_ms: 0 };
  const gateway = { fromInstance: 'WORKBENCH', request: async () => new Response(bytes, { headers: { 'Content-Type': 'image/jpeg', 'X-Desktop-Meta': JSON.stringify(meta) } }) };
  const res = response();
  await proxy(gateway)(request('frame', { session_id: 'session-a' }), res);
  assert.equal(res.body.error_code, 'desktop_invalid_frame');
});
