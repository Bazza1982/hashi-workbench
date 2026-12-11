import assert from 'node:assert/strict';
import test from 'node:test';
import {
  beginExclusiveAudio,
  feedbackCueAudioMode,
  holdMixableAudioSession,
  isMobileAudioDevice,
  readAudioSessionType,
  resetAudioSessionForTests,
  supportsMixableAudioSession,
} from './audioSessionPolicy.js';

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

function desktopNavigator(overrides = {}) {
  return { userAgent: DESKTOP_UA, platform: 'Win32', maxTouchPoints: 0, ...overrides };
}

test.beforeEach(() => resetAudioSessionForTests());

test('desktop playback keeps the established Web Audio path', () => {
  assert.equal(isMobileAudioDevice(desktopNavigator()), false);
  assert.equal(feedbackCueAudioMode({ navigatorRef: desktopNavigator() }), 'web-audio');
  assert.equal(feedbackCueAudioMode({ navigatorRef: desktopNavigator({ audioSession: { type: 'auto' } }) }), 'web-audio');
});

test('a phone with the Audio Session API mixes the cue instead of taking focus', () => {
  const navigatorRef = { userAgent: IPHONE_UA, platform: 'iPhone', maxTouchPoints: 5, audioSession: { type: 'auto' } };
  assert.equal(supportsMixableAudioSession(navigatorRef), true);
  assert.equal(feedbackCueAudioMode({ navigatorRef }), 'web-audio-mixable');
});

test('iPadOS desktop user agent still counts as a phone', () => {
  const navigatorRef = { userAgent: DESKTOP_UA, platform: 'MacIntel', maxTouchPoints: 5 };
  assert.equal(isMobileAudioDevice(navigatorRef), true);
  assert.equal(feedbackCueAudioMode({ navigatorRef }), 'media-element');
});

test('a phone without the Audio Session API uses the short media element', () => {
  const navigatorRef = { userAgent: ANDROID_UA, platform: 'Linux armv8l', maxTouchPoints: 5 };
  assert.equal(supportsMixableAudioSession(navigatorRef), false);
  assert.equal(feedbackCueAudioMode({ navigatorRef }), 'media-element');
});

test('holding the mixable session restores the previous type after the last release', () => {
  const navigatorRef = desktopNavigator({ audioSession: { type: 'playback' } });
  const release = holdMixableAudioSession(navigatorRef);
  assert.equal(readAudioSessionType(navigatorRef), 'ambient');
  release();
  assert.equal(readAudioSessionType(navigatorRef), 'playback');
  release();
  assert.equal(readAudioSessionType(navigatorRef), 'playback');
});

test('overlapping cues keep the session mixable until every hold is released', () => {
  const navigatorRef = desktopNavigator({ audioSession: { type: 'auto' } });
  const first = holdMixableAudioSession(navigatorRef);
  const second = holdMixableAudioSession(navigatorRef);
  first();
  assert.equal(readAudioSessionType(navigatorRef), 'ambient');
  second();
  assert.equal(readAudioSessionType(navigatorRef), 'auto');
});

test('a live call preempts the cue session and blocks new mixable holds', () => {
  const navigatorRef = desktopNavigator({ audioSession: { type: 'auto' } });
  const releaseCue = holdMixableAudioSession(navigatorRef);
  assert.equal(readAudioSessionType(navigatorRef), 'ambient');

  const releaseCall = beginExclusiveAudio(navigatorRef);
  assert.equal(readAudioSessionType(navigatorRef), 'auto');

  const blocked = holdMixableAudioSession(navigatorRef);
  assert.equal(readAudioSessionType(navigatorRef), 'auto');
  assert.equal(blocked, null);

  releaseCall();
  assert.equal(readAudioSessionType(navigatorRef), 'ambient');
  releaseCue();
  assert.equal(readAudioSessionType(navigatorRef), 'auto');
});

test('browsers without the Audio Session API are a silent no-op', () => {
  const navigatorRef = desktopNavigator();
  const release = holdMixableAudioSession(navigatorRef);
  const releaseCall = beginExclusiveAudio(navigatorRef);
  assert.equal(release, null);
  releaseCall();
  assert.equal(readAudioSessionType(navigatorRef), null);
});
