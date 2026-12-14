/** WebSocket binary PCM16 audio fallback for /translate when WebRTC UDP/ICE
 * cannot connect (e.g., over Cloudflare HTTPS tunnel with zero TURN).
 * Uplink: 16 kHz mono PCM16LE. Downlink: 24 kHz mono PCM16LE.
 */

export const UPLINK_SAMPLE_RATE = 16000;
export const DOWNLINK_SAMPLE_RATE = 24000;

export function buildTranslateMediaWsUrl(scope, callId, location = globalThis.location) {
  if (!scope || !callId || !location?.host) return null;
  const required = [
    ['connection_id', scope.connection_id],
    ['connection_key', scope.connection_key],
    ['call_id', callId],
    ['instance_id', scope.instance_id],
    ['instance_generation', scope.instance_generation],
    ['agent_id', scope.agent_id],
    ['session_id', scope.session_id],
    ['context_generation', scope.context_generation],
  ];
  for (const [, val] of required) {
    if (val === undefined || val === null || String(val) === '') return null;
  }
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams(required.map(([k, v]) => [k, String(v)]));
  return `${protocol}//${location.host}/api/translate/media?${params.toString()}`;
}

export function downsampleToPcm16(input, sourceRate, targetRate = UPLINK_SAMPLE_RATE) {
  if (!input?.length || !sourceRate || sourceRate <= 0) return new Int16Array(0);
  if (sourceRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }
  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const next = Math.min(idx + 1, input.length - 1);
    const frac = pos - idx;
    const sample = input[idx] * (1 - frac) + input[next] * frac;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return out;
}

export function pcm16ToFloat32(buffer) {
  const bytes = buffer instanceof ArrayBuffer
    ? new DataView(buffer)
    : ArrayBuffer.isView(buffer)
      ? new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      : null;
  if (!bytes || bytes.byteLength < 2) return new Float32Array(0);
  const count = Math.floor(bytes.byteLength / 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = bytes.getInt16(i * 2, true) / 0x8000;
  }
  return out;
}

export function createWsAudioFallback({
  url,
  stream,
  env = globalThis,
  isMuted = () => false,
  isOutputAllowed = () => true,
  onOpen = () => {},
  onClose = () => {},
  onError = () => {},
  onOutputObserved = () => {},
}) {
  const WS = env.WebSocket;
  if (typeof WS !== 'function') throw new Error('live_ws_unavailable');

  let closed = false;
  let audioCtx = null;
  let sourceNode = null;
  let processorNode = null;
  let silentGain = null;
  let nextPlayAt = 0;
  const activeSources = new Set();

  const ws = new WS(url);
  try { ws.binaryType = 'arraybuffer'; } catch { /* ignore */ }

  function ensureAudioContext() {
    if (audioCtx || closed) return audioCtx;
    const Ctx = env.AudioContext || env.webkitAudioContext;
    if (typeof Ctx !== 'function') throw new Error('live_audio_context_unavailable');
    audioCtx = new Ctx();
    return audioCtx;
  }

  async function startCapture() {
    if (closed || !stream) throw new Error('live_media_track_unavailable');
    const ctx = ensureAudioContext();
    if (!ctx || typeof ctx.createMediaStreamSource !== 'function' || typeof ctx.createScriptProcessor !== 'function') {
      throw new Error('live_audio_capture_unavailable');
    }
    if (ctx.state !== 'running' && typeof ctx.resume === 'function') {
      await ctx.resume();
    }
    if (closed) throw new Error('live_cancelled');
    if (ctx.state !== 'running') {
      throw new Error('live_audio_context_not_running');
    }
    sourceNode = ctx.createMediaStreamSource(stream);
    processorNode = ctx.createScriptProcessor(2048, 1, 1);
    silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    processorNode.onaudioprocess = (event) => {
      if (closed || ws.readyState !== 1) return;
      const input = event.inputBuffer?.getChannelData?.(0);
      if (!input?.length) return;
      const pcm = isMuted()
        ? new Int16Array(Math.max(1, Math.floor((input.length * UPLINK_SAMPLE_RATE) / (ctx.sampleRate || UPLINK_SAMPLE_RATE))))
        : downsampleToPcm16(input, ctx.sampleRate || UPLINK_SAMPLE_RATE, UPLINK_SAMPLE_RATE);
      if (pcm.byteLength > 0) {
        try { ws.send(pcm.buffer); } catch { /* close handler will recover */ }
      }
    };
    sourceNode.connect(processorNode);
    processorNode.connect(silentGain);
    silentGain.connect(ctx.destination);
  }

  function playPcm(data) {
    if (closed || !isOutputAllowed()) return;
    const floats = pcm16ToFloat32(data);
    if (!floats.length) return;
    onOutputObserved();
    const ctx = ensureAudioContext();
    if (!ctx || typeof ctx.createBuffer !== 'function' || typeof ctx.createBufferSource !== 'function') return;
    try {
      const buffer = ctx.createBuffer(1, floats.length, DOWNLINK_SAMPLE_RATE);
      buffer.getChannelData(0).set(floats);
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.destination);
      const now = ctx.currentTime || 0;
      const startAt = Math.max(now, nextPlayAt);
      nextPlayAt = startAt + buffer.duration;
      activeSources.add(node);
      node.onended = () => { activeSources.delete(node); };
      node.start(startAt);
    } catch { /* ignore playback errors */ }
  }

  function stopPlayback() {
    nextPlayAt = 0;
    for (const node of activeSources) {
      try { node.stop(); } catch { /* ignore */ }
      try { node.disconnect(); } catch { /* ignore */ }
    }
    activeSources.clear();
  }

  function cleanupAudio() {
    stopPlayback();
    try { if (processorNode) processorNode.onaudioprocess = null; } catch { /* ignore */ }
    try { processorNode?.disconnect(); } catch { /* ignore */ }
    try { sourceNode?.disconnect(); } catch { /* ignore */ }
    try { silentGain?.disconnect(); } catch { /* ignore */ }
    processorNode = null;
    sourceNode = null;
    silentGain = null;
    if (audioCtx) {
      try { audioCtx.close?.(); } catch { /* ignore */ }
      audioCtx = null;
    }
  }

  const readyPromise = new Promise((resolve, reject) => {
    let settled = false;
    const onWsOpen = () => {
      if (closed) {
        try { ws.close(); } catch { /* ignore */ }
        return;
      }
      Promise.resolve(startCapture()).then(() => {
        if (closed || settled) return;
        settled = true;
        try { onOpen(); } catch { /* ignore */ }
        resolve();
      }, (err) => {
        if (!settled) {
          settled = true;
          closed = true;
          cleanupAudio();
          try { ws.close(1000); } catch { /* ignore */ }
          reject(err instanceof Error ? err : new Error('live_audio_capture_unavailable'));
        }
      });
    };
    const onWsMessage = (event) => {
      if (closed) return;
      const data = event?.data;
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        playPcm(data);
      }
    };
    const onWsError = (err) => {
      if (!settled) {
        settled = true;
        cleanupAudio();
        reject(new Error('live_ws_fallback_failed'));
      }
      if (!closed) {
        try { onError(err); } catch { /* ignore */ }
      }
    };
    const onWsClose = (event) => {
      if (!settled) {
        settled = true;
        cleanupAudio();
        reject(new Error('live_ws_fallback_closed'));
      }
      cleanupAudio();
      if (!closed) {
        closed = true;
        try { onClose(event); } catch { /* ignore */ }
      }
    };
    ws.addEventListener('open', onWsOpen);
    ws.addEventListener('message', onWsMessage);
    ws.addEventListener('error', onWsError);
    ws.addEventListener('close', onWsClose);
  });

  return {
    ready: readyPromise,
    stopPlayback,
    close() {
      if (closed) return;
      closed = true;
      cleanupAudio();
      try { ws.close(1000); } catch { /* ignore */ }
    },
    get closed() { return closed; },
  };
}
