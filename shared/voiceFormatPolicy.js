// These containers were decoded with HASHI's faster-whisper/PyAV decoder.
// Browser recording still needs a runtime MediaRecorder support check.
export const VOICE_MIME_TYPES = Object.freeze([
  'audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus',
]);
export const MAX_CHAT_UPLOAD_BYTES = 64 * 1024 * 1024;
export const VOICE_LIMITS = Object.freeze({
  minDurationMs: 300, maxDurationMs: 120_000,
  maxBytes: Math.min(8 * 1024 * 1024, MAX_CHAT_UPLOAD_BYTES),
  cancelDistancePx: 80,
});

export function recordingExtension(mimeType) {
  const type = String(mimeType || '').split(';')[0].trim().toLowerCase();
  const extension = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg' }[type];
  if (!extension) throw new Error('no_verified_audio_format');
  return extension;
}

export function chooseRecorderOptions(Recorder) {
  const mimeType = VOICE_MIME_TYPES.find((mime) => Recorder?.isTypeSupported?.(mime));
  if (!mimeType) throw new Error('no_verified_audio_format');
  return { mimeType, audioBitsPerSecond: 64_000 };
}
