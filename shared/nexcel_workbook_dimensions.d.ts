export const NEXCEL_LAYOUT_EXTENSION_KEY: 'org.hashi.kasumi.nexcel.layout'
export const DEFAULT_MAXIMUM_DIGIT_WIDTH_PX: 7
export const SOURCE_HIDDEN_COLUMN_REVIEW_FLOOR_PX: 40
export const SOURCE_HIDDEN_ROW_REVIEW_FLOOR_PX: 20

export type NexcelMaximumDigitWidthSource = 'extension' | 'inferred' | 'fallback'

export interface NexcelDimensionField {
  id: number
  width?: number
  hidden?: boolean
}

export interface NexcelDimensionRow {
  id: number
  height?: number
  hidden?: boolean
}

export interface NexcelDimensionTable {
  fields?: NexcelDimensionField[]
  rows?: NexcelDimensionRow[]
}

export interface NexcelDimensionWorkbook {
  worksheets?: Array<{ table?: { fields?: Array<{ width?: number }> } }>
  extensions?: Record<string, unknown>
}

export function normalizeMaximumDigitWidth(value: unknown): number | undefined
export function excelCharacterWidthToCssPixels(width: unknown, maximumDigitWidthPx?: unknown): number | undefined
export function excelStoredWidthToCssPixels(width: unknown, maximumDigitWidthPx?: unknown): number | undefined
export function cssPixelsToExcelCharacterWidth(pixels: unknown, maximumDigitWidthPx?: unknown): number | undefined
export function sheetJsColumnToCharacterWidth(column: unknown, fallbackMdw?: unknown): number | undefined
export function pointsToCssPixels(points: unknown): number | undefined
export function cssPixelsToPoints(pixels: unknown): number | undefined
export function sheetJsRowToPoints(row: unknown): number | undefined
export function inferMaximumDigitWidth(widths: unknown): number | undefined
export function resolveNexcelMaximumDigitWidth(workbook: unknown): {
  maximumDigitWidthPx: number
  source: NexcelMaximumDigitWidthSource
}
export function hydrateNexcelRuntimeDimensions(table: unknown, workbook: unknown): {
  colWidths: Record<number, number>
  rowHeights: Record<number, number>
  maximumDigitWidthPx: number
  maximumDigitWidthSource: NexcelMaximumDigitWidthSource
}
