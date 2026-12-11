import { beforeEach, describe, expect, it } from 'vitest'
import { createOrchestrator } from '../../modules/wordo-shell/editor/LayoutOrchestrator'
import { wordoSchema } from '../../modules/wordo-shell/editor/schema'
import { executeCommand } from '../../modules/wordo-shell/services/CommandExecutor'
import { useWordoAccessStore } from '../../modules/wordo-shell/stores/useWordoAccessStore'
import { useTemplateBindingStore } from '../../platform/template-bindings/store'
import { buildWordoBindingLocatorIndex } from '../../platform/template-bindings/validator'

describe('Wordo template binding commands', () => {
  beforeEach(() => {
    useTemplateBindingStore.getState().reset()
    useWordoAccessStore.setState({ canModifyTemplate: true, canFillBindings: true })
  })

  it('creates, anchors, fills, validates and clears a range through canonical commands', () => {
    const orchestrator = createOrchestrator()
    const sectionId = 'sec_binding_commands'
    const blockId = 'blk_binding_commands'
    orchestrator.createSection(
      sectionId,
      wordoSchema.nodes.doc.create(null, [
        wordoSchema.nodes.paragraph.create({ id: blockId }, wordoSchema.text('Example Client')),
      ])
    )
    useTemplateBindingStore.getState().load(undefined, {
      expectedSurface: 'wordo',
      locatorIndex: buildWordoBindingLocatorIndex({
        sections: [
          { sectionId, pmDocJson: orchestrator.getSection(sectionId)!.state.doc.toJSON() },
        ],
      }),
    })

    expect(
      executeCommand(
        {
          type: 'create_template_binding',
          definition: {
            key: 'client.name',
            label: 'Client name',
            value_type: 'text',
            cardinality: 'scalar',
            required: true,
            fallback_value: '[Client name]',
          },
        },
        orchestrator
      ).success
    ).toBe(true)
    const bindingId = useTemplateBindingStore.getState().registry!.bindings[0].binding_id
    const inserted = executeCommand(
      {
        type: 'insert_template_binding_target',
        bindingId,
        sectionId,
        placement: 'range',
        blockId,
        offset: 0,
        endOffset: 14,
      },
      orchestrator
    )
    expect(inserted.success).toBe(true)
    const nodeNames: string[] = []
    orchestrator.getSection(sectionId)!.state.doc.descendants(node => {
      if (node.type.name.startsWith('template_binding_')) nodeNames.push(node.type.name)
      return true
    })
    expect(nodeNames).toEqual(['template_binding_anchor', 'template_binding_anchor'])

    expect(
      executeCommand(
        {
          type: 'fill_template_bindings',
          values: { [bindingId]: 'Acme Pty Ltd' },
          updatedBy: 'agent:test',
        },
        orchestrator
      ).success
    ).toBe(true)
    expect(useTemplateBindingStore.getState().registry?.bindings[0].value_state).toMatchObject({
      status: 'filled',
      value: 'Acme Pty Ltd',
    })
    expect(executeCommand({ type: 'validate_template_bindings' }, orchestrator).success).toBe(true)
    expect(
      executeCommand(
        {
          type: 'clear_template_bindings',
          bindingIds: [bindingId],
        },
        orchestrator
      ).success
    ).toBe(true)
    expect(useTemplateBindingStore.getState().registry?.bindings[0].value_state).toEqual({
      status: 'empty',
    })
    expect(orchestrator.getSection(sectionId)!.state.doc.textContent).toBe('Example Client')
  })

  it('enforces template and fill capabilities in the executor', () => {
    const orchestrator = createOrchestrator()
    useWordoAccessStore.setState({ canModifyTemplate: false, canFillBindings: false })
    expect(
      executeCommand(
        {
          type: 'create_template_binding',
          definition: {
            key: 'client.name',
            label: 'Client name',
            value_type: 'text',
            cardinality: 'scalar',
            required: false,
          },
        },
        orchestrator
      )
    ).toMatchObject({ success: false, error: 'canModifyTemplate is required' })
    expect(
      executeCommand(
        {
          type: 'fill_template_bindings',
          values: {},
          updatedBy: 'agent:test',
        },
        orchestrator
      )
    ).toMatchObject({ success: false, error: 'canFillBindings is required' })
  })

  it('assigns a fresh placement identity on paste and diagnoses an ordinary deletion', () => {
    const sectionId = 'sec_binding_copy'
    const blockId = 'blk_binding_copy'
    const bindingId = 'bnd_c15efea4-36c4-4a5f-aeee-67951f4d9814' as const
    const targetId = 'tgt_6465ed52-8278-4196-9cf4-c513ed0b334a' as const
    const nodeId = 'wbn_225b2237-6ea5-46fd-bcfe-d488e966a2d4' as const
    const bindingNode = wordoSchema.nodes.template_binding_inline.create({
      id: nodeId,
      bindingId,
      targetId,
    })
    const orchestrator = createOrchestrator()
    orchestrator.createSection(
      sectionId,
      wordoSchema.nodes.doc.create(null, [
        wordoSchema.nodes.paragraph.create({ id: blockId }, [
          wordoSchema.text('Client: '),
          bindingNode,
        ]),
      ])
    )
    const registry = {
      contract_version: '1.0.0' as const,
      registry_id: 'tbr_62e89bea-4a8f-493e-ae7b-698ed2bdb302' as const,
      bindings: [
        {
          binding_id: bindingId,
          key: 'client.name',
          label: 'Client name',
          value_type: 'text' as const,
          cardinality: 'scalar' as const,
          required: false,
          value_state: { status: 'empty' as const },
        },
      ],
      targets: [
        {
          target_id: targetId,
          binding_id: bindingId,
          surface: 'wordo' as const,
          locator: { kind: 'inline_node' as const, section_id: sectionId, node_id: nodeId },
        },
      ],
    }
    const original = orchestrator.getSection(sectionId)!.state.doc
    useTemplateBindingStore.getState().load(registry, {
      expectedSurface: 'wordo',
      locatorIndex: buildWordoBindingLocatorIndex({
        sections: [{ sectionId, pmDocJson: original.toJSON() }],
      }),
    })
    const insertPos = 1 + original.firstChild!.content.size
    orchestrator.applyTransaction(
      sectionId,
      orchestrator.getSection(sectionId)!.state.tr.insert(insertPos, bindingNode)
    )
    const pasted = orchestrator.getSection(sectionId)!.state.doc
    const placements: Array<{ pos: number; nodeId: string; targetId: string }> = []
    pasted.descendants((node, pos) => {
      if (node.type.name === 'template_binding_inline') {
        placements.push({
          pos,
          nodeId: String(node.attrs.id),
          targetId: String(node.attrs.targetId),
        })
      }
      return true
    })
    expect(placements).toHaveLength(2)
    expect(new Set(placements.map(item => item.nodeId)).size).toBe(2)
    expect(new Set(placements.map(item => item.targetId)).size).toBe(2)
    expect(useTemplateBindingStore.getState().registry?.targets).toHaveLength(2)

    const copied = placements[1]
    orchestrator.applyTransaction(
      sectionId,
      orchestrator.getSection(sectionId)!.state.tr.delete(copied.pos, copied.pos + 1)
    )
    const afterDelete = orchestrator.getSection(sectionId)!.state.doc
    const report = useTemplateBindingStore.getState().setLocatorIndex(
      buildWordoBindingLocatorIndex({
        sections: [{ sectionId, pmDocJson: afterDelete.toJSON() }],
      })
    )
    expect(useTemplateBindingStore.getState().registry?.targets).toHaveLength(2)
    expect(
      report.diagnostics.some(
        item => item.code === 'binding.target_orphaned' && item.target_id === copied.targetId
      )
    ).toBe(true)
  })
})
