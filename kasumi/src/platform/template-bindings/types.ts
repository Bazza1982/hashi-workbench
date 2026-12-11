export const TEMPLATE_BINDING_CONTRACT_VERSION = '1.0.0' as const

export const TEMPLATE_BINDING_LIMITS = Object.freeze({
  registryBytes: 8 * 1024 * 1024,
  bindings: 2_000,
  targets: 10_000,
  targetsPerBinding: 1_000,
  keyCharacters: 128,
  labelCharacters: 200,
  descriptionCharacters: 2_000,
  scalarTextCharacters: 256 * 1024,
  listItems: 10_000,
  structuredRows: 10_000,
  structuredCells: 100_000,
  extensionDepth: 8,
  diagnostics: 200,
})

export type JsonPrimitive = string | number | boolean | null
export type JsonData = JsonPrimitive | JsonData[] | { [key: string]: JsonData }

export type RegistryId = `tbr_${string}`
export type BindingId = `bnd_${string}`
export type BindingTargetId = `tgt_${string}`
export type WordoBindingNodeId = `wbn_${string}`
export type NexcelTableStableId = `tbl_${string}`
export type NexcelRowStableId = `row_${string}`
export type NexcelFieldStableId = `fld_${string}`

export type TemplateBindingCoreValueType =
  'text' | 'number' | 'date' | 'boolean' | 'email' | 'choice' | 'record'

export type TemplateBindingValueType = TemplateBindingCoreValueType | `x-${string}.${string}`

export type TemplateBindingCardinality = 'scalar' | 'list' | 'table' | 'repeating'
export type TemplateBindingSurface = 'wordo' | 'nexcel'
export type TemplateBindingEffectiveStatus =
  'empty' | 'filled' | 'defaulted' | 'invalid' | 'orphaned' | 'unsupported'

export interface TemplateBindingChoiceV1 {
  value: string
  label: string
}

export interface TemplateBindingRecordFieldV1 {
  key: string
  label: string
  value_type: TemplateBindingValueType
  required: boolean
  constraints?: TemplateBindingConstraintsV1
}

export interface TemplateBindingConstraintsV1 {
  min_length?: number
  max_length?: number
  minimum?: number
  maximum?: number
  min_items?: number
  max_items?: number
  min_rows?: number
  max_rows?: number
  choices?: TemplateBindingChoiceV1[]
  fields?: TemplateBindingRecordFieldV1[]
}

export interface TemplateBindingFormattingV1 {
  locale?: string
  date_style?: 'iso' | 'short' | 'medium' | 'long'
  number_style?: 'decimal' | 'currency' | 'percent'
  currency?: string
  precision?: number
  prefix?: string
  suffix?: string
}

export interface TemplateBindingSourceRefV1 {
  provider: string
  object_id?: string
  field_id?: string
  path?: string
}

export type EmptyBindingValueStateV1 = { status: 'empty' }
export type PopulatedBindingValueStateV1 = {
  status: 'filled' | 'defaulted'
  value: JsonData
  updated_at: string
  updated_by: string
}
export type BindingValueStateV1 = EmptyBindingValueStateV1 | PopulatedBindingValueStateV1

export interface TemplateBindingDefinitionV1 {
  binding_id: BindingId
  key: string
  label: string
  description?: string
  value_type: TemplateBindingValueType
  cardinality: TemplateBindingCardinality
  required: boolean
  default_value?: JsonData
  fallback_value?: JsonData
  formatting?: TemplateBindingFormattingV1
  constraints?: TemplateBindingConstraintsV1
  source_ref?: TemplateBindingSourceRefV1
  value_state: BindingValueStateV1
  extensions?: Record<string, JsonData>
}

export type WordoBindingLocatorV1 =
  | {
      kind: 'inline_node' | 'block_node'
      section_id: string
      node_id: WordoBindingNodeId
    }
  | {
      kind: 'range'
      section_id: string
      block_id: string
      start_anchor_id: WordoBindingNodeId
      end_anchor_id: WordoBindingNodeId
    }

export type NexcelBindingLocatorV1 =
  | {
      kind: 'cell'
      table_id: NexcelTableStableId
      row_id: NexcelRowStableId
      field_id: NexcelFieldStableId
    }
  | {
      kind: 'field'
      table_id: NexcelTableStableId
      field_id: NexcelFieldStableId
      row_ids?: NexcelRowStableId[]
    }
  | {
      kind: 'range'
      table_id: NexcelTableStableId
      row_ids: NexcelRowStableId[]
      field_ids: NexcelFieldStableId[]
    }
  | {
      kind: 'table'
      table_id: NexcelTableStableId
    }

export type WordoTemplateBindingTargetV1 = {
  target_id: BindingTargetId
  binding_id: BindingId
  surface: 'wordo'
  locator: WordoBindingLocatorV1
  formatting?: TemplateBindingFormattingV1
  extensions?: Record<string, JsonData>
}

export type NexcelTemplateBindingTargetV1 = {
  target_id: BindingTargetId
  binding_id: BindingId
  surface: 'nexcel'
  locator: NexcelBindingLocatorV1
  formatting?: TemplateBindingFormattingV1
  extensions?: Record<string, JsonData>
}

export type TemplateBindingTargetV1 = WordoTemplateBindingTargetV1 | NexcelTemplateBindingTargetV1

export interface TemplateBindingRegistryV1 {
  contract_version: typeof TEMPLATE_BINDING_CONTRACT_VERSION
  registry_id: RegistryId
  bindings: TemplateBindingDefinitionV1[]
  targets: TemplateBindingTargetV1[]
  extensions?: Record<string, JsonData>
}

export type TemplateBindingDiagnosticSeverity = 'error' | 'warning'

export interface TemplateBindingDiagnostic {
  code: string
  severity: TemplateBindingDiagnosticSeverity
  message: string
  json_pointer?: string
  binding_id?: string
  target_id?: string
  surface?: TemplateBindingSurface
}

export interface TemplateBindingValidationReport {
  contract_version?: string
  valid: boolean
  writable: boolean
  diagnostics: TemplateBindingDiagnostic[]
  truncated: boolean
}

export interface TemplateBindingLocatorIndex {
  wordo?: {
    sections: Map<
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
    >
  }
  nexcel?: {
    tableId: string
    rowIds: Set<string>
    fieldIds: Set<string>
    tables?: Map<
      string,
      {
        tableId: string
        rowIds: Set<string>
        fieldIds: Set<string>
      }
    >
  }
}

export interface TemplateBindingContextEntry {
  binding_id: string
  key: string
  label: string
  value_type: string
  cardinality: TemplateBindingCardinality
  required: boolean
  status: TemplateBindingEffectiveStatus
  value?: JsonData
  fallback_value?: JsonData
  is_placeholder: boolean
  target_ids: string[]
  diagnostic_codes: string[]
}
