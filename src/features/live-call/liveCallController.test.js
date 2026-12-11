import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { liveCallStatusText } from './liveCallText.js';
import { presenceMediaSnapshot } from '../workbench-runtime/presenceIntentController.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const { Harness } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: `
    import { useLiveCallController } from './useLiveCallController.js';
    export function Harness({ observe, entrypoint = 'phone', pauseIdleProbes = false, configurationRevision = 0 }) {
      const call = useLiveCallController({ connectionId: 'connection-1', connectionScope: 'scope-1',
        activeAgentId: 'agent-1', entrypoint, pauseIdleProbes, configurationRevision, session: { session_id: 'session-1', context_generation: 1 } });
      observe(call); return <audio ref={call.audioRef} />;
    }`,
  plugins: [{ name: 'controlled-boundaries', setup(builder) {
    builder.onResolve({ filter: /browserLiveTransport\.js$/ }, () => ({ path: 'transport', namespace: 'fixture' }));
    builder.onResolve({ filter: /audioFeedback\.js$/ }, () => ({ path: 'feedback', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: path === 'transport'
      ? 'export const createBrowserLiveTransport = options => globalThis.phoneFixture.transport(options);'
      : `export async function unlockAudioFeedback() {}
         export async function playAudioFeedback(kind) { globalThis.phoneFixture.feedback.push(kind); }
         export async function startAudioFeedbackCue() { return { stop() {} }; }
         export async function startAudioFeedbackLoop() { return () => {}; }
         export function holdCallAudioOutput() {
           const holds = globalThis.phoneFixture.audioHolds;
           holds.acquired += 1;
           let released = false;
           return () => { if (released) return; released = true; holds.released += 1; };
         }` }));
  } }],
});
const settle = () => act(async () => { await new Promise(resolve => setImmediate(resolve)); });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const scope = { connection_id: 'connection-1', instance_id: 'HASHI', instance_generation: '1',
  agent_id: 'agent-1', session_id: 'session-1', context_generation: 1, call_epoch: 1 };

async function environment(t, { context, entrypoint = 'phone' } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test' });
  let current, callCount = 0, intervalCount = 0;
  let visibility = 'visible';
  Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, get: () => visibility });
  const intervals = new Map(), timeouts = new Map(), transports = [], reads = [], urls = [];
  const fixture = { feedback: [], audioHolds: { acquired: 0, released: 0 },
    events: async () => ({ ok: true, events: [], next_after: 0 }),
    resume: async () => { throw new Error('live_resume_failed'); },
    transport(options) {
      const item = { options, updates: [], openings: [], mutes: [], binding: null, muted: false };
      const transport = {
        async start() { if (fixture.startError) throw fixture.startError; item.muted = false; item.binding = { ...scope, call_id: `call-${++callCount}` }; return { ok: true, call_id: item.binding.call_id, binding: item.binding }; },
        async end() {
          const receipt = { ok: true, phase: 'ended' };
          options.onPhase('ended', receipt);
          return receipt;
        },
        closeLocal() {},
        async mute(value) { item.muted = Boolean(value); item.mutes.push(item.muted); return { ok: true, applied: true }; },
        resume() { return fixture.resume(item); },
        getMuted() { return item.muted; }, getAttemptKey() { return 'attempt-test'; },
        updateBinding(value) { item.updates.push(value); }, setOpening(value) { item.openings.push(value); },
        observeClient() {},
      };
      transports.push(item); return transport;
    } };
  const globals = {
    window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage, IS_REACT_ACT_ENVIRONMENT: true, phoneFixture: fixture,
    setInterval(callback, delay) { const id = ++intervalCount; intervals.set(id, { callback, delay }); return id; },
    clearInterval(id) { intervals.delete(id); },
    setTimeout(callback, delay) { const id = ++intervalCount; timeouts.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    async fetch(_url, options) {
      const body = JSON.parse(options.body); reads.push(body); urls.push(_url);
      if (body.operation === 'context' && context) return context(body, reads.filter(item => item.operation === 'context').length);
      if (body.operation === 'context') return json({ ok: true, binding: scope,
        capability: { available: true, protocol_version: '1.0', phone: { revision: 'a'.repeat(64) } } });
      if (body.operation === 'events') return json(await fixture.events(body));
      if (body.operation === 'snapshot') return json({ ok: true, snapshot: { scope: { ...scope, call_id: body.call_id }, phase: 'ended' } });
      return json({ ok: true });
    },
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  localStorage.setItem('hashi-workbench-live-call-disclosure-v1', 'accepted');
  const root = createRoot(dom.window.document.getElementById('root'));
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, value] of previous) { if (value) Object.defineProperty(globalThis, key, value); else delete globalThis[key]; }
  });
  await act(async () => root.render(React.createElement(Harness, { entrypoint, observe: value => { current = value; } })));
  await settle();
  return { fixture, transports, reads, urls,
    async pauseProbes(value) {
      await act(async () => root.render(React.createElement(Harness, { entrypoint, pauseIdleProbes:value,
        observe: next => { current = next; } })));
      await settle();
    },
    async configurationChanged(configurationRevision=1) {
      await act(async()=>root.render(React.createElement(Harness,{entrypoint,configurationRevision,observe:value=>{current=value;}})));
      await settle();
    },
    get call() { return current; },
    async start() { await act(async () => { await current.startCall(); }); await settle(); },
    async end() { await act(async () => { await current.endCall(); }); await settle(); },
    async visibility(value) {
      visibility = value;
      await act(async () => dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange')));
      await settle();
    },
    async timeout(delay) {
      const entry = [...timeouts.entries()].find(([, item]) => item.delay === delay);
      assert.ok(entry, `expected a ${delay}ms timeout`);
      timeouts.delete(entry[0]);
      await act(async () => entry[1].callback());
      await settle();
    },
    poll() { return [...intervals.values()].find(item => item.delay === 1000).callback(); },
  };
}

for(const entrypoint of ['phone','translate'])test(entrypoint+': saving configuration immediately refreshes readiness without a verification gate or media capture',async t=>{
  let available=false;
  const x=await environment(t,{entrypoint,context:()=>json({ok:true,binding:scope,capability:{
    available,protocol_version:'1.0',availability:{state:'unverified'},phone:{revision:'a'.repeat(64)},
  }})});
  assert.equal(x.call.canStart,false);
  available=true;await x.configurationChanged();
  assert.equal(x.reads.filter(item=>item.operation==='context').length,2);
  assert.equal(x.call.canStart,true);
  assert.equal(x.transports.length,0);
});

test('live-call capability retries after a transient HASHI outage without a reload', async t => {
  const x = await environment(t, { context: (_body, attempt) => {
    if (attempt === 1) throw new Error('hashi_restarting');
    return json({ ok: true, binding: scope,
      capability: { available: true, protocol_version: '1.0', phone: { revision: 'a'.repeat(64) } } });
  } });
  assert.equal(x.call.capability?.available, false);
  assert.equal(x.call.capability?.unavailable_reason, 'live_read_failed');
  assert.equal(x.reads.filter(item => item.operation === 'context').length, 1);
  await x.timeout(5_000);
  assert.equal(x.reads.filter(item => item.operation === 'context').length, 2);
  assert.equal(x.call.capability?.available, true);
  assert.equal(x.call.canStart, true);
});

test('confirmed transport closure preserves terminal Presence media and silent hangup', async t => {
  const x = await environment(t); await x.start();
  assert.deepEqual(x.fixture.feedback, ['callConnected']);
  await x.end();
  assert.deepEqual(x.fixture.feedback, ['callConnected']);
  assert.equal(x.call.activeCall, false);
  const media = presenceMediaSnapshot({ phone: x.call });
  assert.ok(media, 'confirmed hangup must publish the original call as inactive');
  assert.equal(media.call_id, 'call-1');
  assert.equal(media.active, false);
  assert.equal(media.phase, 'ended');
});

test('a live call owns the audio session from connect until the call is really over', async t => {
  const x = await environment(t);
  assert.deepEqual(x.fixture.audioHolds, { acquired: 0, released: 0 }, 'merely loading the page must not hold audio');
  await x.start();
  assert.deepEqual(x.fixture.audioHolds, { acquired: 1, released: 0 },
    'an active WebRTC call keeps the output so a chat blip cannot make it mixable');
  await x.end();
  assert.deepEqual(x.fixture.audioHolds, { acquired: 1, released: 1 },
    'a confirmed hangup hands the audio session back to optional feedback');
});

test('background suspension restores the microphone only when visibility muted it', async t => {
  const x = await environment(t); await x.start();
  await x.visibility('hidden');
  assert.deepEqual(x.transports[0].mutes, [true]);
  assert.equal(x.call.muted, true);
  await x.visibility('visible');
  assert.deepEqual(x.transports[0].mutes, [true, false]);
  assert.equal(x.call.muted, false);

  await act(async () => { await x.call.toggleMute(true); }); await settle();
  await x.visibility('hidden'); await x.visibility('visible');
  assert.deepEqual(x.transports[0].mutes, [true, false, true]);
  assert.equal(x.call.muted, true);
  await x.end();
});

test('controller rejects a provider preview whose immutable binding is not its current connection', async t => {
  const x = await environment(t); await x.start();
  const { options, binding } = x.transports[0];
  const event = { kind: 'transcript.fragment', detail: { provider_event_id: 'preview-1', speaker: 'user',
    text: 'from the wrong connection', start_ms: 0, end_ms: 10 } };
  await act(async () => options.onProviderEvent(event, { ...binding, call_epoch: 0 }));
  assert.deepEqual(x.call.projection.fragments, {});
  await act(async () => options.onProviderEvent(event, binding));
  assert.equal(Object.values(x.call.projection.fragments)[0].text, 'from the wrong connection');
  await x.end();
});

test('callbacks from a retired transport cannot close or recover a replacement call', async t => {
  const x = await environment(t); await x.start();
  const retired = x.transports[0];
  await x.end(); await x.start();
  for (const phase of ['recovering', 'active', 'ended']) {
    await act(async () => retired.options.onPhase(phase, { binding: retired.binding, phase }));
    assert.equal(x.call.boundScope.call_id, 'call-2');
    assert.equal(x.call.projection.scope.call_id, 'call-2');
    assert.equal(x.call.projection.phase, 'active');
    assert.equal(x.call.activeCall, true);
  }
  await act(async () => retired.options.onPlaybackBlocked());
  assert.equal(x.call.playbackBlocked, false);
  await x.end();
});

test('provider failures remain visible until the user dismisses them', async t => {
  const x = await environment(t); await x.start();
  const scheduledDelays = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (callback, delay, ...args) => {
    scheduledDelays.push(delay);
    return originalSetTimeout(callback, delay, ...args);
  };
  try {
    await act(async () => x.transports[0].options.onPhase('interrupted', {
      phase: 'failed',
      error_code: 'live_provider_content_filtered',
    }));
    await settle();
    assert.equal(x.call.activeCall, false);
    assert.equal(x.call.panelVisible, true);
    assert.equal(x.call.projection.phase, 'failed');
    assert.equal(x.call.projection.failureKind, 'content_filtered');
    assert.equal(x.fixture.feedback.at(-1), 'callFailure');
    assert.equal(scheduledDelays.includes(3500), false);
    await act(async () => x.call.dismissCallPresentation());
    await settle();
    assert.equal(x.call.panelVisible, false);
    assert.equal(x.call.projection, null);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

for (const reset of [false, true]) test(`late ${reset ? 'snapshot reset' : 'event page'} from a finished call cannot change a new call`, async t => {
  const x = await environment(t); await x.start();
  const old = x.transports[0].binding;
  const delayed = deferred(); x.fixture.events = () => delayed.promise;
  const pending = x.poll();
  await x.end(); await x.start();
  const current = x.transports[1].binding;
  await act(async () => {
    delayed.resolve({ ok: true, reset_required: reset, next_after: 500, events: [{
      scope: old, kind: 'opening.state', sequence: 500, detail: { opening_id: 'old-opening' },
    }] });
    await pending;
  });
  assert.equal(x.call.boundScope.call_id, current.call_id);
  assert.equal(x.call.projection.scope.call_id, current.call_id);
  assert.deepEqual(x.transports[1].updates, []);
  assert.deepEqual(x.transports[1].openings, []);
  assert.equal(x.reads.filter(item => item.operation === 'snapshot').length, 0);
  x.fixture.events = async () => ({ ok: true, events: [], next_after: 0 });
  await act(async () => { await x.poll(); });
  assert.equal(x.reads.filter(item => item.operation === 'events').at(-1).after, 0);
  await x.end();
});

test('late reconnect failure from a finished call cannot mute or rewind a new call', async t => {
  const x = await environment(t); await x.start();
  await act(async () => x.transports[0].options.onPhase('recovering'));
  const delayed = deferred(); x.fixture.resume = () => delayed.promise;
  let pending;
  await act(async () => { pending = x.call.reconnectCall(); });
  await x.end(); await x.start();
  assert.equal(x.call.projection.phase, 'active');
  assert.equal(x.call.muted, false);
  await act(async () => { delayed.reject(new Error('old connection failed')); await pending; });
  assert.equal(x.call.projection.phase, 'active');
  assert.equal(x.call.muted, false);
  assert.equal(x.call.boundScope.call_id, 'call-2');
  await x.end();
});

test('a confirmed unavailable Phone still identifies the exact configuration it rejected',async t=>{
  const x=await environment(t,{context:()=>json({ok:true,binding:scope,
    capability:{available:false,protocol_version:'1.0',phone:{revision:'a'.repeat(64)}}})});
  assert.equal(x.call.canStart,false);
  assert.deepEqual(x.call.configurationScope,{...scope,connection_id:'connection-1',connection_scope:'scope-1'});
  assert.equal(x.transports.length,0);
});

test('Translate uses its own API and recovery hint without clearing Phone recovery',async t=>{
  const x=await environment(t,{entrypoint:'translate'});
  sessionStorage.setItem('hashi.live-call.v1','preserved-phone-hint');
  await x.start();
  assert.equal(x.call.entrypoint,'translate');
  assert.ok(x.urls.every(url=>url==='/api/translate/operation'));
  assert.ok(sessionStorage.getItem('hashi.translate.v1'));
  await x.end();
  assert.equal(sessionStorage.getItem('hashi.translate.v1'),null);
  assert.equal(sessionStorage.getItem('hashi.live-call.v1'),'preserved-phone-hint');
});

test('Translate does not attach Phone foreground recovery or acquire another microphone',async t=>{
  const x=await environment(t,{entrypoint:'translate',context:()=>json({ok:true,binding:scope,
    foreground_call:{call_id:'phone-existing',phase:'recovering',binding:{...scope,call_id:'phone-existing'},phone:{entrypoint:'phone'}},
    capability:{available:true,protocol_version:'1.0',phone:{revision:'a'.repeat(64),entrypoint:'translate'}}})});
  assert.equal(x.call.activeCall,false);
  assert.equal(x.call.canStart,false);
  assert.equal(x.transports.length,0);
});

test('Phone expired credentials explain non-admission without creating a transport', async t => {
  const x = await environment(t, { context: () => json({ ok: true, binding: scope,
    capability: { available: false, protocol_version: '1.0', phone: { revision: 'a'.repeat(64) },
      unavailable_reason: 'live_provider_key_expired',
      availability: { state: 'unavailable', reason: 'live_provider_key_expired' } } }) });
  await x.start();
  assert.equal(x.transports.length, 0);
  assert.equal(x.call.projection.failureKind, 'credential_expired');
  assert.match(liveCallStatusText('failed', 'zh-CN', x.call.projection.failureKind), /密钥.*过期/);
  assert.equal(x.call.panelVisible, true);
});

test('Phone missing credentials show the precise unavailable reason', async t => {
  const x = await environment(t, { context: () => json({ ok: true, binding: scope,
    capability: { available: false, protocol_version: '1.0', phone: null,
      configuration_error: null, unavailable_reason: 'live_credential_unavailable' } }) });
  await x.start();
  assert.equal(x.transports.length, 0);
  assert.equal(x.call.projection.failureKind, 'credentials_missing');
  assert.match(liveCallStatusText('failed', 'zh-CN', x.call.projection.failureKind), /尚未配置/);
});

test('Phone provider expiry updates availability immediately after a rejected start', async t => {
  const x = await environment(t);
  x.fixture.startError = Object.assign(new Error('live_provider_key_expired'), { code: 'live_provider_key_expired' });
  await x.start();
  assert.equal(x.call.projection.failureKind, 'credential_expired');
  assert.equal(x.call.capability.available, false);
  assert.equal(x.call.capability.unavailable_reason, 'live_provider_key_expired');
  assert.equal(x.call.canStart, false);
});

test('Phone context read failure is visible unavailable state rather than endless loading', async t => {
  const x = await environment(t, { context: () => { throw new Error('private diagnostic detail'); } });
  assert.equal(x.call.capability?.available, false);
  assert.equal(x.call.capability?.unavailable_reason, 'live_read_failed');
  assert.equal(x.call.canStart, false);
});


for (const entrypoint of ['phone', 'translate']) test('reboot pauses idle ' + entrypoint + ' probes and restores discovery afterwards', async t => {
  const x = await environment(t, { entrypoint });
  const before = x.reads.filter(item => item.operation === 'context').length;
  await x.pauseProbes(true);
  await x.visibility('hidden'); await x.visibility('visible');
  assert.equal(x.reads.filter(item => item.operation === 'context').length, before);
  assert.equal(x.call.capability.available, true);
  await x.pauseProbes(false);
  assert.equal(x.reads.filter(item => item.operation === 'context').length, before + 1);
});

test('pausing idle probes does not stop an existing call or its event reception', async t => {
  const x = await environment(t); await x.start();
  const before = x.reads.filter(item => item.operation === 'context').length;
  await x.pauseProbes(true);
  await act(async () => x.poll()); await settle();
  assert.equal(x.reads.filter(item => item.operation === 'context').length, before);
  assert.ok(x.reads.some(item => item.operation === 'events'));
  assert.equal(x.call.activeCall, true);
  await x.end();
});
