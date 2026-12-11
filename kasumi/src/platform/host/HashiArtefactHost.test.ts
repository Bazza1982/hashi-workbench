import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  HashiArtefactConflictError,
  HashiArtefactHost,
} from './HashiArtefactHost'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('HASHI artefact host', () => {
  it('loads and saves through the loopback host with optimistic concurrency', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: {
          artefact: { title: 'Embedded memo', revision: 3 },
          content: '{"document":{}}',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: {
          artefact: { title: 'Embedded memo', revision: 4 },
          content: '{"document":{"saved":true}}',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const host = new HashiArtefactHost({
      artefactId: 'art-123',
      hostApi: 'http://127.0.0.1:5173',
      parentOrigin: 'http://127.0.0.1:5173',
      type: 'wordo',
    })
    expect(await host.load()).toMatchObject({ title: 'Embedded memo', revision: 3 })
    expect(await host.save({
      content: '{"document":{"saved":true}}',
      expectedRevision: 3,
      title: 'Embedded memo',
    })).toMatchObject({ revision: 4 })

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://127.0.0.1:5173/api/artefacts/kasumi-wordo/art-123',
      { cache: 'no-store' },
    )
    const saveInit = fetchMock.mock.calls[1][1] as RequestInit
    expect(saveInit.method).toBe('PUT')
    expect(saveInit.headers).toMatchObject({ 'If-Match': '3' })
  })

  it('rejects non-loopback hosts before any document request', () => {
    expect(() => new HashiArtefactHost({
      artefactId: 'art-123',
      hostApi: 'https://example.com',
      parentOrigin: 'http://127.0.0.1:5173',
      type: 'nexcel',
    })).toThrow(/loopback HTTP origin/)
  })

  it('surfaces revision conflicts without overwriting newer content', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: 'revision changed',
      actual_revision: 8,
    }), { status: 409, headers: { 'Content-Type': 'application/json' } })))
    const host = new HashiArtefactHost({
      artefactId: 'art-123',
      hostApi: 'http://localhost:5173',
      parentOrigin: 'http://localhost:5173',
      type: 'nexcel',
    })
    await expect(host.save({
      content: '{}',
      expectedRevision: 3,
      title: 'Workbook',
    })).rejects.toMatchObject({
      name: HashiArtefactConflictError.name,
      currentRevision: 8,
    })
  })
})
