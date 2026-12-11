import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiUrl, getApiBase, mcpEventsUrl } from './base'

const originalLocation = window.location

function setLocation(url: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: new URL(url),
  })
}

describe('api base helpers', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    })
  })

  it('infers api-server port when frontend runs on Vite ports', () => {
    setLocation('http://127.0.0.1:5173/')
    expect(getApiBase()).toBe('http://127.0.0.1:3001')
    expect(apiUrl('/api/health')).toBe('http://127.0.0.1:3001/api/health')
    expect(mcpEventsUrl()).toBe('ws://127.0.0.1:3001/mcp/events')
  })

  it('uses same origin when not on the standalone frontend port', () => {
    setLocation('https://kasumi.example.com/app')
    expect(getApiBase()).toBe('https://kasumi.example.com')
    expect(mcpEventsUrl()).toBe('wss://kasumi.example.com/mcp/events')
  })

  it('honors explicit api and websocket env overrides', () => {
    vi.stubEnv('VITE_KASUMI_API_BASE', 'http://localhost:4000/')
    vi.stubEnv('VITE_KASUMI_MCP_WS_BASE', 'ws://localhost:4001/')
    setLocation('http://127.0.0.1:5173/')
    expect(apiUrl('api/health')).toBe('http://localhost:4000/api/health')
    expect(mcpEventsUrl()).toBe('ws://localhost:4001/mcp/events')
  })
})
