import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceRecorder } from './voiceRecorder.js';
import {
  makeVoiceDecision,
  makeVoiceForm,
  validateVoiceDecision,
  validateVoiceDelivery,
} from './voiceMessagePolicy.js';
import { chooseRecorderOptions } from '../../../shared/voiceFormatPolicy.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fixture(options = {}) {
  let clock = 0;
  let nextId = 0;
  let scope = { scopeKey: 'origin:connection:agent:session:0', agentId: 'agent-a', sessionId: 'session-a', connectionId: 'connection-a' };
  const tracks = [], recorders = [], sends = [], timers = new Map();
  class Recorder {
    static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
    constructor(stream, settings) { this.stream = stream; this.mimeType = settings.mimeType; this.state = 'inactive'; recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.stopRequested = true; }
    chunk(text) { this.ondataavailable?.({ data: new Blob([text], { type: this.mimeType }) }); }
    complete(tail = 'tail') { this.chunk(tail); this.onstop?.(); }
  }
  const newStream = () => {
    const track = { stopped: 0, listeners: new Map(), stop() { this.stopped++; }, addEventListener(name, fn) { this.listeners.set(name, fn); }, removeEventListener(name) { this.listeners.delete(name); } };
    tracks.push(track); return { getTracks: () => [track] };
  };
  const machine = createVoiceRecorder({ Recorder, getUserMedia: options.getUserMedia || (async () => newStream()),
    prepare: options.prepare || (async (target) => ({ ...target, connectionKey: 'binding-a' })),
    send: options.send || (async (recording) => { sends.push(recording); }),
    currentScope: () => scope, now: () => clock,
    makeId: () => `recording-${++nextId}`,
    interval: (fn) => { const id = Symbol(); timers.set(id, fn); return id; },
    clearTimer: (id) => timers.delete(id), ...options,
  });
  return { machine, tracks, recorders, sends, timers, newStream, advance: (ms) => { clock += ms; for (const fn of timers.values()) fn(); },
    setScope: (value) => { scope = { ...scope, ...value }; machine.scopeChanged(); },
    start: async () => { await machine.begin({ pointerId: 2, clientX: 200 }); assert.equal(machine.getState().phase, 'recording'); },
  };
}

test('first press starts recording and release sends after the final tail chunk', async () => {
  const f = fixture();
  await f.start();
  f.recorders[0].chunk('head'); f.advance(900);
  f.machine.release(2);
  assert.equal(f.machine.getState().phase, 'stopping'); assert.equal(f.sends.length, 0);
  f.recorders[0].complete('TAIL'); await tick();
  assert.equal(f.sends.length, 1); assert.equal(await f.sends[0].blob.text(), 'headTAIL');
  assert.equal(f.sends[0].durationMs, 900); assert.equal(f.tracks[0].stopped, 1);
  assert.equal(f.timers.size, 0); assert.equal(f.machine.getState().notice, 'sent');
});

test('a released, cancelled, switched or disposed permission prompt closes late tracks without starting recording', async () => {
  for (const leave of ['release', 'cancel', 'scope', 'dispose']) {
    const permission = deferred(); const f = fixture({ getUserMedia: () => permission.promise });
    const pending = f.machine.begin({ pointerId: 1 });
    await tick(); // Preparation finished; the real permission request is now pending.
    if (leave === 'release') f.machine.release(1);
    if (leave === 'cancel') f.machine.cancel();
    if (leave === 'scope') f.setScope({ scopeKey: 'other-conversation' });
    if (leave === 'dispose') f.machine.dispose();
    permission.resolve(f.newStream()); await pending;
    assert.equal(f.tracks[0].stopped, 1, leave); assert.equal(f.recorders.length, 0, leave); assert.equal(f.sends.length, 0, leave);
  }
});

test('a cancelled menu recording never starts when microphone permission arrives late', async () => {
  const permission = deferred();
  const f = fixture({ getUserMedia: () => permission.promise });
  const pending = f.machine.begin({ keyboard: true });
  await tick();
  f.machine.cancel();
  permission.resolve(f.newStream());
  await pending;
  assert.equal(f.tracks[0].stopped, 1);
  assert.equal(f.recorders.length, 0);
  assert.equal(f.sends.length, 0);
});

test('unsupported voice releases the capture it had to request and never records', async () => {
  const permission = deferred();
  let permissions = 0;
  const f = fixture({ getUserMedia: () => { permissions++; return permission.promise; },
    prepare: async () => { throw Object.assign(Error('unsupported'), { code: 'voice_not_supported' }); } });
  await f.machine.begin({ pointerId: 1 });
  assert.equal(permissions, 1, 'the capture request cannot be deferred past the press');
  assert.equal(f.machine.getState().phase, 'idle');
  assert.equal(f.machine.getState().notice, 'voice_not_supported');
  permission.resolve(f.newStream()); await tick();
  assert.equal(f.tracks[0].stopped, 1, 'a device granted after the refusal is released again');
  assert.equal(f.recorders.length, 0); assert.equal(f.sends.length, 0);
});

test('F26 a conversation already known to refuse voice never asks for the microphone', async () => {
  let asked = 0;
  const reports = [];
  const f = fixture({
    capability: () => ({ scopeKey: 'origin:connection:agent:session:0', supported: false, notice: 'voice_not_supported' }),
    onCapability: (value) => reports.push(value),
    getUserMedia: async () => { asked += 1; return f.newStream(); },
  });
  await f.machine.begin({ pointerId: 1 });
  assert.equal(asked, 0, 'a capability already known to be false must not open the device');
  assert.equal(f.machine.getState().phase, 'idle');
  assert.equal(f.machine.getState().notice, 'voice_not_supported', 'the authoritative reason is kept');
  assert.deepEqual(reports, [], 'a refused start changes nothing about the known capability');
});

test('a recovered conversation clears the refusal it left on screen, and nothing else', async () => {
  const f = fixture({
    capability: () => ({ scopeKey: 'origin:connection:agent:session:0', supported: false, notice: 'voice_not_supported' }),
  });
  await f.machine.begin({ pointerId: 1 });
  assert.equal(f.machine.getState().notice, 'voice_not_supported');
  f.machine.capabilityRestored();
  assert.equal(f.machine.getState().notice, '',
    'a capability that is available again must not keep saying it is not');
  assert.equal(f.machine.getState().phase, 'idle');
  // Every other notice belongs to the attempt that produced it.
  const g = fixture();
  await g.start();
  g.machine.cancel();
  assert.equal(g.machine.getState().notice, 'cancelled');
  g.machine.capabilityRestored();
  assert.equal(g.machine.getState().notice, 'cancelled');
});

test('an authoritative unsupported answer outranks a browser refusal in the same attempt', async () => {
  const reports = [];
  const f = fixture({
    getUserMedia: async () => { throw Object.assign(new Error('the request is not allowed'), { name: 'NotAllowedError', code: 0 }); },
    prepare: async () => { throw Object.assign(Error('unsupported'), { code: 'voice_not_supported' }); },
    onCapability: (value) => reports.push(value),
  });
  await f.machine.begin({ pointerId: 1 });
  assert.equal(f.machine.getState().phase, 'idle');
  assert.equal(f.machine.getState().notice, 'voice_not_supported',
    'a browser refusal must not hide the remote answer the user can act on');
  assert.deepEqual(reports, [{ scopeKey: 'origin:connection:agent:session:0', supported: false, notice: 'voice_not_supported' }],
    'the answer is published so both entries can stop offering voice');
});

test('a successful preparation republishes the capability as supported', async () => {
  const reports = [];
  const f = fixture({ onCapability: (value) => reports.push(value) });
  await f.start();
  assert.deepEqual(reports.at(-1), { scopeKey: 'origin:connection:agent:session:0', supported: true, notice: '' });
  f.machine.discard();
});

test('an upload rejected as unsupported stops the entries the same way the preflight does', async () => {
  const reports = [];
  const f = fixture({
    onCapability: (value) => reports.push(value),
    send: async () => { throw Object.assign(Error('unsupported'), { code: 'voice_not_supported' }); },
  });
  await f.start();
  f.advance(700);
  f.machine.release(2);
  f.recorders[0].complete();
  await tick();
  assert.equal(f.machine.getState().notice, 'voice_not_supported');
  assert.deepEqual(reports.at(-1), { scopeKey: 'origin:connection:agent:session:0', supported: false, notice: 'voice_not_supported' });
});

test('left slide, Esc/cancel and scope change discard chunks, stop devices and never upload', async () => {
  for (const leave of ['slide', 'cancel', 'scope']) {
    const f = fixture(); await f.start(); f.advance(600); f.recorders[0].chunk('body');
    if (leave === 'slide') { f.machine.move(2, 110); assert.equal(f.machine.getState().cancelArmed, true); f.machine.release(2); }
    if (leave === 'cancel') f.machine.cancel();
    if (leave === 'scope') f.setScope({ scopeKey: 'other-session' });
    assert.equal(f.tracks[0].stopped, 1, `${leave} releases tracks immediately`);
    assert.equal(f.machine.getState().phase, 'idle', `${leave} clears active recording`);
    f.recorders[0].complete(); await tick();
    assert.equal(f.sends.length, 0, leave); assert.equal(f.tracks[0].stopped, 1, leave); assert.equal(f.timers.size, 0, leave);
  }
});

test('F26 a slow remote preparation never delays the microphone prompt', async () => {
  let asked = 0;
  let release;
  const f = fixture({
    getUserMedia: async () => { asked += 1; return f.newStream(); },
    prepare: (target) => new Promise(resolve => { release = () => resolve({ ...target, connectionKey: 'b' }); }),
  });
  const pending = f.machine.begin({ keyboard: true });
  assert.equal(asked, 1, 'the prompt starts in the press itself, not after preparation');
  assert.equal(f.machine.getState().phase, 'permission_pending');
  release(); await pending;
  assert.equal(f.machine.getState().phase, 'recording');
  f.machine.discard();
});

test('the capture request stays inside the press because WebKit rejects a deferred one', async () => {
  // WebKit only honours the activation window of the current task: a request
  // issued after a network round trip is refused with NotAllowedError even when
  // the site is allowed to record. The permission prompt must therefore be
  // opened by the same task that dispatched the press.
  let inActivation = false;
  const f = fixture({
    getUserMedia: async () => {
      assert.equal(inActivation, true, 'getUserMedia must run inside the press task');
      return f.newStream();
    },
    prepare: async (target) => { await new Promise(resolve => setTimeout(resolve, 30)); return { ...target, connectionKey: 'b' }; },
  });
  inActivation = true;
  const pending = f.machine.begin({ pointerId: 2, clientX: 200 });
  setTimeout(() => { inActivation = false; }, 0);
  await pending;
  assert.equal(inActivation, false, 'the press task has ended');
  assert.equal(f.machine.getState().phase, 'recording');
  assert.equal(f.recorders.length, 1);
});

test('a refusal the browser calls NotAllowedError is not reported as a user denial on its own', async () => {
  const blocked = fixture({ getUserMedia: async () => { throw Object.assign(Error('no activation'), { name: 'NotAllowedError', code: 0 }); },
    permissionState: async () => 'unknown' });
  await blocked.machine.begin({ pointerId: 1 });
  assert.equal(blocked.machine.getState().notice, 'microphone_blocked');

  const denied = fixture({ getUserMedia: async () => { throw Object.assign(Error('denied'), { name: 'NotAllowedError' }); },
    permissionState: async () => 'denied' });
  await denied.machine.begin({ pointerId: 1 });
  assert.equal(denied.machine.getState().notice, 'permission_denied');
});

test('a capture failure names the device problem instead of a permission denial', async () => {
  const cases = [['NotReadableError', 'microphone_unavailable'], ['NotFoundError', 'microphone_missing'],
    ['NotSupportedError', 'no_verified_audio_format'], ['OverconstrainedError', 'microphone_unavailable']];
  for (const [name, notice] of cases) {
    const f = fixture({ getUserMedia: async () => {
      // A DOMException-style numeric code must never become the notice.
      throw Object.assign(new Error(name), { name, code: 9 });
    } });
    await f.machine.begin({ pointerId: 1 });
    assert.equal(f.machine.getState().notice, notice, name);
  }
});

test('F24/F25 interruption keeps captured audio while an explicit cancel discards it', async () => {
  const interrupted = fixture(); await interrupted.start();
  interrupted.recorders[0].chunk('speech'); interrupted.advance(600);
  interrupted.machine.interrupt('interrupted');
  interrupted.recorders[0].complete(); await tick();
  const state = interrupted.machine.getState();
  assert.equal(state.phase, 'retained');
  assert.equal(await state.recording.blob.text(), 'speechtail');
  assert.equal(interrupted.sends.length, 0);
  assert.equal(interrupted.tracks[0].stopped, 1);
  interrupted.machine.retry(); await tick();
  assert.equal(interrupted.sends.length, 1, 'interrupted audio can still be sent');

  const cancelled = fixture(); await cancelled.start();
  cancelled.recorders[0].chunk('speech');
  cancelled.machine.cancel();
  assert.equal(cancelled.machine.getState().phase, 'idle');
  assert.equal(cancelled.machine.getState().recording, null);
  assert.equal(cancelled.tracks[0].stopped, 1);
});

test('short press sends no empty task; keyboard toggle can explicitly finish a recording', async () => {
  const f = fixture(); await f.start(); f.advance(100); f.machine.release(2); f.recorders[0].complete();
  assert.equal(f.sends.length, 0); assert.equal(f.machine.getState().notice, 'too_short');
  f.machine.keyboardToggle(); await tick(); f.advance(700); f.machine.keyboardToggle(); f.recorders[1].complete(); await tick();
  assert.equal(f.sends.length, 1);
});

test('device interruption and duration limit retain audio and require explicit send', async () => {
  for (const reason of ['device', 'duration']) {
    const f = fixture(); await f.start(); f.recorders[0].chunk('body'); f.advance(600);
    if (reason === 'device') f.tracks[0].listeners.get('ended')();
    else {
      f.advance(3_600_000);
      assert.equal(f.machine.getState().phase, 'recording');
      f.advance(3_599_400);
      assert.equal(f.machine.getState().phase, 'stopping');
    }
    f.recorders[0].complete(); await tick();
    assert.equal(f.sends.length, 0); assert.equal(f.machine.getState().phase, 'retained');
    assert.equal(await f.machine.getState().recording.blob.text(), 'bodytail');
    f.machine.retry(); await tick(); assert.equal(f.sends.length, 1);
    assert.match(f.sends[0].originatedAt, /^\d{4}-\d{2}-\d{2}T/);
  }
});

test('a failed upload keeps its Blob/key, never auto retries and cannot mutate a different conversation', async () => {
  const uploads = []; const pending = deferred();
  const f = fixture({ send: (recording) => { uploads.push(recording); return pending.promise; } });
  await f.start(); f.advance(900); f.machine.release(2); f.recorders[0].complete();
  assert.equal(uploads.length, 1); f.machine.retry(); assert.equal(uploads.length, 1);
  pending.reject(Object.assign(Error('lost response'), { uncertain: true })); await tick();
  assert.equal(f.machine.getState().phase, 'failed'); assert.equal(f.machine.getState().uncertain, true);
  f.machine.retry(); await tick(); assert.equal(uploads.length, 2);
  assert.equal(uploads[0].blob, uploads[1].blob); assert.equal(uploads[0].idempotencyKey, uploads[1].idempotencyKey);
  assert.equal(uploads[0].originatedAt, uploads[1].originatedAt);
  f.setScope({ scopeKey: 'connection-b' }); assert.equal(f.machine.getState().recording, null); f.machine.retry(); assert.equal(uploads.length, 2);
});

test('Controller rejection before a network write is known unaccepted, not an ambiguous delivery', async () => {
  const f = fixture({ send: async () => { throw Object.assign(Error('voice_scope_changed'), { accepted: false }); } });
  await f.start(); f.advance(900); f.machine.release(2); f.recorders[0].complete(); await tick();
  assert.equal(f.machine.getState().phase, 'failed');
  assert.equal(f.machine.getState().uncertain, false);
});

test('Safe Voice holds the transcript until confirm, and keeping it stays silent', async () => {
  for (const decision of ['confirm', 'keep', 'discard']) {
    const sends = [];
    const f = fixture({ send: async (recording) => {
      sends.push(recording);
      if (!recording.voiceDecision) return { ok: true, accepted: false, confirmation_required: true,
        voice_confirmation: { version: 1, state: 'pending_confirmation', pending_id: `voice-${decision}`,
          transcript: 'review me', session_id: 'session-a', context_generation: 1,
          expires_at: '2026-09-13T14:00:00Z' } };
      return recording.voiceDecision === 'confirm'
        ? { ok: true, accepted: true, state: 'confirmed', request_id: 'request-confirmed' }
        : { ok: true, accepted: false, state: 'discarded' };
    } });
    await f.start(); f.advance(900); f.machine.release(2);
    f.recorders[0].complete(); await tick();
    assert.equal(f.machine.getState().phase, 'confirmation');
    assert.equal(f.machine.getState().confirmation.transcript, 'review me');
    assert.equal(sends.length, 1, 'transcription alone does not submit a request');
    if (decision === 'confirm') f.machine.confirm();
    else if (decision === 'keep') f.machine.keep();
    else f.machine.discard();
    await tick();
    assert.equal(sends.length, 2);
    assert.equal(sends[1].voiceDecision, decision);
    assert.equal(f.machine.getState().notice,
      decision === 'confirm' ? 'sent' : decision === 'keep' ? '' : 'confirmation_discarded');
  }
});

test('conversation change clears a pending Safe Voice preview without confirming it', async () => {
  const sends = [];
  const f = fixture({ send: async (recording) => {
    sends.push(recording);
    return { ok: true, accepted: false, confirmation_required: true,
      voice_confirmation: { version: 1, state: 'pending_confirmation', pending_id: 'voice-scope',
        transcript: 'never send me', session_id: 'session-a', context_generation: 1,
        expires_at: '2026-09-13T14:00:00Z' } };
  } });
  await f.start(); f.advance(900); f.machine.release(2);
  f.recorders[0].complete(); await tick();
  f.setScope({ scopeKey: 'other-session' });
  assert.equal(f.machine.getState().phase, 'idle');
  assert.equal(sends.length, 1);
});

test('a busy composer blocks retry without discarding an otherwise valid retained recording', async () => {
  let enabled = true;
  const f = fixture({ enabled: () => enabled, send: async () => { throw Object.assign(Error('unavailable'), { accepted: false }); } });
  await f.start(); f.advance(900); f.machine.release(2); f.recorders[0].complete(); await tick();
  const retained = f.machine.getState().recording;
  enabled = false; f.machine.retry(); await tick();
  assert.equal(f.machine.getState().recording, retained);
  assert.equal(f.machine.getState().phase, 'failed');
});

test('oversized recording is stopped and cannot be uploaded; MIME choice uses verified browser intersection', async () => {
  const f = fixture({ limits: { minDurationMs: 300, maxDurationMs: 120000, maxBytes: 4, cancelDistancePx: 80 } });
  await f.start(); f.advance(700); f.recorders[0].chunk('oversized'); f.recorders[0].complete();
  assert.equal(f.machine.getState().notice, 'too_large'); assert.equal(f.sends.length, 0);
  assert.equal(chooseRecorderOptions({ isTypeSupported: (mime) => mime === 'audio/mp4' }).mimeType, 'audio/mp4');
  assert.throws(() => chooseRecorderOptions({ isTypeSupported: () => false }), /no_verified/);
});

test('F63 final blob above the byte policy is retained, never silently discarded', async () => {
  const f = fixture({ limits: { minDurationMs: 300, maxDurationMs: 120000, maxBytes: 4, cancelDistancePx: 80 } });
  await f.start(); f.advance(700);
  f.recorders[0].chunk('ab');
  f.machine.release(2);
  f.recorders[0].complete('cde');
  await tick();
  const state = f.machine.getState();
  assert.equal(state.notice, 'too_large');
  assert.equal(state.phase, 'retained');
  assert.equal(await state.recording.blob.text(), 'abcde');
  assert.equal(f.sends.length, 0);
  f.machine.retry();
  await tick();
  assert.equal(f.sends.length, 0, 'an over-limit recording cannot be retried into an upload');
  assert.equal(f.tracks[0].stopped, 1);
});

test('voice form preserves semantic kind, real encoding, session, connection and stable key', async () => {
  const form = makeVoiceForm({ agentId: 'a', sessionId: 'session-a', connectionId: 'hashi', connectionKey: 'binding', idempotencyKey: 'recording-a', originatedAt:'2026-10-16T00:00:00.000Z', sourceMessageId:'recording-a', blob: new Blob(['real-bytes'], { type: 'audio/mp4' }) });
  assert.equal(form.get('media_type'), 'voice'); assert.equal(form.get('session_id'), 'session-a'); assert.equal(form.get('connection_key'), 'binding');
  assert.equal(form.get('idempotency_key'), 'recording-a'); assert.equal(form.get('files').name, 'voice.m4a'); assert.equal(form.get('files').type, 'audio/mp4');
  assert.equal(form.get('originated_at'), '2026-10-16T00:00:00.000Z'); assert.equal(form.get('source_message_id'), 'recording-a');
});

test('HTML success, malformed JSON, missing request identity and ambiguous failure are never successful voice delivery', async () => {
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  for (const response of [new Response('<html>login</html>'), new Response('{', { headers: { 'content-type': 'application/json' } }), json({ ok: true }), json({ ok: false }, 502)]) {
    await assert.rejects(validateVoiceDelivery(response), (error) => error.uncertain === true);
  }
  await assert.rejects(validateVoiceDelivery(json({ ok: false, accepted: false, error_code: 'voice_safe_confirmation_required' }, 409)), (error) => error.uncertain === false);
  assert.equal((await validateVoiceDelivery(json({ ok: true, request_id: 'req-a' }))).request_id, 'req-a');
  const pending = { ok: true, accepted: false, confirmation_required: true,
    voice_confirmation: { version: 1, state: 'pending_confirmation', pending_id: 'voice-a',
      transcript: 'review', session_id: 'session-a', context_generation: 1,
      expires_at: '2026-09-13T14:00:00Z' } };
  assert.equal((await validateVoiceDelivery(json(pending))).voice_confirmation.transcript, 'review');
  const canonicalPending = { ...pending, voice_confirmation: { ...pending.voice_confirmation } };
  delete canonicalPending.voice_confirmation.expires_at;
  assert.equal((await validateVoiceDelivery(json(canonicalPending))).voice_confirmation.transcript, 'review');
  const delayedVoice = { ok:true, accepted:false, confirmation_required:false,
    state:'expired', session_id:'session-a', confirmation:{
      confirmation_id:'ingress-voice-a', state:'expired' } };
  assert.equal((await validateVoiceDelivery(json(delayedVoice))).state, 'expired');
  assert.equal((await validateVoiceDecision(json({ ok: true, accepted: true, state: 'confirmed',
    request_id: 'request-confirmed' }), 'confirm')).request_id, 'request-confirmed');
  assert.equal((await validateVoiceDecision(json({ ok: true, accepted: false,
    state: 'discarded' }), 'discard')).state, 'discarded');
  assert.deepEqual(makeVoiceDecision({ agentId: 'a', sessionId: 'session-a',
    contextGeneration: 1, connectionId: 'hashi', connectionKey: 'binding',
    voiceConfirmation: { pending_id: 'voice-a' }, voiceDecision: 'confirm' }), {
    agentId: 'a', session_id: 'session-a', session_context_generation: 1,
    connection_id: 'hashi', connection_key: 'binding', pending_id: 'voice-a', decision: 'confirm',
  });
});

test('Hub stops at ten minutes and retains the last audio without sending; standalone continues', async () => {
  for (const hubManaged of [true, false]) {
    const f = fixture({ hubManaged });
    await f.start(); f.advance(599900);
    assert.equal(f.machine.getState().phase, 'recording');
    f.advance(100);
    assert.equal(f.machine.getState().phase, hubManaged ? 'stopping' : 'recording');
    if (hubManaged) {
      f.recorders[0].complete('last'); await tick();
      assert.equal(await f.machine.getState().recording.blob.text(), 'last');
      assert.equal(f.sends.length, 0);
    }
    f.machine.dispose();
  }
});
