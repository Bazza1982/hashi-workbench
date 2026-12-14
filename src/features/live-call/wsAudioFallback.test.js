import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTranslateMediaWsUrl,
  downsampleToPcm16,
  pcm16ToFloat32,
} from './wsAudioFallback.js';
import { createBrowserLiveTransport } from './browserLiveTransport.js';

test('buildTranslateMediaWsUrl uses wss on https and rejects incomplete scope', () => {
  const scope = {
    connection_id: 'spark',
    connection_key: 'ck-1',
    instance_id: 'SPARK',
    instance_generation: '1',
    agent_id: 'lanlan',
    session_id: 'ses_1',
    context_generation: 1,
  };
  const url = buildTranslateMediaWsUrl(scope, 'call_9', { protocol: 'https:', host: 'demo.example.com' });
  assert.ok(url.startsWith('wss://demo.example.com/api/translate/media?'));
  assert.match(url, /call_id=call_9/);
  assert.equal(buildTranslateMediaWsUrl({ ...scope, connection_key: '' }, 'call_9', { protocol: 'https:', host: 'x' }), null);
});

test('PCM16 downsample and decode round-trip within tolerance', () => {
  const src = new Float32Array(480);
  for (let i = 0; i < src.length; i += 1) src[i] = Math.sin((2 * Math.PI * i) / 48);
  const pcm = downsampleToPcm16(src, 48000, 16000);
  assert.equal(pcm.length, 160);
  const decoded = pcm16ToFloat32(pcm.buffer);
  assert.equal(decoded.length, 160);
  assert.ok(Math.abs(decoded[0]) < 0.05);
});

test('translate transport automatically falls back to WS media when WebRTC stays silent past fallback delay', async () => {
  class Track extends EventTarget {
    constructor() { super(); this.enabled = true; this.stopped = false; this.readyState = 'live'; }
    stop() { this.stopped = true; this.enabled = false; this.readyState = 'ended'; }
  }
  const track = new Track();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const phases = [];
  const wsInstances = [];

  class FakeWS extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.closed = false;
      wsInstances.push(this);
      setTimeout(() => {
        if (this.closed) return;
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      }, 5);
    }
    send() {}
    close() {
      if (this.closed) return;
      this.closed = true;
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  }

  class SilentDC extends EventTarget {
    constructor() { super(); this.readyState = 'connecting'; }
    close() { this.readyState = 'closed'; this.dispatchEvent(new Event('close')); }
  }
  class SilentPC extends EventTarget {
    constructor() {
      super();
      this.iceGatheringState = 'complete';
      this.iceConnectionState = 'checking';
      this.connectionState = 'connecting';
    }
    addTrack() {}
    createDataChannel() { this.dc = new SilentDC(); return this.dc; }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
    async setLocalDescription(v) { this.localDescription = v; }
    async setRemoteDescription() { /* never opens DC, simulating UDP blocked */ }
    close() {
      this.connectionState = 'closed';
      this.dispatchEvent(new Event('connectionstatechange'));
    }
  }

  class FakeAudioContext {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.destination = {}; this.closed = false; }
    async resume() { this.state = 'running'; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
    createBuffer(_ch, len, rate) { return { duration: len / rate, getChannelData: () => new Float32Array(len) }; }
    createBufferSource() { return { connect() {}, disconnect() {}, start() {}, stop() {}, onended: null }; }
    close() { this.closed = true; }
  }

  let seq = 0;
  const env = {
    isSecureContext: true,
    location: { protocol: 'https:', host: 'tunnel.example.com' },
    crypto: { randomUUID: () => `uuid-${++seq}` },
    RTCPeerConnection: SilentPC,
    WebSocket: FakeWS,
    AudioContext: FakeAudioContext,
    navigator: { mediaDevices: { getUserMedia: () => Promise.resolve(stream) } },
  };
  const scope = {
    connection_id: 'spark',
    connection_key: 'ck-1',
    instance_id: 'SPARK',
    instance_generation: '1',
    agent_id: 'lanlan',
    session_id: 'ses_1',
    context_generation: 1,
  };
  const controls = [];
  const api = {
    start: async () => ({
      ok: true,
      call_id: 'call_ws_1',
      provider_session_id: 'hy_1',
      sideband_ready: true,
      sdp_answer: 'v=0\r\n',
      binding: { ...scope, call_id: 'call_ws_1', call_epoch: 1 },
    }),
    control: async (_s, _c, action) => { controls.push(action); return { ok: true, applied: true }; },
    cancelStart: async () => ({ ok: true }),
    observe: async () => ({ ok: true, accepted: true }),
  };
  const audio = { pause() {}, async play() {}, srcObject: null };

  const transport = createBrowserLiveTransport({
    api,
    audioElement: audio,
    env,
    entrypoint: 'translate',
    wsFallbackDelayMs: 25,
    iceTimeoutMs: 100,
    readyTimeoutMs: 500,
    onPhase: (p) => phases.push(p),
  });

  await transport.start(scope);
  assert.equal(wsInstances.length, 1);
  assert.match(wsInstances[0].url, /^wss:\/\/tunnel\.example\.com\/api\/translate\/media\?/);
  assert.equal(phases.includes('active'), true);
  assert.equal(phases.includes('recovering'), false, 'closing dead PC after WS takeover must not trigger recovering');
  assert.deepEqual(controls, [], 'no premature end control during WS fallback');
  assert.equal(track.enabled, true);

  await transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
  assert.equal(wsInstances[0].closed, true);
  assert.equal(track.stopped, true);
});

test('translate transport fails cleanly without active when AudioContext is unavailable', async () => {
  class Track extends EventTarget {
    constructor() { super(); this.enabled = true; this.stopped = false; this.readyState = 'live'; }
    stop() { this.stopped = true; this.enabled = false; this.readyState = 'ended'; }
  }
  const track = new Track();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const phases = [];
  const wsInstances = [];
  class FakeWS extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.closed = false;
      wsInstances.push(this);
      setTimeout(() => {
        if (this.closed) return;
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      }, 5);
    }
    close() { this.closed = true; this.readyState = 3; }
  }
  class FailedPC extends EventTarget {
    constructor() { super(); this.iceGatheringState = 'complete'; this.iceConnectionState = 'checking'; this.connectionState = 'connecting'; }
    addTrack() {}
    createDataChannel() { this.dc = Object.assign(new EventTarget(), { readyState: 'connecting', close() {} }); return this.dc; }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
    async setLocalDescription(v) { this.localDescription = v; }
    async setRemoteDescription() {
      setTimeout(() => {
        this.connectionState = 'failed';
        this.dispatchEvent(new Event('connectionstatechange'));
      }, 5);
    }
    close() { this.connectionState = 'closed'; }
  }
  let seq = 0;
  const scope = {
    connection_id: 'spark', connection_key: 'ck-1', instance_id: 'SPARK',
    instance_generation: '1', agent_id: 'lanlan', session_id: 'ses_1', context_generation: 1,
  };
  const transport = createBrowserLiveTransport({
    api: {
      start: async () => ({
        ok: true, call_id: 'call_ws_2', provider_session_id: 'hy_2',
        sideband_ready: true, sdp_answer: 'v=0\r\n', binding: { ...scope, call_id: 'call_ws_2', call_epoch: 1 },
      }),
      control: async () => ({ ok: true, applied: true }),
      cancelStart: async () => ({ ok: true }),
      observe: async () => ({ ok: true, accepted: true }),
    },
    audioElement: { pause() {}, async play() {}, srcObject: null },
    env: {
      isSecureContext: true,
      location: { protocol: 'https:', host: 'tunnel.example.com' },
      crypto: { randomUUID: () => `uuid-${++seq}` },
      RTCPeerConnection: FailedPC,
      WebSocket: FakeWS,
      navigator: { mediaDevices: { getUserMedia: () => Promise.resolve(stream) } },
    },
    entrypoint: 'translate',
    wsFallbackDelayMs: 500,
    iceTimeoutMs: 100,
    readyTimeoutMs: 500,
    onPhase: (p) => phases.push(p),
  });

  await assert.rejects(() => transport.start(scope), /live_recovery_required/);
  assert.equal(phases.includes('active'), false);
  assert.equal(wsInstances[0]?.closed, true);
});

test('PC failed during setRemoteDescription falls back cleanly without premature end control', async () => {
  class Track extends EventTarget {
    constructor() { super(); this.enabled = true; this.stopped = false; this.readyState = 'live'; }
    stop() { this.stopped = true; this.enabled = false; this.readyState = 'ended'; }
  }
  const track = new Track();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const phases = [];
  const controls = [];
  const wsInstances = [];
  class FakeWS extends EventTarget {
    constructor(url) {
      super(); this.url = url; this.readyState = 0; this.closed = false; wsInstances.push(this);
      setTimeout(() => { if (!this.closed) { this.readyState = 1; this.dispatchEvent(new Event('open')); } }, 5);
    }
    send() {}
    close() { this.closed = true; this.readyState = 3; }
  }
  class FakeAudioContext {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.destination = {}; }
    async resume() { this.state = 'running'; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
    close() {}
  }
  class EarlyFailPC extends EventTarget {
    constructor() { super(); this.iceGatheringState = 'complete'; this.iceConnectionState = 'checking'; this.connectionState = 'connecting'; }
    addTrack() {}
    createDataChannel() { this.dc = Object.assign(new EventTarget(), { readyState: 'connecting', close() {} }); return this.dc; }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
    async setLocalDescription(v) { this.localDescription = v; }
    async setRemoteDescription() {
      // Fires PC failed BEFORE setRemoteDescription resolves!
      this.connectionState = 'failed';
      this.dispatchEvent(new Event('connectionstatechange'));
      await new Promise((r) => setTimeout(r, 10));
    }
    close() { this.connectionState = 'closed'; }
  }
  let seq = 0;
  const scope = {
    connection_id: 'spark', connection_key: 'ck-1', instance_id: 'SPARK',
    instance_generation: '1', agent_id: 'lanlan', session_id: 'ses_1', context_generation: 1,
  };
  const transport = createBrowserLiveTransport({
    api: {
      start: async () => ({
        ok: true, call_id: 'call_early_fail', provider_session_id: 'hy_ef',
        sideband_ready: true, sdp_answer: 'v=0\r\n', binding: { ...scope, call_id: 'call_early_fail', call_epoch: 1 },
      }),
      control: async (_s, _c, action) => { controls.push(action); return { ok: true, applied: true }; },
      cancelStart: async () => ({ ok: true }),
      observe: async () => ({ ok: true, accepted: true }),
    },
    audioElement: { pause() {}, async play() {}, srcObject: null },
    env: {
      isSecureContext: true, location: { protocol: 'https:', host: 'tunnel.example.com' },
      crypto: { randomUUID: () => `uuid-${++seq}` }, RTCPeerConnection: EarlyFailPC,
      WebSocket: FakeWS, AudioContext: FakeAudioContext,
      navigator: { mediaDevices: { getUserMedia: () => Promise.resolve(stream) } },
    },
    entrypoint: 'translate', wsFallbackDelayMs: 500, iceTimeoutMs: 100, readyTimeoutMs: 500,
    onPhase: (p) => phases.push(p),
  });

  await transport.start(scope);
  assert.deepEqual(controls, [], 'PC failed during setRemoteDescription must not call control end');
  assert.equal(phases.includes('recovering'), false);
  assert.equal(phases.includes('active'), true);
  assert.equal(wsInstances.length, 1);
  await transport.end({ termination_initiator: 'user', termination_reason: 'user_hangup' });
});

test('iOS interrupted AudioContext that stays non-running rejects WS fallback cleanly', async () => {
  class Track extends EventTarget {
    constructor() { super(); this.enabled = true; this.stopped = false; this.readyState = 'live'; }
    stop() { this.stopped = true; this.enabled = false; this.readyState = 'ended'; }
  }
  const track = new Track();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const phases = [];
  const wsInstances = [];
  class FakeWS extends EventTarget {
    constructor(url) {
      super(); this.url = url; this.readyState = 0; this.closed = false; wsInstances.push(this);
      setTimeout(() => { if (!this.closed) { this.readyState = 1; this.dispatchEvent(new Event('open')); } }, 5);
    }
    close() { this.closed = true; this.readyState = 3; }
  }
  class InterruptedAudioContext {
    constructor() { this.sampleRate = 48000; this.state = 'interrupted'; this.destination = {}; }
    async resume() { /* stays interrupted on iOS */ }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
    close() {}
  }
  class SilentPC extends EventTarget {
    constructor() { super(); this.iceGatheringState = 'complete'; this.iceConnectionState = 'checking'; this.connectionState = 'connecting'; }
    addTrack() {}
    createDataChannel() { this.dc = Object.assign(new EventTarget(), { readyState: 'connecting', close() {} }); return this.dc; }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
    async setLocalDescription(v) { this.localDescription = v; }
    async setRemoteDescription() {}
    close() { this.connectionState = 'closed'; }
  }
  let seq = 0;
  const scope = {
    connection_id: 'spark', connection_key: 'ck-1', instance_id: 'SPARK',
    instance_generation: '1', agent_id: 'lanlan', session_id: 'ses_1', context_generation: 1,
  };
  const transport = createBrowserLiveTransport({
    api: {
      start: async () => ({
        ok: true, call_id: 'call_ios', provider_session_id: 'hy_ios',
        sideband_ready: true, sdp_answer: 'v=0\r\n', binding: { ...scope, call_id: 'call_ios', call_epoch: 1 },
      }),
      control: async () => ({ ok: true, applied: true }),
      cancelStart: async () => ({ ok: true }),
      observe: async () => ({ ok: true, accepted: true }),
    },
    audioElement: { pause() {}, async play() {}, srcObject: null },
    env: {
      isSecureContext: true, location: { protocol: 'https:', host: 'tunnel.example.com' },
      crypto: { randomUUID: () => `uuid-${++seq}` }, RTCPeerConnection: SilentPC,
      WebSocket: FakeWS, AudioContext: InterruptedAudioContext,
      navigator: { mediaDevices: { getUserMedia: () => Promise.resolve(stream) } },
    },
    entrypoint: 'translate', wsFallbackDelayMs: 15, iceTimeoutMs: 100, readyTimeoutMs: 500,
    onPhase: (p) => phases.push(p),
  });

  await assert.rejects(() => transport.start(scope), /live_recovery_required/);
  assert.equal(phases.includes('active'), false);
  assert.equal(wsInstances[0]?.closed, true);
});
