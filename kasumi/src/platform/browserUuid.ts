let fallbackSequence = 0

function formatUuid(bytes: Uint8Array): string {
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** IDs only: never use this compatible fallback for credentials or authorization. */
export function createBrowserUuid(): string {
  const cryptoApi = globalThis.crypto
  if (typeof cryptoApi?.randomUUID === 'function') {
    try {
      return cryptoApi.randomUUID().toLowerCase()
    } catch {
      // Continue through the LAN HTTP compatible path.
    }
  }

  const bytes = new Uint8Array(16)
  if (typeof cryptoApi?.getRandomValues === 'function') {
    try {
      cryptoApi.getRandomValues(bytes)
      return formatUuid(bytes)
    } catch {
      // Restricted legacy environments use the correlation-only fallback.
    }
  }

  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256)
  }
  const timestamp = Date.now()
  for (let index = 0; index < 6; index += 1) {
    bytes[5 - index] ^= Math.floor(timestamp / 2 ** (index * 8)) & 0xff
  }
  fallbackSequence = (fallbackSequence + 1) & 0xffff
  bytes[6] ^= (fallbackSequence >>> 8) & 0xff
  bytes[7] ^= fallbackSequence & 0xff
  return formatUuid(bytes)
}
