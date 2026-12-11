import { readExperiencePreferences } from './experiencePreferences.js';
import {
  beginExclusiveAudio,
  feedbackCueAudioMode,
  holdMixableAudioSession,
  resetAudioSessionForTests,
} from './audioSessionPolicy.js';
import { createMediaCuePlayer, resetMediaCuePlaybackForTests } from './mediaCuePlayback.js';

// Workbench cues. Call tones are deliberately absent: a call may take audio
// focus, a blip about a finished answer may not.
const MIXABLE_CUE_KINDS = Object.freeze(new Set(['send', 'complete', 'failed', 'restored']));

const northAmericanBusy = Object.freeze(Array.from({ length: 6 }, (_, cycle) => ([
  { frequency: 480, offset: cycle, duration: 0.5, gain: 0.13, steady: true },
  { frequency: 620, offset: cycle, duration: 0.5, gain: 0.13, steady: true },
])).flat());

const CUES = Object.freeze({
  send: Object.freeze([{ frequency: 720, offset: 0, duration: 0.055, gain: 0.035 }]),
  complete: Object.freeze([
    { frequency: 520, offset: 0, duration: 0.075, gain: 0.032 },
    { frequency: 720, offset: 0.075, duration: 0.09, gain: 0.03 },
  ]),
  failed: Object.freeze([{ frequency: 220, offset: 0, duration: 0.14, gain: 0.035 }]),
  restored: Object.freeze([{ frequency: 620, offset: 0, duration: 0.08, gain: 0.025 }]),
  callDialing: Object.freeze([
    { frequency: 350, offset: 0, duration: 0.9, gain: 0.13, steady: true, fadeIn: 0.008, fadeOut: 0.025 },
    { frequency: 440, offset: 0, duration: 0.9, gain: 0.13, steady: true, fadeIn: 0.008, fadeOut: 0.025 },
  ]),
  callBusy: northAmericanBusy,
  callFailure: Object.freeze([
    { frequency: 950, offset: 0, duration: 0.33, gain: 0.23, steady: true, fadeIn: 0.004, fadeOut: 0.006 },
    { frequency: 1400, offset: 0.34, duration: 0.33, gain: 0.23, steady: true, fadeIn: 0.004, fadeOut: 0.006 },
    { frequency: 1800, offset: 0.68, duration: 0.33, gain: 0.23, steady: true, fadeIn: 0.004, fadeOut: 0.006 },
    { frequency: 950, offset: 1.81, duration: 0.33, gain: 0.23, steady: true, fadeIn: 0.004, fadeOut: 0.006 },
    { frequency: 1400, offset: 2.15, duration: 0.33, gain: 0.23, steady: true, fadeIn: 0.004, fadeOut: 0.006 },
    { frequency: 1800, offset: 2.49, duration: 0.33, gain: 0.23, steady: true, fadeIn: 0.004, fadeOut: 0.006 },
  ]),
  callConnected: Object.freeze([
    { frequency: 440, offset: 0, duration: 0.09, gain: 0.032 },
    { frequency: 660, offset: 0.1, duration: 0.12, gain: 0.03 },
  ]),
  callEnded: Object.freeze([
    { frequency: 660, offset: 0, duration: 0.09, gain: 0.032 },
    { frequency: 330, offset: 0.1, duration: 0.14, gain: 0.03 },
  ]),
});

const LOOPS = Object.freeze({
  callRingback: Object.freeze({
    cycleSeconds: 6,
    notes: Object.freeze([
      { frequency: 440, offset: 0, duration: 2, gain: 0.13, steady: true },
      { frequency: 480, offset: 0, duration: 2, gain: 0.13, steady: true },
    ]),
  }),
});

let sharedContext = null;
let idleTimer = null;
let idleCancel = clearTimeout;
let idleGeneration = 0;
let ownerSequence = 0;
const contextOwners = new Map();
const DEFAULT_IDLE_SUSPEND_MS = 1200;
let mixableSessionRelease = null;
let mediaCuePlayer = null;

function holdMixableSession(options = {}) {
  if (mixableSessionRelease) return;
  mixableSessionRelease = holdMixableAudioSession(options.navigatorRef || globalThis.navigator);
}

function releaseMixableSession() {
  const release = mixableSessionRelease;
  mixableSessionRelease = null;
  release?.();
}

function sharedMediaCuePlayer(options = {}) {
  if (!mediaCuePlayer) mediaCuePlayer = createMediaCuePlayer({ AudioCtor: options.AudioCtor });
  return mediaCuePlayer;
}


export function audioCueSpec(kind) {
  return CUES[kind] || null;
}

export function audioLoopSpec(kind) {
  return LOOPS[kind] || null;
}

function createContext() {
  const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
  return AudioContext ? new AudioContext() : null;
}

function cancelIdleSuspend() {
  idleGeneration += 1;
  if (idleTimer !== null) idleCancel(idleTimer);
  idleTimer = null;
  idleCancel = clearTimeout;
}

function ownerCount(context) {
  return [...contextOwners.values()].filter(owner => owner.context === context && owner.active).length;
}

function scheduleIdleSuspend(context, options = {}) {
  if (!context || context.state === 'closed' || ownerCount(context)) return;
  cancelIdleSuspend();
  const generation = idleGeneration;
  const scheduleTimeout = options.setTimeoutFn || setTimeout;
  const cancelTimeout = options.clearTimeoutFn || clearTimeout;
  idleCancel = cancelTimeout;
  idleTimer = scheduleTimeout(async () => {
    idleTimer = null;
    if (generation !== idleGeneration || sharedContext !== context || ownerCount(context)
        || context.state === 'closed' || typeof context.suspend !== 'function') return;
    try {
      await context.suspend();
      const superseded = generation !== idleGeneration || ownerCount(context);
      if (superseded
          && context.state === 'suspended' && typeof context.resume === 'function') await context.resume();
      // The context is now silent, so the cue no longer needs a mixable
      // session; hand the audio-session type back for the next presenter.
      if (!superseded) releaseMixableSession();
    } catch (error) {
      console.debug('[workbench.ui] optional audio suspend unavailable', {
        exception_type: error?.constructor?.name || 'Error',
      });
    }
  }, Math.max(0, Number(options.idleSuspendMs) || DEFAULT_IDLE_SUSPEND_MS));
}

function acquireContextOwner(context, options = {}) {
  cancelIdleSuspend();
  const id = ++ownerSequence;
  const owner = { id, context, active: true };
  contextOwners.set(id, owner);
  return () => {
    if (!owner.active) return;
    owner.active = false;
    contextOwners.delete(id);
    if (!ownerCount(context)) scheduleIdleSuspend(context, options);
  };
}

export async function unlockAudioFeedback(options = {}) {
  const { force = false, contextFactory = createContext, deferIdle = false, mixable = false } = options;
  if (!force && !readExperiencePreferences().sound) return null;
  const mode = mixable ? feedbackCueAudioMode(options) : 'web-audio';
  if (mode === 'media-element') {
    // Priming a cue must not create the AudioContext that takes exclusive
    // audio focus; unlock the short-lived media element instead.
    await sharedMediaCuePlayer(options).prime();
    return null;
  }
  const useMixable = mode === 'web-audio-mixable';
  let heldHere = false;
  try {
    if (!sharedContext || sharedContext.state === 'closed') sharedContext = contextFactory();
    if (!sharedContext) return null;
    // Declare the mixable session before the context resumes: that resume is
    // what takes audio focus away from another app.
    if (useMixable) {
      holdMixableSession(options);
      heldHere = Boolean(mixableSessionRelease);
    }
    if (sharedContext.state === 'suspended') await sharedContext.resume();
    if (sharedContext.state === 'closed') {
      if (heldHere) releaseMixableSession();
      return null;
    }
    if (!deferIdle) scheduleIdleSuspend(sharedContext, options);
    return sharedContext;
  } catch (error) {
    if (heldHere) releaseMixableSession();
    console.debug('[workbench.ui] optional audio unavailable', {
      exception_type: error?.constructor?.name || 'Error',
    });
    return null;
  }
}

export async function reserveAudioFeedback(options = {}) {
  // Only live calls reserve the output; they keep the session exclusive for as
  // long as the reservation is held so a cue can never duck call audio.
  const releaseExclusive = beginExclusiveAudio(options.navigatorRef || globalThis.navigator);
  const context = await unlockAudioFeedback({ ...options, deferIdle: true });
  if (!context) {
    releaseExclusive();
    return { started: false, stop() {} };
  }
  const releaseOwner = acquireContextOwner(context, options);
  let stopped = false;
  const scheduleTimeout = options.setTimeoutFn || setTimeout;
  const cancelTimeout = options.clearTimeoutFn || clearTimeout;
  const timer = scheduleTimeout(() => stop(), Math.max(0, Number(options.holdMs) || 2500));
  function stop() {
    if (stopped) return;
    stopped = true;
    cancelTimeout(timer);
    releaseOwner();
    releaseExclusive();
  }
  return { started: true, stop };
}

function scheduleTone(context, note, startedAt) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const start = startedAt + note.offset;
  const stop = start + note.duration;
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.frequency.setValueAtTime(note.frequency, start);
  if (note.steady) {
    const fadeIn = Math.min(Math.max(Number(note.fadeIn) || 0, 0), note.duration / 2);
    const fadeOut = Math.min(Math.max(Number(note.fadeOut) || 0, 0), note.duration / 2);
    if (fadeIn > 0) {
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(note.gain, start + fadeIn);
    } else {
      gain.gain.setValueAtTime(note.gain, start);
    }
    if (fadeOut > 0) {
      gain.gain.setValueAtTime(note.gain, Math.max(start + fadeIn, stop - fadeOut));
      gain.gain.exponentialRampToValueAtTime(0.0001, stop);
    }
  } else {
    gain.gain.setValueAtTime(note.gain, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, stop);
  }
  oscillator.start(start);
  oscillator.stop(stop);
  return { oscillator, gain };
}

// The preference has to be honoured before a renderer is chosen: the
// media-element path never reaches unlockAudioFeedback, so a cue fired while
// sounds are off would otherwise still play. `force` stays reserved for
// explicit previews and call tones, which must sound regardless.
function feedbackCueEnabled(options = {}) {
  return options.force === true || readExperiencePreferences().sound === true;
}

export async function startAudioFeedbackCue(kind, options = {}) {
  const cue = audioCueSpec(kind);
  if (!cue || !feedbackCueEnabled(options)) return { started: false, stop() {} };
  const uiCue = MIXABLE_CUE_KINDS.has(kind);
  if (uiCue && feedbackCueAudioMode(options) === 'media-element') {
    return sharedMediaCuePlayer(options).play(cue);
  }
  const releaseExclusive = uiCue ? null : beginExclusiveAudio(options.navigatorRef || globalThis.navigator);
  const context = await unlockAudioFeedback({ ...options, deferIdle: true, mixable: uiCue });
  if (!context) {
    releaseExclusive?.();
    return { started: false, stop() {} };
  }
  const releaseOwner = acquireContextOwner(context, options);
  try {
    const startedAt = context.currentTime + 0.006;
    const nodes = new Set();
    const releaseIfFinished = () => {
      if (nodes.size) return;
      releaseOwner();
      releaseExclusive?.();
    };
    for (const note of cue) {
      const node = scheduleTone(context, note, startedAt);
      nodes.add(node);
      node.oscillator.addEventListener?.('ended', () => {
        nodes.delete(node);
        try { node.oscillator.disconnect?.(); } catch {}
        try { node.gain.disconnect?.(); } catch {}
        releaseIfFinished();
      }, { once: true });
    }
    let stopped = false;
    return {
      started: true,
      stop() {
        if (stopped) return;
        stopped = true;
        for (const node of nodes) {
          try { node.oscillator.stop(context.currentTime); } catch { /* Already stopped. */ }
          try { node.oscillator.disconnect?.(); } catch {}
          try { node.gain.disconnect?.(); } catch {}
        }
        nodes.clear();
        releaseOwner();
        releaseExclusive?.();
      },
    };
  } catch (error) {
    releaseOwner();
    releaseExclusive?.();
    console.debug('[workbench.ui] optional audio cue failed', {
      exception_type: error?.constructor?.name || 'Error',
    });
    return { started: false, stop() {} };
  }
}

export async function playAudioFeedback(kind, options = {}) {
  const playback = await startAudioFeedbackCue(kind, options);
  return playback.started;
}

// A call owns the output for its whole live lifetime, not only while one of its
// tones is sounding. The returned release is idempotent; UI blips keep playing
// during the call, they simply never ask the browser to mix.
export function holdCallAudioOutput(options = {}) {
  return beginExclusiveAudio(options.navigatorRef || globalThis.navigator);
}

export async function startAudioFeedbackLoop(kind, options = {}) {
  const loop = audioLoopSpec(kind);
  if (!loop) return () => {};
  // Loops are call ringback; they own the output while they run.
  const releaseExclusive = beginExclusiveAudio(options.navigatorRef || globalThis.navigator);
  const context = await unlockAudioFeedback({ ...options, deferIdle: true });
  if (!context) {
    releaseExclusive();
    return () => {};
  }
  const releaseOwner = acquireContextOwner(context, options);
  let stopped = false;
  let timer = null;
  const oscillators = new Set();
  const scheduleTimeout = options.setTimeoutFn || setTimeout;
  const cancelTimeout = options.clearTimeoutFn || clearTimeout;
  const schedule = () => {
    if (stopped || context.state === 'closed') return;
    const startedAt = context.currentTime + 0.006;
    for (const note of loop.notes) {
      const node = scheduleTone(context, note, startedAt);
      oscillators.add(node);
      node.oscillator.addEventListener?.('ended', () => {
        oscillators.delete(node);
        try { node.oscillator.disconnect?.(); } catch {}
        try { node.gain.disconnect?.(); } catch {}
      }, { once: true });
    }
    timer = scheduleTimeout(schedule, loop.cycleSeconds * 1000);
  };
  const initialDelayMs = Math.max(0, Number(options.initialDelaySeconds) || 0) * 1000;
  if (initialDelayMs > 0) timer = scheduleTimeout(schedule, initialDelayMs);
  else schedule();
  return () => {
    if (stopped) return;
    stopped = true;
    if (timer) cancelTimeout(timer);
    timer = null;
    for (const node of oscillators) {
      try { node.oscillator.stop(context.currentTime); } catch { /* Already stopped. */ }
      try { node.oscillator.disconnect?.(); } catch {}
      try { node.gain.disconnect?.(); } catch {}
    }
    oscillators.clear();
    releaseOwner();
    releaseExclusive();
  };
}

export function resetAudioFeedbackForTests() {
  cancelIdleSuspend();
  releaseMixableSession();
  contextOwners.clear();
  sharedContext = null;
  mediaCuePlayer?.dispose();
  mediaCuePlayer = null;
  resetAudioSessionForTests();
  resetMediaCuePlaybackForTests();
}
