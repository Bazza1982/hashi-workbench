import assert from 'node:assert/strict';
import test from 'node:test';
import {
  playAudioFeedback,
  resetAudioFeedbackForTests,
  startAudioFeedbackCue,
  unlockAudioFeedback,
} from './audioFeedback.js';
import { beginExclusiveAudio, readAudioSessionType } from './audioSessionPolicy.js';

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

class FakeAudio {
  static instances = [];

  constructor() {
    this.played = 0;
    this.attributes = {};
    this.src = '';
    this.currentTime = 0;
    FakeAudio.instances.push(this);
  }

  setAttribute(name, value) { this.attributes[name] = value; }

  removeAttribute() {}

  load() {}

  play() { this.played += 1; return Promise.resolve(); }

  pause() {}
}

function fakeTimers() {
  let sequence = 0;
  const pending = new Map();
  return {
    setTimeoutFn: (fn, delay) => {
      sequence += 1;
      pending.set(sequence, { fn, delay });
      return sequence;
    },
    clearTimeoutFn: (id) => { pending.delete(id); },
    pending: () => pending.size,
    async run() {
      const due = [...pending.values()];
      pending.clear();
      for (const entry of due) await entry.fn();
    },
  };
}

function audioContextFactory(log) {
  return () => {
    log.push('construct');
    return {
      state: 'suspended',
      currentTime: 0,
      destination: {},
      async resume() { this.state = 'running'; log.push('resume'); },
      async suspend() { this.state = 'suspended'; log.push('suspend'); },
      createOscillator() {
        return {
          frequency: { setValueAtTime() {} },
          connect() {},
          disconnect() {},
          start() {},
          stop() {
            const ended = this.onended;
            this.onended = null;
            ended?.();
          },
          addEventListener(type, handler) { if (type === 'ended') this.onended = handler; },
        };
      },
      createGain() {
        return {
          connect() {},
          disconnect() {},
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        };
      },
    };
  };
}

function audioSessionType(session) {
  return readAudioSessionType({ audioSession: session });
}

test.beforeEach(() => {
  FakeAudio.instances = [];
  resetAudioFeedbackForTests();
});

test('a phone with the Audio Session API keeps the cue mixable until the context goes idle', async () => {
  const session = { type: 'auto' };
  const navigatorRef = { userAgent: IPHONE_UA, platform: 'iPhone', maxTouchPoints: 5, audioSession: session };
  const timers = fakeTimers();
  const log = [];
  const playback = await startAudioFeedbackCue('send', {
    force: true, navigatorRef, contextFactory: audioContextFactory(log),
    setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn,
  });
  assert.equal(playback.started, true);
  assert.deepEqual(log, ['construct', 'resume']);
  assert.equal(audioSessionType(session), 'ambient');

  playback.stop();
  assert.equal(audioSessionType(session), 'ambient', 'the session stays mixable while the context is still running');
  await timers.run();
  assert.equal(audioSessionType(session), 'auto');
  assert.ok(log.includes('suspend'));
});

test('a phone without the Audio Session API plays through one media element and never builds a context', async () => {
  const navigatorRef = { userAgent: ANDROID_UA, platform: 'Linux armv8l', maxTouchPoints: 5 };
  const log = [];
  const playback = await startAudioFeedbackCue('send', {
    force: true, navigatorRef, AudioCtor: FakeAudio, contextFactory: audioContextFactory(log),
  });
  assert.equal(playback.started, true);
  assert.deepEqual(log, []);
  assert.equal(FakeAudio.instances.length, 1);
  assert.equal(FakeAudio.instances[0].played, 1);
});

test('call cues keep the established Web Audio path on phones', async () => {
  const navigatorRef = { userAgent: ANDROID_UA, platform: 'Linux armv8l', maxTouchPoints: 5 };
  const timers = fakeTimers();
  const log = [];
  const playback = await startAudioFeedbackCue('callConnected', {
    force: true, navigatorRef, AudioCtor: FakeAudio, contextFactory: audioContextFactory(log),
    setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn,
  });
  assert.equal(playback.started, true);
  assert.equal(FakeAudio.instances.length, 0);
  assert.deepEqual(log, ['construct', 'resume']);
  playback.stop();
});

test('desktop playback does not touch the audio session even when the API exists', async () => {
  const session = { type: 'auto' };
  const navigatorRef = { userAgent: DESKTOP_UA, platform: 'Win32', maxTouchPoints: 0, audioSession: session };
  const timers = fakeTimers();
  const playback = await startAudioFeedbackCue('complete', {
    force: true, navigatorRef, contextFactory: audioContextFactory([]),
    setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn,
  });
  assert.equal(playback.started, true);
  assert.equal(audioSessionType(session), 'auto');
  playback.stop();
  await timers.run();
  assert.equal(audioSessionType(session), 'auto');
});

test('switching feedback sounds off creates no context and primes no media element', async () => {
  const navigatorRef = { userAgent: ANDROID_UA, platform: 'Linux armv8l', maxTouchPoints: 5 };
  const result = await unlockAudioFeedback({
    mixable: true,
    navigatorRef,
    AudioCtor: FakeAudio,
    contextFactory: () => { throw new Error('no context expected while sounds are off'); },
  });
  assert.equal(result, null);
  assert.equal(FakeAudio.instances.length, 0);
});

test('a live call keeps the session exclusive while a cue sounds', async () => {
  const session = { type: 'auto' };
  const navigatorRef = { userAgent: IPHONE_UA, platform: 'iPhone', maxTouchPoints: 5, audioSession: session };
  const timers = fakeTimers();
  const releaseCall = beginExclusiveAudio(navigatorRef);
  const playback = await startAudioFeedbackCue('send', {
    force: true, navigatorRef, contextFactory: audioContextFactory([]),
    setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn,
  });
  assert.equal(playback.started, true);
  assert.equal(audioSessionType(session), 'auto');
  playback.stop();
  await timers.run();
  assert.equal(audioSessionType(session), 'auto');
  releaseCall();
});

test('the first cue after hangup can mix without waiting for the idle timer', async () => {
  const session = { type: 'auto' };
  const navigatorRef = { userAgent: IPHONE_UA, audioSession: session };
  const timers = fakeTimers();
  const options = {
    force: true, navigatorRef, contextFactory: audioContextFactory([]),
    setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn,
  };
  const releaseCall = beginExclusiveAudio(navigatorRef);
  const inCall = await startAudioFeedbackCue('complete', options);
  assert.equal(inCall.started, true);
  assert.equal(session.type, 'auto');
  inCall.stop();
  releaseCall();

  const afterHangup = await startAudioFeedbackCue('send', options);
  assert.equal(afterHangup.started, true);
  assert.equal(session.type, 'ambient', 'the next cue must retry the mixable session request');
  afterHangup.stop();
  await timers.run();
  assert.equal(session.type, 'auto');
});

async function withSoundPreference(sound, run) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map([['hashi-workbench-experience-v1', JSON.stringify({ sound })]]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: key => store.get(key) ?? null, setItem() {}, removeItem() {} },
  });
  try {
    return await run();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
}

test('normal send and failure cues stay silent on Android while feedback sounds are off', async () => {
  const navigatorRef = { userAgent: ANDROID_UA, platform: 'Linux armv8l', maxTouchPoints: 5 };
  const log = [];
  assert.equal(await playAudioFeedback('send', {
    navigatorRef, AudioCtor: FakeAudio, contextFactory: audioContextFactory(log),
  }), false);
  assert.equal(await playAudioFeedback('failed', {
    navigatorRef, AudioCtor: FakeAudio, contextFactory: audioContextFactory(log),
  }), false);
  assert.deepEqual(log, []);
  assert.equal(FakeAudio.instances.length, 0, 'the media-element path may not bypass the sound preference');
});

test('a phone with the Audio Session API also stays silent for a cue while sounds are off', async () => {
  const session = { type: 'auto' };
  const navigatorRef = { userAgent: IPHONE_UA, platform: 'iPhone', maxTouchPoints: 5, audioSession: session };
  const log = [];
  const started = await playAudioFeedback('complete', { navigatorRef, contextFactory: audioContextFactory(log) });
  assert.equal(started, false);
  assert.deepEqual(log, [], 'no context may be built for a muted cue');
  assert.equal(audioSessionType(session), 'auto');
});

test('explicit previews and call tones still sound while feedback sounds are off', async () => {
  const navigatorRef = { userAgent: ANDROID_UA, platform: 'Linux armv8l', maxTouchPoints: 5 };
  assert.equal(await playAudioFeedback('complete', { force: true, navigatorRef, AudioCtor: FakeAudio }), true);
  assert.equal(await playAudioFeedback('callConnected', {
    force: true, navigatorRef, contextFactory: audioContextFactory([]),
  }), true);
  assert.equal(FakeAudio.instances.length, 1);
});

test('cues play again once the sound preference is on', async () => {
  await withSoundPreference(true, async () => {
    const navigatorRef = { userAgent: ANDROID_UA, platform: 'Linux armv8l', maxTouchPoints: 5 };
    assert.equal(await playAudioFeedback('send', { navigatorRef, AudioCtor: FakeAudio }), true);
    assert.equal(FakeAudio.instances.length, 1);
  });
});

test('playAudioFeedback reports whether a cue actually started', async () => {
  const started = await playAudioFeedback('restored', {
    force: true,
    navigatorRef: { userAgent: DESKTOP_UA, platform: 'Win32' },
    contextFactory: audioContextFactory([]),
    setTimeoutFn: () => 1,
    clearTimeoutFn: () => {},
  });
  assert.equal(started, true);
  assert.equal(await playAudioFeedback('missing-cue', { force: true }), false);
});
