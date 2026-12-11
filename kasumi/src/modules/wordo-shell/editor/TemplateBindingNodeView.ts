import type { Node as PmNode } from 'prosemirror-model'
import { NodeSelection } from 'prosemirror-state'
import type { EditorView, NodeView } from 'prosemirror-view'
import { useTemplateBindingStore } from '../../../platform/template-bindings/store'
import {
  getTemplateBindingDisplay,
  getTemplateBindingEffectiveStatus,
} from '../../../platform/template-bindings/validator'

export const TEMPLATE_BINDING_SELECTED_EVENT = 'kasumi:template-binding-selected'

export class TemplateBindingNodeView implements NodeView {
  dom: HTMLElement
  private node: PmNode
  private readonly view: EditorView
  private readonly getPos: () => number | undefined
  private unsubscribe: () => void

  constructor(node: PmNode, view: EditorView, getPos: () => number | undefined) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.dom = document.createElement(node.type.name === 'template_binding_block' ? 'div' : 'span')
    this.dom.contentEditable = 'false'
    this.dom.addEventListener('click', this.handleClick)
    this.dom.addEventListener('keydown', this.handleKeyDown)
    this.unsubscribe = useTemplateBindingStore.subscribe(() => this.render())
    this.render()
  }

  private handleClick = (event: Event): void => {
    event.preventDefault()
    const position = this.getPos()
    if (typeof position === 'number') {
      this.view.dispatch(
        this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, position))
      )
      this.view.focus()
    }
    const { bindingId, targetId } = this.node.attrs as { bindingId: string; targetId: string }
    const state = useTemplateBindingStore.getState()
    const definition = state.registry?.bindings.find(binding => binding.binding_id === bindingId)
    if (!definition) return
    window.dispatchEvent(
      new CustomEvent(TEMPLATE_BINDING_SELECTED_EVENT, {
        detail: {
          binding_id: bindingId,
          target_id: targetId,
          effective_status: getTemplateBindingEffectiveStatus(definition, state.report),
        },
      })
    )
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    this.handleClick(event)
  }

  private render(): void {
    const { id, bindingId, targetId } = this.node.attrs as {
      id: string
      bindingId: string
      targetId: string
    }
    const state = useTemplateBindingStore.getState()
    const definition = state.registry?.bindings.find(binding => binding.binding_id === bindingId)
    const target = state.registry?.targets.find(candidate => candidate.target_id === targetId)
    const isBlock = this.node.type.name === 'template_binding_block'
    this.dom.className = `wordo-template-binding wordo-template-binding--${isBlock ? 'block' : 'inline'}`
    this.dom.dataset.bindingNodeId = id
    this.dom.dataset.bindingId = bindingId
    this.dom.dataset.bindingTargetId = targetId
    this.dom.setAttribute(
      isBlock ? 'data-template-binding-block' : 'data-template-binding-inline',
      'true'
    )
    if (!definition || !target) {
      this.dom.dataset.bindingStatus = 'orphaned'
      this.dom.textContent = `[Missing binding: ${bindingId || targetId || 'unknown'}]`
      this.dom.title = 'binding.target_orphaned'
      this.dom.setAttribute('role', 'alert')
      return
    }
    const display = getTemplateBindingDisplay(definition, target)
    const effectiveStatus = getTemplateBindingEffectiveStatus(definition, state.report)
    this.dom.dataset.bindingStatus = effectiveStatus
    this.dom.dataset.bindingPlaceholder = String(display.isPlaceholder)
    this.dom.textContent = display.text
    this.dom.title = `${definition.label} · ${definition.key} · ${effectiveStatus}`
    this.dom.setAttribute('role', 'button')
    this.dom.setAttribute('tabindex', '0')
    this.dom.setAttribute('aria-label', `${definition.label}: ${effectiveStatus}`)
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.render()
    return true
  }

  selectNode(): void {
    this.dom.classList.add('ProseMirror-selectednode')
  }

  deselectNode(): void {
    this.dom.classList.remove('ProseMirror-selectednode')
  }

  stopEvent(event: Event): boolean {
    return event.type === 'click' || event.type === 'mousedown' || event.type === 'keydown'
  }

  ignoreMutation(): boolean {
    return true
  }

  destroy(): void {
    this.dom.removeEventListener('click', this.handleClick)
    this.dom.removeEventListener('keydown', this.handleKeyDown)
    this.unsubscribe()
  }
}
