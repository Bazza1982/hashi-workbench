const API_PORT_FALLBACK = '3001'
const FRONTEND_PORTS = new Set(['5173', '5174'])

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '')
}

function getConfiguredApiBase(): string | null {
  const configured = import.meta.env.VITE_KASUMI_API_BASE?.trim()
  return configured ? trimTrailingSlash(configured) : null
}

function inferApiBase(): string {
  if (typeof window === 'undefined') return `http://127.0.0.1:${API_PORT_FALLBACK}`
  const { protocol, hostname, port, origin } = window.location
  if (FRONTEND_PORTS.has(port)) {
    return `${protocol}//${hostname}:${API_PORT_FALLBACK}`
  }
  return origin
}

export function getApiBase(): string {
  return getConfiguredApiBase() ?? inferApiBase()
}

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${getApiBase()}${normalizedPath}`
}

export function mcpEventsUrl(path = '/mcp/events'): string {
  const configured = import.meta.env.VITE_KASUMI_MCP_WS_BASE?.trim()
  const base = configured ? trimTrailingSlash(configured) : getApiBase()
  const url = new URL(path.startsWith('/') ? path : `/${path}`, `${base}/`)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}
