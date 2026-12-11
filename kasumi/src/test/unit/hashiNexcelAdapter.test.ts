import { afterEach, describe, expect, it, vi } from 'vitest'
import { HashiNexcelAdapter } from '../../modules/excel-shell/adapters/hashi/HashiNexcelAdapter'
import { HashiArtefactConflictError } from '../../platform/host/HashiArtefactHost'

const registry = {
  contract_version: '1.0.0',
  registry_id: 'tbr_62e89bea-4a8f-493e-ae7b-698ed2bdb302',
  bindings: [],
  targets: [],
  extensions: { 'org.example.fixture': { preserved: true } },
}

function makeHost() {
  let revision = 4
  let title = 'Binding workbook'
  let envelope: Record<string, unknown> = {
    envelope_version: 1,
    kasumi_type: 'nexcel',
    kasumi_version: '1.3.0-alpha.1',
    future_host_field: { retained: true },
    table: {
      fields: [{ id: 1, name: 'Name', type: 'text', order: 1, primary: true, readOnly: false }],
      rows: [{ id: 1, order: '1.0', fields: { 1: 'Template example' } }],
    },
  }
  let conflictNext = false
  const writes: Array<{ headers: Headers; body: Record<string, unknown> }> = []
  const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET') {
      return new Response(
        JSON.stringify({
          data: {
            artefact: { title, revision },
            content: JSON.stringify(envelope),
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }
    const headers = new Headers(init.headers)
    const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>
    writes.push({ headers, body })
    if (conflictNext) {
      conflictNext = false
      revision += 1
      return new Response(
        JSON.stringify({ error: 'revision conflict', actual_revision: revision }),
        {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }
    const payload = body.payload as { title?: string; content?: string }
    expect(Number(body.expected_revision)).toBe(revision)
    expect(headers.get('If-Match')).toBe(String(revision))
    envelope = JSON.parse(String(payload.content || '{}')) as Record<string, unknown>
    title = String(payload.title || title)
    revision += 1
    return new Response(
      JSON.stringify({
        data: {
          artefact: { title, revision },
          content: JSON.stringify(envelope),
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    fetchMock,
    writes,
    get envelope() {
      return envelope
    },
    get revision() {
      return revision
    },
    conflict() {
      conflictNext = true
    },
    setEnvelope(next: Record<string, unknown>) {
      envelope = next
    },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('HashiNexcelAdapter template binding persistence', () => {
  it('saves table projection and registry in one optimistic revision without dropping envelope fields', async () => {
    const host = makeHost()
    const adapter = new HashiNexcelAdapter(
      'http://127.0.0.1:4010',
      'nexcel_atomic_test',
      'http://127.0.0.1:4010'
    )
    const table = {
      stable_id: 'tbl_f063a85c-d743-48ee-b42b-c43c4476ae94' as const,
      fields: [
        {
          id: 1,
          stable_id: 'fld_34dcf07a-4029-40ad-a4a9-0abc7e49db32' as const,
          name: 'Name',
          type: 'text' as const,
          order: 1,
          primary: true,
          readOnly: false,
        },
      ],
      rows: [
        {
          id: 1,
          stable_id: 'row_97557226-a91a-4929-9027-0df0214623d3' as const,
          order: '1.0',
          fields: { 1: 'Template example' },
        },
      ],
    }

    await adapter.saveTemplateBindingState(registry, table)

    expect(host.writes).toHaveLength(1)
    expect(host.envelope.future_host_field).toEqual({ retained: true })
    expect(host.envelope.template_bindings).toEqual(registry)
    expect(host.envelope).not.toHaveProperty('table')
    expect(host.envelope.envelope_version).toBe(2)
    expect(host.envelope.kasumi_version).toBe('1.5.0-alpha.1')
    const workbook = host.envelope.workbook as {
      worksheets: Array<{ table: { stable_id: string; rows: Array<{ cells: Record<string, unknown> }> } }>
    }
    expect(workbook.worksheets).toHaveLength(1)
    expect(workbook.worksheets[0].table.stable_id).toBe(table.stable_id)
    expect(workbook.worksheets[0].table.rows[0].cells[table.fields[0].stable_id]).toMatchObject({
      kind: 'literal',
      value: 'Template example',
    })
    const reopened = await adapter.loadSnapshot()
    expect(reopened.templateBindings).toEqual(registry)
    expect(reopened.legacy).toBe(false)
    expect(reopened.table.stable_id).toBe(table.stable_id)
    expect(reopened.table.fields[0]).toMatchObject(table.fields[0])
    expect(reopened.table.rows[0].fields[1]).toBe('Template example')
    expect(reopened.revision).toBe(5)
  })

  it('loads every worksheet in source order, exposes hidden tabs, and writes only the selected sheet', async () => {
    const host = makeHost()
    const adapter = new HashiNexcelAdapter(
      'http://127.0.0.1:4010',
      'nexcel_multisheet_test',
      'http://127.0.0.1:4010'
    )
    await adapter.saveTemplateBindingState(registry)
    const migrated = host.envelope as {
      workbook: {
        active_worksheet_id: string
        worksheets: Array<Record<string, unknown> & { table: Record<string, unknown> }>
      }
    }
    const secondWorksheet = {
      ...migrated.workbook.worksheets[0],
      worksheet_id: 'wks_11111111-1111-4111-8111-111111111111',
      name: 'Hidden data',
      position: 1,
      visibility: 'hidden',
      table: {
        ...migrated.workbook.worksheets[0].table,
        stable_id: 'tbl_22222222-2222-4222-8222-222222222222',
        fields: [{
          id: 1,
          stable_id: 'fld_33333333-3333-4333-8333-333333333333',
          source_column: 1,
          name: 'Secret review column',
          type: 'text',
          order: 1,
          primary: true,
          readOnly: false,
        }],
        rows: [{
          id: 1,
          stable_id: 'row_44444444-4444-4444-8444-444444444444',
          source_row: 1,
          order: '1.0',
          cells: {
            'fld_33333333-3333-4333-8333-333333333333': {
              kind: 'formula',
              address: 'A1',
              formula: '1+1',
              cached_value: { value_type: 'number', value: 2 },
              cache_status: 'source_cached',
            },
          },
        }],
      },
    }
    host.setEnvelope({
      ...host.envelope,
      workbook: {
        ...migrated.workbook,
        active_worksheet_id: secondWorksheet.worksheet_id,
        worksheets: [migrated.workbook.worksheets[0], secondWorksheet],
      },
    })

    const tables = await adapter.getTables(1)
    expect(tables.map((item) => [item.name, item.visibility, item.active])).toEqual([
      ['Sheet1', 'visible', false],
      ['Hidden data', 'hidden', true],
    ])
    const active = await adapter.loadSnapshot()
    expect(active.table.worksheet_name).toBe('Hidden data')
    expect(active.table.rows[0].fields[1]).toBe(2)

    await adapter.updateColumnWidth(
      1,
      secondWorksheet.worksheet_id as `wks_${string}`,
      secondWorksheet.table.fields[0].stable_id as `fld_${string}`,
      9.14
    )
    await adapter.updateCell(2, 1, 1, '=2+2')
    const updated = host.envelope as typeof migrated
    const firstSheet = updated.workbook.worksheets[0]
    const secondSheet = updated.workbook.worksheets[1] as typeof secondWorksheet
    expect((firstSheet.table.rows as Array<unknown>)).toEqual(
      migrated.workbook.worksheets[0].table.rows
    )
    expect(
      (secondSheet.table.rows as Array<{ cells: Record<string, unknown> }>)[0].cells[
        'fld_33333333-3333-4333-8333-333333333333'
      ]
    ).toMatchObject({ kind: 'formula', formula: '2+2', cache_status: 'invalidated' })
    expect((secondSheet.table.fields as Array<{ width?: number }>)[0].width).toBe(9.14)
  })

  it('persists binding-driven row projections across all workbook worksheets atomically', async () => {
    const host = makeHost()
    const adapter = new HashiNexcelAdapter(
      'http://127.0.0.1:4010',
      'nexcel_cross_sheet_binding_test',
      'http://127.0.0.1:4010'
    )
    await adapter.saveTemplateBindingState(registry)
    const first = await adapter.loadSnapshot(1)
    const workbook = first.workbook!
    const secondWorksheet = {
      ...workbook.worksheets[0],
      worksheet_id: 'wks_9db6b07e-733f-4785-b3bf-a6fa12d383db',
      name: 'Second sheet',
      position: 1,
      table: {
        ...workbook.worksheets[0].table,
        stable_id: 'tbl_c9ff2190-67b3-4d85-80b2-7c3a64819ef5',
        fields: workbook.worksheets[0].table.fields.map(field => ({
          ...field,
          stable_id: 'fld_03993300-fe32-49c1-9b4d-b090386f876e' as const,
        })),
        rows: workbook.worksheets[0].table.rows.map(row => ({
          ...row,
          stable_id: 'row_454c3928-d2d3-477c-8049-95f362f33992' as const,
          cells: {},
        })),
      },
    }
    host.setEnvelope({
      ...host.envelope,
      workbook: { ...workbook, worksheets: [workbook.worksheets[0], secondWorksheet] },
    })
    const firstRuntime = (await adapter.loadSnapshot(1)).table
    const secondRuntime = (await adapter.loadSnapshot(2)).table
    firstRuntime.rows.push({
      id: 2,
      stable_id: 'row_b8fa6e6a-a208-49f6-8180-54a7eb2b7e94',
      source_row: 2,
      order: '2.0',
      fields: { 1: 'First projection' },
    })
    secondRuntime.rows.push({
      id: 2,
      stable_id: 'row_ab3b5105-d149-41a9-9bbf-29ff8a5d5c81',
      source_row: 2,
      order: '2.0',
      fields: { 1: 'Second projection' },
    })

    await adapter.saveTemplateBindingWorkbookState(registry, [firstRuntime, secondRuntime], 1)

    const saved = host.envelope as {
      template_bindings: unknown
      workbook: { worksheets: Array<{ table: { rows: Array<{ cells: Record<string, { value?: string }> }> } }> }
    }
    expect(host.writes).toHaveLength(2)
    expect(saved.template_bindings).toEqual(registry)
    expect(saved.workbook.worksheets[0].table.rows[1].cells).toEqual(
      expect.objectContaining({
        [firstRuntime.fields[0].stable_id!]: expect.objectContaining({ value: 'First projection' }),
      })
    )
    expect(saved.workbook.worksheets[1].table.rows[1].cells).toEqual(
      expect.objectContaining({
        [secondRuntime.fields[0].stable_id!]: expect.objectContaining({ value: 'Second projection' }),
      })
    )
  })

  it('surfaces the existing 409 conflict and never retries over a newer revision', async () => {
    const host = makeHost()
    const adapter = new HashiNexcelAdapter(
      'http://127.0.0.1:4010',
      'nexcel_conflict_test',
      'http://127.0.0.1:4010'
    )
    host.conflict()

    await expect(adapter.saveTemplateBindingState(registry)).rejects.toBeInstanceOf(
      HashiArtefactConflictError
    )
    expect(host.writes).toHaveLength(1)
    expect(host.revision).toBe(5)
    expect(host.envelope).not.toHaveProperty('template_bindings')
  })

  it('persists column and row dimensions by stable worksheet targets without dropping workbook metadata', async () => {
    const host = makeHost()
    const adapter = new HashiNexcelAdapter(
      'http://127.0.0.1:4010',
      'nexcel_dimension_test',
      'http://127.0.0.1:4010'
    )
    await adapter.saveTemplateBindingState(registry)
    const snapshot = await adapter.loadSnapshot(1)
    const worksheet = snapshot.workbook!.worksheets[0]
    const field = worksheet.table.fields[0]
    const row = worksheet.table.rows[0]
    host.setEnvelope({
      ...host.envelope,
      workbook: {
        ...snapshot.workbook,
        extensions: {
          ...snapshot.workbook!.extensions,
          'org.hashi.kasumi.nexcel.layout': { maximum_digit_width_px: 7 },
          'org.example.workbook': { preserved: true },
        },
        worksheets: [{
          ...worksheet,
          extensions: { 'org.example.worksheet': { preserved: true } },
          table: {
            ...worksheet.table,
            extensions: { 'org.example.table': { preserved: true } },
            fields: worksheet.table.fields.map(candidate => candidate.stable_id === field.stable_id
              ? { ...candidate, width: 8, hidden: true, extensions: { 'org.example.field': { preserved: true } } }
              : candidate),
            rows: worksheet.table.rows.map(candidate => candidate.stable_id === row.stable_id
              ? { ...candidate, height: 18, hidden: true, extensions: { 'org.example.row': { preserved: true } } }
              : candidate),
          },
        }],
      },
    })

    const updatedColumn = await adapter.updateColumnWidth(
      1,
      worksheet.worksheet_id,
      field.stable_id,
      8.43
    )
    expect(updatedColumn.fields[0].width).toBe(8.43)
    const updatedRow = await adapter.updateRowHeight(1, worksheet.worksheet_id, row.stable_id, 15)
    expect(updatedRow.rows[0].height).toBe(15)

    expect(host.writes).toHaveLength(3)
    const saved = host.envelope as {
      workbook: {
        extensions: Record<string, unknown>
        worksheets: Array<{
          extensions: Record<string, unknown>
          merged_ranges: unknown[]
          drawings: unknown[]
          table: {
            extensions: Record<string, unknown>
            fields: Array<{ stable_id: string; width?: number; hidden?: boolean; extensions?: Record<string, unknown> }>
            rows: Array<{ stable_id: string; height?: number; hidden?: boolean; extensions?: Record<string, unknown>; cells: Record<string, unknown> }>
          }
        }>
      }
    }
    const savedWorksheet = saved.workbook.worksheets[0]
    expect(saved.workbook.extensions).toMatchObject({
      'org.hashi.kasumi.nexcel.layout': { maximum_digit_width_px: 7 },
      'org.example.workbook': { preserved: true },
    })
    expect(savedWorksheet.extensions).toEqual({ 'org.example.worksheet': { preserved: true } })
    expect(savedWorksheet.table.extensions).toEqual({ 'org.example.table': { preserved: true } })
    expect(savedWorksheet.table.fields[0]).toMatchObject({
      stable_id: field.stable_id,
      width: 8.43,
      hidden: true,
      extensions: { 'org.example.field': { preserved: true } },
    })
    expect(savedWorksheet.table.rows[0]).toMatchObject({
      stable_id: row.stable_id,
      height: 15,
      hidden: true,
      extensions: { 'org.example.row': { preserved: true } },
    })
    expect(savedWorksheet.table.rows[0].cells).toEqual(worksheet.table.rows[0].cells)
    expect(savedWorksheet.merged_ranges).toEqual(worksheet.merged_ranges)
    expect(savedWorksheet.drawings).toEqual(worksheet.drawings)

    const reopened = await adapter.loadSnapshot(1)
    expect(reopened.table.fields[0].width).toBe(8.43)
    expect(reopened.table.rows[0].height).toBe(15)
  })

  it('rejects stale worksheet identities and dimension conflicts without retrying or overwriting', async () => {
    const host = makeHost()
    const adapter = new HashiNexcelAdapter(
      'http://127.0.0.1:4010',
      'nexcel_dimension_conflict_test',
      'http://127.0.0.1:4010'
    )
    await adapter.saveTemplateBindingState(registry)
    const snapshot = await adapter.loadSnapshot(1)
    const worksheet = snapshot.workbook!.worksheets[0]
    const field = worksheet.table.fields[0]

    await expect(adapter.updateColumnWidth(
      1,
      'wks_11111111-1111-4111-8111-111111111111',
      field.stable_id,
      8.43
    )).rejects.toThrow(/worksheet identity changed/u)
    expect(host.writes).toHaveLength(1)

    host.conflict()
    await expect(adapter.updateColumnWidth(
      1,
      worksheet.worksheet_id,
      field.stable_id,
      8.43
    )).rejects.toBeInstanceOf(HashiArtefactConflictError)
    expect(host.writes).toHaveLength(2)
    const unchanged = host.envelope as {
      workbook: { worksheets: Array<{ table: { fields: Array<{ width?: number }> } }> }
    }
    expect(unchanged.workbook.worksheets[0].table.fields[0].width).toBeUndefined()
  })

  it('keeps an unknown contract major transportable but blocks table rewrites', async () => {
    const host = makeHost()
    host.setEnvelope({
      ...host.envelope,
      template_bindings: {
        contract_version: '2.0.0',
        future_shape: { preserved: true },
      },
    })
    const adapter = new HashiNexcelAdapter(
      'http://127.0.0.1:4010',
      'nexcel_unknown_major_test',
      'http://127.0.0.1:4010'
    )

    const snapshot = await adapter.loadSnapshot()
    expect(snapshot.templateBindings).toEqual({
      contract_version: '2.0.0',
      future_shape: { preserved: true },
    })
    await expect(adapter.updateCell(1, 1, 1, 'overwrite')).rejects.toThrow(/read-only/u)
    expect(host.writes).toHaveLength(0)
    expect(host.envelope.template_bindings).toEqual(snapshot.templateBindings)
  })
})
