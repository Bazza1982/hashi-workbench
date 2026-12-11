import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrowserUuid } from '../../platform/browserUuid'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

afterEach(() => vi.unstubAllGlobals())

describe('browser UUID compatibility', () => {
  it('uses getRandomValues on LAN HTTP where randomUUID is unavailable', () => {
    let seed = 0
    vi.stubGlobal('crypto', {
      getRandomValues(bytes: Uint8Array) {
        for (let index = 0; index < bytes.length; index += 1) bytes[index] = seed++
        return bytes
      },
    })
    const first = createBrowserUuid()
    const second = createBrowserUuid()
    expect(first).toMatch(UUID_V4)
    expect(second).toMatch(UUID_V4)
    expect(second).not.toBe(first)
  })

  it('keeps a correlation-only fallback for restricted legacy browsers', () => {
    vi.stubGlobal('crypto', undefined)
    const first = createBrowserUuid()
    const second = createBrowserUuid()
    expect(first).toMatch(UUID_V4)
    expect(second).toMatch(UUID_V4)
    expect(second).not.toBe(first)
  })
})
