import { create } from 'zustand'
import { createOrchestrator, LayoutOrchestrator } from '../editor/LayoutOrchestrator'
import { wordoSchema } from '../editor/schema'
import type { WordoCommandAuditEntry } from '../types/commands'
import {
  createDefaultPageStyle,
  createFingerprint,
  createProvenance,
  createSemanticId,
  type HeaderFooter,
  type HeaderFooterVariant,
  type KasumiDocument,
  type DocumentSection,
  type DocumentMetadata,
  type DocumentWarning,
  type Asset,
  type ImportSupportLevel,
  type LegacyPath,
  type NumberingDefinition,
  type PageStyle,
  type SemanticObjectProvenance,
  type StyleDef,
  type WatermarkConfig,
} from '../types/document'
import type { ImportResult } from '../services/DocxImporter'
import type { Comment } from './useCommentStore'
import type { ChangeRecord } from './useTrackChangeStore'
import { saveDocument, loadDocument, scheduleAutoSave } from '../services/DocumentPersistence'
import { buildPaginationSnapshot } from '../services/PaginationSnapshotBuilder'
import { analyzeDocumentFidelity } from '../services/DocumentFidelity'
import { useCommentStore } from './useCommentStore'
import { useTrackChangeStore } from './useTrackChangeStore'
import { createLogger } from '../editor/logger'
import { useTemplateBindingStore } from '../../../platform/template-bindings/store'
import {
  buildWordoBindingLocatorIndex,
  createTemplateBindingId,
} from '../../../platform/template-bindings/validator'
import type {
  TemplateBindingDefinitionV1,
  WordoBindingNodeId,
  WordoTemplateBindingTargetV1,
} from '../../../platform/template-bindings/types'
import { useWordoAccessStore } from './useWordoAccessStore'

const log = createLogger('WordoStore')

const DEFAULT_PAGE_STYLE: PageStyle = createDefaultPageStyle({ id: 'default' })

export interface WordoHostSnapshot {
  version: 1
  documentId: string
  title: string
  metadata?: DocumentMetadata
  styleRegistry?: StyleDef[]
  defaultPageStyle?: PageStyle
  sections: Array<{
    sectionId: string
    pmDocJson: object
    pageStyle?: PageStyle
    watermark?: WatermarkConfig
    header?: HeaderFooter
    footer?: HeaderFooter
    fingerprint?: string
    legacyPath?: LegacyPath
    supportLevel?: ImportSupportLevel
    provenance?: SemanticObjectProvenance
    warnings?: DocumentWarning[]
  }>
  styles?: StyleDef[]
  numbering?: NumberingDefinition[]
  assets?: Asset[]
  warnings?: DocumentWarning[]
  fingerprint?: string
  provenance?: SemanticObjectProvenance
  createdAt?: string
  updatedAt?: string
  comments: Comment[]
  trackChanges: ChangeRecord[]
  savedAt: string
}

export type CreateWordoTemplateBindingInput = Omit<
  TemplateBindingDefinitionV1,
  'binding_id' | 'value_state'
> &
  Partial<Pick<TemplateBindingDefinitionV1, 'binding_id' | 'value_state'>>

export interface InsertedWordoTemplateBinding {
  bindingId: string
  targetId: string
  nodeId: string
  endNodeId?: string
  sectionId: string
  kind: 'inline_node' | 'block_node' | 'range'
}

function bindingLocatorSnapshot(orchestrator: LayoutOrchestrator): object {
  return {
    sections: orchestrator.getSections().map(instance => ({
      sectionId: instance.sectionId,
      pmDocJson: instance.state.doc.toJSON(),
    })),
  }
}

function makeSection(id: string): DocumentSection {
  return {
    id,
    pageStyle: { ...DEFAULT_PAGE_STYLE, id: createSemanticId('page_style') },
    blocks: [],
    footnotes: [],
    blockIds: [],
    fingerprint: createFingerprint(`section:${id}`),
    provenance: createProvenance('system'),
    warnings: [],
  }
}

function makeNewDocument(): KasumiDocument {
  const now = new Date().toISOString()
  return {
    id: createSemanticId('doc'),
    title: 'Untitled Document',
    metadata: {
      title: 'Untitled Document',
      importSource: 'manual',
    },
    styleRegistry: [],
    defaultPageStyle: DEFAULT_PAGE_STYLE,
    sections: [makeSection(createSemanticId('sec'))],
    styles: [],
    numbering: [],
    assets: [],
    warnings: [],
    fingerprint: createFingerprint('untitled-document'),
    provenance: createProvenance('system'),
    createdAt: now,
    updatedAt: now,
  }
}

function attachPagination(
  document: KasumiDocument,
  orchestrator: LayoutOrchestrator
): KasumiDocument {
  const pagination = buildPaginationSnapshot(document, orchestrator)
  return {
    ...document,
    pagination,
    fidelity: analyzeDocumentFidelity(document, orchestrator, pagination),
  }
}

function patchSection(
  sections: DocumentSection[],
  sectionId: string,
  patch: Partial<DocumentSection>
): DocumentSection[] {
  return sections.map(s => (s.id === sectionId ? { ...s, ...patch } : s))
}

function makeHeaderFooter(value: HeaderFooter): HeaderFooter {
  const variantDocs = {
    default: value.variantDocs?.default ?? value.pmDocJson,
    first: value.variantDocs?.first,
    even: value.variantDocs?.even,
  }
  const variantPreviewText = {
    default: value.variantPreviewText?.default ?? value.previewText,
    first: value.variantPreviewText?.first,
    even: value.variantPreviewText?.even,
  }

  return {
    ...value,
    id: value.id ?? createSemanticId('hf'),
    default: value.default ?? [],
    variantDocs,
    variantPreviewText,
    pmDocJson: variantDocs.default,
    previewText: variantPreviewText.default,
    fingerprint:
      value.fingerprint ??
      createFingerprint(JSON.stringify(value.pmDocJson ?? value.previewText ?? 'header-footer')),
    provenance: value.provenance ?? createProvenance('user'),
  }
}

interface WordoState {
  document: KasumiDocument
  orchestrator: LayoutOrchestrator
  focusedSectionId: string | null
  commandAudit: WordoCommandAuditEntry[]

  setTitle: (title: string) => void
  addSection: (afterSectionId?: string | null) => string
  deleteSection: (sectionId: string) => void
  setFocusedSection: (sectionId: string | null) => void
  updateSectionPageStyle: (sectionId: string, pageStyle: PageStyle) => void
  updateSectionWatermark: (sectionId: string, watermark: WatermarkConfig) => void
  updateSectionHeaderFooter: (
    sectionId: string,
    zone: 'header' | 'footer',
    value: HeaderFooter | undefined,
    variant?: HeaderFooterVariant
  ) => void
  updateSectionHeaderFooterLink: (
    sectionId: string,
    zone: 'header' | 'footer',
    variant: HeaderFooterVariant,
    linked: boolean
  ) => void
  insertNexcelEmbed: (sourceObjectId: string, mode: 'linked' | 'snapshot', caption: string) => void
  insertTemplateBinding: (
    definition: CreateWordoTemplateBindingInput
  ) => InsertedWordoTemplateBinding
  insertTemplateBindingTarget: (bindingId: string) => InsertedWordoTemplateBinding
  removeTemplateBindingTarget: (targetId: string) => boolean
  refreshTemplateBindingLocators: () => void
  loadFromImport: (result: ImportResult) => void
  /** Save current document to localStorage immediately */
  saveNow: () => boolean
  /** Schedule a debounced auto-save (call after each PM transaction) */
  triggerAutoSave: () => void
  /** Load a document from localStorage by ID, replacing current state */
  loadDoc: (docId: string) => boolean
  /** Reset to a fresh blank document */
  resetDocument: () => void
  recordCommandAudit: (entry: WordoCommandAuditEntry) => void
  clearCommandAudit: () => void
  createHostSnapshot: () => WordoHostSnapshot
  loadHostSnapshot: (snapshot: Partial<WordoHostSnapshot>, fallbackTitle?: string) => boolean
}

export const useWordoStore = create<WordoState>((set, get) => {
  const orchestrator = createOrchestrator()
  const doc = makeNewDocument()
  doc.sections.forEach(s => orchestrator.createSection(s.id))
  const initialDocument = attachPagination(doc, orchestrator)

  orchestrator.subscribe(() => {
    const current = get().document
    const nextPagination = buildPaginationSnapshot(current, orchestrator)
    set({
      document: {
        ...current,
        pagination: nextPagination,
        fidelity: analyzeDocumentFidelity(current, orchestrator, nextPagination),
        updatedAt: new Date().toISOString(),
      },
    })
    const bindingState = useTemplateBindingStore.getState()
    if (bindingState.expectedSurface === 'wordo') {
      bindingState.setLocatorIndex(
        buildWordoBindingLocatorIndex(bindingLocatorSnapshot(orchestrator))
      )
    }
  })

  return {
    document: initialDocument,
    orchestrator,
    focusedSectionId: null,
    commandAudit: [],

    setTitle: title =>
      set(s => ({ document: attachPagination({ ...s.document, title }, s.orchestrator) })),

    addSection: afterSectionId => {
      const newSection = makeSection(createSemanticId('sec'))
      get().orchestrator.createSection(newSection.id)
      set(s => ({
        document: attachPagination(
          {
            ...s.document,
            sections: (() => {
              if (afterSectionId === undefined) return [...s.document.sections, newSection]
              if (afterSectionId === null) return [newSection, ...s.document.sections]
              const index = s.document.sections.findIndex(section => section.id === afterSectionId)
              if (index === -1) return [...s.document.sections, newSection]
              return [
                ...s.document.sections.slice(0, index + 1),
                newSection,
                ...s.document.sections.slice(index + 1),
              ]
            })(),
          },
          s.orchestrator
        ),
      }))
      return newSection.id
    },

    deleteSection: sectionId => {
      get().orchestrator.removeSection(sectionId)
      set(s => ({
        document: attachPagination(
          { ...s.document, sections: s.document.sections.filter(sec => sec.id !== sectionId) },
          s.orchestrator
        ),
      }))
    },

    setFocusedSection: sectionId => {
      get().orchestrator.setFocusedSection(sectionId)
      set({ focusedSectionId: sectionId })
    },

    updateSectionPageStyle: (sectionId, pageStyle) =>
      set(s => ({
        document: attachPagination(
          { ...s.document, sections: patchSection(s.document.sections, sectionId, { pageStyle }) },
          s.orchestrator
        ),
      })),

    updateSectionWatermark: (sectionId, watermark) =>
      set(s => ({
        document: attachPagination(
          { ...s.document, sections: patchSection(s.document.sections, sectionId, { watermark }) },
          s.orchestrator
        ),
      })),

    updateSectionHeaderFooter: (sectionId, zone, value, variant = 'default') =>
      set(s => ({
        document: attachPagination(
          {
            ...s.document,
            sections: patchSection(s.document.sections, sectionId, {
              [zone]: value
                ? makeHeaderFooter({
                    ...value,
                    variantDocs: {
                      ...value.variantDocs,
                      [variant]: value.pmDocJson ?? value.variantDocs?.[variant],
                    },
                    variantPreviewText: {
                      ...value.variantPreviewText,
                      [variant]: value.previewText ?? value.variantPreviewText?.[variant],
                    },
                    pmDocJson:
                      variant === 'default'
                        ? (value.pmDocJson ?? value.variantDocs?.default)
                        : value.variantDocs?.default,
                    previewText:
                      variant === 'default'
                        ? (value.previewText ?? value.variantPreviewText?.default)
                        : value.variantPreviewText?.default,
                  })
                : undefined,
            } as Partial<DocumentSection>),
          },
          s.orchestrator
        ),
      })),

    updateSectionHeaderFooterLink: (sectionId, zone, variant, linked) =>
      set(s => ({
        document: attachPagination(
          {
            ...s.document,
            sections: s.document.sections.map(section => {
              if (section.id !== sectionId) return section
              const current = makeHeaderFooter(
                section[zone] ?? { id: createSemanticId(`hf_${zone}`), default: [] }
              )
              return {
                ...section,
                [zone]: makeHeaderFooter({
                  ...current,
                  linkToPrevious: {
                    ...current.linkToPrevious,
                    [variant]: linked,
                  },
                }),
              }
            }),
          },
          s.orchestrator
        ),
      })),

    insertNexcelEmbed: (sourceObjectId, mode, caption) => {
      const { focusedSectionId, orchestrator, document: d } = get()
      const sectionId = focusedSectionId ?? d.sections[0]?.id
      if (!sectionId) return
      const instance = orchestrator.getSection(sectionId)
      if (!instance) return
      const embedNode = wordoSchema.nodes.nexcel_embed.create({
        sourceObjectId,
        mode,
        caption,
        snapshotData: null,
        snapshotAt: null,
      })
      orchestrator.applyTransaction(sectionId, instance.state.tr.replaceSelectionWith(embedNode))
      setTimeout(() => {
        const el = document.querySelector(
          `[data-section-id="${sectionId}"] .ProseMirror`
        ) as HTMLElement | null
        el?.focus()
      }, 50)
    },

    insertTemplateBinding: definition => {
      const access = useWordoAccessStore.getState()
      if (!access.canModifyTemplate) {
        throw new Error('canModifyTemplate is required to create a template binding.')
      }
      const { focusedSectionId, orchestrator: orch, document: current } = get()
      const sectionId = focusedSectionId ?? current.sections[0]?.id
      const instance = sectionId ? orch.getSection(sectionId) : undefined
      const selectedFallback =
        instance &&
        !instance.state.selection.empty &&
        instance.state.selection.$from.parent === instance.state.selection.$to.parent &&
        instance.state.selection.$from.parent.isTextblock &&
        definition.fallback_value === undefined &&
        definition.value_type === 'text'
          ? instance.state.doc.textBetween(
              instance.state.selection.from,
              instance.state.selection.to,
              '\n'
            )
          : ''
      const bindingStore = useTemplateBindingStore.getState()
      const created = bindingStore.createDefinition({
        ...definition,
        ...(selectedFallback ? { fallback_value: selectedFallback } : {}),
      })
      try {
        return get().insertTemplateBindingTarget(created.binding_id)
      } catch (error) {
        useTemplateBindingStore
          .getState()
          .removeDefinition(created.binding_id, { removeTargets: true })
        throw error
      }
    },

    insertTemplateBindingTarget: bindingId => {
      const access = useWordoAccessStore.getState()
      if (!access.canModifyTemplate) {
        throw new Error('canModifyTemplate is required to insert a template binding target.')
      }
      const { focusedSectionId, orchestrator: orch, document: current } = get()
      const sectionId = focusedSectionId ?? current.sections[0]?.id
      if (!sectionId) throw new Error('No Wordo section is available.')
      const instance = orch.getSection(sectionId)
      if (!instance) throw new Error(`Wordo section not found: ${sectionId}`)
      const bindingStore = useTemplateBindingStore.getState()
      const definition = bindingStore.registry?.bindings.find(
        binding => binding.binding_id === bindingId
      )
      if (!definition) throw new Error(`Template binding not found: ${bindingId}`)
      const targetId = createTemplateBindingId('tgt') as WordoTemplateBindingTargetV1['target_id']
      const block = definition.cardinality === 'table' || definition.cardinality === 'repeating'
      const selection = instance.state.selection
      const range = !block && !selection.empty
      if (
        range &&
        (selection.$from.parent !== selection.$to.parent || !selection.$from.parent.isTextblock)
      ) {
        throw new Error('Wordo range bindings must stay within one text block.')
      }
      const nodeId = createTemplateBindingId('wbn') as WordoBindingNodeId
      const endNodeId = range ? (createTemplateBindingId('wbn') as WordoBindingNodeId) : undefined
      const kind = block ? 'block_node' : range ? 'range' : 'inline_node'
      try {
        if (range && endNodeId) {
          const blockId = String(selection.$from.parent.attrs.id || '')
          if (!blockId) throw new Error('The selected Wordo text block has no stable identity.')
          bindingStore.insertTarget({
            target_id: targetId,
            binding_id: definition.binding_id,
            surface: 'wordo',
            locator: {
              kind: 'range',
              section_id: sectionId,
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
          const transaction = instance.state.tr
            .insert(selection.to, endAnchor)
            .insert(selection.from, startAnchor)
            .setMeta('addToHistory', true)
          orch.applyTransaction(sectionId, transaction)
        } else {
          const nodeKind: 'inline_node' | 'block_node' = block ? 'block_node' : 'inline_node'
          bindingStore.insertTarget({
            target_id: targetId,
            binding_id: definition.binding_id,
            surface: 'wordo',
            locator: { kind: nodeKind, section_id: sectionId, node_id: nodeId },
          })
          const nodeType = block
            ? instance.state.schema.nodes.template_binding_block
            : instance.state.schema.nodes.template_binding_inline
          const node = nodeType.create({ id: nodeId, bindingId, targetId })
          const transaction = block
            ? instance.state.tr.insert(
                selection.$to.depth > 0 ? selection.$to.after(1) : instance.state.doc.content.size,
                node
              )
            : instance.state.tr.replaceSelectionWith(node)
          transaction.setMeta('addToHistory', true)
          orch.applyTransaction(sectionId, transaction)
        }
        useTemplateBindingStore
          .getState()
          .setLocatorIndex(buildWordoBindingLocatorIndex(bindingLocatorSnapshot(orch)))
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
      setTimeout(() => {
        const element = document.querySelector(
          `[data-binding-target-id="${targetId}"]`
        ) as HTMLElement | null
        element?.focus()
      }, 0)
      return {
        bindingId,
        targetId,
        nodeId,
        ...(endNodeId ? { endNodeId } : {}),
        sectionId,
        kind,
      }
    },

    removeTemplateBindingTarget: targetId => {
      const access = useWordoAccessStore.getState()
      if (!access.canModifyTemplate) return false
      const { orchestrator: orch } = get()
      let removed = false
      const bindingStore = useTemplateBindingStore.getState()
      if (bindingStore.registry?.targets.some(target => target.target_id === targetId)) {
        bindingStore.removeTarget(targetId)
        removed = true
      }
      for (const instance of orch.getSections()) {
        const positions: Array<{ pos: number; size: number }> = []
        instance.state.doc.descendants((node, pos) => {
          if (
            (node.type.name === 'template_binding_inline' ||
              node.type.name === 'template_binding_block' ||
              node.type.name === 'template_binding_anchor') &&
            node.attrs.targetId === targetId
          ) {
            positions.push({ pos, size: node.nodeSize })
          }
          return true
        })
        if (positions.length === 0) continue
        const transaction = instance.state.tr.setMeta('templateBindingExplicitRemove', true)
        positions
          .sort((left, right) => right.pos - left.pos)
          .forEach(({ pos, size }) => {
            transaction.delete(pos, pos + size)
          })
        orch.applyTransaction(instance.sectionId, transaction)
        removed = true
      }
      bindingStore.setLocatorIndex(buildWordoBindingLocatorIndex(bindingLocatorSnapshot(orch)))
      return removed
    },

    refreshTemplateBindingLocators: () => {
      const { orchestrator: orch } = get()
      useTemplateBindingStore
        .getState()
        .setLocatorIndex(buildWordoBindingLocatorIndex(bindingLocatorSnapshot(orch)))
    },

    saveNow: () => {
      const { orchestrator, document: doc } = get()
      const { getAllComments } = useCommentStore.getState()
      const { getAllChanges } = useTrackChangeStore.getState()
      return saveDocument({
        orchestrator,
        document: doc,
        comments: getAllComments(),
        trackChanges: getAllChanges(),
        templateBindings: useTemplateBindingStore.getState().exportRegistry(),
      })
    },

    triggerAutoSave: () => {
      scheduleAutoSave(() => get().saveNow())
    },

    loadDoc: docId => {
      const result = loadDocument(docId)
      if (!result) {
        log.warn('load-doc-not-found', { docId })
        return false
      }
      const { orchestrator: orch } = get()
      orch.getSections().forEach(inst => orch.removeSection(inst.sectionId))

      const now = new Date().toISOString()
      const newSections: DocumentSection[] = result.sections.map(s => {
        orch.createSection(s.sectionId, s.state.doc)
        return {
          id: s.sectionId,
          pageStyle: s.pageStyle,
          watermark: s.watermark,
          header: s.header,
          footer: s.footer,
          blocks: [],
          footnotes: [],
          blockIds: [],
          fingerprint: createFingerprint(`loaded:${s.sectionId}`),
          provenance: createProvenance('system'),
          warnings: [],
        }
      })

      // Restore sidecar stores
      result.comments.forEach(c => {
        // Re-populate comment store directly (bypass addComment to avoid duplicate IDs)
        useCommentStore.setState(state => {
          const next = new Map(state.comments)
          next.set(c.id, c)
          return { comments: next }
        })
      })

      set({
        document: attachPagination(
          {
            id: result.documentId,
            title: result.title,
            metadata: {
              title: result.title,
            },
            styleRegistry: [],
            defaultPageStyle: DEFAULT_PAGE_STYLE,
            sections: newSections,
            styles: [],
            numbering: [],
            assets: [],
            warnings: [],
            fingerprint: createFingerprint(`loaded-doc:${result.documentId}`),
            provenance: createProvenance('system'),
            createdAt: now,
            updatedAt: now,
          },
          orch
        ),
        focusedSectionId: null,
        commandAudit: [],
      })
      useTemplateBindingStore.getState().load(result.templateBindings, { expectedSurface: 'wordo' })
      useTemplateBindingStore
        .getState()
        .setLocatorIndex(buildWordoBindingLocatorIndex(bindingLocatorSnapshot(orch)))
      log.info('doc-loaded-into-store', { docId, sections: newSections.length })
      return true
    },

    resetDocument: () => {
      const { orchestrator: orch } = get()
      orch.getSections().forEach(inst => orch.removeSection(inst.sectionId))
      const fresh = makeNewDocument()
      fresh.sections.forEach(s => orch.createSection(s.id))
      set({ document: attachPagination(fresh, orch), focusedSectionId: null, commandAudit: [] })
      useTemplateBindingStore.getState().reset()
      log.info('doc-reset', {})
    },

    recordCommandAudit: entry =>
      set(state => ({
        commandAudit: [entry, ...state.commandAudit].slice(0, 100),
      })),

    clearCommandAudit: () => set({ commandAudit: [] }),

    createHostSnapshot: () => {
      const { orchestrator: orch, document: current } = get()
      const savedAt = new Date().toISOString()
      return {
        version: 1,
        documentId: current.id,
        title: current.title,
        metadata: current.metadata,
        styleRegistry: current.styleRegistry,
        defaultPageStyle: current.defaultPageStyle,
        sections: orch.getSections().map(instance => {
          const section = current.sections.find(candidate => candidate.id === instance.sectionId)
          return {
            sectionId: instance.sectionId,
            pmDocJson: instance.state.doc.toJSON(),
            pageStyle: section?.pageStyle ?? current.defaultPageStyle,
            watermark: section?.watermark,
            header: section?.header,
            footer: section?.footer,
            fingerprint: section?.fingerprint,
            legacyPath: section?.legacyPath,
            supportLevel: section?.supportLevel,
            provenance: section?.provenance,
            warnings: section?.warnings,
          }
        }),
        styles: current.styles,
        numbering: current.numbering,
        assets: current.assets,
        warnings: current.warnings,
        fingerprint: current.fingerprint,
        provenance: current.provenance,
        createdAt: current.createdAt,
        updatedAt: savedAt,
        comments: useCommentStore.getState().getAllComments(),
        trackChanges: useTrackChangeStore.getState().getAllChanges(),
        savedAt,
      }
    },

    loadHostSnapshot: (snapshot, fallbackTitle = 'Untitled document') => {
      const { orchestrator: orch } = get()
      orch.getSections().forEach(instance => orch.removeSection(instance.sectionId))
      const rawSections = Array.isArray(snapshot?.sections) ? snapshot.sections : []
      const defaultPageStyle = snapshot?.defaultPageStyle || DEFAULT_PAGE_STYLE
      const sourceSections = rawSections.length
        ? rawSections
        : [
            {
              sectionId: createSemanticId('sec'),
              pmDocJson: { type: 'doc', content: [{ type: 'paragraph' }] },
              pageStyle: DEFAULT_PAGE_STYLE,
            },
          ]
      const sections: DocumentSection[] = []
      try {
        sourceSections.forEach(source => {
          const sectionId = String(source?.sectionId || createSemanticId('sec'))
          let pmDocument
          try {
            pmDocument = wordoSchema.nodeFromJSON(
              source?.pmDocJson || {
                type: 'doc',
                content: [{ type: 'paragraph' }],
              }
            )
          } catch {
            pmDocument = wordoSchema.nodes.doc.create(null, [wordoSchema.nodes.paragraph.create()])
          }
          orch.createSection(sectionId, pmDocument)
          sections.push({
            ...makeSection(sectionId),
            pageStyle: source?.pageStyle || {
              ...defaultPageStyle,
              id: createSemanticId('page_style'),
            },
            watermark: source?.watermark,
            header: source?.header,
            footer: source?.footer,
            fingerprint: source?.fingerprint || createFingerprint(`section:${sectionId}`),
            legacyPath: source?.legacyPath,
            supportLevel: source?.supportLevel,
            provenance: source?.provenance || createProvenance('system'),
            warnings: Array.isArray(source?.warnings) ? source.warnings : [],
          })
        })
      } catch (error) {
        log.error('host-snapshot-load-failed', { error: String(error) })
        const fresh = makeNewDocument()
        fresh.sections.forEach(section => orch.createSection(section.id))
        set({ document: attachPagination(fresh, orch), focusedSectionId: null, commandAudit: [] })
        return false
      }

      const comments = Array.isArray(snapshot?.comments) ? snapshot.comments : []
      const changes = Array.isArray(snapshot?.trackChanges) ? snapshot.trackChanges : []
      useCommentStore.setState({
        comments: new Map(comments.map(comment => [comment.id, comment])),
      })
      useTrackChangeStore.setState({
        changes: new Map(changes.map(change => [change.changeId, change])),
      })
      const now = new Date().toISOString()
      const title = String(snapshot?.title || fallbackTitle)
      const documentId = String(snapshot?.documentId || createSemanticId('doc'))
      const metadata =
        snapshot?.metadata && typeof snapshot.metadata === 'object'
          ? { ...snapshot.metadata, title }
          : { title, importSource: 'manual' as const }
      set({
        document: attachPagination(
          {
            id: documentId,
            title,
            metadata,
            styleRegistry: Array.isArray(snapshot?.styleRegistry) ? snapshot.styleRegistry : [],
            defaultPageStyle,
            sections,
            styles: Array.isArray(snapshot?.styles) ? snapshot.styles : [],
            numbering: Array.isArray(snapshot?.numbering) ? snapshot.numbering : [],
            assets: Array.isArray(snapshot?.assets) ? snapshot.assets : [],
            warnings: Array.isArray(snapshot?.warnings) ? snapshot.warnings : [],
            fingerprint: snapshot?.fingerprint || createFingerprint(`host:${documentId}`),
            provenance: snapshot?.provenance || createProvenance('system'),
            createdAt: String(snapshot?.createdAt || now),
            updatedAt: String(snapshot?.updatedAt || snapshot?.savedAt || now),
          },
          orch
        ),
        focusedSectionId: null,
        commandAudit: [],
      })
      return true
    },

    // Load imported .docx result — replaces current document
    loadFromImport: (result: ImportResult) => {
      const { orchestrator: orch } = get()

      // Tear down all existing section instances
      orch.getSections().forEach(inst => orch.removeSection(inst.sectionId))

      const now = new Date().toISOString()
      const newSections: DocumentSection[] = result.sections.map((imp, i) => {
        const id = createSemanticId('sec_import')
        orch.createSection(id, imp.pmDoc)

        return {
          id,
          pageStyle: { ...DEFAULT_PAGE_STYLE, id: createSemanticId('page_style') },
          header: undefined,
          footer: undefined,
          blocks: [],
          footnotes: [],
          blockIds: [],
          fingerprint: imp.fingerprint,
          legacyPath: imp.legacyPath,
          supportLevel: imp.supportLevel,
          provenance: createProvenance('import', {
            importFingerprint: imp.fingerprint,
            importLegacyPath: imp.legacyPath,
          }),
          warnings: imp.diagnostics ?? [],
        }
      })

      set({
        document: attachPagination(
          {
            id: createSemanticId('doc'),
            title: result.title,
            metadata: {
              title: result.title,
              importSource: 'docx',
              importedAt: now,
            },
            styleRegistry: [],
            defaultPageStyle: DEFAULT_PAGE_STYLE,
            sections: newSections,
            styles: [],
            numbering: [],
            assets: result.assets ?? [],
            warnings: result.diagnostics ?? [],
            fingerprint: createFingerprint(`${result.title}:${result.sections.length}:${now}`),
            provenance: createProvenance('import'),
            createdAt: now,
            updatedAt: now,
          },
          orch
        ),
        focusedSectionId: null,
        commandAudit: [],
      })
      useTemplateBindingStore.getState().reset()
    },
  }
})
