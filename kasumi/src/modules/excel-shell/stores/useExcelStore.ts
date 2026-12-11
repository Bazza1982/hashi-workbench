import { create } from 'zustand'
import type {
  GridCoord,
  SelectionRange,
  SheetContext,
  FieldMeta,
  RowRecord,
  TableMeta,
  FilterRule,
} from '../types'
import { MockAdapter } from '../adapters/baserow/MockAdapter'
import { NexcelApiAdapter } from '../adapters/baserow/NexcelApiAdapter'
import { BaserowAdapter } from '../adapters/baserow/BaserowAdapter'
import {
  HashiNexcelDimensionError,
  HashiNexcelAdapter,
  runtimeNexcelTable,
  type HashiNexcelTableData,
} from '../adapters/hashi/HashiNexcelAdapter'
import { renderCellValue } from '../grid/renderers'
import { objectRegistry, makeObjectId } from '../../../platform/object-registry'
import { apiUrl } from '../../../platform/api/base'
import { NexcelLogger } from '../services/logger'
import { useCellChangeStore } from './useCellChangeStore'
import { useCellFormatStore } from './useCellFormatStore'
import { useConditionalFormatStore } from './useConditionalFormatStore'
import { useCommentStore } from './useCommentStore'
import { useTemplateBindingStore } from '../../../platform/template-bindings/store'
import {
  buildNexcelBindingLocatorIndex,
  createTemplateBindingId,
} from '../../../platform/template-bindings/validator'
import type {
  BindingTargetId,
  JsonData,
  NexcelTemplateBindingTargetV1,
  TemplateBindingDefinitionV1,
} from '../../../platform/template-bindings/types'
import {
  getNexcelCellBindingFlattenedText,
  getNexcelCellBindingProjection,
  reconcileGeneratedBindingRows,
} from '../services/TemplateBindingProjection'
import { templateBindingText } from '../../../platform/i18n/templateBindingText'
import { nexcelWorkbookText } from '../../../platform/i18n/nexcelWorkbookText'
import type {
  NexcelCell,
  NexcelWorkbookV1,
  NexcelWorksheet,
} from '../../../platform/nexcel-workbook/types'
import {
  cssPixelsToExcelCharacterWidth,
  cssPixelsToPoints,
  excelCharacterWidthToCssPixels,
  hydrateNexcelRuntimeDimensions,
  pointsToCssPixels,
  resolveNexcelMaximumDigitWidth,
} from '../../../../../shared/nexcel_workbook_dimensions.js'

// Adapter selection — reads from localStorage so ConnectionPanel can switch at runtime.
// Default: MockAdapter for offline demo mode.
// Set kasumi_use_mock=false to use the api-server, and kasumi_use_baserow=true to force an external Baserow instance instead.
//
// Embed mode: use HASHI's local, versioned artefact host.
function _selectAdapter() {
  if (typeof window !== 'undefined') {
    const p = new URLSearchParams(window.location.search)
    if (p.get('mode') === 'embed' && p.get('type') === 'nexcel') {
      const artefactId = p.get('artefact_id')
      const hostApi = p.get('host_api') ?? p.get('minato_api') ?? window.location.origin
      const parentOrigin = p.get('parent_origin') ?? window.location.origin
      if (artefactId) return new HashiNexcelAdapter(hostApi, artefactId, parentOrigin)
    }
  }
  const _useMock =
    typeof localStorage !== 'undefined' ? localStorage.getItem('kasumi_use_mock') !== 'false' : true
  const _useBaserow =
    typeof localStorage !== 'undefined' && localStorage.getItem('kasumi_use_baserow') === 'true'
  return _useMock
    ? new MockAdapter()
    : _useBaserow
      ? new BaserowAdapter({
          baseUrl:
            (typeof localStorage !== 'undefined'
              ? localStorage.getItem('kasumi_baserow_url')
              : null) || 'http://localhost:8000',
          token:
            (typeof localStorage !== 'undefined'
              ? localStorage.getItem('kasumi_baserow_token')
              : null) || '',
        })
      : new NexcelApiAdapter()
}

const adapter = _selectAdapter()

export type CreateNexcelTemplateBindingInput = Omit<
  TemplateBindingDefinitionV1,
  'binding_id' | 'value_state'
> &
  Partial<Pick<TemplateBindingDefinitionV1, 'binding_id' | 'value_state'>>

export interface InsertedNexcelTemplateBinding {
  bindingId: string
  targetId: string
}

const configuredDbId =
  typeof localStorage !== 'undefined'
    ? parseInt(localStorage.getItem('kasumi_baserow_db_id') || '1', 10)
    : 1

export const getVisibleFields = (
  sheet: SheetContext | null,
  hiddenFieldIds: number[]
): FieldMeta[] => {
  if (!sheet) return []
  if (hiddenFieldIds.length === 0) return sheet.fields
  return sheet.fields.filter(field => !hiddenFieldIds.includes(field.id))
}

export const getFieldByVisibleCol = (
  sheet: SheetContext | null,
  hiddenFieldIds: number[],
  colIndex: number
): FieldMeta | null => getVisibleFields(sheet, hiddenFieldIds)[colIndex] ?? null

export const getActualFieldIndexFromVisibleCol = (
  sheet: SheetContext | null,
  hiddenFieldIds: number[],
  colIndex: number
): number => {
  const field = getFieldByVisibleCol(sheet, hiddenFieldIds, colIndex)
  if (!sheet || !field) return -1
  return sheet.fields.findIndex(candidate => candidate.id === field.id)
}

export const getVisibleColIndexFromFieldIndex = (
  sheet: SheetContext | null,
  hiddenFieldIds: number[],
  fieldIndex: number
): number => {
  if (!sheet) return -1
  const field = sheet.fields[fieldIndex]
  if (!field || hiddenFieldIds.includes(field.id)) return -1
  return getVisibleFields(sheet, hiddenFieldIds).findIndex(candidate => candidate.id === field.id)
}

export interface CsvImportOptions {
  mode?: 'delimiter' | 'whitespace'
  delimiter?: string
}

export const getSelectionBounds = (selection: SelectionRange | null) => {
  if (!selection) return null
  return {
    minRow: Math.min(selection.startRow, selection.endRow),
    maxRow: Math.max(selection.startRow, selection.endRow),
    minCol: Math.min(selection.startCol, selection.endCol),
    maxCol: Math.max(selection.startCol, selection.endCol),
  }
}

const DEFAULT_ACTIVE_CELL: GridCoord = { rowIndex: 0, colIndex: 0 }
const DEFAULT_SELECTION: SelectionRange = { startRow: 0, startCol: 0, endRow: 0, endCol: 0 }
const DEFAULT_TABLE_ID = 1
const DEFAULT_TABLE_NAME = 'Sheet1'
const DEFAULT_ROW_COUNT = 100
const DEFAULT_VIEW_ID = 1

const withRuntimeDimension = (
  dimensions: Record<number, number>,
  id: number,
  value: number | undefined
): Record<number, number> => {
  const next = { ...dimensions }
  if (value === undefined) delete next[id]
  else next[id] = value
  return next
}

const withWorkbookColumnWidth = (
  workbook: NexcelWorkbookV1 | null,
  worksheetId: `wks_${string}`,
  fieldId: `fld_${string}`,
  width: number
): NexcelWorkbookV1 | null => workbook
  ? {
      ...workbook,
      active_worksheet_id: worksheetId,
      worksheets: workbook.worksheets.map(worksheet => worksheet.worksheet_id === worksheetId
        ? {
            ...worksheet,
            table: {
              ...worksheet.table,
              fields: worksheet.table.fields.map(field => field.stable_id === fieldId
                ? { ...field, width }
                : field),
            },
          }
        : worksheet),
    }
  : null

const withWorkbookRowHeight = (
  workbook: NexcelWorkbookV1 | null,
  worksheetId: `wks_${string}`,
  rowId: `row_${string}`,
  height: number
): NexcelWorkbookV1 | null => workbook
  ? {
      ...workbook,
      active_worksheet_id: worksheetId,
      worksheets: workbook.worksheets.map(worksheet => worksheet.worksheet_id === worksheetId
        ? {
            ...worksheet,
            table: {
              ...worksheet.table,
              rows: worksheet.table.rows.map(row => row.stable_id === rowId
                ? { ...row, height }
                : row),
            },
          }
        : worksheet),
    }
  : null

const dimensionPersistenceErrorText = (error: unknown): string => {
  if (!(error instanceof HashiNexcelDimensionError)) return String(error)
  const messages = nexcelWorkbookText()
  switch (error.code) {
    case 'worksheet_changed':
      return messages.dimensionWorksheetChanged
    case 'column_identity_unavailable':
      return messages.dimensionColumnIdentityUnavailable
    case 'row_identity_unavailable':
      return messages.dimensionRowIdentityUnavailable
  }
}

const sourceColumnForField = (field: FieldMeta, fieldIndex: number): number => {
  const sourceColumn = (field as FieldMeta & { source_column?: unknown }).source_column
  return Number.isSafeInteger(sourceColumn) && Number(sourceColumn) > 0
    ? Number(sourceColumn)
    : fieldIndex + 1
}

const columnNameForSource = (sourceColumn: number): string => {
  let value = Math.max(1, sourceColumn)
  let output = ''
  while (value > 0) {
    value -= 1
    output = String.fromCharCode(65 + (value % 26)) + output
    value = Math.floor(value / 26)
  }
  return output
}

const cellMetadataForValue = (
  value: unknown,
  address: string
): Record<string, unknown> | null => {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { kind: 'literal', address, value_type: 'number', value }
  }
  if (typeof value === 'boolean') {
    return { kind: 'literal', address, value_type: 'boolean', value }
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return { kind: 'literal', address, value_type: 'date', value: value.toISOString() }
  }
  const text = String(value)
  if (text.startsWith('=') && text.length > 1) {
    return { kind: 'formula', address, formula: text.slice(1), cache_status: 'invalidated' }
  }
  return { kind: 'literal', address, value_type: 'text', value: text }
}

export const withRuntimeCellValue = (
  row: RowRecord,
  field: FieldMeta,
  value: unknown,
  rowIndex: number,
  fieldIndex: number
): RowRecord => {
  const next: RowRecord = { ...row, fields: { ...row.fields, [field.id]: value } }
  if (!field.stable_id) return next
  const address = `${columnNameForSource(sourceColumnForField(field, fieldIndex))}${
    row.source_row ?? rowIndex + 1
  }`
  const metadata = { ...(row.cell_metadata ?? {}) }
  const cell = cellMetadataForValue(value, address)
  if (cell) metadata[field.stable_id] = cell
  else delete metadata[field.stable_id]
  return { ...next, cell_metadata: metadata }
}

const SPREADSHEET_FORMULA_PREFIX = /^[\t\r ]*[=+\-@]/u

/** Keep value-oriented exports from turning document text into a spreadsheet formula. */
export function spreadsheetInjectionSafeText(value: unknown): string {
  const text = String(value ?? '').split('\0').join('')
  return SPREADSHEET_FORMULA_PREFIX.test(text) ? `'${text}` : text
}

function cellWorkingCopyValue(sheet: SheetContext, row: RowRecord, field: FieldMeta): unknown {
  const projected = getNexcelCellBindingFlattenedText(sheet, row, field)
  if (projected !== null) return projected
  const metadata = field.stable_id
    ? (row.cell_metadata?.[field.stable_id] as NexcelCell | undefined)
    : undefined
  if (metadata?.kind === 'formula') {
    return metadata.cached_value?.value ?? ''
  }
  return row.fields[field.id] ?? ''
}

function canonicalWorksheetForExport(
  worksheet: NexcelWorksheet,
  tableId: number
): SheetContext {
  const fields = worksheet.table.fields.map(field => ({ ...field }))
  const rows = worksheet.table.rows.map(row => ({
    id: row.id,
    stable_id: row.stable_id,
    order: row.order,
    source_row: row.source_row,
    ...(row.generated_by_target_id ? { generated_by_target_id: row.generated_by_target_id } : {}),
    ...(row.height !== undefined ? { height: row.height } : {}),
    ...(row.hidden !== undefined ? { hidden: row.hidden } : {}),
    fields: Object.fromEntries(fields.map(field => {
      const cell = row.cells[field.stable_id]
      if (!cell) return [field.id, '']
      if (cell.kind === 'formula') return [field.id, cell.cached_value?.value ?? '']
      return [field.id, cell.value_type === 'blank' ? '' : cell.value ?? '']
    })),
    cell_metadata: Object.fromEntries(
      Object.entries(row.cells).map(([fieldId, cell]) => [fieldId, { ...cell }])
    ),
  }))
  return {
    tableId,
    tableName: worksheet.name,
    stable_id: worksheet.table.stable_id,
    worksheet_id: worksheet.worksheet_id,
    visibility: worksheet.visibility,
    review_exposure: worksheet.review_exposure,
    merged_ranges: worksheet.merged_ranges,
    drawings: worksheet.drawings,
    diagnostic_ids: worksheet.diagnostic_ids,
    viewId: null,
    fields,
    rows,
    totalCount: rows.length,
    isLoading: false,
    error: null,
  }
}

const makeDefaultTableMeta = (): TableMeta => ({
  id: DEFAULT_TABLE_ID,
  name: DEFAULT_TABLE_NAME,
  databaseId: configuredDbId,
  order: 1,
})

const makeBlankFields = (): FieldMeta[] => {
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  return LETTERS.split('').map((_, i) => ({
    id: i + 1,
    name: '',
    type: 'text' as const,
    order: i + 1,
    primary: i === 0,
    readOnly: false,
  }))
}

const makeBlankRows = (rowCount = DEFAULT_ROW_COUNT): RowRecord[] =>
  Array.from({ length: rowCount }, (_, i) => ({
    id: i + 1,
    order: `${(i + 1).toFixed(5)}`,
    fields: {} as Record<number, unknown>,
  }))

const makeBlankSheet = (fields = makeBlankFields(), rows = makeBlankRows()): SheetContext => ({
  tableId: DEFAULT_TABLE_ID,
  tableName: DEFAULT_TABLE_NAME,
  viewId: DEFAULT_VIEW_ID,
  fields,
  rows,
  totalCount: rows.length,
  isLoading: false,
  error: null,
})

const normalizeImportedHeader = (header: string, index: number): string => {
  const trimmed = header.trim()
  return trimmed || `Column ${index + 1}`
}

const isPristineBlankWorkbook = (sheet: SheetContext, allRows: RowRecord[]): boolean =>
  sheet.fields.every(field => field.name.trim() === '') &&
  allRows.every(row => Object.keys(row.fields).length === 0)

const coerceScalarBindingInput = (
  definition: TemplateBindingDefinitionV1,
  rawValue: unknown
): JsonData => {
  if (definition.value_type === 'number') {
    const parsed = typeof rawValue === 'number' ? rawValue : Number(String(rawValue).trim())
    if (!Number.isFinite(parsed)) throw new Error(`${definition.label} requires a finite number.`)
    return parsed
  }
  if (definition.value_type === 'boolean') {
    if (typeof rawValue === 'boolean') return rawValue
    const normalized = String(rawValue).trim().toLowerCase()
    if (normalized === 'true') return true
    if (normalized === 'false') return false
    throw new Error(`${definition.label} requires true or false.`)
  }
  return String(rawValue ?? '')
}

const bindingRecordKeyForField = (field: FieldMeta): string => {
  const normalized = field.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
    .replace(/^[^a-z]+/u, '')
  return normalized || `column_${field.id}`
}

const bindingValueTypeForField = (field: FieldMeta): TemplateBindingDefinitionV1['value_type'] => {
  if (
    field.type === 'number' ||
    field.type === 'rating' ||
    field.type === 'autonumber' ||
    field.type === 'duration'
  )
    return 'number'
  if (field.type === 'boolean') return 'boolean'
  if (field.type === 'date' || field.type === 'created_on' || field.type === 'last_modified')
    return 'date'
  if (field.type === 'email') return 'email'
  if (field.type === 'single_select') return 'choice'
  return 'text'
}

const prepareFieldsForImport = (
  fields: FieldMeta[],
  headers: string[]
): { fields: FieldMeta[]; fieldMap: Record<number, number> } => {
  const nextFields = [...fields]
  const fieldMap: Record<number, number> = {}
  const blankFieldIndexes = nextFields
    .map((field, index) => ({ field, index }))
    .filter(({ field }) => field.name.trim() === '')
    .map(({ index }) => index)
  const usedBlankFieldIndexes = new Set<number>()
  let nextFieldId = Math.max(0, ...nextFields.map(field => field.id)) + 1

  headers.forEach((header, csvIndex) => {
    const normalizedHeader = normalizeImportedHeader(header, csvIndex)
    const matchingIndex = nextFields.findIndex(
      field =>
        field.name.trim() !== '' && field.name.toLowerCase() === normalizedHeader.toLowerCase()
    )
    if (matchingIndex >= 0) {
      fieldMap[csvIndex] = matchingIndex
      return
    }

    const blankFieldIndex = blankFieldIndexes.find(index => !usedBlankFieldIndexes.has(index))
    if (blankFieldIndex !== undefined) {
      usedBlankFieldIndexes.add(blankFieldIndex)
      nextFields[blankFieldIndex] = { ...nextFields[blankFieldIndex], name: normalizedHeader }
      fieldMap[csvIndex] = blankFieldIndex
      return
    }

    nextFields.push({
      id: nextFieldId++,
      name: normalizedHeader,
      type: 'text',
      order: nextFields.length + 1,
      primary: nextFields.length === 0,
      readOnly: false,
    })
    fieldMap[csvIndex] = nextFields.length - 1
  })

  return { fields: nextFields, fieldMap }
}

const parseDelimitedLine = (line: string, delimiter: string): string[] => {
  const result: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"' && !inQuotes) {
      inQuotes = true
    } else if (ch === '"' && inQuotes && line[i + 1] === '"') {
      current += '"'
      i++
    } else if (ch === '"' && inQuotes) {
      inQuotes = false
    } else if (ch === delimiter && !inQuotes) {
      result.push(current)
      current = ''
    } else {
      current += ch
    }
  }

  result.push(current)
  return result
}

const parseWhitespaceLine = (line: string): string[] => line.trim().split(/\s+/)

const resetWorkbookDecorations = () => {
  useCellFormatStore.getState().reset()
  useConditionalFormatStore.getState().reset()
  useCommentStore.getState().reset()
  useCellChangeStore.getState().reset()
}

export const getArrowNavigationTarget = (
  from: GridCoord,
  key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
  rowCount: number,
  colCount: number
): GridCoord => {
  switch (key) {
    case 'ArrowUp':
      return { rowIndex: Math.max(0, from.rowIndex - 1), colIndex: from.colIndex }
    case 'ArrowDown':
      return { rowIndex: Math.min(rowCount - 1, from.rowIndex + 1), colIndex: from.colIndex }
    case 'ArrowLeft':
      return { rowIndex: from.rowIndex, colIndex: Math.max(0, from.colIndex - 1) }
    case 'ArrowRight':
      return { rowIndex: from.rowIndex, colIndex: Math.min(colCount - 1, from.colIndex + 1) }
  }
}

export const getFormulaReferenceSelectionTarget = (
  activeCell: GridCoord,
  selection: SelectionRange | null,
  anchorCell: GridCoord | null,
  key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
  extendSelection: boolean,
  rowCount: number,
  colCount: number
): { selection: SelectionRange; activeCell: GridCoord; anchorCell: GridCoord } => {
  const current = selection
    ? { rowIndex: selection.endRow, colIndex: selection.endCol }
    : activeCell
  const next = getArrowNavigationTarget(current, key, rowCount, colCount)
  const anchor = extendSelection ? (anchorCell ?? activeCell) : next

  return {
    selection: {
      startRow: anchor.rowIndex,
      startCol: anchor.colIndex,
      endRow: next.rowIndex,
      endCol: next.colIndex,
    },
    activeCell: next,
    anchorCell: anchor,
  }
}

export const getTabNavigationTarget = (
  from: GridCoord,
  backwards: boolean,
  selection: SelectionRange | null,
  rowCount: number,
  colCount: number
): GridCoord => {
  const bounds = getSelectionBounds(selection)
  if (bounds && (bounds.minRow !== bounds.maxRow || bounds.minCol !== bounds.maxCol)) {
    if (backwards) {
      if (from.colIndex > bounds.minCol)
        return { rowIndex: from.rowIndex, colIndex: from.colIndex - 1 }
      if (from.rowIndex > bounds.minRow)
        return { rowIndex: from.rowIndex - 1, colIndex: bounds.maxCol }
      return { rowIndex: bounds.maxRow, colIndex: bounds.maxCol }
    }
    if (from.colIndex < bounds.maxCol)
      return { rowIndex: from.rowIndex, colIndex: from.colIndex + 1 }
    if (from.rowIndex < bounds.maxRow)
      return { rowIndex: from.rowIndex + 1, colIndex: bounds.minCol }
    return { rowIndex: bounds.minRow, colIndex: bounds.minCol }
  }

  if (!backwards) {
    if (from.colIndex === colCount - 1) {
      return {
        rowIndex: Math.min(Math.max(rowCount - 1, 0), from.rowIndex + 1),
        colIndex: 0,
      }
    }
    return { rowIndex: from.rowIndex, colIndex: Math.min(colCount - 1, from.colIndex + 1) }
  }

  return { rowIndex: from.rowIndex, colIndex: Math.max(0, from.colIndex - 1) }
}

export const getEnterNavigationTarget = (
  from: GridCoord,
  backwards: boolean,
  selection: SelectionRange | null,
  rowCount: number
): GridCoord => {
  const bounds = getSelectionBounds(selection)
  if (bounds && (bounds.minRow !== bounds.maxRow || bounds.minCol !== bounds.maxCol)) {
    if (backwards) {
      if (from.rowIndex > bounds.minRow)
        return { rowIndex: from.rowIndex - 1, colIndex: from.colIndex }
      if (from.colIndex > bounds.minCol)
        return { rowIndex: bounds.maxRow, colIndex: from.colIndex - 1 }
      return { rowIndex: bounds.maxRow, colIndex: bounds.maxCol }
    }
    if (from.rowIndex < bounds.maxRow)
      return { rowIndex: from.rowIndex + 1, colIndex: from.colIndex }
    if (from.colIndex < bounds.maxCol)
      return { rowIndex: bounds.minRow, colIndex: from.colIndex + 1 }
    return { rowIndex: bounds.minRow, colIndex: bounds.minCol }
  }

  return {
    rowIndex: backwards
      ? Math.max(0, from.rowIndex - 1)
      : Math.min(Math.max(rowCount - 1, 0), from.rowIndex + 1),
    colIndex: from.colIndex,
  }
}

interface ExcelState {
  // ── Workbook context ───────────────────────────────
  tables: TableMeta[]
  activeTableId: number | null
  sheet: SheetContext | null
  workbook: NexcelWorkbookV1 | null

  // ── Selection ──────────────────────────────────────
  activeCell: GridCoord | null
  selection: SelectionRange | null
  anchorCell: GridCoord | null // drag/shift anchor

  // ── Edit mode ─────────────────────────────────────
  isEditing: boolean
  editValue: string
  formulaSelectionStart: number
  formulaSelectionEnd: number
  formulaEditor: 'formula-bar' | 'grid' | null

  // ── Status ────────────────────────────────────────
  statusText: string

  // ── Sheet lifecycle ───────────────────────────────
  newSheet: () => Promise<void>
  addColumn: (name?: string) => Promise<void>
  deleteColumn: (fieldId: number) => Promise<void>
  renameField: (fieldId: number, name: string) => Promise<void>

  // ── Sort ──────────────────────────────────────────
  sortConfig: { fieldIndex: number; direction: 'asc' | 'desc' } | null

  // ── Undo / Redo ───────────────────────────────────
  undoStack: RowRecord[][]
  redoStack: RowRecord[][]

  // ── Actions ───────────────────────────────────────
  loadTables: () => Promise<void>
  loadSheet: (tableId: number) => Promise<void>

  setActiveCell: (rowIndex: number, colIndex: number) => void
  setSelection: (startRow: number, startCol: number, endRow: number, endCol: number) => void
  setSelectionState: (
    selection: SelectionRange,
    activeCell?: GridCoord,
    anchorCell?: GridCoord
  ) => void
  setAnchor: (rowIndex: number, colIndex: number) => void

  enterEdit: (value?: string) => void
  exitEdit: (commit: boolean) => void
  setEditValue: (v: string) => void
  setFormulaSelection: (start: number, end?: number) => void
  setFormulaEditor: (editor: 'formula-bar' | 'grid' | null) => void

  commitCell: (rowIndex: number, colIndex: number, rawValue: unknown) => Promise<void>
  clearCells: (coords: GridCoord[]) => Promise<void>
  pasteGrid: (startRow: number, startCol: number, data: string[][]) => Promise<void>

  addRow: () => Promise<void>
  deleteSelectedRows: () => Promise<void>
  insertRowAt: (index: number) => Promise<void>

  // ── Search / filter ───────────────────────────────
  searchText: string
  setSearchText: (text: string) => void
  columnFilters: Record<number, FilterRule>
  setColumnFilter: (fieldId: number, rule: FilterRule | null) => void

  // ── All rows (unfiltered original) ────────────────
  allRows: RowRecord[]

  // ── Sort ──────────────────────────────────────────
  toggleSort: (fieldIndex: number) => void

  // ── Undo / Redo ───────────────────────────────────
  undo: () => void
  redo: () => void

  // ── Export / Import ───────────────────────────────
  exportToCsv: () => void
  exportToXlsx: () => void
  importFromCsv: (file: File, options?: CsvImportOptions) => Promise<void>
  importFromXlsx: (file: File, sheetName?: string) => Promise<void>
  // A multi-sheet workbook waits for the application-level worksheet selector.
  pendingXlsxImport: { file: File; names: string[] } | null
  confirmXlsxImport: (sheetName: string) => Promise<void>
  cancelXlsxImport: () => void

  // ── Template Binding Contract v1 ───────────────────
  createTemplateBindingForSelection: (
    definition: CreateNexcelTemplateBindingInput,
    locatorKind?: 'cell' | 'field' | 'range' | 'table'
  ) => Promise<InsertedNexcelTemplateBinding>
  insertTemplateBindingTargetForSelection: (
    bindingId: string,
    locatorKind?: 'cell' | 'field' | 'range' | 'table'
  ) => Promise<InsertedNexcelTemplateBinding>
  updateTemplateBinding: (
    bindingId: string,
    patch: Partial<Omit<TemplateBindingDefinitionV1, 'binding_id'>>
  ) => Promise<void>
  fillTemplateBindings: (values: Record<string, JsonData>, updatedBy?: string) => Promise<void>
  applyTemplateBindingDefaults: (bindingIds?: string[], updatedBy?: string) => Promise<void>
  clearTemplateBindings: (bindingIds?: string[]) => Promise<void>
  removeTemplateBindingTarget: (targetId: string) => Promise<void>
  refreshTemplateBindingLocators: () => void
  templateBindingsAvailable: () => boolean

  // ── Fill handle ───────────────────────────────────
  fillRange: (
    srcStartRow: number,
    srcStartCol: number,
    srcEndRow: number,
    srcEndCol: number,
    dstStartRow: number,
    dstStartCol: number,
    dstEndRow: number,
    dstEndCol: number
  ) => Promise<void>

  // ── Zoom ──────────────────────────────────────────
  zoomLevel: number // 0.75 | 1.0 | 1.25 | 1.5
  setZoomLevel: (z: number) => void

  // ── Freeze columns ────────────────────────────────
  frozenColCount: number
  toggleFreezeFirstCol: () => void

  // ── Freeze rows ───────────────────────────────────
  frozenRowCount: number
  toggleFreezeFirstRow: () => void

  // ── Column widths (local UI state) ────────────────
  colWidths: Record<number, number>
  setColWidth: (fieldId: number, width: number) => void
  commitColWidth: (fieldId: number, width: number, rollbackWidth?: number) => Promise<void>
  rowHeights: Record<number, number>
  setRowHeight: (rowId: number, height: number) => void
  commitRowHeight: (rowId: number, height: number, rollbackHeight?: number) => Promise<void>

  // ── Deduplicate rows ──────────────────────────────
  deduplicateRows: () => Promise<void>

  // ── Hidden columns ────────────────────────────────
  hiddenFieldIds: number[]
  toggleHideColumn: (fieldId: number) => void
  showAllColumns: () => void

  // ── Cut/Paste ─────────────────────────────────────
  cutSelection: SelectionRange | null
  cutCells: () => void
  clearCutAfterPaste: () => void

  // ── Helpers (pure read) ───────────────────────────
  getCellDisplay: (rowIndex: number, colIndex: number) => string
  getCellRaw: (rowIndex: number, colIndex: number) => unknown
  getFieldAt: (colIndex: number) => FieldMeta | null
  getRowAt: (rowIndex: number) => RowRecord | null

  // Commit by field ID (hidden-column-safe)
  commitCellByField: (rowIndex: number, fieldId: number, rawValue: unknown) => Promise<void>
}

export const useExcelStore = create<ExcelState>((set, get) => {
  // Closure-scoped helper — not part of the public interface
  const pushUndo = () => {
    const { sheet, undoStack } = get()
    if (!sheet) return
    set({ undoStack: [...undoStack.slice(-49), [...sheet.rows]], redoStack: [] })
  }

  // Apply column filters, search text, and sort to allRows → sheet.rows
  const applyFiltersAndSort = () => {
    const { sheet, allRows, searchText, columnFilters, sortConfig } = get()
    if (!sheet) return

    NexcelLogger.filter('debug', 'applyFiltersAndSort', {
      totalRows: allRows.length,
      activeFilters: Object.keys(columnFilters).length,
      searchText,
      sortConfig,
    })

    let rows = [...allRows]

    // Apply column filters
    const activeFilters = Object.entries(columnFilters)
    if (activeFilters.length > 0) {
      rows = rows.filter(row => {
        return activeFilters.every(([fieldIdStr, rule]) => {
          const fieldId = parseInt(fieldIdStr, 10)
          const field = sheet.fields.find(f => f.id === fieldId)
          if (!field) return true
          const raw = row.fields[fieldId]
          const strVal = renderCellValue(raw, field).toLowerCase()
          const ruleVal = rule.value.toLowerCase()
          switch (rule.type) {
            case 'contains':
              return strVal.includes(ruleVal)
            case 'equals':
              return strVal === ruleVal
            case 'is_empty':
              return strVal === ''
            case 'not_empty':
              return strVal !== ''
            case 'gt':
              return parseFloat(strVal) > parseFloat(ruleVal)
            case 'lt':
              return parseFloat(strVal) < parseFloat(ruleVal)
            default:
              return true
          }
        })
      })
    }

    // Apply search text
    if (searchText.trim()) {
      const q = searchText.toLowerCase()
      rows = rows.filter(row =>
        sheet.fields.some(field => {
          const val = renderCellValue(row.fields[field.id] ?? '', field)
          return val.toLowerCase().includes(q)
        })
      )
    }

    // Apply sort
    if (sortConfig !== null) {
      const field = sheet.fields[sortConfig.fieldIndex]
      if (field) {
        rows = rows.sort((a, b) => {
          const valA = a.fields[field.id]
          const valB = b.fields[field.id]
          let cmp = 0
          if (field.type === 'number' || field.type === 'rating' || field.type === 'autonumber') {
            cmp = (parseFloat(String(valA ?? 0)) || 0) - (parseFloat(String(valB ?? 0)) || 0)
          } else if (
            field.type === 'date' ||
            field.type === 'created_on' ||
            field.type === 'last_modified'
          ) {
            cmp = Date.parse(String(valA ?? '')) - Date.parse(String(valB ?? ''))
          } else if (field.type === 'boolean') {
            cmp = (valA ? 1 : 0) - (valB ? 1 : 0)
          } else {
            const sa = renderCellValue(valA, field)
            const sb = renderCellValue(valB, field)
            cmp = sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' })
          }
          return sortConfig.direction === 'asc' ? cmp : -cmp
        })
      }
    }

    NexcelLogger.filter('info', 'filtered', { resultRows: rows.length })
    set({ sheet: { ...sheet, rows } })
  }

  const getFieldForCol = (rowIndex: number, colIndex: number) => {
    const { sheet, hiddenFieldIds } = get()
    if (!sheet) return { field: null, row: null as RowRecord | null }
    const field = getFieldByVisibleCol(sheet, hiddenFieldIds, colIndex)
    const row = sheet.rows[rowIndex] ?? null
    return { field, row }
  }

  const tableFromState = (sheet: SheetContext, rows = get().allRows): HashiNexcelTableData => ({
    ...(sheet.stable_id ? { stable_id: sheet.stable_id } : {}),
    ...(sheet.worksheet_id ? { worksheet_id: sheet.worksheet_id } : {}),
    worksheet_name: sheet.tableName,
    ...(sheet.visibility ? { visibility: sheet.visibility } : {}),
    ...(sheet.review_exposure ? { review_exposure: sheet.review_exposure } : {}),
    merged_ranges: sheet.merged_ranges ?? [],
    drawings: sheet.drawings ?? [],
    diagnostic_ids: sheet.diagnostic_ids ?? [],
    fields: sheet.fields,
    rows,
  })

  const workbookLocatorSource = (
    workbook: NexcelWorkbookV1 | null,
    table: HashiNexcelTableData
  ): unknown => {
    if (!workbook || !table.worksheet_id) return table
    return {
      worksheets: workbook.worksheets.map(worksheet =>
        worksheet.worksheet_id === table.worksheet_id
          ? { ...worksheet, table }
          : worksheet
      ),
    }
  }

  const restoreBindingRegistry = (
    previous: unknown | undefined,
    table: HashiNexcelTableData,
    workbook = get().workbook
  ) => {
    useTemplateBindingStore.getState().load(previous, {
      expectedSurface: 'nexcel',
      locatorIndex: buildNexcelBindingLocatorIndex(workbookLocatorSource(workbook, table)),
    })
  }

  const persistBindingMutation = async (
    previous: unknown | undefined,
    { reconcileRows = false }: { reconcileRows?: boolean } = {}
  ) => {
    const sheet = get().sheet
    if (!(adapter instanceof HashiNexcelAdapter) || !sheet) {
      throw new Error('Template bindings require an HASHI Nexcel artefact.')
    }
    const originalTable = tableFromState(sheet)
    try {
      const nextRows = reconcileRows
        ? reconcileGeneratedBindingRows({ ...sheet, rows: get().allRows })
        : get().allRows
      const nextTable = tableFromState(sheet, nextRows)
      useTemplateBindingStore
        .getState()
        .setLocatorIndex(
          buildNexcelBindingLocatorIndex(workbookLocatorSource(get().workbook, nextTable))
        )
      const report = useTemplateBindingStore.getState().validate()
      if (!report.writable) throw new Error('Template binding mutation failed validation.')
      const registry = useTemplateBindingStore.getState().exportRegistry()
      if (reconcileRows && get().workbook) {
        const workbookTables = get().workbook!.worksheets.map((worksheet, index) => {
          const sourceTable = worksheet.worksheet_id === sheet.worksheet_id
            ? nextTable
            : runtimeNexcelTable(worksheet)
          const projectionSheet = {
            ...sourceTable,
            tableId:
              get().tables.find(table => table.stable_id === sourceTable.stable_id)?.id
              ?? index + 1,
            tableName: sourceTable.worksheet_name ?? worksheet.name,
            viewId: null,
            totalCount: sourceTable.rows.length,
            isLoading: false,
            error: null,
          } as SheetContext
          return {
            ...sourceTable,
            rows: reconcileGeneratedBindingRows(projectionSheet),
          }
        })
        await adapter.saveTemplateBindingWorkbookState(registry, workbookTables, sheet.tableId)
      } else {
        await adapter.saveTemplateBindingState(registry, nextTable, sheet.tableId)
      }
      const refreshed = await adapter.loadSnapshot(sheet.tableId).catch(() => null)
      set({
        workbook: refreshed?.workbook ?? get().workbook,
        allRows: refreshed?.table.rows ?? nextRows,
        sheet: {
          ...sheet,
          ...(refreshed?.table ?? {}),
          tableName: refreshed?.table.worksheet_name ?? sheet.tableName,
          rows: refreshed?.table.rows ?? nextRows,
          totalCount: refreshed?.table.rows.length ?? nextRows.length,
        },
        statusText:
          report.diagnostics.length > 0
            ? `Template binding warning: ${report.diagnostics[0].code}`
            : 'Template bindings saved',
      })
    } catch (error) {
      restoreBindingRegistry(previous, originalTable)
      throw error
    }
  }

  return {
    tables: [makeDefaultTableMeta()],
    activeTableId: DEFAULT_TABLE_ID,
    sheet: makeBlankSheet(),
    workbook: null,
    activeCell: DEFAULT_ACTIVE_CELL,
    selection: DEFAULT_SELECTION,
    anchorCell: DEFAULT_ACTIVE_CELL,
    isEditing: false,
    editValue: '',
    formulaSelectionStart: 0,
    formulaSelectionEnd: 0,
    formulaEditor: null,
    statusText: 'Ready',
    searchText: '',
    sortConfig: null,
    columnFilters: {},
    allRows: makeBlankRows(),
    undoStack: [],
    redoStack: [],
    zoomLevel: 1.0,
    frozenColCount: 0,
    frozenRowCount: 0,
    colWidths: {},
    rowHeights: {},
    hiddenFieldIds: [],
    cutSelection: null,

    // ── Data loading ──────────────────────────────────

    loadTables: async () => {
      const tables = await adapter.getTables(configuredDbId)
      set({ tables })
      // Register every table in the platform object registry so WORDO can reference them
      tables.forEach(t =>
        objectRegistry.register({
          id: makeObjectId('nexcel', t.id),
          shell: 'nexcel',
          label: t.name,
        })
      )
      if (tables.length > 0 && (adapter instanceof HashiNexcelAdapter || get().sheet === null)) {
        await get().loadSheet(tables.find(table => table.active)?.id ?? tables[0].id)
      }
    },

    loadSheet: async (tableId: number) => {
      set(s => ({
        sheet: s.sheet
          ? { ...s.sheet, isLoading: true, error: null }
          : {
              tableId,
              tableName: '',
              viewId: null,
              fields: [],
              rows: [],
              totalCount: 0,
              isLoading: true,
              error: null,
            },
        activeTableId: tableId,
      }))

      try {
        if (adapter instanceof HashiNexcelAdapter) {
          const snapshot = await adapter.loadSnapshot(tableId)
          const rows = snapshot.table.rows.map(row => ({
            ...row,
            fields: Object.fromEntries(
              Object.entries(row.fields || {}).map(([key, value]) => [Number(key), value])
            ) as Record<number, unknown>,
          }))
          const tableName = get().tables.find(t => t.id === tableId)?.name ?? 'Sheet1'
          const runtimeTable = { ...snapshot.table, rows }
          const dimensions = hydrateNexcelRuntimeDimensions(runtimeTable, snapshot.workbook)
          const locatorIndex = buildNexcelBindingLocatorIndex(
            workbookLocatorSource(snapshot.workbook ?? null, runtimeTable)
          )
          useTemplateBindingStore.getState().load(snapshot.templateBindings, {
            expectedSurface: 'nexcel',
            locatorIndex,
          })
          set({
            sheet: {
              tableId,
              ...(snapshot.table.stable_id ? { stable_id: snapshot.table.stable_id } : {}),
              ...(snapshot.table.worksheet_id ? { worksheet_id: snapshot.table.worksheet_id } : {}),
              tableName,
              viewId: DEFAULT_VIEW_ID,
              fields: snapshot.table.fields,
              rows,
              totalCount: rows.length,
              isLoading: false,
              error: null,
              ...(snapshot.table.visibility ? { visibility: snapshot.table.visibility } : {}),
              ...(snapshot.table.review_exposure
                ? { review_exposure: snapshot.table.review_exposure }
                : {}),
              merged_ranges: snapshot.table.merged_ranges ?? [],
              drawings: snapshot.table.drawings ?? [],
              diagnostic_ids: snapshot.table.diagnostic_ids ?? [],
            },
            workbook: snapshot.workbook ?? null,
            allRows: rows,
            columnFilters: {},
            statusText: `${rows.length} rows`,
            undoStack: [],
            redoStack: [],
            colWidths: dimensions.colWidths,
            rowHeights: dimensions.rowHeights,
            hiddenFieldIds: [],
          })
          return
        }
        const [fields, views, rowsResult] = await Promise.all([
          adapter.getFields(tableId),
          adapter.getViews(tableId),
          adapter.getRows(tableId, null, 1, 200),
        ])
        const tableName = get().tables.find(t => t.id === tableId)?.name ?? `Table ${tableId}`
        NexcelLogger.store('info', 'loadSheet', { tableId, rows: rowsResult.total })
        set({
          sheet: {
            tableId,
            tableName,
            viewId: views[0]?.id ?? null,
            fields,
            rows: rowsResult.rows,
            totalCount: rowsResult.total,
            isLoading: false,
            error: null,
          },
          workbook: null,
          allRows: rowsResult.rows,
          columnFilters: {},
          statusText: `${rowsResult.total} rows`,
          undoStack: [],
          redoStack: [],
          colWidths: {},
          rowHeights: {},
          hiddenFieldIds: [],
        })
        useTemplateBindingStore.getState().reset()
      } catch (err) {
        set(s => ({ sheet: s.sheet ? { ...s.sheet, isLoading: false, error: String(err) } : null }))
      }
    },

    // ── Selection ─────────────────────────────────────

    setActiveCell: (rowIndex, colIndex) =>
      set({
        activeCell: { rowIndex, colIndex },
        anchorCell: { rowIndex, colIndex },
        selection: { startRow: rowIndex, startCol: colIndex, endRow: rowIndex, endCol: colIndex },
        isEditing: false,
        formulaEditor: null,
      }),

    setSelection: (startRow, startCol, endRow, endCol) =>
      set({
        selection: { startRow, startCol, endRow, endCol },
        activeCell: { rowIndex: endRow, colIndex: endCol },
      }),

    setSelectionState: (selection, activeCell, anchorCell) =>
      set({
        selection,
        ...(activeCell ? { activeCell } : {}),
        ...(anchorCell ? { anchorCell } : {}),
      }),

    setAnchor: (rowIndex, colIndex) => set({ anchorCell: { rowIndex, colIndex } }),

    // ── Edit mode ─────────────────────────────────────

    enterEdit: value => {
      const { activeCell, getCellDisplay, getCellRaw } = get()
      if (!activeCell) return
      const current =
        value !== undefined
          ? value
          : String(
              getCellRaw(activeCell.rowIndex, activeCell.colIndex) ??
                getCellDisplay(activeCell.rowIndex, activeCell.colIndex)
            )
      set({
        isEditing: true,
        editValue: current,
        formulaSelectionStart: current.length,
        formulaSelectionEnd: current.length,
        formulaEditor: null,
      })
    },

    exitEdit: commit => {
      const { activeCell, editValue } = get()
      set({
        isEditing: false,
        formulaSelectionStart: 0,
        formulaSelectionEnd: 0,
        formulaEditor: null,
      })
      if (commit && activeCell) {
        get().commitCell(activeCell.rowIndex, activeCell.colIndex, editValue)
      }
    },

    setEditValue: v => set({ editValue: v }),
    setFormulaSelection: (start, end = start) =>
      set({ formulaSelectionStart: start, formulaSelectionEnd: end }),
    setFormulaEditor: editor => set({ formulaEditor: editor }),

    // ── Data mutations ────────────────────────────────

    commitCell: async (rowIndex: number, colIndex: number, rawValue: unknown) => {
      const { sheet, allRows } = get()
      if (!sheet) return
      const { field, row } = getFieldForCol(rowIndex, colIndex)
      if (!field || !row) return

      const bindingProjection = getNexcelCellBindingProjection(sheet, row, field)
      if (bindingProjection) {
        const definition = useTemplateBindingStore
          .getState()
          .registry?.bindings.find(
            candidate => candidate.binding_id === bindingProjection.bindingId
          )
        if (!definition || definition.cardinality !== 'scalar') {
          set({ statusText: 'Edit list/table bindings in the Template Binding inspector.' })
          return
        }
        try {
          await get().fillTemplateBindings({
            [definition.binding_id]: coerceScalarBindingInput(definition, rawValue),
          })
        } catch (error) {
          set({ statusText: `Error: ${String(error)}` })
        }
        return
      }

      const oldValue = row.fields[field.id]
      useCellChangeStore.getState().recordChange({
        cellRef: `${row.id}:${field.id}`,
        fieldId: field.id,
        rowId: row.id,
        oldValue,
        newValue: rawValue,
        source: 'user_edit',
      })

      pushUndo()

      // Optimistic update in sheet.rows
      const newRows = [...sheet.rows]
      const fieldIndex = sheet.fields.findIndex(candidate => candidate.id === field.id)
      newRows[rowIndex] = withRuntimeCellValue(row, field, rawValue, rowIndex, fieldIndex)
      // Sync to allRows
      const newAllRows = allRows.map((candidate, allRowIndex) =>
        candidate.id === row.id
          ? withRuntimeCellValue(candidate, field, rawValue, allRowIndex, fieldIndex)
          : candidate
      )
      set({ sheet: { ...sheet, rows: newRows }, allRows: newAllRows })

      try {
        await adapter.updateCell(sheet.tableId, row.id, field.id, rawValue)
      } catch (err) {
        // Rollback on error
        set({ sheet: { ...sheet, rows: [...sheet.rows] }, statusText: `Error: ${String(err)}` })
      }
    },

    clearCells: async coords => {
      const { sheet, allRows, hiddenFieldIds } = get()
      if (!sheet) return

      pushUndo()

      const updates: Array<{ rowId: number; fieldId: number; value: unknown }> = []
      const bindingIdsToClear = new Set<string>()
      const newRows = [...sheet.rows]
      let newAllRows = [...allRows]

      for (const { rowIndex, colIndex } of coords) {
        const field = getFieldByVisibleCol(sheet, hiddenFieldIds, colIndex)
        const row = newRows[rowIndex]
        if (!field || !row || field.readOnly) continue
        const binding = getNexcelCellBindingProjection(sheet, row, field)
        if (binding) {
          bindingIdsToClear.add(binding.bindingId)
          continue
        }
        const fieldIndex = sheet.fields.findIndex(candidate => candidate.id === field.id)
        newRows[rowIndex] = withRuntimeCellValue(row, field, '', rowIndex, fieldIndex)
        // Sync to allRows so applyFiltersAndSort() doesn't revert the clear
        const allIdx = newAllRows.findIndex(r => r.id === row.id)
        if (allIdx >= 0) {
          newAllRows[allIdx] = withRuntimeCellValue(
            newAllRows[allIdx],
            field,
            '',
            allIdx,
            fieldIndex
          )
        }
        updates.push({ rowId: row.id, fieldId: field.id, value: '' })
      }

      set({ sheet: { ...sheet, rows: newRows }, allRows: newAllRows })
      if (updates.length > 0) {
        await adapter.batchUpdate(sheet.tableId, updates)
      }
      if (bindingIdsToClear.size > 0) {
        await get().clearTemplateBindings([...bindingIdsToClear])
      }
    },

    pasteGrid: async (startRow, startCol, data) => {
      const { sheet, hiddenFieldIds, allRows } = get()
      if (!sheet) return

      pushUndo()

      const updates: Array<{ rowId: number; fieldId: number; value: unknown }> = []
      const bindingValues: Record<string, JsonData> = {}
      const bindingValueConflicts = new Set<string>()
      const newRows = [...sheet.rows]
      let newAllRows = [...allRows]

      for (let rOff = 0; rOff < data.length; rOff++) {
        for (let cOff = 0; cOff < data[rOff].length; cOff++) {
          const rIdx = startRow + rOff
          const cIdx = startCol + cOff
          const field = getFieldByVisibleCol(sheet, hiddenFieldIds, cIdx)
          const row = newRows[rIdx]
          if (!field || !row || field.readOnly) continue
          const val = data[rOff][cOff].trim()
          const binding = getNexcelCellBindingProjection(sheet, row, field)
          if (binding) {
            const definition = useTemplateBindingStore
              .getState()
              .registry?.bindings.find(candidate => candidate.binding_id === binding.bindingId)
            if (!definition || definition.cardinality !== 'scalar') {
              bindingValueConflicts.add(binding.bindingId)
              continue
            }
            const nextValue = coerceScalarBindingInput(definition, val)
            if (
              Object.prototype.hasOwnProperty.call(bindingValues, binding.bindingId) &&
              JSON.stringify(bindingValues[binding.bindingId]) !== JSON.stringify(nextValue)
            )
              bindingValueConflicts.add(binding.bindingId)
            else bindingValues[binding.bindingId] = nextValue
            continue
          }
          const oldValue = row.fields[field.id]
          useCellChangeStore.getState().recordChange({
            cellRef: `${row.id}:${field.id}`,
            fieldId: field.id,
            rowId: row.id,
            oldValue,
            newValue: val,
            source: 'paste',
          })
          const fieldIndex = sheet.fields.findIndex(candidate => candidate.id === field.id)
          newRows[rIdx] = withRuntimeCellValue(row, field, val, rIdx, fieldIndex)
          const allIdx = newAllRows.findIndex(candidate => candidate.id === row.id)
          if (allIdx >= 0) {
            newAllRows[allIdx] = withRuntimeCellValue(
              newAllRows[allIdx],
              field,
              val,
              allIdx,
              fieldIndex
            )
          }
          updates.push({ rowId: row.id, fieldId: field.id, value: val })
        }
      }

      const pastedRowCount = Math.max(1, data.length)
      const pastedColCount = Math.max(1, ...data.map(row => row.length))
      const endRow = Math.min(sheet.rows.length - 1, startRow + pastedRowCount - 1)
      const endCol = Math.min(
        getVisibleFields(sheet, hiddenFieldIds).length - 1,
        startCol + pastedColCount - 1
      )

      set({
        sheet: { ...sheet, rows: newRows },
        allRows: newAllRows,
        activeCell: { rowIndex: startRow, colIndex: startCol },
        anchorCell: { rowIndex: startRow, colIndex: startCol },
        selection: { startRow, startCol, endRow, endCol },
      })
      if (updates.length > 0) {
        await adapter.batchUpdate(sheet.tableId, updates)
      }
      bindingValueConflicts.forEach(bindingId => {
        delete bindingValues[bindingId]
      })
      if (Object.keys(bindingValues).length > 0) await get().fillTemplateBindings(bindingValues)
      if (bindingValueConflicts.size > 0) {
        set({
          statusText:
            'Paste skipped list/table bindings or conflicting values for one repeated binding.',
        })
      }
    },

    // ── Row mutations ─────────────────────────────────

    addRow: async () => {
      const { sheet, allRows } = get()
      if (!sheet) return

      pushUndo()

      const newId = Math.max(...allRows.map(r => r.id), 0) + 1
      const newRow: RowRecord = {
        id: newId,
        ...(sheet.stable_id
          ? { stable_id: createTemplateBindingId('row') as RowRecord['stable_id'] }
          : {}),
        order: `${allRows.length + 1}.00000000000000000000`,
        fields: {},
      }
      const newAllRows = [...allRows, newRow]
      NexcelLogger.store('info', 'addRow', { newId })
      set({ allRows: newAllRows })
      applyFiltersAndSort()
      set(s => ({ sheet: s.sheet ? { ...s.sheet, totalCount: s.sheet.totalCount + 1 } : null }))
    },

    deleteSelectedRows: async () => {
      const { sheet, allRows, selection } = get()
      if (!sheet || !selection) return

      pushUndo()

      const minRow = Math.min(selection.startRow, selection.endRow)
      const maxRow = Math.max(selection.startRow, selection.endRow)
      // Get IDs of rows to delete from the current filtered view
      const idsToDelete = new Set(sheet.rows.slice(minRow, maxRow + 1).map(r => r.id))
      const stableIdsToDelete = new Set(
        sheet.rows
          .slice(minRow, maxRow + 1)
          .map(row => row.stable_id)
          .filter(Boolean)
      )
      const affectedTargets =
        useTemplateBindingStore.getState().registry?.targets.filter(target => {
          if (target.surface !== 'nexcel') return false
          if (
            sheet.rows
              .slice(minRow, maxRow + 1)
              .some(row => row.generated_by_target_id === target.target_id)
          )
            return true
          const locator = target.locator
          const rowIds =
            locator.kind === 'cell'
              ? [locator.row_id]
              : locator.kind === 'field'
                ? (locator.row_ids ?? [])
                : locator.kind === 'range'
                  ? locator.row_ids
                  : []
          return rowIds.some(rowId => stableIdsToDelete.has(rowId))
        }) ?? []
      if (affectedTargets.length > 0) {
        set({
          statusText: `Remove ${affectedTargets.length} affected template binding target(s) before deleting these rows.`,
        })
        return
      }
      const newAllRows = allRows.filter(r => !idsToDelete.has(r.id))
      const deletedCount = idsToDelete.size
      NexcelLogger.store('info', 'deleteSelectedRows', { deletedCount })
      set({ allRows: newAllRows })
      applyFiltersAndSort()
      set(s => ({
        sheet: s.sheet ? { ...s.sheet, totalCount: s.sheet.totalCount - deletedCount } : null,
        activeCell: {
          rowIndex: Math.min(minRow, Math.max(0, newAllRows.length - 1)),
          colIndex: selection.startCol,
        },
        selection: null,
      }))
    },

    insertRowAt: async (index: number) => {
      const { sheet, allRows } = get()
      if (!sheet) return

      pushUndo()

      const newId = Math.max(...allRows.map(r => r.id), 0) + 1
      const newRow: RowRecord = {
        id: newId,
        ...(sheet.stable_id
          ? { stable_id: createTemplateBindingId('row') as RowRecord['stable_id'] }
          : {}),
        order: `${newId}.00`,
        fields: {},
      }
      // Insert into allRows at the corresponding position in the filtered view
      const refRow = sheet.rows[index]
      const allRowsIndex = refRow ? allRows.findIndex(r => r.id === refRow.id) : allRows.length
      const newAllRows = [...allRows]
      newAllRows.splice(allRowsIndex, 0, newRow)
      NexcelLogger.store('info', 'insertRowAt', { index, newId })
      set({ allRows: newAllRows })
      applyFiltersAndSort()
      set(s => ({ sheet: s.sheet ? { ...s.sheet, totalCount: s.sheet.totalCount + 1 } : null }))
    },

    // ── Search / filter ───────────────────────────────

    setSearchText: text => {
      NexcelLogger.filter('debug', 'setSearchText', { text })
      set({ searchText: text })
      applyFiltersAndSort()
    },

    setColumnFilter: (fieldId, rule) => {
      const { columnFilters } = get()
      if (rule === null) {
        const updated = { ...columnFilters }
        delete updated[fieldId]
        NexcelLogger.filter('info', 'clearColumnFilter', { fieldId })
        set({ columnFilters: updated })
      } else {
        NexcelLogger.filter('info', 'setColumnFilter', { fieldId, rule })
        set({ columnFilters: { ...columnFilters, [fieldId]: rule } })
      }
      applyFiltersAndSort()
    },

    // ── Sort ──────────────────────────────────────────

    toggleSort: fieldIndex => {
      const { sheet, hiddenFieldIds, sortConfig } = get()
      const actualFieldIndex = getActualFieldIndexFromVisibleCol(sheet, hiddenFieldIds, fieldIndex)
      if (actualFieldIndex < 0) return
      let newSortConfig: typeof sortConfig
      if (sortConfig?.fieldIndex === actualFieldIndex) {
        if (sortConfig.direction === 'asc') {
          newSortConfig = { fieldIndex: actualFieldIndex, direction: 'desc' }
        } else {
          newSortConfig = null
        }
      } else {
        newSortConfig = { fieldIndex: actualFieldIndex, direction: 'asc' }
      }
      NexcelLogger.filter('debug', 'toggleSort', { fieldIndex: actualFieldIndex, newSortConfig })
      set({ sortConfig: newSortConfig })
      applyFiltersAndSort()
    },

    // ── Undo / Redo ───────────────────────────────────

    undo: () => {
      const { undoStack, redoStack, sheet } = get()
      if (!sheet || undoStack.length === 0) return
      const prev = undoStack[undoStack.length - 1]
      const newUndoStack = undoStack.slice(0, -1)
      const newRedoStack = [...redoStack, [...sheet.rows]]
      set({
        sheet: { ...sheet, rows: prev },
        undoStack: newUndoStack,
        redoStack: newRedoStack,
      })
    },

    redo: () => {
      const { undoStack, redoStack, sheet } = get()
      if (!sheet || redoStack.length === 0) return
      const next = redoStack[redoStack.length - 1]
      const newRedoStack = redoStack.slice(0, -1)
      const newUndoStack = [...undoStack, [...sheet.rows]]
      set({
        sheet: { ...sheet, rows: next },
        undoStack: newUndoStack,
        redoStack: newRedoStack,
      })
    },

    // ── Sheet lifecycle ───────────────────────────────

    newSheet: async () => {
      const { sheet } = get()
      if (!sheet) return
      NexcelLogger.store('info', 'newSheet', {})
      resetWorkbookDecorations()

      if (adapter instanceof HashiNexcelAdapter) {
        try {
          const table = await adapter.resetBlank(get().activeTableId ?? undefined)
          useTemplateBindingStore.getState().reset()
          const blankSheet: SheetContext = {
            ...makeBlankSheet(table.fields, table.rows),
            ...(table.stable_id ? { stable_id: table.stable_id } : {}),
            ...(table.worksheet_id ? { worksheet_id: table.worksheet_id } : {}),
            tableName: table.worksheet_name ?? sheet.tableName,
            ...(table.visibility ? { visibility: table.visibility } : {}),
            ...(table.review_exposure ? { review_exposure: table.review_exposure } : {}),
            merged_ranges: table.merged_ranges ?? [],
            drawings: table.drawings ?? [],
            diagnostic_ids: table.diagnostic_ids ?? [],
          }
          set({
            allRows: table.rows,
            sheet: blankSheet,
            undoStack: [],
            redoStack: [],
            sortConfig: null,
            columnFilters: {},
            searchText: '',
            selection: DEFAULT_SELECTION,
            activeCell: DEFAULT_ACTIVE_CELL,
            anchorCell: DEFAULT_ACTIVE_CELL,
            statusText: 'Ready',
          })
          return
        } catch (error) {
          set({ statusText: `Error: ${String(error)}` })
          return
        }
      }

      // Reset standalone api-server state first so it stays in sync
      try {
        const res = await fetch(apiUrl('/api/nexcel/reset-blank'), { method: 'POST' })
        if (res.ok) {
          const data = await res.json()
          const serverFields: FieldMeta[] = data.data?.fields ?? []
          const rowCount: number = data.data?.rowCount ?? DEFAULT_ROW_COUNT
          const blankRows = makeBlankRows(rowCount)
          const blankSheet = makeBlankSheet(serverFields, blankRows)
          set({
            allRows: blankRows,
            sheet: blankSheet,
            undoStack: [],
            redoStack: [],
            sortConfig: null,
            columnFilters: {},
            searchText: '',
            tables: [makeDefaultTableMeta()],
            workbook: null,
            activeTableId: DEFAULT_TABLE_ID,
            selection: DEFAULT_SELECTION,
            activeCell: DEFAULT_ACTIVE_CELL,
            anchorCell: DEFAULT_ACTIVE_CELL,
            isEditing: false,
            editValue: '',
            formulaSelectionStart: 0,
            formulaSelectionEnd: 0,
            formulaEditor: null,
            frozenRowCount: 0,
            frozenColCount: 0,
            colWidths: {},
            rowHeights: {},
            zoomLevel: 1.0,
            hiddenFieldIds: [],
            cutSelection: null,
            statusText: 'Ready',
          })
          return
        }
      } catch {
        // fall through to local-only reset if server unreachable
      }

      // Fallback: local-only reset (server unreachable)
      const blankFields = makeBlankFields()
      const blankRows = makeBlankRows()

      set({
        tables: [makeDefaultTableMeta()],
        workbook: null,
        activeTableId: DEFAULT_TABLE_ID,
        allRows: blankRows,
        sheet: makeBlankSheet(blankFields, blankRows),
        undoStack: [],
        redoStack: [],
        sortConfig: null,
        columnFilters: {},
        searchText: '',
        selection: DEFAULT_SELECTION,
        activeCell: DEFAULT_ACTIVE_CELL,
        anchorCell: DEFAULT_ACTIVE_CELL,
        isEditing: false,
        editValue: '',
        formulaSelectionStart: 0,
        formulaSelectionEnd: 0,
        formulaEditor: null,
        frozenRowCount: 0,
        frozenColCount: 0,
        colWidths: {},
        rowHeights: {},
        zoomLevel: 1.0,
        hiddenFieldIds: [],
        cutSelection: null,
        statusText: 'Ready',
      })
    },

    addColumn: async (name?: string) => {
      const { sheet } = get()
      if (!sheet) return
      const colName = name ?? `Column ${sheet.fields.length + 1}`
      NexcelLogger.store('info', 'addColumn', { name: colName })
      if (adapter instanceof HashiNexcelAdapter) {
        try {
          const newField = await adapter.addColumn(colName, get().activeTableId ?? undefined)
          set(s => ({
            sheet: s.sheet ? { ...s.sheet, fields: [...s.sheet.fields, newField] } : s.sheet,
          }))
        } catch (error) {
          set({ statusText: `Error: ${String(error)}` })
        }
        return
      }
      const res = await fetch(apiUrl('/api/nexcel/columns'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: colName, type: 'text' }),
      }).catch(() => null)
      if (!res?.ok) return
      const data = await res.json()
      const newField: FieldMeta = data.data
      set(s => ({
        sheet: s.sheet ? { ...s.sheet, fields: [...s.sheet.fields, newField] } : s.sheet,
      }))
    },

    deleteColumn: async (fieldId: number) => {
      const { sheet } = get()
      if (!sheet) return
      const stableFieldId = sheet.fields.find(field => field.id === fieldId)?.stable_id
      const affectedTargets = stableFieldId
        ? (useTemplateBindingStore.getState().registry?.targets.filter(target => {
            if (target.surface !== 'nexcel') return false
            const locator = target.locator
            return locator.kind === 'cell'
              ? locator.field_id === stableFieldId
              : locator.kind === 'field'
                ? locator.field_id === stableFieldId
                : locator.kind === 'range'
                  ? locator.field_ids.includes(stableFieldId)
                  : locator.table_id === sheet.stable_id
          }) ?? [])
        : []
      if (affectedTargets.length > 0) {
        set({
          statusText: `Remove ${affectedTargets.length} affected template binding target(s) before deleting this column.`,
        })
        return
      }
      NexcelLogger.store('info', 'deleteColumn', { fieldId })
      if (adapter instanceof HashiNexcelAdapter) {
        try {
          await adapter.deleteColumn(fieldId, get().activeTableId ?? undefined)
        } catch (error) {
          set({ statusText: `Error: ${String(error)}` })
          return
        }
      } else {
        const res = await fetch(apiUrl(`/api/nexcel/columns/${fieldId}`), {
          method: 'DELETE',
        }).catch(() => null)
        if (!res?.ok) return
      }
      set(s => {
        if (!s.sheet) return s
        const newAllRows = s.allRows.map(r => {
          const f = { ...r.fields }
          delete f[fieldId]
          return { ...r, fields: f }
        })
        return {
          allRows: newAllRows,
          sheet: {
            ...s.sheet,
            fields: s.sheet.fields.filter(f => f.id !== fieldId),
            rows: s.sheet.rows.map(r => {
              const f = { ...r.fields }
              delete f[fieldId]
              return { ...r, fields: f }
            }),
          },
        }
      })
    },

    renameField: async (fieldId: number, name: string) => {
      if (adapter instanceof HashiNexcelAdapter) {
        try {
          await adapter.renameColumn(fieldId, name, get().activeTableId ?? undefined)
        } catch (error) {
          set({ statusText: `Error: ${String(error)}` })
          return
        }
      } else {
        const res = await fetch(apiUrl(`/api/nexcel/columns/${fieldId}`), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }).catch(() => null)
        if (!res?.ok) return
      }
      set(s => ({
        sheet: s.sheet
          ? { ...s.sheet, fields: s.sheet.fields.map(f => (f.id === fieldId ? { ...f, name } : f)) }
          : s.sheet,
      }))
    },

    // ── Export ────────────────────────────────────────

    exportToCsv: () => {
      const { sheet } = get()
      if (!sheet) return
      const bindingState = useTemplateBindingStore.getState()
      if (bindingState.report.diagnostics.some(diagnostic => diagnostic.severity === 'error')) {
        if (typeof window !== 'undefined') window.alert(templateBindingText().invalidContract)
        return
      }
      if (
        bindingState.registry?.targets.some(target => target.surface === 'nexcel') &&
        typeof window !== 'undefined' &&
        !window.confirm(
          `${templateBindingText().officeFlattenWarning}\n\n${templateBindingText().continueExport}`
        )
      )
        return

      const csvField = (value: unknown) => {
        const safe = spreadsheetInjectionSafeText(value)
        return `"${safe.replace(/"/g, '""')}"`
      }

      // Build header row
      const headers = sheet.fields.map(f => csvField(f.name))

      // Build data rows
      const rows = sheet.rows.map(row =>
        sheet.fields
          .map(field => {
            return csvField(cellWorkingCopyValue(sheet, row, field))
          })
          .join(',')
      )

      const csv = [headers.join(','), ...rows].join('\n')
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
      import('../../../platform/native/useNativeBridge').then(({ saveFile }) => {
        saveFile({
          defaultName: `${sheet.tableName}.csv`,
          filters: [{ name: 'CSV', extensions: ['csv'] }],
          data: blob,
        })
      })
    },

    importFromCsv: async (file: File, options) => {
      const text = await file.text()
      const lines = text.split(/\r?\n/).filter(l => l.trim())
      if (lines.length === 0) return
      const mode = options?.mode ?? 'delimiter'
      const delimiter = options?.delimiter ?? ','
      const parse =
        mode === 'whitespace'
          ? parseWhitespaceLine
          : (line: string) => parseDelimitedLine(line, delimiter)

      const headers = parse(lines[0])
      const { sheet, allRows } = get()
      if (!sheet) return

      const preparedImport = prepareFieldsForImport(sheet.fields, headers)
      const importedFields = sheet.stable_id
        ? preparedImport.fields.map(field => ({
            ...field,
            stable_id:
              field.stable_id ?? (createTemplateBindingId('fld') as FieldMeta['stable_id']),
          }))
        : preparedImport.fields
      const { fieldMap } = preparedImport
      const replaceExistingRows = isPristineBlankWorkbook(sheet, allRows)

      // Build imported rows
      const newRows: RowRecord[] = []
      const maxId = Math.max(...allRows.map(r => r.id), 0)

      lines.slice(1).forEach((line, li) => {
        if (!line.trim()) return
        const cols = parse(line)
        const fields: Record<number, unknown> = {}
        cols.forEach((val, ci) => {
          const fi = fieldMap[ci]
          if (fi !== undefined) {
            const field = importedFields[fi]
            fields[field.id] = val
          }
        })
        newRows.push({
          id: maxId + li + 1,
          ...(sheet.stable_id
            ? { stable_id: createTemplateBindingId('row') as RowRecord['stable_id'] }
            : {}),
          order: `${maxId + li + 1}.00`,
          fields,
        })
      })

      const nextAllRows = replaceExistingRows ? newRows : [...allRows, ...newRows]
      set({
        sheet: {
          ...sheet,
          fields: importedFields,
          rows: nextAllRows,
          totalCount: nextAllRows.length,
        },
        allRows: nextAllRows,
        activeCell: DEFAULT_ACTIVE_CELL,
        selection: DEFAULT_SELECTION,
        anchorCell: DEFAULT_ACTIVE_CELL,
        statusText:
          mode === 'whitespace'
            ? `Imported ${newRows.length} rows using whitespace parsing`
            : `Imported ${newRows.length} rows using "${delimiter}" delimiter`,
      })
    },

    exportToXlsx: () => {
      const { sheet, workbook, tables, allRows } = get()
      if (!sheet || typeof window === 'undefined') return
      const bindingState = useTemplateBindingStore.getState()
      if (bindingState.report.diagnostics.some(diagnostic => diagnostic.severity === 'error')) {
        window.alert(templateBindingText().invalidContract)
        return
      }
      const workbookText = nexcelWorkbookText()
      const warnings = [
        workbookText.safeWorkingCopyWarning,
        ...(Number(workbook?.import_report?.feature_inventory?.formula_count || 0) > 0
          ? [workbookText.safeWorkingCopyFormulaWarning]
          : []),
        ...(bindingState.registry?.targets.some(target => target.surface === 'nexcel')
          ? [templateBindingText().officeFlattenWarning]
          : []),
      ]
      if (!window.confirm(`${warnings.join('\n\n')}\n\n${workbookText.continueSafeExport}`)) return

      // Dynamically import xlsx to avoid bundle issues
      import('xlsx').then(XLSX => {
        const wb = XLSX.utils.book_new()
        const styleById = new Map((workbook?.styles || []).map(style => [style.style_id, style]))
        const activeRuntimeSheet = { ...sheet, rows: allRows, totalCount: allRows.length }
        const exportSheets = workbook
          ? workbook.worksheets
              .slice()
              .sort((left, right) => left.position - right.position)
              .map((worksheet, index) => (
                worksheet.worksheet_id === sheet.worksheet_id
                  ? { worksheet, runtime: activeRuntimeSheet }
                  : {
                      worksheet,
                      runtime: canonicalWorksheetForExport(
                        worksheet,
                        tables.find(table => table.stable_id === worksheet.table.stable_id)?.id ?? index + 1
                      ),
                    }
              ))
          : [{ worksheet: null, runtime: activeRuntimeSheet }]

        exportSheets.forEach(({ runtime }) => {
          const rows = runtime.rows.map(row =>
            runtime.fields.map(field => cellWorkingCopyValue(runtime, row, field))
          )
          const wsData = workbook ? rows : [runtime.fields.map(field => field.name), ...rows]
          const ws = XLSX.utils.aoa_to_sheet(wsData)
          const rowOffset = workbook ? 0 : 1
          const rowIndexById = new Map(runtime.rows.map((row, index) => [row.stable_id, index + rowOffset]))
          const columnIndexById = new Map(runtime.fields.map((field, index) => [field.stable_id, index]))
          const merges = ((runtime.merged_ranges || []) as NexcelWorksheet['merged_ranges']).flatMap(merge => {
            const startRow = rowIndexById.get(merge.start.row_id)
            const endRow = rowIndexById.get(merge.end.row_id)
            const startColumn = columnIndexById.get(merge.start.field_id)
            const endColumn = columnIndexById.get(merge.end.field_id)
            return [startRow, endRow, startColumn, endColumn].every(Number.isSafeInteger)
              ? [{ s: { r: startRow!, c: startColumn! }, e: { r: endRow!, c: endColumn! } }]
              : []
          })
          if (merges.length > 0) ws['!merges'] = merges
          ws['!cols'] = runtime.fields.map(field => {
            const workbookField = field as typeof field & { width?: number; hidden?: boolean }
            return {
              ...(Number.isFinite(workbookField.width) ? { wch: Number(workbookField.width) } : {}),
              ...(workbookField.hidden ? { hidden: true } : {}),
            }
          })
          ws['!rows'] = runtime.rows.map(row => ({
            ...(Number.isFinite(row.height) ? { hpt: Number(row.height) } : {}),
            ...(row.hidden ? { hidden: true } : {}),
          }))
          runtime.rows.forEach((row, rowIndex) => {
            runtime.fields.forEach((field, columnIndex) => {
              const metadata = field.stable_id
                ? (row.cell_metadata?.[field.stable_id] as NexcelCell | undefined)
                : undefined
              const style = metadata?.style_ref ? styleById.get(metadata.style_ref) : undefined
              const cell = ws[XLSX.utils.encode_cell({ r: rowIndex + rowOffset, c: columnIndex })]
              if (!cell || !style) return
              if (typeof style.number_format === 'string') cell.z = style.number_format
              cell.s = {
                ...(style.horizontal_alignment || style.vertical_alignment || style.wrap_text
                  ? {
                      alignment: {
                        ...(style.horizontal_alignment ? { horizontal: style.horizontal_alignment } : {}),
                        ...(style.vertical_alignment ? { vertical: style.vertical_alignment } : {}),
                        ...(style.wrap_text ? { wrapText: true } : {}),
                      },
                    }
                  : {}),
                ...(style.font ? { font: style.font } : {}),
                ...(style.fill ? { fill: style.fill } : {}),
                ...(style.border ? { border: style.border } : {}),
              }
            })
          })
          XLSX.utils.book_append_sheet(wb, ws, runtime.tableName.slice(0, 31))
        })
        if (workbook) {
          wb.Workbook = {
            ...(wb.Workbook || {}),
            Sheets: exportSheets.map(({ worksheet, runtime }) => ({
              name: runtime.tableName.slice(0, 31),
              Hidden: worksheet?.visibility === 'very_hidden'
                ? 2
                : worksheet?.visibility === 'hidden'
                  ? 1
                  : 0,
            })),
            Views: [{
              activeTab: Math.max(
                0,
                exportSheets.findIndex(({ worksheet }) => worksheet?.worksheet_id === workbook.active_worksheet_id)
              ),
            } as never],
          }
        }
        const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer
        import('../../../platform/native/useNativeBridge').then(({ saveFile }) => {
          saveFile({
            defaultName: `${sheet.tableName}-safe-working-copy.xlsx`,
            filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
            data: buf,
          })
        })
      })
    },

    pendingXlsxImport: null,
    confirmXlsxImport: async (sheetName: string) => {
      const pending = get().pendingXlsxImport
      if (!pending) return
      set({ pendingXlsxImport: null })
      await get().importFromXlsx(pending.file, sheetName)
    },
    cancelXlsxImport: () => set({ pendingXlsxImport: null }),
    importFromXlsx: async (file: File, sheetName?: string) => {
      const XLSX = await import('xlsx')
      const buffer = await file.arrayBuffer()
      const wb = XLSX.read(buffer, { type: 'array' })

      const { sheet, allRows } = get()
      if (!sheet) return

      // A workbook may hold several tables: hand the choice to the application
      // worksheet selector instead of silently taking the first sheet.
      const names = wb.SheetNames
      if (!names.length) return
      if (names.length > 1 && !sheetName) {
        set({ pendingXlsxImport: { file, names } })
        return
      }
      const wsName = sheetName && names.includes(sheetName) ? sheetName : names[0]
      const ws = wb.Sheets[wsName]

      // Parse to array of arrays
      const data = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, defval: '' }) as string[][]
      if (data.length === 0) return

      const headers = data[0].map(h => String(h ?? ''))
      const preparedImport = prepareFieldsForImport(sheet.fields, headers)
      const importedFields = sheet.stable_id
        ? preparedImport.fields.map(field => ({
            ...field,
            stable_id:
              field.stable_id ?? (createTemplateBindingId('fld') as FieldMeta['stable_id']),
          }))
        : preparedImport.fields
      const { fieldMap } = preparedImport
      const replaceExistingRows = isPristineBlankWorkbook(sheet, allRows)

      // Build new rows
      const newRows: RowRecord[] = []
      const maxId = Math.max(...allRows.map(r => r.id), 0)

      data.slice(1).forEach((rowData, li) => {
        if (!rowData.some(v => v !== '')) return // skip empty rows
        const fields: Record<number, unknown> = {}
        rowData.forEach((val, ci) => {
          const fi = fieldMap[ci]
          if (fi !== undefined) {
            const field = importedFields[fi]
            fields[field.id] = String(val)
          }
        })
        newRows.push({
          id: maxId + li + 1,
          ...(sheet.stable_id
            ? { stable_id: createTemplateBindingId('row') as RowRecord['stable_id'] }
            : {}),
          order: `${maxId + li + 1}.00`,
          fields,
        })
      })

      const nextAllRows = replaceExistingRows ? newRows : [...allRows, ...newRows]
      set({
        sheet: {
          ...sheet,
          fields: importedFields,
          rows: nextAllRows,
          totalCount: nextAllRows.length,
        },
        allRows: nextAllRows,
        activeCell: DEFAULT_ACTIVE_CELL,
        selection: DEFAULT_SELECTION,
        anchorCell: DEFAULT_ACTIVE_CELL,
        statusText: `Imported ${newRows.length} rows from ${wsName}`,
      })
      if (adapter instanceof HashiNexcelAdapter) {
        const nextTable = tableFromState(
          { ...sheet, fields: importedFields, rows: nextAllRows },
          nextAllRows
        )
        useTemplateBindingStore
          .getState()
          .setLocatorIndex(
            buildNexcelBindingLocatorIndex(workbookLocatorSource(get().workbook, nextTable))
          )
        await adapter.saveTemplateBindingState(
          useTemplateBindingStore.getState().exportRegistry(),
          nextTable,
          sheet.tableId
        )
      }
    },

    // ── Template Binding Contract v1 ──────────────────

    templateBindingsAvailable: () => adapter instanceof HashiNexcelAdapter,

    refreshTemplateBindingLocators: () => {
      const sheet = get().sheet
      if (!sheet) return
      useTemplateBindingStore
        .getState()
        .setLocatorIndex(
          buildNexcelBindingLocatorIndex(
            workbookLocatorSource(get().workbook, tableFromState(sheet))
          )
        )
    },

    createTemplateBindingForSelection: async (definition, locatorKind) => {
      if (!(adapter instanceof HashiNexcelAdapter)) {
        throw new Error('Template bindings require an HASHI Nexcel artefact.')
      }
      const current = get()
      if (!current.sheet || !current.selection) throw new Error('Select at least one Nexcel cell.')
      const previous = useTemplateBindingStore.getState().exportRegistry()
      const ensured = await adapter.ensureBindingIdentities(current.sheet.tableId)
      const ensuredRows = ensured.rows.map(row => ({
        ...row,
        fields: Object.fromEntries(
          Object.entries(row.fields || {}).map(([key, value]) => [Number(key), value])
        ) as Record<number, unknown>,
      }))
      const sheet: SheetContext = {
        ...current.sheet,
        stable_id: ensured.stable_id,
        fields: ensured.fields,
        rows: ensuredRows,
        totalCount: ensuredRows.length,
      }
      set({ sheet, allRows: ensuredRows })
      useTemplateBindingStore
        .getState()
        .setLocatorIndex(
          buildNexcelBindingLocatorIndex(workbookLocatorSource(get().workbook, ensured))
        )

      try {
        const bounds = getSelectionBounds(current.selection)!
        const visibleFields = getVisibleFields(sheet, current.hiddenFieldIds)
        const selectedRows = sheet.rows
          .slice(bounds.minRow, bounds.maxRow + 1)
          .map(row => row.stable_id)
          .filter((value): value is NonNullable<RowRecord['stable_id']> => Boolean(value))
        const selectedFields = visibleFields
          .slice(bounds.minCol, bounds.maxCol + 1)
          .map(field => field.stable_id)
          .filter((value): value is NonNullable<FieldMeta['stable_id']> => Boolean(value))
        const structuredFields =
          definition.cardinality === 'table' || definition.cardinality === 'repeating'
            ? visibleFields
            : visibleFields.slice(bounds.minCol, bounds.maxCol + 1)
        const definitionWithConstraints: CreateNexcelTemplateBindingInput =
          (definition.cardinality === 'table' || definition.cardinality === 'repeating') &&
          !definition.constraints?.fields
            ? {
                ...definition,
                value_type: 'record',
                constraints: {
                  ...(definition.constraints ?? {}),
                  fields: structuredFields.map(field => ({
                    key: bindingRecordKeyForField(field),
                    label: field.name || `Column ${field.id}`,
                    value_type: bindingValueTypeForField(field),
                    required: false,
                  })),
                },
              }
            : definition
        const created = useTemplateBindingStore
          .getState()
          .createDefinition(definitionWithConstraints)
        const kind =
          locatorKind ??
          (definition.cardinality === 'table' || definition.cardinality === 'repeating'
            ? 'table'
            : selectedRows.length === 1 && selectedFields.length === 1
              ? 'cell'
              : selectedFields.length === 1
                ? 'field'
                : 'range')
        let locator: NexcelTemplateBindingTargetV1['locator']
        if (!sheet.stable_id) throw new Error('Nexcel table stable identity is unavailable.')
        if (kind === 'cell') {
          if (!selectedRows[0] || !selectedFields[0])
            throw new Error('Cell binding requires one stable cell.')
          locator = {
            kind,
            table_id: sheet.stable_id,
            row_id: selectedRows[0],
            field_id: selectedFields[0],
          }
        } else if (kind === 'field') {
          if (!selectedFields[0]) throw new Error('Field binding requires one stable field.')
          locator = {
            kind,
            table_id: sheet.stable_id,
            field_id: selectedFields[0],
            row_ids: selectedRows,
          }
        } else if (kind === 'range') {
          if (selectedRows.length === 0 || selectedFields.length === 0)
            throw new Error('Range binding requires stable rows and fields.')
          locator = {
            kind,
            table_id: sheet.stable_id,
            row_ids: selectedRows,
            field_ids: selectedFields,
          }
        } else {
          locator = { kind: 'table', table_id: sheet.stable_id }
        }
        const target = useTemplateBindingStore.getState().insertTarget({
          target_id: createTemplateBindingId('tgt') as BindingTargetId,
          binding_id: created.binding_id,
          surface: 'nexcel',
          locator,
        })
        useTemplateBindingStore
          .getState()
          .setLocatorIndex(
            buildNexcelBindingLocatorIndex(workbookLocatorSource(get().workbook, ensured))
          )
        await adapter.saveTemplateBindingState(
          useTemplateBindingStore.getState().exportRegistry(),
          ensured,
          sheet.tableId
        )
        set({ statusText: 'Template binding saved' })
        return { bindingId: created.binding_id, targetId: target.target_id }
      } catch (error) {
        restoreBindingRegistry(previous, ensured)
        throw error
      }
    },

    insertTemplateBindingTargetForSelection: async (bindingId, locatorKind) => {
      const { sheet, selection, hiddenFieldIds } = get()
      if (!(adapter instanceof HashiNexcelAdapter) || !sheet?.stable_id || !selection) {
        throw new Error(
          'Select cells in an HASHI Nexcel artefact before inserting a binding target.'
        )
      }
      const definition = useTemplateBindingStore
        .getState()
        .registry?.bindings.find(candidate => candidate.binding_id === bindingId)
      if (!definition) throw new Error(`Template binding not found: ${bindingId}`)
      const previous = useTemplateBindingStore.getState().exportRegistry()
      const bounds = getSelectionBounds(selection)!
      const visibleFields = getVisibleFields(sheet, hiddenFieldIds)
      const rowIds = sheet.rows
        .slice(bounds.minRow, bounds.maxRow + 1)
        .map(row => row.stable_id)
        .filter((value): value is NonNullable<RowRecord['stable_id']> => Boolean(value))
      const fieldIds = visibleFields
        .slice(bounds.minCol, bounds.maxCol + 1)
        .map(field => field.stable_id)
        .filter((value): value is NonNullable<FieldMeta['stable_id']> => Boolean(value))
      const kind =
        locatorKind ??
        (definition.cardinality === 'table' || definition.cardinality === 'repeating'
          ? 'table'
          : rowIds.length === 1 && fieldIds.length === 1
            ? 'cell'
            : fieldIds.length === 1
              ? 'field'
              : 'range')
      let locator: NexcelTemplateBindingTargetV1['locator']
      if (kind === 'cell' && rowIds[0] && fieldIds[0]) {
        locator = { kind, table_id: sheet.stable_id, row_id: rowIds[0], field_id: fieldIds[0] }
      } else if (kind === 'field' && fieldIds[0]) {
        locator = { kind, table_id: sheet.stable_id, field_id: fieldIds[0], row_ids: rowIds }
      } else if (kind === 'range' && rowIds.length > 0 && fieldIds.length > 0) {
        locator = { kind, table_id: sheet.stable_id, row_ids: rowIds, field_ids: fieldIds }
      } else if (kind === 'table') {
        locator = { kind, table_id: sheet.stable_id }
      } else {
        throw new Error('The selected cells cannot form the requested binding target.')
      }
      try {
        const target = useTemplateBindingStore.getState().insertTarget({
          binding_id: definition.binding_id,
          surface: 'nexcel',
          locator,
        })
        await persistBindingMutation(previous)
        return { bindingId, targetId: target.target_id }
      } catch (error) {
        restoreBindingRegistry(previous, tableFromState(sheet))
        throw error
      }
    },

    updateTemplateBinding: async (bindingId, patch) => {
      const previous = useTemplateBindingStore.getState().exportRegistry()
      useTemplateBindingStore.getState().updateDefinition(bindingId, patch)
      await persistBindingMutation(previous, { reconcileRows: true })
    },

    fillTemplateBindings: async (values, updatedBy = 'nexcel:user') => {
      const previous = useTemplateBindingStore.getState().exportRegistry()
      useTemplateBindingStore.getState().fill(values, updatedBy)
      await persistBindingMutation(previous, { reconcileRows: true })
    },

    applyTemplateBindingDefaults: async (bindingIds, updatedBy = 'nexcel:user') => {
      const previous = useTemplateBindingStore.getState().exportRegistry()
      useTemplateBindingStore.getState().applyDefaults(bindingIds, updatedBy)
      await persistBindingMutation(previous, { reconcileRows: true })
    },

    clearTemplateBindings: async bindingIds => {
      const previous = useTemplateBindingStore.getState().exportRegistry()
      useTemplateBindingStore.getState().clear(bindingIds)
      await persistBindingMutation(previous, { reconcileRows: true })
    },

    removeTemplateBindingTarget: async targetId => {
      const previous = useTemplateBindingStore.getState().exportRegistry()
      useTemplateBindingStore.getState().removeTarget(targetId)
      await persistBindingMutation(previous, { reconcileRows: true })
    },

    // ── Fill handle ───────────────────────────────────

    fillRange: async (
      srcStartRow,
      srcStartCol,
      srcEndRow,
      srcEndCol,
      dstStartRow,
      dstStartCol,
      dstEndRow,
      dstEndCol
    ) => {
      const { sheet, hiddenFieldIds, allRows } = get()
      if (!sheet) return
      pushUndo()

      const updates: Array<{ rowId: number; fieldId: number; value: unknown }> = []
      const newRows = [...sheet.rows]
      let newAllRows = [...allRows]

      const srcHeight = srcEndRow - srcStartRow + 1
      const srcWidth = srcEndCol - srcStartCol + 1

      const fillingDown = dstEndRow > srcEndRow
      const fillingRight = dstEndCol > srcEndCol

      if (fillingDown) {
        for (let c = dstStartCol; c <= dstEndCol; c++) {
          const srcCol = Math.min(c, srcEndCol)
          const field = getFieldByVisibleCol(sheet, hiddenFieldIds, srcCol)
          if (!field || field.readOnly) continue

          const srcVals = Array.from({ length: srcHeight }, (_, i) => {
            const row = sheet.rows[srcStartRow + i]
            return row?.fields[field.id]
          })

          const nums = srcVals.map(v => parseFloat(String(v)))
          const isNumericSeries = nums.every(n => !isNaN(n)) && srcHeight >= 2
          const increment = isNumericSeries
            ? (nums[nums.length - 1] - nums[0]) / (srcHeight - 1)
            : 0

          for (let r = srcEndRow + 1; r <= dstEndRow; r++) {
            const row = sheet.rows[r]
            if (!row) continue
            const offset = r - srcEndRow - 1
            let fillVal: unknown
            if (isNumericSeries && srcHeight >= 2) {
              fillVal = String(nums[nums.length - 1] + increment * (offset + 1))
            } else {
              fillVal = srcVals[offset % srcHeight]
            }
            const oldVal = row.fields[field.id]
            useCellChangeStore.getState().recordChange({
              cellRef: `${row.id}:${field.id}`,
              fieldId: field.id,
              rowId: row.id,
              oldValue: oldVal,
              newValue: fillVal,
              source: 'fill',
            })
            const fieldIndex = sheet.fields.findIndex(candidate => candidate.id === field.id)
            newRows[r] = withRuntimeCellValue(row, field, fillVal, r, fieldIndex)
            const allIdx = newAllRows.findIndex(candidate => candidate.id === row.id)
            if (allIdx >= 0) {
              newAllRows[allIdx] = withRuntimeCellValue(
                newAllRows[allIdx],
                field,
                fillVal,
                allIdx,
                fieldIndex
              )
            }
            updates.push({ rowId: row.id, fieldId: field.id, value: fillVal })
          }
        }
      } else if (fillingRight) {
        for (let r = dstStartRow; r <= dstEndRow; r++) {
          const srcRow = sheet.rows[r]
          if (!srcRow) continue

          const srcVals = Array.from({ length: srcWidth }, (_, i) => {
            const field = getFieldByVisibleCol(sheet, hiddenFieldIds, srcStartCol + i)
            return field ? srcRow.fields[field.id] : undefined
          })

          for (let c = srcEndCol + 1; c <= dstEndCol; c++) {
            const field = getFieldByVisibleCol(sheet, hiddenFieldIds, c)
            if (!field || field.readOnly) continue
            const offset = c - srcEndCol - 1
            const fillVal = srcVals[offset % srcWidth]
            const oldVal = newRows[r].fields[field.id]
            useCellChangeStore.getState().recordChange({
              cellRef: `${srcRow.id}:${field.id}`,
              fieldId: field.id,
              rowId: srcRow.id,
              oldValue: oldVal,
              newValue: fillVal,
              source: 'fill',
            })
            const fieldIndex = sheet.fields.findIndex(candidate => candidate.id === field.id)
            newRows[r] = withRuntimeCellValue(newRows[r], field, fillVal, r, fieldIndex)
            const allIdx = newAllRows.findIndex(candidate => candidate.id === srcRow.id)
            if (allIdx >= 0) {
              newAllRows[allIdx] = withRuntimeCellValue(
                newAllRows[allIdx],
                field,
                fillVal,
                allIdx,
                fieldIndex
              )
            }
            updates.push({ rowId: srcRow.id, fieldId: field.id, value: fillVal })
          }
        }
      }

      set({ sheet: { ...sheet, rows: newRows }, allRows: newAllRows })
      if (updates.length > 0) {
        await adapter.batchUpdate(sheet.tableId, updates)
      }
    },

    // ── Freeze columns ────────────────────────────────

    setZoomLevel: (z: number) => {
      const clamped = Math.min(2.0, Math.max(0.5, z))
      NexcelLogger.store('info', 'setZoomLevel', { zoom: clamped })
      set({ zoomLevel: clamped })
    },

    toggleFreezeFirstCol: () => {
      const { frozenColCount } = get()
      set({ frozenColCount: frozenColCount > 0 ? 0 : 1 })
    },

    // ── Freeze rows ───────────────────────────────────

    toggleFreezeFirstRow: () => {
      const { frozenRowCount } = get()
      set({ frozenRowCount: frozenRowCount > 0 ? 0 : 1 })
    },

    // ── Column widths ─────────────────────────────────

    setColWidth: (fieldId: number, width: number) => {
      set(s => ({ colWidths: { ...s.colWidths, [fieldId]: width } }))
    },

    commitColWidth: async (fieldId: number, width: number, rollbackWidth?: number) => {
      set(s => ({ colWidths: withRuntimeDimension(s.colWidths, fieldId, width) }))
      if (!(adapter instanceof HashiNexcelAdapter)) return
      const { sheet, workbook } = get()
      const field = sheet?.fields.find(candidate => candidate.id === fieldId)
      const worksheetId = sheet?.worksheet_id
      const stableFieldId = field?.stable_id
      const rollback = (error: unknown) => set(s => ({
        colWidths: s.sheet?.worksheet_id === worksheetId
          ? withRuntimeDimension(s.colWidths, fieldId, rollbackWidth)
          : s.colWidths,
        statusText: `Error: ${String(error)}`,
      }))
      if (!sheet || !worksheetId || !stableFieldId) {
        rollback(nexcelWorkbookText().dimensionColumnIdentityUnavailable)
        return
      }
      const { maximumDigitWidthPx } = resolveNexcelMaximumDigitWidth(workbook)
      const canonicalWidth = cssPixelsToExcelCharacterWidth(width, maximumDigitWidthPx)
      if (canonicalWidth === undefined) {
        rollback(nexcelWorkbookText().dimensionColumnWidthOutOfRange)
        return
      }
      try {
        const updated = await adapter.updateColumnWidth(
          sheet.tableId,
          worksheetId,
          stableFieldId,
          canonicalWidth
        )
        const savedField = updated.fields.find(candidate => candidate.stable_id === stableFieldId)
        const savedWidth = savedField?.width ?? canonicalWidth
        const normalizedPixels = excelCharacterWidthToCssPixels(savedWidth, maximumDigitWidthPx)
          ?? width
        set(s => {
          if (s.sheet?.worksheet_id !== worksheetId) return {}
          return {
            sheet: {
              ...s.sheet,
              fields: s.sheet.fields.map(candidate => candidate.stable_id === stableFieldId
                ? { ...candidate, width: savedWidth }
                : candidate),
            },
            workbook: withWorkbookColumnWidth(s.workbook, worksheetId, stableFieldId, savedWidth),
            colWidths: withRuntimeDimension(s.colWidths, fieldId, normalizedPixels),
          }
        })
      } catch (error) {
        rollback(dimensionPersistenceErrorText(error))
      }
    },

    setRowHeight: (rowId: number, height: number) => {
      set(s => ({ rowHeights: { ...s.rowHeights, [rowId]: height } }))
    },

    commitRowHeight: async (rowId: number, height: number, rollbackHeight?: number) => {
      set(s => ({ rowHeights: withRuntimeDimension(s.rowHeights, rowId, height) }))
      if (!(adapter instanceof HashiNexcelAdapter)) return
      const { sheet } = get()
      const row = sheet?.rows.find(candidate => candidate.id === rowId)
      const worksheetId = sheet?.worksheet_id
      const stableRowId = row?.stable_id
      const rollback = (error: unknown) => set(s => ({
        rowHeights: s.sheet?.worksheet_id === worksheetId
          ? withRuntimeDimension(s.rowHeights, rowId, rollbackHeight)
          : s.rowHeights,
        statusText: `Error: ${String(error)}`,
      }))
      if (!sheet || !worksheetId || !stableRowId) {
        rollback(nexcelWorkbookText().dimensionRowIdentityUnavailable)
        return
      }
      const canonicalHeight = cssPixelsToPoints(height)
      if (canonicalHeight === undefined) {
        rollback(nexcelWorkbookText().dimensionRowHeightOutOfRange)
        return
      }
      try {
        const updated = await adapter.updateRowHeight(
          sheet.tableId,
          worksheetId,
          stableRowId,
          canonicalHeight
        )
        const savedRow = updated.rows.find(candidate => candidate.stable_id === stableRowId)
        const savedHeight = savedRow?.height ?? canonicalHeight
        const normalizedPixels = pointsToCssPixels(savedHeight) ?? height
        set(s => {
          if (s.sheet?.worksheet_id !== worksheetId) return {}
          const updateRows = (rows: RowRecord[]) => rows.map(candidate => candidate.stable_id === stableRowId
            ? { ...candidate, height: savedHeight }
            : candidate)
          return {
            sheet: { ...s.sheet, rows: updateRows(s.sheet.rows) },
            allRows: updateRows(s.allRows),
            workbook: withWorkbookRowHeight(s.workbook, worksheetId, stableRowId, savedHeight),
            rowHeights: withRuntimeDimension(s.rowHeights, rowId, normalizedPixels),
          }
        })
      } catch (error) {
        rollback(dimensionPersistenceErrorText(error))
      }
    },

    // ── Deduplicate rows ──────────────────────────────

    deduplicateRows: async () => {
      const res = await fetch(apiUrl('/api/nexcel/rows/deduplicate'), { method: 'POST' }).catch(
        () => null
      )
      if (!res?.ok) return
      const { allRows, sheet } = get()
      if (!sheet) return
      // Deduplicate allRows locally matching the server logic
      const seen = new Set<string>()
      const newAllRows = allRows.filter(row => {
        const key = JSON.stringify(row.fields)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      set({ allRows: newAllRows })
      applyFiltersAndSort()
    },

    // ── Hidden columns ────────────────────────────────

    toggleHideColumn: (fieldId: number) => {
      const { hiddenFieldIds } = get()
      if (hiddenFieldIds.includes(fieldId)) {
        set({ hiddenFieldIds: hiddenFieldIds.filter(id => id !== fieldId) })
      } else {
        set({ hiddenFieldIds: [...hiddenFieldIds, fieldId] })
      }
    },

    showAllColumns: () => set({ hiddenFieldIds: [] }),

    // ── Cut/Paste ─────────────────────────────────────

    cutCells: () => {
      const { selection, getCellDisplay, sheet } = get()
      if (!selection || !sheet) return

      const minRow = Math.min(selection.startRow, selection.endRow)
      const maxRow = Math.max(selection.startRow, selection.endRow)
      const minCol = Math.min(selection.startCol, selection.endCol)
      const maxCol = Math.max(selection.startCol, selection.endCol)
      const lines: string[] = []
      for (let r = minRow; r <= maxRow; r++) {
        const cells: string[] = []
        for (let c = minCol; c <= maxCol; c++) cells.push(getCellDisplay(r, c))
        lines.push(cells.join('\t'))
      }
      navigator.clipboard.writeText(lines.join('\n'))
      NexcelLogger.store('info', 'cutCells', { minRow, maxRow, minCol, maxCol })
      set({ cutSelection: { ...selection } })
    },

    clearCutAfterPaste: async () => {
      const { cutSelection, sheet } = get()
      if (!cutSelection || !sheet) return

      const minRow = Math.min(cutSelection.startRow, cutSelection.endRow)
      const maxRow = Math.max(cutSelection.startRow, cutSelection.endRow)
      const minCol = Math.min(cutSelection.startCol, cutSelection.endCol)
      const maxCol = Math.max(cutSelection.startCol, cutSelection.endCol)

      const coords: GridCoord[] = []
      for (let r = minRow; r <= maxRow; r++) {
        for (let c = minCol; c <= maxCol; c++) {
          coords.push({ rowIndex: r, colIndex: c })
        }
      }
      NexcelLogger.store('info', 'clearCutAfterPaste', { coords: coords.length })
      set({ cutSelection: null })
      await get().clearCells(coords)
    },

    // ── Pure helpers ──────────────────────────────────

    getCellDisplay: (rowIndex, colIndex) => {
      const { sheet, hiddenFieldIds } = get()
      if (!sheet) return ''
      const field = getFieldByVisibleCol(sheet, hiddenFieldIds, colIndex)
      const row = sheet.rows[rowIndex]
      if (!field || !row) return ''
      const binding = getNexcelCellBindingProjection(sheet, row, field)
      if (binding) return binding.text
      const val = row.fields[field.id]
      return renderCellValue(val, field)
    },

    getCellRaw: (rowIndex, colIndex) => {
      const { sheet, hiddenFieldIds } = get()
      if (!sheet) return undefined
      const field = getFieldByVisibleCol(sheet, hiddenFieldIds, colIndex)
      const row = sheet.rows[rowIndex]
      if (!field || !row) return undefined
      const metadata = field.stable_id ? row.cell_metadata?.[field.stable_id] : undefined
      if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
        const cell = metadata as { kind?: unknown; formula?: unknown }
        if (cell.kind === 'formula' && typeof cell.formula === 'string') return `=${cell.formula}`
      }
      return row.fields[field.id]
    },

    getFieldAt: colIndex => {
      const { sheet, hiddenFieldIds } = get()
      return getFieldByVisibleCol(sheet, hiddenFieldIds, colIndex)
    },
    getRowAt: rowIndex => get().sheet?.rows[rowIndex] ?? null,

    commitCellByField: async (rowIndex: number, fieldId: number, rawValue: unknown) => {
      const { sheet, allRows } = get()
      if (!sheet) return
      const field = sheet.fields.find(f => f.id === fieldId)
      const row = sheet.rows[rowIndex]
      if (!field || !row || field.readOnly) return

      const bindingProjection = getNexcelCellBindingProjection(sheet, row, field)
      if (bindingProjection) {
        const definition = useTemplateBindingStore
          .getState()
          .registry?.bindings.find(
            candidate => candidate.binding_id === bindingProjection.bindingId
          )
        if (!definition || definition.cardinality !== 'scalar') {
          set({ statusText: 'Edit list/table bindings in the Template Binding inspector.' })
          return
        }
        try {
          await get().fillTemplateBindings({
            [definition.binding_id]: coerceScalarBindingInput(definition, rawValue),
          })
        } catch (error) {
          set({ statusText: `Error: ${String(error)}` })
        }
        return
      }

      const oldValue = row.fields[field.id]
      useCellChangeStore.getState().recordChange({
        cellRef: `${row.id}:${field.id}`,
        fieldId: field.id,
        rowId: row.id,
        oldValue,
        newValue: rawValue,
        source: 'user_edit',
      })

      pushUndo()

      const newRows = [...sheet.rows]
      const fieldIndex = sheet.fields.findIndex(candidate => candidate.id === field.id)
      newRows[rowIndex] = withRuntimeCellValue(row, field, rawValue, rowIndex, fieldIndex)
      const newAllRows = allRows.map((candidate, allRowIndex) =>
        candidate.id === row.id
          ? withRuntimeCellValue(candidate, field, rawValue, allRowIndex, fieldIndex)
          : candidate
      )
      set({ sheet: { ...sheet, rows: newRows }, allRows: newAllRows })

      try {
        await adapter.updateCell(sheet.tableId, row.id, field.id, rawValue)
      } catch (err) {
        set({ sheet: { ...sheet, rows: [...sheet.rows] }, statusText: `Error: ${String(err)}` })
      }
    },
  }
})
