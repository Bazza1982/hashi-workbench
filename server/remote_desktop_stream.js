import { CAPTURE_FAILURE_LIMIT, needsDesktopSession } from '../shared/remote_desktop_recovery.js';
import { WebSocket, WebSocketServer } from 'ws';
import { isLocalWorkbenchRequest } from './local_workbench_request.js';
import { RemoteDesktopFrameEncoder } from './remote_desktop_frame_encoder.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const KEY = /^[a-f0-9]{64}$/;
const PROFILES = new Set(['auto', 'economy', 'standard', 'smooth', 'ultra_smooth']);
// Engine tiers the viewer may ask for. Tiers 2 and 3 are reserved: they are
// listed in the UI but there is no protocol behind them yet.
const ENGINES = new Set(['classic', 'turbo_tiles', 'gpu_video']);
const STREAM_PATH = '/api/remotedesktop/stream';
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const MAX_IN_FLIGHT_PAYLOADS = 2;
const IN_FLIGHT_WAIT_MS = 500;
const MAX_STALL_MS = 15000;
const MAX_MISSED_PONGS = 3;

function requestView(request, body = {}) {
  return {
    body,
    get(name) {
      if (String(name).toLowerCase() === 'content-type') return 'application/json';
      return request.headers[String(name).toLowerCase()] || '';
    },
  };
}

async function invokeProxy(proxy, request, body) {
  const headers = new Map();
  const response = {
    code: 200,
    body: null,
    status(code) { this.code = code; return this; },
    set(name, value) { headers.set(String(name).toLowerCase(), String(value)); return this; },
    type(value) { headers.set('content-type', value); return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
    end() { return this; },
  };
  await proxy(requestView(request, body), response);
  return { status: response.code, headers, body: response.body };
}

function profileDelay(profile, meta) {
  const fallback = profile === 'economy' ? 1000 : profile === 'standard' ? 500
    : profile === 'ultra_smooth' ? 33 : 50;
  const suggested = Number(meta?.next_poll_ms);
  return Math.max(16, Math.min(5000, Number.isFinite(suggested) && suggested >= 0 ? suggested : fallback));
}

function upstreamProfile(profile) {
  return profile === 'smooth' || profile === 'ultra_smooth' ? profile : '';
}

export class RemoteDesktopAutoProfile {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.profile = 'smooth';
    this.changedAt = now();
    this.good = 0;
    this.bad = 0;
  }

  observe({ latencyMs, bufferedBytes = 0 }) {
    const levels = ['economy', 'standard', 'smooth', 'ultra_smooth'];
    const level = levels.indexOf(this.profile);
    // A frame that is merely slow is not an outage. Downshifting needs a
    // sustained stall (six frames over 450 ms or a real send backlog) and a
    // minimum dwell, so a single hiccup no longer drops the session to a
    // one-to-two frame per second slideshow.
    const stalled = bufferedBytes > 768 * 1024 || latencyMs > 450;
    const healthy = bufferedBytes < 96 * 1024 && latencyMs < 150;
    this.bad = stalled ? this.bad + 1 : 0;
    this.good = healthy ? this.good + 1 : 0;
    const dwell = this.now() - this.changedAt;
    if (this.bad >= 6 && dwell >= 1500) {
      this.profile = levels[Math.max(0, level - 1)];
      this.changedAt = this.now();
      this.bad = 0;
      this.good = 0;
    } else if (this.good >= 15 && dwell >= 3000) {
      this.profile = levels[Math.min(levels.length - 1, level + 1)];
      this.changedAt = this.now();
      this.bad = 0;
      this.good = 0;
    }
    return this.profile;
  }
}

/** A frame whose dirty rects were already diffed and encoded at the capture source. */
function sourceFrame(meta, body) {
  if (!meta || !['keyframe', 'tiles'].includes(meta.encoding) || !Array.isArray(meta.patches)) return null;
  const payloadLength = Number(meta.payload_length);
  const payload = body && body.length ? body : null;
  if (!Number.isInteger(payloadLength) || payloadLength < 0) throw Object.assign(new Error('desktop_invalid_frame'), { code: 'desktop_invalid_frame' });
  if ((payload ? payload.length : 0) !== payloadLength) throw Object.assign(new Error('desktop_invalid_frame'), { code: 'desktop_invalid_frame' });
  return {
    // The browser decoder checks header.meta (frame id, view revision, size,
    // age) before it draws anything, so the source-side frame must carry it
    // exactly as the local encoder does.
    header: { type: 'frame', protocol_version: 1, encoding: meta.encoding, meta, patches: meta.patches, payload_length: payloadLength },
    payload,
  };
}

/** A frame the capture side already encoded as H.264/HEVC (GPU tier).
 *  The WS transport forwards the access unit as-is: re-encoding it as a JPEG
 *  patch is what produced 502 desktop_invalid_frame instead of a picture. */
function videoSourceFrame(result) {
  const type = String(result.headers?.get?.('content-type') || '').toLowerCase();
  if (!['video/h264', 'video/h265', 'video/hevc'].includes(type)) return null;
  const payload = result.body && result.body.length ? result.body : null;
  if (!payload) return null;
  let meta;
  try { meta = JSON.parse(result.headers.get('x-desktop-meta') || ''); } catch { return null; }
  if (!meta || typeof meta !== 'object') return null;
  const codec = String(meta.codec || (type === 'video/h264' ? 'h264' : 'hevc')).toLowerCase();
  // 2a marks the first decodable access unit with X-Desktop-Keyframe, and the
  // forwarded meta does not necessarily carry it. A decoder that never sees a
  // keyframe never draws, so read the real header as well as the meta copy.
  const keyframeHeader = String(result.headers?.get?.('x-desktop-keyframe') || '');
  const keyframe = keyframeHeader === '1' || keyframeHeader === 'true' || meta.keyframe === true;
  return {
    header: { type: 'frame', protocol_version: 1, encoding: 'video', patches: [],
      meta: { ...meta, encoding: 'video', content_type: type, codec, keyframe },
      payload_length: payload.length },
    payload,
  };
}

function videoDecoders(engine, decoders) {
  return engine === 'gpu_video' && Array.isArray(decoders)
    ? decoders.filter(codec => typeof codec === 'string' && /^[A-Za-z0-9.]{1,40}$/.test(codec)).slice(0, 8) : [];
}

function validStart(message) {
  return message && message.type === 'start'
    && ID.test(message.connection_id || '')
    && KEY.test(message.connection_key || '')
    && ID.test(message.client_id || '')
    && ID.test(message.session_id || '')
    && PROFILES.has(message.refresh_profile || 'auto')
    && (message.engine === undefined || ENGINES.has(message.engine))
    && (message.after_frame === undefined || message.after_frame === '' || ID.test(message.after_frame));
}

function rejectUpgrade(socket, status = 403) {
  socket.write(`HTTP/1.1 ${status} Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function publicError(result) {
  const body = result.body && typeof result.body === 'object' ? result.body : {};
  return {
    type: 'error',
    status: result.status,
    error_code: /^desktop_[a-z0-9_]{1,80}$/.test(body.error_code || '') ? body.error_code : 'desktop_unavailable',
    layer: ['windows', 'hashi', 'transport', 'workbench'].includes(body.layer) ? body.layer : 'workbench',
    retryable: body.retryable === true,
  };
}

/** Attach the authenticated Remote Desktop data plane to an existing HTTP server. */
export function attachRemoteDesktopStream({ server, proxy, enabled = true, deltaEnabled = true, now = Date.now, random = Math.random }) {
  const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024, perMessageDeflate: false });

  const upgrade = (request, socket, head) => {
    let pathname = '';
    try { pathname = new URL(request.url, 'http://workbench.local').pathname; } catch {}
    if (pathname !== STREAM_PATH) return;
    if (!(typeof enabled === 'function' ? enabled() : enabled) || !isLocalWorkbenchRequest(requestView(request))) {
      rejectUpgrade(socket, 403);
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, ws => webSocketServer.emit('connection', ws, request));
  };
  server.on('upgrade', upgrade);

  webSocketServer.on('connection', (socket, request) => {
    const encoder = new RemoteDesktopFrameEncoder({ now, delta: deltaEnabled });
    const automatic = new RemoteDesktopAutoProfile({ now });
    const sentAt = new Map();
    const unackedPayloads = new Set();
    let base = null;
    let requestedProfile = 'auto';
    let engine = 'classic';
    let engineRequestId;
    let engineRevision = 0;
    // Decoders the browser can start, sent only with the GPU tier.
    let decoders = [];
    let afterFrame = '';
    let generation = 0;
    let timer = null;
    let wake = null;
    let missedPongs = 0;
    let stallStartedAt = 0;
    let frameSequence = 0;
    let inputChain = Promise.resolve();
    // True once a frame proves the capture source diffs and encodes itself.
    let sourceSide = false;

    const send = value => {
      if (socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(value));
      return true;
    };
    const wait = delay => new Promise(resolve => {
      wake = () => { wake = null; timer = null; resolve(); };
      timer = setTimeout(wake, delay);
    });
    const stop = () => { generation += 1; clearTimeout(timer); timer = null; wake?.(); wake = null; unackedPayloads.clear(); stallStartedAt = 0; encoder.reset(); };
    const effectiveProfile = () => requestedProfile === 'auto' ? automatic.profile : requestedProfile;

    const stream = async currentGeneration => {
      let captureFailures = 0;
      while (socket.readyState === WebSocket.OPEN && currentGeneration === generation && base) {
        if (unackedPayloads.size >= MAX_IN_FLIGHT_PAYLOADS || socket.bufferedAmount > MAX_BUFFERED_BYTES / 2) {
          if (!stallStartedAt) stallStartedAt = now();
          if (requestedProfile === 'auto' && socket.bufferedAmount > 256 * 1024) {
            automatic.observe({ latencyMs: Number.POSITIVE_INFINITY, bufferedBytes: socket.bufferedAmount });
          }
          if (now() - stallStartedAt >= MAX_STALL_MS) {
            // Sustained no-progress: close the stalled socket so the client's
            // existing fallback/reconnect path recovers cleanly without faking ACKs.
            try { socket.close(1011, 'desktop_stream_stalled'); } catch { socket.terminate(); }
            return;
          }
          await wait(IN_FLIGHT_WAIT_MS);
          continue;
        }
        stallStartedAt = 0;
        const profile = effectiveProfile();
        const captureRevision = engineRevision;
        const frameBody = {
          operation: 'frame',
          ...base,
          // This transport decodes patches, so it opts in to them; the plain
          // HTTP fallback leaves the flag off and keeps whole frames.
          patch_capable: true,
          // Classic leaves the field off so an older backend never sees an
          // unknown key; the higher tiers must name themselves.
          ...(engine === 'classic' ? {} : { engine_mode: engine }),
          // Decoder capability travels only with the GPU tier.
          ...(engine === 'gpu_video' && decoders.length ? { video: { decoders } } : {}),
          // A source-side capture owns its own delta cursor, so the Workbench
          // encoder no longer forces keyframes on its behalf.
          after_frame: !sourceSide && encoder.needsKeyframe() ? '' : afterFrame,
          ...(upstreamProfile(profile) ? { refresh_profile: upstreamProfile(profile) } : {}),
        };
        const startedAt = now();
        let result;
        try { result = await invokeProxy(proxy, request, frameBody); }
        catch { result = { status: 503, body: { error_code: 'desktop_connection_unavailable', layer: 'workbench', retryable: true }, headers: new Map() }; }
        if (currentGeneration !== generation || socket.readyState !== WebSocket.OPEN) return;
        if (captureRevision !== engineRevision) continue;
        captureFailures = result.status >= 500 ? captureFailures + 1 : 0;
        if (![200, 204].includes(result.status)) {
          // A capture that raced a view switch is not a failure: the switch
          // already happened, so the next round simply captures the new view.
          // Reporting it would close a healthy socket and drop the lease.
          const viewChanged = result.status === 409 && result.body?.error_code === 'desktop_view_changed';
          const retry = viewChanged || result.body?.retryable === true || result.status === 423 || result.status === 429 || result.status >= 500;
          // A backend that predates the Turbo Tiles protocol rejects the
          // engine field. Drop to Classic once, say so, and keep the stream
          // alive instead of failing a healthy socket.
          if (engine !== 'classic' && result.status === 400
              && ['desktop_invalid_request', 'desktop_invalid_operation', 'desktop_unsupported_engine', 'desktop_invalid_fields']
                .includes(result.body?.error_code)) {
            // The GPU tier falls back to Turbo Tiles before Classic: the browser still
            // gets the source-side diff protocol it can already render.
            engine = engine === 'gpu_video' ? 'turbo_tiles' : 'classic';
            decoders = [];
            sourceSide = false; encoder.reset(); afterFrame = '';
            send({ type: 'engine', engine, supported: false, engine_request_id: engineRequestId });
            await wait(200);
            continue;
          }
          // Only the client can discover a replacement session. Retrying
          // this socket's pinned id would keep asking for a dead desktop.
          if (!retry || needsDesktopSession(result.body?.error_code) || captureFailures >= CAPTURE_FAILURE_LIMIT) {
            send(publicError(result));
            return;
          }
          // Keep the stream on contention or an isolated missed capture.
          if (result.status === 423) send(publicError(result));
          // Stagger competing captures so multiple tabs do not retry in lockstep.
          const delay = viewChanged ? 50
            : result.status === 423 ? 2000
            : result.status === 429 && result.body?.error_code === 'desktop_capture_busy'
              ? 150 + Math.floor(random() * 350) : 500;
          await wait(delay);
          continue;
        }
        let meta;
        try { meta = JSON.parse(result.headers.get('x-desktop-meta') || ''); }
        catch { send({ type: 'error', status: 502, error_code: 'desktop_invalid_frame', layer: 'workbench', retryable: false }); return; }
        try {
          let encoded;
          if (result.status === 204) encoded = encoder.unchanged(meta);
          else {
            encoded = videoSourceFrame(result);
            if (encoded) sourceSide = true;
            else {
              encoded = sourceFrame(meta, result.body);
              if (encoded) sourceSide = true;
              else encoded = await encoder.encode(result.body, meta, { profile });
            }
          }
          if (currentGeneration !== generation || socket.readyState !== WebSocket.OPEN) return;
          if (captureRevision !== engineRevision) {
            encoder.reset();
            continue;
          }
          if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
            // Only the local encoder needs a rebuild; a source-side frame is
            // simply dropped and the cursor stays behind for a keyframe.
            if (!sourceSide) encoder.reset();
            await wait(profileDelay(profile, meta));
            continue;
          }
          const sequence = ++frameSequence;
          const timestamp = now();
          const header = { ...encoded.header, sequence, sent_at: timestamp, transport: 'websocket',
            requested_profile: requestedProfile, effective_profile: profile, engine, engine_request_id: engineRequestId };
          if (!send(header)) return;
          if (encoded.payload?.length) {
            socket.send(encoded.payload, { binary: true });
            unackedPayloads.add(sequence);
          }
          sentAt.set(sequence, timestamp);
          while (sentAt.size > 120) sentAt.delete(sentAt.keys().next().value);
          afterFrame = meta.frame_id;
          // Pace from the capture start, not from now: whatever the request
          // already spent is part of the interval.
          const pace = profileDelay(profile, meta);
          await wait(profile === 'ultra_smooth' ? pace : Math.max(0, pace - (now() - startedAt)));
        } catch {
          if (currentGeneration !== generation || socket.readyState !== WebSocket.OPEN) return;
          if (captureRevision !== engineRevision) { encoder.reset(); continue; }
          send({ type: 'error', status: 502, error_code: 'desktop_invalid_frame', layer: 'workbench', retryable: false });
          return;
        }
      }
    };

    socket.on('pong', () => { missedPongs = 0; });
    const heartbeat = setInterval(() => {
      if (missedPongs >= MAX_MISSED_PONGS) { socket.terminate(); return; }
      missedPongs += 1;
      try { socket.ping(); } catch { socket.terminate(); }
    }, 15000);

    socket.on('message', async (raw, binary) => {
      missedPongs = 0;
      if (binary || raw.length > 32 * 1024) { socket.close(1008, 'desktop_invalid_request'); return; }
      let message;
      try { message = JSON.parse(raw.toString('utf8')); } catch { socket.close(1008, 'desktop_invalid_request'); return; }
      if (message.type === 'start') {
        if (!validStart(message)) { socket.close(1008, 'desktop_invalid_request'); return; }
        stop();
        base = { connection_id: message.connection_id, connection_key: message.connection_key,
          client_id: message.client_id, session_id: message.session_id };
        requestedProfile = message.refresh_profile || 'auto';
        engine = message.engine || 'classic';
        engineRequestId = Number.isSafeInteger(message.engine_request_id) ? message.engine_request_id : undefined;
        engineRevision += 1;
        decoders = videoDecoders(engine, message.decoders);
        // Every new transport begins with a keyframe. Reusing the HTTP cursor
        // here could produce a 204 before the delta decoder has a baseline.
        afterFrame = '';
        send({ type: 'ready', protocol_version: 1, transport: 'websocket', engine });
        const currentGeneration = generation;
        void stream(currentGeneration);
        return;
      }
      if (message.type === 'configure' && base && PROFILES.has(message.refresh_profile)) {
        requestedProfile = message.refresh_profile;
        return;
      }
      if (message.type === 'configure' && base && ENGINES.has(message.engine)) {
        // Switching engine keeps the same socket and session; the next frame
        // is a keyframe because the classic/tiles baselines are not shared.
        const id = Number.isSafeInteger(message.engine_request_id) ? message.engine_request_id : undefined;
        if (message.engine !== engine || id !== engineRequestId) {
          engine = message.engine; engineRequestId = id; engineRevision += 1;
          sourceSide = false; encoder.reset(); afterFrame = '';
        }
        decoders = videoDecoders(engine, message.decoders);
        return;
      }
      if (message.type === 'ack' && Number.isInteger(message.sequence)) {
        const wasFull = unackedPayloads.size >= MAX_IN_FLIGHT_PAYLOADS;
        if (unackedPayloads.delete(message.sequence)) stallStartedAt = 0;
        const started = sentAt.get(message.sequence);
        if (started !== undefined) {
          sentAt.delete(message.sequence);
          if (requestedProfile === 'auto') automatic.observe({ latencyMs: Math.max(0, now() - started), bufferedBytes: socket.bufferedAmount });
        }
        if (wasFull && unackedPayloads.size < MAX_IN_FLIGHT_PAYLOADS) {
          clearTimeout(timer);
          wake?.();
        }
        return;
      }
      if (message.type === 'operation' && base && ID.test(message.request_id || '') && ['input', 'control'].includes(message.operation)) {
        const operationBase = { ...base };
        const runOperation = async () => {
          try {
            const result = await invokeProxy(proxy, request, { ...(message.value || {}), operation: message.operation, ...operationBase });
            // A view switch re-bases the frame cursor, not the session: an
            // input or heartbeat already executing still has to answer, or the
            // client reports an unknown outcome and drops a healthy lease.
            if (socket.readyState !== WebSocket.OPEN) return;
            if (result.status >= 200 && result.status < 300 && result.body?.ok === true) {
              send({ type: 'operation_result', request_id: message.request_id, ok: true, ...result.body });
            } else send({ ...publicError(result), type: 'operation_result', request_id: message.request_id, ok: false });
          } catch {
            if (socket.readyState === WebSocket.OPEN) {
              send({ type: 'operation_result', request_id: message.request_id, ok: false,
                status: 503, error_code: 'desktop_outcome_unknown', layer: 'workbench', retryable: false });
            }
          }
        };
        if (message.operation === 'input') inputChain = inputChain.then(runOperation);
        else void runOperation();
        return;
      }
      if (message.type === 'stop') { stop(); base = null; send({ type: 'stopped' }); return; }
      socket.close(1008, 'desktop_invalid_request');
    });
    socket.on('close', () => { stop(); clearInterval(heartbeat); });
    socket.on('error', () => {});
  });

  return {
    disconnectAll(code = 1001, reason = 'desktop_disabled') {
      for (const client of webSocketServer.clients) {
        try { client.close(code, reason); } catch { client.terminate(); }
      }
    },
    close() {
      server.off('upgrade', upgrade);
      for (const client of webSocketServer.clients) client.terminate();
      webSocketServer.close();
    },
  };
}
