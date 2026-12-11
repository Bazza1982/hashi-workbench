import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cuePcmSamples,
  cueWavBytes,
  cueWavDataUrl,
  createMediaCuePlayer,
  resetMediaCuePlaybackForTests,
  silentCueDataUrl,
} from './mediaCuePlayback.js';

const SEND_CUE = Object.freeze([{ frequency: 720, offset: 0, duration: 0.055, gain: 0.035 }]);

class FakeAudio {
  static instances = [];

  static blockPlay = false;

  constructor() {
    this.played = 0;
    this.paused = 0;
    this.loads = 0;
    this.attributes = {};
    this.src = '';
    this.currentTime = 0;
    FakeAudio.instances.push(this);
  }

  setAttribute(name, value) { this.attributes[name] = value; }

  removeAttribute(name) { delete this.attributes[name]; }

  load() { this.loads += 1; }

  play() {
    this.played += 1;
    return FakeAudio.blockPlay ? Promise.reject(new Error('blocked')) : Promise.resolve();
  }

  pause() { this.paused += 1; }
}

test.beforeEach(() => {
  FakeAudio.instances = [];
  FakeAudio.blockPlay = false;
  resetMediaCuePlaybackForTests();
});

test('renders the cue table into a valid 16-bit mono WAV', () => {
  const bytes = cueWavBytes(SEND_CUE);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (start) => String.fromCharCode(...bytes.slice(start, start + 4));
  assert.equal(ascii(0), 'RIFF');
  assert.equal(ascii(8), 'WAVE');
  assert.equal(ascii(36), 'data');
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 8000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), bytes.length - 44);
  // 55 ms of tone plus the 10 ms tail at 8 kHz.
  assert.equal((bytes.length - 44) / 2, 520);
});

test('the rendered cue is a quiet tone, not silence', () => {
  const samples = cuePcmSamples(SEND_CUE);
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  assert.ok(peak > 0.01, `peak ${peak} should be audible`);
  assert.ok(peak <= 0.04, `peak ${peak} should stay at the cue gain`);
  assert.equal(samples[0], 0);
});

test('a zero-gain cue renders silence for priming', () => {
  const samples = cuePcmSamples([{ frequency: 0, offset: 0, duration: 0.02, gain: 0 }]);
  assert.equal(samples.every((value) => value === 0), true);
  const url = silentCueDataUrl();
  assert.match(url, /^data:audio\/wav;base64,/);
});

test('data URLs are cached per cue table', () => {
  const first = cueWavDataUrl(SEND_CUE);
  const second = cueWavDataUrl(SEND_CUE);
  assert.equal(first, second);
  assert.match(first, /^data:audio\/wav;base64,/);
});

test('one media element is reused for priming and every cue', async () => {
  const player = createMediaCuePlayer({ AudioCtor: FakeAudio });
  await player.prime();
  const playback = await player.play(SEND_CUE);
  assert.equal(playback.started, true);
  assert.equal(FakeAudio.instances.length, 1);
  const [element] = FakeAudio.instances;
  assert.equal(element.attributes.playsinline, '');
  assert.equal(element.played, 2);
  assert.match(element.src, /^data:audio\/wav;base64,/);

  playback.stop();
  assert.equal(element.paused, 1);
});

test('a blocked media element reports the cue as not started', async () => {
  FakeAudio.blockPlay = true;
  try {
    const player = createMediaCuePlayer({ AudioCtor: FakeAudio });
    const playback = await player.play(SEND_CUE);
    assert.equal(playback.started, false);
    playback.stop();
    assert.equal(FakeAudio.instances[0].paused, 0);
  } finally {
    FakeAudio.blockPlay = false;
  }
});
