import { beforeEach, describe, expect, it } from 'vitest'
import { TextSelection } from 'prosemirror-state'
import { wordoSchema } from '../../modules/wordo-shell/editor/schema'
import { buildTemplateBindingRangeDecorations } from '../../modules/wordo-shell/editor/templateBindingPlugin'
import { useWordoStore } from '../../modules/wordo-shell/stores/useWordoStore'
import { useWordoAccessStore } from '../../modules/wordo-shell/stores/useWordoAccessStore'
import { getDocumentContext } from '../../modules/wordo-shell/services/AIContextSerializer'
import type { SheetContext } from '../../modules/excel-shell/types'
import {
  getNexcelCellBindingFlattenedText,
  getNexcelCellBindingProjection,
  reconcileGeneratedBindingRows,
} from '../../modules/excel-shell/services/TemplateBindingProjection'
import { AIContextSerializer as NexcelAIContextSerializer } from '../../modules/excel-shell/services/AIContextSerializer'
import { useExcelStore } from '../../modules/excel-shell/stores/useExcelStore'
import { useTemplateBindingStore } from '../../platform/template-bindings/store'
import {
  buildNexcelBindingLocatorIndex,
  buildWordoBindingLocatorIndex,
  getTemplateBindingEffectiveStatus,
  validateTemplateBindingRegistry,
} from '../../platform/template-bindings/validator'
import type { TemplateBindingRegistryV1 } from '../../platform/template-bindings/types'

const IDs = {
  registry: 'tbr_62e89bea-4a8f-493e-ae7b-698ed2bdb302',
  binding: 'bnd_c15efea4-36c4-4a5f-aeee-67951f4d9814',
  target: 'tgt_6465ed52-8278-4196-9cf4-c513ed0b334a',
  node: 'wbn_225b2237-6ea5-46fd-bcfe-d488e966a2d4',
  table: 'tbl_f063a85c-d743-48ee-b42b-c43c4476ae94',
  row: 'row_97557226-a91a-4929-9027-0df0214623d3',
  row2: 'row_f2cf8357-567d-44a0-9de8-0af61de4c751',
  field: 'fld_34dcf07a-4029-40ad-a4a9-0abc7e49db32',
  field2: 'fld_67d8ca80-b782-4d38-a3de-9f3b79cbb9cb',
} as const

function scalarRegistry(surface: 'wordo' | 'nexcel' = 'wordo'): TemplateBindingRegistryV1 {
  return {
    contract_version: '1.0.0',
    registry_id: IDs.registry,
    bindings: [
      {
        binding_id: IDs.binding,
        key: 'client.name',
        label: 'Client name',
        value_type: 'text',
        cardinality: 'scalar',
        required: true,
        default_value: 'Default client',
        fallback_value: '[Client name]',
        value_state: { status: 'empty' },
      },
    ],
    targets:
      surface === 'wordo'
        ? [
            {
              target_id: IDs.target,
              binding_id: IDs.binding,
              surface,
              locator: { kind: 'inline_node', section_id: 'sec_fixture', node_id: IDs.node },
            },
          ]
        : [
            {
              target_id: IDs.target,
              binding_id: IDs.binding,
              surface,
              locator: { kind: 'cell', table_id: IDs.table, row_id: IDs.row, field_id: IDs.field },
            },
          ],
  }
}

const nexcelSheet = (): SheetContext => ({
  tableId: 1,
  stable_id: IDs.table,
  tableName: 'Sheet1',
  viewId: 1,
  fields: [
    {
      id: 1,
      stable_id: IDs.field,
      name: 'Name',
      type: 'text',
      order: 1,
      primary: true,
      readOnly: false,
    },
    {
      id: 2,
      stable_id: IDs.field2,
      name: 'Email',
      type: 'email',
      order: 2,
      primary: false,
      readOnly: false,
    },
  ],
  rows: [
    { id: 1, stable_id: IDs.row, order: '1.0', fields: {} },
    { id: 2, stable_id: IDs.row2, order: '2.0', fields: {} },
  ],
  totalCount: 2,
  isLoading: false,
  error: null,
})

describe('Template Binding Contract v1', () => {
  beforeEach(() => {
    useTemplateBindingStore.getState().reset()
    useWordoAccessStore.setState({ canModifyTemplate: true, canFillBindings: true })
  })

  it('persists a real Wordo atom through ProseMirror JSON without changing identity', () => {
    const node = wordoSchema.nodes.template_binding_inline.create({
      id: IDs.node,
      bindingId: IDs.binding,
      targetId: IDs.target,
    })
    const doc = wordoSchema.nodes.doc.create(null, [
      wordoSchema.nodes.paragraph.create({ id: 'blk_fixture' }, [
        wordoSchema.text('Client: '),
        node,
      ]),
    ])
    const reopened = wordoSchema.nodeFromJSON(doc.toJSON())
    const bindingNode = reopened.firstChild?.lastChild
    expect(bindingNode?.type.name).toBe('template_binding_inline')
    expect(bindingNode?.attrs).toMatchObject({
      id: IDs.node,
      bindingId: IDs.binding,
      targetId: IDs.target,
    })
    const index = buildWordoBindingLocatorIndex({
      sections: [{ sectionId: 'sec_fixture', pmDocJson: reopened.toJSON() }],
    })
    expect(
      validateTemplateBindingRegistry(scalarRegistry(), {
        expectedSurface: 'wordo',
        locatorIndex: index,
      }).valid
    ).toBe(true)
  })

  it('fills, defaults and clears atomically while preserving definitions and targets', () => {
    const registry = scalarRegistry('nexcel')
    const table = nexcelSheet()
    const index = buildNexcelBindingLocatorIndex({
      stable_id: table.stable_id,
      fields: table.fields,
      rows: table.rows,
    })
    useTemplateBindingStore
      .getState()
      .load(registry, { expectedSurface: 'nexcel', locatorIndex: index })
    useTemplateBindingStore
      .getState()
      .fill({ [IDs.binding]: 'Acme Pty Ltd' }, 'test', '2026-08-11T02:40:00Z')
    expect(useTemplateBindingStore.getState().registry?.bindings[0].value_state).toMatchObject({
      status: 'filled',
      value: 'Acme Pty Ltd',
    })
    expect(useTemplateBindingStore.getState().registry?.targets[0].target_id).toBe(IDs.target)
    useTemplateBindingStore.getState().clear([IDs.binding])
    expect(useTemplateBindingStore.getState().registry?.bindings[0].value_state).toEqual({
      status: 'empty',
    })
    useTemplateBindingStore.getState().applyDefaults([IDs.binding], 'test', '2026-08-11T02:41:00Z')
    expect(useTemplateBindingStore.getState().registry?.bindings[0].value_state).toMatchObject({
      status: 'defaulted',
      value: 'Default client',
    })
  })

  it('anchors one text-block range and restores its untouched template after fill and clear', () => {
    const wordo = useWordoStore.getState()
    const sectionId = 'sec_range_test'
    const templateDoc = wordoSchema.nodes.doc.create(null, [
      wordoSchema.nodes.paragraph.create(
        { id: 'blk_range_test' },
        wordoSchema.text('Example Client')
      ),
    ])
    expect(
      wordo.loadHostSnapshot({
        version: 1,
        documentId: 'doc_range_test',
        title: 'Range test',
        sections: [{ sectionId, pmDocJson: templateDoc.toJSON() }],
        comments: [],
        trackChanges: [],
        savedAt: '2026-08-11T02:40:00Z',
      })
    ).toBe(true)
    useWordoStore.getState().setFocusedSection(sectionId)
    const instance = useWordoStore.getState().orchestrator.getSection(sectionId)!
    useWordoStore
      .getState()
      .orchestrator.applyTransaction(
        sectionId,
        instance.state.tr.setSelection(TextSelection.create(instance.state.doc, 1, 15))
      )
    const definition = useTemplateBindingStore.getState().createDefinition({
      key: 'client.name',
      label: 'Client name',
      value_type: 'text',
      cardinality: 'scalar',
      required: true,
      fallback_value: 'Example Client',
    })
    const inserted = useWordoStore.getState().insertTemplateBindingTarget(definition.binding_id)
    expect(inserted.kind).toBe('range')
    expect(inserted.endNodeId).toMatch(/^wbn_/u)
    const afterInsert = useWordoStore.getState().orchestrator.getSection(sectionId)!.state.doc
    expect(afterInsert.textContent).toBe('Example Client')
    const templateSnapshot = afterInsert.toJSON()
    const target = useTemplateBindingStore.getState().registry?.targets[0]
    expect(target?.locator.kind).toBe('range')
    expect(useTemplateBindingStore.getState().report.valid).toBe(true)
    expect(buildTemplateBindingRangeDecorations(afterInsert, sectionId).find()).toHaveLength(2)

    useTemplateBindingStore.getState().fill({ [definition.binding_id]: 'Acme Pty Ltd' }, 'test')
    expect(useWordoStore.getState().orchestrator.getSection(sectionId)!.state.doc.toJSON()).toEqual(
      templateSnapshot
    )
    const filledContext = getDocumentContext(
      useWordoStore.getState().orchestrator,
      'doc_range_test',
      'Range test',
      []
    )
    expect(filledContext.sections[0].blocks[0].text).toContain('Acme Pty Ltd')
    expect(filledContext.sections[0].blocks[0].text).not.toContain('Example Client')
    useTemplateBindingStore.getState().clear([definition.binding_id])
    expect(useWordoStore.getState().orchestrator.getSection(sectionId)!.state.doc.toJSON()).toEqual(
      templateSnapshot
    )
    const emptyContext = getDocumentContext(
      useWordoStore.getState().orchestrator,
      'doc_range_test',
      'Range test',
      []
    )
    expect(emptyContext.sections[0].blocks[0].text).toContain(
      '⟪template_binding:client.name;placeholder=true⟫'
    )
    expect(emptyContext.sections[0].blocks[0].text).not.toContain('Example Client')

    const brokenJson = afterInsert.toJSON() as {
      content: Array<{ content?: Array<{ type?: string; attrs?: Record<string, unknown> }> }>
    }
    const startAnchor = brokenJson.content[0].content?.find(
      node => node.type === 'template_binding_anchor' && node.attrs?.edge === 'start'
    )
    if (startAnchor?.attrs) startAnchor.attrs.edge = 'end'
    const broken = wordoSchema.nodeFromJSON(brokenJson)
    const brokenIndex = buildWordoBindingLocatorIndex({
      sections: [{ sectionId, pmDocJson: broken.toJSON() }],
    })
    expect(
      validateTemplateBindingRegistry(useTemplateBindingStore.getState().exportRegistry(), {
        expectedSurface: 'wordo',
        locatorIndex: brokenIndex,
      }).diagnostics.some(item => item.code === 'binding.target_ambiguous')
    ).toBe(true)
  })

  it('rejects duplicate IDs and preserves future 1.x registries read-only', () => {
    const duplicate = scalarRegistry()
    duplicate.bindings.push({ ...duplicate.bindings[0], key: 'client.code' })
    expect(
      validateTemplateBindingRegistry(duplicate).diagnostics.some(
        item => item.code === 'binding.id_duplicate'
      )
    ).toBe(true)
    const future = {
      ...scalarRegistry(),
      contract_version: '1.1.0',
      future_field: { retained: true },
    }
    const report = useTemplateBindingStore.getState().load(future, { expectedSurface: 'wordo' })
    expect(report.valid).toBe(true)
    expect(report.writable).toBe(false)
    expect(useTemplateBindingStore.getState().exportRegistry()).toEqual(future)
    expect(() => useTemplateBindingStore.getState().clear()).toThrow(/read-only/i)
  })

  it('preserves namespaced value types as unsupported and refuses to populate them', () => {
    const extended = scalarRegistry()
    extended.bindings[0].value_type = 'x-example.account-code'
    const report = useTemplateBindingStore.getState().load(extended, {
      expectedSurface: 'wordo',
    })
    expect(report.valid).toBe(true)
    expect(report.writable).toBe(true)
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'binding.value_type_unsupported',
        binding_id: IDs.binding,
      })
    )
    expect(getTemplateBindingEffectiveStatus(extended.bindings[0], report)).toBe('unsupported')
    expect(() =>
      useTemplateBindingStore.getState().fill({ [IDs.binding]: 'opaque value' }, 'test')
    ).toThrow(/cannot populate/u)
    expect(useTemplateBindingStore.getState().registry?.bindings[0].value_state).toEqual({
      status: 'empty',
    })
  })

  it('diagnoses overlapping Nexcel targets instead of selecting one silently', () => {
    const sheet = nexcelSheet()
    const registry = scalarRegistry('nexcel')
    registry.bindings.push({
      ...registry.bindings[0],
      binding_id: 'bnd_47793b30-8329-4141-9763-3720272d9bd6',
      key: 'client.alias',
      label: 'Client alias',
    })
    registry.targets.push({
      target_id: 'tgt_9326bfd1-97d5-4bd6-b0f8-44ea2d97984c',
      binding_id: 'bnd_47793b30-8329-4141-9763-3720272d9bd6',
      surface: 'nexcel',
      locator: {
        kind: 'range',
        table_id: IDs.table,
        row_ids: [IDs.row],
        field_ids: [IDs.field, IDs.field2],
      },
    })
    const report = validateTemplateBindingRegistry(registry, {
      expectedSurface: 'nexcel',
      locatorIndex: buildNexcelBindingLocatorIndex({
        stable_id: sheet.stable_id,
        fields: sheet.fields,
        rows: sheet.rows,
      }),
    })
    expect(report.valid).toBe(false)
    expect(report.diagnostics.some(item => item.code === 'binding.target_ambiguous')).toBe(true)
  })

  it('rejects a binding cardinality that cannot be represented by its target locator', () => {
    const registry = scalarRegistry('wordo')
    registry.bindings[0] = {
      ...registry.bindings[0],
      value_type: 'record',
      cardinality: 'table',
      fallback_value: [],
    }
    const report = validateTemplateBindingRegistry(registry, { expectedSurface: 'wordo' })
    expect(report.valid).toBe(false)
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'binding.target_cardinality_mismatch',
        binding_id: IDs.binding,
        target_id: IDs.target,
      })
    )
  })

  it('keeps extensions inert by rejecting executable, network and credential authority', () => {
    const registry = scalarRegistry('wordo')
    registry.bindings[0].extensions = {
      'org.example.runtime': { script: 'do-not-echo-this-value' },
    }
    const report = validateTemplateBindingRegistry(registry, { expectedSurface: 'wordo' })
    expect(report.valid).toBe(false)
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'binding.extension_authority_forbidden',
        binding_id: IDs.binding,
      })
    )
    expect(JSON.stringify(report)).not.toContain('do-not-echo-this-value')
  })

  it('detects a duplicate locator independent of JSON property order', () => {
    const registry = scalarRegistry('wordo')
    const original = registry.targets[0]
    if (original.surface !== 'wordo' || original.locator.kind === 'range') {
      throw new Error('Expected the scalar Wordo fixture to use a node locator.')
    }
    registry.targets.push({
      ...original,
      target_id: 'tgt_9326bfd1-97d5-4bd6-b0f8-44ea2d97984c',
      locator: {
        node_id: original.locator.node_id,
        section_id: original.locator.section_id,
        kind: original.locator.kind,
      },
    })
    const report = validateTemplateBindingRegistry(registry, { expectedSurface: 'wordo' })
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'binding.target_duplicate',
        binding_id: IDs.binding,
      })
    )
  })

  it('projects Nexcel placeholders and values without writing customer data into raw cells', () => {
    const sheet = nexcelSheet()
    const registry = scalarRegistry('nexcel')
    useTemplateBindingStore.getState().load(registry, {
      expectedSurface: 'nexcel',
      locatorIndex: buildNexcelBindingLocatorIndex({
        stable_id: sheet.stable_id,
        fields: sheet.fields,
        rows: sheet.rows,
      }),
    })
    const placeholder = getNexcelCellBindingProjection(sheet, sheet.rows[0], sheet.fields[0])
    expect(placeholder).toMatchObject({ text: '[Client name]', isPlaceholder: true })
    registry.bindings[0].fallback_value = undefined
    useTemplateBindingStore.getState().load(registry, {
      expectedSurface: 'nexcel',
      locatorIndex: buildNexcelBindingLocatorIndex({
        stable_id: sheet.stable_id,
        fields: sheet.fields,
        rows: sheet.rows,
      }),
    })
    expect(getNexcelCellBindingFlattenedText(sheet, sheet.rows[0], sheet.fields[0])).toBe('')
    registry.bindings[0].fallback_value = '[Client name]'
    useTemplateBindingStore.getState().load(registry, {
      expectedSurface: 'nexcel',
      locatorIndex: buildNexcelBindingLocatorIndex({
        stable_id: sheet.stable_id,
        fields: sheet.fields,
        rows: sheet.rows,
      }),
    })
    expect(sheet.rows[0].fields[1]).toBeUndefined()
    useExcelStore.setState({
      sheet,
      allRows: sheet.rows,
      activeCell: { rowIndex: 0, colIndex: 0 },
      selection: { startRow: 0, startCol: 0, endRow: 0, endCol: 0 },
    })
    const placeholderContext = new NexcelAIContextSerializer().getContext()
    expect(placeholderContext.activeCell).toMatchObject({
      value: undefined,
      displayValue: '[Client name]',
      valueOrigin: 'binding_placeholder',
    })
    expect(placeholderContext.selection?.sampleValues).toEqual([])
    expect(placeholderContext.selection?.numericSummary).toBeNull()
    useTemplateBindingStore.getState().fill({ [IDs.binding]: 'Acme Pty Ltd' }, 'test')
    expect(getNexcelCellBindingProjection(sheet, sheet.rows[0], sheet.fields[0])).toMatchObject({
      text: 'Acme Pty Ltd',
      isPlaceholder: false,
      value: 'Acme Pty Ltd',
    })
    const filledContext = new NexcelAIContextSerializer().getContext()
    expect(filledContext.activeCell).toMatchObject({
      value: 'Acme Pty Ltd',
      valueOrigin: 'binding_value',
    })
    expect(filledContext.selection?.sampleValues).toEqual(['Acme Pty Ltd'])
    expect(sheet.rows[0].fields[1]).toBeUndefined()
  })

  it('resolves a list field target by stable IDs after rows reorder and the field is renamed', () => {
    const original = nexcelSheet()
    const reordered: SheetContext = {
      ...original,
      fields: original.fields.map(field =>
        field.id === 1 ? { ...field, name: 'Renamed client' } : field
      ),
      rows: [original.rows[1], original.rows[0]],
    }
    const registry: TemplateBindingRegistryV1 = {
      contract_version: '1.0.0',
      registry_id: IDs.registry,
      bindings: [
        {
          binding_id: IDs.binding,
          key: 'client.names',
          label: 'Client names',
          value_type: 'text',
          cardinality: 'list',
          required: false,
          fallback_value: ['[First client]', '[Second client]'],
          value_state: {
            status: 'filled',
            value: ['First client', 'Second client'],
            updated_at: '2026-08-11T02:40:00Z',
            updated_by: 'test',
          },
        },
      ],
      targets: [
        {
          target_id: IDs.target,
          binding_id: IDs.binding,
          surface: 'nexcel',
          locator: {
            kind: 'field',
            table_id: IDs.table,
            field_id: IDs.field,
            row_ids: [IDs.row, IDs.row2],
          },
        },
      ],
    }
    useTemplateBindingStore.getState().load(registry, {
      expectedSurface: 'nexcel',
      locatorIndex: buildNexcelBindingLocatorIndex({
        stable_id: reordered.stable_id,
        fields: reordered.fields,
        rows: reordered.rows,
      }),
    })
    expect(
      getNexcelCellBindingProjection(reordered, reordered.rows[0], reordered.fields[0])
    ).toMatchObject({
      text: 'Second client',
      isPlaceholder: false,
    })
    useTemplateBindingStore.getState().clear([IDs.binding])
    expect(
      getNexcelCellBindingProjection(reordered, reordered.rows[0], reordered.fields[0])
    ).toMatchObject({
      text: '[Second client]',
      isPlaceholder: true,
    })
    expect(reordered.rows[0].fields).toEqual({})
  })

  it('creates and removes only rows owned by a table binding projection', () => {
    const sheet = nexcelSheet()
    const registry: TemplateBindingRegistryV1 = {
      contract_version: '1.0.0',
      registry_id: IDs.registry,
      bindings: [
        {
          binding_id: IDs.binding,
          key: 'contacts',
          label: 'Contacts',
          value_type: 'record',
          cardinality: 'table',
          required: false,
          constraints: {
            fields: [{ key: 'name', label: 'Name', value_type: 'text', required: true }],
          },
          value_state: {
            status: 'filled',
            value: [
              {
                row_id: 'row_387376b6-d981-432b-b114-75b09e9ddd5d',
                fields: { name: 'Generated person' },
              },
            ],
            updated_at: '2026-08-11T02:40:00Z',
            updated_by: 'test',
          },
        },
      ],
      targets: [
        {
          target_id: IDs.target,
          binding_id: IDs.binding,
          surface: 'nexcel',
          locator: { kind: 'table', table_id: IDs.table },
        },
      ],
    }
    useTemplateBindingStore.getState().load(registry, {
      expectedSurface: 'nexcel',
      locatorIndex: buildNexcelBindingLocatorIndex({
        stable_id: sheet.stable_id,
        fields: sheet.fields,
        rows: sheet.rows,
      }),
    })
    const projected = reconcileGeneratedBindingRows(sheet)
    expect(projected).toHaveLength(3)
    expect(projected[2].generated_by_target_id).toBe(IDs.target)
    const projectedSheet = { ...sheet, rows: projected }
    expect(
      getNexcelCellBindingProjection(projectedSheet, projected[0], projectedSheet.fields[0])
    ).toBeNull()
    expect(
      getNexcelCellBindingProjection(projectedSheet, projected[2], projectedSheet.fields[0])
    ).toMatchObject({
      text: 'Generated person',
      value: 'Generated person',
      isPlaceholder: false,
    })
    useTemplateBindingStore.getState().clear([IDs.binding])
    expect(reconcileGeneratedBindingRows({ ...sheet, rows: projected })).toEqual(sheet.rows)
  })

  it('fills and clears stable cell, field and range targets across multiple worksheets', () => {
    const first = nexcelSheet()
    const second: SheetContext = {
      ...nexcelSheet(),
      tableId: 2,
      tableName: 'Hidden review sheet',
      stable_id: 'tbl_16840ed4-d86e-45b3-bb3c-70a8e775674c',
      worksheet_id: 'wks_f340fcf4-347c-4980-804e-8a1854ed6868',
      visibility: 'hidden',
      review_exposure: 'shown',
      fields: nexcelSheet().fields.map((field, index) => ({
        ...field,
        stable_id: (index === 0
          ? 'fld_72514413-219f-4557-8d19-fda3ef859c25'
          : 'fld_9b8f9c36-1baa-40d9-ab8f-1fc1c0ca03d5') as typeof field.stable_id,
      })),
      rows: nexcelSheet().rows.map((row, index) => ({
        ...row,
        stable_id: (index === 0
          ? 'row_1371c4bd-1553-45b0-ab1f-8d20cc6cdb10'
          : 'row_3001d6d0-1469-4549-acd5-4d80ead35ed3') as typeof row.stable_id,
      })),
    }
    const registry = scalarRegistry('nexcel')
    registry.targets.push(
      {
        target_id: 'tgt_a0cc3881-c99b-418f-906e-4eb8c81c9cdd',
        binding_id: IDs.binding,
        surface: 'nexcel',
        locator: {
          kind: 'field',
          table_id: second.stable_id!,
          field_id: second.fields[0].stable_id!,
          row_ids: [second.rows[0].stable_id!, second.rows[1].stable_id!],
        },
      },
      {
        target_id: 'tgt_48d11b0d-3cbe-4a2d-ae9a-9a8fdd8f237e',
        binding_id: IDs.binding,
        surface: 'nexcel',
        locator: {
          kind: 'range',
          table_id: second.stable_id!,
          row_ids: [second.rows[0].stable_id!],
          field_ids: [second.fields[1].stable_id!],
        },
      }
    )
    const locatorIndex = buildNexcelBindingLocatorIndex({
      worksheets: [{ table: first }, { table: second }],
    })
    useTemplateBindingStore.getState().load(registry, {
      expectedSurface: 'nexcel',
      locatorIndex,
    })
    expect(useTemplateBindingStore.getState().report.valid).toBe(true)

    useTemplateBindingStore.getState().fill({ [IDs.binding]: 'Cross-sheet value' }, 'test')
    expect(
      getNexcelCellBindingProjection(first, first.rows[0], first.fields[0])
    ).toMatchObject({ text: 'Cross-sheet value', isPlaceholder: false })
    expect(
      getNexcelCellBindingProjection(second, second.rows[1], second.fields[0])
    ).toMatchObject({ text: 'Cross-sheet value', isPlaceholder: false })
    expect(
      getNexcelCellBindingProjection(second, second.rows[0], second.fields[1])
    ).toMatchObject({ text: 'Cross-sheet value', isPlaceholder: false })

    useTemplateBindingStore.getState().clear([IDs.binding])
    expect(
      getNexcelCellBindingProjection(second, second.rows[0], second.fields[1])
    ).toMatchObject({ text: '[Client name]', isPlaceholder: true })
    expect(first.rows[0].fields).toEqual({})
    expect(second.rows[0].fields).toEqual({})
  })
})
