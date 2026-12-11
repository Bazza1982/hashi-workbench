export type HashiArtefactType = 'nexcel' | 'wordo'

export interface HashiArtefactSnapshot {
  artefactId: string
  title: string
  revision: number
  content: string
}

export class HashiArtefactConflictError extends Error {
  readonly currentRevision: number | null

  constructor(message: string, currentRevision: number | null = null) {
    super(message)
    this.name = 'HashiArtefactConflictError'
    this.currentRevision = currentRevision
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1'])
const hostStatus = new Map<string, {
  parentOrigin: string
  ready?: Record<string, unknown>
  selection?: Record<string, unknown>
  type: HashiArtefactType
}>()
let statusResponderInstalled = false

function installStatusResponder(): void {
  if (statusResponderInstalled) return
  statusResponderInstalled = true
  window.addEventListener('message', event => {
    const message = event.data
    if (!message || message.type !== 'hashi:kasumi-status-request') return
    const artefactId = String(message.artefact_id || '')
    const status = hostStatus.get(artefactId)
    if (!status || event.origin !== status.parentOrigin || event.source !== window.parent) return
    if (status.ready) {
      window.parent.postMessage({
        type: 'hashi:kasumi-ready',
        artefact_id: artefactId,
        artefact_type: `kasumi.${status.type}`,
        ...status.ready,
      }, status.parentOrigin)
    }
    if (status.selection) {
      window.parent.postMessage({
        type: 'hashi:kasumi-selection',
        artefact_id: artefactId,
        artefact_type: `kasumi.${status.type}`,
        selection: status.selection,
      }, status.parentOrigin)
    }
  })
}

function localOrigin(raw: string | undefined, fallback: string): string {
  const value = String(raw || fallback).trim()
  const parsed = new URL(value, fallback)
  if (parsed.protocol !== 'http:' || !LOOPBACK.has(parsed.hostname)) {
    throw new Error('HASHI artefact host must use a loopback HTTP origin')
  }
  return parsed.origin
}

export class HashiArtefactHost {
  readonly artefactId: string
  readonly hostOrigin: string
  readonly parentOrigin: string
  readonly type: HashiArtefactType

  constructor({
    artefactId,
    hostApi,
    parentOrigin,
    type,
  }: {
    artefactId: string
    hostApi?: string
    parentOrigin?: string
    type: HashiArtefactType
  }) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(artefactId)) {
      throw new Error('HASHI artefact id is invalid')
    }
    this.artefactId = artefactId
    this.type = type
    this.hostOrigin = localOrigin(hostApi, window.location.origin)
    this.parentOrigin = localOrigin(parentOrigin, window.location.origin)
    installStatusResponder()
    hostStatus.set(this.artefactId, {
      ...(hostStatus.get(this.artefactId) || {}),
      parentOrigin: this.parentOrigin,
      type: this.type,
    })
  }

  private endpoint(): string {
    return `${this.hostOrigin}/api/artefacts/kasumi-${this.type}/${encodeURIComponent(this.artefactId)}`
  }

  async load(): Promise<HashiArtefactSnapshot> {
    const response = await fetch(this.endpoint(), { cache: 'no-store' })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(body?.error || `HASHI artefact load failed (${response.status})`)
    }
    const artefact = body?.data?.artefact || {}
    return {
      artefactId: this.artefactId,
      title: String(artefact.title || (this.type === 'wordo' ? 'Untitled document' : 'Untitled workbook')),
      revision: Number.isSafeInteger(Number(artefact.revision)) ? Number(artefact.revision) : 0,
      content: typeof body?.data?.content === 'string' ? body.data.content : '',
    }
  }

  async save({
    content,
    expectedRevision,
    title,
  }: {
    content: string
    expectedRevision: number
    title: string
  }): Promise<HashiArtefactSnapshot> {
    const response = await fetch(this.endpoint(), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'If-Match': String(expectedRevision),
      },
      body: JSON.stringify({
        actor: 'kasumi-embed',
        expected_revision: expectedRevision,
        payload: { artefact_id: this.artefactId, title, content },
      }),
    })
    const body = await response.json().catch(() => ({}))
    if (response.status === 409) {
      throw new HashiArtefactConflictError(
        body?.error || 'This artefact changed in another editor.',
        Number.isSafeInteger(Number(body?.actual_revision)) ? Number(body.actual_revision) : null,
      )
    }
    if (!response.ok) {
      throw new Error(body?.error || `HASHI artefact save failed (${response.status})`)
    }
    const artefact = body?.data?.artefact || {}
    const snapshot = {
      artefactId: this.artefactId,
      title: String(artefact.title || title),
      revision: Number(artefact.revision),
      content: typeof body?.data?.content === 'string' ? body.data.content : content,
    }
    this.notify('hashi:kasumi-saved', { revision: snapshot.revision })
    return snapshot
  }

  notify(type: string, detail: Record<string, unknown> = {}): void {
    const status = hostStatus.get(this.artefactId) || {
      parentOrigin: this.parentOrigin,
      type: this.type,
    }
    if (type === 'hashi:kasumi-ready') status.ready = detail
    if (type === 'hashi:kasumi-selection' && detail.selection && typeof detail.selection === 'object') {
      status.selection = detail.selection as Record<string, unknown>
    }
    hostStatus.set(this.artefactId, status)
    if (window.parent === window) return
    window.parent.postMessage({
      type,
      artefact_id: this.artefactId,
      artefact_type: `kasumi.${this.type}`,
      ...detail,
    }, this.parentOrigin)
  }
}
