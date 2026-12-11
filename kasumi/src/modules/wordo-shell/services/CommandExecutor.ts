// ============================================================
// KASUMI WORDO — Command Executor
// Dispatches WordoCommand objects to real PM transactions.
// All user and AI mutations go through here — never direct PM.
// Register with platform command bus in WordoShellRoute.
// ============================================================

import { wordoSchema } from '../editor/schema'
import { createLogger } from '../editor/logger'
import type { LayoutOrchestrator } from '../editor/LayoutOrchestrator'
import type { WordoCommand, WordoCommandResult } from '../types/commands'
import {
  createDocumentWarning,
  createOperationId,
  type AnyBlock,
  type ParagraphBlock,
  type HeadingBlock,
  type Run,
} from '../types/document'
import { useTemplateBindingStore } from '../../../platform/template-bindings/store'
import {
  buildWordoBindingLocatorIndex,
  createTemplateBindingId,
} from '../../../platform/template-bindings/validator'
import type { BindingTargetId, WordoBindingNodeId } from '../../../platform/template-bindings/types'
import { useWordoAccessStore } from '../stores/useWordoAccessStore'

const log = createLogger('Cmd')

export interface ExecuteResult {
  success: boolean
  error?: string
  commandResult?: WordoCommandResult
  data?: unknown
}

// ── Block → PM node conversion ────────────────────────────────

function blockToNode(block: AnyBlock) {
  switch (block.type) {
    case 'paragraph': {
      const b = block as ParagraphBlock
      const content =
        b.content.length > 0
          ? b.content.map(span => {
              const marks = span.marks.flatMap(m => {
                const markType = wordoSchema.marks[m.type]
                return markType ? [markType.create(m.attrs)] : []
              })
              return wordoSchema.text(span.text, marks)
            })
          : [wordoSchema.text(' ')]
      return wordoSchema.nodes.paragraph.create({ id: block.id ?? null }, content)
    }
    case 'heading': {
      const b = block as HeadingBlock
      const content =
        b.content.length > 0
          ? b.content.map(span => wordoSchema.text(span.text))
          : [wordoSchema.text(' ')]
      return wordoSchema.nodes.heading.create({ level: b.level, id: block.id ?? null }, content)
    }
    default:
      return wordoSchema.nodes.paragraph.create(null, [wordoSchema.text(`[${block.type}]`)])
  }
}

function runsToPmContent(runs: Run[]) {
  if (runs.length === 0) return [wordoSchema.text(' ')]

  return runs.map(run => {
    const marks = run.marks.flatMap(mark => {
      switch (mark.type) {
        case 'link':
          return mark.attrs?.href ? [wordoSchema.marks.link.create({ href: mark.attrs.href })] : []
        case 'superscript':
          return [wordoSchema.marks.superscript.create()]
        case 'subscript':
          return [wordoSchema.marks.subscript.create()]
        case 'underline':
          return [wordoSchema.marks.underline.create()]
        case 'strikethrough':
          return [wordoSchema.marks.strikethrough.create()]
        case 'bold':
        case 'italic':
        case 'code': {
          const markType = wordoSchema.marks[mark.type]
          return markType ? [markType.create()] : []
        }
        default:
          return []
      }
    })

    if (run.charFormat?.color) {
      marks.push(wordoSchema.marks.font_color.create({ color: String(run.charFormat.color) }))
    }
    if (run.charFormat?.fontSize) {
      marks.push(wordoSchema.marks.font_size.create({ size: String(run.charFormat.fontSize) }))
    }
    return wordoSchema.text(run.text, marks)
  })
}

function textToPmContent(text: string) {
  return [wordoSchema.text(text.length > 0 ? text : ' ')]
}

// ── Find block position in a section ─────────────────────────

function findBlockPos(
  state: import('prosemirror-state').EditorState,
  blockId: string
): number | null {
  let found: number | null = null
  state.doc.forEach((node, pos) => {
    if (node.attrs?.id === blockId) found = pos
  })
  return found
}

function makeCommandResult(
  command: WordoCommand,
  changedObjectIds: string[],
  overrides: Partial<WordoCommandResult> = {}
): WordoCommandResult {
  return {
    operationId: command.operationId ?? createOperationId(),
    changedObjectIds,
    layoutImpact: 'local',
    warnings: [],
    idMapping: [],
    ...overrides,
  }
}

function toParagraphCssValue(
  value: string | number | undefined,
  unit = 'pt'
): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value === 'number') return `${value}${unit}`
  return value
}

function toIndentLeft(indentLevel: number | undefined): string | null | undefined {
  if (indentLevel === undefined) return undefined
  return `${indentLevel * 18}pt`
}

// ── Command handlers ──────────────────────────────────────────

function handleInsertBlock(
  cmd: Extract<WordoCommand, { type: 'insert_block' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  const inst = orch.getSection(cmd.sectionId)
  if (!inst) return { success: false, error: `section not found: ${cmd.sectionId}` }

  const newNode = blockToNode(cmd.block)
  let insertPos: number

  if (cmd.afterBlockId === null) {
    insertPos = 0
  } else {
    const afterPos = findBlockPos(inst.state, cmd.afterBlockId)
    if (afterPos === null)
      return { success: false, error: `afterBlock not found: ${cmd.afterBlockId}` }
    insertPos = afterPos + inst.state.doc.nodeAt(afterPos)!.nodeSize
  }

  const tr = inst.state.tr.insert(insertPos, newNode)
  tr.setMeta('addToHistory', true)
  orch.applyTransaction(cmd.sectionId, tr)
  log.info('insert-block-ok', {
    sectionId: cmd.sectionId,
    blockType: cmd.block.type,
    blockId: cmd.block.id,
  })
  return { success: true, commandResult: makeCommandResult(cmd, [cmd.block.id, cmd.sectionId]) }
}

function handleDeleteBlock(
  cmd: Extract<WordoCommand, { type: 'delete_block' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  const inst = orch.getSection(cmd.sectionId)
  if (!inst) return { success: false, error: `section not found: ${cmd.sectionId}` }

  const pos = findBlockPos(inst.state, cmd.blockId)
  if (pos === null) return { success: false, error: `block not found: ${cmd.blockId}` }

  const node = inst.state.doc.nodeAt(pos)!
  const tr = inst.state.tr.delete(pos, pos + node.nodeSize)
  tr.setMeta('addToHistory', true)
  orch.applyTransaction(cmd.sectionId, tr)
  log.info('delete-block-ok', { sectionId: cmd.sectionId, blockId: cmd.blockId })
  return { success: true, commandResult: makeCommandResult(cmd, [cmd.blockId, cmd.sectionId]) }
}

function handleRewriteBlock(
  cmd: Extract<WordoCommand, { type: 'rewrite_block' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  const inst = orch.getSection(cmd.sectionId)
  if (!inst) return { success: false, error: `section not found: ${cmd.sectionId}` }

  const pos = findBlockPos(inst.state, cmd.blockId)
  if (pos === null) return { success: false, error: `block not found: ${cmd.blockId}` }

  const node = inst.state.doc.nodeAt(pos)!
  const newContent = textToPmContent(cmd.newText)
  const newNode = node.type.create(node.attrs, newContent)
  const tr = inst.state.tr.replaceWith(pos, pos + node.nodeSize, newNode)
  tr.setMeta('addToHistory', true)
  orch.applyTransaction(cmd.sectionId, tr)
  log.info('rewrite-block-ok', {
    sectionId: cmd.sectionId,
    blockId: cmd.blockId,
    textLength: cmd.newText.length,
  })
  return { success: true, commandResult: makeCommandResult(cmd, [cmd.blockId, cmd.sectionId]) }
}

function handleUpdateBlock(
  cmd: Extract<WordoCommand, { type: 'update_block' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  const inst = orch.getSection(cmd.sectionId)
  if (!inst) return { success: false, error: `section not found: ${cmd.sectionId}` }

  const pos = findBlockPos(inst.state, cmd.blockId)
  if (pos === null) return { success: false, error: `block not found: ${cmd.blockId}` }

  const node = inst.state.doc.nodeAt(pos)
  if (!node) return { success: false, error: `block not found: ${cmd.blockId}` }

  const patch = cmd.patch ?? {}
  const unsupportedWarnings = []
  const nextAttrs = { ...node.attrs }

  if (patch.alignment !== undefined) nextAttrs.textAlign = patch.alignment
  if (patch.lineSpacing !== undefined)
    nextAttrs.lineSpacing = toParagraphCssValue(patch.lineSpacing, '')
  if (patch.spaceBefore !== undefined)
    nextAttrs.spaceBefore = toParagraphCssValue(patch.spaceBefore)
  if (patch.spaceAfter !== undefined) nextAttrs.spaceAfter = toParagraphCssValue(patch.spaceAfter)
  if (patch.indentLevel !== undefined) nextAttrs.indentLeft = toIndentLeft(patch.indentLevel)
  if (patch.pageBreakBefore !== undefined) nextAttrs.pageBreakBefore = patch.pageBreakBefore
  if (patch.level !== undefined) {
    if (node.type.name === 'heading') nextAttrs.level = patch.level
    else {
      unsupportedWarnings.push(
        createDocumentWarning(
          'update_block.level_ignored',
          'Heading level patch only applies to heading blocks.',
          { objectId: cmd.blockId }
        )
      )
    }
  }
  if (patch.styleId !== undefined) {
    unsupportedWarnings.push(
      createDocumentWarning(
        'update_block.style_id_ignored',
        'styleId patch is not yet wired into ProseMirror attrs.',
        { objectId: cmd.blockId }
      )
    )
  }
  if (patch.layoutProps !== undefined) {
    unsupportedWarnings.push(
      createDocumentWarning(
        'update_block.layout_props_ignored',
        'layoutProps patch is not yet wired into ProseMirror attrs.',
        { objectId: cmd.blockId }
      )
    )
  }
  if (patch.listType !== undefined) {
    unsupportedWarnings.push(
      createDocumentWarning(
        'update_block.list_type_ignored',
        'listType patch requires list structure conversion and is not implemented yet.',
        { objectId: cmd.blockId }
      )
    )
  }

  const nextContent = patch.content
    ? runsToPmContent(patch.content)
    : patch.text !== undefined
      ? textToPmContent(patch.text)
      : node.content

  const replacement = node.type.create(nextAttrs, nextContent, node.marks)
  const tr = inst.state.tr.replaceWith(pos, pos + node.nodeSize, replacement)
  tr.setMeta('addToHistory', true)
  orch.applyTransaction(cmd.sectionId, tr)

  log.info('update-block-ok', {
    sectionId: cmd.sectionId,
    blockId: cmd.blockId,
    patchedKeys: Object.keys(patch),
  })

  return {
    success: true,
    commandResult: makeCommandResult(cmd, [cmd.blockId, cmd.sectionId], {
      warnings: unsupportedWarnings,
    }),
  }
}

function handleApplyStyle(
  cmd: Extract<WordoCommand, { type: 'apply_style' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  // Style application is a future feature — log and acknowledge
  log.warn('apply-style-not-implemented', { styleId: cmd.styleId })
  return {
    success: false,
    error: 'apply_style not yet implemented',
    commandResult: makeCommandResult(cmd, [cmd.blockId, cmd.sectionId], {
      layoutImpact: 'none',
      warnings: [
        createDocumentWarning('apply_style_not_implemented', 'apply_style not yet implemented', {
          objectId: cmd.blockId,
          severity: 'warn',
        }),
      ],
    }),
  }
}

function bindingLocatorSnapshot(orch: LayoutOrchestrator): object {
  return {
    sections: orch.getSections().map(instance => ({
      sectionId: instance.sectionId,
      pmDocJson: instance.state.doc.toJSON(),
    })),
  }
}

function refreshBindingLocators(orch: LayoutOrchestrator): void {
  useTemplateBindingStore
    .getState()
    .setLocatorIndex(buildWordoBindingLocatorIndex(bindingLocatorSnapshot(orch)))
}

function requireTemplatePermission(kind: 'modify' | 'fill'): ExecuteResult | null {
  const access = useWordoAccessStore.getState()
  const allowed = kind === 'modify' ? access.canModifyTemplate : access.canFillBindings
  return allowed
    ? null
    : {
        success: false,
        error: kind === 'modify' ? 'canModifyTemplate is required' : 'canFillBindings is required',
      }
}

function handleCreateTemplateBinding(
  cmd: Extract<WordoCommand, { type: 'create_template_binding' }>
): ExecuteResult {
  const denied = requireTemplatePermission('modify')
  if (denied) return denied
  const definition = useTemplateBindingStore.getState().createDefinition(cmd.definition)
  return {
    success: true,
    data: definition,
    commandResult: makeCommandResult(cmd, [definition.binding_id], { layoutImpact: 'none' }),
  }
}

function handleUpdateTemplateBinding(
  cmd: Extract<WordoCommand, { type: 'update_template_binding' }>
): ExecuteResult {
  const denied = requireTemplatePermission('modify')
  if (denied) return denied
  useTemplateBindingStore.getState().updateDefinition(cmd.bindingId, cmd.patch)
  return { success: true, commandResult: makeCommandResult(cmd, [cmd.bindingId]) }
}

function handleInsertTemplateBindingTarget(
  cmd: Extract<WordoCommand, { type: 'insert_template_binding_target' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  const denied = requireTemplatePermission('modify')
  if (denied) return denied
  const instance = orch.getSection(cmd.sectionId)
  if (!instance) return { success: false, error: `section not found: ${cmd.sectionId}` }
  const bindingStore = useTemplateBindingStore.getState()
  const definition = bindingStore.registry?.bindings.find(
    binding => binding.binding_id === cmd.bindingId
  )
  if (!definition) return { success: false, error: `binding not found: ${cmd.bindingId}` }
  const placement =
    cmd.placement ??
    (definition.cardinality === 'table' || definition.cardinality === 'repeating'
      ? 'block'
      : 'inline')
  const nodeId = createTemplateBindingId('wbn') as WordoBindingNodeId
  const endNodeId =
    placement === 'range' ? (createTemplateBindingId('wbn') as WordoBindingNodeId) : undefined
  const targetId = createTemplateBindingId('tgt') as BindingTargetId
  try {
    let transaction = instance.state.tr
    if (placement === 'range' && endNodeId) {
      let from = instance.state.selection.from
      let to = instance.state.selection.to
      let blockId = String(instance.state.selection.$from.parent.attrs.id || '')
      if (cmd.blockId) {
        const blockPosition = findBlockPos(instance.state, cmd.blockId)
        if (blockPosition === null) throw new Error(`block not found: ${cmd.blockId}`)
        const block = instance.state.doc.nodeAt(blockPosition)
        if (!block?.isTextblock)
          throw new Error(`range target requires a text block: ${cmd.blockId}`)
        const startOffset = Math.max(0, Math.min(Number(cmd.offset ?? 0), block.content.size))
        const endOffset = Math.max(
          0,
          Math.min(Number(cmd.endOffset ?? startOffset), block.content.size)
        )
        from = blockPosition + 1 + startOffset
        to = blockPosition + 1 + endOffset
        blockId = String(block.attrs.id || cmd.blockId)
      } else if (
        instance.state.selection.empty ||
        instance.state.selection.$from.parent !== instance.state.selection.$to.parent ||
        !instance.state.selection.$from.parent.isTextblock
      ) {
        throw new Error('range target requires a non-empty selection inside one text block')
      }
      if (!blockId || from >= to) throw new Error('range target requires ordered stable boundaries')
      bindingStore.insertTarget({
        target_id: targetId,
        binding_id: definition.binding_id,
        surface: 'wordo',
        locator: {
          kind: 'range',
          section_id: cmd.sectionId,
          block_id: blockId,
          start_anchor_id: nodeId,
          end_anchor_id: endNodeId,
        },
      })
      const startAnchor = instance.state.schema.nodes.template_binding_anchor.create({
        id: nodeId,
        targetId,
        edge: 'start',
      })
      const endAnchor = instance.state.schema.nodes.template_binding_anchor.create({
        id: endNodeId,
        targetId,
        edge: 'end',
      })
      transaction = transaction.insert(to, endAnchor).insert(from, startAnchor)
    } else {
      const locatorKind = placement === 'block' ? 'block_node' : 'inline_node'
      bindingStore.insertTarget({
        target_id: targetId,
        binding_id: definition.binding_id,
        surface: 'wordo',
        locator: { kind: locatorKind, section_id: cmd.sectionId, node_id: nodeId },
      })
      const nodeType =
        placement === 'block'
          ? instance.state.schema.nodes.template_binding_block
          : instance.state.schema.nodes.template_binding_inline
      const node = nodeType.create({ id: nodeId, bindingId: definition.binding_id, targetId })
      let position = instance.state.selection.from
      if (cmd.blockId) {
        const blockPosition = findBlockPos(instance.state, cmd.blockId)
        if (blockPosition === null) throw new Error(`block not found: ${cmd.blockId}`)
        const block = instance.state.doc.nodeAt(blockPosition)
        if (!block) throw new Error(`block not found: ${cmd.blockId}`)
        position =
          placement === 'block'
            ? blockPosition + block.nodeSize
            : blockPosition +
              1 +
              Math.max(0, Math.min(Number(cmd.offset ?? block.content.size), block.content.size))
      } else if (placement === 'block') {
        position =
          instance.state.selection.$to.depth > 0
            ? instance.state.selection.$to.after(1)
            : instance.state.doc.content.size
      }
      transaction = transaction.insert(position, node)
    }
    transaction.setMeta('addToHistory', true)
    orch.applyTransaction(cmd.sectionId, transaction)
    refreshBindingLocators(orch)
  } catch (error) {
    if (
      useTemplateBindingStore
        .getState()
        .registry?.targets.some(target => target.target_id === targetId)
    ) {
      useTemplateBindingStore.getState().removeTarget(targetId)
    }
    throw error
  }
  return {
    success: true,
    data: {
      binding_id: definition.binding_id,
      target_id: targetId,
      node_id: nodeId,
      ...(endNodeId ? { end_node_id: endNodeId } : {}),
      placement,
    },
    commandResult: makeCommandResult(
      cmd,
      [definition.binding_id, targetId, nodeId, endNodeId, cmd.sectionId].filter(
        Boolean
      ) as string[]
    ),
  }
}

function handleRemoveTemplateBindingTarget(
  cmd: Extract<WordoCommand, { type: 'remove_template_binding_target' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  const denied = requireTemplatePermission('modify')
  if (denied) return denied
  const bindingStore = useTemplateBindingStore.getState()
  const target = bindingStore.registry?.targets.find(
    candidate => candidate.target_id === cmd.targetId
  )
  if (!target) return { success: false, error: `binding target not found: ${cmd.targetId}` }
  bindingStore.removeTarget(cmd.targetId)
  let removedNode = false
  orch.getSections().forEach(instance => {
    const positions: Array<{ pos: number; size: number }> = []
    instance.state.doc.descendants((node, pos) => {
      if (
        ['template_binding_inline', 'template_binding_block', 'template_binding_anchor'].includes(
          node.type.name
        ) &&
        node.attrs.targetId === cmd.targetId
      )
        positions.push({ pos, size: node.nodeSize })
      return true
    })
    if (positions.length === 0) return
    const transaction = instance.state.tr.setMeta('templateBindingExplicitRemove', true)
    positions
      .sort((left, right) => right.pos - left.pos)
      .forEach(({ pos, size }) => transaction.delete(pos, pos + size))
    transaction.setMeta('addToHistory', true)
    orch.applyTransaction(instance.sectionId, transaction)
    removedNode = true
  })
  refreshBindingLocators(orch)
  return {
    success: true,
    data: { removed_node: removedNode },
    commandResult: makeCommandResult(cmd, [target.binding_id, cmd.targetId]),
  }
}

function handleFillTemplateBindings(
  cmd: Extract<WordoCommand, { type: 'fill_template_bindings' }>
): ExecuteResult {
  const denied = requireTemplatePermission('fill')
  if (denied) return denied
  useTemplateBindingStore.getState().fill(cmd.values, cmd.updatedBy, cmd.updatedAt)
  return { success: true, commandResult: makeCommandResult(cmd, Object.keys(cmd.values)) }
}

function handleApplyTemplateBindingDefaults(
  cmd: Extract<WordoCommand, { type: 'apply_template_binding_defaults' }>
): ExecuteResult {
  const denied = requireTemplatePermission('fill')
  if (denied) return denied
  useTemplateBindingStore.getState().applyDefaults(cmd.bindingIds, cmd.updatedBy, cmd.updatedAt)
  const changed =
    cmd.bindingIds ??
    useTemplateBindingStore.getState().registry?.bindings.map(binding => binding.binding_id) ??
    []
  return { success: true, commandResult: makeCommandResult(cmd, changed) }
}

function handleClearTemplateBindings(
  cmd: Extract<WordoCommand, { type: 'clear_template_bindings' }>
): ExecuteResult {
  const denied = requireTemplatePermission('fill')
  if (denied) return denied
  useTemplateBindingStore.getState().clear(cmd.bindingIds)
  const changed =
    cmd.bindingIds ??
    useTemplateBindingStore.getState().registry?.bindings.map(binding => binding.binding_id) ??
    []
  return { success: true, commandResult: makeCommandResult(cmd, changed) }
}

function handleValidateTemplateBindings(
  cmd: Extract<WordoCommand, { type: 'validate_template_bindings' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  refreshBindingLocators(orch)
  const report = useTemplateBindingStore.getState().validate()
  return {
    success: report.valid,
    ...(report.valid ? {} : { error: 'template binding validation failed' }),
    data: report,
    commandResult: makeCommandResult(cmd, [], { layoutImpact: 'none' }),
  }
}

function legacyBindingKey(fieldId: string): string {
  const segment = fieldId
    .toLowerCase()
    .replace(/[^a-z0-9_]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
  return `legacy.${/^[a-z]/u.test(segment) ? segment : `field_${segment || 'value'}`}`.slice(0, 128)
}

// COMPAT_SHIM: wordo-legacy-data-binding-command-alias
function handleLegacyInsertDataBinding(
  cmd: Extract<WordoCommand, { type: 'insert_data_binding' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  const denied = requireTemplatePermission('modify')
  if (denied) return denied
  const sourceObjectId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/u.test(cmd.sourceObjectId)
    ? cmd.sourceObjectId
    : undefined
  const fieldId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/u.test(cmd.fieldId) ? cmd.fieldId : undefined
  const created = useTemplateBindingStore.getState().createDefinition({
    key: legacyBindingKey(cmd.fieldId),
    label: cmd.fieldId || 'Legacy binding',
    value_type: 'text',
    cardinality: 'scalar',
    required: false,
    fallback_value: cmd.fallbackText,
    source_ref: {
      provider: 'legacy',
      ...(sourceObjectId ? { object_id: sourceObjectId } : {}),
      ...(fieldId ? { field_id: fieldId } : {}),
    },
  })
  const inserted = handleInsertTemplateBindingTarget(
    {
      type: 'insert_template_binding_target',
      sectionId: cmd.sectionId,
      bindingId: created.binding_id,
      placement: 'block',
      blockId: cmd.afterBlockId ?? undefined,
      fromAI: cmd.fromAI,
      operationId: cmd.operationId,
    },
    orch
  )
  if (!inserted.success) {
    useTemplateBindingStore.getState().removeDefinition(created.binding_id, { removeTargets: true })
    return inserted
  }
  return {
    ...inserted,
    commandResult: makeCommandResult(
      cmd,
      inserted.commandResult?.changedObjectIds ?? [created.binding_id],
      {
        warnings: [
          createDocumentWarning(
            'binding.legacy_command_deprecated',
            'insert_data_binding is deprecated; use create_template_binding and insert_template_binding_target.',
            { severity: 'warn', objectId: created.binding_id }
          ),
        ],
      }
    ),
  }
}

function handleLegacyRefreshDataBinding(
  cmd: Extract<WordoCommand, { type: 'refresh_data_binding' }>,
  orch: LayoutOrchestrator
): ExecuteResult {
  const validated = handleValidateTemplateBindings(
    {
      type: 'validate_template_bindings',
      fromAI: cmd.fromAI,
      operationId: cmd.operationId,
    },
    orch
  )
  return {
    ...validated,
    commandResult: makeCommandResult(cmd, validated.commandResult?.changedObjectIds ?? [], {
      layoutImpact: 'none',
      warnings: [
        createDocumentWarning(
          'binding.legacy_command_deprecated',
          'refresh_data_binding is deprecated; binding values are projected from Template Binding Contract v1.',
          { severity: 'warn', objectId: cmd.blockId }
        ),
      ],
    }),
  }
}

// ── Main dispatcher ───────────────────────────────────────────

export function executeCommand(
  command: WordoCommand,
  orchestrator: LayoutOrchestrator
): ExecuteResult {
  const label = command.fromAI ? '[AI]' : '[user]'
  log.info('execute', { type: command.type, source: label, desc: (command as any).description })

  let result: ExecuteResult

  try {
    switch (command.type) {
      case 'insert_block':
        result = handleInsertBlock(command, orchestrator)
        break
      case 'delete_block':
        result = handleDeleteBlock(command, orchestrator)
        break
      case 'rewrite_block':
        result = handleRewriteBlock(command, orchestrator)
        break
      case 'apply_style':
        result = handleApplyStyle(command, orchestrator)
        break
      // Layout commands — delegate to store actions directly
      case 'set_watermark':
      case 'set_page_style':
      case 'set_header':
      case 'set_footer':
        log.warn('layout-command-needs-store', {
          type: command.type,
          hint: 'call store action directly',
        })
        result = { success: false, error: `${command.type}: dispatch to store instead` }
        break
      case 'insert_section':
      case 'delete_section':
        log.warn('section-command-needs-store', { type: command.type })
        result = { success: false, error: `${command.type}: dispatch to store instead` }
        break
      case 'update_block':
        result = handleUpdateBlock(command, orchestrator)
        break
      case 'create_template_binding':
        result = handleCreateTemplateBinding(command)
        break
      case 'update_template_binding':
        result = handleUpdateTemplateBinding(command)
        break
      case 'insert_template_binding_target':
        result = handleInsertTemplateBindingTarget(command, orchestrator)
        break
      case 'remove_template_binding_target':
        result = handleRemoveTemplateBindingTarget(command, orchestrator)
        break
      case 'fill_template_bindings':
        result = handleFillTemplateBindings(command)
        break
      case 'apply_template_binding_defaults':
        result = handleApplyTemplateBindingDefaults(command)
        break
      case 'clear_template_bindings':
        result = handleClearTemplateBindings(command)
        break
      case 'validate_template_bindings':
        result = handleValidateTemplateBindings(command, orchestrator)
        break
      case 'insert_data_binding':
        result = handleLegacyInsertDataBinding(command, orchestrator)
        break
      case 'refresh_data_binding':
        result = handleLegacyRefreshDataBinding(command, orchestrator)
        break
      default:
        log.warn('unknown-command', { type: (command as any).type })
        result = { success: false, error: `unknown command type: ${(command as any).type}` }
    }
  } catch (e) {
    const error = (e as Error).message
    log.error('execute-threw', { type: command.type, error })
    result = { success: false, error }
  }

  if (result.success) {
    log.info('execute-ok', { type: command.type })
  } else {
    log.error('execute-failed', { type: command.type, error: result.error })
  }

  return result
}
