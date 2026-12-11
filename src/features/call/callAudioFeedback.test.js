import assert from 'node:assert/strict';
import test from 'node:test';
import { createCallAudioFeedback } from './callAudioFeedback.js';
import { createCallController } from './callController.js';
import {
  beginExclusiveAudio,
  holdMixableAudioSession,
  readAudioSessionType,
  resetAudioSessionForTests,
} from '../ui-experience/audioSessionPolicy.js';

function callFeedback({ beginExclusive } = {}) {
  const counts = { acquired: 0, released: 0 };
  const feedback = createCallAudioFeedback({
    reserve: async () => ({ started: true, stop() {} }),
    startCue: async () => ({ started: true, stop() {} }),
    startLoop: async () => () => {},
    beginExclusive: beginExclusive || (() => {
      counts.acquired += 1;
      return () => { counts.released += 1; };
    }),
  });
  return { feedback, counts };
}

// A real controller over a stripped media adapter: the point is that the audio
// hold is driven by the same publish/terminate code paths production uses.
function controller({ feedback }) {
  return createCallController({
    api: async body => {
      if (body.operation === 'context') {
        return { connection_key: 'ck-1', generation: 1, revision: 1, camera_available: false };
      }
      const phase = body.operation === 'end' ? 'ended' : 'active';
      return { phase, call_id: 'call-1', rows: [], turn: {}, duration_seconds: phase === 'ended' ? 1 : 0 };
    },
    media: {
      prepare() {},
      close() {},
      stopMic() {},
      stopPlayback() {},
      stopBargeIn() {},
      confirmInput() {},
      prime: () => ({ camera: null }),
      async listen(_onInput, ready) { await ready(); },
    },
    feedback,
    onChange() {},
    onDuration() {},
  });
}

test('a call owns the audio session from prepare until close', () => {
  const { feedback, counts } = callFeedback();
  feedback.prepare();
  assert.equal(counts.acquired, 1);

  feedback.stopConnecting();
  feedback.connected();
  feedback.ended();
  feedback.yieldOutput();
  assert.equal(counts.acquired, 1, 'mid-call work must not drop the call hold');
  assert.equal(counts.released, 0, 'a cue may never turn call audio mixable');

  feedback.close();
  assert.equal(counts.released, 1);
  feedback.close();
  assert.equal(counts.released, 1, 'close is idempotent');
});

test('re-preparing a call reuses its existing hold', () => {
  const { feedback, counts } = callFeedback();
  feedback.prepare();
  feedback.prepare();
  assert.equal(counts.acquired, 1);
  feedback.close();
  assert.equal(counts.released, 1);
});

test('opening and dismissing the call panel hands the audio session back', t => {
  const { feedback, counts } = callFeedback();
  const call = controller({ feedback });
  t.after(() => call.dispose());
  call.prepare();
  assert.equal(counts.acquired, 1);
  call.hide();
  assert.equal(counts.released, 1, 'a panel that never started a call must not keep the output');
});

test('a startup that fails to read its context releases the call hold', async t => {
  const { feedback, counts } = callFeedback();
  const call = createCallController({
    api: async () => { throw new Error('call_session_required'); },
    media: { prepare() {}, close() {}, stopMic() {}, stopPlayback() {}, prime: () => null, async listen() {} },
    feedback,
    onChange() {},
  });
  t.after(() => call.dispose());
  call.prepare();
  await call.open({ agent_id: 'agent-1' }, { id: 'agent-1' }, true);
  assert.ok(counts.acquired >= 1);
  assert.equal(counts.acquired, counts.released, 'a failed startup may not leave the session exclusive');
});

test('hanging up a connected call releases the hold so the next blip can mix again', async t => {
  const { feedback, counts } = callFeedback();
  const call = controller({ feedback });
  t.after(() => call.dispose());
  call.prepare();
  await call.open({ agent_id: 'agent-1' }, { id: 'agent-1' }, true);
  const started = await call.start(false);
  assert.equal(started, true);
  assert.equal(call.state.active, true);
  assert.equal(counts.acquired - counts.released, 1, 'an active call keeps exactly one output hold');

  await call.end('user_hangup');
  assert.equal(call.state.active, false);
  assert.equal(counts.acquired, counts.released, 'a finished call must hand the audio session back');
});

test('after a call ends a plain feedback cue can become mixable again', async t => {
  resetAudioSessionForTests();
  const navigatorRef = { audioSession: { type: 'auto' } };
  const { feedback } = callFeedback({ beginExclusive: () => beginExclusiveAudio(navigatorRef) });
  const call = controller({ feedback });
  t.after(() => { call.dispose(); resetAudioSessionForTests(); });

  call.prepare();
  const blocked = holdMixableAudioSession(navigatorRef);
  assert.equal(readAudioSessionType(navigatorRef), 'auto', 'call setup owns the session');
  assert.equal(blocked, null);

  await call.end('startup_cancelled');
  const released = holdMixableAudioSession(navigatorRef);
  assert.equal(readAudioSessionType(navigatorRef), 'ambient',
    'once the call is over optional feedback must be allowed to mix again');
  released();
});
