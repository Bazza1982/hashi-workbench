import type { IBaserowAdapter, TableMeta, FieldMeta, ViewMeta, RowRecord } from '../../types'
import { HashiArtefactHost } from '../../../../platform/host/HashiArtefactHost'
import { createTemplateBindingId } from '../../../../platform/template-bindings/validator'
import type {
  NexcelFieldStableId,
  NexcelRowStableId,
  NexcelTableStableId,
} from '../../../../platform/template-bindings/types'
import {
  migrateLegacyNexcelEnvelope,
} from '../../../../platform/nexcel-workbook/migration'
import { validateNexcelEnvelope } from '../../../../platform/nexcel-workbook/validator'
import type {
  NexcelCell,
  NexcelStyleId,
  NexcelWorkbookTable,
  NexcelWorkbookV1,
  NexcelWorksheet,
} from '../../../../platform/nexcel-workbook/types'

export type HashiNexcelRuntimeField = FieldMeta & {
  source_column?: number
  width?: number
  hidden?: boolean
  style_ref?: NexcelStyleId
}

export type HashiNexcelTableData = {
  stable_id?: NexcelTableStableId
  worksheet_id?: `wks_${string}`
  worksheet_name?: string
  position?: number
  visibility?: 'visible' | 'hidden' | 'very_hidden'
  review_exposure?: 'shown'
  merged_ranges?: unknown[]
  drawings?: unknown[]
  diagnostic_ids?: string[]
  fields: HashiNexcelRuntimeField[]
  rows: RowRecord[]
}

export interface HashiNexcelSnapshot {
  envelope: Record<string, unknown>
  table: HashiNexcelTableData
  workbook?: NexcelWorkbookV1
  templateBindings: unknown | undefined
  revision: number
  title: string
  legacy: boolean
  writable: boolean
}

interface ParsedState {
  envelope: Record<string, unknown>
  table: HashiNexcelTableData
  workbook?: NexcelWorkbookV1
  worksheetIndex: number
  legacy: boolean
  writable: boolean
}

interface EnvelopeMutation<T> {
  envelope: Record<string, unknown>
  table: HashiNexcelTableData
  result: T
}

export type HashiNexcelDimensionErrorCode =
  | 'worksheet_changed'
  | 'column_identity_unavailable'
  | 'row_identity_unavailable'

export class HashiNexcelDimensionError extends Error {
  readonly code: HashiNexcelDimensionErrorCode

  constructor(code: HashiNexcelDimensionErrorCode, message: string) {
    super(message)
    this.name = 'HashiNexcelDimensionError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasUnsupportedBindingMajor(envelope: Record<string, unknown>): boolean {
  const registry = envelope.template_bindings
  if (!registry || typeof registry !== 'object' || Array.isArray(registry)) return false
  const version = (registry as { contract_version?: unknown }).contract_version
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version)) return true
  return Number(version.split('.')[0]) !== 1
}

function columnName(sourceColumn: number): string {
  let value = Math.max(1, sourceColumn)
  let output = ''
  while (value > 0) {
    value -= 1
    output = String.fromCharCode(65 + (value % 26)) + output
    value = Math.floor(value / 26)
  }
  return output
}

function cellDisplayValue(cell: NexcelCell | undefined): unknown {
  if (!cell) return undefined
  if (cell.kind === 'formula') return cell.cached_value?.value ?? `=${cell.formula}`
  return cell.value_type === 'blank' ? undefined : cell.value
}

export function runtimeNexcelTable(worksheet: NexcelWorksheet): HashiNexcelTableData {
  const fields = worksheet.table.fields.map(field => ({ ...field }))
  return {
    stable_id: worksheet.table.stable_id,
    worksheet_id: worksheet.worksheet_id,
    worksheet_name: worksheet.name,
    position: worksheet.position,
    visibility: worksheet.visibility,
    review_exposure: worksheet.review_exposure,
    merged_ranges: worksheet.merged_ranges.map(item => ({ ...item })),
    drawings: worksheet.drawings.map(item => ({ ...item })),
    diagnostic_ids: [...worksheet.diagnostic_ids],
    fields,
    rows: worksheet.table.rows.map(row => ({
      id: row.id,
      stable_id: row.stable_id,
      order: row.order,
      source_row: row.source_row,
      ...(row.generated_by_target_id ? { generated_by_target_id: row.generated_by_target_id } : {}),
      ...(row.height !== undefined ? { height: row.height } : {}),
      ...(row.hidden !== undefined ? { hidden: row.hidden } : {}),
      fields: Object.fromEntries(
        fields.map(field => [field.id, cellDisplayValue(row.cells[field.stable_id])])
          .filter(([, value]) => value !== undefined)
      ) as Record<number, unknown>,
      cell_metadata: Object.fromEntries(
        Object.entries(row.cells).map(([fieldId, cell]) => [fieldId, { ...cell }])
      ),
    })),
  }
}

function literalCell(value: unknown, address: string): NexcelCell | null {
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

function canonicalTable(
  table: HashiNexcelTableData,
  previous: NexcelWorkbookTable
): NexcelWorkbookTable {
  const fields = table.fields.map((field, index) => ({
    ...field,
    stable_id: field.stable_id as NexcelFieldStableId,
    source_column: field.source_column ?? index + 1,
  }))
  const previousRows = new Map(previous.rows.map(row => [row.stable_id, row]))
  const rows = table.rows.map((row, rowIndex) => {
    const stableId = row.stable_id as NexcelRowStableId
    const prior = previousRows.get(stableId)
    const cells: Record<NexcelFieldStableId, NexcelCell> = {}
    for (const [fieldIndex, field] of fields.entries()) {
      const fieldId = field.stable_id
      const metadata = isRecord(row.cell_metadata?.[fieldId])
        ? (row.cell_metadata?.[fieldId] as unknown as NexcelCell)
        : prior?.cells[fieldId]
      const value = row.fields[field.id]
      const address = `${columnName(field.source_column ?? fieldIndex + 1)}${row.source_row ?? rowIndex + 1}`
      if (metadata) cells[fieldId] = { ...metadata, address }
      else {
        const created = literalCell(value, address)
        if (created) cells[fieldId] = created
      }
    }
    return {
      ...(prior ?? {}),
      id: row.id,
      stable_id: stableId,
      source_row: row.source_row ?? rowIndex + 1,
      order: row.order,
      ...(row.generated_by_target_id ? { generated_by_target_id: row.generated_by_target_id } : {}),
      ...(row.height !== undefined ? { height: row.height } : {}),
      ...(row.hidden !== undefined ? { hidden: row.hidden } : {}),
      cells,
    }
  })
  return {
    ...previous,
    stable_id: table.stable_id as NexcelTableStableId,
    model: 'worksheet_grid',
    fields,
    rows,
  }
}

function updateRuntimeCell(
  table: HashiNexcelTableData,
  rowId: number,
  fieldId: number,
  value: unknown
): HashiNexcelTableData {
  const field = table.fields.find(candidate => candidate.id === fieldId)
  return {
    ...table,
    rows: table.rows.map((row, rowIndex) => {
      if (row.id !== rowId) return row
      const nextFields = { ...row.fields, [fieldId]: value }
      const nextMetadata = { ...(row.cell_metadata || {}) }
      if (field?.stable_id) {
        const address = `${columnName(field.source_column ?? table.fields.indexOf(field) + 1)}${row.source_row ?? rowIndex + 1}`
        const cell = literalCell(value, address)
        if (cell) nextMetadata[field.stable_id] = cell
        else delete nextMetadata[field.stable_id]
      }
      return { ...row, fields: nextFields, cell_metadata: nextMetadata }
    }),
  }
}

export class HashiNexcelAdapter implements IBaserowAdapter {
  private readonly host: HashiArtefactHost
  private readonly artefactId: string
  private readyNotified = false
  private writeTail: Promise<unknown> = Promise.resolve()

  constructor(hostApi: string, artefactId: string, parentOrigin?: string) {
    this.artefactId = artefactId
    this.host = new HashiArtefactHost({ artefactId, hostApi, parentOrigin, type: 'nexcel' })
  }

  private parse(content: string, tableId?: number, worksheetId?: `wks_${string}`): ParsedState {
    let envelope: Record<string, unknown> = {}
    try {
      const candidate = JSON.parse(content || '{}')
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) envelope = candidate
    } catch {
      return { envelope, table: { fields: defaultFields(), rows: defaultRows() }, worksheetIndex: 0, legacy: false, writable: false }
    }
    const report = validateNexcelEnvelope(envelope)
    if (report.legacy) {
      const migrated = migrateLegacyNexcelEnvelope(envelope, this.artefactId)
      if (!migrated) return { envelope, table: { fields: defaultFields(), rows: defaultRows() }, worksheetIndex: 0, legacy: true, writable: false }
      const worksheet = migrated.workbook.worksheets[0]
      return { envelope, table: runtimeNexcelTable(worksheet), workbook: migrated.workbook, worksheetIndex: 0, legacy: true, writable: report.valid }
    }
    if (report.envelope?.envelope_version === 2 && isRecord(report.envelope.workbook)) {
      const workbook = report.envelope.workbook as unknown as NexcelWorkbookV1
      const orderedWorksheets = workbook.worksheets
        .map((worksheet, originalIndex) => ({ worksheet, originalIndex }))
        .sort((left, right) => left.worksheet.position - right.worksheet.position)
      const requestedPosition = Number.isSafeInteger(tableId) ? Number(tableId) - 1 : -1
      const activeIndex = workbook.worksheets.findIndex(item => item.worksheet_id === workbook.active_worksheet_id)
      const stableIndex = worksheetId
        ? workbook.worksheets.findIndex(item => item.worksheet_id === worksheetId)
        : -1
      const worksheetIndex = worksheetId
        ? stableIndex
        : requestedPosition >= 0 && requestedPosition < orderedWorksheets.length
          ? orderedWorksheets[requestedPosition].originalIndex
          : Math.max(0, activeIndex)
      const worksheet = workbook.worksheets[worksheetIndex]
      if (worksheet) return { envelope, table: runtimeNexcelTable(worksheet), workbook, worksheetIndex, legacy: false, writable: report.writable && report.valid }
      if (worksheetId) {
        return {
          envelope,
          table: { fields: defaultFields(), rows: defaultRows() },
          workbook,
          worksheetIndex: -1,
          legacy: false,
          writable: report.writable && report.valid,
        }
      }
    }
    return { envelope, table: { fields: defaultFields(), rows: defaultRows() }, worksheetIndex: 0, legacy: false, writable: false }
  }

  async loadSnapshot(tableId?: number): Promise<HashiNexcelSnapshot> {
    const snapshot = await this.host.load()
    if (!this.readyNotified) {
      this.readyNotified = true
      this.host.notify('hashi:kasumi-ready', { revision: snapshot.revision })
    }
    const parsed = this.parse(snapshot.content, tableId)
    return {
      envelope: parsed.envelope,
      table: parsed.table,
      ...(parsed.workbook ? { workbook: parsed.workbook } : {}),
      templateBindings: Object.prototype.hasOwnProperty.call(parsed.envelope, 'template_bindings')
        ? parsed.envelope.template_bindings
        : undefined,
      revision: snapshot.revision,
      title: snapshot.title,
      legacy: parsed.legacy,
      writable: parsed.writable,
    }
  }

  private async read(tableId?: number): Promise<HashiNexcelTableData> {
    return (await this.loadSnapshot(tableId)).table
  }

  private queuedEnvelopeWrite<T>(
    mutator: (state: { envelope: Record<string, unknown>; table: HashiNexcelTableData }) => EnvelopeMutation<T>,
    tableId?: number,
    worksheetId?: `wks_${string}`
  ): Promise<T> {
    const operation = this.writeTail.then(async () => {
      const snapshot = await this.host.load()
      const current = this.parse(snapshot.content, tableId, worksheetId)
      if (!current.writable || hasUnsupportedBindingMajor(current.envelope)) {
        throw new Error('Unsupported Nexcel or template binding contract is read-only.')
      }
      const next = mutator({ envelope: current.envelope, table: current.table })
      if (!current.workbook) throw new Error('Nexcel workbook contract is unavailable.')
      const worksheet = current.workbook.worksheets[current.worksheetIndex]
      const nextWorkbook: NexcelWorkbookV1 = {
        ...current.workbook,
        active_worksheet_id: worksheet.worksheet_id,
        worksheets: current.workbook.worksheets.map((item, index) => index === current.worksheetIndex
          ? {
              ...item,
              name: next.table.worksheet_name ?? item.name,
              visibility: next.table.visibility ?? item.visibility,
              review_exposure: 'shown',
              merged_ranges: (next.table.merged_ranges ?? item.merged_ranges) as NexcelWorksheet['merged_ranges'],
              drawings: (next.table.drawings ?? item.drawings) as NexcelWorksheet['drawings'],
              diagnostic_ids: next.table.diagnostic_ids ?? item.diagnostic_ids,
              table: canonicalTable(next.table, item.table),
            }
          : item),
      }
      const nextEnvelope: Record<string, unknown> = {
        ...next.envelope,
        envelope_version: 2,
        kasumi_type: 'nexcel',
        kasumi_version: '1.5.0-alpha.1',
        updated_at: new Date().toISOString(),
        workbook: nextWorkbook,
      }
      delete nextEnvelope.table
      const report = validateNexcelEnvelope(nextEnvelope)
      if (!report.valid || !report.writable) throw new Error(`Nexcel workbook mutation failed validation: ${report.diagnostics[0]?.code ?? 'unknown'}`)
      await this.host.save({
        expectedRevision: snapshot.revision,
        title: snapshot.title,
        content: JSON.stringify(nextEnvelope),
      })
      return next.result
    })
    this.writeTail = operation.catch(() => undefined)
    return operation
  }

  private queuedWrite(
    mutator: (table: HashiNexcelTableData) => HashiNexcelTableData,
    tableId?: number
  ): Promise<void> {
    return this.queuedEnvelopeWrite(({ envelope, table }) => ({ envelope, table: mutator(table), result: undefined }), tableId)
  }

  async ensureBindingIdentities(tableId?: number): Promise<HashiNexcelTableData> {
    return this.queuedEnvelopeWrite(({ envelope, table }) => {
      const tableStableId = table.stable_id ?? (createTemplateBindingId('tbl') as NexcelTableStableId)
      const next: HashiNexcelTableData = {
        ...table,
        stable_id: tableStableId,
        fields: table.fields.map((field, index) => ({
          ...field,
          stable_id: field.stable_id ?? (createTemplateBindingId('fld') as NexcelFieldStableId),
          source_column: field.source_column ?? index + 1,
        })),
        rows: table.rows.map((row, index) => ({
          ...row,
          stable_id: row.stable_id ?? (createTemplateBindingId('row') as NexcelRowStableId),
          source_row: row.source_row ?? index + 1,
        })),
      }
      return { envelope, table: next, result: next }
    }, tableId)
  }

  async saveTemplateBindingState(
    templateBindings: unknown | undefined,
    tableOverride?: HashiNexcelTableData,
    tableId?: number
  ): Promise<void> {
    await this.queuedEnvelopeWrite(({ envelope, table }) => {
      const nextEnvelope = { ...envelope }
      if (templateBindings === undefined) delete nextEnvelope.template_bindings
      else nextEnvelope.template_bindings = templateBindings
      return { envelope: nextEnvelope, table: tableOverride ?? table, result: undefined }
    }, tableId)
  }

  async saveTemplateBindingWorkbookState(
    templateBindings: unknown | undefined,
    tableOverrides: HashiNexcelTableData[],
    activeTableId?: number
  ): Promise<void> {
    const operation = this.writeTail.then(async () => {
      const snapshot = await this.host.load()
      const current = this.parse(snapshot.content, activeTableId)
      if (!current.writable || !current.workbook || hasUnsupportedBindingMajor(current.envelope)) {
        throw new Error('Unsupported Nexcel or template binding contract is read-only.')
      }
      const overrideByStableId = new Map(
        tableOverrides
          .filter(table => typeof table.stable_id === 'string')
          .map(table => [table.stable_id!, table])
      )
      const activeWorksheet = current.workbook.worksheets[current.worksheetIndex]
      const nextWorkbook: NexcelWorkbookV1 = {
        ...current.workbook,
        active_worksheet_id: activeWorksheet.worksheet_id,
        worksheets: current.workbook.worksheets.map(worksheet => {
          const table = overrideByStableId.get(worksheet.table.stable_id)
          if (!table) return worksheet
          return {
            ...worksheet,
            name: table.worksheet_name ?? worksheet.name,
            visibility: table.visibility ?? worksheet.visibility,
            review_exposure: 'shown',
            merged_ranges: (table.merged_ranges ?? worksheet.merged_ranges) as NexcelWorksheet['merged_ranges'],
            drawings: (table.drawings ?? worksheet.drawings) as NexcelWorksheet['drawings'],
            diagnostic_ids: table.diagnostic_ids ?? worksheet.diagnostic_ids,
            table: canonicalTable(table, worksheet.table),
          }
        }),
      }
      const nextEnvelope: Record<string, unknown> = {
        ...current.envelope,
        envelope_version: 2,
        kasumi_type: 'nexcel',
        kasumi_version: '1.5.0-alpha.1',
        updated_at: new Date().toISOString(),
        workbook: nextWorkbook,
      }
      if (templateBindings === undefined) delete nextEnvelope.template_bindings
      else nextEnvelope.template_bindings = templateBindings
      delete nextEnvelope.table
      const report = validateNexcelEnvelope(nextEnvelope)
      if (!report.valid || !report.writable) {
        throw new Error(
          `Nexcel workbook mutation failed validation: ${report.diagnostics[0]?.code ?? 'unknown'}`
        )
      }
      await this.host.save({
        expectedRevision: snapshot.revision,
        title: snapshot.title,
        content: JSON.stringify(nextEnvelope),
      })
    })
    this.writeTail = operation.catch(() => undefined)
    await operation
  }

  async getTables(_databaseId: number): Promise<TableMeta[]> {
    const snapshot = await this.loadSnapshot()
    if (!snapshot.workbook) {
      return [{ id: 1, ...(snapshot.table.stable_id ? { stable_id: snapshot.table.stable_id } : {}), name: 'Sheet1', databaseId: 1, order: 1 }]
    }
    return snapshot.workbook.worksheets
      .slice()
      .sort((left, right) => left.position - right.position)
      .map((worksheet, index) => ({
        id: index + 1,
        stable_id: worksheet.table.stable_id,
        worksheet_id: worksheet.worksheet_id,
        name: worksheet.name,
        databaseId: 1,
        order: worksheet.position + 1,
        visibility: worksheet.visibility,
        review_exposure: worksheet.review_exposure,
        diagnostic_ids: worksheet.diagnostic_ids,
        active: worksheet.worksheet_id === snapshot.workbook?.active_worksheet_id,
      }))
  }

  async getFields(tableId: number): Promise<FieldMeta[]> {
    return (await this.read(tableId)).fields
  }

  async getViews(_tableId: number): Promise<ViewMeta[]> {
    return [{ id: 1, name: 'Grid View', type: 'grid', order: 1 }]
  }

  async getRows(tableId: number, _viewId: number | null, page: number, size: number): Promise<{ rows: RowRecord[]; total: number }> {
    const { rows } = await this.read(tableId)
    const start = (page - 1) * size
    return { rows: rows.slice(start, start + size).map(row => ({ ...row, fields: { ...row.fields } })), total: rows.length }
  }

  async updateCell(tableId: number, rowId: number, fieldId: number, value: unknown): Promise<void> {
    await this.queuedWrite(table => updateRuntimeCell(table, rowId, fieldId, value), tableId)
  }

  async batchUpdate(tableId: number, updates: Array<{ rowId: number; fieldId: number; value: unknown }>): Promise<void> {
    await this.queuedWrite(table => updates.reduce((current, update) => updateRuntimeCell(current, update.rowId, update.fieldId, update.value), table), tableId)
  }

  async updateColumnWidth(
    tableId: number,
    worksheetId: `wks_${string}`,
    fieldId: NexcelFieldStableId,
    width: number
  ): Promise<HashiNexcelTableData> {
    return this.queuedEnvelopeWrite(({ envelope, table }) => {
      if (table.worksheet_id !== worksheetId) {
        throw new HashiNexcelDimensionError(
          'worksheet_changed',
          'Nexcel worksheet identity changed before the dimension could be saved.'
        )
      }
      if (!table.fields.some(field => field.stable_id === fieldId)) {
        throw new HashiNexcelDimensionError(
          'column_identity_unavailable',
          'Nexcel column identity is unavailable.'
        )
      }
      const next = {
        ...table,
        fields: table.fields.map(field => field.stable_id === fieldId
          ? { ...field, width }
          : field),
      }
      return { envelope, table: next, result: next }
    }, tableId, worksheetId)
  }

  async updateRowHeight(
    tableId: number,
    worksheetId: `wks_${string}`,
    rowId: NexcelRowStableId,
    height: number
  ): Promise<HashiNexcelTableData> {
    return this.queuedEnvelopeWrite(({ envelope, table }) => {
      if (table.worksheet_id !== worksheetId) {
        throw new HashiNexcelDimensionError(
          'worksheet_changed',
          'Nexcel worksheet identity changed before the dimension could be saved.'
        )
      }
      if (!table.rows.some(row => row.stable_id === rowId)) {
        throw new HashiNexcelDimensionError(
          'row_identity_unavailable',
          'Nexcel row identity is unavailable.'
        )
      }
      const next = {
        ...table,
        rows: table.rows.map(row => row.stable_id === rowId
          ? { ...row, height }
          : row),
      }
      return { envelope, table: next, result: next }
    }, tableId, worksheetId)
  }

  async resetBlank(tableId?: number): Promise<HashiNexcelTableData> {
    return this.queuedEnvelopeWrite(({ envelope, table }) => {
      const fields = table.fields.length > 0 ? table.fields : defaultFields()
      const rows = defaultRows().map((row, index) => ({
        ...row,
        stable_id: createTemplateBindingId('row') as NexcelRowStableId,
        source_row: index + 1,
        cell_metadata: {},
      }))
      const next = { ...table, fields, rows }
      const nextEnvelope = { ...envelope }
      delete nextEnvelope.template_bindings
      return { envelope: nextEnvelope, table: next, result: next }
    }, tableId)
  }

  async addColumn(name: string, tableId?: number): Promise<FieldMeta> {
    return this.queuedEnvelopeWrite(({ envelope, table }) => {
      const id = Math.max(0, ...table.fields.map(field => field.id)) + 1
      const created: HashiNexcelRuntimeField = {
        id,
        stable_id: createTemplateBindingId('fld') as NexcelFieldStableId,
        name,
        type: 'text',
        order: table.fields.length + 1,
        primary: false,
        readOnly: false,
        source_column: Math.max(0, ...table.fields.map(field => field.source_column ?? field.order)) + 1,
      }
      return { envelope, table: { ...table, fields: [...table.fields, created] }, result: created }
    }, tableId)
  }

  async deleteColumn(fieldId: number, tableId?: number): Promise<void> {
    await this.queuedWrite(table => {
      const removed = table.fields.find(field => field.id === fieldId)
      return {
        ...table,
        fields: table.fields.filter(field => field.id !== fieldId),
        rows: table.rows.map(row => {
          const fields = { ...row.fields }
          const metadata = { ...(row.cell_metadata || {}) }
          delete fields[fieldId]
          if (removed?.stable_id) delete metadata[removed.stable_id]
          return { ...row, fields, cell_metadata: metadata }
        }),
      }
    }, tableId)
  }

  async renameColumn(fieldId: number, name: string, tableId?: number): Promise<void> {
    await this.queuedWrite(table => ({ ...table, fields: table.fields.map(field => field.id === fieldId ? { ...field, name } : field) }), tableId)
  }

  notifySelection(selection: Record<string, unknown>): void {
    this.host.notify('hashi:kasumi-selection', { selection })
  }
}

function defaultFields(): HashiNexcelRuntimeField[] {
  return [
    { id: 1, stable_id: createTemplateBindingId('fld') as NexcelFieldStableId, source_column: 1, name: 'Name', type: 'text', order: 1, primary: true, readOnly: false },
    { id: 2, stable_id: createTemplateBindingId('fld') as NexcelFieldStableId, source_column: 2, name: 'Value', type: 'text', order: 2, primary: false, readOnly: false },
    { id: 3, stable_id: createTemplateBindingId('fld') as NexcelFieldStableId, source_column: 3, name: 'Notes', type: 'long_text', order: 3, primary: false, readOnly: false },
  ]
}

function defaultRows(): RowRecord[] {
  return Array.from({ length: 100 }, (_value, index) => ({
    id: index + 1,
    stable_id: createTemplateBindingId('row') as NexcelRowStableId,
    source_row: index + 1,
    order: `${(index + 1).toFixed(5)}`,
    fields: {},
    cell_metadata: {},
  }))
}
