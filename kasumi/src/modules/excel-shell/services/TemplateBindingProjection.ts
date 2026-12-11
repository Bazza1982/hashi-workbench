import type { FieldMeta, RowRecord, SheetContext } from '../types'
import { useTemplateBindingStore } from '../../../platform/template-bindings/store'
import {
  formatTemplateBindingValue,
  getTemplateBindingEffectiveStatus,
} from '../../../platform/template-bindings/validator'
import type {
  JsonData,
  NexcelTemplateBindingTargetV1,
  TemplateBindingDefinitionV1,
} from '../../../platform/template-bindings/types'

export interface NexcelCellBindingProjection {
  bindingId: string
  targetId: string
  key: string
  label: string
  text: string
  isPlaceholder: boolean
  status: string
  ambiguous: boolean
  value?: JsonData
}

function targetContainsCell(
  target: NexcelTemplateBindingTargetV1,
  tableId: string,
  rowId: string,
  fieldId: string
): boolean {
  const locator = target.locator
  if (locator.table_id !== tableId) return false
  if (locator.kind === 'cell') return locator.row_id === rowId && locator.field_id === fieldId
  if (locator.kind === 'field') {
    return (
      locator.field_id === fieldId && (!locator.row_ids || locator.row_ids.includes(rowId as never))
    )
  }
  if (locator.kind === 'range')
    return locator.row_ids.includes(rowId as never) && locator.field_ids.includes(fieldId as never)
  return locator.kind === 'table'
}

function cellsForTarget(
  target: NexcelTemplateBindingTargetV1,
  sheet: SheetContext
): Array<{ rowId: string; fieldId: string }> {
  const stableRows = sheet.rows
    .map(row => row.stable_id)
    .filter((value): value is NonNullable<RowRecord['stable_id']> => Boolean(value))
  const stableFields = sheet.fields
    .map(field => field.stable_id)
    .filter((value): value is NonNullable<FieldMeta['stable_id']> => Boolean(value))
  const locator = target.locator
  if (locator.kind === 'cell') return [{ rowId: locator.row_id, fieldId: locator.field_id }]
  if (locator.kind === 'field') {
    return (locator.row_ids ?? stableRows).map(rowId => ({ rowId, fieldId: locator.field_id }))
  }
  if (locator.kind === 'range') {
    return locator.row_ids.flatMap(rowId => locator.field_ids.map(fieldId => ({ rowId, fieldId })))
  }
  return stableRows.flatMap(rowId => stableFields.map(fieldId => ({ rowId, fieldId })))
}

function valueSource(definition: TemplateBindingDefinitionV1): {
  value: JsonData | undefined
  placeholder: boolean
} {
  if (definition.value_state.status !== 'empty') {
    return { value: definition.value_state.value, placeholder: false }
  }
  return { value: definition.fallback_value, placeholder: true }
}

function structuredCellValue(
  definition: TemplateBindingDefinitionV1,
  target: NexcelTemplateBindingTargetV1,
  sheet: SheetContext,
  row: RowRecord,
  field: FieldMeta,
  source: JsonData
): JsonData | undefined {
  if (!Array.isArray(source)) return undefined
  const locator = target.locator
  const rowMembers =
    locator.kind === 'range'
      ? locator.row_ids
      : locator.kind === 'field' && locator.row_ids
        ? locator.row_ids
        : locator.kind === 'table'
          ? sheet.rows
              .filter(candidate => candidate.generated_by_target_id === target.target_id)
              .map(candidate => candidate.stable_id)
              .filter((value): value is NonNullable<RowRecord['stable_id']> => Boolean(value))
          : sheet.rows
              .map(candidate => candidate.stable_id)
              .filter((value): value is NonNullable<RowRecord['stable_id']> => Boolean(value))
  const fieldMembers =
    locator.kind === 'range'
      ? locator.field_ids
      : locator.kind === 'field'
        ? [locator.field_id]
        : sheet.fields
            .map(candidate => candidate.stable_id)
            .filter((value): value is NonNullable<FieldMeta['stable_id']> => Boolean(value))
  const rowIndex = rowMembers.indexOf(row.stable_id as never)
  const fieldIndex = fieldMembers.indexOf(field.stable_id as never)
  if (rowIndex < 0 || fieldIndex < 0) return undefined
  const record = source[rowIndex]
  if (!record || typeof record !== 'object' || Array.isArray(record)) return undefined
  const fields = (record as { fields?: unknown }).fields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return undefined
  const key = definition.constraints?.fields?.[fieldIndex]?.key
  if (!key) return undefined
  return (fields as Record<string, JsonData>)[key]
}

function valueForCell(
  definition: TemplateBindingDefinitionV1,
  target: NexcelTemplateBindingTargetV1,
  sheet: SheetContext,
  row: RowRecord,
  field: FieldMeta,
  source: JsonData | undefined
): JsonData | undefined {
  if (source === undefined) return undefined
  if (definition.cardinality === 'table' || definition.cardinality === 'repeating') {
    return structuredCellValue(definition, target, sheet, row, field, source)
  }
  if (definition.cardinality === 'list') {
    if (!Array.isArray(source)) return undefined
    const index = cellsForTarget(target, sheet).findIndex(
      cell => cell.rowId === row.stable_id && cell.fieldId === field.stable_id
    )
    return index < 0 ? undefined : source[index]
  }
  return source
}

export function getNexcelCellBindingProjection(
  sheet: SheetContext,
  row: RowRecord,
  field: FieldMeta
): NexcelCellBindingProjection | null {
  if (!sheet.stable_id || !row.stable_id || !field.stable_id) return null
  const state = useTemplateBindingStore.getState()
  const registry = state.registry
  if (!registry) return null
  const targets = registry.targets.filter(
    (candidate): candidate is NexcelTemplateBindingTargetV1 =>
      candidate.surface === 'nexcel' &&
      targetContainsCell(candidate, sheet.stable_id!, row.stable_id!, field.stable_id!) &&
      (() => {
        const definition = registry.bindings.find(
          binding => binding.binding_id === candidate.binding_id
        )
        return (
          !(
            candidate.locator.kind === 'table' &&
            (definition?.cardinality === 'table' || definition?.cardinality === 'repeating')
          ) || row.generated_by_target_id === candidate.target_id
        )
      })()
  )
  if (targets.length === 0) return null
  if (targets.length > 1) {
    return {
      bindingId: targets[0].binding_id,
      targetId: targets[0].target_id,
      key: '',
      label: 'Ambiguous binding',
      text: '[Ambiguous template binding]',
      isPlaceholder: true,
      status: 'invalid',
      ambiguous: true,
    }
  }
  const target = targets[0]
  const definition = registry.bindings.find(candidate => candidate.binding_id === target.binding_id)
  if (!definition) {
    return {
      bindingId: target.binding_id,
      targetId: target.target_id,
      key: '',
      label: 'Invalid binding',
      text: '[Invalid template binding]',
      isPlaceholder: true,
      status: 'invalid',
      ambiguous: false,
    }
  }
  const source = valueSource(definition)
  const cellValue = valueForCell(definition, target, sheet, row, field, source.value)
  const text =
    cellValue === undefined
      ? source.placeholder
        ? `[${definition.label}]`
        : ''
      : formatTemplateBindingValue(
          cellValue,
          {
            value_type:
              definition.cardinality === 'table' || definition.cardinality === 'repeating'
                ? (definition.constraints?.fields?.find(
                    (_item, index) =>
                      index ===
                      (target.locator.kind === 'range'
                        ? target.locator.field_ids.indexOf(field.stable_id as never)
                        : sheet.fields.findIndex(
                            candidate => candidate.stable_id === field.stable_id
                          ))
                  )?.value_type ?? 'text')
                : definition.value_type,
            cardinality: 'scalar',
            formatting: definition.formatting,
          },
          target.formatting
        )
  return {
    bindingId: definition.binding_id,
    targetId: target.target_id,
    key: definition.key,
    label: definition.label,
    text,
    isPlaceholder: source.placeholder,
    status: getTemplateBindingEffectiveStatus(definition, state.report),
    ambiguous: false,
    ...(!source.placeholder && cellValue !== undefined ? { value: cellValue } : {}),
  }
}

/** Office/CSV flattening uses an explicit fallback, or blank when none exists. */
export function getNexcelCellBindingFlattenedText(
  sheet: SheetContext,
  row: RowRecord,
  field: FieldMeta
): string | null {
  const projection = getNexcelCellBindingProjection(sheet, row, field)
  if (!projection) return null
  if (!projection.isPlaceholder) return projection.text
  const definition = useTemplateBindingStore
    .getState()
    .registry?.bindings.find(binding => binding.binding_id === projection.bindingId)
  return definition?.fallback_value === undefined ? '' : projection.text
}

export function reconcileGeneratedBindingRows(sheet: SheetContext): RowRecord[] {
  const registry = useTemplateBindingStore.getState().registry
  if (!registry) return sheet.rows.filter(row => !row.generated_by_target_id)
  const tableTargets = registry.targets.filter(
    (target): target is NexcelTemplateBindingTargetV1 =>
      target.surface === 'nexcel' && target.locator.kind === 'table'
  )
  const retained = sheet.rows.filter(row => !row.generated_by_target_id)
  let nextNumericId = Math.max(0, ...retained.map(row => row.id)) + 1
  const generated: RowRecord[] = []
  tableTargets.forEach(target => {
    const definition = registry.bindings.find(binding => binding.binding_id === target.binding_id)
    if (
      !definition ||
      definition.value_state.status === 'empty' ||
      !Array.isArray(definition.value_state.value)
    )
      return
    definition.value_state.value.forEach((record, index) => {
      if (!record || typeof record !== 'object' || Array.isArray(record)) return
      const stableId = (record as { row_id?: unknown }).row_id
      if (typeof stableId !== 'string') return
      if (retained.some(row => row.stable_id === stableId)) {
        throw new Error(
          `Structured binding row identity collides with an existing Nexcel row: ${stableId}`
        )
      }
      generated.push({
        id: nextNumericId++,
        stable_id: stableId as RowRecord['stable_id'],
        generated_by_target_id: target.target_id,
        order: `${retained.length + generated.length + index + 1}.00000`,
        fields: {},
      })
    })
  })
  return [...retained, ...generated]
}
