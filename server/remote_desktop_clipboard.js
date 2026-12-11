/** Bidirectional clipboard relay over the existing authenticated HASHI gateway. */
import { readBoundedResponse } from './bounded_response.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const TEXT_MAX = 256 * 1024;
const IMAGE_MAX = 10 * 1024 * 1024;
const FILE_MAX = 50 * 1024 * 1024;
// A 10 MB picture becomes ~13.4 MB of base64 plus the JSON envelope.
const PULL_MAX = 20 * 1024 * 1024;
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

const fail = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }); };
const identity = value => (typeof value === 'string' && ID.test(value) ? value : '');
const truthy = value => value === true || ['1', 'true', 'yes'].includes(String(value ?? '').trim().toLowerCase());

// The remote side writes this name into Downloads\HASHI-Transfer, so it has to
// be one plain segment: no separators, no traversal, no device names.
function fileName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 200) return '';
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) return '';
  if (name === '.' || name === '..' || /[. ]$/.test(name)) return '';
  if (DEVICE_NAME.test(name)) return '';
  return name;
}

function clipboardText(value) {
  if (typeof value !== 'string') fail('desktop_clipboard_invalid_text');
  // Text is relayed verbatim -- indentation and a trailing newline included --
  // so only a body with no printable character at all is refused as empty.
  // Only a truly empty string is empty: whitespace is content the user copied.
  if (!value.length) fail('desktop_clipboard_empty');
  if (Buffer.byteLength(value, 'utf8') > TEXT_MAX) fail('desktop_clipboard_too_large', 413);
  return value;
}

// A browser clipboard read hands back a data URL; accept that or bare base64,
// but only for the two formats the remote side can turn into CF_DIB.
function clipboardImage(body) {
  const raw = typeof body.image_base64 === 'string' ? body.image_base64.trim() : '';
  const base64 = raw.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  const mime = typeof body.mime === 'string' ? body.mime.trim().toLowerCase() : '';
  if (!base64 || !['image/png', 'image/jpeg'].includes(mime)) fail('desktop_clipboard_invalid_image');
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length) fail('desktop_clipboard_invalid_image');
  if (bytes.length > IMAGE_MAX) fail('desktop_clipboard_too_large', 413);
  return { image_base64: bytes.toString('base64'), mime };
}

/** Two POST routes under an Existing desktop session; no new port or credential. */
export function createRemoteDesktopClipboard({
  gateway, registry, connectionKeyFor, installation = null, localBackend = null,
  enabled = true, allowExternal = true, fromInstance = '', timeoutMs = 8000,
}) {
  // Same connection, same key, same external rule as the desktop proxy.
  const scope = async (req, input) => {
    if (!(typeof enabled === 'function' ? enabled() : enabled)) fail(installation?.error || 'desktop_disabled', 404);
    if (req.get('sec-fetch-site') === 'cross-site') fail('desktop_forbidden', 403);
    const external = Boolean(req.get('x-forwarded-host')) || !LOOPBACK.test(req.get('host') || '');
    if (external && !allowExternal) fail('desktop_external_disabled', 403);
    // The selected target owns the route, exactly as it does for frames. The
    // installation speaks only for its own local desktop; a named HASHI
    // connection comes from the registry. Resolving the installation first let
    // a pinned local binding validate a remote connection's key, so a valid
    // HASHI target answered 409 and its request never left this machine.
    const local = Boolean(localBackend && input.connection_id === 'local-desktop');
    // A configured HASHI target must not depend on this machine being logged in:
    // resolving the installation first answered 503 desktop_not_logged_in to a
    // perfectly good named connection, and its request never left the machine.
    const named = local ? null : registry.get(input.connection_id) || null;
    const binding = !local && !named && installation
      ? await installation.resolve('clipboard', { revalidate: input.revalidate === true }) : null;
    const connection = local ? null : named || binding?.connection;
    const key = local ? String(installation?.key || '') : connectionKeyFor(connection, fromInstance);
    if (local ? !key : !connection?.enabled) fail('desktop_connection_unavailable', 503);
    // The standalone desktop has no clipboard bridge; say so instead of 404ing upstream.
    if (local) fail('desktop_clipboard_unsupported', 501);
    if (String(input.connection_key || '') !== key) fail('desktop_connection_changed', 409);
    const session_id = identity(input.session_id);
    const client_id = identity(input.client_id);
    const lease_id = identity(input.lease_id);
    if (!session_id || !client_id) fail('desktop_invalid_request');
    if (!lease_id) fail('desktop_clipboard_needs_control', 409);
    return { connection, session_id, client_id, lease_id };
  };

  // A 2xx alone is not a receipt: the remote must say which direction and kind
  // it completed, or the panel would report a write that never happened.
  const answer = async (res, upstream, maxBytes, allow, expected, expect = null) => {
    const data = await readBoundedResponse(upstream, { maxBytes, timeoutMs });
    let payload = {};
    try { payload = data.length ? JSON.parse(data.toString('utf8')) : {}; } catch { fail('desktop_clipboard_invalid_response', 502); }
    res.set('Cache-Control', 'no-store, private');
    if (!upstream.ok || payload.ok === false) {
      const code = /^desktop_[a-z0-9_]{1,80}$/.test(payload.error_code || '') ? payload.error_code : 'desktop_clipboard_failed';
      return res.status(upstream.status >= 400 ? upstream.status : 502).json({ ok: false, error_code: code });
    }
    if (payload.ok !== true || !expected.includes(String(payload.kind || ''))) {
      fail('desktop_clipboard_unconfirmed', 502);
    }
    if (expect) {
      // HASHI confirms a real CF_HDROP write with `complete:true`; a receipt that
      // omits it (or says false) is an unconfirmed or truncated write, and
      // answering ok:true there is exactly the lie this receipt exists to prevent.
      if (expect.complete === true ? payload.complete !== true : payload.complete === false) {
        fail('desktop_clipboard_incomplete_write', 502);
      }
      if (expect.bytes !== undefined && Number(payload.bytes) !== expect.bytes) {
        fail('desktop_clipboard_incomplete_write', 502);
      }
    }
    const result = { ok: true, kind: payload.kind };
    for (const key of allow) if (payload[key] !== undefined) result[key] = payload[key];
    return res.json(result);
  };

  // Text and pictures arrive as JSON; a dropped file arrives as its own bytes
  // with the session identifiers on the query string, exactly as HASHI expects.
  const push = async (req, res) => {
    try {
      const binary = Buffer.isBuffer(req.body);
      const input = binary ? req.query : (req.body && typeof req.body === 'object' ? req.body : {});
      const where = await scope(req, {
        connection_id: input.connection_id, connection_key: input.connection_key,
        session_id: input.session_id, client_id: input.client_id, lease_id: input.lease_id,
        revalidate: truthy(input.revalidate),
      });
      const auto_paste = truthy(input.auto_paste);
      let init;
      if (binary) {
        const name = fileName(input.name);
        if (!name) fail('desktop_clipboard_invalid_name');
        if (!req.body.length || req.body.length > FILE_MAX) fail('desktop_clipboard_too_large', 413);
        const query = new URLSearchParams({ session_id: where.session_id, client_id: where.client_id,
          lease_id: where.lease_id, name, auto_paste: auto_paste ? 'true' : 'false' });
        init = { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: req.body };
        const upstream = await gateway.request(`/api/v1/desktop/clipboard/push?${query}`, init, where.connection.id);
        return await answer(res, upstream, 64 * 1024, ['name', 'bytes', 'auto_paste'], ['file'],
          { bytes: req.body.length, complete: true });
      }
      const body = { session_id: where.session_id, client_id: where.client_id, lease_id: where.lease_id, auto_paste };
      let kind;
      if (input.kind === 'text') { kind = 'text'; body.kind = 'text'; body.text = clipboardText(input.text); }
      else if (input.kind === 'image') { kind = 'image'; body.kind = 'image'; Object.assign(body, clipboardImage(input)); }
      else fail('desktop_clipboard_invalid_kind');
      init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
      const upstream = await gateway.request('/api/v1/desktop/clipboard/push', init, where.connection.id);
      return await answer(res, upstream, 64 * 1024, ['bytes', 'auto_paste'], [kind]);
    } catch (error) {
      return res.status(Number(error.status) || 400).set('Cache-Control', 'no-store, private')
        .json({ ok: false, error_code: Number(error.status) ? error.message : 'desktop_clipboard_failed' });
    }
  };

  const pull = async (req, res) => {
    try {
      const input = req.body && typeof req.body === 'object' ? req.body : {};
      const where = await scope(req, input);
      const init = { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: where.session_id, client_id: where.client_id, lease_id: where.lease_id }) };
      const upstream = await gateway.request('/api/v1/desktop/clipboard/pull', init, where.connection.id);
      return await answer(res, upstream, PULL_MAX, ['text', 'image_base64', 'mime', 'width', 'height', 'files', 'bytes'],
        ['text', 'image', 'files', 'empty', 'too_large']);
    } catch (error) {
      return res.status(Number(error.status) || 400).set('Cache-Control', 'no-store, private')
        .json({ ok: false, error_code: Number(error.status) ? error.message : 'desktop_clipboard_failed' });
    }
  };

  return { push, pull };
}
