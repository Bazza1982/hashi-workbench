import { RemoteDesktopFrameDecoder, RemoteDesktopStreamTransport, remoteDesktopStreamUrl } from './remoteDesktopStream.js';
import { decodeVideoFrame, isVideoFrameType, resolveSupportedVideoDecoders, RemoteDesktopVideoDecoder } from './remoteDesktopVideoDecoder.js';
import { createBrowserCorrelationId } from '../../browserId.js';
import { operationFailureDetails } from '../../../shared/operation_failure_contract.js';

function remoteDesktopClientId() {
  return createBrowserCorrelationId('desktop');
}
export function createRemoteDesktopApi({
  connectionId,
  fetchImpl = globalThis.fetch,
  clientId = remoteDesktopClientId(),
  WebSocketImpl = globalThis.WebSocket,
  location = globalThis.location,
  streamFactory = options => new RemoteDesktopStreamTransport(options),
  decoderFactory = () => new RemoteDesktopFrameDecoder(),
  videoDecoderFactory = () => new RemoteDesktopVideoDecoder(),
}) {
  let key = '';
  let targetConnection = connectionId;
  let capabilitiesPromise = null;
  async function capabilities() {
    if (capabilitiesPromise) return capabilitiesPromise;
    capabilitiesPromise = (async () => {
      const abort = new AbortController();
      const deadline = setTimeout(() => abort.abort(), 8000);
      try {
        const response = await fetchImpl('/api/remotedesktop/capabilities', {
          credentials: 'same-origin', cache: 'no-store', signal: abort.signal,
        });
        if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) throw new Error('desktop_stream_unavailable');
        const body = await response.json();
        if (!body.ok || !Array.isArray(body.transports)) throw new Error('desktop_stream_unavailable');
        return body;
      } catch {
        capabilitiesPromise = null;
        throw Object.assign(new Error('desktop_stream_unavailable'), { layer: 'transport', retryable: true });
      } finally { clearTimeout(deadline); }
    })();
    return capabilitiesPromise;
  }
  const request = async function request(operation, value = {}, { signal, keepalive = false } = {}) {
    // Decoder capability is meaningful for the GPU tier alone: every other tier
    // must send exactly the request it sent before, or older backends reject it.
    const decoders = operation === 'frame' && value?.engine_mode === 'gpu_video' && !value.video
      ? await resolveSupportedVideoDecoders() : [];
    if (decoders.length) value = { ...value, video: { decoders } };
    const abort = new AbortController();
    const cancel = () => abort.abort();
    if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
    const deadline = setTimeout(cancel, 8000);
    try {
    const response = await fetchImpl('/api/remotedesktop/operation', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', keepalive,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation, connection_id: targetConnection, connection_key: key, client_id: clientId,
        // This fallback has no patch decoder, so upstream answers every change
        // with a whole keyframe -- but it keeps its cursor, so an unchanged
        // screen returns 204 instead of re-sizing and re-sending a JPEG.
        ...(operation === 'frame' ? { ...value, after_frame: String(value.after_frame || '').slice(0, 160) } : value) }),
      signal: abort.signal,
    });
    if (operation === 'frame' && [200, 204].includes(response.status)) {
      let meta; try { meta = JSON.parse(response.headers.get('x-desktop-meta')); } catch {}
      // 2a marks the first decodable frame with X-Desktop-Keyframe and the meta
      // body does not carry it, so the decoder waits forever without this header.
      if (meta && response.headers.get('x-desktop-keyframe') === '1') meta.keyframe = true;
      if (!meta?.frame_id || !meta?.view_revision || !(meta.width > 0 && meta.width <= 1600) || !(meta.height > 0 && meta.height <= 900) || !Number.isFinite(meta.age_ms)) throw new Error('desktop_invalid_frame');
      const contentType = response.headers.get('content-type') || '';
      if (isVideoFrameType(contentType)) {
        const bytes = response.status === 200 ? new Uint8Array(await response.arrayBuffer()) : new Uint8Array(0);
        const decoded = await decodeVideoFrame({ contentType, bytes, meta, decoder: videoDecoder() });
        return decoded || { meta, blob: null };
      }
      const blob = response.status === 200 ? await response.blob() : null;
      // A source-side frame arrives as one binary bundle, so both the JPEG
      // of a Classic capture and the tiles/keyframe bundle of the Turbo tier
      // are legitimate payloads for the same read.
      const bundle = meta.encoding === 'tiles' || meta.encoding === 'keyframe';
      const acceptable = blob && (blob.type.startsWith('image/jpeg')
        || (bundle && blob.type.startsWith('application/octet-stream')));
      if (blob && (blob.size > 524288 || !acceptable)) throw new Error('desktop_invalid_frame');
      // A 204 answer is a static receipt: it keeps the HUD clock honest but is
      // not a displayed frame, exactly like a WebSocket unchanged receipt.
      // A binary patch package is how #380 answers the Turbo tier; a Classic
      // capture answers a JPEG even when it labels a whole keyframe. The
      // content type is therefore the only honest capability evidence.
      const pkg = Boolean(bundle && blob && blob.type.startsWith('application/octet-stream'));
      return { meta, blob, visible: response.status !== 204, package: pkg };
    }
    if (!(response.headers.get('content-type') || '').includes('application/json')) {
      const signIn = [401,403].includes(response.status) || (response.redirected && (response.headers.get('content-type') || '').includes('text/html'));
      const idempotentControl = operation === 'control' && ['heartbeat', 'release'].includes(value?.mode);
      const transientProxy = !signIn && [502, 503, 504, 520, 522, 524, 530].includes(response.status)
        && (['targets', 'frame', 'previews'].includes(operation) || idempotentControl);
      throw Object.assign(new Error(signIn ? 'desktop_sign_in_required' : 'desktop_upstream_invalid'), {
        status:response.status, layer:signIn ? 'access' : 'transport', retryable:transientProxy });
    }
    const body = await response.json();
    const code = ['canvas_origin_denied', 'workbench_origin_denied'].includes(body.error_code) ? 'desktop_origin_denied' : body.error_code;
    if (!response.ok || !body.ok) throw Object.assign(new Error(code || 'desktop_unavailable'), {
      status:response.status,layer:body.layer,reason:body.reason,retryable:body.retryable === true,
      failureDetail:operationFailureDetails(body) });
    if (body.connection_key) key = body.connection_key;
    if (body.connection_id) targetConnection = body.connection_id;
    return body;
    } catch (error) {
      if (error.message?.startsWith('desktop_')) throw error;
      const idempotentControl = operation === 'control' && ['heartbeat', 'release'].includes(value?.mode);
      const retryable = (['targets','frame','previews'].includes(operation) || idempotentControl) && !signal?.aborted;
      throw Object.assign(new Error(retryable ? 'desktop_connection_unavailable' : 'desktop_outcome_unknown'), {
        layer:'transport',retryable });
    } finally { clearTimeout(deadline); signal?.removeEventListener('abort', cancel); }
  };
  let videoInstance = null;
  const videoDecoder = () => (videoInstance ||= videoDecoderFactory());
  request.videoDecoder = videoDecoder;
  request.capabilities = capabilities;
  request.openStream = async ({ sessionId, refreshProfile = 'auto', engine = 'classic', afterFrame = '', onFrame, onError, onStatus, onEngine }) => {
    const supported = await capabilities();
    if (!supported.transports.includes('websocket') || typeof WebSocketImpl !== 'function' || !key) {
      throw Object.assign(new Error('desktop_stream_unavailable'), { layer: 'transport', retryable: true });
    }
    const frameDecoder = decoderFactory();
    // The GPU tier arrives as H.264/HEVC access units: hand the frame decoder the
    // same browser VideoDecoder the HTTP path uses so one code path decodes both.
    frameDecoder.videoDecoder = videoDecoder();
    const transport = streamFactory({ WebSocketImpl, url: remoteDesktopStreamUrl(location), decoder: frameDecoder });
    await transport.start({ connectionId: targetConnection, connectionKey: key, clientId, sessionId,
      refreshProfile, engine, afterFrame, onFrame, onError, onStatus, onEngine });
    return transport;
  };
  const clipboardFailure = async response => {
    let body = {};
    try { body = await response.json(); } catch { body = {}; }
    const code = typeof body.error_code === 'string' && /^desktop_[a-z0-9_]{1,80}$/.test(body.error_code)
      ? body.error_code : 'desktop_clipboard_failed';
    const error = new Error(code);
    error.layer = 'transport';
    error.status = response.status;
    error.retryable = response.status >= 500;
    throw error;
  };
  const clipboardPost = async (path, payload, { signal } = {}) => {
    const response = await fetchImpl(path, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connection_id: targetConnection, connection_key: key, client_id: clientId, ...payload }),
    });
    if (!response.ok) return clipboardFailure(response);
    return await response.json();
  };
  // Text and pictures are JSON; a file goes up as its own bytes because a 50 MB
  // picture-grade payload must never be base64-inflated through the browser.
  request.clipboardPush = (payload, options) => clipboardPost('/api/remotedesktop/clipboard/push', payload, options);
  request.clipboardPull = (payload = {}, options) => clipboardPost('/api/remotedesktop/clipboard/pull', payload, options);
  request.clipboardPushFile = async ({ name, blob, session_id, lease_id, auto_paste = false } = {}, { signal } = {}) => {
    const query = new URLSearchParams({ connection_id: targetConnection, connection_key: key, client_id: clientId,
      session_id, lease_id, name, auto_paste: auto_paste ? 'true' : 'false' });
    const response = await fetchImpl(`/api/remotedesktop/clipboard/push?${query}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/octet-stream' }, body: blob,
    });
    if (!response.ok) return clipboardFailure(response);
    return await response.json();
  };
  return request;
}

/** @deprecated Use createRemoteDesktopApi. */
export const createDesktopApi = createRemoteDesktopApi;
