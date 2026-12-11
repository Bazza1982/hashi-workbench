import test from 'node:test';
import assert from 'node:assert/strict';
import { subscribeWorkbenchEvent, resetWorkbenchEventHubForTests } from './workbenchEvents.js';
const turn=()=>new Promise(setImmediate);
function fixture(t) {
  const previous={fetch:globalThis.fetch,EventSource:globalThis.EventSource,window:globalThis.window,document:globalThis.document,navigator:Object.getOwnPropertyDescriptor(globalThis,'navigator')};
  const win=new EventTarget(),doc=new EventTarget();
  doc.visibilityState='visible'; globalThis.window=win; globalThis.document=doc;
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{onLine:true}});
  const sources=[],requests=[];
  globalThis.EventSource=class extends EventTarget { constructor(url){super();this.url=url;sources.push(this);} close(){this.closed=true;} };
  globalThis.fetch=async (url,options)=>{requests.push({url,options});return {ok:requests.length>1,status:requests.length>1?200:503};};
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
  t.after(()=>{resetWorkbenchEventHubForTests();
    for(const k of ['fetch','EventSource','window','document']) if(previous[k]===undefined) delete globalThis[k]; else globalThis[k]=previous[k];
    if(previous.navigator)Object.defineProperty(globalThis,'navigator',previous.navigator);else delete globalThis.navigator;
  });
  return {win,doc,sources,requests};
}
test('transient session bootstrap retries once after backoff and not concurrently',async t=>{
  const f=fixture(t); const stop=subscribeWorkbenchEvent('draft',()=>{});
  await turn(); assert.equal(f.requests.length,1); assert.equal(f.sources.length,0);
  t.mock.timers.tick(999); await turn(); assert.equal(f.requests.length,1);
  t.mock.timers.tick(1); await turn();
  assert.equal(f.requests.length,2); assert.equal(f.sources.length,1);stop();
});
test('backoff caps at 30 seconds; visible/online wake transient failures promptly',async t=>{
  const f=fixture(t);globalThis.fetch=async (_u,o)=>{f.requests.push(o);return {ok:false,status:503};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  for(const delay of [1000,2000,4000,8000,16000,30000,30000]){
    const before=f.requests.length;t.mock.timers.tick(delay-1);await turn();assert.equal(f.requests.length,before);
    t.mock.timers.tick(1);await turn();assert.equal(f.requests.length,before+1);
  }
  f.win.dispatchEvent(new Event('online'));f.doc.dispatchEvent(new Event('visibilitychange'));await turn();
  assert.equal(f.requests.length,9);stop();
});
test('persistent auth errors never timer-retry; only throttled visible/online recovery',async t=>{
  const f=fixture(t);globalThis.fetch=async ()=>{f.requests.push({});return {ok:false,status:401};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  t.mock.timers.tick(300000);await turn();assert.equal(f.requests.length,1);
  // No wake storms: attempt at most once per minute for auth failures.
  f.win.dispatchEvent(new Event('online'));await turn();
  for(let i=0;i<50;i++)f.doc.dispatchEvent(new Event('visibilitychange'));
  await turn();assert.ok(f.requests.length<=2);
  stop();
});
test('unsubscribe aborts bootstrap and fences late results, including a fresh subscriber generation',async t=>{
  const f=fixture(t);let release;let signal;
  globalThis.fetch=(_url,options)=>{signal=options.signal;f.requests.push({});return new Promise(resolve=>{release=()=>resolve({ok:true,status:200});});};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();stop();
  assert.equal(signal?.aborted,true);
  const oldRelease=release; const restart=subscribeWorkbenchEvent('draft',()=>{});await turn();
  // An abort-ignoring old transport must not own or open the new generation.
  const newRelease=release; oldRelease();await turn();
  assert.equal(f.sources.length,0);
  newRelease();await turn();assert.equal(f.sources.length,1);
  restart(); t.mock.timers.tick(60000);await turn();assert.equal(f.sources.length,1);
});
test('success attaches each event once and final unsubscribe cancels retry and recovery listeners',async t=>{
  const f=fixture(t);globalThis.fetch=async()=>({ok:true,status:200});let events=0;
  const a=subscribeWorkbenchEvent('draft',()=>events++),b=subscribeWorkbenchEvent('draft',()=>events++);
  await turn();assert.equal(f.sources.length,1);f.sources[0].dispatchEvent(new Event('draft'));assert.equal(events,2);
  a();b();assert.equal(f.sources[0].closed,true);f.win.dispatchEvent(new Event('online'));t.mock.timers.tick(60000);await turn();assert.equal(f.sources.length,1);
});

test('subscriber storms respect transient backoff, then final unsubscribe cancels retry',async t=>{
  const f=fixture(t);globalThis.fetch=async()=>{f.requests.push({});return {ok:false,status:503};};
  const stops=[subscribeWorkbenchEvent('draft',()=>{})];await turn();
  for(let i=0;i<50;i++)stops.push(subscribeWorkbenchEvent('draft',()=>{}));
  await turn();assert.equal(f.requests.length,1);
  for(const stop of stops)stop();
  t.mock.timers.tick(60000);f.win.dispatchEvent(new Event('online'));await turn();assert.equal(f.requests.length,1);
});
test('a browser that reports itself offline still opens the same-origin stream',async t=>{
  const f=fixture(t);globalThis.navigator.onLine=false;globalThis.location={hostname:'127.0.0.1'};
  // The stream is same-origin (served by the local bridge), so a WAN-less machine must
  // still connect: gating the open on navigator.onLine leaves a local-only box
  // permanently disconnected from its own Workbench.
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  assert.equal(f.sources.length,1);
  f.doc.visibilityState='hidden';f.doc.dispatchEvent(new Event('visibilitychange'));
  f.doc.visibilityState='visible';f.doc.dispatchEvent(new Event('visibilitychange'));await turn();
  assert.equal(f.requests.length,1);assert.notEqual(f.sources[0].closed,true);stop();
});
test('a remote Workbench page never streams while the browser is offline',async t=>{
  const f=fixture(t);globalThis.navigator.onLine=false;globalThis.location={hostname:'workbench.example'};
  // Same-origin is not the same as local: this page is reached over the network, so an
  // offline browser cannot stream from it. Only a loopback page may bypass the gate.
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  assert.equal(f.sources.length,0);assert.equal(f.requests.length,0);
  globalThis.navigator.onLine=true;f.win.dispatchEvent(new Event('online'));await turn();
  assert.equal(f.sources.length,1);stop();
});
test('a changed authentication session recovers after cooldown; transient failures then back off normally',async t=>{
  const f=fixture(t);const statuses=[401,503,200];
  globalThis.fetch=async()=>{f.requests.push({});const status=statuses.shift();return {ok:status===200,status};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  for(let i=0;i<50;i++)f.win.dispatchEvent(new Event('online'));
  await turn();assert.equal(f.requests.length,1);
  t.mock.timers.tick(60000);await turn();assert.equal(f.requests.length,1);
  f.win.dispatchEvent(new Event('online'));await turn();assert.equal(f.requests.length,2);
  t.mock.timers.tick(1000);await turn();assert.equal(f.requests.length,3);assert.equal(f.sources.length,1);stop();
});
test('a stalled bootstrap times out, releases its sole attempt, and fences its late success',async t=>{
  const f=fixture(t);let late;let oldSignal;
  globalThis.fetch=(_u,options)=>{f.requests.push({});oldSignal=options.signal;return new Promise(r=>{late=()=>r({ok:true,status:200});});};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  for(let i=0;i<50;i++)f.win.dispatchEvent(new Event('online'));
  assert.equal(f.requests.length,1);
  t.mock.timers.tick(15000);await turn();assert.equal(oldSignal.aborted,true);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  t.mock.timers.tick(1000);await turn();assert.equal(f.sources.length,1);late();await turn();assert.equal(f.sources.length,1);stop();
});

test('session succeeds but repeated CLOSED-before-open retains capped backoff',async t=>{
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  const observed=[];
  for(const delay of [1000,2000,4000,8000,16000,30000,30000]){
    const source=f.sources.at(-1),count=f.requests.length;
    source.readyState=2;source.dispatchEvent(new Event('error'));
    t.mock.timers.tick(delay-1);await turn();assert.equal(f.requests.length,count);
    t.mock.timers.tick(1);await turn();assert.equal(f.requests.length,count+1);
    observed.push(delay);
  }
  t.diagnostic(JSON.stringify({closedBeforeOpenBackoffMs:observed,sessionRequests:f.requests.length}));
  stop();
});
test('short-lived opens retain backoff; ten seconds continuously OPEN resets it',async t=>{
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  let opens=0;const stop=subscribeWorkbenchEvent('draft',()=>{},{onOpen:()=>opens++});await turn();
  for(const delay of [1000,2000,4000]){
    const source=f.sources.at(-1);source.readyState=1;source.dispatchEvent(new Event('open'));
    t.mock.timers.tick(100);source.readyState=2;source.dispatchEvent(new Event('error'));
    const count=f.requests.length;t.mock.timers.tick(delay-1);await turn();assert.equal(f.requests.length,count);
    t.mock.timers.tick(1);await turn();assert.equal(f.requests.length,count+1);
  }
  const healthy=f.sources.at(-1);healthy.readyState=1;healthy.dispatchEvent(new Event('open'));
  t.mock.timers.tick(10000);healthy.readyState=2;healthy.dispatchEvent(new Event('error'));
  const count=f.requests.length;t.mock.timers.tick(999);await turn();assert.equal(f.requests.length,count);
  t.mock.timers.tick(1);await turn();assert.equal(f.requests.length,count+1);
  assert.equal(opens,4);stop();
});
test('native CONNECTING remains owned by EventSource; open recovery and health timers are fenced',async t=>{
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  let opens=0;const stop=subscribeWorkbenchEvent('draft',()=>{},{onOpen:()=>opens++});await turn();
  const source=f.sources[0];source.readyState=1;source.dispatchEvent(new Event('open'));source.dispatchEvent(new Event('open'));
  assert.equal(opens,1);
  source.readyState=0;source.dispatchEvent(new Event('error'));
  t.mock.timers.tick(30000);f.win.dispatchEvent(new Event('online'));await turn();
  assert.equal(f.sources.length,1);assert.equal(f.requests.length,1);
  source.readyState=1;source.dispatchEvent(new Event('open'));assert.equal(opens,2);
  stop();source.dispatchEvent(new Event('open'));t.mock.timers.tick(30000);await turn();
  assert.equal(opens,2);assert.equal(f.sources.length,1);
});

test('CONNECTING degradation notifies subscribers once and restores on re-open',async t=>{
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const closed=[];
  const stop=subscribeWorkbenchEvent('draft',()=>{},{
    onOpen:()=>{},onClose:(details)=>closed.push(details?.reason),
  });
  await turn();
  const source=f.sources[0];
  source.readyState=1;source.dispatchEvent(new Event('open'));
  // Transport loses the push channel while native reconnect is CONNECTING:
  // subscribers must learn the transport is unhealthy immediately.
  source.readyState=0;source.dispatchEvent(new Event('error'));
  assert.deepEqual(closed,['connecting']);
  // Repeated native retry errors during the same episode notify once only.
  source.dispatchEvent(new Event('error'));
  assert.deepEqual(closed,['connecting']);
  // Native reconnect stays owned by EventSource: no close, no new bootstrap.
  assert.notEqual(source.closed,true);
  assert.equal(f.sources.length,1);
  assert.equal(f.requests.length,1);
  // A later re-open marks the transport healthy again; a new episode notifies again.
  source.readyState=1;source.dispatchEvent(new Event('open'));
  source.readyState=0;source.dispatchEvent(new Event('error'));
  assert.deepEqual(closed,['connecting','connecting']);
  stop();
});

test('open notifications distinguish initial connection from reconnect for one resync',async t=>{
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const opens=[];
  const stop=subscribeWorkbenchEvent('minato.surface.invalidated',()=>{},
    {onOpen:details=>opens.push(details)});
  await turn();
  const source=f.sources[0];
  source.readyState=1;source.dispatchEvent(new Event('open'));
  source.readyState=0;source.dispatchEvent(new Event('error'));
  source.readyState=1;source.dispatchEvent(new Event('open'));
  assert.deepEqual(opens,[{reconnected:false},{reconnected:true}]);
  stop();
});

test('a named keepalive keeps the watchdog alive; sixty seconds of silence rebuilds', async t => {
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  const source=f.sources[0];source.readyState=1;source.dispatchEvent(new Event('open'));
  t.mock.timers.tick(30000);source.dispatchEvent(new Event('workbench.keepalive'));
  t.mock.timers.tick(30000);source.dispatchEvent(new Event('workbench.keepalive'));
  t.mock.timers.tick(59000);await turn();
  assert.equal(f.sources.length,1);
  t.mock.timers.tick(2000);await turn();
  assert.equal(source.closed,true);
  t.mock.timers.tick(1000);await turn();
  assert.equal(f.sources.length,2);
  stop();
});

test('returning from a long hidden period rebuilds a possibly zombie stream', async t => {
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  const source=f.sources[0];source.readyState=1;source.dispatchEvent(new Event('open'));
  f.doc.visibilityState='hidden';f.doc.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(31000);
  f.doc.visibilityState='visible';f.doc.dispatchEvent(new Event('visibilitychange'));
  await turn();
  assert.equal(source.closed,true);
  t.mock.timers.tick(1000);await turn();
  assert.equal(f.sources.length,2);
  stop();
});

test('a short hidden period keeps a healthy stream', async t => {
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  const source=f.sources[0];source.readyState=1;source.dispatchEvent(new Event('open'));
  f.doc.visibilityState='hidden';f.doc.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(5000);
  f.doc.visibilityState='visible';f.doc.dispatchEvent(new Event('visibilitychange'));
  await turn();
  assert.notEqual(source.closed,true);
  assert.equal(f.sources.length,1);
  stop();
});

test('a foreground wake rebuilds a stale stream at once, not on the retry clock', async t => {
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  const source=f.sources[0];source.readyState=1;source.dispatchEvent(new Event('open'));
  // The phone-in-pocket case: still OPEN and silent, hidden longer than the
  // revalidation window but short of the watchdog, so no retry is running yet.
  f.doc.visibilityState='hidden';f.doc.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(31000);
  f.doc.visibilityState='visible';f.doc.dispatchEvent(new Event('visibilitychange'));
  await turn();
  assert.equal(source.closed,true);
  // No timer tick: the redraw cannot wait out the backoff it earned while asleep.
  assert.equal(f.sources.length,2);
  stop();
});

test('a bfcache restore seen while hidden still rebuilds on the first visible', async t => {
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  const source=f.sources[0];source.readyState=1;source.dispatchEvent(new Event('open'));
  // The page hides, then comes back from the back/forward cache while still
  // hidden. Remembering only the hidden time loses the wake: a second later the
  // socket is OPEN, silent by a second, and a short hidden period keeps it.
  f.doc.visibilityState='hidden';f.doc.dispatchEvent(new Event('visibilitychange'));
  f.win.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
  await turn();
  t.mock.timers.tick(1000);
  f.doc.visibilityState='visible';f.doc.dispatchEvent(new Event('visibilitychange'));
  await turn();
  assert.equal(source.closed,true,'the restored socket must not be trusted');
  assert.equal(f.sources.length,2);
  stop();
});

test('a bfcache restore rebuilds the restored socket instead of trusting it', async t => {
  const f=fixture(t);
  globalThis.fetch=async()=>{f.requests.push({});return {ok:true,status:200};};
  const stop=subscribeWorkbenchEvent('draft',()=>{});await turn();
  const source=f.sources[0];source.readyState=1;source.dispatchEvent(new Event('open'));
  // Frozen in the back/forward cache: no visibilitychange and no keepalive
  // while frozen, so the restored socket looks fresh on every other measure.
  f.win.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
  await turn();
  assert.equal(source.closed,true);
  assert.equal(f.sources.length,2);
  stop();
});
