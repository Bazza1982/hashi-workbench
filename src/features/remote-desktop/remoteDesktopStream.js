import { decodeVideoFrame } from './remoteDesktopVideoDecoder.js';

const FRAME_BYTES_LIMIT = 2097152;
const FRAME_DIMENSION_LIMITS = { width: 3840, height: 2160 };
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

const desktopError = (code, details = {}) => Object.assign(new Error(code), details);

export function remoteDesktopStreamUrl(location = globalThis.location) {
  if (!location?.host) throw desktopError('desktop_stream_unavailable', { layer: 'transport', retryable: true });
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/remotedesktop/stream`;
}

function validMeta(meta) {
  return meta?.frame_id && meta?.view_revision
    && meta.width > 0 && meta.width <= FRAME_DIMENSION_LIMITS.width
    && meta.height > 0 && meta.height <= FRAME_DIMENSION_LIMITS.height
    && Number.isFinite(meta.age_ms);
}

async function bytesOf(payload) {
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  if (ArrayBuffer.isView(payload)) return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  if (payload?.arrayBuffer) return new Uint8Array(await payload.arrayBuffer());
  return new Uint8Array(0);
}

export class RemoteDesktopFrameDecoder {
  constructor({
    canvasFactory = () => document.createElement('canvas'),
    bitmapFactory = blob => globalThis.createImageBitmap(blob),
    videoDecoder = null,
  } = {}) {
    this.canvas = canvasFactory();
    this.bitmapFactory = bitmapFactory;
    // Set by the API layer: the same browser VideoDecoder the HTTP path uses.
    this.videoDecoder = videoDecoder;
    this.context = this.canvas.getContext('2d', { alpha: false });
    if (!this.context) throw desktopError('desktop_stream_unavailable', { layer: 'workbench', retryable: true });
    this.revision = 0;
    this.viewRevision = '';
    this.videoViewRevision = '';
  }

  reset() {
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.viewRevision = '';
    this.videoViewRevision = '';
  }

  async decode(header, payload) {
    // A GPU-tier frame arrives as one H.264/HEVC access unit rather than a set
    // of JPEG patches; it is decoded here and drawn like a full keyframe so the
    // renderer, multi-screen and fullscreen code stay untouched.
    if (header?.type === 'frame' && header.protocol_version === 1 && header.encoding === 'video') {
      return this.decodeVideoFrame(header, payload);
    }
    if (header?.type !== 'frame' || header.protocol_version !== 1 || !validMeta(header.meta)
        || !['keyframe', 'tiles', 'unchanged'].includes(header.encoding)
        || !Array.isArray(header.patches) || header.patches.length > 24
        || !Number.isInteger(header.payload_length) || header.payload_length < 0 || header.payload_length > FRAME_BYTES_LIMIT) {
      throw desktopError('desktop_invalid_frame');
    }
    const bytes = await bytesOf(payload);
    if (bytes.byteLength !== header.payload_length) throw desktopError('desktop_invalid_frame');
    const { width, height, view_revision: viewRevision } = header.meta;
    if (header.encoding === 'unchanged' && this.videoViewRevision === viewRevision
        && !header.patches.length && !bytes.byteLength) {
      return { visible: false, meta: { ...header.meta, payload_length: 0 },
        transport: 'websocket', effectiveProfile: header.effective_profile };
    }
    if (header.encoding === 'keyframe') {
      this.videoViewRevision = '';
      const patch = header.patches[0];
      if (header.patches.length !== 1 || patch?.x !== 0 || patch?.y !== 0 || patch?.width !== width || patch?.height !== height) {
        throw desktopError('desktop_invalid_frame');
      }
      this.canvas.width = width;
      this.canvas.height = height;
      this.viewRevision = viewRevision;
    } else if (this.canvas.width !== width || this.canvas.height !== height || this.viewRevision !== viewRevision) {
      throw desktopError('desktop_stream_keyframe_required', { layer: 'transport', retryable: true });
    }
    if (header.encoding === 'unchanged' && (header.patches.length || bytes.byteLength)) throw desktopError('desktop_invalid_frame');
    for (const patch of header.patches) {
      const values = [patch.x, patch.y, patch.width, patch.height, patch.offset, patch.length];
      if (values.some(value => !Number.isInteger(value) || value < 0)
          || patch.width < 1 || patch.height < 1
          || patch.x + patch.width > width || patch.y + patch.height > height
          || patch.offset + patch.length > bytes.byteLength || patch.mime !== 'image/jpeg') {
        throw desktopError('desktop_invalid_frame');
      }
      const blob = new Blob([bytes.slice(patch.offset, patch.offset + patch.length)], { type: patch.mime });
      const bitmap = await this.bitmapFactory(blob);
      try { this.context.drawImage(bitmap, patch.x, patch.y, patch.width, patch.height); }
      finally { bitmap?.close?.(); }
    }
    // An `unchanged` receipt is not a new picture: it must not bump the revision
    // (nothing was redrawn) and the HUD must not count it as a visible frame.
    const visible = header.encoding !== 'unchanged';
    if (visible) this.revision += 1;
    return {
      visible,
      // payload_length and encoding live on the frame header, not inside meta;
      // the HUD reads them from here so a received JPEG is never counted as 0 bytes.
      meta: {
        ...header.meta,
        encoding: header.encoding,
        payload_length: header.payload_length,
        transport: 'websocket',
        effective_profile: header.effective_profile,
      },
      frame: { canvas: this.canvas, revision: this.revision },
      transport: 'websocket',
      effectiveProfile: header.effective_profile,
    };
  }

  /** Decode one GPU-tier access unit and draw it full-frame. */
  async decodeVideoFrame(header, payload) {
    const bytes = await bytesOf(payload);
    if (!Number.isInteger(header.payload_length) || bytes.byteLength !== header.payload_length) {
      throw desktopError('desktop_invalid_frame');
    }
    const meta = header.meta || {};
    const { width, height } = meta;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw desktopError('desktop_invalid_frame');
    }
    const result = await decodeVideoFrame({ contentType: meta.content_type, bytes, meta, decoder: this.videoDecoder, returnCanvas: true });
    if (!result?.frame && !result?.blob) {
      // No browser decoder, or this frame did not decode: keep the last picture
      // and hand the tier decision back so the session can drop to tiles.
      this.onEngine?.({ type: 'engine', engine: 'turbo_tiles',
        requested: 'gpu_video', engine_request_id: header.engine_request_id,
        fallback_reason: result?.meta?.video_fallback || 'decode_failed' });
      return null;
    }
    this.videoViewRevision = meta.view_revision;
    let canvas = result.frame?.canvas;
    if (!canvas) {
      const bitmap = await this.bitmapFactory(result.blob);
      try { this.context.drawImage(bitmap, 0, 0, width, height); } finally { bitmap?.close?.(); }
      canvas = this.canvas;
    }
    this.revision += 1;
    return {
      visible: true,
      meta: { ...meta, encoding: 'video', payload_length: header.payload_length,
        transport: 'websocket', effective_profile: header.effective_profile },
      frame: { canvas, revision: this.revision },
      transport: 'websocket',
      effectiveProfile: header.effective_profile,
    };
  }
}

export class RemoteDesktopStreamTransport {
  constructor({
    WebSocketImpl = globalThis.WebSocket,
    url = remoteDesktopStreamUrl(),
    decoder = new RemoteDesktopFrameDecoder(),
    timeoutMs = 8000,
  } = {}) {
    this.WebSocketImpl = WebSocketImpl;
    this.url = url;
    this.decoder = decoder;
    this.timeoutMs = timeoutMs;
    this.operations = new Map();
    this.decodeChain = Promise.resolve();
    this.requestSequence = 0;
    this.frameGeneration = 0;
    this.switchingView = false;
  }

  start(config) {
    if (typeof this.WebSocketImpl !== 'function') return Promise.reject(desktopError('desktop_stream_unavailable', { layer: 'transport', retryable: true }));
    this.config = config;
    this.engine = config.engine || 'classic';
    this.engineRequestId = config.engineRequestId;
    this.decoders = config.decoders || [];
    this.intentional = false;
    // The frame decoder reports a tier it cannot continue on through this hook.
    if (this.decoder) this.decoder.onEngine = config.onEngine;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(this.startTimer);
        if (error) reject(error); else resolve(this);
      };
      const socket = new this.WebSocketImpl(this.url);
      this.socket = socket;
      socket.binaryType = 'arraybuffer';
      this.startTimer = setTimeout(() => {
        finish(desktopError('desktop_stream_unavailable', { layer: 'transport', retryable: true }));
        this.close();
      }, this.timeoutMs);
      socket.onopen = () => {
        socket.send(JSON.stringify({
          type: 'start',
          connection_id: config.connectionId,
          connection_key: config.connectionKey,
          client_id: config.clientId,
          session_id: config.sessionId,
          refresh_profile: config.refreshProfile || 'auto',
          ...(config.engine && config.engine !== 'classic' ? { engine: config.engine } : {}),
          engine_request_id: this.engineRequestId,
          ...(config.decoders?.length ? { decoders: config.decoders } : {}),
          after_frame: config.afterFrame || '',
        }));
      };
      socket.onmessage = event => {
        if (typeof event.data !== 'string') { this.consumeBinary(event.data); return; }
        let message;
        try { message = JSON.parse(event.data); } catch { this.fail(desktopError('desktop_invalid_frame')); return; }
        if (message.type === 'ready') {
          // The server re-based the socket on the new view, so only now is the
          // old baseline gone. A frame that was still in flight belongs to the
          // view the user just left and decodes against that baseline.
          if (this.switchingView) { this.switchingView = false; this.frameGeneration += 1; this.decoder.reset(); }
          this.ready = true; finish(); config.onStatus?.('websocket'); return;
        }
        if (message.type === 'engine') {
          if (message.engine_request_id !== undefined && message.engine_request_id !== this.engineRequestId) return;
          if (message.engine_request_id === undefined && message.engine && message.engine !== this.engine
              && (this.engineRequestId > 0 || message.supported !== false)) return;
          // The server moves this stream to the tier it reports (a refused tier
          // falls back to a lower one) and every later capture on this socket
          // uses it. restart() rebuilds the start payload from this.engine, so
          // keeping the refused tier here would ask for it again on every
          // display switch.
          if (['classic', 'turbo_tiles', 'gpu_video'].includes(message.engine)) this.engine = message.engine;
          this.config.onEngine?.(message); return;
        }
        if (message.type === 'frame') {
          if (message.payload_length > 0) {
            if (this.pendingHeader) { this.fail(desktopError('desktop_invalid_frame')); return; }
            this.pendingHeader = message;
          } else this.consumeFrame(message, new Uint8Array(0));
          return;
        }
        if (message.type === 'operation_result') { this.finishOperation(message); return; }
        if (message.type === 'error') {
          // The server keeps this stream open and retries a busy capture.
          // Treating that transient contention as a disconnect makes other
          // desktop tabs fall back unnecessarily.
          if (message.status === 429 && message.error_code === 'desktop_capture_busy' && message.retryable === true) return;
          const error = desktopError(message.error_code || 'desktop_unavailable', {
            status: message.status, layer: message.layer, retryable: message.retryable === true,
          });
          finish(error); this.fail(error);
        }
      };
      socket.onerror = () => {
        const error = desktopError('desktop_stream_unavailable', { layer: 'transport', retryable: true });
        finish(error); this.fail(error);
      };
      socket.onclose = () => {
        const error = desktopError('desktop_stream_unavailable', { layer: 'transport', retryable: true });
        finish(error);
        if (!this.intentional) this.fail(error);
      };
    });
  }

  consumeBinary(payload) {
    const header = this.pendingHeader;
    this.pendingHeader = null;
    if (!header) { this.fail(desktopError('desktop_invalid_frame')); return; }
    this.consumeFrame(header, payload);
  }

  consumeFrame(header, payload) {
    const generation = this.frameGeneration;
    const currentEngineRequest = () => header.engine_request_id === undefined || header.engine_request_id === this.engineRequestId;
    this.decodeChain = this.decodeChain.then(() => {
      // A frame queued before a view switch is not an error: its baseline is
      // gone, and the restart asks the server for a keyframe anyway.
      if (generation !== this.frameGeneration || !currentEngineRequest()) return null;
      return this.decoder.decode(header, payload);
    }).then(frame => {
      if (this.intentional) return;
      // A frame that did not decode still releases the server's in-flight
      // budget: without the ack the stream stalls after a few failures and the
      // tile frame that would restore the picture never arrives. The last good
      // picture stays on the canvas because nothing is drawn here.
      if (frame && currentEngineRequest()) this.config.onFrame?.({ ...frame, engine: header.engine, engineRequestId: header.engine_request_id });
      if (this.socket?.readyState === 1) this.socket.send(JSON.stringify({ type: 'ack', sequence: header.sequence }));
    }).catch(error => this.fail(error));
  }

  configure(refreshProfile) {
    this.refreshProfile = refreshProfile;
    if (this.ready && this.socket?.readyState === 1) this.socket.send(JSON.stringify({ type: 'configure', refresh_profile: refreshProfile }));
  }

  /** Switch engine tier in place: no reconnect, no new session. */
  configureEngine(engine, decoders = [], engineRequestId = this.engineRequestId) {
    this.engine = engine;
    this.engineRequestId = engineRequestId;
    this.decoders = decoders;
    // The GPU tier has to carry the browser's decoders or the backend has no
    // way to know whether granting a video stream is safe.
    if (this.ready && this.socket?.readyState === 1) {
      this.socket.send(JSON.stringify({ type: 'configure', engine, engine_request_id: engineRequestId, ...(decoders.length ? { decoders } : {}) }));
    }
  }

  /** Re-base the same socket on a new view: the server forgets its frame
   *  cursor and answers with a keyframe. No reconnect, no new session. */
  restart() {
    if (!this.ready || this.socket?.readyState !== 1) return false;
    // The old baseline and any pending header stay until the server confirms the
    // switch with `ready`: a frame (or its payload) still in flight belongs to the
    // view the user just left. Re-basing the decoder now would replay it as a new
    // view frame and close the stream with desktop_stream_keyframe_required.
    this.switchingView = true;
    this.socket.send(JSON.stringify({
      type: 'start', connection_id: this.config.connectionId, connection_key: this.config.connectionKey,
      client_id: this.config.clientId, session_id: this.config.sessionId, after_frame: '',
      refresh_profile: this.refreshProfile || this.config.refreshProfile || 'auto',
      ...(this.engine && this.engine !== 'classic' ? { engine: this.engine } : {}),
      engine_request_id: this.engineRequestId,
      ...(this.engine === 'gpu_video' && this.decoders.length ? { decoders: this.decoders } : {}),
    }));
    return true;
  }

  operation(operation, value = {}) {
    const idempotent = operation === 'control' && ['heartbeat', 'release'].includes(value?.mode);
    if (!this.ready || this.socket?.readyState !== 1 || !['input', 'control'].includes(operation)) {
      return Promise.reject(desktopError('desktop_stream_unavailable', { layer: 'transport', retryable: idempotent }));
    }
    const requestId = `ws-${Date.now().toString(36)}-${(++this.requestSequence).toString(36)}`;
    if (!ID.test(requestId)) return Promise.reject(desktopError('desktop_invalid_request'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.operations.delete(requestId);
        reject(desktopError('desktop_outcome_unknown', { layer: 'transport', retryable: idempotent }));
      }, 8000);
      this.operations.set(requestId, { resolve, reject, timer, idempotent });
      this.socket.send(JSON.stringify({ type: 'operation', request_id: requestId, operation, value }));
    });
  }

  finishOperation(message) {
    const pending = this.operations.get(message.request_id);
    if (!pending) return;
    this.operations.delete(message.request_id);
    clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message);
    else pending.reject(desktopError(message.error_code || 'desktop_outcome_unknown', {
      status: message.status, layer: message.layer,
      retryable: message.retryable === true || (pending.idempotent && [502, 503, 504].includes(message.status)),
    }));
  }

  fail(error) {
    if (this.failed || this.intentional) return;
    this.failed = true;
    for (const pending of this.operations.values()) {
      clearTimeout(pending.timer);
      pending.reject(desktopError('desktop_outcome_unknown', { layer: 'transport', retryable: pending.idempotent === true }));
    }
    this.operations.clear();
    this.config?.onError?.(error);
    try { this.socket?.close(); } catch {}
  }

  close() {
    this.intentional = true;
    clearTimeout(this.startTimer);
    if (this.socket?.readyState === 1) {
      try { this.socket.send(JSON.stringify({ type: 'stop' })); } catch {}
    }
    for (const pending of this.operations.values()) {
      clearTimeout(pending.timer);
      pending.reject(desktopError('desktop_outcome_unknown', { layer: 'transport', retryable: pending.idempotent === true }));
    }
    this.operations.clear();
    try { this.socket?.close(); } catch {}
  }
}
