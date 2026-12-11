/** Remote Desktop projection over the existing authenticated HASHI gateway. */
import { readBoundedResponse } from './bounded_response.js';
import { operationFailureDetails } from '../shared/operation_failure_contract.js';
import { monitorPreviewOptions, monitorPreviewResult } from '../shared/remote_desktop_preview_contract.js';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const FRAME_ENGINES = ['classic', 'turbo_tiles', 'gpu_video'];
const OPS = new Set(['targets', 'open', 'frame', 'previews', 'view', 'control', 'input', 'close']);
// Stable target identity is compared BY VALUE on the pin fields only. HASHI
// now returns supported_actions arrays; arrays and nested objects are never
// reference-compared, so a normal JSON round-trip (client -> open) cannot be
// misread as a target change.
const TARGET_IDENTITY_FIELDS = ['instance_id', 'capability_id', 'device_id', 'user_session_id', 'worker_generation', 'physical_host_id', 'interactive_session_id'];
const sameTargetIdentity = (a, b) => Boolean(a && b)
  && TARGET_IDENTITY_FIELDS.every(field => (a[field] ?? null) === (b[field] ?? null));
const FIELDS = new Set(['operation', 'connection_id', 'connection_key', 'client_id', 'session_id', 'target', 'options', 'after_frame', 'refresh_profile', 'mode', 'lease_id', 'event', 'revalidate', 'patch_capable', 'engine_mode', 'video', 'max_width', 'max_height']);
const fail = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }); };

// Source-side diff payload: contiguous JPEG patches that tile the frame and
// account for exactly the bytes that arrived. Anything else is rejected
// instead of being handed to the browser decoder.
function validPatchPayload(meta, length) {
  if (!Array.isArray(meta?.patches)) return false;
  // #380 answers the Turbo first frame with the same binary bundle it
  // uses for deltas: one whole-frame rectangle carried as "keyframe".
  // Both shapes are the source-side transport talking; anything else is
  // still refused rather than handed to the browser decoder.
  const whole = meta.encoding === 'keyframe';
  if (!whole && meta.encoding !== 'tiles') return false;
  if (!meta.patches.length || meta.patches.length > 24) return false;
  if (!Number.isInteger(meta.payload_length) || meta.payload_length !== length) return false;
  if (whole && (meta.patches.length !== 1
      || meta.patches[0]?.x !== 0 || meta.patches[0]?.y !== 0
      || meta.patches[0]?.width !== meta.width
      || meta.patches[0]?.height !== meta.height)) return false;
  let offset = 0;
  for (const patch of meta.patches) {
    const numbers = [patch?.x, patch?.y, patch?.width, patch?.height, patch?.offset, patch?.length];
    if (!numbers.every(Number.isInteger)) return false;
    if (patch.width <= 0 || patch.height <= 0 || patch.length <= 0) return false;
    if (patch.x < 0 || patch.y < 0 || patch.x + patch.width > meta.width || patch.y + patch.height > meta.height) return false;
    if (patch.offset !== offset || patch.mime !== 'image/jpeg') return false;
    offset += patch.length;
  }
  return offset === length;
}
export function prepareRemoteDesktop(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !FIELDS.has(k)) || !OPS.has(body.operation)) fail('desktop_invalid_request');
  // A resolution preset travels with the frame: both bounds together, inside
  // the range the local capture can actually produce. One bound alone would
  // silently stretch the picture, so it is a bad request.
  if (body.max_width !== undefined || body.max_height !== undefined) {
    const bounded = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
    if (body.operation !== 'frame' || !bounded(body.max_width, 320, 3840) || !bounded(body.max_height, 240, 2160)) fail('desktop_invalid_request');
  }
  for (const key of ['client_id', 'connection_id']) if (!ID.test(body[key] || '')) fail('desktop_invalid_request');
  if (!['targets', 'open'].includes(body.operation) && !ID.test(body.session_id || '')) fail('desktop_invalid_session');
  if (body.refresh_profile !== undefined && (body.operation !== 'frame' || !['standard', 'smooth', 'ultra_smooth'].includes(body.refresh_profile))) fail('desktop_invalid_request');
  // The capture tier only exists on a frame request, and only the tiers
  // this build knows: an unknown value is a bad request, not a passthrough.
  if (body.engine_mode !== undefined
      && (body.operation !== 'frame' || !FRAME_ENGINES.includes(body.engine_mode)))
    fail('desktop_invalid_request');
  if (body.revalidate !== undefined && typeof body.revalidate !== 'boolean') fail('desktop_invalid_request');
  if (body.patch_capable !== undefined && typeof body.patch_capable !== 'boolean') fail('desktop_invalid_request');
  // Decoder capability belongs to the GPU tier alone: every other tier must keep
  // sending exactly the bytes it sent before, or older backends reject the poll.
  if (body.video !== undefined) {
    const decoders = body.video?.decoders;
    if (body.engine_mode !== 'gpu_video' || !Array.isArray(decoders) || decoders.length > 8
        || decoders.some(d => typeof d !== 'string' || !/^[A-Za-z0-9.]{1,40}$/.test(d)))
      fail('desktop_invalid_request');
  }
  if (body.operation !== 'targets' && !/^[a-f0-9]{64}$/.test(body.connection_key || '')) fail('desktop_connection_changed', 409);
  // Patch capability applies to the local Worker. The HASHI gateway schema
  // does not accept this field.
  const payload = { ...body }; delete payload.connection_id; delete payload.connection_key; delete payload.revalidate; delete payload.patch_capable;
  if (body.operation === 'previews') {
    try { payload.options = monitorPreviewOptions(body.options); } catch { fail('desktop_invalid_request'); }
  }
  return payload;
}
export function createRemoteDesktopProxy({ registry, gateway, connectionKeyFor, installation, localBackend = null, enabled = false, allowExternal = true,
  debugLog = globalThis[Symbol.for('hashi.workbench.observability.log')] }) {
  return async (req, res) => {
    let selectedConnection;
    const logFailure = (code, layer, status) => {
      // Only bounded public diagnostics. Desktop images, text, leases and keys remain private.
      try { debugLog?.record('desktop.operation.failed', {
        operation:OPS.has(req.body?.operation) ? req.body.operation : 'invalid',
        connection_id:ID.test(selectedConnection?.id || '') ? selectedConnection.id : '',
        error_code:code,layer,http_status:status,
      }); } catch { /* Optional logging must never change the request outcome. */ }
    };
    res.set('Cache-Control', 'no-store, private').set('Pragma', 'no-cache').set('X-Content-Type-Options', 'nosniff');
    try {
      if (!(typeof enabled === 'function' ? enabled() : enabled)) fail(installation?.error || 'desktop_disabled', 404);
      if (req.get('sec-fetch-site') === 'cross-site' || !(req.get('content-type') || '').toLowerCase().startsWith('application/json')) fail('desktop_forbidden', 403);
      // Desktop opt-in uses the existing protected Workbench ingress for both
      // local and external clients. An explicit opt-out can still block external use.
      const external = Boolean(req.get('x-forwarded-host')) || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.get('host') || '');
      if (external && !allowExternal) fail('desktop_external_disabled', 403);
      const body = prepareRemoteDesktop(req.body);
      const local = Boolean(localBackend && req.body.connection_id === 'local-desktop');
      const binding = installation && (local || !localBackend)
        ? await installation.resolve(body.operation, { revalidate: req.body.revalidate === true })
        : null;
      const connection = local ? binding?.connection : (binding?.connection || registry.get(req.body.connection_id));
      selectedConnection = connection;
      if (!connection?.enabled) fail('desktop_connection_unavailable', 503);
      const key = local ? installation.key : connectionKeyFor(connection, gateway.fromInstance);
      if (req.body.operation !== 'targets' && req.body.connection_key !== key) fail('desktop_connection_changed', 409);
      // The desktop session is explicitly bound to its own connection_id
      // and connection_key above. A change to the CHAT active Backend must
      // never invalidate this independent desktop target.
      if (binding && body.operation === 'open' && !sameTargetIdentity(body.target, binding.target)) fail('desktop_target_changed',409);
      const upstream = local ? await localBackend.request({ ...body, patch_capable: req.body.patch_capable === true }, binding) : await gateway.request('/api/v1/desktop/operation', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, image/jpeg' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(6500),
      }, connection.id);
      const data = await readBoundedResponse(upstream, { maxBytes: 2097152, timeoutMs: 6500 });
      if (body.operation === 'frame' && [200, 204].includes(upstream.status)) {
        const raw = upstream.headers.get('x-desktop-meta');
        if (!raw || raw.length > 8192) fail('desktop_invalid_frame', 502);
        let meta; try { meta = JSON.parse(raw); } catch { fail('desktop_invalid_frame', 502); }
        if (!ID.test(meta.frame_id || '') || !ID.test(meta.view_revision || '') || !Number.isFinite(meta.age_ms)
            || !(meta.width > 0 && meta.width <= 3840) || !(meta.height > 0 && meta.height <= 2160)) fail('desktop_invalid_frame', 502);
        const contentType = upstream.headers.get('content-type') || '';
        const patches = contentType.startsWith('application/octet-stream');
        const video = /^video\/(h264|h265|hevc)$/i.test(contentType.split(';')[0].trim());
        if (upstream.status === 200) {
          if (contentType.startsWith('image/jpeg')) {
            if (data[0] !== 255 || data[1] !== 216) fail('desktop_invalid_frame', 502);
          } else if (video) {
            if (!data.length) fail('desktop_invalid_frame', 502);
          } else if (patches) {
            // Source-side diff: the payload is a run of JPEG patches that must
            // tile the frame and account for every declared byte.
            if (!validPatchPayload(meta, data.length)) fail('desktop_invalid_frame', 502);
          } else fail('desktop_invalid_frame', 502);
        }
        res.set('X-Desktop-Meta', raw);
        // 2a marks the first decodable frame with X-Desktop-Keyframe; without it the
        // browser decoder waits forever, so the proxy must not drop the header.
        const keyframe = upstream.headers.get('x-desktop-keyframe');
        if (keyframe === '1' || keyframe === 'true') res.set('X-Desktop-Keyframe', '1');
        if (upstream.status === 204) return res.status(204).end();
        return res.status(200)
          .type(video ? contentType.split(';')[0].trim() : patches ? 'application/octet-stream' : 'image/jpeg')
          .send(data);
      }
      if (!(upstream.headers.get('content-type') || '').includes('application/json')) fail('desktop_upstream_invalid', 502);
      let result; try { result = JSON.parse(data); } catch { fail('desktop_upstream_invalid', 502); }
      if (!upstream.ok || result.ok !== true) {
        const code = /^desktop_[a-z0-9_]{1,80}$/.test(result.error_code || '') ? result.error_code : 'desktop_unavailable';
        const layer = ['windows','hashi','transport','worker'].includes(result.layer) ? result.layer : 'hashi';
        const status = upstream.status >= 400 ? upstream.status : 502;
        logFailure(code,layer,status);
        const idempotentControl = body.operation === 'control' && ['heartbeat', 'release'].includes(body.mode);
        const reads = ['targets', 'frame', 'previews'].includes(body.operation);
        return res.status(status).json({ ok: false, error_code:code,layer,
          ...operationFailureDetails(result),
          // HTTP retry propagation is limited to idempotent requests: reads
          // and control heartbeats/releases. Input and control acquisition
          // are never auto-replayed.
          reason:code,retryable:result.retry_safe !== false && (reads || idempotentControl) && (result.retryable === true ||
            status === 503 && ['desktop_unavailable','desktop_worker_unavailable','desktop_secure_host_unavailable','desktop_worker_failed','desktop_capture_unavailable','desktop_capture_failed','desktop_frame_too_large','desktop_invalid_frame','desktop_invalid_size','desktop_stale_frame','desktop_session_expired','desktop_session_limit','desktop_outcome_unknown','desktop_control_busy','desktop_locked'].includes(code)) });
      }
      if (body.operation === 'previews') {
        let preview;
        try { preview = monitorPreviewResult(result, body.options); } catch { fail('desktop_invalid_preview', 502); }
        return res.json({ ok: true, ...preview, connection_id:connection.id,connection_key:key });
      }
      const allowed = new Set(['ok', 'targets', 'protocol_version', 'session_id', 'binding', 'displays', 'display_revision', 'preview_supported', 'view_sequence_supported', 'view_revision', 'controlling', 'lease_id', 'ttl_ms', 'seq', 'injected', 'ignored', 'closed']);
      return res.json({ ...Object.fromEntries(Object.entries(result).filter(([k]) => allowed.has(k))),
        ...(binding && body.operation === 'targets' ? { targets:[binding.target] } : {}),
        ...(local && body.operation === 'open' && Array.isArray(result.engine_modes)
          ? { engine_modes: FRAME_ENGINES.filter(mode => result.engine_modes.includes(mode)) } : {}),
        connection_id:connection.id,connection_key: key });
    } catch (error) {
      const status = Number(error.status) || 503;
      const code = /^desktop_[a-z0-9_]{1,80}$/.test(error.code || '') ? error.code : 'desktop_outcome_unknown';
      logFailure(code,'workbench',status);
      return res.status(status).json({ ok: false, error_code: code,layer:'workbench',reason:code,
        retryable:['desktop_local_target_unavailable','desktop_not_logged_in','desktop_no_active_session','desktop_probe_failed','desktop_connection_changed','desktop_connection_unavailable','desktop_worker_unavailable','desktop_host_identity_unavailable','desktop_platform_unsupported','desktop_initialization_failed'].includes(code) });
    }
  };
}

/** @deprecated Use the Remote Desktop names. */
export const prepareDesktop = prepareRemoteDesktop;
export const createDesktopProxy = createRemoteDesktopProxy;
