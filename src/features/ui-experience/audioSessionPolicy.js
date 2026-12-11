// Optional UI sounds must never take audio focus away from another app.
// On mobile browsers the Web Audio output is an exclusive media session by
// default, so a 55 ms "send" blip pauses whatever the user is listening to in
// YouTube or their music app. The Audio Session API lets this page declare
// itself mixable (`ambient`) instead, which keeps the other app playing.
//
// Scope is deliberately narrow: this module only ever holds `ambient` while a
// UI feedback cue is sounding. Live calls, voice recording and transcription
// keep their own audio-session behaviour, and an exclusive presenter (a call)
// always wins over a cue: `beginExclusiveAudio` immediately drops `ambient`
// and refuses to re-acquire it until the last exclusive hold is released.

export const MIXABLE_FEEDBACK_SESSION_TYPE = 'ambient';
const DEFAULT_AUDIO_SESSION_TYPE = 'auto';
const MOBILE_AUDIO_DEVICE = /Android|iPhone|iPad|iPod/i;

let mixableHolds = 0;
let exclusiveHolds = 0;
let previousSessionType = null;

export function audioSessionApi(navigatorRef = globalThis.navigator) {
  const api = navigatorRef?.audioSession;
  return api && typeof api === 'object' ? api : null;
}

export function supportsMixableAudioSession(navigatorRef = globalThis.navigator) {
  return audioSessionApi(navigatorRef) !== null;
}

export function readAudioSessionType(navigatorRef = globalThis.navigator) {
  const api = audioSessionApi(navigatorRef);
  if (!api) return null;
  try {
    return typeof api.type === 'string' && api.type ? api.type : null;
  } catch {
    return null;
  }
}

function writeAudioSessionType(type, navigatorRef) {
  const api = audioSessionApi(navigatorRef);
  if (!api) return false;
  try {
    api.type = type;
    return true;
  } catch {
    return false;
  }
}

function withdrawMixableSession(navigatorRef) {
  if (readAudioSessionType(navigatorRef) !== MIXABLE_FEEDBACK_SESSION_TYPE) return;
  writeAudioSessionType(previousSessionType || DEFAULT_AUDIO_SESSION_TYPE, navigatorRef);
}

// Hold the mixable session for as long as one feedback cue context is live.
// Return an idempotent release on success, or null if the session is unavailable
// or owned by a call. A later cue can retry once the call releases it.
export function holdMixableAudioSession(navigatorRef = globalThis.navigator) {
  if (exclusiveHolds > 0 || !audioSessionApi(navigatorRef)) return null;
  if (mixableHolds === 0) {
    previousSessionType = readAudioSessionType(navigatorRef);
    if (!writeAudioSessionType(MIXABLE_FEEDBACK_SESSION_TYPE, navigatorRef)) {
      previousSessionType = null;
      return null;
    }
  }
  mixableHolds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mixableHolds = Math.max(0, mixableHolds - 1);
    if (mixableHolds > 0) return;
    withdrawMixableSession(navigatorRef);
    previousSessionType = null;
  };
}

// A call (or any exclusive presenter) takes the session back immediately and
// keeps it until the last hold is released. Cues keep playing; they simply do
// not ask the browser to mix while a call owns the output.
export function beginExclusiveAudio(navigatorRef = globalThis.navigator) {
  exclusiveHolds += 1;
  if (exclusiveHolds === 1) withdrawMixableSession(navigatorRef);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    exclusiveHolds = Math.max(0, exclusiveHolds - 1);
    if (exclusiveHolds === 0 && mixableHolds > 0) {
      writeAudioSessionType(MIXABLE_FEEDBACK_SESSION_TYPE, navigatorRef);
    }
  };
}

export function isMobileAudioDevice(navigatorRef = globalThis.navigator) {
  const userAgent = String(navigatorRef?.userAgent || '');
  if (MOBILE_AUDIO_DEVICE.test(userAgent)) return true;
  // iPadOS reports a desktop Mac user agent; touch points and platform give it away.
  return String(navigatorRef?.platform || '') === 'MacIntel'
    && Number(navigatorRef?.maxTouchPoints) > 1;
}

// Desktop playback is untouched (`web-audio`). On phones:
// - browsers with the Audio Session API declare `ambient` and keep Web Audio;
// - browsers without it use one short-lived media element, so the page never
//   keeps an exclusive Web Audio context alive (and never re-resumes one) just
//   to play a blip.
export function feedbackCueAudioMode({ navigatorRef = globalThis.navigator } = {}) {
  if (!isMobileAudioDevice(navigatorRef)) return 'web-audio';
  return supportsMixableAudioSession(navigatorRef) ? 'web-audio-mixable' : 'media-element';
}

export function resetAudioSessionForTests() {
  mixableHolds = 0;
  exclusiveHolds = 0;
  previousSessionType = null;
}
