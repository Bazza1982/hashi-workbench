function localHostname(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) return raw.slice(1, raw.indexOf(']'));
  return raw.split(':')[0];
}

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1']);

function firstForwardedValue(value) {
  return String(value || '').split(',')[0].trim();
}

function requestAuthority(req) {
  return firstForwardedValue(req.get('x-forwarded-host')) || String(req.get('host') || '').trim();
}

function sameRequestOrigin(value, authority, forwardedProtocol = '') {
  if (!value || !authority) return false;
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const protocol = firstForwardedValue(forwardedProtocol).replace(/:$/u, '').toLowerCase();
    if (protocol && `${protocol}:` !== parsed.protocol) return false;
    return parsed.host.toLowerCase() === authority.toLowerCase();
  } catch {
    return false;
  }
}

export function isLocalWorkbenchRequest(req) {
  const directHost = localHostname(req.get('host'));
  const authority = requestAuthority(req);
  const origin = req.get('origin');
  const referer = req.get('referer');
  const fetchSite = String(req.get('sec-fetch-site') || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') return false;

  // Direct local clients remain supported, including non-browser clients that
  // do not send Fetch Metadata. An explicit Origin must still be local.
  if (!req.get('x-forwarded-host') && LOCAL_HOSTNAMES.has(directHost)) {
    if (!origin && !referer) return true;
    try {
      const parsed = new URL(origin || referer);
      return ['http:', 'https:'].includes(parsed.protocol)
        && LOCAL_HOSTNAMES.has(localHostname(parsed.host));
    } catch {
      return false;
    }
  }

  // Phone/tablet traffic arrives through a trusted reverse proxy. Accept only
  // browser requests whose Origin or Referer matches the externally visible
  // authority; Fetch Metadata provides the safe fallback for originless GETs.
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  const forwardedProtocol = req.get('x-forwarded-proto');
  if (origin) return sameRequestOrigin(origin, authority, forwardedProtocol);
  if (referer) return sameRequestOrigin(referer, authority, forwardedProtocol);
  return fetchSite === 'same-origin';
}

/**
 * True when another site did not start this request.
 *
 * This is the narrow CSRF question for a *read-only* route: a top-level
 * navigation (the operator opening the log address in a new tab) carries
 * `Sec-Fetch-Site: none` and often no Origin/Referer at all, so the stricter
 * page-provenance rule above rejects a navigation the operator legitimately
 * started. What must never pass is a request some other site initiated with the
 * operator's cookies attached, so only `cross-site` and a foreign Origin or
 * Referer are refused here; the caller still has to prove identity separately.
 */
export function isSameSiteRequest(req) {
  const fetchSite = String(req.get('sec-fetch-site') || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') return false;
  if (fetchSite === 'same-origin' || fetchSite === 'none') return true;
  const authority = requestAuthority(req);
  const forwardedProtocol = req.get('x-forwarded-proto');
  const origin = req.get('origin');
  if (origin) return sameRequestOrigin(origin, authority, forwardedProtocol);
  const referer = req.get('referer');
  if (referer) return sameRequestOrigin(referer, authority, forwardedProtocol);
  // No browser metadata: an address-bar navigation in an older browser, or a
  // non-browser client. Identity is still required by the route itself.
  return true;
}

/**
 * True when the page asking is the one served on this very machine.
 *
 * `proxied` must be the caller's own forwarded-header verdict: a request that
 * came through any proxy describes the proxy, not the browser, so it can never
 * be a host page however local its socket looks.
 *
 * This is deliberately *not* an authorization decision on its own — a client
 * writes its own Host header. It only decides which viewer may be handed the
 * loopback control handle, whose port is never published off this machine.
 */
export function isHostPageRequest(request, { proxied = false } = {}) {
  if (proxied) return false;
  const host = typeof request.get === 'function' ? request.get('host') : request.headers?.host;
  return LOCAL_HOSTNAMES.has(localHostname(host));
}

function bodyBytes(req) {
  try {
    return Buffer.byteLength(JSON.stringify(req.body || {}), 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

// The outer /api guard also covers the Canvas API mounts. Those keep their
// historical Canvas error semantics; every other surface gets the generic
// Workbench codes (F17).
const CANVAS_API_PREFIXES = ['/api/canvases', '/api/canvas-blueboxes', '/api/canvas-agent'];

export function isCanvasApiPath(value) {
  const path = String(value || '').split('?')[0];
  return CANVAS_API_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

export function createLocalWorkbenchRequestGuard({
  maximumBodyBytes = Number.POSITIVE_INFINITY,
  surface = 'workbench',
} = {}) {
  const errorBodies = (resolved) => (resolved === 'canvas'
    ? {
        origin: { error_code: 'canvas_origin_denied', error: 'Canvas requests must come from this Workbench.' },
        limit: { error_code: 'canvas_limit_exceeded', error: 'Canvas request is too large.' },
      }
    : {
        origin: { error_code: 'workbench_origin_denied', error: 'Requests must come from this Workbench.' },
        limit: { error_code: 'workbench_limit_exceeded', error: 'Workbench request is too large.' },
      });
  return function localWorkbenchRequestGuard(req, res, next) {
    const bodies = errorBodies(typeof surface === 'function' ? surface(req) : surface);
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    if (!isLocalWorkbenchRequest(req)) {
      return res.status(403).json({ ok: false, ...bodies.origin });
    }
    if (Number.isFinite(maximumBodyBytes) && bodyBytes(req) > maximumBodyBytes) {
      return res.status(413).json({ ok: false, ...bodies.limit });
    }
    return next();
  };
}
