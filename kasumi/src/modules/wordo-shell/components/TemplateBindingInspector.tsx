import React, { useEffect, useMemo, useState } from 'react'
import { templateBindingText } from '../../../platform/i18n/templateBindingText'
import {
  TemplateBindingMutationError,
  useTemplateBindingStore,
} from '../../../platform/template-bindings/store'
import type {
  JsonData,
  TemplateBindingCardinality,
  TemplateBindingConstraintsV1,
  TemplateBindingDefinitionV1,
  TemplateBindingFormattingV1,
  TemplateBindingSourceRefV1,
  TemplateBindingValueType,
} from '../../../platform/template-bindings/types'
import { getTemplateBindingEffectiveStatus } from '../../../platform/template-bindings/validator'
import { useWordoAccessStore } from '../stores/useWordoAccessStore'

type CreateTemplateBindingInput = Omit<TemplateBindingDefinitionV1, 'binding_id' | 'value_state'> &
  Partial<Pick<TemplateBindingDefinitionV1, 'binding_id' | 'value_state'>>

interface TemplateBindingInspectorProps {
  selectedBindingId: string | null
  selectedTargetId: string | null
  onSelect: (bindingId: string, targetId?: string | null) => void
  onCreate: (definition: CreateTemplateBindingInput) => void | Promise<void>
  onUpdate?: (
    bindingId: string,
    patch: Partial<Omit<TemplateBindingDefinitionV1, 'binding_id'>>
  ) => void | Promise<void>
  onFill?: (values: Record<string, JsonData>) => void | Promise<void>
  onClear?: (bindingIds: string[]) => void | Promise<void>
  onApplyDefaults?: (bindingIds: string[]) => void | Promise<void>
  onInsertTarget: (bindingId: string) => void | Promise<void>
  onRemoveTarget: (targetId: string) => boolean | void | Promise<boolean | void>
  canModifyTemplate?: boolean
  canFillBindings?: boolean
  onClose: () => void
}

const FIELD_STYLE: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  border: '1px solid #cbd5e1',
  borderRadius: 5,
  padding: '6px 8px',
  font: 'inherit',
  color: '#0f172a',
  background: '#fff',
}

const LABEL_STYLE: React.CSSProperties = {
  display: 'grid',
  gap: 4,
  fontSize: 11,
  fontWeight: 600,
  color: '#475569',
}

function keyFromLabel(label: string): string {
  const normalized = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
    .replace(/^[^a-z]+/u, '')
  return normalized || 'template.value'
}

function editorText(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value, null, 2)
}

function parseValue(
  raw: string,
  valueType: TemplateBindingValueType,
  cardinality: TemplateBindingCardinality
): JsonData {
  if (cardinality !== 'scalar' || valueType === 'record') {
    const parsed = JSON.parse(raw)
    if (parsed === undefined) throw new Error('Value must be valid JSON data.')
    return parsed as JsonData
  }
  if (valueType === 'number') {
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) throw new Error('Number must be finite.')
    return parsed
  }
  if (valueType === 'boolean') {
    if (raw === 'true') return true
    if (raw === 'false') return false
    throw new Error('Boolean value must be true or false.')
  }
  return raw
}

function parseOptionalObject<T>(raw: string, label: string): T | undefined {
  if (!raw.trim()) return undefined
  const parsed = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`)
  }
  return parsed as T
}

function statusColour(status: string): string {
  if (status === 'filled') return '#15803d'
  if (status === 'defaulted') return '#6d28d9'
  if (status === 'empty') return '#64748b'
  return '#b91c1c'
}

function statusText(status: string, text: ReturnType<typeof templateBindingText>): string {
  if (status === 'empty') return text.empty
  if (status === 'filled') return text.filled
  if (status === 'defaulted') return text.defaulted
  if (status === 'orphaned') return text.orphaned
  if (status === 'unsupported') return text.unsupported
  return text.invalid
}

export const TemplateBindingInspector: React.FC<TemplateBindingInspectorProps> = ({
  selectedBindingId,
  selectedTargetId,
  onSelect,
  onCreate,
  onInsertTarget,
  onRemoveTarget,
  onClose,
  onUpdate,
  onFill,
  onClear,
  onApplyDefaults,
  canModifyTemplate,
  canFillBindings,
}) => {
  const text = templateBindingText()
  const registry = useTemplateBindingStore(state => state.registry)
  const report = useTemplateBindingStore(state => state.report)
  const sourcePresent = useTemplateBindingStore(state => state.sourcePresent)
  const updateDefinition = useTemplateBindingStore(state => state.updateDefinition)
  const fill = useTemplateBindingStore(state => state.fill)
  const clear = useTemplateBindingStore(state => state.clear)
  const applyDefaults = useTemplateBindingStore(state => state.applyDefaults)
  const access = useWordoAccessStore()
  const canModify = canModifyTemplate ?? access.canModifyTemplate
  const canFill = canFillBindings ?? access.canFillBindings
  const [newMode, setNewMode] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selected =
    registry?.bindings.find(binding => binding.binding_id === selectedBindingId) ?? null
  const targets = useMemo(
    () =>
      selected
        ? (registry?.targets.filter(target => target.binding_id === selected.binding_id) ?? [])
        : [],
    [registry?.targets, selected]
  )
  const relatedDiagnostics = useMemo(
    () =>
      report.diagnostics.filter(
        diagnostic =>
          diagnostic.binding_id === selectedBindingId ||
          (diagnostic.target_id !== undefined &&
            targets.some(target => target.target_id === diagnostic.target_id))
      ),
    [report.diagnostics, selectedBindingId, targets]
  )
  const contractReadOnly = sourcePresent && !report.writable

  const [label, setLabel] = useState('')
  const [key, setKey] = useState('')
  const [description, setDescription] = useState('')
  const [valueType, setValueType] = useState<TemplateBindingValueType>('text')
  const [cardinality, setCardinality] = useState<TemplateBindingCardinality>('scalar')
  const [required, setRequired] = useState(false)
  const [fallback, setFallback] = useState('')
  const [defaultValue, setDefaultValue] = useState('')
  const [formatting, setFormatting] = useState('')
  const [constraints, setConstraints] = useState('')
  const [sourceReference, setSourceReference] = useState('')
  const [currentValue, setCurrentValue] = useState('')

  useEffect(() => {
    if (!selected) return
    // The selected binding is the form's external record; switching records must
    // replace the local draft atomically rather than preserve another record's edits.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNewMode(false)
    setLabel(selected.label)
    setKey(selected.key)
    setDescription(selected.description ?? '')
    setValueType(selected.value_type)
    setCardinality(selected.cardinality)
    setRequired(selected.required)
    setFallback(editorText(selected.fallback_value))
    setDefaultValue(editorText(selected.default_value))
    setFormatting(editorText(selected.formatting))
    setConstraints(editorText(selected.constraints))
    setSourceReference(editorText(selected.source_ref))
    setCurrentValue(
      selected.value_state.status === 'empty' ? '' : editorText(selected.value_state.value)
    )
    setError(null)
  }, [selected])

  const beginNew = () => {
    setNewMode(true)
    setLabel('')
    setKey('')
    setDescription('')
    setValueType('text')
    setCardinality('scalar')
    setRequired(false)
    setFallback('')
    setDefaultValue('')
    setFormatting('')
    setConstraints('')
    setSourceReference('')
    setCurrentValue('')
    setError(null)
  }

  const run = async (action: () => void | Promise<void>) => {
    try {
      setError(null)
      await action()
    } catch (caught) {
      setError(
        caught instanceof TemplateBindingMutationError
          ? `${caught.code}: ${caught.message}`
          : caught instanceof Error
            ? caught.message
            : String(caught)
      )
    }
  }

  const save = () =>
    run(async () => {
      const normalizedLabel = label.trim()
      const normalizedKey = key.trim() || keyFromLabel(normalizedLabel)
      const parsedFallback =
        fallback === '' ? undefined : parseValue(fallback, valueType, cardinality)
      const parsedDefault =
        defaultValue === '' ? undefined : parseValue(defaultValue, valueType, cardinality)
      const parsedFormatting = parseOptionalObject<TemplateBindingFormattingV1>(
        formatting,
        text.formattingJson
      )
      const parsedConstraints = parseOptionalObject<TemplateBindingConstraintsV1>(
        constraints,
        text.constraintsJson
      )
      const parsedSourceReference = parseOptionalObject<TemplateBindingSourceRefV1>(
        sourceReference,
        text.sourceReferenceJson
      )
      const optionalFields = {
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(parsedFallback === undefined ? {} : { fallback_value: parsedFallback }),
        ...(parsedDefault === undefined ? {} : { default_value: parsedDefault }),
        ...(parsedFormatting === undefined ? {} : { formatting: parsedFormatting }),
        ...(parsedConstraints === undefined ? {} : { constraints: parsedConstraints }),
        ...(parsedSourceReference === undefined ? {} : { source_ref: parsedSourceReference }),
      }
      if (newMode) {
        await onCreate({
          key: normalizedKey,
          label: normalizedLabel,
          value_type: valueType,
          cardinality,
          required,
          ...optionalFields,
        })
        setNewMode(false)
        return
      }
      if (!selected) return
      await (onUpdate ?? updateDefinition)(selected.binding_id, {
        key: normalizedKey,
        label: normalizedLabel,
        value_type: valueType,
        cardinality,
        required,
        ...(description.trim() ? { description: description.trim() } : { description: undefined }),
        ...(parsedFallback === undefined
          ? { fallback_value: undefined }
          : { fallback_value: parsedFallback }),
        ...(parsedDefault === undefined
          ? { default_value: undefined }
          : { default_value: parsedDefault }),
        ...(parsedFormatting === undefined
          ? { formatting: undefined }
          : { formatting: parsedFormatting }),
        ...(parsedConstraints === undefined
          ? { constraints: undefined }
          : { constraints: parsedConstraints }),
        ...(parsedSourceReference === undefined
          ? { source_ref: undefined }
          : { source_ref: parsedSourceReference }),
      })
    })

  const fillSelected = () => {
    if (!selected) return
    run(() =>
      onFill
        ? onFill({
            [selected.binding_id]: parseValue(
              currentValue,
              selected.value_type,
              selected.cardinality
            ),
          })
        : fill(
            {
              [selected.binding_id]: parseValue(
                currentValue,
                selected.value_type,
                selected.cardinality
              ),
            },
            'user'
          )
    )
  }

  return (
    <aside
      aria-label={text.bindingInspector}
      style={{
        width: 320,
        flex: '0 0 320px',
        borderLeft: '1px solid #dbe2ea',
        background: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        color: '#0f172a',
        fontSize: 12,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 12px',
          borderBottom: '1px solid #e2e8f0',
        }}
      >
        <strong style={{ flex: 1 }}>{text.bindingInspector}</strong>
        <button type="button" onClick={beginNew} disabled={!canModify || contractReadOnly}>
          ＋
        </button>
        <button type="button" onClick={onClose} aria-label={text.close}>
          ✕
        </button>
      </div>

      {(contractReadOnly ||
        report.diagnostics.some(diagnostic => diagnostic.severity === 'error')) && (
        <div
          role="alert"
          style={{
            padding: '8px 12px',
            background: '#fef2f2',
            color: '#991b1b',
            borderBottom: '1px solid #fecaca',
          }}
        >
          {contractReadOnly ? text.readOnlyContract : text.invalidContract}
        </div>
      )}

      <div
        style={{
          padding: 10,
          borderBottom: '1px solid #e2e8f0',
          maxHeight: 170,
          overflowY: 'auto',
        }}
      >
        {(registry?.bindings.length ?? 0) === 0 && !newMode ? (
          <div style={{ color: '#64748b', padding: 6 }}>{text.noBindings}</div>
        ) : (
          registry?.bindings.map(binding => {
            const status = getTemplateBindingEffectiveStatus(binding, report)
            const target = registry.targets.find(
              candidate => candidate.binding_id === binding.binding_id
            )
            return (
              <button
                key={binding.binding_id}
                type="button"
                onClick={() => onSelect(binding.binding_id, target?.target_id)}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr auto',
                  width: '100%',
                  gap: 6,
                  border:
                    selectedBindingId === binding.binding_id && !newMode
                      ? '1px solid #93c5fd'
                      : '1px solid transparent',
                  borderRadius: 5,
                  background:
                    selectedBindingId === binding.binding_id && !newMode
                      ? '#eff6ff'
                      : 'transparent',
                  padding: '6px 7px',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <strong style={{ display: 'block' }}>{binding.label}</strong>
                  <span style={{ color: '#64748b', fontFamily: 'monospace', fontSize: 10 }}>
                    {binding.key}
                  </span>
                </span>
                <span
                  style={{ color: statusColour(status), fontSize: 10, textTransform: 'uppercase' }}
                >
                  {statusText(status, text)}
                </span>
              </button>
            )
          })
        )}
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: 12,
          display: 'grid',
          alignContent: 'start',
          gap: 10,
        }}
      >
        {!selected && !newMode ? (
          <p style={{ color: '#64748b', margin: 0 }}>{text.selectBinding}</p>
        ) : (
          <>
            <strong>{newMode ? text.newBinding : selected?.label}</strong>
            <label style={LABEL_STYLE}>
              {text.label}
              <input
                style={FIELD_STYLE}
                value={label}
                onChange={event => {
                  setLabel(event.target.value)
                  if (newMode && !key) setKey(keyFromLabel(event.target.value))
                }}
                disabled={contractReadOnly || !canModify}
              />
            </label>
            <label style={LABEL_STYLE}>
              {text.key}
              <input
                style={{ ...FIELD_STYLE, fontFamily: 'monospace' }}
                value={key}
                onChange={event => setKey(event.target.value)}
                disabled={contractReadOnly || !canModify}
              />
            </label>
            <label style={LABEL_STYLE}>
              {text.description}
              <textarea
                style={{ ...FIELD_STYLE, minHeight: 48, resize: 'vertical' }}
                value={description}
                onChange={event => setDescription(event.target.value)}
                disabled={contractReadOnly || !canModify}
              />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={LABEL_STYLE}>
                {text.type}
                <select
                  style={FIELD_STYLE}
                  value={valueType}
                  onChange={event => setValueType(event.target.value as TemplateBindingValueType)}
                  disabled={contractReadOnly || !canModify}
                >
                  {!['text', 'number', 'date', 'boolean', 'email', 'choice', 'record'].includes(
                    valueType
                  ) && <option value={valueType}>{valueType}</option>}
                  {['text', 'number', 'date', 'boolean', 'email', 'choice', 'record'].map(value => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label style={LABEL_STYLE}>
                {text.cardinality}
                <select
                  style={FIELD_STYLE}
                  value={cardinality}
                  onChange={event =>
                    setCardinality(event.target.value as TemplateBindingCardinality)
                  }
                  disabled={contractReadOnly || !canModify}
                >
                  {['scalar', 'list', 'table', 'repeating'].map(value => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
            </div>
            <label style={{ ...LABEL_STYLE, display: 'flex', alignItems: 'center', gap: 7 }}>
              <input
                type="checkbox"
                checked={required}
                onChange={event => setRequired(event.target.checked)}
                disabled={contractReadOnly || !canModify}
              />
              {text.required}
            </label>
            <label style={LABEL_STYLE}>
              {text.fallback}
              <textarea
                style={{ ...FIELD_STYLE, minHeight: 56, resize: 'vertical' }}
                value={fallback}
                onChange={event => setFallback(event.target.value)}
                disabled={contractReadOnly || !canModify}
              />
            </label>
            <label style={LABEL_STYLE}>
              {text.defaultValue}
              <textarea
                style={{ ...FIELD_STYLE, minHeight: 48, resize: 'vertical' }}
                value={defaultValue}
                onChange={event => setDefaultValue(event.target.value)}
                disabled={contractReadOnly || !canModify}
              />
            </label>
            <details>
              <summary style={{ cursor: 'pointer', fontWeight: 600, color: '#475569' }}>
                {text.advanced}
              </summary>
              <div style={{ display: 'grid', gap: 8, paddingTop: 8 }}>
                <label style={LABEL_STYLE}>
                  {text.formattingJson}
                  <textarea
                    style={{
                      ...FIELD_STYLE,
                      minHeight: 64,
                      resize: 'vertical',
                      fontFamily: 'monospace',
                      fontSize: 10,
                    }}
                    value={formatting}
                    onChange={event => setFormatting(event.target.value)}
                    disabled={contractReadOnly || !canModify}
                  />
                </label>
                <label style={LABEL_STYLE}>
                  {text.constraintsJson}
                  <textarea
                    style={{
                      ...FIELD_STYLE,
                      minHeight: 72,
                      resize: 'vertical',
                      fontFamily: 'monospace',
                      fontSize: 10,
                    }}
                    value={constraints}
                    onChange={event => setConstraints(event.target.value)}
                    disabled={contractReadOnly || !canModify}
                  />
                </label>
                <label style={LABEL_STYLE}>
                  {text.sourceReferenceJson}
                  <textarea
                    style={{
                      ...FIELD_STYLE,
                      minHeight: 64,
                      resize: 'vertical',
                      fontFamily: 'monospace',
                      fontSize: 10,
                    }}
                    value={sourceReference}
                    onChange={event => setSourceReference(event.target.value)}
                    disabled={contractReadOnly || !canModify}
                  />
                </label>
              </div>
            </details>
            <button
              type="button"
              onClick={save}
              disabled={contractReadOnly || !canModify || !label.trim()}
            >
              {text.saveChanges}
            </button>

            {!newMode && selected && (
              <>
                <hr style={{ width: '100%', border: 0, borderTop: '1px solid #e2e8f0' }} />
                <label style={LABEL_STYLE}>
                  {text.currentValue}
                  <textarea
                    style={{ ...FIELD_STYLE, minHeight: 64, resize: 'vertical' }}
                    value={currentValue}
                    onChange={event => setCurrentValue(event.target.value)}
                    disabled={contractReadOnly || !canFill}
                  />
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <button
                    type="button"
                    onClick={fillSelected}
                    disabled={contractReadOnly || !canFill}
                  >
                    {text.fill}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      run(() =>
                        onClear ? onClear([selected.binding_id]) : clear([selected.binding_id])
                      )
                    }
                    disabled={contractReadOnly || !canFill}
                  >
                    {text.clear}
                  </button>
                  {selected.default_value !== undefined && (
                    <button
                      type="button"
                      onClick={() =>
                        run(() =>
                          onApplyDefaults
                            ? onApplyDefaults([selected.binding_id])
                            : applyDefaults([selected.binding_id], 'user')
                        )
                      }
                      disabled={contractReadOnly || !canFill}
                    >
                      {text.applyDefault}
                    </button>
                  )}
                </div>
                <div style={{ display: 'grid', gap: 5 }}>
                  <strong>
                    {text.bindings} · {targets.length}
                  </strong>
                  {targets.map(target => (
                    <div
                      key={target.target_id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '5px 6px',
                        border: `1px solid ${selectedTargetId === target.target_id ? '#93c5fd' : '#e2e8f0'}`,
                        borderRadius: 5,
                        background: '#fff',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onSelect(selected.binding_id, target.target_id)}
                        style={{
                          flex: 1,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          textAlign: 'left',
                          border: 0,
                          background: 'transparent',
                          fontFamily: 'monospace',
                          fontSize: 10,
                        }}
                      >
                        {target.locator.kind} · {target.target_id.slice(0, 12)}…
                      </button>
                      <button
                        type="button"
                        title={text.removePlacement}
                        onClick={() =>
                          run(async () => {
                            await onRemoveTarget(target.target_id)
                          })
                        }
                        disabled={contractReadOnly || !canModify}
                      >
                        −
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => run(() => onInsertTarget(selected.binding_id))}
                    disabled={contractReadOnly || !canModify}
                  >
                    ＋ {text.insertBinding}
                  </button>
                </div>
              </>
            )}

            {relatedDiagnostics.length > 0 && (
              <div style={{ display: 'grid', gap: 4 }}>
                <strong>{text.diagnostics}</strong>
                {relatedDiagnostics.map((diagnostic, index) => (
                  <div
                    key={`${diagnostic.code}-${index}`}
                    role={diagnostic.severity === 'error' ? 'alert' : undefined}
                    style={{
                      color: diagnostic.severity === 'error' ? '#b91c1c' : '#92400e',
                      fontSize: 10,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {diagnostic.code}
                  </div>
                ))}
              </div>
            )}
            <p style={{ color: '#64748b', fontSize: 10, margin: 0 }}>{text.officeFlattenWarning}</p>
            {error && (
              <div
                role="alert"
                style={{
                  color: '#b91c1c',
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  borderRadius: 5,
                  padding: 7,
                  overflowWrap: 'anywhere',
                }}
              >
                {error}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
