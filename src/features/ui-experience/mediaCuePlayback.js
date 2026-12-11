// Fallback renderer for UI feedback cues on browsers without the Audio Session
// API (currently Android Chrome). Rendering the same cue table into a very
// short WAV and playing it through one reusable media element avoids keeping a
// Web Audio context alive between blips, so the page is not re-grabbing audio
// focus every time a cue fires. Call tones never use this path.

const DEFAULT_SAMPLE_RATE = 8000;
const TAIL_SECONDS = 0.01;
const SILENT_CUE = Object.freeze([Object.freeze({ frequency: 0, offset: 0, duration: 0.02, gain: 0 })]);

function writeAscii(view, offset, text) {
  for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
}

function noteEnvelope(note, local, duration) {
  if (duration <= 0) return 0;
  const fadeIn = Math.min(Math.max(Number(note.fadeIn) || 0, 0), duration / 2);
  const fadeOut = Math.min(Math.max(Number(note.fadeOut) || 0, 0), duration / 2);
  if (!note.steady) {
    // Same shape as exponentialRampToValueAtTime(gain -> 0.0001) in Web Audio.
    return Math.pow(0.0001, Math.min(1, Math.max(0, local / duration)));
  }
  let value = 1;
  if (fadeIn > 0 && local < fadeIn) value = Math.max(0.0001, local / fadeIn);
  if (fadeOut > 0 && local > duration - fadeOut) {
    value = Math.min(value, Math.max(0.0001, (duration - local) / fadeOut));
  }
  return value;
}

export function cuePcmSamples(cue, { sampleRate = DEFAULT_SAMPLE_RATE } = {}) {
  const rate = Math.max(1000, Number(sampleRate) || DEFAULT_SAMPLE_RATE);
  const notes = Array.isArray(cue) ? cue : [];
  const total = notes.reduce((end, note) => Math.max(end, (Number(note.offset) || 0) + (Number(note.duration) || 0)), 0);
  const frames = Math.max(1, Math.ceil((total + TAIL_SECONDS) * rate));
  const samples = new Float32Array(frames);
  for (const note of notes) {
    const gain = Math.max(0, Number(note.gain) || 0);
    const duration = Math.max(0, Number(note.duration) || 0);
    if (!gain || !duration) continue;
    const frequency = Math.max(0, Number(note.frequency) || 0);
    const start = Math.max(0, Number(note.offset) || 0);
    const first = Math.floor(start * rate);
    const last = Math.min(frames, Math.ceil((start + duration) * rate));
    for (let frame = first; frame < last; frame += 1) {
      const local = Math.max(0, frame / rate - start);
      if (local >= duration) break;
      const wave = frequency > 0 ? Math.sin(2 * Math.PI * frequency * local) : 0;
      samples[frame] += gain * wave * noteEnvelope(note, local, duration);
    }
  }
  return samples;
}

export function cueWavBytes(cue, { sampleRate = DEFAULT_SAMPLE_RATE } = {}) {
  const samples = cuePcmSamples(cue, { sampleRate });
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(44 + index * 2, Math.round(value * 0x7fff), true);
  }
  return new Uint8Array(buffer);
}

function encodeBase64(bytes) {
  if (typeof globalThis.btoa !== 'function') return '';
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return globalThis.btoa(binary);
}

const dataUrlCache = new Map();

export function cueWavDataUrl(cue, options = {}) {
  const key = Array.isArray(cue) ? cue : SILENT_CUE;
  const cached = dataUrlCache.get(key);
  if (cached) return cached;
  const base64 = encodeBase64(cueWavBytes(key, options));
  if (!base64) return '';
  const url = `data:audio/wav;base64,${base64}`;
  dataUrlCache.set(key, url);
  return url;
}

export function silentCueDataUrl(options = {}) {
  return cueWavDataUrl(SILENT_CUE, options);
}

function assignAttribute(element, name, value) {
  try {
    element.setAttribute?.(name, value);
  } catch {
    // Media element shims without attribute support still play normally.
  }
}

export function createMediaCuePlayer({ AudioCtor = globalThis.Audio, createDataUrl = cueWavDataUrl } = {}) {
  let element = null;
  let currentUrl = '';
  let stopped = false;

  function ensureElement() {
    if (element || typeof AudioCtor !== 'function') return element;
    try {
      element = new AudioCtor();
      if (!element) return null;
      element.preload = 'auto';
      assignAttribute(element, 'playsinline', '');
      assignAttribute(element, 'webkit-playsinline', '');
      assignAttribute(element, 'aria-hidden', 'true');
    } catch {
      element = null;
    }
    return element;
  }

  async function load(url) {
    if (!element || !url || currentUrl === url) return;
    currentUrl = url;
    try {
      // Assigning src is enough; an explicit load() would reset the element and
      // can drop the gesture unlock that priming just granted.
      element.src = url;
    } catch {
      currentUrl = '';
    }
  }

  async function start(url) {
    const audio = ensureElement();
    if (!audio || !url) return false;
    stopped = false;
    await load(url);
    if (stopped) return false;
    try {
      audio.currentTime = 0;
    } catch {
      // A media element that has not loaded yet rejects currentTime writes.
    }
    try {
      const playback = audio.play?.();
      if (playback && typeof playback.then === 'function') await playback;
      return !stopped;
    } catch {
      return false;
    }
  }

  return {
    // Priming runs inside the first user gesture so a later asynchronous cue
    // may start playback; it plays an inaudible clip and leaves no context.
    async prime() {
      return start(createDataUrl(SILENT_CUE));
    },
    async play(cue) {
      const started = await start(createDataUrl(Array.isArray(cue) ? cue : SILENT_CUE));
      return {
        started,
        stop() {
          if (!started) return;
          stopped = true;
          try {
            element?.pause?.();
            if (element) element.currentTime = 0;
          } catch {
            // Pausing is best effort; the clip is milliseconds long.
          }
        },
      };
    },
    dispose() {
      stopped = true;
      try {
        element?.pause?.();
        if (element) element.removeAttribute?.('src');
      } catch {
        // Disposal is best effort.
      }
      element = null;
      currentUrl = '';
    },
  };
}

export function resetMediaCuePlaybackForTests() {
  dataUrlCache.clear();
}
