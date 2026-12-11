import type { Node as PmNode } from 'prosemirror-model'
import { Plugin } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { useTemplateBindingStore } from '../../../platform/template-bindings/store'
import {
  createTemplateBindingId,
  getTemplateBindingDisplay,
  getTemplateBindingEffectiveStatus,
} from '../../../platform/template-bindings/validator'
import type {
  WordoBindingNodeId,
  WordoTemplateBindingTargetV1,
} from '../../../platform/template-bindings/types'
import { TEMPLATE_BINDING_SELECTED_EVENT } from './TemplateBindingNodeView'

const BINDING_NODE_TYPES = new Set(['template_binding_inline', 'template_binding_block'])

interface BindingNodeEntry {
  node: PmNode
  pos: number
}

interface BindingAnchorEntry extends BindingNodeEntry {
  edge: 'start' | 'end'
  targetId: string
}

const rangeWidgetCleanup = new WeakMap<HTMLElement, () => void>()

function collectBindingNodes(doc: PmNode): BindingNodeEntry[] {
  const entries: BindingNodeEntry[] = []
  doc.descendants((node, pos) => {
    if (BINDING_NODE_TYPES.has(node.type.name)) entries.push({ node, pos })
    return true
  })
  return entries
}

function collectBindingAnchors(doc: PmNode): BindingAnchorEntry[] {
  const entries: BindingAnchorEntry[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'template_binding_anchor') return true
    const edge = node.attrs.edge === 'end' ? 'end' : 'start'
    entries.push({ node, pos, edge, targetId: String(node.attrs.targetId || '') })
    return true
  })
  return entries
}

function renderRangeWidget(dom: HTMLElement, bindingId: string, targetId: string): void {
  const state = useTemplateBindingStore.getState()
  const definition = state.registry?.bindings.find(binding => binding.binding_id === bindingId)
  const target = state.registry?.targets.find(candidate => candidate.target_id === targetId)
  dom.className = 'wordo-template-binding wordo-template-binding--range'
  dom.dataset.bindingId = bindingId
  dom.dataset.bindingTargetId = targetId
  dom.setAttribute('role', 'button')
  dom.setAttribute('tabindex', '0')
  if (!definition || !target) {
    dom.dataset.bindingStatus = 'orphaned'
    dom.dataset.bindingPlaceholder = 'true'
    dom.textContent = `[Missing binding: ${bindingId || targetId || 'unknown'}]`
    dom.title = 'binding.target_orphaned'
    dom.setAttribute('aria-label', 'Invalid template binding')
    return
  }
  const display = getTemplateBindingDisplay(definition, target)
  const effectiveStatus = getTemplateBindingEffectiveStatus(definition, state.report)
  dom.dataset.bindingStatus = effectiveStatus
  dom.dataset.bindingPlaceholder = String(display.isPlaceholder)
  dom.textContent = display.text
  dom.title = `${definition.label} · ${definition.key} · ${effectiveStatus}`
  dom.setAttribute('aria-label', `${definition.label}: ${effectiveStatus}`)
}

function createRangeWidget(bindingId: string, targetId: string): HTMLElement {
  const dom = document.createElement('span')
  const select = (event: Event) => {
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    window.dispatchEvent(
      new CustomEvent(TEMPLATE_BINDING_SELECTED_EVENT, {
        detail: {
          binding_id: bindingId,
          target_id: targetId,
          effective_status: getTemplateBindingEffectiveStatus(
            useTemplateBindingStore
              .getState()
              .registry?.bindings.find(binding => binding.binding_id === bindingId) ?? {
              binding_id: bindingId as WordoTemplateBindingTargetV1['binding_id'],
              key: 'invalid',
              label: 'Invalid binding',
              value_type: 'text',
              cardinality: 'scalar',
              required: false,
              value_state: { status: 'empty' },
            },
            useTemplateBindingStore.getState().report
          ),
        },
      })
    )
  }
  dom.addEventListener('click', select)
  dom.addEventListener('keydown', select)
  renderRangeWidget(dom, bindingId, targetId)
  const unsubscribe = useTemplateBindingStore.subscribe(() =>
    renderRangeWidget(dom, bindingId, targetId)
  )
  rangeWidgetCleanup.set(dom, () => {
    unsubscribe()
    dom.removeEventListener('click', select)
    dom.removeEventListener('keydown', select)
  })
  return dom
}

export function buildTemplateBindingRangeDecorations(
  doc: PmNode,
  sectionId: string
): DecorationSet {
  const registry = useTemplateBindingStore.getState().registry
  if (!registry) return DecorationSet.empty
  const anchors = collectBindingAnchors(doc)
  const decorations: Decoration[] = []
  registry.targets
    .filter(
      (target): target is WordoTemplateBindingTargetV1 =>
        target.surface === 'wordo' &&
        target.locator.kind === 'range' &&
        target.locator.section_id === sectionId
    )
    .forEach(target => {
      if (target.locator.kind !== 'range') return
      const locator = target.locator
      const start = anchors.find(entry => entry.node.attrs.id === locator.start_anchor_id)
      const end = anchors.find(entry => entry.node.attrs.id === locator.end_anchor_id)
      if (
        !start ||
        !end ||
        start.pos >= end.pos ||
        start.edge !== 'start' ||
        end.edge !== 'end' ||
        start.targetId !== target.target_id ||
        end.targetId !== target.target_id ||
        doc.resolve(start.pos).parent !== doc.resolve(end.pos).parent
      )
        return
      const definition = registry.bindings.find(binding => binding.binding_id === target.binding_id)
      if (!definition) return
      decorations.push(
        Decoration.widget(
          start.pos + start.node.nodeSize,
          () => createRangeWidget(definition.binding_id, target.target_id),
          {
            key: `template-binding-range:${target.target_id}`,
            side: -1,
            destroy: node => {
              if (node instanceof HTMLElement) rangeWidgetCleanup.get(node)?.()
            },
          }
        )
      )
      const contentFrom = start.pos + start.node.nodeSize
      if (contentFrom < end.pos) {
        decorations.push(
          Decoration.inline(contentFrom, end.pos, {
            class: 'wordo-template-binding-range-content',
            'aria-hidden': 'true',
          })
        )
      }
    })
  return DecorationSet.create(doc, decorations)
}

function targetMatchesPlacement(
  target: WordoTemplateBindingTargetV1 | undefined,
  sectionId: string,
  nodeId: string,
  kind: 'inline_node' | 'block_node'
): boolean {
  return Boolean(
    target &&
    target.surface === 'wordo' &&
    target.locator.kind === kind &&
    target.locator.section_id === sectionId &&
    target.locator.node_id === nodeId
  )
}

/**
 * Keeps pasted binding placements from reusing the source node/target identity.
 * The copied placement deliberately reuses the binding definition but receives
 * new `wbn_` and `tgt_` IDs. Deletions are not silently repaired: an external
 * or ordinary structural deletion leaves an explicit orphan diagnostic until
 * the user chooses repair/detach in the inspector.
 */
export function buildTemplateBindingIdentityPlugin(sectionId: string) {
  return new Plugin({
    props: {
      decorations(state) {
        return buildTemplateBindingRangeDecorations(state.doc, sectionId)
      },
    },
    appendTransaction(transactions, _oldState, newState) {
      if (!sectionId || !transactions.some(transaction => transaction.docChanged)) return null
      if (transactions.some(transaction => transaction.getMeta('templateBindingExplicitRemove')))
        return null
      const registry = useTemplateBindingStore.getState().registry
      if (!registry) return null

      const seenNodeIds = new Set<string>()
      const seenTargetIds = new Set<string>()
      const pending: Array<{ pos: number; attrs: Record<string, unknown> }> = []

      collectBindingNodes(newState.doc).forEach(({ node, pos }) => {
        const bindingId = String(node.attrs.bindingId || '')
        if (!registry.bindings.some(binding => binding.binding_id === bindingId)) return
        const nodeId = String(node.attrs.id || '')
        const targetId = String(node.attrs.targetId || '')
        const kind = node.type.name === 'template_binding_block' ? 'block_node' : 'inline_node'
        const existingTarget = registry.targets.find(target => target.target_id === targetId)
        const placementMatches =
          existingTarget?.surface === 'wordo' &&
          targetMatchesPlacement(existingTarget, sectionId, nodeId, kind) &&
          !seenNodeIds.has(nodeId) &&
          !seenTargetIds.has(targetId)

        if (placementMatches) {
          seenNodeIds.add(nodeId)
          seenTargetIds.add(targetId)
          return
        }

        const nextNodeId = createTemplateBindingId('wbn')
        const nextTargetId = createTemplateBindingId('tgt')
        try {
          useTemplateBindingStore.getState().insertTarget({
            target_id: nextTargetId as WordoTemplateBindingTargetV1['target_id'],
            binding_id: bindingId as WordoTemplateBindingTargetV1['binding_id'],
            surface: 'wordo',
            locator: {
              kind,
              section_id: sectionId,
              node_id: nextNodeId as WordoBindingNodeId,
            },
          })
          pending.push({
            pos,
            attrs: {
              ...node.attrs,
              id: nextNodeId,
              targetId: nextTargetId,
            },
          })
          seenNodeIds.add(nextNodeId)
          seenTargetIds.add(nextTargetId)
        } catch {
          // Keep the copied node intact. Runtime validation will expose it as an
          // orphan rather than silently dropping or guessing its identity.
        }
      })

      const anchors = collectBindingAnchors(newState.doc)
      registry.targets
        .filter(
          (target): target is WordoTemplateBindingTargetV1 =>
            target.surface === 'wordo' &&
            target.locator.kind === 'range' &&
            target.locator.section_id === sectionId
        )
        .forEach(target => {
          if (target.locator.kind !== 'range') return
          const locator = target.locator
          const candidates = anchors.filter(anchor => anchor.targetId === target.target_id)
          const originalStart = candidates.find(
            anchor => anchor.edge === 'start' && anchor.node.attrs.id === locator.start_anchor_id
          )
          const originalEnd = candidates.find(
            anchor =>
              anchor.edge === 'end' &&
              anchor.node.attrs.id === locator.end_anchor_id &&
              (!originalStart || anchor.pos > originalStart.pos)
          )
          const retainedPositions = new Set(
            [originalStart?.pos, originalEnd?.pos].filter(
              (position): position is number => typeof position === 'number'
            )
          )
          const copied = candidates
            .filter(anchor => !retainedPositions.has(anchor.pos))
            .sort((left, right) => left.pos - right.pos)
          for (let index = 0; index < copied.length; index += 1) {
            const start = copied[index]
            if (start.edge !== 'start') continue
            const endIndex = copied.findIndex(
              (candidate, candidateIndex) =>
                candidateIndex > index && candidate.edge === 'end' && candidate.pos > start.pos
            )
            if (endIndex < 0) continue
            const end = copied[endIndex]
            const nextStartId = createTemplateBindingId('wbn') as WordoBindingNodeId
            const nextEndId = createTemplateBindingId('wbn') as WordoBindingNodeId
            const nextTargetId = createTemplateBindingId(
              'tgt'
            ) as WordoTemplateBindingTargetV1['target_id']
            const parent = newState.doc.resolve(start.pos).parent
            const blockId = typeof parent.attrs.id === 'string' ? parent.attrs.id : ''
            if (!blockId || parent !== newState.doc.resolve(end.pos).parent) continue
            try {
              useTemplateBindingStore.getState().insertTarget({
                target_id: nextTargetId,
                binding_id: target.binding_id,
                surface: 'wordo',
                locator: {
                  kind: 'range',
                  section_id: sectionId,
                  block_id: blockId,
                  start_anchor_id: nextStartId,
                  end_anchor_id: nextEndId,
                },
              })
              pending.push({
                pos: start.pos,
                attrs: { ...start.node.attrs, id: nextStartId, targetId: nextTargetId },
              })
              pending.push({
                pos: end.pos,
                attrs: { ...end.node.attrs, id: nextEndId, targetId: nextTargetId },
              })
              copied.splice(endIndex, 1)
            } catch {
              // An incomplete copied range remains visible through validation
              // as an ambiguous/orphaned target rather than being discarded.
            }
          }
        })

      if (pending.length === 0) return null
      const transaction = newState.tr
      pending.forEach(({ pos, attrs }) => transaction.setNodeMarkup(pos, undefined, attrs))
      transaction.setMeta('templateBindingIdentityPlugin', true)
      return transaction
    },
  })
}
