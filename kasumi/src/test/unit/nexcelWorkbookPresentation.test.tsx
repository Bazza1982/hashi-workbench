import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import React from 'react'

import SheetTabs from '../../modules/excel-shell/components/SheetTabs'
import { buildWorkbookStructure } from '../../modules/excel-shell/grid/VirtualGrid'
import {
  spreadsheetInjectionSafeText,
  useExcelStore,
} from '../../modules/excel-shell/stores/useExcelStore'
import type { FieldMeta, RowRecord, SheetContext } from '../../modules/excel-shell/types'

const fields: FieldMeta[] = [
  { id: 1, stable_id: 'fld_11111111-1111-4111-8111-111111111111', name: 'A', type: 'text', order: 1, primary: true, readOnly: false },
  { id: 2, stable_id: 'fld_22222222-2222-4222-8222-222222222222', name: 'B', type: 'text', order: 2, primary: false, readOnly: false },
]
const rows: RowRecord[] = [
  { id: 1, stable_id: 'row_33333333-3333-4333-8333-333333333333', order: '1.0', fields: { 1: 'A' } },
  { id: 2, stable_id: 'row_44444444-4444-4444-8444-444444444444', order: '2.0', fields: {} },
]
const sheet: SheetContext = {
  tableId: 1,
  tableName: 'Visible',
  viewId: 1,
  fields,
  rows,
  totalCount: rows.length,
  isLoading: false,
  error: null,
  merged_ranges: [{
    source_a1: 'A1:B2',
    start: { row_id: rows[0].stable_id, field_id: fields[0].stable_id },
    end: { row_id: rows[1].stable_id, field_id: fields[1].stable_id },
  }],
  drawings: [{
    drawing_id: 'drw_55555555-5555-4555-8555-555555555555',
    kind: 'image',
    anchor: { from: { row_id: rows[0].stable_id, field_id: fields[0].stable_id } },
    fidelity: 'inventory_only',
  }],
}

describe('Nexcel workbook presentation', () => {
  beforeEach(() => {
    useExcelStore.setState({
      tables: [
        { id: 1, name: 'Visible', databaseId: 1, order: 1, visibility: 'visible' },
        { id: 2, name: 'Hidden data', databaseId: 1, order: 2, visibility: 'hidden', review_exposure: 'shown' },
        { id: 3, name: 'Very hidden data', databaseId: 1, order: 3, visibility: 'very_hidden', review_exposure: 'shown', diagnostic_ids: ['diag_one'] },
      ],
      activeTableId: 1,
      sheet,
    })
  })

  it('keeps hidden and very-hidden worksheets visible as labelled review tabs', () => {
    const loadSheet = vi.fn().mockResolvedValue(undefined)
    useExcelStore.setState({ loadSheet })
    render(<SheetTabs />)

    expect(screen.getByRole('button', { name: /Hidden data, hidden source worksheet/u })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Very hidden data, very-hidden source worksheet/u })).toBeInTheDocument()
    expect(screen.getByTestId('worksheet-visibility-2')).toHaveTextContent('Hidden')
    expect(screen.getByTestId('worksheet-visibility-3')).toHaveTextContent('Very hidden')
    expect(screen.getByTestId('worksheet-diagnostics-3')).toBeInTheDocument()
  })

  it('maps merge coverage and drawing anchors by stable identities', () => {
    const structure = buildWorkbookStructure(sheet, fields, [0, 1])
    expect([...structure.mergeCells.keys()].sort()).toEqual(['0:0', '0:1', '1:0', '1:1'])
    expect(structure.mergeCells.get('0:0')).toMatchObject({ sourceA1: 'A1:B2' })
    expect(structure.drawings.get('0:0')).toEqual([
      { drawingId: 'drw_55555555-5555-4555-8555-555555555555', kind: 'image' },
    ])

    const sorted = buildWorkbookStructure(sheet, fields, [1, 0])
    expect(sorted.mergeCells.size).toBe(0)
    expect(sorted.drawings.get('0:0')).toHaveLength(1)
  })

  it('neutralizes spreadsheet formula prefixes in value-oriented exports', () => {
    expect(spreadsheetInjectionSafeText('=WEBSERVICE("https://example.invalid")')).toBe(
      "'=WEBSERVICE(\"https://example.invalid\")"
    )
    expect(spreadsheetInjectionSafeText('  @SUM(A1:A2)')).toBe("'  @SUM(A1:A2)")
    expect(spreadsheetInjectionSafeText('ordinary text')).toBe('ordinary text')
  })
})
