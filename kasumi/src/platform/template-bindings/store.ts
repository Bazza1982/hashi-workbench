import { create } from 'zustand'
import {
  cloneTemplateBindingRegistry,
  createEmptyTemplateBindingRegistry,
  createTemplateBindingId,
  makeBindingValueState,
  validateTemplateBindingRegistry,
} from './validator'
import type {
  BindingId,
  BindingTargetId,
  JsonData,
  TemplateBindingDefinitionV1,
  TemplateBindingLocatorIndex,
  TemplateBindingRegistryV1,
  TemplateBindingSurface,
  TemplateBindingTargetV1,
  TemplateBindingValidationReport,
} from './types'

const ABSENT_REPORT: TemplateBindingValidationReport = Object.freeze({
  valid: true,
  writable: true,
  diagnostics: [],
  truncated: false,
})

const RUNTIME_VALUE_TYPES = new Set([
  'text',
  'number',
  'date',
  'boolean',
  'email',
  'choice',
  'record',
])

function assertRuntimeValueTypeSupported(binding: TemplateBindingDefinitionV1): void {
  if (RUNTIME_VALUE_TYPES.has(binding.value_type)) return
  throw new TemplateBindingMutationError(
    'binding.value_type_unsupported',
    `Binding ${binding.binding_id} uses a value type this runtime preserves but cannot populate.`
  )
}

export class TemplateBindingMutationError extends Error {
  readonly code: string
  readonly report?: TemplateBindingValidationReport

  constructor(code: string, message: string, report?: TemplateBindingValidationReport) {
    super(message)
    this.name = 'TemplateBindingMutationError'
    this.code = code
    this.report = report
  }
}

interface TemplateBindingStoreState {
  sourcePresent: boolean
  registry: TemplateBindingRegistryV1 | null
  preservedRegistry: unknown
  expectedSurface?: TemplateBindingSurface
  locatorIndex?: TemplateBindingLocatorIndex
  report: TemplateBindingValidationReport
  undoStack: TemplateBindingRegistryV1[]
  redoStack: TemplateBindingRegistryV1[]

  load: (
    input: unknown,
    options?: {
      expectedSurface?: TemplateBindingSurface
      locatorIndex?: TemplateBindingLocatorIndex
    }
  ) => TemplateBindingValidationReport
  reset: () => void
  setLocatorIndex: (locatorIndex?: TemplateBindingLocatorIndex) => TemplateBindingValidationReport
  validate: () => TemplateBindingValidationReport
  exportRegistry: () => unknown | undefined
  createDefinition: (
    definition: Omit<TemplateBindingDefinitionV1, 'binding_id' | 'value_state'> &
      Partial<Pick<TemplateBindingDefinitionV1, 'binding_id' | 'value_state'>>
  ) => TemplateBindingDefinitionV1
  updateDefinition: (
    bindingId: string,
    patch: Partial<Omit<TemplateBindingDefinitionV1, 'binding_id'>>
  ) => void
  removeDefinition: (bindingId: string, options?: { removeTargets?: boolean }) => void
  insertTarget: (
    target: Omit<TemplateBindingTargetV1, 'target_id'> &
      Partial<Pick<TemplateBindingTargetV1, 'target_id'>>
  ) => TemplateBindingTargetV1
  removeTarget: (targetId: string) => void
  fill: (values: Record<string, JsonData>, updatedBy: string, updatedAt?: string) => void
  applyDefaults: (bindingIds: string[] | undefined, updatedBy: string, updatedAt?: string) => void
  clear: (bindingIds?: string[]) => void
  undo: () => boolean
  redo: () => boolean
}

function isRegistryV1(value: unknown): value is TemplateBindingRegistryV1 {
  return Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value as { contract_version?: unknown }).contract_version === '1.0.0'
  )
}

function committed(
  state: TemplateBindingStoreState,
  next: TemplateBindingRegistryV1,
  { skipLocatorValidation = false }: { skipLocatorValidation?: boolean } = {}
): Partial<TemplateBindingStoreState> {
  const report = validateTemplateBindingRegistry(next, {
    expectedSurface: state.expectedSurface,
    locatorIndex: skipLocatorValidation ? undefined : state.locatorIndex,
  })
  if (!report.writable) {
    throw new TemplateBindingMutationError(
      'binding.mutation_invalid',
      'Template binding mutation failed validation.',
      report
    )
  }
  return {
    sourcePresent: true,
    registry: next,
    preservedRegistry: next,
    report,
    undoStack: [
      ...state.undoStack.slice(-49),
      ...(state.registry ? [cloneTemplateBindingRegistry(state.registry)] : []),
    ],
    redoStack: [],
  }
}

function editableRegistry(state: TemplateBindingStoreState): TemplateBindingRegistryV1 {
  if (!state.sourcePresent) return createEmptyTemplateBindingRegistry()
  if (!state.registry || !state.report.writable) {
    throw new TemplateBindingMutationError(
      'binding.contract_read_only',
      'The loaded template binding contract is invalid or unsupported and is read-only.',
      state.report
    )
  }
  return cloneTemplateBindingRegistry(state.registry)
}

export const useTemplateBindingStore = create<TemplateBindingStoreState>((set, get) => ({
  sourcePresent: false,
  registry: null,
  preservedRegistry: undefined,
  report: ABSENT_REPORT,
  undoStack: [],
  redoStack: [],

  load: (input, options = {}) => {
    if (input === undefined) {
      set({
        sourcePresent: false,
        registry: null,
        preservedRegistry: undefined,
        expectedSurface: options.expectedSurface,
        locatorIndex: options.locatorIndex,
        report: ABSENT_REPORT,
        undoStack: [],
        redoStack: [],
      })
      return ABSENT_REPORT
    }
    const report = validateTemplateBindingRegistry(input, options)
    const registry = isRegistryV1(input) ? cloneTemplateBindingRegistry(input) : null
    set({
      sourcePresent: true,
      registry,
      preservedRegistry: input,
      expectedSurface: options.expectedSurface,
      locatorIndex: options.locatorIndex,
      report,
      undoStack: [],
      redoStack: [],
    })
    return report
  },

  reset: () =>
    set({
      sourcePresent: false,
      registry: null,
      preservedRegistry: undefined,
      expectedSurface: undefined,
      locatorIndex: undefined,
      report: ABSENT_REPORT,
      undoStack: [],
      redoStack: [],
    }),

  setLocatorIndex: locatorIndex => {
    const state = get()
    if (!state.sourcePresent) {
      set({ locatorIndex, report: ABSENT_REPORT })
      return ABSENT_REPORT
    }
    const report = validateTemplateBindingRegistry(state.preservedRegistry, {
      expectedSurface: state.expectedSurface,
      locatorIndex,
    })
    set({ locatorIndex, report })
    return report
  },

  validate: () => {
    const state = get()
    if (!state.sourcePresent) return ABSENT_REPORT
    const report = validateTemplateBindingRegistry(state.preservedRegistry, {
      expectedSurface: state.expectedSurface,
      locatorIndex: state.locatorIndex,
    })
    set({ report })
    return report
  },

  exportRegistry: () => {
    const state = get()
    if (!state.sourcePresent) return undefined
    return state.registry ? cloneTemplateBindingRegistry(state.registry) : state.preservedRegistry
  },

  createDefinition: definition => {
    const state = get()
    const registry = editableRegistry(state)
    const created: TemplateBindingDefinitionV1 = {
      ...definition,
      binding_id: (definition.binding_id ?? createTemplateBindingId('bnd')) as BindingId,
      value_state: definition.value_state ?? { status: 'empty' },
    }
    registry.bindings.push(created)
    set(committed(state, registry))
    return created
  },

  updateDefinition: (bindingId, patch) => {
    const state = get()
    const registry = editableRegistry(state)
    const index = registry.bindings.findIndex(binding => binding.binding_id === bindingId)
    if (index < 0)
      throw new TemplateBindingMutationError('binding.not_found', `Binding not found: ${bindingId}`)
    const updated = {
      ...registry.bindings[index],
      ...patch,
      binding_id: registry.bindings[index].binding_id,
    }
    Object.entries(patch).forEach(([key, value]) => {
      if (value === undefined) delete (updated as unknown as Record<string, unknown>)[key]
    })
    registry.bindings[index] = updated
    set(committed(state, registry))
  },

  removeDefinition: (bindingId, options = {}) => {
    const state = get()
    const registry = editableRegistry(state)
    const targetCount = registry.targets.filter(target => target.binding_id === bindingId).length
    if (targetCount > 0 && !options.removeTargets) {
      throw new TemplateBindingMutationError(
        'binding.targets_exist',
        `Binding ${bindingId} still has ${targetCount} target placement(s).`
      )
    }
    registry.bindings = registry.bindings.filter(binding => binding.binding_id !== bindingId)
    if (options.removeTargets)
      registry.targets = registry.targets.filter(target => target.binding_id !== bindingId)
    set(committed(state, registry))
  },

  insertTarget: target => {
    const state = get()
    const registry = editableRegistry(state)
    const created = {
      ...target,
      target_id: (target.target_id ?? createTemplateBindingId('tgt')) as BindingTargetId,
    } as TemplateBindingTargetV1
    registry.targets.push(created)
    set(committed(state, registry, { skipLocatorValidation: true }))
    return created
  },

  removeTarget: targetId => {
    const state = get()
    const registry = editableRegistry(state)
    if (!registry.targets.some(target => target.target_id === targetId)) {
      throw new TemplateBindingMutationError(
        'binding.target_not_found',
        `Binding target not found: ${targetId}`
      )
    }
    registry.targets = registry.targets.filter(target => target.target_id !== targetId)
    set(committed(state, registry))
  },

  fill: (values, updatedBy, updatedAt = new Date().toISOString()) => {
    const state = get()
    const registry = editableRegistry(state)
    const requested = new Set(Object.keys(values))
    registry.bindings = registry.bindings.map(binding => {
      if (!requested.has(binding.binding_id)) return binding
      requested.delete(binding.binding_id)
      assertRuntimeValueTypeSupported(binding)
      return {
        ...binding,
        value_state: makeBindingValueState(
          'filled',
          values[binding.binding_id],
          updatedBy,
          updatedAt
        ),
      }
    })
    if (requested.size > 0) {
      throw new TemplateBindingMutationError(
        'binding.not_found',
        `Unknown binding IDs: ${[...requested].join(', ')}`
      )
    }
    set(committed(state, registry))
  },

  applyDefaults: (bindingIds, updatedBy, updatedAt = new Date().toISOString()) => {
    const state = get()
    const registry = editableRegistry(state)
    const selected = bindingIds ? new Set(bindingIds) : null
    const found = new Set<string>()
    registry.bindings = registry.bindings.map(binding => {
      if (selected && !selected.has(binding.binding_id)) return binding
      found.add(binding.binding_id)
      assertRuntimeValueTypeSupported(binding)
      if (binding.default_value === undefined) {
        throw new TemplateBindingMutationError(
          'binding.default_missing',
          `Binding ${binding.binding_id} has no default_value.`
        )
      }
      return {
        ...binding,
        value_state: makeBindingValueState(
          'defaulted',
          binding.default_value,
          updatedBy,
          updatedAt
        ),
      }
    })
    if (selected) {
      const missing = [...selected].filter(bindingId => !found.has(bindingId))
      if (missing.length)
        throw new TemplateBindingMutationError(
          'binding.not_found',
          `Unknown binding IDs: ${missing.join(', ')}`
        )
    }
    set(committed(state, registry))
  },

  clear: bindingIds => {
    const state = get()
    const registry = editableRegistry(state)
    const selected = bindingIds ? new Set(bindingIds) : null
    const found = new Set<string>()
    registry.bindings = registry.bindings.map(binding => {
      if (selected && !selected.has(binding.binding_id)) return binding
      found.add(binding.binding_id)
      return { ...binding, value_state: { status: 'empty' } }
    })
    if (selected) {
      const missing = [...selected].filter(bindingId => !found.has(bindingId))
      if (missing.length)
        throw new TemplateBindingMutationError(
          'binding.not_found',
          `Unknown binding IDs: ${missing.join(', ')}`
        )
    }
    set(committed(state, registry))
  },

  undo: () => {
    const state = get()
    const previous = state.undoStack[state.undoStack.length - 1]
    if (!previous || !state.registry) return false
    const report = validateTemplateBindingRegistry(previous, {
      expectedSurface: state.expectedSurface,
      locatorIndex: state.locatorIndex,
    })
    set({
      sourcePresent: true,
      registry: cloneTemplateBindingRegistry(previous),
      preservedRegistry: previous,
      report,
      undoStack: state.undoStack.slice(0, -1),
      redoStack: [...state.redoStack.slice(-49), cloneTemplateBindingRegistry(state.registry)],
    })
    return true
  },

  redo: () => {
    const state = get()
    const next = state.redoStack[state.redoStack.length - 1]
    if (!next || !state.registry) return false
    const report = validateTemplateBindingRegistry(next, {
      expectedSurface: state.expectedSurface,
      locatorIndex: state.locatorIndex,
    })
    set({
      sourcePresent: true,
      registry: cloneTemplateBindingRegistry(next),
      preservedRegistry: next,
      report,
      undoStack: [...state.undoStack.slice(-49), cloneTemplateBindingRegistry(state.registry)],
      redoStack: state.redoStack.slice(0, -1),
    })
    return true
  },
}))
