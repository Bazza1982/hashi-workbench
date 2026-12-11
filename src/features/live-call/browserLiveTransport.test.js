import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserLiveTransport } from './browserLiveTransport.js';

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture({ permission, startGate, media } = {}) {
  class Track extends EventTarget {
    constructor() { super(); this.enabled = true; this.stopped = false; this.readyState = 'live'; }
    stop() { this.stopped = true; this.enabled = false; this.readyState = 'ended'; }
  }
  const track = new Track();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const calls = []; const controls = []; const observations = []; const phases = []; const previews = [];
  let peerConnection = null;
  class DC extends EventTarget { constructor() { super(); this.readyState = 'open'; } close() { this.readyState = 'closed'; } }
  class PC extends EventTarget {
    constructor() { super(); this.iceGatheringState = 'complete'; this.iceConnectionState = 'new'; this.connectionState = 'new'; peerConnection = this; }
    addTrack() {} createDataChannel() { this.dc = new DC(); return this.dc; }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
    async setLocalDescription(value) { this.localDescription = value; }
    async setRemoteDescription() { this.dc.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'session.started', session: { id: 'live_1' } }) })); }
    close() { this.connectionState = 'closed'; }
  }
  let i = 0;
  const env = {
    isSecureContext: true, crypto: { randomUUID: () => `key-${++i}` }, RTCPeerConnection: PC,
    navigator: { mediaDevices: { getUserMedia: () => permission?.promise || Promise.resolve(stream) } },
  };
  const result = { ok: true, call_id: 'c1', provider_session_id: 'live_1', sideband_ready: true, sdp_answer: 'v=0\r\n',
    ...(media ? { media } : {}),
    binding: { instance_id: 'HASHI', instance_generation: '1', agent_id: 'zelda', session_id: 'session-1',
      context_generation: 1, call_id: 'c1', call_epoch: 1 } };
  const api = {
    start: async () => { calls.push('start'); return startGate ? await startGate.promise : result; },
    resume: async (_scope, callId) => {
      calls.push('resume');
      return { ...result, call_id: callId, provider_session_id: 'live_1',
        binding: { call_id: callId, call_epoch: 2, provider_session_id: 'live_1' } };
    },
    control: async (_scope, _call, action, _key, termination = {}) => {
      calls.push(action); controls.push({ action, termination }); return { ok: true, applied: true };
    },
    cancelStart: async (_scope, _key, termination = {}) => {
      calls.push('cancel_start'); controls.push({ action: 'cancel_start', termination }); return { ok: true };
    },
    observe: async (_scope, _call, event, detail) => { observations.push({ event, detail }); return { ok: true, accepted: true }; },
  };
  const audio = { pause() { this.paused = true; }, async play() { this.paused = false; }, srcObject: null };
  const transport = createBrowserLiveTransport({ api, env, audioElement: audio, onPhase: p => phases.push(p),
    onProviderEvent: (event, binding) => previews.push({ event, binding }), iceTimeoutMs: 100, readyTimeoutMs: 100 });
  return { transport, track, stream, api, calls, controls, observations, phases, previews, result, env, audio,
    get pc() { return peerConnection; } };
}

test('connect enables mic only after controlled answer and session.started', async () => {
  const x = fixture(); await x.transport.start({}); assert.equal(x.track.enabled, true);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' }); assert.equal(x.track.stopped, true); assert.deepEqual(x.calls, ['start', 'end']);
});

test('hangup keeps media lifetime open until HASHI close receipt', async () => {
  const x = fixture(); await x.transport.start({}); const gate = deferred();
  x.api.control = async (_scope, _call, action) => {
    x.calls.push(action); assert.equal(x.track.stopped, false); await gate.promise;
    return { ok: true, applied: true, provider_close_state: 'confirmed' };
  };
  const ending = x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' }); await tick();
  assert.equal(x.track.enabled, false); assert.equal(x.track.stopped, false);
  assert.equal(x.audio.paused, true); assert.equal(x.audio.srcObject, null);
  gate.resolve(); await ending; assert.equal(x.track.stopped, true);
});

test('uncertain user cancel during startup retries with the same attempt key', async () => {
  const startGate = deferred(); const x = fixture({ startGate });
  const cancelKeys = []; let cancelAttempts = 0;
  x.api.cancelStart = async (_scope, key) => {
    cancelKeys.push(key);
    cancelAttempts += 1;
    return cancelAttempts === 1 ? { ok: false, error_code: 'live_outcome_unknown' } : { ok: true, cancelled: true };
  };
  const starting = x.transport.start({});
  const cancelled = assert.rejects(starting, /live_cancelled/);
  for (let i = 0; i < 5 && !x.calls.includes('start'); i += 1) await tick();
  assert.ok(x.calls.includes('start'));
  const termination = { termination_initiator: 'user', termination_reason: 'user_hangup' };
  assert.equal((await x.transport.end(termination)).ok, false);
  assert.equal((await x.transport.end(termination)).ok, true);
  startGate.resolve(x.result);
  await cancelled;
  assert.equal(cancelKeys.length, 2);
  assert.equal(cancelKeys[0], cancelKeys[1]);
});
test('late successful start after uncertain cancel retries hangup with its durable binding', async () => {
  const startGate = deferred(); const x = fixture({ startGate });
  const binding = { instance_id: 'HASHI', instance_generation: '1', agent_id: 'zelda',
    session_id: 'session-1', context_generation: 1, call_id: 'c1', call_epoch: 1 };
  const result = { ...x.result, binding };
  const endRequests = [];
  x.api.cancelStart = async () => ({ ok: false, error_code: 'live_outcome_unknown' });
  x.api.control = async (scope, callId, action, key, termination) => {
    endRequests.push({ scope, callId, action, key, termination });
    return { ok: true, applied: true, provider_close_state: 'confirmed' };
  };
  const starting = x.transport.start({ connection_id: 'conn-1', agent_id: 'zelda',
    session_id: 'session-1', context_generation: 1 });
  const cancelled = assert.rejects(starting, /live_cancelled/);
  for (let i = 0; i < 5 && !x.calls.includes('start'); i += 1) await tick();
  assert.ok(x.calls.includes('start'));
  const termination = { termination_initiator: 'user', termination_reason: 'user_hangup' };
  assert.equal((await x.transport.end(termination)).ok, false);
  startGate.resolve(result);
  await cancelled;
  assert.equal(endRequests.length, 1);
  assert.equal(endRequests[0].scope.call_epoch, 1);
  assert.equal(endRequests[0].scope.call_id, 'c1');
  assert.equal(endRequests[0].callId, 'c1');
  assert.equal(endRequests[0].action, 'end');
  assert.deepEqual(endRequests[0].termination, termination);
  assert.equal((await x.transport.end(termination)).ok, true);
});

test('late microphone permission after cancel releases returned tracks', async () => {
  const permission = deferred(); const x = fixture({ permission });
  const pending = x.transport.start({}); const rejected = assert.rejects(pending, /cancelled/);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' }); permission.resolve(x.stream); await rejected;
  assert.equal(x.track.stopped, true); assert.deepEqual(x.calls, []);
});

test('cancel during remote creation writes tombstone and never revives media', async () => {
  const startGate = deferred(); const x = fixture({ startGate }); const pending = x.transport.start({});
  const rejected = assert.rejects(pending, /cancelled/); await tick();
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' }); startGate.resolve(x.result); await rejected;
  assert.equal(x.track.stopped, true); assert.equal(x.calls.filter(c => c === 'start').length, 1);
  assert.equal(x.calls.filter(c => c === 'cancel_start').length, 1);
});

test('failed unmute stays locally muted', async () => {
  const x = fixture(); await x.transport.start({}); await x.transport.mute(true);
  x.api.control = async () => { throw new Error('network'); };
  await assert.rejects(x.transport.mute(false)); assert.equal(x.track.enabled, false); await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('mic control serialization prevents late unmute from undoing mute', async () => {
  const x = fixture(); await x.transport.start({}); const gate = deferred(); const sent = [];
  x.api.control = async (_scope, _call, action) => { sent.push(action); if (action === 'unmute') await gate.promise; return { ok: true, applied: true }; };
  const unmute = x.transport.mute(false); const mute = x.transport.mute(true); await tick();
  assert.deepEqual(sent, ['unmute']); gate.resolve(); await Promise.all([unmute, mute]);
  assert.deepEqual(sent, ['unmute', 'mute']); assert.equal(x.track.enabled, false); await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('duplicate start rejected instead of a second call', async () => {
  const x = fixture(); await x.transport.start({}); await assert.rejects(x.transport.start({}), /already_open/); await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('dispose permanently closes local media', async () => {
  const x = fixture(); await x.transport.start({}); await x.transport.dispose();
  assert.equal(x.track.stopped, true); await assert.rejects(x.transport.start({}), /disposed/);
});

test('canonical remote terminal closes browser media without sending another end command', async () => {
  const x = fixture(); await x.transport.start({});
  const receipt = x.transport.closeLocal();
  assert.equal(receipt.local_audio_closed, true);
  assert.equal(x.track.stopped, true);
  assert.deepEqual(x.calls, ['start']);
});

test('peer connection failure is observed and cannot masquerade as user hangup', async () => {
  const x = fixture(); await x.transport.start({});
  x.pc.connectionState = 'failed';
  x.pc.dispatchEvent(new Event('connectionstatechange'));
  await tick(); await tick();
  assert.ok(x.observations.some(item => item.event === 'client.peer_connection_state'
    && item.detail.state === 'failed'));
  assert.deepEqual(x.controls.at(-1), { action: 'end', termination: {
    termination_initiator: 'client_fault', termination_reason: 'peer_connection_failed',
  } });
});

test('unsupported media protocols fail before capturing audio or creating a call', async () => {
  const x = fixture();
  let captured = false;
  x.env.navigator.mediaDevices.getUserMedia = async () => { captured = true; return x.stream; };
  await assert.rejects(x.transport.start({ media: {
    version: 1, transport: 'webrtc', protocol: 'unqualified-provider', data_channel: 'foreign',
  } }), /live_media_unsupported/);
  assert.equal(captured, false);
  assert.deepEqual(x.calls, []);
});

test('local cascade starts with its own codec and clears buffered playback on each gate close', async () => {
  const media = { version: 1, transport: 'webrtc', protocol: 'cascade-v1', data_channel: 'oai-events' };
  const x = fixture({ media });
  await x.transport.start({ media });
  const trackEvent = new Event('track'); trackEvent.streams = [x.stream];
  x.pc.dispatchEvent(trackEvent);
  await tick();
  assert.equal(x.audio.srcObject, x.stream);
  x.pc.dc.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
    type: 'output.gate.closed', generation: 1,
  }) }));
  assert.equal(x.audio.srcObject, null);
  assert.equal(x.audio.paused, true);
  x.pc.dc.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
    type: 'output.gate.opened', generation: 1,
  }) }));
  await tick();
  assert.equal(x.audio.srcObject, x.stream);
  assert.equal(x.audio.paused, false);
  x.pc.dc.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
    type: 'output.gate.closed', generation: 0,
  }) }));
  assert.equal(x.audio.srcObject, x.stream);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('inherited object properties are not qualified media protocols', async () => {
  const x = fixture(); let captured = false;
  x.env.navigator.mediaDevices.getUserMedia = async () => { captured = true; return x.stream; };
  await assert.rejects(x.transport.start({ media: { protocol: 'toString' } }), /live_media_unsupported/);
  assert.equal(captured, false);
  assert.deepEqual(x.calls, []);
});

test('a refreshed call binding never grants the old peer a replacement epoch', async () => {
  const x = fixture(); const observed = [];
  x.api.observe = async (scope, _id, event) => { observed.push({ scope, event }); return { ok: true }; };
  await x.transport.start({}); await tick();
  const oldPeer = x.pc;
  x.transport.updateBinding({ ...x.result.binding, call_epoch: 2 });
  await tick();
  oldPeer.dc.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
    type: 'session.input_transcript.delta', event_id: 'stale-input', delta: 'old words', start_ms: 0, end_ms: 20,
  }) }));
  const trackEvent = new Event('track'); trackEvent.streams = [x.stream];
  oldPeer.dispatchEvent(trackEvent);
  await tick(); await tick();
  assert.deepEqual(x.previews, []);
  assert.equal(observed.some(item => ['client.user_speech_started', 'client.media_ready'].includes(item.event)), false);
  assert.equal(x.audio.srcObject, null);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('opening media readiness waits for playback permission and live microphone', async () => {
  const x = fixture(); const playback = deferred();
  x.audio.play = () => playback.promise;
  await x.transport.start({});
  const trackEvent = new Event('track'); trackEvent.streams = [x.stream];
  x.pc.dispatchEvent(trackEvent);
  await tick();
  assert.equal(x.observations.some(item => item.event === 'client.media_ready'), false);
  playback.resolve(); await tick(); await tick();
  assert.ok(x.observations.some(item => item.event === 'client.media_ready'
    && item.detail.input_active === true && item.detail.playback_unlocked === true));
  assert.equal(x.track.enabled, true);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('blocked playback can be unlocked without recreating a call or claiming audio was heard', async () => {
  const x = fixture();
  x.audio.play = async () => { throw new Error('autoplay blocked'); };
  await x.transport.start({});
  const trackEvent = new Event('track'); trackEvent.streams = [x.stream];
  x.pc.dispatchEvent(trackEvent); await tick(); await tick();
  assert.equal(x.observations.some(item => item.event === 'client.media_ready'), false);
  x.audio.play = async () => {};
  await x.transport.enablePlayback(); await tick(); await tick();
  assert.equal(x.observations.filter(item => item.event === 'client.media_ready').length, 1);
  assert.equal(x.observations.some(item => item.event === 'client.playback_progress'), false);
  assert.equal(x.calls.filter(item => item === 'start').length, 1);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('ended microphone track moves the logical call into recoverable transport state', async () => {
  const x = fixture(); await x.transport.start({});
  x.track.readyState = 'ended';
  x.track.dispatchEvent(new Event('ended'));
  await tick(); await tick();
  assert.ok(x.observations.some(item => item.event === 'client.media_track_state'
    && item.detail.state === 'ended'));
  assert.ok(x.phases.includes('recovering'));
  assert.deepEqual(x.controls.at(-1), { action: 'end', termination: {
    termination_initiator: 'client_fault', termination_reason: 'media_track_ended',
  } });
});

test('explicit end is labelled as user hangup', async () => {
  const x = fixture(); await x.transport.start({}); await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
  assert.deepEqual(x.controls.at(-1), { action: 'end', termination: {
    termination_initiator: 'user', termination_reason: 'user_hangup',
  } });
});

test('automatic startup compensation is labelled as a client fault', async () => {
  const x = fixture(); x.result.sideband_ready = false;
  await assert.rejects(x.transport.start({}), /live_recovery_required/);
  assert.deepEqual(x.controls.at(-1), { action: 'end', termination: {
    termination_initiator: 'client_fault', termination_reason: 'startup_failed',
  } });
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('explicit hangup after failed startup ends the call while preserving the fault observation', async () => {
  const x = fixture(); x.result.sideband_ready = false;
  await assert.rejects(x.transport.start({}), /live_recovery_required/);
  assert.equal(x.phases.at(-1), 'recovering');
  const fault = { action: 'end', termination: {
    termination_initiator: 'client_fault', termination_reason: 'startup_failed',
  } };
  assert.deepEqual(x.controls[0], fault);
  const termination = { termination_initiator: 'user', termination_reason: 'user_hangup' };
  assert.equal((await x.transport.end(termination)).ok, true);
  await tick();
  assert.deepEqual(x.controls.at(-1), { action: 'end', termination });
  assert.deepEqual(x.controls[0], fault);
  assert.ok(x.observations.some(item => item.event === 'client.start_failed'));
  assert.ok(x.observations.some(item => item.event === 'client.termination_requested'
    && item.detail.initiator === 'user' && item.detail.reason === 'user_hangup'));
  assert.equal(x.phases.at(-1), 'ended');
});

test('a cached automatic startup compensation cannot swallow a later explicit hangup', async () => {
  const x = fixture();
  x.api.start = async () => { throw new Error('network'); };
  await assert.rejects(x.transport.start({}), /network/);
  assert.equal(x.controls.length, 1);
  assert.equal(x.controls[0].termination.termination_initiator, 'client_fault');
  const termination = { termination_initiator: 'user', termination_reason: 'user_hangup' };
  await x.transport.end(termination);
  assert.equal(x.controls.length, 2);
  assert.deepEqual(x.controls[1], { action: 'cancel_start', termination });
  await x.transport.end(termination);
  assert.equal(x.controls.length, 2);
});

test('a late recovery notice cannot change the phase of a replacement call', async () => {
  const x = fixture(); await x.transport.start({});
  const faultReceipt = deferred();
  x.api.control = async (_scope, _call, _action, _key, termination) => termination?.termination_initiator === 'client_fault'
    ? faultReceipt.promise : { ok: true, applied: true };
  const recovering = x.transport.recover('network_offline');
  await tick();
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
  x.env.navigator.mediaDevices.getUserMedia = async () => {
    x.track.readyState = 'live';
    return x.stream;
  };
  x.result.call_id = 'c2';
  x.result.binding = { ...x.result.binding, call_id: 'c2' };
  await x.transport.start({});
  assert.equal(x.phases.at(-1), 'active');
  faultReceipt.resolve({ ok: true, phase: 'recovering' });
  await recovering;
  assert.equal(x.phases.at(-1), 'active');
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('transient observation delivery failure is replayed in client sequence order', async () => {
  const x = fixture(); await x.transport.start({}); await tick();
  const received = []; let attempts = 0;
  x.api.observe = async (_scope, _call, event, detail, _key, _at, sequence) => {
    attempts += 1;
    if (attempts === 1) throw new Error('offline');
    received.push({ event, detail, sequence });
    return { ok: true, accepted: true };
  };
  x.pc.iceConnectionState = 'failed';
  x.pc.dispatchEvent(new Event('iceconnectionstatechange'));
  await tick();
  x.pc.iceConnectionState = 'connected';
  x.pc.dispatchEvent(new Event('iceconnectionstatechange'));
  await tick(); await tick();
  const states = received.filter(item => item.event === 'client.ice_connection_state');
  assert.deepEqual(states.map(item => item.detail.state), ['failed', 'connected']);
  assert.ok(states[0].sequence < states[1].sequence);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('start outcome unknown is compensated as a client fault', async () => {
  const x = fixture();
  x.api.start = async () => { x.calls.push('start'); throw new Error('network'); };
  await assert.rejects(x.transport.start({}));
  assert.deepEqual(x.controls.at(-1), { action: 'cancel_start', termination: {
    termination_initiator: 'client_fault', termination_reason: 'startup_failed',
  } });
});

test('normal end rejects calls without explicit user hangup authority', async () => {
  const x = fixture(); await x.transport.start({});
  await assert.rejects(x.transport.end(), /live_user_hangup_required/);
  assert.deepEqual(x.calls, ['start']);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('insecure browser blocked without invoking provider', async () => {
  const x = fixture(); x.env.isSecureContext = false;
  await assert.rejects(x.transport.start({}), /browser_unavailable/); assert.equal(x.calls.length, 0);
});

test('transport faults preserve the logical call and replace only the media peer', async () => {
  const x = fixture(); await x.transport.start({});
  const oldPeer = x.pc;
  oldPeer.connectionState = 'failed';
  oldPeer.dispatchEvent(new Event('connectionstatechange'));
  await tick(); await tick();
  assert.equal(x.track.enabled, false);
  assert.equal(x.track.stopped, false);
  assert.ok(x.phases.includes('recovering'));
  assert.deepEqual(x.controls.at(-1), { action: 'end', termination: {
    termination_initiator: 'client_fault', termination_reason: 'peer_connection_failed',
  } });
  const resumed = await x.transport.resume();
  assert.equal(resumed.call_id, 'c1');
  assert.equal(resumed.binding.call_epoch, 2);
  assert.equal(x.track.enabled, true);
  assert.equal(x.track.stopped, false);
  assert.equal(x.calls.filter(value => value === 'resume').length, 1);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
  assert.deepEqual(x.controls.at(-1), { action: 'end', termination: {
    termination_initiator: 'user', termination_reason: 'user_hangup',
  } });
});


test('lost resume response retries the exact offer and idempotency key on the same peer', async () => {
  const x = fixture(); await x.transport.start({});
  const oldPeer = x.pc;
  oldPeer.connectionState = 'failed';
  oldPeer.dispatchEvent(new Event('connectionstatechange'));
  await tick(); await tick();
  const requests = [];
  x.api.resume = async (scope, callId, sdp, key) => {
    requests.push({ scope, callId, sdp, key });
    if (requests.length === 1) throw Object.assign(new Error('response lost'), { code: 'live_outcome_unknown' });
    return { ...x.result, call_id: callId, provider_session_id: 'live_1',
      binding: { call_id: callId, call_epoch: 2, provider_session_id: 'live_1' } };
  };
  await assert.rejects(x.transport.resume(), /response lost/);
  const pendingPeer = x.pc;
  const resumed = await x.transport.resume();
  assert.equal(resumed.binding.call_epoch, 2);
  assert.equal(x.pc, pendingPeer);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(x.track.enabled, true);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('hangup during resume does not issue a stale recovery snapshot', async () => {
  const x = fixture(); await x.transport.start({});
  const gate = deferred(); let snapshotCalls = 0;
  x.api.resume = async () => gate.promise;
  x.api.snapshot = async () => {
    snapshotCalls += 1;
    return { ok: true, snapshot: { scope: { call_id: 'c1', call_epoch: 2 }, phase: 'recovering' } };
  };
  const resuming = x.transport.resume();
  const rejected = assert.rejects(resuming, /resume aborted/);
  await tick();
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
  gate.reject(new Error('resume aborted'));
  await rejected;
  assert.equal(snapshotCalls, 0);
  assert.equal(x.phases.at(-1), 'ended');
});

test('reloaded foreground reattaches by the durable call identity', async () => {
  const x = fixture();
  const call = { call_id: 'c1', binding: x.result.binding,
    phone: { revision: 'a'.repeat(64) }, provider_session_id: 'live_1' };
  const result = await x.transport.attachExisting({ connection_id: 'h1', phone_revision: call.phone.revision }, call);
  assert.equal(result.call_id, 'c1');
  assert.ok(x.calls.includes('resume'));
  assert.deepEqual(x.controls[0], { action: 'end', termination: {
    termination_initiator: 'client_fault', termination_reason: 'page_unload',
  } });
  assert.equal(x.track.enabled, false);
  await x.transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
  assert.deepEqual(x.controls.at(-1), { action: 'end', termination: {
    termination_initiator: 'user', termination_reason: 'user_hangup',
  } });
});

test('an expired desktop intent after microphone permission never admits Phone and releases capture',async()=>{
  const permission=deferred(),x=fixture({permission});let allowed=true;
  const starting=x.transport.start({},{admissionGuard:()=>allowed});
  const rejected=assert.rejects(starting,/desktop_intent_expired/);
  await tick();allowed=false;permission.resolve(x.stream);
  try {await rejected;assert.equal(x.calls.includes('start'),false);assert.equal(x.track.stopped,true);}
  finally {await x.transport.end({termination_initiator:'user',termination_reason:'user_hangup'});}
});

test('the final asynchronous desktop context check can cancel Phone before admission',async()=>{
  const x=fixture(),check=deferred();
  const starting=x.transport.start({},{admissionGuard:()=>true,beforeAdmission:()=>check.promise});
  const rejected=assert.rejects(starting,/desktop_intent_expired/);
  await tick();assert.equal(x.calls.includes('start'),false);check.resolve(false);
  await rejected;assert.equal(x.calls.includes('start'),false);assert.equal(x.track.stopped,true);
});
