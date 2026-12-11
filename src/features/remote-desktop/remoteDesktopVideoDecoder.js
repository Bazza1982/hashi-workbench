// Tier 2 hardware frames: decode H.264/HEVC payloads with WebCodecs and hand the rest of
// the pipeline the same JPEG blob the tile path already produces, so nothing downstream
// changes. Every failure is reported as a fallback reason, never as a blank canvas.
const VIDEO_TYPES = ['video/h264', 'video/h265', 'video/hevc'];
const MAX_VIDEO_BYTES = 2 * 1024 * 1024;
const DECODE_TIMEOUT_MS = 500;
const CODECS = { h264: 'avc1.42E01E', hevc: 'hev1.1.6.L93.B0', h265: 'hev1.1.6.L93.B0' };
const DEFAULT_DECODERS = ['avc1.42E01E', 'hev1.1.6.L93.B0'];

export function isVideoFrameType(type) {
  return VIDEO_TYPES.includes(String(type || '').split(';')[0].trim().toLowerCase());
}

export function videoCodecOf(contentType, meta = {}) {
  const named = String(meta.codec || '').toLowerCase();
  if (named === 'h264' && /^avc1\.[0-9a-f]{6}$/i.test(meta.codec_string || '')) return meta.codec_string;
  if (CODECS[named]) return CODECS[named];
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (type === 'video/h264') return CODECS.h264;
  if (type === 'video/h265' || type === 'video/hevc') return CODECS.hevc;
  return '';
}

export function supportedVideoDecoders() {
  return typeof globalThis.VideoDecoder === 'function' ? DEFAULT_DECODERS.slice() : [];
}

// A constructor is not proof that a codec decodes: ask the platform per codec so
// the GPU tier is only announced for streams this browser can actually start.
let decoderSupportPromise = null;
export async function resolveSupportedVideoDecoders() {
  const impl = globalThis.VideoDecoder;
  if (typeof impl !== 'function') return [];
  if (!decoderSupportPromise) decoderSupportPromise = (async () => {
    const results = await Promise.all(DEFAULT_DECODERS.map(async codec => {
      if (typeof impl.isConfigSupported !== 'function') return '';
      try {
        const answer = await impl.isConfigSupported({ codec, codedWidth: 1280, codedHeight: 720 });
        return answer?.supported === true ? codec : '';
      } catch { return ''; }
    }));
    return results.filter(Boolean);
  })();
  return decoderSupportPromise;
}

function degrade(meta, reason) {
  // 2a reports the granted tier as an object ({engine, codec}); a string-only test
  // left the page claiming an unreachable GPU tier after a failed decode.
  const engine = meta?.engine;
  const named = typeof engine === 'string' ? engine : String(engine?.engine || '');
  return { ...(meta || {}), engine: named === 'gpu_video' ? 'turbo_tiles' : engine, video_fallback: reason };
}

export class RemoteDesktopVideoDecoder {
  constructor({ VideoDecoderImpl = globalThis.VideoDecoder, canvasFactory = () => document.createElement('canvas'), toBlob = (canvas, cb) => canvas.toBlob(cb, 'image/jpeg', 0.82), timeoutMs = DECODE_TIMEOUT_MS } = {}) {
    this.VideoDecoderImpl = VideoDecoderImpl;
    this.canvasFactory = canvasFactory;
    this.toBlob = toBlob;
    this.timeoutMs = timeoutMs;
    this.codec = '';
    this.decoder = null;
    this.timestamp = 0;
    this.pending = null;
    this.reason = '';
  }

  get supported() { return typeof this.VideoDecoderImpl === 'function'; }

  close() {
    if (this.decoder && this.decoder.state !== 'closed') { try { this.decoder.close(); } catch {} }
    this.decoder = null; this.codec = ''; this.pending = null;
  }

  configure(codec) {
    if (this.decoder && this.codec === codec) return;
    this.close();
    const decoder = new this.VideoDecoderImpl({
      output: frame => this.paint(frame),
      error: () => { this.reason = 'decode_failed'; this.fail(); },
    });
    const config = { codec, optimizeForLatency: true };
    if (codec.startsWith('avc1')) config.avc = { format: 'annexb' };
    if (codec.startsWith('hev1') || codec.startsWith('hvc1')) config.hevc = { format: 'annexb' };
    decoder.configure(config);
    this.decoder = decoder;
    this.codec = codec;
    this.timestamp = 0;
  }

  paint(frame) {
    const canvas = this.canvas || (this.canvas = this.canvasFactory());
    const width = frame.displayWidth || frame.codedWidth;
    const height = frame.displayHeight || frame.codedHeight;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const context = canvas.getContext('2d');
    try {
      if (!context) { this.reason = 'decode_failed'; this.fail(); return; }
      context.drawImage(frame, 0, 0, width, height);
    } finally { frame.close?.(); }
    if (this.pending?.returnCanvas) { this.resolve({ canvas }); return; }
    this.toBlob(canvas, blob => { blob ? this.resolve(blob) : (this.reason = 'decode_failed', this.fail()); });
  }

  resolve(blob) { const pending = this.pending; this.pending = null; if (pending) pending.resolve(blob); }
  fail() { const pending = this.pending; this.pending = null; if (pending) pending.resolve(null); }

  async decode(bytes, { codec, keyframe = false, returnCanvas = false } = {}) {
    this.reason = '';
    if (!this.supported || !codec || !bytes || !bytes.length || bytes.length > MAX_VIDEO_BYTES) { this.reason = 'client_cannot_decode'; return null; }
    if (!keyframe && this.codec !== codec) { this.reason = 'awaiting_keyframe'; return null; }
    const Chunk = globalThis.EncodedVideoChunk;
    if (typeof Chunk !== 'function') { this.reason = 'client_cannot_decode'; return null; }
    try { this.configure(codec); } catch { this.reason = 'client_cannot_decode'; return null; }
    const result = new Promise(resolve => { this.pending = { resolve, returnCanvas }; });
    try {
      this.decoder.decode(new Chunk({ type: keyframe ? 'key' : 'delta', timestamp: this.timestamp++, data: bytes }));
    } catch { this.reason = 'decode_failed'; this.fail(); return null; }
    const timed = await Promise.race([result, new Promise(resolve => setTimeout(() => resolve(null), this.timeoutMs))]);
    if (!timed) this.reason = this.reason || 'decode_timeout';
    return timed;
  }
}

export async function decodeVideoFrame({ contentType, bytes, meta, decoder, returnCanvas = false }) {
  if (!isVideoFrameType(contentType)) return null;
  const codec = videoCodecOf(contentType, meta);
  const payload = bytes && bytes.length && bytes.length <= MAX_VIDEO_BYTES ? bytes : null;
  if (!payload || !codec || !decoder) return { meta: degrade(meta, 'client_cannot_decode'), blob: null };
  let decoded = null;
  try { decoded = await decoder.decode(payload, { codec, keyframe: meta?.keyframe === true, ...(returnCanvas ? { returnCanvas } : {}) }); } catch {}
  if (decoded?.canvas) return { meta, frame: decoded, blob: null };
  if (decoded) return { meta, blob: decoded };
  return { meta: degrade(meta, decoder.reason || 'decode_failed'), blob: null };
}
