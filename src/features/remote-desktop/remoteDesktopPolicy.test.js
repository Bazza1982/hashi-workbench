import assert from 'node:assert/strict';
import test from 'node:test';
import { createInputQueue, fitScale, freshFrame, inputFreshnessMs, pointInImage, desktopKey, chunkText, MAX_TEXT_CHARS, MAX_TEXT_INPUT, isRefusedInput } from './remoteDesktopPolicy.js';
import { remoteDesktopErrorMessage as desktopErrorMessage, remoteDesktopText as desktopText } from './remoteDesktopText.js';
import { createRemoteDesktopApi as createDesktopApi } from './remoteDesktopApi.js';
import { RemoteDesktopClient as DesktopClient } from './remoteDesktopClient.js';
import { isSupportedWorkbenchLayout } from '../../layoutPolicy.js';
import { mobileView, readMobileRoute, mobileRouteHash } from '../mobile-workbench/mobileLayoutPolicy.js';
const tick = () => new Promise(r => setTimeout(r, 0));

test('network transit counts toward picture freshness before enabling input', async () => {
  const c = new DesktopClient(async operation => {
    if (operation === 'frame') {
      await new Promise(r => setTimeout(r, 160));
      return { meta:{frame_id:'frame-a',view_revision:'rev-a',age_ms:2900,next_poll_ms:500},blob:null };
    }
    return {};
  }, () => {});
  try {
    c.state.session={session_id:'session-a'};
    await c.poll(c.epoch);
    assert.equal(freshFrame(c.state.meta,c.state.receivedAt),false);
  } finally { c.dispose(); }
});

test('a worker desktop_stale_frame error keeps control and input active while requesting a refresh', async () => {
  const inputs = [];
  let frameRequests = 0;
  const meta = { frame_id:'frame-a', view_revision:'rev-a', age_ms:0, next_poll_ms:500 };
  const recovered = { frame_id:'frame-b', view_revision:'rev-a', age_ms:0, next_poll_ms:500 };
  const c = new DesktopClient(async (operation, args) => {
    if (operation === 'control') return args.mode === 'acquire'
      ? { lease_id:'lease-a', controlling:true }
      : { controlling:args.mode === 'heartbeat' };
    if (operation === 'input') {
      inputs.push(args.event);
      if (inputs.length === 1) {
        throw Object.assign(new Error('desktop_stale_frame'), { status:409, layer:'worker' });
      }
      return { seq:args.event.seq, injected:true };
    }
    if (operation === 'frame') {
      frameRequests++;
      return { meta:recovered, blob:null };
    }
    return {};
  }, () => {});
  try {
    c.state = {
      ...c.state,
      session:{ session_id:'session-a' },
      meta,
      receivedAt:performance.now(),
    };
    await c.acquire();
    c.input({ kind:'down', button:'left', x:.5, y:.5 });
    await tick();
    await tick();
    assert.equal(c.state.controlling, true);
    assert.equal(c.state.error, '');
    assert.equal(c.state.inputPaused, false);
    assert.equal(frameRequests, 1);

    c.input({ kind:'down', button:'left', x:.5, y:.5 });
    await tick();
    assert.deepEqual(inputs.map(event => [event.seq, event.kind]), [[1,'down'],[1,'down']]);
  } finally { c.dispose(); }
});

test('an older picture never pauses input or blocks control acquisition', async () => {
  const c = new DesktopClient(async (operation, args) => {
    if (operation === 'frame') {
      return { meta:{frame_id:'frame-old',view_revision:'rev-a',age_ms:5000,next_poll_ms:500},blob:null };
    }
    if (operation === 'control' && args?.mode === 'acquire') {
      return { lease_id:'lease-a', controlling:true };
    }
    return {};
  }, () => {});
  try {
    c.state = { ...c.state, session:{session_id:'session-a'}, inputPaused:true };
    await c.poll(c.epoch);
    clearTimeout(c.pollTimer);
    assert.equal(c.state.inputPaused, false);
    assert.equal(c.state.error, '');
    await c.acquire();
    assert.equal(c.state.controlling, true);
    assert.equal(c.state.inputPaused, false);
  } finally { c.dispose(); }
});

test('acquiring control during a pending display switch keeps input paused until the new view frame arrives', async () => {
  const inputs = [];
  let resolveView;
  let resolveFrame;
  const displays = [{ id:'disp-1', primary:true }, { id:'disp-2', primary:false }];
  const c = new DesktopClient(async (operation, args) => {
    if (operation === 'control') return args.mode === 'acquire'
      ? { lease_id:'lease-a', controlling:true }
      : { controlling:args.mode === 'heartbeat' };
    if (operation === 'view') return new Promise(resolve => { resolveView = () => resolve({ ok:true }); });
    if (operation === 'frame') return new Promise(resolve => { resolveFrame = resolve; });
    if (operation === 'input') { inputs.push(args.event); return { seq:args.event.seq, injected:true }; }
    return {};
  }, () => {});
  try {
    c.state = {
      ...c.state,
      session:{ session_id:'session-a', displays },
      meta:{ frame_id:'frame-1', view_revision:'rev-1', age_ms:0, displays, display_ids:['disp-1'] },
      selectedDisplayIds:['disp-1'],
      receivedAt:performance.now(),
    };
    const switching = c.view(['disp-2']);
    await c.acquire();
    assert.equal(c.state.controlling, true);
    assert.equal(c.state.inputPaused, true);
    assert.equal(c.input({ kind:'down', button:'left', x:.5, y:.5 }), false);
    assert.equal(inputs.length, 0);

    resolveView();
    await switching;
    resolveFrame({ meta:{ frame_id:'frame-2', view_revision:'rev-2', age_ms:4000, displays, display_ids:['disp-2'], next_poll_ms:500 }, blob:null });
    await tick();
    await tick();
    clearTimeout(c.pollTimer);
    assert.equal(c.state.inputPaused, false);
    assert.equal(c.input({ kind:'down', button:'left', x:.5, y:.5 }), true);
    await tick();
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].view_revision, 'rev-2');
  } finally { c.dispose(); }
});

test('a view change during capture pauses and refreshes the same session', async () => {
  let frames = 0;
  const c = new DesktopClient(async operation => {
    if (operation === 'frame' && ++frames === 1) {
      throw Object.assign(new Error('desktop_view_changed'), { status:409, layer:'hashi' });
    }
    if (operation === 'frame') return { meta:{frame_id:'frame-b',view_revision:'rev-b',age_ms:0,next_poll_ms:500},blob:null };
    return {};
  }, () => {});
  try {
    c.state = { ...c.state, session:{session_id:'session-a'}, meta:{frame_id:'frame-a',view_revision:'rev-a',age_ms:0}, blob:{old:true}, receivedAt:performance.now() };
    await c.poll(c.epoch);
    for (let i=0; i<20 && frames < 2; i++) await tick();
    assert.equal(c.state.session.session_id, 'session-a');
    assert.equal(c.state.meta.view_revision, 'rev-b');
    assert.equal(c.state.error, '');
    assert.equal(c.state.controlling, false);
  } finally { c.dispose(); }
});

test('an expired frame session reopens and automatically restores control', async () => {
  const operations = [];
  let expired = true;
  const target = { instance_id:'HASHI3', capability_id:'desktop-a', device_id:'device-a', user_session_id:'user-a', worker_generation:'generation-a' };
  const c = new DesktopClient(async operation => {
    operations.push(operation);
    if (operation === 'frame' && expired) {
      expired = false;
      throw Object.assign(new Error('desktop_session_expired'), { status:410, layer:'hashi', retryable:true });
    }
    if (operation === 'targets') return { targets:[target] };
    if (operation === 'open') return { session_id:'session-b', displays:[{id:'display-1',width:1920,height:1080}] };
    if (operation === 'frame') return { meta:{frame_id:'frame-b',view_revision:'rev-b',age_ms:0,next_poll_ms:500},blob:null };
    if (operation === 'control') return { lease_id:'lease-b', controlling:true };
    return {};
  }, () => {}, { autoControl:true });
  try {
    c.state = { ...c.state, session:{session_id:'session-a'}, meta:{frame_id:'frame-a',view_revision:'rev-a',age_ms:0}, blob:{old:true}, receivedAt:performance.now() };
    await c.poll(c.epoch);
    for (let i=0; i<30 && (c.state.session?.session_id !== 'session-b' || !c.state.controlling); i++) await tick();
    assert.equal(c.state.session.session_id, 'session-b');
    assert.equal(c.state.error, '');
    assert.equal(c.state.controlling, true);
    assert.deepEqual(operations.slice(0,4), ['frame','targets','open','view']);
  } finally { c.dispose(); }
});

test('leaving the desktop view clears pressed input but preserves the live session and control lease', () => {
  const sent = [];
  const c = new DesktopClient(async () => ({}), () => {}, { autoControl:true });
  try {
    c.state = { ...c.state, session:{session_id:'session-a'}, controlling:true,
      meta:{frame_id:'frame-a',view_revision:'rev-a',age_ms:0}, receivedAt:performance.now() };
    c.lease = 'lease-a';
    c.queue = { push:event => sent.push(event), close:() => {} };
    c.setActive(false);
    assert.equal(c.state.session.session_id, 'session-a');
    assert.equal(c.state.controlling, true);
    assert.deepEqual(sent.map(event => event.kind), ['reset']);
  } finally { c.dispose(); }
});

test('a retryable frame interruption is ignored: lease kept, last picture kept, no false failure', async () => {
  const operations = [];
  const c = new DesktopClient(async (operation, args) => {
    operations.push({ operation, mode:args?.mode });
    if (operation === 'frame') throw Object.assign(new Error('desktop_connection_unavailable'), { layer:'transport', retryable:true });
    return {};
  }, () => {});
  try {
    c.state = { ...c.state, session:{session_id:'session-a'}, controlling:true,
      meta:{frame_id:'frame-a',view_revision:'rev-a',age_ms:0}, receivedAt:performance.now() };
    c.lease = 'lease-a'; c.queue = { push:() => {}, close:() => {} };
    await c.poll(c.epoch);
    assert.equal(c.state.session.session_id, 'session-a');
    assert.equal(c.state.controlling, true);
    assert.equal(c.state.meta?.frame_id, 'frame-a');
    assert.equal(c.state.inputPaused, false);
    assert.equal(c.state.error, '');
    assert.equal(operations.some(call => call.operation === 'control' && call.mode === 'release'), false);
  } finally { c.dispose(); }
});

test('a click positions the cursor itself without first sending a redundant pending move', () => {
  const sent=[];
  const c = new DesktopClient(async () => ({}), () => {});
  try {
    c.state={...c.state,controlling:true,meta:{frame_id:'a',view_revision:'a',age_ms:0},receivedAt:performance.now()};
    c.queue={push:e=>sent.push(e),close:()=>{}};
    c.input({kind:'move',x:.5,y:.5});
    c.input({kind:'down',button:'left',x:.5,y:.5});
    c.input({kind:'up',button:'left'});
    assert.deepEqual(sent.map(e=>e.kind),['down','up']);
  } finally { c.dispose(); }
});

test('input failure remains visible while viewing recovers and input is never replayed', async () => {
  let inputs = 0;
  const meta = { frame_id:'frame-a', view_revision:'rev-a', age_ms:0, next_poll_ms:500 };
  const c = new DesktopClient(async (operation, args) => {
    if (operation === 'control') return { lease_id:'lease-a', controlling:true };
    if (operation === 'input') { inputs++; throw Object.assign(new Error('desktop_input_failed'), { layer:'windows' }); }
    if (operation === 'frame') return { meta, blob:null };
    return {};
  }, () => {});
  try {
  c.state = { ...c.state, session:{ session_id:'session-a' }, meta, receivedAt:performance.now() };
  await c.acquire();
  c.input({ kind:'down', button:'left', x:.5, y:.5 });
  await tick();
  await c.poll(c.epoch);
  assert.equal(inputs, 1);
  assert.equal(c.state.controlling, false);
  assert.equal(c.state.session.session_id, 'session-a');
  assert.equal(c.state.error, 'desktop_input_failed');
  } finally { c.dispose(); }
});

test('busy control stays explained across fresh pictures until an explicit successful acquisition', async () => {
  const meta={frame_id:'frame-a',view_revision:'rev-a',age_ms:0,next_poll_ms:500};
  let occupied=true,acquisitions=0;
  const c=new DesktopClient(async (operation,args)=>{
    if(operation==='frame')return {meta,blob:null};
    if(operation==='control' && args.mode==='acquire') {
      acquisitions++;
      if(occupied)throw Object.assign(new Error('desktop_control_busy'),{layer:'worker'});
      return {lease_id:'lease-a',controlling:true};
    }
    return {};
  },()=>{});
  try {
    c.state={...c.state,session:{session_id:'session-a'},meta,receivedAt:performance.now()};
    await c.acquire();await c.poll(c.epoch);await c.poll(c.epoch);
    assert.equal(c.state.error,'desktop_control_busy');
    assert.equal(c.state.errorDetail.layer,'worker');
    assert.equal(c.state.controlling,false);assert.equal(acquisitions,1);
    occupied=false;await c.acquire();
    assert.equal(c.state.controlling,true);assert.equal(c.state.error,'');
    assert.equal(acquisitions,2);
  } finally {c.dispose();}
});

test('maps image coordinates, rejects black margins and supports negative client offsets', () => {
  const r = { left:-200, top:100, width:1000, height:500 };
  assert.deepEqual(pointInImage(300,350,r), { x:.5,y:.5 });
  assert.equal(pointInImage(900,350,r),null);
  assert.equal(pointInImage(10,99,r),null);
});
test('stale frames and unsupported keys fail closed', () => {
  assert.equal(freshFrame({age_ms:100},100,3099),false);
  assert.equal(freshFrame({age_ms:100},100,1000),true);
  assert.equal(freshFrame(null,0),false);
  assert.equal(desktopKey('ControlLeft'),true);
  assert.equal(desktopKey('LaunchProgram'),false);
});
test('every refresh profile pauses before the three-second worker safety boundary', () => {
  const limits = {
    economy:2500,
    standard:2250,
    smooth:2000,
    ultra_smooth:1500,
  };
  for (const [profile, limit] of Object.entries(limits)) assert.equal(inputFreshnessMs(profile), limit);
  assert.ok(Object.values(limits).every(limit => limit < 3000));
});
test('input stays ordered; only queued moves coalesce and sequences are contiguous', async () => {
  const calls=[]; let ready;
  const q=createInputQueue(async e => { calls.push(e); if(e.seq===1) await new Promise(r=>{ready=r;}); return {seq:e.seq,injected:true}; }, e=>{throw e;});
  q.push({kind:'down'}); q.push({kind:'move',x:1}); q.push({kind:'move',x:2}); q.push({kind:'up'});
  ready(); await tick();
  assert.deepEqual(calls.map(e=>[e.seq,e.kind,e.x]),[[1,'down',undefined],[2,'move',2],[3,'up',undefined]]);
  q.close(); assert.equal(q.push({kind:'down'}),false);
});
test('a confirmed input in a blank multi-display gap keeps the ordered queue alive', async () => {
  const calls=[];
  const q=createInputQueue(async event => {
    calls.push(event);
    return event.seq === 1 ? {seq:event.seq,injected:false,ignored:true} : {seq:event.seq,injected:true};
  }, error => { throw error; });
  q.push({kind:'move',x:.5,y:.1});
  q.push({kind:'move',x:.75,y:.5});
  for (let i=0;i<10 && calls.length<2;i++) await tick();
  assert.deepEqual(calls.map(event => event.seq), [1,2]);
});
test('an unknown input outcome is never replayed; remaining queue is discarded', async () => {
  let count=0,error;
  const q=createInputQueue(async()=>{count++;throw new Error('lost response');}, e=>{error=e;});
  q.push({kind:'text',text:'private test'});q.push({kind:'down'});await tick();
  assert.equal(count,1);assert.equal(error.message,'lost response');assert.equal(q.push({kind:'up'}),false);
});
test('queue delivers per-event execution receipts and drains the remainder on rejection', async () => {
  const outcomes = [];
  let sent = 0;
  const q = createInputQueue(() => {
    sent++;
    if (sent === 1) return Promise.resolve({ seq: 1, injected: true });
    return Promise.resolve({ seq: sent, injected: false, ignored: false });
  }, () => false);

  q.push({ kind: 'text', text: 'a' }, o => outcomes.push(['a', o]));
  q.push({ kind: 'text', text: 'b' }, o => outcomes.push(['b', o]));
  q.push({ kind: 'text', text: 'c' }, o => outcomes.push(['c', o]));

  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));

  assert.deepEqual(outcomes, [
    ['a', 'confirmed'],
    ['b', 'rejected'],
    ['c', 'rejected'],
  ]);
});
test('desktop layout and phone route round trip independently of Chat', () => {
  assert.equal(isSupportedWorkbenchLayout('remote-desktop'),true);
  assert.equal(isSupportedWorkbenchLayout('virtual-desktop'),true);
  const route=readMobileRoute('#wb/remote-desktop');assert.equal(mobileView(route),'remote-desktop');
  assert.equal(mobileRouteHash(route),'#wb/remote-desktop');
  assert.deepEqual(readMobileRoute('#wb/desktop'), route);
  assert.equal(mobileRouteHash({ tab: 'desktop' }),'#wb/remote-desktop');
  assert.equal(readMobileRoute('#wb/desktop/someone').tab,'chats');
});
test('four locale contracts are complete; frozen locales use English', () => {
  const en=desktopText('en');
  for(const locale of ['ja','zh-CN','zh-TW']) {
    assert.deepEqual(Object.keys(desktopText(locale)).sort(),Object.keys(en).sort());
    assert.deepEqual(Object.keys(desktopText(locale).errors).sort(),Object.keys(en.errors).sort());
    assert.deepEqual(Object.keys(desktopText(locale).errorLayers).sort(),Object.keys(en.errorLayers).sort());
  }
  assert.equal(desktopText('ar'),en);
});

test('desktop errors explain known incidents and retain a safe diagnostic code for future ones', () => {
  const text = desktopText('zh-CN');
  assert.match(desktopErrorMessage(text, 'desktop_session_expired', {layer:'hashi'}), /会话已过期/);
  assert.match(desktopErrorMessage(text, 'desktop_view_changed', {layer:'hashi'}), /视图发生变化/);
  const future = desktopErrorMessage(text, 'desktop_future_failure', {layer:'transport'});
  assert.match(future, /连接已中断/);
  assert.match(future, /诊断代码: desktop_future_failure/);
  assert.doesNotMatch(future, /原因尚未确认/);
  assert.match(desktopErrorMessage(text, 'Failed to fetch', {}), /desktop_unknown/);
});
test('frame API returns unchanged metadata without a stale image or persistent cache', async () => {
  const calls=[];
  const meta={frame_id:'frame-1',view_revision:'rev-1',width:1600,height:900,age_ms:10};
  const api=createDesktopApi({connectionId:'host-a',clientId:'client-a',fetchImpl:async(url,init)=>{
    calls.push(JSON.parse(init.body));assert.equal(init.cache,'no-store');
    if(calls.length===1) return new Response(JSON.stringify({ok:true,connection_key:'a'.repeat(64),targets:[]}),{headers:{'Content-Type':'application/json'}});
    return new Response(null,{status:204,headers:{'X-Desktop-Meta':JSON.stringify(meta)}});
  }});
  await api('targets');const result=await api('frame',{session_id:'session-a'});
  assert.equal(result.blob,null);assert.deepEqual(result.meta,meta);
  assert.equal(calls[1].connection_key,'a'.repeat(64));assert.equal(calls[1].connection_id,'host-a');
});

test('desktop discovery works when a LAN browser has getRandomValues but no randomUUID', async t => {
  const crypto = globalThis.crypto;
  t.mock.getter(globalThis, 'crypto', () => ({ getRandomValues: crypto.getRandomValues.bind(crypto) }));
  const clients = [];
  const fetchImpl = async (_url, init) => {
    clients.push(JSON.parse(init.body).client_id);
    return new Response('{"ok":true,"targets":[]}', { headers: { 'content-type': 'application/json' } });
  };
  await createDesktopApi({ connectionId: 'local', fetchImpl })('targets');
  await createDesktopApi({ connectionId: 'local', fetchImpl })('targets');
  assert.ok(clients.every(id => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(id)));
  assert.notEqual(clients[0], clients[1]);
});

test('an access-login HTML redirect asks for sign-in rather than reporting a backend-policy failure', async () => {
  const response = new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } });
  Object.defineProperties(response, { redirected: { value: true }, url: { value: 'https://example.cloudflareaccess.com/login' } });
  const api = createDesktopApi({ connectionId: 'local', clientId: 'test', fetchImpl: async () => response });
  await assert.rejects(api('targets'), { message: 'desktop_sign_in_required', retryable: false });
});

test('network loss permits retrying discovery but never promises to replay unknown input', async () => {
  let calls = 0;
  const api = createDesktopApi({ connectionId: 'local', clientId: 'test', fetchImpl: async () => {
    calls++; throw new TypeError('Failed to fetch');
  } });
  await assert.rejects(api('targets'), { message: 'desktop_connection_unavailable', retryable: true });
  await assert.rejects(api('input', { session_id: 'test-session' }), { message: 'desktop_outcome_unknown', retryable: false });
  assert.equal(calls, 2);
});
test('desktop discovery resolves multiple targets deterministically instead of dead-ending', async () => {
  const operations = [];
  const client = new DesktopClient(async operation => {
    operations.push(operation);
    if (operation === 'targets') return { targets: [{ capability_id: 'a' }, { capability_id: 'b' }] };
    if (operation === 'open') return { session_id: 'session-a', displays: [{ id: 'display-a' }] };
    return { ok: true };
  }, () => {});
  await client.discover();
  assert.deepEqual(operations.slice(0, 2), ['targets', 'open']);
  assert.equal(client.state.session?.session_id, 'session-a');
  client.dispose();
});

test('a worker 503 keeps the session, the picture and input instead of reporting a failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  let frameCalls = 0;
  const client = new DesktopClient(async operation => {
    if (operation === 'frame') {
      frameCalls++;
      if (frameCalls === 1) throw Object.assign(new Error('desktop_worker_failed'), { status: 503, retryable: false });
      return { meta: { frame_id: 'frame-ok', view_revision: 'rev-1', age_ms: 0, next_poll_ms: 100 } };
    }
    return { ok: true };
  }, () => {});
  client.state = { ...client.state, session: { session_id: 'session-a' },
    meta: { frame_id: 'frame-a', view_revision: 'rev-1', age_ms: 0, next_poll_ms: 100 },
    blob: { last: true }, receivedAt: performance.now() };
  await client.poll(client.epoch);
  assert.equal(client.state.session.session_id, 'session-a');
  assert.equal(client.state.blob?.last, true, 'the picture on screen is kept');
  assert.equal(client.state.error, '', 'a single missed frame is not an error the user sees');
  assert.equal(client.state.inputPaused, false, 'input is not paused for it');
  t.mock.timers.tick(1000);
  await drain();
  assert.equal(frameCalls, 2);
  assert.equal(client.state.meta.frame_id, 'frame-ok');
  client.dispose();
});
test('economy mode keeps its idle cost and requests only one fresh picture when interaction resumes', () => {
  const client = new DesktopClient(async () => ({}), () => {});
  try {
    client.setRefreshProfile('economy');
    client.state = { ...client.state, session:{ session_id:'session-a' } };
    let refreshes = 0;
    client.requestFreshFrame = () => { refreshes++; };
    client.noteInteraction();
    client.noteInteraction();
    assert.equal(refreshes, 1);
    assert.equal(client.refreshProfile, 'economy');
    assert.equal(client.interval, 1000);
  } finally { client.dispose(); }
});

test('smooth and ultra desktop polling request only their opt-in profiles', async () => {
  const requests = [];
  for (const profile of ['smooth', 'ultra_smooth', 'standard']) {
    const api = async (operation, value) => {
      if (operation === 'frame') {
        requests.push(value);
        return { meta: { frame_id: 'frame-1', view_revision: 'rev-1', age_ms: 0, next_poll_ms: profile === 'ultra_smooth' ? 33 : profile === 'smooth' ? 50 : 500 }, blob: null };
      }
      return { ok: true };
    };
    const client = new DesktopClient(api, () => {});
    client.state.session = { session_id: 'session-a' };
    client.setRefreshProfile(profile);
    await client.poll(client.epoch);
    client.dispose();
  }
  assert.equal(requests[0].refresh_profile, 'smooth');
  assert.equal(requests[1].refresh_profile, 'ultra_smooth');
  assert.equal(Object.hasOwn(requests[2], 'refresh_profile'), false);
});

test('an older desktop backend restores standard frames and reports the unsupported fast profile', async () => {
  const requests = [], fallbacks = [];
  const api = async (operation, value) => {
    if (operation !== 'frame') return { ok: true };
    requests.push(value);
    if (value.refresh_profile) throw Object.assign(new Error('desktop_invalid_fields'), { status: 400 });
    return { meta: { frame_id: 'frame-standard', view_revision: 'rev-1', age_ms: 0, next_poll_ms: 500 }, blob: null };
  };
  const client = new DesktopClient(api, () => {}, { onProfileUnsupported: profile => fallbacks.push(profile) });
  client.state.session = { session_id: 'session-a' };
  client.setRefreshProfile('ultra_smooth');
  await client.poll(client.epoch);
  assert.deepEqual(requests.map(value => value.refresh_profile), ['ultra_smooth', undefined]);
  assert.deepEqual(fallbacks, ['ultra_smooth']);
  assert.equal(client.refreshProfile, 'standard');
  assert.equal(client.state.meta.frame_id, 'frame-standard');
  assert.equal(client.state.error, '');
  client.dispose();
});
test('smooth mode flushes a pending pointer move sooner while preserving coalescing', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const client = new DesktopClient(async () => ({}), () => {});
  client.state = { ...client.state, controlling: true, meta: { frame_id: 'frame-a', view_revision: 'rev-a', age_ms: 0 }, receivedAt: performance.now() };
  client.queue = { push: event => sent.push(event), close: () => {} };
  client.setRefreshProfile('smooth');
  client.input({ kind: 'move', x: .1 });
  client.input({ kind: 'move', x: .2 });
  t.mock.timers.tick(32);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(sent.map(event => event.x), [.2]);
  client.setRefreshProfile('standard');
  client.input({ kind: 'move', x: .3 });
  t.mock.timers.tick(99);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(sent.map(event => event.x), [.2, .3]);
  client.dispose();
});
test('unmount closes a late-created remote session rather than leaving it active', async () => {
  let resolveOpen;const calls=[];
  const api=async(op,args)=>{calls.push(op);if(op==='open') return new Promise(r=>{resolveOpen=r;});return {ok:true};};
  const c=new DesktopClient(api,()=>{});
  const opening=c.open({capability_id:'cap-a'});await tick();c.dispose();
  resolveOpen({session_id:'session-a',displays:[{id:'display-a'}]});await opening;
  assert.equal(calls.filter(op=>op==='close').length,1);assert.equal(calls.includes('view'),false);
});
test('disconnect immediately clears local state and never waits for a pending release to disable input', async () => {
  let release;const c=new DesktopClient(async(op)=>{if(op==='control') return new Promise(r=>{release=r;}); return {};},()=>{});
  c.state={...c.state,session:{session_id:'session-a'},controlling:true,meta:{}};c.lease='lease-a';
  const stop=c.disconnect();assert.equal(c.state.controlling,false);assert.equal(c.state.session,null);
  release({});await stop;
});
test('desktop_disabled from HTTP polling is terminal and cancels heartbeat and idle retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls=[];
  let queueClosed=0;
  const api=async(op,args)=>{
    calls.push([op,args?.mode || '']);
    if(op==='frame') throw Object.assign(new Error('desktop_disabled'),{ retryable:true,status:404 });
    if(op==='control' && args?.mode==='heartbeat') return { controlling:true };
    return { ok:true };
  };
  const c=new DesktopClient(api,()=>{});
  c.state={...c.state,session:{session_id:'session-disabled'},controlling:true};
  c.lease='lease-disabled';
  c.queue={close(){queueClosed++;}};
  c.heartbeat(c.epoch,'session-disabled','lease-disabled',50);
  c.discoveryTimer=setTimeout(()=>void c.discover(),50);
  await c.poll(c.epoch);
  assert.equal(c.state.error,'desktop_disabled');
  assert.equal(c.state.session,null);
  assert.equal(c.state.controlling,false);
  assert.equal(c.enabled,false);
  assert.equal(c.connectionWanted,false);
  assert.equal(queueClosed,1);
  assert.equal(c.pollTimer,null);
  assert.equal(c.discoveryTimer,null);
  assert.equal(c.heartbeatTimer,null);
  assert.equal(c.streamRetryTimer,null);
  t.mock.timers.tick(60000);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[['frame','']]);
  c.dispose();
});
test('desktop_locked does not abort polling and recovers when screen is unlocked', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  let frameCount = 0;
  const meta = { frame_id: 'frame-recovered', view_revision: 'rev-1', width: 1600, height: 900, age_ms:0, next_poll_ms: 100 };
  const api = async (op) => {
    if (op === 'open') return { session_id: 'sess-lock', displays: [{ id: 'disp-1' }] };
    if (op === 'view') return { ok: true };
    if (op === 'frame') {
      frameCount++;
      if (frameCount <= 4) {
        throw Object.assign(new Error('desktop_locked'), { status: 423 });
      }
      return { meta, blob: null };
    }
    return { ok: true };
  };
  let latestState = null;
  const c = new DesktopClient(api, s => { latestState = s; });
  await c.open({ capability_id: 'cap-lock' });
  await drain();
  assert.equal(frameCount, 1);
  assert.equal(latestState.error, 'desktop_locked');
  assert.equal(latestState.inputPaused, true);
  for (let i = 2; i <= 4; i++) {
    t.mock.timers.tick(2100);
    await drain();
    assert.equal(frameCount, i);
    assert.equal(latestState.error, 'desktop_locked');
    assert.equal(latestState.inputPaused, true);
  }
  t.mock.timers.tick(2100);
  await drain();
  assert.equal(frameCount, 5);
  assert.equal(latestState.error, '');
  assert.deepEqual({...latestState.meta,age_ms:0}, meta);
  assert.ok(latestState.meta.age_ms>=0);
  c.dispose();
});
test('locking the desktop keeps the last frame visible, marks it stale, releases control and pauses input', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const calls = [];
  const api = async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'frame') throw Object.assign(new Error('desktop_locked'), { status: 423, retryable: true });
    if (op === 'control' && args?.mode === 'release') return { controlling: false };
    return { ok: true };
  };
  const c = new DesktopClient(api, () => {});
  const lastBlob = new Blob(['old-picture']);
  c.state = { ...c.state, session: { session_id: 'sess-lock' }, meta: { frame_id: 'old-frame' }, blob: lastBlob, receivedAt: performance.now() };
  c.lease = 'lease-lock';
  await c.poll(c.epoch);
  assert.equal(c.state.error, 'desktop_locked');
  // The last picture stays on screen and is simply treated as stale.
  assert.equal(c.state.meta.frame_id, 'old-frame');
  assert.equal(c.state.blob, lastBlob);
  assert.equal(c.state.inputPaused, true);
  assert.equal(c.state.controlling, false);
  assert.equal(c.lease, null);
  assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'release').length, 1);
  // Polling continues while locked and stops after unlock recovery.
  t.mock.timers.tick(2100);
  await drain();
  c.dispose();
});

test('intermittent heartbeat failures keep the lease and retry the idempotent heartbeat', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const calls = [];
  let heartbeatCount = 0;
  const api = async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'control' && args?.mode === 'heartbeat') {
      heartbeatCount++;
      if (heartbeatCount % 2 === 1) {
        throw Object.assign(new Error('desktop_outcome_unknown'), { retryable: true });
      }
      return { controlling: true };
    }
    return { ok: true };
  };
  const c = new DesktopClient(api, () => {});
  c.state = { ...c.state, session: { session_id: 'sess-a' } };
  c.lease = 'lease-a';
  c.heartbeat(c.epoch, 'sess-a', 'lease-a', 50);
  const step = async ms => { t.mock.timers.tick(ms); await drain(); };
  await step(60);   assert.equal(heartbeatCount, 1);
  await step(2010); assert.equal(heartbeatCount, 2);
  await step(2010); assert.equal(heartbeatCount, 3);
  await step(2010); assert.equal(heartbeatCount, 4);
  assert.equal(c.lease, 'lease-a');
  // Only the idempotent heartbeat is retried: no input, no release.
  assert.equal(calls.filter(([op]) => op === 'input').length, 0);
  assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'acquire').length, 0);
  assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'release').length, 0);
  c.dispose();
});

test('a busy or timed-out heartbeat never releases control on its own', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const calls = [];
  const api = async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'control' && args?.mode === 'heartbeat') {
      throw Object.assign(new Error('desktop_control_busy'), { status: 409, retryable: true });
    }
    return { ok: true };
  };
  const c = new DesktopClient(api, () => {});
  c.state = { ...c.state, session: { session_id: 'sess-a' } };
  c.lease = 'lease-a';
  c.heartbeat(c.epoch, 'sess-a', 'lease-a', 50);
  for (let round = 0; round < 6; round++) { t.mock.timers.tick(2010); await drain(); }
  assert.equal(c.lease, 'lease-a');
  assert.ok(calls.filter(([op, mode]) => op === 'control' && mode === 'heartbeat').length >= 6);
  assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'release').length, 0);
  t.mock.timers.tick(60000); await drain();
  assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'acquire').length, 0);
  c.dispose();
});

test('an explicit lease loss releases control', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const calls = [];
  const api = async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'control' && args?.mode === 'heartbeat') {
      throw Object.assign(new Error('desktop_control_expired'), { status: 409, retryable: true });
    }
    if (op === 'control' && args?.mode === 'release') return { controlling: false };
    if (op === 'frame') return { meta: { frame_id: 'frame-a', view_revision: 'rev-a', age_ms: 0, next_poll_ms: 500 }, blob: null };
    return { ok: true };
  };
  const c = new DesktopClient(api, () => {});
  c.state = { ...c.state, session: { session_id: 'sess-a' }, controlling: true };
  c.lease = 'lease-a';
  c.heartbeat(c.epoch, 'sess-a', 'lease-a', 50);
  t.mock.timers.tick(60); await drain();
  assert.equal(c.lease, null);
  assert.equal(c.state.controlling, false);
  assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'release').length, 1);
  c.dispose();
});

test('switching displays keeps the control lease instead of releasing it', async () => {
  const calls = [];
  const displays = [{ id:'display-a', width:800, height:600 }, { id:'display-b', width:800, height:600 }];
  const meta = { frame_id:'frame-a', view_revision:'rev-a', age_ms:0, next_poll_ms:500, displays };
  const c = new DesktopClient(async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'frame') return { meta:{ ...meta, frame_id:'frame-' + calls.length }, blob:null };
    if (op === 'view') return { ok:true };
    return { ok:true };
  }, () => {});
  try {
    c.state = { ...c.state, session:{ session_id:'session-a', displays }, meta, receivedAt:performance.now(), controlling:true };
    c.lease = 'lease-a';
    await c.view(['display-b']);
    assert.equal(c.lease, 'lease-a');
    assert.equal(c.state.controlling, true);
    assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'release').length, 0);
  } finally { c.dispose(); }
});

test('a rate-limited input keeps the lease and the queue open', async () => {
  let inputs = 0;
  const meta = { frame_id:'frame-a', view_revision:'rev-a', age_ms:0, next_poll_ms:500 };
  const c = new DesktopClient(async (op) => {
    if (op === 'control') return { lease_id:'lease-a', controlling:true };
    if (op === 'input') { inputs++; throw Object.assign(new Error('desktop_input_rate'), { status:429, layer:'windows' }); }
    if (op === 'frame') return { meta, blob:null };
    return {};
  }, () => {});
  try {
    c.state = { ...c.state, session:{ session_id:'session-a' }, meta, receivedAt:performance.now() };
    await c.acquire();
    assert.equal(c.input({ kind:'text', text:'hi' }), true);
    await tick();
    assert.equal(inputs, 1);
    assert.equal(c.lease, 'lease-a');
    assert.equal(c.state.controlling, true);
    assert.equal(c.state.error, '');
    assert.equal(c.input({ kind:'text', text:'again' }), true, 'the queue stays open');
  } finally { c.dispose(); }
});

test('a failed acquisition is never automatically replayed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const calls = [];
  const api = async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'control' && args?.mode === 'acquire') {
      throw Object.assign(new Error('desktop_control_busy'), { retryable: true });
    }
    return { ok: true };
  };
  const c = new DesktopClient(api, () => {}, { autoControl: true });
  c.state = { ...c.state, session: { session_id: 'sess-a' }, meta: { frame_id: 'frame-a', view_revision: 'rev-a', age_ms: 0 }, receivedAt: performance.now() };
  await c.acquire();
  assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'acquire').length, 1);
  assert.equal(c.controlFailure, true);
  t.mock.timers.tick(60000); await drain();
  assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'acquire').length, 1);
  c.dispose();
});

test('initial automatic control acquisition still runs after the first fresh frame', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const calls = [];
  const api = async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'open') return { session_id: 'sess-a', displays: [{ id: 'disp-a' }] };
    if (op === 'view') return { ok: true };
    if (op === 'frame') return { meta: { frame_id: 'frame-a', view_revision: 'rev-a', age_ms: 0, next_poll_ms: 500 }, blob: null };
    if (op === 'control' && args?.mode === 'acquire') return { lease_id: 'lease-a', controlling: true };
    if (op === 'control' && args?.mode === 'heartbeat') return { controlling: true };
    return { ok: true };
  };
  const c = new DesktopClient(api, () => {}, { autoControl: true });
  try {
    await c.open({ capability_id: 'cap-a' });
    await drain();
    t.mock.timers.tick(0); await drain();
    assert.equal(c.state.controlling, true);
    assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'acquire').length, 1);
  } finally { c.dispose(); }
});

test('unlock after desktop_locked automatically reacquires control when enabled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const calls = [];
  let frameCount = 0;
  const meta = { frame_id: 'frame-live', view_revision: 'rev-a', age_ms: 0, next_poll_ms: 500 };
  const api = async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'open') return { session_id: 'sess-lock', displays: [{ id: 'disp-1' }] };
    if (op === 'view') return { ok: true };
    if (op === 'frame') {
      frameCount++;
      if (frameCount <= 4) throw Object.assign(new Error('desktop_locked'), { status: 423, retryable: true });
      return { meta, blob: null };
    }
    if (op === 'control' && args?.mode === 'acquire') return { lease_id: 'lease-a', controlling: true };
    if (op === 'control' && args?.mode === 'heartbeat') return { controlling: true };
    if (op === 'control' && args?.mode === 'release') return { controlling: false };
    return { ok: true };
  };
  const c = new DesktopClient(api, () => {}, { autoControl: true });
  try {
    await c.open({ capability_id: 'cap-lock' });
    await drain();
    assert.equal(c.state.error, 'desktop_locked');
    assert.equal(c.state.inputPaused, true);
    for (let i = 2; i <= 4; i++) { t.mock.timers.tick(2100); await drain(); assert.equal(frameCount, i); }
    t.mock.timers.tick(2100); await drain();
    assert.equal(frameCount, 5);
    t.mock.timers.tick(0); await drain();
    assert.equal(c.state.error, '');
    assert.equal(c.state.inputPaused, false);
    assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'acquire').length, 1);
    assert.equal(c.state.controlling, true);
  } finally { c.dispose(); }
});

test('an unknown acquisition outcome is not replayed by resume or fresh frames', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const calls = [];
  let acquireAttempts = 0;
  const api = async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'control' && args?.mode === 'acquire') {
      acquireAttempts++;
      throw Object.assign(new Error('desktop_outcome_unknown'), { retryable: true });
    }
    if (op === 'frame') return { meta: { frame_id: 'frame-a', view_revision: 'rev-a', age_ms: 0, next_poll_ms: 500 }, blob: null };
    return { ok: true };
  };
  const c = new DesktopClient(api, () => {}, { autoControl: true });
  try {
    c.state = { ...c.state, session: { session_id: 'sess-a' }, meta: { frame_id: 'frame-0', view_revision: 'rev-a', age_ms: 0 }, receivedAt: performance.now() };
    await c.acquire({ automatic: true });
    assert.equal(acquireAttempts, 1);
    assert.equal(c.controlFailure, true);
    c.resume('window_focus');
    await drain();
    t.mock.timers.tick(0); await drain();
    await c.poll(c.epoch); await drain();
    t.mock.timers.tick(60000); await drain();
    assert.equal(acquireAttempts, 1);
    // No mouse, keyboard or text input is ever replayed after the uncertain result.
    c.input({ kind: 'down', button: 'left', x: .5, y: .5 });
    c.input({ kind: 'key_down', key: 'KeyA' });
    c.input({ kind: 'text', text: 'x' });
    await drain();
    assert.equal(calls.filter(([op]) => op === 'input').length, 0);
  } finally { c.dispose(); }
});

test('inputPaused blocks new input at the boundary while desktop_view_changed recovers', async () => {
  const drain = () => new Promise(r => setImmediate(r));
  const inputs = [];
  let frameCount = 0;
  const api = async (op, args) => {
    if (op === 'control') return args.mode === 'acquire'
      ? { lease_id: 'lease-a', controlling: true }
      : { controlling: args.mode === 'heartbeat' };
    if (op === 'input') { inputs.push(args.event); return { seq: args.event.seq, injected: true }; }
    if (op === 'frame') {
      frameCount++;
      if (frameCount === 2) {
        throw Object.assign(new Error('desktop_view_changed'), { status: 409, layer: 'hashi' });
      }
      return { meta: { frame_id: `frame-${frameCount}`, view_revision: 'rev-a', age_ms: 5000, next_poll_ms: 500 }, blob: null };
    }
    return { ok: true };
  };
  const c = new DesktopClient(api, () => {});
  try {
    c.state = { ...c.state, session: { session_id: 'sess-a' } };
    await c.poll(c.epoch); await drain();
    await c.acquire(); await drain();
    assert.equal(c.state.inputPaused, false);
    // A view change pauses input until the new view frame arrives.
    await c.poll(c.epoch); await drain();
    clearTimeout(c.pollTimer);
    assert.equal(c.state.inputPaused, true);
    // New presses, moves, wheel, keys and text are blocked at the boundary.
    c.input({ kind: 'down', button: 'left', x: .5, y: .5 });
    c.input({ kind: 'move', x: .6, y: .6 });
    c.input({ kind: 'wheel', x: .5, y: .5, delta: -10 });
    c.input({ kind: 'key_down', key: 'KeyA' });
    c.input({ kind: 'text', text: 'x' });
    await drain();
    assert.equal(inputs.length, 0);
    // Cleanup operations remain available so nothing is left stuck.
    c.input({ kind: 'up', button: 'left' });
    c.input({ kind: 'key_up', key: 'KeyA' });
    c.input({ kind: 'reset' });
    await drain();
    assert.deepEqual(inputs.map(event => event.kind), ['up', 'key_up', 'reset']);
    // The next frame (even with age_ms > 3000) restores input automatically.
    await c.poll(c.epoch); await drain();
    assert.equal(c.state.inputPaused, false);
    c.input({ kind: 'down', button: 'left', x: .5, y: .5 });
    await drain();
    assert.equal(inputs.at(-1).kind, 'down');
  } finally { c.dispose(); }
});

test('long text is chunked into server-safe segments without breaking surrogate pairs or CRLF', () => {
  assert.deepEqual(chunkText(''), []);
  assert.deepEqual(chunkText('hello'), ['hello']);
  assert.equal(chunkText('a'.repeat(MAX_TEXT_CHARS)).length, 1);
  assert.deepEqual(chunkText('a'.repeat(MAX_TEXT_CHARS + 1)).map(chunk => chunk.length), [MAX_TEXT_CHARS, 1]);
  // No artificial clipboard total-length limit: very long text is simply chunked.
  const long = chunkText('x'.repeat(MAX_TEXT_INPUT + 1));
  assert.ok(long.length > 1, 'text beyond the manual-box cap is still chunked, not rejected');
  assert.ok(long.every(chunk => chunk.length <= MAX_TEXT_CHARS), 'every chunk stays within the host limit');

  // The host limits each event to UTF-16 code units, so 4096 astral code points
  // (8192 code units) must split into two host-safe chunks, not one oversized chunk.
  const astralParts = chunkText('😀'.repeat(MAX_TEXT_CHARS));
  assert.equal(astralParts.length, 2, '8192 code units must be split into two chunks');
  assert.ok(astralParts.every(chunk => chunk.length <= MAX_TEXT_CHARS), 'no chunk exceeds the code-unit limit');
  assert.equal(astralParts.join(''), '😀'.repeat(MAX_TEXT_CHARS), 'nothing is lost or duplicated');

  // A surrogate pair sitting exactly on the chunk boundary must stay intact.
  const boundary = 'a'.repeat(MAX_TEXT_CHARS - 1) + '😀' + 'b';
  const parts = chunkText(boundary);
  assert.equal(parts.length, 2);
  assert.ok(parts.some(p => p.includes('😀')), 'the emoji is never split across chunks');
  assert.equal(parts.join(''), boundary, 'no character is lost or duplicated');

  // CRLF must not be split across a chunk boundary (would become two Enters).
  const crlf = 'a'.repeat(MAX_TEXT_CHARS - 1) + '\r\n' + 'b';
  const crlfParts = chunkText(crlf);
  assert.equal(crlfParts.length, 2);
  assert.equal(crlfParts.join(''), crlf, 'CRLF stays intact and nothing is lost');
  assert.ok(!crlfParts[0].endsWith('\r') || !crlfParts[1].startsWith('\n'), 'the CRLF pair is never split');
});

test('input reports whether it was accepted so the UI never fakes a sent receipt', () => {
  const c = new DesktopClient(async () => ({}), () => {});
  try {
    c.state = { ...c.state, controlling: false, meta: { frame_id: 'f', view_revision: 'v', age_ms: 0 }, receivedAt: performance.now() };
    assert.equal(c.input({ kind: 'text', text: 'hi' }), false, 'not controlling must not be reported as sent');
    c.state = { ...c.state, controlling: true, inputPaused: false };
    c.queue = { push: () => true, close: () => {} };
    assert.equal(c.input({ kind: 'text', text: 'hi' }), true, 'an accepted input reports success');
    c.state = { ...c.state, inputPaused: true };
    assert.equal(c.input({ kind: 'down', button: 'left', x: .5, y: .5 }), false, 'paused non-release input is dropped');
    assert.equal(c.input({ kind: 'up', button: 'left' }), true, 'release stays available while paused');
  } finally { c.dispose(); }
});

test('the browser key set stays in lock-step with the worker key table', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const python = readFileSync(fileURLToPath(new URL('../../../standalone_desktop/keycodes.py', import.meta.url)), 'utf8');
  const literal = ['Minus','Equal','BracketLeft','BracketRight','Backslash','Semicolon','Quote','Comma','Period','Slash','Backquote','NumpadAdd','NumpadSubtract','NumpadMultiply','NumpadDivide','NumpadDecimal','NumpadEnter','ControlLeft','ShiftRight','AltRight','MetaRight','Space','Enter','Escape'];
  for (const code of literal) {
    assert.equal(desktopKey(code), true, code + ' must be accepted by the browser');
    assert.ok(python.includes('"' + code + '"'), code + ' must be listed in the worker key table');
  }
  for (const code of ['KeyA', 'Digit9', 'F12', 'Numpad0']) {
    assert.equal(desktopKey(code), true, code + ' must be accepted by the browser');
  }
  assert.equal(desktopKey('LaunchProgram'), false, 'unknown keys stay rejected');
  assert.equal(desktopKey('F13'), false, 'F1-F12 only');
});
test('a named refusal is a definite answer, not an unknown outcome', async () => {
  assert.equal(isRefusedInput(Object.assign(new Error('desktop_text_multiline_unsupported'), { status: 422 })), true);
  assert.equal(isRefusedInput(Object.assign(new Error('desktop_text_multiline_unsupported'), { status: 503 })), false,
    'the same code without the refusal status is not a refusal');
  assert.equal(isRefusedInput(Object.assign(new Error('desktop_worker_unavailable'), { status: 503 })), false);
  assert.equal(isRefusedInput(null), false);
});

test('the queue reports a refusal as rejected and a broken transport as unknown', async () => {
  const settle = (error) => new Promise(resolve => {
    const queue = createInputQueue(async () => { throw error; }, () => true);
    queue.push({ kind: 'text', text: 'a\nb' }, (outcome, failure) => resolve({ outcome, failure }));
  });
  const refused = await settle(Object.assign(new Error('desktop_text_multiline_unsupported'), { status: 422 }));
  assert.equal(refused.outcome, 'rejected', 'the target said no, so the segment never left');
  assert.equal(refused.failure.message, 'desktop_text_multiline_unsupported', 'the code reaches the sender');
  const broken = await settle(Object.assign(new Error('desktop_worker_unavailable'), { status: 503 }));
  assert.equal(broken.outcome, 'unknown', 'a transport failure stays unknown and is never replayed');
});

test('a long draft states its line break on every segment so the target refuses it before the first one', async () => {
  const sent = [];
  const meta = { frame_id:'frame-a', view_revision:'rev-a', age_ms:0, next_poll_ms:500 };
  const c = new DesktopClient(async (operation, args) => {
    if (operation === 'control') return { lease_id:'lease-a', controlling:true };
    if (operation === 'frame') return { meta, blob:null };
    if (operation === 'input') {
      sent.push(args.event);
      throw Object.assign(new Error('desktop_text_multiline_unsupported'), { status:422, layer:'windows' });
    }
    return {};
  }, () => {});
  try {
    c.state = { ...c.state, session:{ session_id:'session-a' }, meta, receivedAt:performance.now() };
    await c.acquire();
    // The break sits past the first segment's boundary, so this segment holds
    // none of its own - only the draft fact can stop it before it is typed.
    const draft = 'a'.repeat(MAX_TEXT_CHARS) + '\nsecond line';
    const result = await c.sendText(draft);
    assert.equal(sent.length, 1, 'the refusal lands on the first segment, nothing else is tried');
    assert.equal(sent[0].text.includes('\n'), false, 'this segment itself carries no break');
    assert.equal(sent[0].draft_line_break, true, 'the segment carries the fact about its draft');
    assert.equal(result.status, 'rejected');
    assert.equal(result.confirmed, 0, 'nothing reached the target, so nothing is claimed as sent');
    assert.equal(result.unsent, draft, 'the whole draft stays with the user');
    assert.equal(result.refusal, 'desktop_text_multiline_unsupported');
  } finally { c.dispose(); }
});

test('a refused draft leaves control and the sequence intact for the next send', async () => {
  const sent = [];
  const meta = { frame_id:'frame-a', view_revision:'rev-a', age_ms:0, next_poll_ms:500 };
  const c = new DesktopClient(async (operation, args) => {
    if (operation === 'control') return { lease_id:'lease-a', controlling:true };
    if (operation === 'frame') return { meta, blob:null };
    if (operation === 'input') {
      sent.push(args.event);
      if (args.event.kind === 'text' && args.event.draft_line_break) {
        throw Object.assign(new Error('desktop_text_multiline_unsupported'), { status:422, layer:'windows' });
      }
      return { seq:args.event.seq, injected:true };
    }
    return {};
  }, () => {});
  try {
    c.state = { ...c.state, session:{ session_id:'session-a' }, meta, receivedAt:performance.now() };
    await c.acquire();
    const refused = await c.sendText('first line\nsecond line');
    assert.equal(refused.status, 'rejected');
    assert.equal(c.state.controlling, true, 'the target refused, so control was never given up');
    const after = await c.sendText('one line');
    assert.equal(after.status, 'confirmed', 'the very next send still holds control');
    assert.deepEqual(sent.map(event => event.seq), [1, 1], 'a refusal does not burn a sequence number');
  } finally { c.dispose(); }
});

test('switching displays keeps renewing the lease and keeps accepting input', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const calls = [];
  const displays = [{ id:'display-a', width:800, height:600 }, { id:'display-b', width:800, height:600 }];
  let shown = 'display-a';
  const meta = { frame_id:'frame-0', view_revision:'rev-a', age_ms:0, next_poll_ms:500, displays };
  const c = new DesktopClient(async (op, args) => {
    calls.push([op, args?.mode || '']);
    if (op === 'frame') return { meta:{ ...meta, frame_id:'frame-' + calls.length, display_ids:[shown] }, blob:null };
    if (op === 'view') { shown = args?.options?.display_id || shown; return { ok:true }; }
    if (op === 'control' && args?.mode === 'acquire') return { lease_id:'lease-a', controlling:true };
    if (op === 'control' && args?.mode === 'heartbeat') return { controlling:true };
    if (op === 'input') return { ok:true, seq:args.event.seq, injected:true };
    return { ok:true };
  }, () => {});
  const beats = () => calls.filter(([op, mode]) => op === 'control' && mode === 'heartbeat').length;
  try {
    const step = async ms => { t.mock.timers.tick(ms); await drain(); };
    c.state = { ...c.state, session:{ session_id:'session-a', displays }, meta, receivedAt:performance.now() };
    await c.acquire();
    await step(2010); await step(2010);
    const before = beats();
    assert.ok(before >= 2, 'the lease is renewed before the switch');
    await c.view(['display-b']);
    await step(4010); await step(4010);
    assert.ok(beats() > before, 'renewal continues on the same lease after the switch');
    assert.equal(c.lease, 'lease-a');
    assert.equal(c.state.controlling, true);
    assert.equal(calls.filter(([op, mode]) => op === 'control' && mode === 'release').length, 0);
    assert.equal(c.state.selectedDisplayIds.includes('display-b'), true);
    const sent = [];
    c.input({ kind:'text', text:'after switch' }, outcome => sent.push(outcome));
    await drain(); await drain();
    assert.deepEqual(sent, ['confirmed'], 'input still works across the lease window');
  } finally { c.dispose(); }
});

test('a full queue still delivers the key_up for a key it already pressed', async () => {
  const sent = [];
  const queue = createInputQueue(async event => {
    sent.push(event);
    return { ok:true, seq:event.seq, injected:true };
  }, () => true);
  queue.push({ kind:'key_down', key:'ShiftLeft' });
  for (let i = 0; i < 80; i++) queue.push({ kind:'down', button:'left', x:0.5, y:0.5 });
  assert.equal(queue.push({ kind:'key_up', key:'ShiftLeft' }), true, 'a release is never refused for a full queue');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(sent.some(event => event.kind === 'key_up' && event.key === 'ShiftLeft'),
    'the remote Shift is released instead of staying down');
  queue.close();
});

test('a rejected or throttled text keeps the whole draft for the user', async () => {
  for (const [code, status] of [['desktop_invalid_text', 400], ['desktop_input_rate', 429]]) {
    const sent = [];
    const meta = { frame_id:'frame-a', view_revision:'rev-a', age_ms:0, next_poll_ms:500 };
    const c = new DesktopClient(async (operation, args) => {
      if (operation === 'control') return { lease_id:'lease-a', controlling:true };
      if (operation === 'frame') return { meta, blob:null };
      if (operation === 'input') { sent.push(args.event); throw Object.assign(new Error(code), { status, layer:'windows' }); }
      return {};
    }, () => {});
    try {
      c.state = { ...c.state, session:{ session_id:'session-a' }, meta, receivedAt:performance.now() };
      await c.acquire();
      const draft = 'hello 世界';
      const result = await c.sendText(draft);
      assert.equal(sent.length, 1);
      assert.equal(result.status, 'rejected', code + ': the target never took the text');
      assert.equal(result.confirmed, 0);
      assert.equal(result.unsent, draft, code + ': the draft stays with the user');
      assert.equal(c.state.controlling, true, code + ': control is untouched');
      assert.equal(c.lease, 'lease-a');
    } finally { c.dispose(); }
  }
});

test('a throttled input still releases a key it had already pressed', async () => {
  const sent = [];
  const queue = createInputQueue(async event => {
    if (event.kind === 'wheel') throw Object.assign(new Error('desktop_input_rate'), { status: 429, layer: 'windows' });
    sent.push(event);
    return { ok: true, seq: event.seq, injected: true };
  }, () => true); // a throttle keeps the queue open
  queue.push({ kind: 'key_down', key: 'ShiftLeft' });
  queue.push({ kind: 'wheel', delta_y: 1 });
  assert.equal(queue.push({ kind: 'key_up', key: 'ShiftLeft' }), true);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(sent.map(event => event.kind), ['key_down', 'key_up'],
    'the remote Shift is released instead of staying down');
  assert.equal(queue.push({ kind: 'key_down', key: 'KeyA' }), true, 'the lease and the queue survive the throttle');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(sent.at(-1).kind, 'key_down');
  queue.close();
});

test('a burst of cleanups still respects the pending queue limit', async () => {
  const sent = [];
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  let rejected = 0;
  const queue = createInputQueue(async event => {
    sent.push(event);
    if (sent.length === 1) await gate;
    return { ok: true, seq: event.seq, injected: true };
  }, () => true);
  queue.push({ kind: 'reset' }); // in flight, holds the pump open
  for (let i = 0; i < 100; i += 1) queue.push({ kind: 'reset' }, outcome => { if (outcome === 'rejected') rejected += 1; });
  assert.equal(rejected, 36, 'the waiting queue stops at its limit of 64');
  open();
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(sent.length, 65, 'one in flight plus one full queue, never more');
  queue.close();
});

test('a full queue merges duplicate cleanups instead of dropping the only key release', async () => {
  const sent = [];
  let open, rejected = 0;
  const gate = new Promise(resolve => { open = resolve; });
  const queue = createInputQueue(async event => {
    sent.push(event);
    if (sent.length === 1) await gate; // the Shift press is still executing
    return { ok: true, seq: event.seq, injected: true };
  }, () => true);
  queue.push({ kind: 'key_down', key: 'ShiftLeft' });
  queue.push({ kind: 'key_up', key: 'ShiftLeft' });
  // 64 pointer ups of the same button: duplicates of each other, not of the key.
  for (let i = 0; i < 64; i += 1) queue.push({ kind: 'up', button: 'left' }, outcome => { if (outcome === 'rejected') rejected += 1; });
  open();
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(sent.some(event => event.kind === 'key_up' && event.key === 'ShiftLeft'),
    'the remote Shift is released instead of staying down');
  assert.equal(rejected, 1, 'only a duplicate pointer up yielded');
  assert.equal(sent.length, 65, 'one press, one key release and the merged pointer ups');
  queue.close();
});

test('a full queue keeps a second key release instead of dropping the first', async () => {
  // Round 5 review: Shift and Ctrl are already down on the target, one wheel is
  // still in flight, and the only Shift key_up waits behind duplicate pointer
  // ups. Crowding out that single cleanup strands Shift on the remote desktop.
  const sent = [];
  let open, rejected = 0;
  const gate = new Promise(resolve => { open = resolve; });
  const queue = createInputQueue(async event => {
    sent.push(event);
    if (sent.length === 1) await gate; // the wheel is still executing
    return { ok: true, seq: event.seq, injected: true };
  }, () => true);
  queue.push({ kind: 'wheel', delta_y: 1 });
  queue.push({ kind: 'key_up', key: 'ShiftLeft' });
  for (let i = 0; i < 63; i += 1) queue.push({ kind: 'up', button: 'left' }, outcome => { if (outcome === 'rejected') rejected += 1; });
  assert.equal(queue.push({ kind: 'key_up', key: 'ControlLeft' }, outcome => { if (outcome === 'rejected') rejected += 1; }), true,
    'a release is never refused for a full queue');
  open();
  await new Promise(resolve => setTimeout(resolve, 100));
  for (const key of ['ShiftLeft', 'ControlLeft']) {
    assert.ok(sent.some(event => event.kind === 'key_up' && event.key === key), key + ' is released instead of staying down');
  }
  assert.equal(rejected, 1, 'one duplicate pointer up yielded instead of a key release');
  assert.equal(sent.length, 65, 'one wheel plus one full queue at the limit of 64');
  queue.close();
});
test('a full queue never merges cleanups across a new press of the same button', async () => {
  // Round 6 review: left is already down, the queue holds its release, a new
  // left press and that press's own release, then 61 wheels. The two releases
  // are not duplicates: merging them strands the button that is down now.
  const sent = [], rejected = [];
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  const pressed = new Set(['left']);
  const queue = createInputQueue(async event => {
    sent.push(event);
    if (sent.length === 1) await gate; // the wheel is still executing
    if (event.kind === 'down') pressed.add(event.button);
    if (event.kind === 'up') pressed.delete(event.button);
    if (event.kind === 'key_down') pressed.add(event.key);
    if (event.kind === 'key_up') pressed.delete(event.key);
    return { ok: true, seq: event.seq, injected: true };
  }, () => true);
  const track = event => outcome => { if (outcome === 'rejected') rejected.push(`${event.kind}:${event.button || event.key || ''}`); };
  queue.push({ kind: 'wheel', delta_y: 1 }, track({ kind: 'wheel' }));
  queue.push({ kind: 'up', button: 'left' }, track({ kind: 'up', button: 'left' }));
  queue.push({ kind: 'down', button: 'left' }, track({ kind: 'down', button: 'left' }));
  queue.push({ kind: 'up', button: 'left' }, track({ kind: 'up', button: 'left' }));
  for (let i = 0; i < 61; i += 1) queue.push({ kind: 'wheel', delta_y: 1 }, track({ kind: 'wheel' }));
  assert.equal(queue.push({ kind: 'key_up', key: 'ControlLeft' }, track({ kind: 'key_up', key: 'ControlLeft' })), true,
    'a release is never refused for a full queue');
  open();
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(sent.filter(event => event.kind === 'up' && event.button === 'left').length, 2,
    'both left releases are delivered instead of one being merged away');
  assert.ok(sent.some(event => event.kind === 'key_up' && event.key === 'ControlLeft'),
    'the Ctrl release still gets through');
  assert.deepEqual(rejected.filter(entry => entry.startsWith('up:') || entry.startsWith('key_up:')), [],
    'no release is evicted to make room');
  assert.equal(pressed.has('left'), false, 'the left button is not left down on the target');
  queue.close();
});

test('a small picture fills a larger window instead of stopping at 1x', () => {
  const meta = { width: 1024, height: 768 };
  assert.equal(fitScale(meta, { width: 1600, height: 1200 }), 1.5625, 'the picture scales up to the tighter axis, not to 1x');
  assert.equal(fitScale(meta, { width: 1600, height: 600 }), 600 / 768, 'the shorter axis decides, so the aspect ratio is kept');
  assert.equal(fitScale(meta, { width: 512, height: 384 }), 0.5, 'a window smaller than the picture still shrinks it');
  assert.equal(fitScale(meta, { width: 1600, height: 1200 }, 2), 3.125, 'zoom still multiplies the fitted scale');
  assert.equal(fitScale(null, { width: 1600, height: 1200 }), 1, 'the picture size is unknown until the first frame');
});