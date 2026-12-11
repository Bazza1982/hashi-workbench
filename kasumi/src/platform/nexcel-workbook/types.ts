import type { FieldMeta, RowRecord } from '../../modules/excel-shell/types'
import type {
  NexcelFieldStableId,
  NexcelRowStableId,
  NexcelTableStableId,
} from '../template-bindings/types'

export const NEXCEL_WORKBOOK_CONTRACT_VERSION = '1.0.0' as const

export type NexcelWorkbookId = `wbk_${string}`
export type NexcelWorksheetId = `wks_${string}`
export type NexcelMergeId = `mrg_${string}`
export type NexcelDrawingId = `drw_${string}`
export type NexcelStyleId = `sty_${string}`
export type NexcelDiagnosticId = `diag_${string}`
export type NexcelWorksheetVisibility = 'visible' | 'hidden' | 'very_hidden'
export type NexcelCellValueType = 'text' | 'number' | 'date' | 'boolean' | 'error' | 'blank'
export type NexcelFormulaCacheStatus = 'source_cached' | 'missing' | 'stale' | 'invalidated'

export interface NexcelLayoutExtensionV1 {
  maximum_digit_width_px: number
}

export type NexcelWorkbookExtensions = Record<string, unknown> & {
  'org.hashi.kasumi.nexcel.layout'?: NexcelLayoutExtensionV1
}

export interface NexcelTypedValue {
  value_type: NexcelCellValueType
  value?: string | number | boolean | null
}

export type NexcelCell =
  | ({ kind: 'literal'; address: string } & NexcelTypedValue & {
      style_ref?: NexcelStyleId
      extensions?: Record<string, unknown>
    })
  | {
      kind: 'formula'
      address: string
      formula: string
      cached_value?: NexcelTypedValue
      cache_status: NexcelFormulaCacheStatus
      style_ref?: NexcelStyleId
      extensions?: Record<string, unknown>
    }

export interface NexcelWorkbookField extends FieldMeta {
  stable_id: NexcelFieldStableId
  source_column: number
  /** Canonical Excel/SheetJS character width (`wch`), never CSS pixels. */
  width?: number
  hidden?: boolean
  style_ref?: NexcelStyleId
  extensions?: Record<string, unknown>
}

export interface NexcelWorkbookRow
  extends Omit<RowRecord, 'stable_id' | 'fields'> {
  stable_id: NexcelRowStableId
  source_row: number
  cells: Record<NexcelFieldStableId, NexcelCell>
  /** Canonical worksheet row height in points, never CSS pixels. */
  height?: number
  hidden?: boolean
  extensions?: Record<string, unknown>
}

export interface NexcelWorkbookTable {
  stable_id: NexcelTableStableId
  model: 'worksheet_grid'
  fields: NexcelWorkbookField[]
  rows: NexcelWorkbookRow[]
  extensions?: Record<string, unknown>
}

export interface NexcelCellEndpoint {
  row_id: NexcelRowStableId
  field_id: NexcelFieldStableId
}

export interface NexcelMergedRange {
  range_id: NexcelMergeId
  source_a1: string
  start: NexcelCellEndpoint
  end: NexcelCellEndpoint
}

export interface NexcelDrawingInventory {
  drawing_id: NexcelDrawingId
  kind: 'drawing' | 'image' | 'chart' | 'shape'
  anchor: { from: NexcelCellEndpoint; to?: NexcelCellEndpoint }
  fidelity: 'inventory_only'
  relationship_type?: string
}

export interface NexcelWorksheet {
  worksheet_id: NexcelWorksheetId
  source_sheet_id?: number | string
  name: string
  position: number
  kind: 'worksheet'
  visibility: NexcelWorksheetVisibility
  review_exposure: 'shown'
  table: NexcelWorkbookTable
  merged_ranges: NexcelMergedRange[]
  drawings: NexcelDrawingInventory[]
  diagnostic_ids: string[]
  extensions?: Record<string, unknown>
}

export interface NexcelImportDiagnostic {
  diagnostic_id: NexcelDiagnosticId
  code: string
  severity: 'info' | 'warning' | 'error'
  review_disposition: 'none' | 'recommended' | 'required'
  scope: {
    kind: 'workbook' | 'worksheet' | 'range' | 'cell' | 'source_part'
    worksheet_id?: NexcelWorksheetId
    source_part_category?: string
  }
  count?: number
  remediation_code?: string
}

export interface NexcelImportReport {
  diagnostic_version: '1.0.0'
  status: 'ready' | 'review_required' | 'blocked'
  source_sha256: `sha256:${string}`
  source_available?: boolean
  feature_inventory: Record<string, number | boolean>
  diagnostics: NexcelImportDiagnostic[]
  diagnostics_truncated: boolean
}

export interface NexcelWorkbookV1 {
  contract_version: typeof NEXCEL_WORKBOOK_CONTRACT_VERSION
  workbook_id: NexcelWorkbookId
  active_worksheet_id: NexcelWorksheetId
  source_format?: string
  calculation: {
    mode: 'cached_values_only'
    date_system: '1900' | '1904'
    calculation_chain_present?: boolean
  }
  styles: Array<Record<string, unknown> & { style_id: NexcelStyleId }>
  worksheets: NexcelWorksheet[]
  import_report: NexcelImportReport
  extensions: NexcelWorkbookExtensions
}

export interface NexcelEnvelopeV2 {
  envelope_version: 2
  kasumi_type: 'nexcel'
  kasumi_version?: string
  updated_at?: string
  workbook: NexcelWorkbookV1
  template_bindings?: unknown
  [key: string]: unknown
}

export interface RuntimeNexcelRow extends RowRecord {
  stable_id: NexcelRowStableId
  source_row?: number
  cell_metadata?: Record<NexcelFieldStableId, NexcelCell>
}
