import {
  TEMPLATE_BINDING_CONTRACT_VERSION,
  TEMPLATE_BINDING_LIMITS,
  type BindingValueStateV1,
  type JsonData,
  type TemplateBindingCardinality,
  type TemplateBindingConstraintsV1,
  type TemplateBindingContextEntry,
  type TemplateBindingDefinitionV1,
  type TemplateBindingDiagnostic,
  type TemplateBindingEffectiveStatus,
  type TemplateBindingFormattingV1,
  type TemplateBindingLocatorIndex,
  type TemplateBindingRegistryV1,
  type TemplateBindingSurface,
  type TemplateBindingTargetV1,
  type TemplateBindingValidationReport,
  type TemplateBindingValueType,
} from './types'
import { createBrowserUuid } from '../browserUuid'

const UUID_V4 = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const ID_PATTERNS = Object.freeze({
  tbr: new RegExp(`^tbr_${UUID_V4}$`),
  bnd: new RegExp(`^bnd_${UUID_V4}$`),
  tgt: new RegExp(`^tgt_${UUID_V4}$`),
  wbn: new RegExp(`^wbn_${UUID_V4}$`),
  tbl: new RegExp(`^tbl_${UUID_V4}$`),
  row: new RegExp(`^row_${UUID_V4}$`),
  fld: new RegExp(`^fld_${UUID_V4}$`),
})
const KEY_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){0,7}$/u
const EXTENSION_KEY = /^[a-z][a-z0-9_-]{0,31}(?:\.[a-z][a-z0-9_-]{0,31})+$/u
const SEMANTIC_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/u
const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u
const EXTENDED_VALUE_TYPE = /^x-[a-z][a-z0-9_-]{0,31}\.[a-z][a-z0-9_-]{0,39}$/u
const DATE_VALUE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u
const EMAIL_VALUE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u
const BCP47 = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/u
const RESERVED_KEY_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor'])
const FORBIDDEN_EXTENSION_AUTHORITY = new Set([
  'apikey',
  'callback',
  'code',
  'command',
  'credential',
  'credentials',
  'endpoint',
  'executable',
  'expression',
  'fetch',
  'formula',
  'macro',
  'network',
  'password',
  'regex',
  'regexp',
  'script',
  'secret',
  'token',
  'uri',
  'url',
])
const CORE_VALUE_TYPES = new Set(['text', 'number', 'date', 'boolean', 'email', 'choice', 'record'])
const CARDINALITIES = new Set(['scalar', 'list', 'table', 'repeating'])
const BINDING_PROPERTIES = new Set([
  'binding_id',
  'key',
  'label',
  'description',
  'value_type',
  'cardinality',
  'required',
  'default_value',
  'fallback_value',
  'formatting',
  'constraints',
  'source_ref',
  'value_state',
  'extensions',
])
const TARGET_PROPERTIES = new Set([
  'target_id',
  'binding_id',
  'surface',
  'locator',
  'formatting',
  'extensions',
])
const REGISTRY_PROPERTIES = new Set([
  'contract_version',
  'registry_id',
  'bindings',
  'targets',
  'extensions',
])
const FORMATTING_PROPERTIES = new Set([
  'locale',
  'date_style',
  'number_style',
  'currency',
  'precision',
  'prefix',
  'suffix',
])
const CONSTRAINT_PROPERTIES = new Set([
  'min_length',
  'max_length',
  'minimum',
  'maximum',
  'min_items',
  'max_items',
  'min_rows',
  'max_rows',
  'choices',
  'fields',
])

type PlainObject = Record<string, unknown>

interface ValidationOptions {
  expectedSurface?: TemplateBindingSurface
  locatorIndex?: TemplateBindingLocatorIndex
}

interface DiagnosticCollector {
  diagnostics: TemplateBindingDiagnostic[]
  truncated: boolean
  add: (
    code: string,
    severity: 'error' | 'warning',
    message: string,
    jsonPointer?: string,
    ids?: Partial<Pick<TemplateBindingDiagnostic, 'binding_id' | 'target_id' | 'surface'>>
  ) => void
}

function isObject(value: unknown): value is PlainObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function makeCollector(): DiagnosticCollector {
  const collector: DiagnosticCollector = {
    diagnostics: [],
    truncated: false,
    add(code, severity, message, jsonPointer, ids = {}) {
      if (collector.diagnostics.length >= TEMPLATE_BINDING_LIMITS.diagnostics) {
        collector.truncated = true
        return
      }
      collector.diagnostics.push({
        code,
        severity,
        message,
        ...(jsonPointer ? { json_pointer: jsonPointer } : {}),
        ...ids,
      })
    },
  }
  return collector
}

function pointerSegment(value: string | number): string {
  return String(value).replace(/~/gu, '~0').replace(/\//gu, '~1')
}

function unknownProperties(
  value: PlainObject,
  allowed: Set<string>,
  pointer: string,
  collector: DiagnosticCollector
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      collector.add(
        'binding.schema_invalid',
        'error',
        `Unknown property: ${key}`,
        `${pointer}/${pointerSegment(key)}`
      )
    }
  }
}

function requiredProperty(
  value: PlainObject,
  key: string,
  pointer: string,
  collector: DiagnosticCollector
): boolean {
  if (Object.prototype.hasOwnProperty.call(value, key)) return true
  collector.add('binding.schema_invalid', 'error', `Required property is missing: ${key}`, pointer)
  return false
}

function validateBoundedString(
  value: unknown,
  maximum: number,
  pointer: string,
  collector: DiagnosticCollector,
  { minimum = 0, pattern }: { minimum?: number; pattern?: RegExp } = {}
): value is string {
  if (typeof value !== 'string') {
    collector.add('binding.schema_invalid', 'error', 'Expected a string.', pointer)
    return false
  }
  if (value.length < minimum || value.length > maximum || (pattern && !pattern.test(value))) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'String value is outside the contract.',
      pointer
    )
    return false
  }
  return true
}

function validateId(
  value: unknown,
  prefix: keyof typeof ID_PATTERNS,
  pointer: string,
  collector: DiagnosticCollector
): value is string {
  if (typeof value !== 'string' || !ID_PATTERNS[prefix].test(value)) {
    collector.add(
      'binding.schema_invalid',
      'error',
      `Expected ${prefix}_ followed by a lowercase UUID v4.`,
      pointer
    )
    return false
  }
  return true
}

function validateFiniteNumber(
  value: unknown,
  pointer: string,
  collector: DiagnosticCollector
): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    collector.add('binding.schema_invalid', 'error', 'Expected a finite JSON number.', pointer)
    return false
  }
  return true
}

function validateInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  pointer: string,
  collector: DiagnosticCollector
): value is number {
  if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) > maximum) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'Expected an integer within the contract limits.',
      pointer
    )
    return false
  }
  return true
}

function validateJsonData(
  value: unknown,
  pointer: string,
  collector: DiagnosticCollector,
  depth = 0,
  seen = new Set<unknown>(),
  inertExtension = false
): value is JsonData {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return true
    collector.add('binding.schema_invalid', 'error', 'JSON numbers must be finite.', pointer)
    return false
  }
  if (depth > TEMPLATE_BINDING_LIMITS.extensionDepth) {
    collector.add(
      'binding.limit_exceeded',
      'error',
      'JSON value exceeds the nesting limit.',
      pointer
    )
    return false
  }
  if (typeof value !== 'object' || value === null) {
    collector.add('binding.schema_invalid', 'error', 'Value is not JSON data.', pointer)
    return false
  }
  if (seen.has(value)) {
    collector.add('binding.schema_invalid', 'error', 'Cyclic values are not permitted.', pointer)
    return false
  }
  seen.add(value)
  let valid = true
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      if (
        !validateJsonData(item, `${pointer}/${index}`, collector, depth + 1, seen, inertExtension)
      )
        valid = false
    })
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (RESERVED_KEY_SEGMENTS.has(key)) {
        collector.add(
          'binding.schema_invalid',
          'error',
          'Prototype-polluting object keys are not permitted.',
          `${pointer}/${pointerSegment(key)}`
        )
        valid = false
      }
      if (
        inertExtension &&
        FORBIDDEN_EXTENSION_AUTHORITY.has(key.toLowerCase().replace(/[-_]/gu, ''))
      ) {
        collector.add(
          'binding.extension_authority_forbidden',
          'error',
          'Extensions cannot declare executable, network, or credential authority.',
          `${pointer}/${pointerSegment(key)}`
        )
        valid = false
      }
      if (
        !validateJsonData(
          item,
          `${pointer}/${pointerSegment(key)}`,
          collector,
          depth + 1,
          seen,
          inertExtension
        )
      )
        valid = false
    }
  } else {
    collector.add('binding.schema_invalid', 'error', 'Value must use a plain JSON object.', pointer)
    valid = false
  }
  seen.delete(value)
  return valid
}

function validateExtensions(value: unknown, pointer: string, collector: DiagnosticCollector): void {
  if (!isObject(value)) {
    collector.add('binding.schema_invalid', 'error', 'extensions must be an object.', pointer)
    return
  }
  const entries = Object.entries(value)
  if (entries.length > 64) {
    collector.add(
      'binding.limit_exceeded',
      'error',
      'extensions contains too many properties.',
      pointer
    )
  }
  for (const [key, item] of entries) {
    if (
      key.length > 96 ||
      !EXTENSION_KEY.test(key) ||
      key.split('.').some(segment => RESERVED_KEY_SEGMENTS.has(segment)) ||
      key
        .split('.')
        .some(segment =>
          FORBIDDEN_EXTENSION_AUTHORITY.has(segment.toLowerCase().replace(/[-_]/gu, ''))
        )
    ) {
      collector.add(
        'binding.schema_invalid',
        'error',
        'Extension keys must be safe, namespaced identifiers.',
        `${pointer}/${pointerSegment(key)}`
      )
    }
    validateJsonData(item, `${pointer}/${pointerSegment(key)}`, collector, 0, new Set(), true)
  }
}

function validateFormatting(
  value: unknown,
  pointer: string,
  collector: DiagnosticCollector
): value is TemplateBindingFormattingV1 {
  if (!isObject(value)) {
    collector.add('binding.schema_invalid', 'error', 'formatting must be an object.', pointer)
    return false
  }
  unknownProperties(value, FORMATTING_PROPERTIES, pointer, collector)
  if (value.locale !== undefined)
    validateBoundedString(value.locale, 35, `${pointer}/locale`, collector, {
      minimum: 2,
      pattern: BCP47,
    })
  if (
    value.date_style !== undefined &&
    !['iso', 'short', 'medium', 'long'].includes(String(value.date_style))
  ) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'Unsupported date style.',
      `${pointer}/date_style`
    )
  }
  if (
    value.number_style !== undefined &&
    !['decimal', 'currency', 'percent'].includes(String(value.number_style))
  ) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'Unsupported number style.',
      `${pointer}/number_style`
    )
  }
  if (value.currency !== undefined)
    validateBoundedString(value.currency, 3, `${pointer}/currency`, collector, {
      minimum: 3,
      pattern: /^[A-Z]{3}$/u,
    })
  if (value.precision !== undefined)
    validateInteger(value.precision, 0, 20, `${pointer}/precision`, collector)
  if (value.prefix !== undefined)
    validateBoundedString(value.prefix, 100, `${pointer}/prefix`, collector)
  if (value.suffix !== undefined)
    validateBoundedString(value.suffix, 100, `${pointer}/suffix`, collector)
  if (value.number_style === 'currency' && value.currency === undefined) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'Currency formatting requires an ISO currency code.',
      pointer
    )
  }
  return true
}

function validateConstraints(
  value: unknown,
  pointer: string,
  collector: DiagnosticCollector,
  depth = 0
): value is TemplateBindingConstraintsV1 {
  if (!isObject(value)) {
    collector.add('binding.schema_invalid', 'error', 'constraints must be an object.', pointer)
    return false
  }
  if (depth > 2) {
    collector.add(
      'binding.limit_exceeded',
      'error',
      'Record constraints are nested too deeply.',
      pointer
    )
    return false
  }
  unknownProperties(value, CONSTRAINT_PROPERTIES, pointer, collector)
  const integerFields: Array<[string, number]> = [
    ['min_length', TEMPLATE_BINDING_LIMITS.scalarTextCharacters],
    ['max_length', TEMPLATE_BINDING_LIMITS.scalarTextCharacters],
    ['min_items', TEMPLATE_BINDING_LIMITS.listItems],
    ['max_items', TEMPLATE_BINDING_LIMITS.listItems],
    ['min_rows', TEMPLATE_BINDING_LIMITS.structuredRows],
    ['max_rows', TEMPLATE_BINDING_LIMITS.structuredRows],
  ]
  for (const [field, maximum] of integerFields) {
    if (value[field] !== undefined)
      validateInteger(value[field], 0, maximum, `${pointer}/${field}`, collector)
  }
  if (value.minimum !== undefined)
    validateFiniteNumber(value.minimum, `${pointer}/minimum`, collector)
  if (value.maximum !== undefined)
    validateFiniteNumber(value.maximum, `${pointer}/maximum`, collector)
  const orderedPairs = [
    ['min_length', 'max_length'],
    ['min_items', 'max_items'],
    ['min_rows', 'max_rows'],
    ['minimum', 'maximum'],
  ] as const
  orderedPairs.forEach(([minimum, maximum]) => {
    if (
      typeof value[minimum] === 'number' &&
      typeof value[maximum] === 'number' &&
      value[minimum] > value[maximum]
    ) {
      collector.add(
        'binding.schema_invalid',
        'error',
        `${minimum} cannot exceed ${maximum}.`,
        pointer
      )
    }
  })
  if (value.choices !== undefined) {
    if (!Array.isArray(value.choices)) {
      collector.add(
        'binding.schema_invalid',
        'error',
        'choices must be an array.',
        `${pointer}/choices`
      )
    } else {
      if (value.choices.length > 1_000)
        collector.add('binding.limit_exceeded', 'error', 'Too many choices.', `${pointer}/choices`)
      const seen = new Set<string>()
      value.choices.forEach((choice, index) => {
        const choicePointer = `${pointer}/choices/${index}`
        if (!isObject(choice)) {
          collector.add(
            'binding.schema_invalid',
            'error',
            'Choice must be an object.',
            choicePointer
          )
          return
        }
        unknownProperties(choice, new Set(['value', 'label']), choicePointer, collector)
        requiredProperty(choice, 'value', choicePointer, collector)
        requiredProperty(choice, 'label', choicePointer, collector)
        if (
          validateBoundedString(choice.value, 512, `${choicePointer}/value`, collector, {
            minimum: 1,
          })
        ) {
          if (seen.has(choice.value))
            collector.add(
              'binding.id_duplicate',
              'error',
              'Choice values must be unique.',
              `${choicePointer}/value`
            )
          seen.add(choice.value)
        }
        validateBoundedString(
          choice.label,
          TEMPLATE_BINDING_LIMITS.labelCharacters,
          `${choicePointer}/label`,
          collector,
          { minimum: 1 }
        )
      })
    }
  }
  if (value.fields !== undefined) {
    if (!Array.isArray(value.fields)) {
      collector.add(
        'binding.schema_invalid',
        'error',
        'fields must be an array.',
        `${pointer}/fields`
      )
    } else {
      if (value.fields.length > 256)
        collector.add(
          'binding.limit_exceeded',
          'error',
          'Too many record fields.',
          `${pointer}/fields`
        )
      const seen = new Set<string>()
      value.fields.forEach((field, index) => {
        const fieldPointer = `${pointer}/fields/${index}`
        if (!isObject(field)) {
          collector.add(
            'binding.schema_invalid',
            'error',
            'Record field must be an object.',
            fieldPointer
          )
          return
        }
        unknownProperties(
          field,
          new Set(['key', 'label', 'value_type', 'required', 'constraints']),
          fieldPointer,
          collector
        )
        for (const required of ['key', 'label', 'value_type', 'required'])
          requiredProperty(field, required, fieldPointer, collector)
        if (
          validateKey(field.key, `${fieldPointer}/key`, collector) &&
          typeof field.key === 'string'
        ) {
          if (seen.has(field.key))
            collector.add(
              'binding.key_duplicate',
              'error',
              'Record field keys must be unique.',
              `${fieldPointer}/key`
            )
          seen.add(field.key)
        }
        validateBoundedString(
          field.label,
          TEMPLATE_BINDING_LIMITS.labelCharacters,
          `${fieldPointer}/label`,
          collector,
          { minimum: 1 }
        )
        validateValueType(field.value_type, `${fieldPointer}/value_type`, collector)
        if (typeof field.required !== 'boolean')
          collector.add(
            'binding.schema_invalid',
            'error',
            'required must be boolean.',
            `${fieldPointer}/required`
          )
        if (field.constraints !== undefined)
          validateConstraints(
            field.constraints,
            `${fieldPointer}/constraints`,
            collector,
            depth + 1
          )
      })
    }
  }
  return true
}

function validateKey(
  value: unknown,
  pointer: string,
  collector: DiagnosticCollector
): value is string {
  if (
    !validateBoundedString(value, TEMPLATE_BINDING_LIMITS.keyCharacters, pointer, collector, {
      minimum: 1,
      pattern: KEY_PATTERN,
    })
  )
    return false
  if (value.split('.').some(segment => RESERVED_KEY_SEGMENTS.has(segment))) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'Binding keys cannot contain prototype-reserved segments.',
      pointer
    )
    return false
  }
  return true
}

function validateValueType(
  value: unknown,
  pointer: string,
  collector: DiagnosticCollector
): value is TemplateBindingValueType {
  if (typeof value !== 'string' || value.length > 80) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'value_type must be a bounded string.',
      pointer
    )
    return false
  }
  if (CORE_VALUE_TYPES.has(value)) return true
  if (EXTENDED_VALUE_TYPE.test(value)) {
    collector.add(
      'binding.value_type_unsupported',
      'warning',
      'This namespaced value type is preserved but cannot be populated by this runtime.',
      pointer
    )
    return true
  }
  collector.add(
    'binding.value_type_unsupported',
    'error',
    'Unsupported binding value type.',
    pointer
  )
  return false
}

function isRealDate(value: string): boolean {
  if (!DATE_VALUE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  )
}

function validateScalarValue(
  value: unknown,
  valueType: string,
  constraints: TemplateBindingConstraintsV1 | undefined,
  pointer: string,
  collector: DiagnosticCollector
): boolean {
  let valid = true
  if (
    valueType === 'text' ||
    valueType === 'email' ||
    valueType === 'choice' ||
    valueType === 'date'
  ) {
    if (typeof value !== 'string') {
      collector.add('binding.value_invalid', 'error', `Expected a ${valueType} string.`, pointer)
      return false
    }
    if (value.length > TEMPLATE_BINDING_LIMITS.scalarTextCharacters) {
      collector.add(
        'binding.limit_exceeded',
        'error',
        'Text value exceeds the binding limit.',
        pointer
      )
      valid = false
    }
    if (typeof constraints?.min_length === 'number' && value.length < constraints.min_length) {
      collector.add('binding.value_invalid', 'error', 'Value is shorter than min_length.', pointer)
      valid = false
    }
    if (typeof constraints?.max_length === 'number' && value.length > constraints.max_length) {
      collector.add('binding.value_invalid', 'error', 'Value is longer than max_length.', pointer)
      valid = false
    }
    if (valueType === 'email' && (value.length > 320 || !EMAIL_VALUE.test(value))) {
      collector.add('binding.value_invalid', 'error', 'Email value is invalid.', pointer)
      valid = false
    }
    if (valueType === 'date' && !isRealDate(value)) {
      collector.add(
        'binding.value_invalid',
        'error',
        'Date must be a real calendar date in YYYY-MM-DD form.',
        pointer
      )
      valid = false
    }
    if (valueType === 'choice' && constraints?.choices?.length) {
      const choices = new Set(constraints.choices.map(choice => choice.value))
      if (!choices.has(value)) {
        collector.add(
          'binding.value_invalid',
          'error',
          'Choice value is not in constraints.choices.',
          pointer
        )
        valid = false
      }
    }
    return valid
  }
  if (valueType === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      collector.add(
        'binding.value_invalid',
        'error',
        'Expected a finite number; numeric strings are not coerced.',
        pointer
      )
      return false
    }
    if (typeof constraints?.minimum === 'number' && value < constraints.minimum) {
      collector.add('binding.value_invalid', 'error', 'Number is below the minimum.', pointer)
      valid = false
    }
    if (typeof constraints?.maximum === 'number' && value > constraints.maximum) {
      collector.add('binding.value_invalid', 'error', 'Number exceeds the maximum.', pointer)
      valid = false
    }
    return valid
  }
  if (valueType === 'boolean') {
    if (typeof value !== 'boolean') {
      collector.add('binding.value_invalid', 'error', 'Expected a JSON boolean.', pointer)
      return false
    }
    return true
  }
  if (valueType === 'record') {
    collector.add(
      'binding.value_invalid',
      'error',
      'record is only valid with table or repeating cardinality.',
      pointer
    )
    return false
  }
  collector.add(
    'binding.value_type_unsupported',
    'warning',
    'Namespaced value types are opaque to this runtime.',
    pointer
  )
  return validateJsonData(value, pointer, collector)
}

function validateStructuredValue(
  value: unknown,
  constraints: TemplateBindingConstraintsV1 | undefined,
  pointer: string,
  collector: DiagnosticCollector
): boolean {
  if (!Array.isArray(value)) {
    collector.add(
      'binding.value_invalid',
      'error',
      'table/repeating values must be an array of stable rows.',
      pointer
    )
    return false
  }
  let valid = true
  if (value.length > TEMPLATE_BINDING_LIMITS.structuredRows) {
    collector.add(
      'binding.limit_exceeded',
      'error',
      'Structured value contains too many rows.',
      pointer
    )
    valid = false
  }
  if (typeof constraints?.min_rows === 'number' && value.length < constraints.min_rows) {
    collector.add(
      'binding.value_invalid',
      'error',
      'Structured value has fewer than min_rows.',
      pointer
    )
    valid = false
  }
  if (typeof constraints?.max_rows === 'number' && value.length > constraints.max_rows) {
    collector.add(
      'binding.value_invalid',
      'error',
      'Structured value has more than max_rows.',
      pointer
    )
    valid = false
  }
  const rowIds = new Set<string>()
  const fieldDefinitions = constraints?.fields ?? []
  const fieldsByKey = new Map(fieldDefinitions.map(field => [field.key, field]))
  let cellCount = 0
  value.forEach((row, rowIndex) => {
    const rowPointer = `${pointer}/${rowIndex}`
    if (!isObject(row)) {
      collector.add(
        'binding.value_invalid',
        'error',
        'Structured rows must be objects.',
        rowPointer
      )
      valid = false
      return
    }
    unknownProperties(row, new Set(['row_id', 'fields']), rowPointer, collector)
    if (!validateId(row.row_id, 'row', `${rowPointer}/row_id`, collector)) valid = false
    if (typeof row.row_id === 'string') {
      if (rowIds.has(row.row_id)) {
        collector.add(
          'binding.id_duplicate',
          'error',
          'Structured row IDs must be unique.',
          `${rowPointer}/row_id`
        )
        valid = false
      }
      rowIds.add(row.row_id)
    }
    if (!isObject(row.fields)) {
      collector.add(
        'binding.value_invalid',
        'error',
        'Structured row fields must be an object.',
        `${rowPointer}/fields`
      )
      valid = false
      return
    }
    cellCount += Object.keys(row.fields).length
    for (const [key, fieldValue] of Object.entries(row.fields)) {
      const definition = fieldsByKey.get(key)
      if (!definition) {
        collector.add(
          'binding.value_invalid',
          'error',
          `Structured field is not declared: ${key}`,
          `${rowPointer}/fields/${pointerSegment(key)}`
        )
        valid = false
        continue
      }
      if (
        !validateScalarValue(
          fieldValue,
          definition.value_type,
          definition.constraints,
          `${rowPointer}/fields/${pointerSegment(key)}`,
          collector
        )
      )
        valid = false
    }
    fieldDefinitions.forEach(definition => {
      if (
        definition.required &&
        !Object.prototype.hasOwnProperty.call(row.fields, definition.key)
      ) {
        collector.add(
          'binding.value_invalid',
          'error',
          `Required structured field is missing: ${definition.key}`,
          `${rowPointer}/fields`
        )
        valid = false
      }
    })
  })
  if (cellCount > TEMPLATE_BINDING_LIMITS.structuredCells) {
    collector.add(
      'binding.limit_exceeded',
      'error',
      'Structured value contains too many cells.',
      pointer
    )
    valid = false
  }
  return valid
}

function validateBindingValue(
  value: unknown,
  valueType: string,
  cardinality: string,
  constraints: TemplateBindingConstraintsV1 | undefined,
  pointer: string,
  collector: DiagnosticCollector
): boolean {
  if (cardinality === 'scalar')
    return validateScalarValue(value, valueType, constraints, pointer, collector)
  if (cardinality === 'list') {
    if (!Array.isArray(value)) {
      collector.add(
        'binding.value_invalid',
        'error',
        'List binding values must be arrays.',
        pointer
      )
      return false
    }
    let valid = true
    if (value.length > TEMPLATE_BINDING_LIMITS.listItems) {
      collector.add('binding.limit_exceeded', 'error', 'List contains too many items.', pointer)
      valid = false
    }
    if (typeof constraints?.min_items === 'number' && value.length < constraints.min_items) {
      collector.add('binding.value_invalid', 'error', 'List has fewer than min_items.', pointer)
      valid = false
    }
    if (typeof constraints?.max_items === 'number' && value.length > constraints.max_items) {
      collector.add('binding.value_invalid', 'error', 'List has more than max_items.', pointer)
      valid = false
    }
    value.forEach((item, index) => {
      if (!validateScalarValue(item, valueType, constraints, `${pointer}/${index}`, collector))
        valid = false
    })
    return valid
  }
  if (cardinality === 'table' || cardinality === 'repeating') {
    if (valueType !== 'record') {
      collector.add(
        'binding.value_invalid',
        'error',
        'table/repeating cardinality requires value_type record.',
        pointer
      )
      return false
    }
    return validateStructuredValue(value, constraints, pointer, collector)
  }
  collector.add('binding.schema_invalid', 'error', 'Unsupported cardinality.', pointer)
  return false
}

function validateSourceRef(value: unknown, pointer: string, collector: DiagnosticCollector): void {
  if (!isObject(value)) {
    collector.add('binding.source_ref_invalid', 'error', 'source_ref must be an object.', pointer)
    return
  }
  unknownProperties(
    value,
    new Set(['provider', 'object_id', 'field_id', 'path']),
    pointer,
    collector
  )
  requiredProperty(value, 'provider', pointer, collector)
  validateBoundedString(value.provider, 80, `${pointer}/provider`, collector, {
    minimum: 1,
    pattern: PROVIDER_ID,
  })
  for (const key of ['object_id', 'field_id'] as const) {
    if (value[key] !== undefined)
      validateBoundedString(value[key], 160, `${pointer}/${key}`, collector, {
        minimum: 1,
        pattern: SEMANTIC_ID,
      })
  }
  if (value.path !== undefined) {
    if (validateBoundedString(value.path, 512, `${pointer}/path`, collector, { minimum: 1 })) {
      const containsControlCharacter = Array.from(value.path).some(
        character => character.charCodeAt(0) <= 0x1f
      )
      if (value.path.includes('://') || containsControlCharacter) {
        collector.add(
          'binding.source_ref_invalid',
          'error',
          'source_ref.path is opaque and cannot contain a URL or control characters.',
          `${pointer}/path`
        )
      }
    }
  }
}

function validateValueState(
  value: unknown,
  definition: PlainObject,
  pointer: string,
  collector: DiagnosticCollector
): void {
  if (!isObject(value)) {
    collector.add('binding.schema_invalid', 'error', 'value_state must be an object.', pointer)
    return
  }
  if (value.status === 'empty') {
    unknownProperties(value, new Set(['status']), pointer, collector)
    return
  }
  if (value.status !== 'filled' && value.status !== 'defaulted') {
    collector.add(
      'binding.schema_invalid',
      'error',
      'value_state.status must be empty, filled or defaulted.',
      `${pointer}/status`
    )
    return
  }
  unknownProperties(
    value,
    new Set(['status', 'value', 'updated_at', 'updated_by']),
    pointer,
    collector
  )
  for (const required of ['value', 'updated_at', 'updated_by'])
    requiredProperty(value, required, pointer, collector)
  if (
    typeof value.updated_at !== 'string' ||
    value.updated_at.length > 80 ||
    !ISO_DATE_TIME.test(value.updated_at) ||
    Number.isNaN(Date.parse(value.updated_at))
  ) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'updated_at must be an ISO 8601 date-time.',
      `${pointer}/updated_at`
    )
  }
  validateBoundedString(value.updated_by, 160, `${pointer}/updated_by`, collector, { minimum: 1 })
  validateBindingValue(
    value.value,
    String(definition.value_type ?? ''),
    String(definition.cardinality ?? ''),
    isObject(definition.constraints)
      ? (definition.constraints as TemplateBindingConstraintsV1)
      : undefined,
    `${pointer}/value`,
    collector
  )
}

function validateBinding(
  value: unknown,
  index: number,
  collector: DiagnosticCollector
): value is TemplateBindingDefinitionV1 {
  const pointer = `/bindings/${index}`
  if (!isObject(value)) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'Binding definition must be an object.',
      pointer
    )
    return false
  }
  unknownProperties(value, BINDING_PROPERTIES, pointer, collector)
  for (const required of [
    'binding_id',
    'key',
    'label',
    'value_type',
    'cardinality',
    'required',
    'value_state',
  ]) {
    requiredProperty(value, required, pointer, collector)
  }
  validateId(value.binding_id, 'bnd', `${pointer}/binding_id`, collector)
  validateKey(value.key, `${pointer}/key`, collector)
  validateBoundedString(
    value.label,
    TEMPLATE_BINDING_LIMITS.labelCharacters,
    `${pointer}/label`,
    collector,
    { minimum: 1 }
  )
  if (value.description !== undefined)
    validateBoundedString(
      value.description,
      TEMPLATE_BINDING_LIMITS.descriptionCharacters,
      `${pointer}/description`,
      collector
    )
  validateValueType(value.value_type, `${pointer}/value_type`, collector)
  if (typeof value.cardinality !== 'string' || !CARDINALITIES.has(value.cardinality)) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'Unsupported cardinality.',
      `${pointer}/cardinality`
    )
  }
  if (typeof value.required !== 'boolean')
    collector.add(
      'binding.schema_invalid',
      'error',
      'required must be boolean.',
      `${pointer}/required`
    )
  if (
    (value.cardinality === 'table' || value.cardinality === 'repeating') &&
    value.value_type !== 'record'
  ) {
    collector.add(
      'binding.value_invalid',
      'error',
      'table/repeating cardinality requires value_type record.',
      pointer
    )
  }
  if (
    (value.cardinality === 'scalar' || value.cardinality === 'list') &&
    value.value_type === 'record'
  ) {
    collector.add(
      'binding.value_invalid',
      'error',
      'record requires table or repeating cardinality.',
      pointer
    )
  }
  if (value.formatting !== undefined)
    validateFormatting(value.formatting, `${pointer}/formatting`, collector)
  if (value.constraints !== undefined)
    validateConstraints(value.constraints, `${pointer}/constraints`, collector)
  if (value.source_ref !== undefined)
    validateSourceRef(value.source_ref, `${pointer}/source_ref`, collector)
  if (value.extensions !== undefined)
    validateExtensions(value.extensions, `${pointer}/extensions`, collector)
  const constraints = isObject(value.constraints)
    ? (value.constraints as TemplateBindingConstraintsV1)
    : undefined
  if (Object.prototype.hasOwnProperty.call(value, 'default_value')) {
    validateBindingValue(
      value.default_value,
      String(value.value_type ?? ''),
      String(value.cardinality ?? ''),
      constraints,
      `${pointer}/default_value`,
      collector
    )
  }
  if (Object.prototype.hasOwnProperty.call(value, 'fallback_value')) {
    validateBindingValue(
      value.fallback_value,
      String(value.value_type ?? ''),
      String(value.cardinality ?? ''),
      constraints,
      `${pointer}/fallback_value`,
      collector
    )
  }
  validateValueState(value.value_state, value, `${pointer}/value_state`, collector)
  if (
    value.required === true &&
    isObject(value.value_state) &&
    value.value_state.status === 'empty'
  ) {
    collector.add(
      'binding.required_empty',
      'warning',
      'Required binding is currently empty.',
      `${pointer}/value_state`,
      {
        binding_id: typeof value.binding_id === 'string' ? value.binding_id : undefined,
      }
    )
  }
  return true
}

function locatorSignature(target: PlainObject): string {
  try {
    return `${String(target.surface)}:${stableJsonValue(target.locator)}`
  } catch {
    return `${String(target.surface)}:invalid`
  }
}

function stableJsonValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJsonValue).join(',')}]`
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableJsonValue(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

function validateUniqueStringArray(
  value: unknown,
  prefix: 'row' | 'fld',
  maximum: number,
  pointer: string,
  collector: DiagnosticCollector,
  { minimum = 0 }: { minimum?: number } = {}
): string[] | null {
  if (!Array.isArray(value)) {
    collector.add('binding.schema_invalid', 'error', 'Expected an array.', pointer)
    return null
  }
  if (value.length < minimum || value.length > maximum) {
    collector.add(
      'binding.limit_exceeded',
      'error',
      'Array length is outside the contract limits.',
      pointer
    )
  }
  const seen = new Set<string>()
  value.forEach((item, index) => {
    if (validateId(item, prefix, `${pointer}/${index}`, collector) && typeof item === 'string') {
      if (seen.has(item))
        collector.add(
          'binding.id_duplicate',
          'error',
          'Locator members must be unique.',
          `${pointer}/${index}`
        )
      seen.add(item)
    }
  })
  return value.filter((item): item is string => typeof item === 'string')
}

function validateWordoLocator(
  value: unknown,
  pointer: string,
  collector: DiagnosticCollector
): void {
  if (!isObject(value)) {
    collector.add('binding.schema_invalid', 'error', 'Wordo locator must be an object.', pointer)
    return
  }
  if (value.kind === 'inline_node' || value.kind === 'block_node') {
    unknownProperties(value, new Set(['kind', 'section_id', 'node_id']), pointer, collector)
    for (const required of ['section_id', 'node_id'])
      requiredProperty(value, required, pointer, collector)
    validateBoundedString(value.section_id, 160, `${pointer}/section_id`, collector, {
      minimum: 1,
      pattern: SEMANTIC_ID,
    })
    validateId(value.node_id, 'wbn', `${pointer}/node_id`, collector)
    return
  }
  if (value.kind === 'range') {
    unknownProperties(
      value,
      new Set(['kind', 'section_id', 'block_id', 'start_anchor_id', 'end_anchor_id']),
      pointer,
      collector
    )
    for (const required of ['section_id', 'block_id', 'start_anchor_id', 'end_anchor_id'])
      requiredProperty(value, required, pointer, collector)
    validateBoundedString(value.section_id, 160, `${pointer}/section_id`, collector, {
      minimum: 1,
      pattern: SEMANTIC_ID,
    })
    validateBoundedString(value.block_id, 160, `${pointer}/block_id`, collector, {
      minimum: 1,
      pattern: SEMANTIC_ID,
    })
    validateId(value.start_anchor_id, 'wbn', `${pointer}/start_anchor_id`, collector)
    validateId(value.end_anchor_id, 'wbn', `${pointer}/end_anchor_id`, collector)
    if (value.start_anchor_id === value.end_anchor_id) {
      collector.add(
        'binding.target_ambiguous',
        'error',
        'Range anchors must have distinct identities.',
        pointer
      )
    }
    return
  }
  collector.add(
    'binding.schema_invalid',
    'error',
    'Unsupported Wordo locator kind.',
    `${pointer}/kind`
  )
}

function validateNexcelLocator(
  value: unknown,
  pointer: string,
  collector: DiagnosticCollector
): void {
  if (!isObject(value)) {
    collector.add('binding.schema_invalid', 'error', 'Nexcel locator must be an object.', pointer)
    return
  }
  if (!['cell', 'field', 'range', 'table'].includes(String(value.kind))) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'Unsupported Nexcel locator kind.',
      `${pointer}/kind`
    )
    return
  }
  const allowed =
    value.kind === 'cell'
      ? new Set(['kind', 'table_id', 'row_id', 'field_id'])
      : value.kind === 'field'
        ? new Set(['kind', 'table_id', 'field_id', 'row_ids'])
        : value.kind === 'range'
          ? new Set(['kind', 'table_id', 'row_ids', 'field_ids'])
          : new Set(['kind', 'table_id'])
  unknownProperties(value, allowed, pointer, collector)
  requiredProperty(value, 'table_id', pointer, collector)
  validateId(value.table_id, 'tbl', `${pointer}/table_id`, collector)
  if (value.kind === 'cell') {
    requiredProperty(value, 'row_id', pointer, collector)
    requiredProperty(value, 'field_id', pointer, collector)
    validateId(value.row_id, 'row', `${pointer}/row_id`, collector)
    validateId(value.field_id, 'fld', `${pointer}/field_id`, collector)
  } else if (value.kind === 'field') {
    requiredProperty(value, 'field_id', pointer, collector)
    validateId(value.field_id, 'fld', `${pointer}/field_id`, collector)
    if (value.row_ids !== undefined)
      validateUniqueStringArray(
        value.row_ids,
        'row',
        TEMPLATE_BINDING_LIMITS.structuredRows,
        `${pointer}/row_ids`,
        collector
      )
  } else if (value.kind === 'range') {
    requiredProperty(value, 'row_ids', pointer, collector)
    requiredProperty(value, 'field_ids', pointer, collector)
    validateUniqueStringArray(
      value.row_ids,
      'row',
      TEMPLATE_BINDING_LIMITS.structuredRows,
      `${pointer}/row_ids`,
      collector,
      { minimum: 1 }
    )
    validateUniqueStringArray(value.field_ids, 'fld', 256, `${pointer}/field_ids`, collector, {
      minimum: 1,
    })
  }
}

function validateTarget(
  value: unknown,
  index: number,
  expectedSurface: TemplateBindingSurface | undefined,
  collector: DiagnosticCollector
): value is TemplateBindingTargetV1 {
  const pointer = `/targets/${index}`
  if (!isObject(value)) {
    collector.add('binding.schema_invalid', 'error', 'Binding target must be an object.', pointer)
    return false
  }
  unknownProperties(value, TARGET_PROPERTIES, pointer, collector)
  for (const required of ['target_id', 'binding_id', 'surface', 'locator'])
    requiredProperty(value, required, pointer, collector)
  validateId(value.target_id, 'tgt', `${pointer}/target_id`, collector)
  validateId(value.binding_id, 'bnd', `${pointer}/binding_id`, collector)
  if (value.surface !== 'wordo' && value.surface !== 'nexcel') {
    collector.add(
      'binding.schema_invalid',
      'error',
      'surface must be wordo or nexcel.',
      `${pointer}/surface`
    )
  } else if (expectedSurface && value.surface !== expectedSurface) {
    collector.add(
      'binding.target_surface_mismatch',
      'error',
      'Target surface does not match the artefact.',
      `${pointer}/surface`,
      {
        target_id: typeof value.target_id === 'string' ? value.target_id : undefined,
        surface: value.surface,
      }
    )
  }
  if (value.surface === 'wordo')
    validateWordoLocator(value.locator, `${pointer}/locator`, collector)
  if (value.surface === 'nexcel')
    validateNexcelLocator(value.locator, `${pointer}/locator`, collector)
  if (value.formatting !== undefined)
    validateFormatting(value.formatting, `${pointer}/formatting`, collector)
  if (value.extensions !== undefined)
    validateExtensions(value.extensions, `${pointer}/extensions`, collector)
  return true
}

function validateTargetLocator(
  target: TemplateBindingTargetV1,
  index: number,
  locatorIndex: TemplateBindingLocatorIndex | undefined,
  collector: DiagnosticCollector
): void {
  if (!locatorIndex) return
  const pointer = `/targets/${index}/locator`
  const ids = {
    target_id: target.target_id,
    binding_id: target.binding_id,
    surface: target.surface,
  }
  if (target.surface === 'wordo') {
    const surface = locatorIndex.wordo
    if (!surface) return
    const section = surface.sections.get(target.locator.section_id)
    if (!section) {
      collector.add(
        'binding.target_orphaned',
        'error',
        'Wordo target section no longer exists.',
        pointer,
        ids
      )
      return
    }
    const locator = target.locator
    if (locator.kind === 'inline_node' || locator.kind === 'block_node') {
      if (!section.nodeIds.has(locator.node_id))
        collector.add(
          'binding.target_orphaned',
          'error',
          'Wordo binding node no longer exists.',
          pointer,
          ids
        )
      return
    }
    if (locator.kind !== 'range') return
    if (!section.blockIds.has(locator.block_id)) {
      collector.add(
        'binding.target_orphaned',
        'error',
        'Wordo range block no longer exists.',
        pointer,
        ids
      )
      return
    }
    const start = section.anchors.get(locator.start_anchor_id)
    const end = section.anchors.get(locator.end_anchor_id)
    if (!start || !end) {
      collector.add(
        'binding.target_orphaned',
        'error',
        'One or both Wordo range anchors no longer exist.',
        pointer,
        ids
      )
      return
    }
    if (
      start.blockId !== locator.block_id ||
      end.blockId !== locator.block_id ||
      start.edge !== 'start' ||
      end.edge !== 'end' ||
      start.targetId !== target.target_id ||
      end.targetId !== target.target_id ||
      start.order >= end.order ||
      start.ambiguous ||
      end.ambiguous
    ) {
      collector.add(
        'binding.target_ambiguous',
        'error',
        'Wordo range anchors do not form one ordered text-block target.',
        pointer,
        ids
      )
    }
    return
  }
  const locator = target.locator
  const workbookSurface = locatorIndex.nexcel
  if (!workbookSurface) return
  const surface = workbookSurface.tables?.get(locator.table_id)
    ?? (locator.table_id === workbookSurface.tableId ? workbookSurface : undefined)
  if (!surface) {
    collector.add(
      'binding.target_orphaned',
      'error',
      'Nexcel target table no longer exists.',
      pointer,
      ids
    )
    return
  }
  const rows =
    locator.kind === 'cell'
      ? [locator.row_id]
      : locator.kind === 'field'
        ? (locator.row_ids ?? [])
        : locator.kind === 'range'
          ? locator.row_ids
          : []
  const fields =
    locator.kind === 'cell'
      ? [locator.field_id]
      : locator.kind === 'field'
        ? [locator.field_id]
        : locator.kind === 'range'
          ? locator.field_ids
          : []
  if (
    rows.some(rowId => !surface.rowIds.has(rowId)) ||
    fields.some(fieldId => !surface.fieldIds.has(fieldId))
  ) {
    collector.add(
      'binding.target_orphaned',
      'error',
      'Nexcel target references a deleted row or field.',
      pointer,
      ids
    )
  }
}

function validateNexcelTargetOverlaps(
  targets: unknown[],
  locatorIndex: TemplateBindingLocatorIndex | undefined,
  collector: DiagnosticCollector
): void {
  const workbookSurface = locatorIndex?.nexcel
  if (!workbookSurface) return
  const occupied = new Map<string, { targetId: string; bindingId: string }>()
  const reportedPairs = new Set<string>()
  let expandedCells = 0
  for (const [index, value] of targets.entries()) {
    if (!isObject(value) || value.surface !== 'nexcel' || !isObject(value.locator)) continue
    const locator = value.locator
    const surface = workbookSurface.tables?.get(String(locator.table_id))
      ?? (locator.table_id === workbookSurface.tableId ? workbookSurface : undefined)
    if (!surface) continue
    const rows =
      locator.kind === 'cell'
        ? [locator.row_id]
        : locator.kind === 'field'
          ? Array.isArray(locator.row_ids)
            ? locator.row_ids
            : [...surface.rowIds]
          : locator.kind === 'range'
            ? locator.row_ids
            : locator.kind === 'table'
              ? [...surface.rowIds]
              : []
    const fields =
      locator.kind === 'cell'
        ? [locator.field_id]
        : locator.kind === 'field'
          ? [locator.field_id]
          : locator.kind === 'range'
            ? locator.field_ids
            : locator.kind === 'table'
              ? [...surface.fieldIds]
              : []
    if (!Array.isArray(rows) || !Array.isArray(fields)) continue
    for (const rowId of rows) {
      if (typeof rowId !== 'string' || !surface.rowIds.has(rowId)) continue
      for (const fieldId of fields) {
        if (typeof fieldId !== 'string' || !surface.fieldIds.has(fieldId)) continue
        expandedCells += 1
        if (expandedCells > TEMPLATE_BINDING_LIMITS.structuredCells) {
          collector.add(
            'binding.limit_exceeded',
            'error',
            'Nexcel target overlap validation exceeds the structured-cell limit.',
            '/targets'
          )
          return
        }
        const cellKey = `${rowId}\u0000${fieldId}`
        const targetId = typeof value.target_id === 'string' ? value.target_id : `target-${index}`
        const bindingId = typeof value.binding_id === 'string' ? value.binding_id : ''
        const previous = occupied.get(cellKey)
        if (!previous) {
          occupied.set(cellKey, { targetId, bindingId })
          continue
        }
        if (previous.targetId === targetId) continue
        const pair = [previous.targetId, targetId].sort().join('\u0000')
        if (reportedPairs.has(pair)) continue
        reportedPairs.add(pair)
        collector.add(
          'binding.target_ambiguous',
          'error',
          'Two Nexcel targets overlap the same stable cell.',
          `/targets/${index}/locator`,
          { target_id: targetId, binding_id: bindingId, surface: 'nexcel' }
        )
      }
    }
  }
}

export function validateTemplateBindingRegistry(
  input: unknown,
  options: ValidationOptions = {}
): TemplateBindingValidationReport {
  const collector = makeCollector()
  let encoded = ''
  try {
    encoded = JSON.stringify(input)
  } catch {
    collector.add('binding.schema_invalid', 'error', 'Registry must be JSON serializable.', '')
  }
  if (new TextEncoder().encode(encoded).byteLength > TEMPLATE_BINDING_LIMITS.registryBytes) {
    collector.add('binding.limit_exceeded', 'error', 'Template binding registry exceeds 8 MiB.', '')
  }
  if (!isObject(input)) {
    collector.add('binding.schema_invalid', 'error', 'template_bindings must be an object.', '')
    return {
      valid: false,
      writable: false,
      diagnostics: collector.diagnostics,
      truncated: collector.truncated,
    }
  }
  const version = typeof input.contract_version === 'string' ? input.contract_version : undefined
  if (!version || !/^\d+\.\d+\.\d+$/u.test(version)) {
    collector.add(
      'binding.schema_invalid',
      'error',
      'contract_version must be semantic version text.',
      '/contract_version'
    )
  } else if (version !== TEMPLATE_BINDING_CONTRACT_VERSION) {
    const [major] = version.split('.').map(Number)
    collector.add(
      'binding.contract_version_unsupported',
      major === 1 ? 'warning' : 'error',
      major === 1
        ? 'This newer contract minor/patch is preserved in read-only mode.'
        : 'This contract major is unsupported and must remain read-only.',
      '/contract_version'
    )
    return {
      contract_version: version,
      valid:
        major === 1 && !collector.diagnostics.some(diagnostic => diagnostic.severity === 'error'),
      writable: false,
      diagnostics: collector.diagnostics,
      truncated: collector.truncated,
    }
  }
  unknownProperties(input, REGISTRY_PROPERTIES, '', collector)
  for (const required of ['contract_version', 'registry_id', 'bindings', 'targets'])
    requiredProperty(input, required, '', collector)
  validateId(input.registry_id, 'tbr', '/registry_id', collector)
  if (input.extensions !== undefined) validateExtensions(input.extensions, '/extensions', collector)
  if (!Array.isArray(input.bindings)) {
    collector.add('binding.schema_invalid', 'error', 'bindings must be an array.', '/bindings')
  }
  if (!Array.isArray(input.targets)) {
    collector.add('binding.schema_invalid', 'error', 'targets must be an array.', '/targets')
  }
  const bindings = Array.isArray(input.bindings) ? input.bindings : []
  const targets = Array.isArray(input.targets) ? input.targets : []
  if (bindings.length > TEMPLATE_BINDING_LIMITS.bindings)
    collector.add('binding.limit_exceeded', 'error', 'Too many binding definitions.', '/bindings')
  if (targets.length > TEMPLATE_BINDING_LIMITS.targets)
    collector.add('binding.limit_exceeded', 'error', 'Too many binding targets.', '/targets')

  const bindingIds = new Set<string>()
  const bindingKeys = new Set<string>()
  bindings.forEach((binding, index) => {
    const diagnosticStart = collector.diagnostics.length
    validateBinding(binding, index, collector)
    if (!isObject(binding)) return
    if (typeof binding.binding_id === 'string') {
      collector.diagnostics.slice(diagnosticStart).forEach(diagnostic => {
        diagnostic.binding_id ??= binding.binding_id as string
      })
    }
    if (typeof binding.binding_id === 'string') {
      if (bindingIds.has(binding.binding_id))
        collector.add(
          'binding.id_duplicate',
          'error',
          'binding_id must be unique.',
          `/bindings/${index}/binding_id`,
          { binding_id: binding.binding_id }
        )
      bindingIds.add(binding.binding_id)
    }
    if (typeof binding.key === 'string') {
      if (bindingKeys.has(binding.key))
        collector.add(
          'binding.key_duplicate',
          'error',
          'Binding key must be unique within the registry.',
          `/bindings/${index}/key`,
          { binding_id: typeof binding.binding_id === 'string' ? binding.binding_id : undefined }
        )
      bindingKeys.add(binding.key)
    }
  })

  const targetIds = new Set<string>()
  const targetLocators = new Set<string>()
  const targetCounts = new Map<string, number>()
  targets.forEach((target, index) => {
    const diagnosticStart = collector.diagnostics.length
    validateTarget(target, index, options.expectedSurface, collector)
    if (!isObject(target)) return
    collector.diagnostics.slice(diagnosticStart).forEach(diagnostic => {
      if (typeof target.target_id === 'string') diagnostic.target_id ??= target.target_id
      if (typeof target.binding_id === 'string') diagnostic.binding_id ??= target.binding_id
      if (target.surface === 'wordo' || target.surface === 'nexcel') {
        diagnostic.surface ??= target.surface
      }
    })
    if (typeof target.target_id === 'string') {
      if (targetIds.has(target.target_id))
        collector.add(
          'binding.id_duplicate',
          'error',
          'target_id must be unique.',
          `/targets/${index}/target_id`,
          { target_id: target.target_id }
        )
      targetIds.add(target.target_id)
    }
    const signature = locatorSignature(target)
    if (targetLocators.has(signature))
      collector.add(
        'binding.target_duplicate',
        'error',
        'Two targets resolve to the same surface locator.',
        `/targets/${index}/locator`,
        { target_id: typeof target.target_id === 'string' ? target.target_id : undefined }
      )
    targetLocators.add(signature)
    if (typeof target.binding_id === 'string') {
      if (!bindingIds.has(target.binding_id))
        collector.add(
          'binding.target_missing_binding',
          'error',
          'Target references a missing binding definition.',
          `/targets/${index}/binding_id`,
          {
            binding_id: target.binding_id,
            target_id: typeof target.target_id === 'string' ? target.target_id : undefined,
          }
        )
      const definition = bindings.find(
        candidate => isObject(candidate) && candidate.binding_id === target.binding_id
      )
      if (
        isObject(definition) &&
        CARDINALITIES.has(definition.cardinality as TemplateBindingCardinality) &&
        (target.surface === 'wordo' || target.surface === 'nexcel') &&
        isObject(target.locator) &&
        !cardinalitySupportsTarget(
          definition.cardinality as TemplateBindingCardinality,
          target as unknown as TemplateBindingTargetV1
        )
      ) {
        collector.add(
          'binding.target_cardinality_mismatch',
          'error',
          'Binding cardinality is incompatible with this target locator.',
          `/targets/${index}/locator`,
          {
            binding_id: target.binding_id,
            target_id: typeof target.target_id === 'string' ? target.target_id : undefined,
            surface: target.surface,
          }
        )
      }
      const count = (targetCounts.get(target.binding_id) ?? 0) + 1
      targetCounts.set(target.binding_id, count)
      if (count > TEMPLATE_BINDING_LIMITS.targetsPerBinding)
        collector.add(
          'binding.limit_exceeded',
          'error',
          'Binding has too many targets.',
          `/targets/${index}/binding_id`,
          { binding_id: target.binding_id }
        )
    }
    if (
      (target.surface === 'wordo' || target.surface === 'nexcel') &&
      typeof target.target_id === 'string' &&
      typeof target.binding_id === 'string' &&
      isObject(target.locator)
    ) {
      validateTargetLocator(
        target as unknown as TemplateBindingTargetV1,
        index,
        options.locatorIndex,
        collector
      )
    }
    collector.diagnostics.slice(diagnosticStart).forEach(diagnostic => {
      if (typeof target.target_id === 'string') diagnostic.target_id ??= target.target_id
      if (typeof target.binding_id === 'string') diagnostic.binding_id ??= target.binding_id
      if (target.surface === 'wordo' || target.surface === 'nexcel') {
        diagnostic.surface ??= target.surface
      }
    })
  })
  validateNexcelTargetOverlaps(targets, options.locatorIndex, collector)
  bindings.forEach((binding, index) => {
    if (
      isObject(binding) &&
      typeof binding.binding_id === 'string' &&
      !targetCounts.has(binding.binding_id)
    ) {
      collector.add(
        'binding.definition_unused',
        'warning',
        'Binding definition has no target placements.',
        `/bindings/${index}`,
        { binding_id: binding.binding_id }
      )
    }
  })
  const valid = !collector.diagnostics.some(diagnostic => diagnostic.severity === 'error')
  return {
    contract_version: version,
    valid,
    writable: valid && version === TEMPLATE_BINDING_CONTRACT_VERSION,
    diagnostics: collector.diagnostics,
    truncated: collector.truncated,
  }
}

export function createTemplateBindingId(
  prefix: 'tbr' | 'bnd' | 'tgt' | 'wbn' | 'tbl' | 'row' | 'fld'
): string {
  return `${prefix}_${createBrowserUuid()}`
}

export function createEmptyTemplateBindingRegistry(): TemplateBindingRegistryV1 {
  return {
    contract_version: TEMPLATE_BINDING_CONTRACT_VERSION,
    registry_id: createTemplateBindingId('tbr') as TemplateBindingRegistryV1['registry_id'],
    bindings: [],
    targets: [],
  }
}

export function cloneTemplateBindingRegistry(
  registry: TemplateBindingRegistryV1
): TemplateBindingRegistryV1 {
  return JSON.parse(JSON.stringify(registry)) as TemplateBindingRegistryV1
}

export function buildWordoBindingLocatorIndex(snapshot: unknown): TemplateBindingLocatorIndex {
  const sections = new Map<
    string,
    {
      blockIds: Set<string>
      nodeIds: Set<string>
      anchors: Map<
        string,
        {
          blockId: string
          edge: 'start' | 'end'
          order: number
          targetId?: string
          ambiguous?: boolean
        }
      >
    }
  >()
  if (!isObject(snapshot) || !Array.isArray(snapshot.sections)) return { wordo: { sections } }
  snapshot.sections.forEach(sectionValue => {
    if (!isObject(sectionValue) || typeof sectionValue.sectionId !== 'string') return
    const entry = {
      blockIds: new Set<string>(),
      nodeIds: new Set<string>(),
      anchors: new Map<
        string,
        {
          blockId: string
          edge: 'start' | 'end'
          order: number
          targetId?: string
          ambiguous?: boolean
        }
      >(),
    }
    let documentOrder = 0
    const walk = (nodeValue: unknown, currentBlockId = ''): void => {
      if (!isObject(nodeValue)) return
      const attrs = isObject(nodeValue.attrs) ? nodeValue.attrs : {}
      const nodeType = typeof nodeValue.type === 'string' ? nodeValue.type : ''
      let blockId = currentBlockId
      if (
        ['paragraph', 'heading', 'code_block'].includes(nodeType) &&
        typeof attrs.id === 'string' &&
        attrs.id.length > 0
      ) {
        blockId = attrs.id
        entry.blockIds.add(attrs.id)
      }
      if (
        (nodeType === 'template_binding_inline' || nodeType === 'template_binding_block') &&
        typeof attrs.id === 'string'
      )
        entry.nodeIds.add(attrs.id)
      if (
        nodeType === 'template_binding_anchor' &&
        typeof attrs.id === 'string' &&
        (attrs.edge === 'start' || attrs.edge === 'end')
      ) {
        entry.nodeIds.add(attrs.id)
        const previous = entry.anchors.get(attrs.id)
        entry.anchors.set(attrs.id, {
          blockId,
          edge: attrs.edge,
          order: documentOrder,
          ...(typeof attrs.targetId === 'string' ? { targetId: attrs.targetId } : {}),
          ...(previous ? { ambiguous: true } : {}),
        })
      }
      documentOrder += 1
      if (Array.isArray(nodeValue.content)) nodeValue.content.forEach(child => walk(child, blockId))
    }
    walk(sectionValue.pmDocJson)
    sections.set(sectionValue.sectionId, entry)
  })
  return { wordo: { sections } }
}

export function buildNexcelBindingLocatorIndex(value: unknown): TemplateBindingLocatorIndex {
  const tables = new Map<string, { tableId: string; rowIds: Set<string>; fieldIds: Set<string> }>()
  const candidates = isObject(value) && isObject(value.workbook) && Array.isArray(value.workbook.worksheets)
    ? value.workbook.worksheets.map(worksheet => isObject(worksheet) ? worksheet.table : undefined)
    : isObject(value) && Array.isArray(value.worksheets)
      ? value.worksheets.map(worksheet => isObject(worksheet) ? worksheet.table : undefined)
      : [value]
  candidates.forEach(table => {
    if (!isObject(table) || typeof table.stable_id !== 'string') return
    const rowIds = new Set<string>()
    const fieldIds = new Set<string>()
    if (Array.isArray(table.rows)) table.rows.forEach(row => {
      if (isObject(row) && typeof row.stable_id === 'string') rowIds.add(row.stable_id)
    })
    if (Array.isArray(table.fields)) table.fields.forEach(field => {
      if (isObject(field) && typeof field.stable_id === 'string') fieldIds.add(field.stable_id)
    })
    tables.set(table.stable_id, { tableId: table.stable_id, rowIds, fieldIds })
  })
  const first = tables.values().next().value ?? { tableId: '', rowIds: new Set<string>(), fieldIds: new Set<string>() }
  return { nexcel: { ...first, tables } }
}

export function formatTemplateBindingValue(
  value: JsonData,
  definition: Pick<TemplateBindingDefinitionV1, 'value_type' | 'cardinality' | 'formatting'>,
  targetFormatting?: TemplateBindingFormattingV1
): string {
  const formatting = { ...(definition.formatting ?? {}), ...(targetFormatting ?? {}) }
  let output: string
  if (definition.cardinality === 'list' && Array.isArray(value)) {
    output = value.map(item => String(item ?? '')).join(', ')
  } else if (
    (definition.cardinality === 'table' || definition.cardinality === 'repeating') &&
    Array.isArray(value)
  ) {
    output = value
      .map(row => {
        if (!isObject(row) || !isObject(row.fields)) return ''
        return Object.values(row.fields)
          .map(item => String(item ?? ''))
          .join(' · ')
      })
      .filter(Boolean)
      .join('\n')
  } else if (definition.value_type === 'boolean') {
    output = value === true ? 'True' : 'False'
  } else if (definition.value_type === 'number' && typeof value === 'number') {
    const locale = formatting.locale || undefined
    const options: Intl.NumberFormatOptions = {
      style: formatting.number_style ?? 'decimal',
      ...(formatting.currency ? { currency: formatting.currency } : {}),
      ...(formatting.precision !== undefined
        ? {
            minimumFractionDigits: formatting.precision,
            maximumFractionDigits: formatting.precision,
          }
        : {}),
    }
    try {
      output = new Intl.NumberFormat(locale, options).format(value)
    } catch {
      output = String(value)
    }
  } else if (
    definition.value_type === 'date' &&
    typeof value === 'string' &&
    formatting.date_style &&
    formatting.date_style !== 'iso'
  ) {
    try {
      const [year, month, day] = value.split('-').map(Number)
      output = new Intl.DateTimeFormat(formatting.locale || undefined, {
        dateStyle: formatting.date_style,
      }).format(new Date(Date.UTC(year, month - 1, day)))
    } catch {
      output = value
    }
  } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    output = String(value)
  } else {
    output = JSON.stringify(value)
  }
  return `${formatting.prefix ?? ''}${output}${formatting.suffix ?? ''}`
}

export function getTemplateBindingDisplay(
  definition: TemplateBindingDefinitionV1,
  target?: TemplateBindingTargetV1
): { text: string; isPlaceholder: boolean; status: 'empty' | 'filled' | 'defaulted' } {
  if (definition.value_state.status === 'filled' || definition.value_state.status === 'defaulted') {
    return {
      text: formatTemplateBindingValue(
        definition.value_state.value,
        definition,
        target?.formatting
      ),
      isPlaceholder: false,
      status: definition.value_state.status,
    }
  }
  const fallback = definition.fallback_value
  return {
    text:
      fallback === undefined
        ? `[${definition.label}]`
        : formatTemplateBindingValue(fallback, definition, target?.formatting),
    isPlaceholder: true,
    status: 'empty',
  }
}

export function getTemplateBindingEffectiveStatus(
  definition: TemplateBindingDefinitionV1,
  report: TemplateBindingValidationReport
): TemplateBindingEffectiveStatus {
  const related = report.diagnostics.filter(
    diagnostic => diagnostic.binding_id === definition.binding_id
  )
  if (related.some(diagnostic => diagnostic.code === 'binding.target_orphaned')) return 'orphaned'
  if (related.some(diagnostic => diagnostic.code === 'binding.value_type_unsupported'))
    return 'unsupported'
  if (related.some(diagnostic => diagnostic.severity === 'error')) return 'invalid'
  return definition.value_state.status
}

export function serializeTemplateBindingContext(
  registry: TemplateBindingRegistryV1,
  report = validateTemplateBindingRegistry(registry)
): TemplateBindingContextEntry[] {
  return registry.bindings.map(definition => {
    const targetIds = registry.targets
      .filter(target => target.binding_id === definition.binding_id)
      .map(target => target.target_id)
    const diagnosticCodes = [
      ...new Set(
        report.diagnostics
          .filter(
            diagnostic =>
              diagnostic.binding_id === definition.binding_id ||
              (diagnostic.target_id !== undefined &&
                targetIds.some(targetId => targetId === diagnostic.target_id))
          )
          .map(diagnostic => diagnostic.code)
      ),
    ]
    const state = definition.value_state
    return {
      binding_id: definition.binding_id,
      key: definition.key,
      label: definition.label,
      value_type: definition.value_type,
      cardinality: definition.cardinality,
      required: definition.required,
      status: getTemplateBindingEffectiveStatus(definition, report),
      ...(state.status === 'empty' ? {} : { value: state.value }),
      ...(definition.fallback_value === undefined
        ? {}
        : { fallback_value: definition.fallback_value }),
      is_placeholder: state.status === 'empty',
      target_ids: targetIds,
      diagnostic_codes: diagnosticCodes,
    }
  })
}

export function makeBindingValueState(
  status: 'filled' | 'defaulted',
  value: JsonData,
  updatedBy: string,
  updatedAt = new Date().toISOString()
): BindingValueStateV1 {
  return { status, value, updated_at: updatedAt, updated_by: updatedBy }
}

export function cardinalitySupportsTarget(
  cardinality: TemplateBindingCardinality,
  target: TemplateBindingTargetV1
): boolean {
  if (target.surface === 'wordo') {
    if (target.locator.kind === 'block_node')
      return cardinality === 'table' || cardinality === 'repeating'
    return cardinality === 'scalar' || cardinality === 'list'
  }
  if (target.locator.kind === 'table') return cardinality === 'table' || cardinality === 'repeating'
  return true
}
