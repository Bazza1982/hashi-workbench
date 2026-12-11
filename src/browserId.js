let fallbackSequence = 0;

function uuidFromBytes(bytes) {
  const value = Uint8Array.from(bytes);
  value[6] = (value[6] & 0x0f) | 0x40;
  value[8] = (value[8] & 0x3f) | 0x80;
  const hex = Array.from(value, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Browser-safe correlation UUID.
 *
 * `crypto.randomUUID` is restricted to secure contexts, while
 * `crypto.getRandomValues` remains available to ordinary LAN HTTP pages. The
 * final fallback is only for opaque correlation and idempotency labels; it is
 * never suitable for credentials or access decisions.
 */
export function createBrowserUuid({
  cryptoApi = globalThis.crypto,
  now = () => Date.now(),
  random = () => Math.random(),
} = {}) {
  if (typeof cryptoApi?.randomUUID === 'function') {
    try {
      const value = cryptoApi.randomUUID();
      if (typeof value === 'string' && value) return value.toLowerCase();
    } catch {
      // Continue through the compatible paths.
    }
  }

  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === 'function') {
    try {
      cryptoApi.getRandomValues(bytes);
      return uuidFromBytes(bytes);
    } catch {
      // Restricted and test environments may expose a throwing crypto shim.
    }
  }

  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.max(0, Math.min(0.999999999999, Number(random()) || 0)) * 256);
  }
  const timestamp = Math.max(0, Math.trunc(Number(now()) || 0));
  for (let index = 0; index < 6; index += 1) {
    bytes[5 - index] ^= Math.floor(timestamp / (2 ** (index * 8))) & 0xff;
  }
  fallbackSequence = (fallbackSequence + 1) & 0xffff;
  bytes[6] ^= (fallbackSequence >>> 8) & 0xff;
  bytes[7] ^= fallbackSequence & 0xff;
  return uuidFromBytes(bytes);
}

export function createCompactBrowserId(options) {
  return createBrowserUuid(options).replaceAll('-', '');
}

export function createBrowserCorrelationId(prefix, options) {
  const normalized = String(prefix || 'id').replace(/[^A-Za-z0-9_.:-]/g, '-').slice(0, 80) || 'id';
  return `${normalized}-${createBrowserUuid(options)}`;
}
