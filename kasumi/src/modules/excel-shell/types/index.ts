// ─────────────────────────────────────────────
// Core canonical types — the heart of the coord system
// ─────────────────────────────────────────────

export type FieldType =
  | 'text'
  | 'long_text'
  | 'number'
  | 'boolean'
  | 'date'
  | 'single_select'
  | 'multiple_select'
  | 'link_row'
  | 'file'
  | 'email'
  | 'url'
  | 'phone_number'
  | 'formula'
  | 'lookup'
  | 'count'
  | 'rollup'
  | 'created_on'
  | 'last_modified'
  | 'uuid'
  | 'autonumber'
  | 'duration'
  | 'rating'
  | 'unknown'

export interface SelectOption {
  id: number
  value: string
  color: string
}

export interface FieldMeta {
  id: number
  /** Stable Template Binding Contract identity; numeric adapter IDs remain unchanged. */
  stable_id?: `fld_${string}`
  name: string
  type: FieldType
  order: number
  primary: boolean
  readOnly: boolean
  // type-specific options
  numberDecimalPlaces?: number
  numberNegative?: boolean
  dateFormat?: string
  dateIncludeTime?: boolean
  selectOptions?: SelectOption[]
  /** Nexcel Workbook Contract width in Excel/SheetJS `wch`, not CSS pixels. */
  width?: number
  /** Source worksheet visibility metadata; review rendering remains exposed. */
  hidden?: boolean
}

// A single row record — canonical identity is row id
export interface RowRecord {
  id: number
  /** Stable Template Binding Contract identity; created lazily with the first binding. */
  stable_id?: `row_${string}`
  /** Runtime row ownership for reversible table/repeating projections. */
  generated_by_target_id?: `tgt_${string}`
  order: string
  /** One-based source worksheet row retained by Workbook Contract v1. */
  source_row?: number
  /** Inert canonical cell metadata (formula/cache/style); never evaluated. */
  cell_metadata?: Record<string, unknown>
  /** Nexcel Workbook Contract row height in points, not CSS pixels. */
  height?: number
  hidden?: boolean
  // fieldId (number) -> raw value
  fields: Record<number, unknown>
}

// A Baserow table (maps to one "sheet" in the workbook)
export interface TableMeta {
  id: number
  stable_id?: `tbl_${string}`
  name: string
  databaseId: number
  order: number
  worksheet_id?: `wks_${string}`
  visibility?: 'visible' | 'hidden' | 'very_hidden'
  review_exposure?: 'shown'
  diagnostic_ids?: string[]
  /** True only for the source workbook's active worksheet. */
  active?: boolean
}

// A Baserow view (filter/sort projection of a table)
export interface ViewMeta {
  id: number
  name: string
  type: string
  order: number
}

// ─────────────────────────────────────────────
// UI coordinate types
// ─────────────────────────────────────────────

// Zero-based UI grid coordinate
export interface GridCoord {
  rowIndex: number
  colIndex: number
}

// Canonical cell reference — always row_id + field_id
export interface CellRef {
  rowId: number
  fieldId: number
}

// Selection range in UI coordinates
export interface SelectionRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
}

// ─────────────────────────────────────────────
// Workbook sheet context
// ─────────────────────────────────────────────

export interface SheetContext {
  tableId: number
  stable_id?: `tbl_${string}`
  tableName: string
  viewId: number | null
  fields: FieldMeta[] // ordered list of visible fields
  rows: RowRecord[] // loaded rows
  totalCount: number
  isLoading: boolean
  error: string | null
  worksheet_id?: `wks_${string}`
  visibility?: 'visible' | 'hidden' | 'very_hidden'
  review_exposure?: 'shown'
  merged_ranges?: unknown[]
  drawings?: unknown[]
  diagnostic_ids?: string[]
}

// Maps between UI coordinates and canonical identities
export interface CoordMap {
  // colIndex -> fieldId
  colToFieldId: (colIndex: number) => number | null
  // fieldId -> colIndex
  fieldIdToCol: (fieldId: number) => number | null
  // rowIndex -> rowId
  rowToRowId: (rowIndex: number) => number | null
  // rowId -> rowIndex
  rowIdToRow: (rowId: number) => number | null
}

// ─────────────────────────────────────────────
// Filter rules
// ─────────────────────────────────────────────

export interface FilterRule {
  type: 'contains' | 'equals' | 'is_empty' | 'not_empty' | 'gt' | 'lt'
  value: string
}

// ─────────────────────────────────────────────
// Adapter contract
// ─────────────────────────────────────────────

export interface IBaserowAdapter {
  // Load tables for a database
  getTables(databaseId: number): Promise<TableMeta[]>
  // Load fields for a table
  getFields(tableId: number): Promise<FieldMeta[]>
  // Load views for a table
  getViews(tableId: number): Promise<ViewMeta[]>
  // Load rows (paginated)
  getRows(
    tableId: number,
    viewId: number | null,
    page: number,
    size: number
  ): Promise<{ rows: RowRecord[]; total: number }>
  // Update a single cell
  updateCell(tableId: number, rowId: number, fieldId: number, value: unknown): Promise<void>
  // Batch update cells
  batchUpdate(
    tableId: number,
    updates: Array<{ rowId: number; fieldId: number; value: unknown }>
  ): Promise<void>
}
