import crypto from 'node:crypto';

export const HASHI_AUTH_SCHEME = 'hashi-shared-hmac-v1';

function formEncode(value) {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/gu, '+');
}

export function canonicalRequestTarget(target) {
  const parsed = new URL(String(target || '/'), 'http://workbench.invalid');
  const entries = [...parsed.searchParams.entries()];
  entries.sort(([leftKey, leftValue], [rightKey, rightValue]) => {
    if (leftKey < rightKey) return -1;
    if (leftKey > rightKey) return 1;
    if (leftValue < rightValue) return -1;
    if (leftValue > rightValue) return 1;
    return 0;
  });
  const query = entries
    .map(([key, value]) => `${formEncode(key)}=${formEncode(value)}`)
    .join('&');
  return query ? `${parsed.pathname}?${query}` : parsed.pathname;
}

export function bodyBuffer(body) {
  if (body === undefined || body === null) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  return Buffer.from(String(body), 'utf8');
}

export function buildHashiAuthHeaders({
  sharedToken,
  method,
  target,
  fromInstance = 'WORKBENCH',
  body = Buffer.alloc(0),
  timestamp = Math.floor(Date.now() / 1000),
  nonce = crypto.randomBytes(16).toString('hex'),
}) {
  const token = String(sharedToken || '').trim();
  if (!token) throw new TypeError('HASHI shared token is required');
  const sender = String(fromInstance || '').trim().toUpperCase();
  if (!sender) throw new TypeError('Workbench client identity is required');
  const payload = bodyBuffer(body);
  const payloadHash = crypto.createHash('sha256').update(payload).digest('hex');
  const hmacInput = [
    String(method || 'GET').toUpperCase(),
    canonicalRequestTarget(target),
    sender,
    String(Math.trunc(Number(timestamp))),
    String(nonce || ''),
    payloadHash,
  ].join('\n');
  const digest = crypto.createHmac('sha256', token).update(hmacInput, 'utf8').digest('hex');
  return {
    'X-Hashi-Auth-Scheme': HASHI_AUTH_SCHEME,
    'X-Hashi-Timestamp': String(Math.trunc(Number(timestamp))),
    'X-Hashi-Nonce': String(nonce || ''),
    'X-Hashi-Digest': digest,
    'X-Hashi-From-Instance': sender,
  };
}

/** Verify Remote's nonce-bound JSON response and return its application payload. */
export function readHashiSignedJson(text, { sharedToken, nonce }) {
  // Python signs sorted, compact JSON. Preserve its numeric literals (for
  // example 1.0 in a route timestamp), which a JS number would round-trip as 1.
  const signed = JSON.parse(text, (_key, value, context) => (
    typeof value === 'number' ? JSON.rawJSON(context.source) : value
  ));
  if (!signed || Array.isArray(signed) || typeof signed !== 'object') return null;
  const { response_auth: proof, ...payload } = signed;
  if (proof?.scheme !== 'hashi-shared-response-v1' || proof.request_nonce !== nonce
      || typeof proof.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(proof.digest)) return null;

  function canonical(value) {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (!value || typeof value !== 'object' || JSON.isRawJSON(value)) return JSON.stringify(value);
    return '{' + Object.keys(value).sort()
      .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }

  const expected = crypto.createHmac('sha256', sharedToken).update(nonce + '\n' + canonical(payload)).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(proof.digest, 'hex')) ? JSON.parse(text) : null;
}
