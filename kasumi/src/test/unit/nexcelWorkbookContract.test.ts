import { describe, expect, it } from 'vitest'

import {
  deterministicNexcelId,
  migrateLegacyNexcelEnvelope,
} from '../../platform/nexcel-workbook/migration'
import { validateNexcelEnvelope } from '../../platform/nexcel-workbook/validator'
import type { NexcelEnvelopeV2 } from '../../platform/nexcel-workbook/types'

function legacyEnvelope() {
  return {
    envelope_version: 1,
    kasumi_type: 'nexcel',
    kasumi_version: '1.4.0-alpha.1',
    host_extension: { retained: true },
    table: {
      fields: [{ id: 1, name: 'Amount', type: 'number', order: 1, primary: true, readOnly: false }],
      rows: [{ id: 1, order: '1.0', fields: { 1: 42 } }],
    },
  }
}

function workbookFixture(): NexcelEnvelopeV2 {
  const envelope = migrateLegacyNexcelEnvelope(legacyEnvelope(), 'contract-test')
  if (!envelope) throw new Error('fixture migration failed')
  const worksheet = envelope.workbook.worksheets[0]
  const firstField = worksheet.table.fields[0]
  const row = worksheet.table.rows[0]
  const secondFieldId = deterministicNexcelId('fld', 'contract-test:field:second') as `fld_${string}`
  worksheet.visibility = 'hidden'
  worksheet.table.fields.push({
    id: 2,
    stable_id: secondFieldId,
    source_column: 2,
    name: 'Calculated',
    type: 'formula',
    order: 2,
    primary: false,
    readOnly: false,
  })
  row.cells[secondFieldId] = {
    kind: 'formula',
    address: 'B1',
    formula: 'A1*2',
    cached_value: { value_type: 'number', value: 84 },
    cache_status: 'source_cached',
  }
  worksheet.merged_ranges = [{
    range_id: deterministicNexcelId('mrg', 'contract-test:merge') as `mrg_${string}`,
    source_a1: 'A1:B1',
    start: { row_id: row.stable_id, field_id: firstField.stable_id },
    end: { row_id: row.stable_id, field_id: secondFieldId },
  }]
  worksheet.drawings = [{
    drawing_id: deterministicNexcelId('drw', 'contract-test:drawing') as `drw_${string}`,
    kind: 'image',
    anchor: { from: { row_id: row.stable_id, field_id: firstField.stable_id } },
    fidelity: 'inventory_only',
  }]
  envelope.workbook.import_report.feature_inventory = {
    worksheet_count: 1,
    hidden_worksheet_count: 1,
    formula_count: 1,
    merged_range_count: 1,
    drawing_count: 1,
    vba_project_present: true,
  }
  return envelope
}

describe('Nexcel Workbook Contract v1', () => {
  it('migrates legacy single-table envelopes deterministically without mutating the source', () => {
    const legacy = legacyEnvelope()
    const before = JSON.stringify(legacy)
    const first = migrateLegacyNexcelEnvelope(legacy, 'migration-test')
    const second = migrateLegacyNexcelEnvelope(legacy, 'migration-test')
    if (!first) throw new Error('migration failed')

    expect(JSON.stringify(legacy)).toBe(before)
    expect(first).toEqual(second)
    expect(first.envelope_version).toBe(2)
    expect(first).not.toHaveProperty('table')
    expect(first.workbook.worksheets).toHaveLength(1)
    expect(first.workbook.worksheets[0].table.rows[0].cells).toEqual(
      expect.objectContaining({
        [first.workbook.worksheets[0].table.fields[0].stable_id]: expect.objectContaining({
          kind: 'literal',
          value_type: 'number',
          value: 42,
        }),
      })
    )
  })

  it('accepts and deterministically migrates the pre-envelope flat-table shape', () => {
    const flat = {
      table: {
        fields: [{ id: 1, name: 'Legacy', type: 'text' }],
        rows: [{ id: 1, fields: { 1: 'retained' } }],
      },
    }

    const report = validateNexcelEnvelope(flat)
    const migrated = migrateLegacyNexcelEnvelope(flat, 'flat-contract-test')
    if (!migrated) throw new Error('flat migration failed')

    expect(report).toMatchObject({ valid: true, writable: true, legacy: true })
    expect(migrated).toMatchObject({ envelope_version: 2, kasumi_type: 'nexcel' })
    expect(migrated.workbook.worksheets[0].table.rows[0].cells).toEqual(
      expect.objectContaining({
        [migrated.workbook.worksheets[0].table.fields[0].stable_id]: expect.objectContaining({
          value: 'retained',
        }),
      })
    )
  })

  it('accepts hidden-sheet review exposure, inert formulas, merges and drawing inventory', () => {
    const envelope = workbookFixture()
    const report = validateNexcelEnvelope(envelope)

    expect(report.valid).toBe(true)
    expect(report.writable).toBe(true)
    expect(report.legacy).toBe(false)
    expect(JSON.parse(JSON.stringify(envelope))).toEqual(envelope)
  })

  it('preserves unknown major versions read-only and rejects active authority in extensions', () => {
    const future = workbookFixture() as unknown as {
      workbook: { contract_version: string }
      [key: string]: unknown
    }
    future.workbook.contract_version = '2.0.0'
    const futureReport = validateNexcelEnvelope(future)
    expect(futureReport.valid).toBe(true)
    expect(futureReport.writable).toBe(false)
    expect(futureReport.unsupported).toBe(true)

    const active = workbookFixture()
    active.workbook.extensions = { 'org.example': { macro: 'payload' } }
    const activeReport = validateNexcelEnvelope(active)
    expect(activeReport.valid).toBe(false)
    expect(activeReport.diagnostics.map((item) => item.code)).toContain(
      'nexcel.extension.active_authority_forbidden'
    )
  })

  it('rejects hidden worksheets that are not exposed for review and overlapping merges', () => {
    const envelope = workbookFixture()
    const worksheet = envelope.workbook.worksheets[0]
    ;(worksheet as { review_exposure: string }).review_exposure = 'hidden'
    worksheet.merged_ranges.push({
      ...worksheet.merged_ranges[0],
      range_id: deterministicNexcelId('mrg', 'contract-test:overlap') as `mrg_${string}`,
    })

    const report = validateNexcelEnvelope(envelope)
    expect(report.valid).toBe(false)
    expect(report.diagnostics.map((item) => item.code)).toEqual(
      expect.arrayContaining(['nexcel.worksheet.review_hidden', 'nexcel.merge.overlap'])
    )
  })

  it('rejects cell addresses and drawing endpoints that do not match stable worksheet coordinates', () => {
    const envelope = workbookFixture()
    const worksheet = envelope.workbook.worksheets[0]
    const row = worksheet.table.rows[0]
    const firstField = worksheet.table.fields[0]
    row.cells[firstField.stable_id].address = 'B9'
    worksheet.drawings[0].anchor.to = {
      row_id: 'row_99999999-9999-4999-8999-999999999999',
      field_id: firstField.stable_id,
    }

    const report = validateNexcelEnvelope(envelope)
    expect(report.valid).toBe(false)
    expect(report.diagnostics.map((item) => item.code)).toEqual(
      expect.arrayContaining(['nexcel.cell.address_mismatch', 'nexcel.reference.dangling_drawing'])
    )
  })
})
