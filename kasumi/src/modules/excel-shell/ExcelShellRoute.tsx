import React, { useState, useEffect, useCallback } from 'react'
import NexcelMenuBar from './components/NexcelMenuBar'
import Ribbon from './components/Ribbon'
import CommentPanel from './components/CommentPanel'
import ConditionalFormatDialog from './components/ConditionalFormatDialog'
import { WorksheetImportDialog } from './components/WorksheetImportDialog'
import { useRealtime } from './services/useRealtime'
import FormulaBar from './components/FormulaBar'
import SheetTabs from './components/SheetTabs'
import StatusBar from './components/StatusBar'
import VirtualGrid from './grid/VirtualGrid'
import ShortcutsHelp from './components/ShortcutsHelp'
import { ErrorBoundary } from './components/ErrorBoundary'
import { useCommentStore } from './stores/useCommentStore'
import { useCellFormatStore } from './stores/useCellFormatStore'
import { getFieldByVisibleCol, useExcelStore } from './stores/useExcelStore'
import { useCellChangeStore } from './stores/useCellChangeStore'
import { useConditionalFormatStore } from './stores/useConditionalFormatStore'
import { nexcelAIContext } from './services/AIContextSerializer'
import { useMcpEvents } from '../../platform/mcp/useMcpEvents'
import { HashiNexcelAdapter } from './adapters/hashi/HashiNexcelAdapter'
import { TemplateBindingInspector } from '../wordo-shell/components/TemplateBindingInspector'
import { useAccessStore } from './stores/useAccessStore'
import { getNexcelCellBindingProjection } from './services/TemplateBindingProjection'

export interface EmbedConfig {
  artefactId: string
  hostApi: string
  parentOrigin: string
}

interface ExcelShellRouteProps {
  autoFocusTarget?: 'grid' | 'formula-bar'
  onSurfaceActivity?: (target: 'grid' | 'formula-bar') => void
  embedConfig?: EmbedConfig
}

const ExcelShellRoute = ({
  autoFocusTarget = 'grid',
  onSurfaceActivity,
  embedConfig,
}: ExcelShellRouteProps) => {
  const [showHelp, setShowHelp] = useState(false)
  const [showCommentPanel, setShowCommentPanel] = useState(false)
  const [showConditionalFormat, setShowConditionalFormat] = useState(false)
  const [showBindingInspector, setShowBindingInspector] = useState(false)
  const [selectedBindingId, setSelectedBindingId] = useState<string | null>(null)
  const [selectedBindingTargetId, setSelectedBindingTargetId] = useState<string | null>(null)
  const [gridFocusSignal, setGridFocusSignal] = useState(0)
  const isEmbeddedNexcel =
    new URLSearchParams(window.location.search).get('mode') === 'embed' &&
    new URLSearchParams(window.location.search).get('type') === 'nexcel'

  const { reset: resetComments } = useCommentStore()
  const { setFormatRange, reset: resetFormats } = useCellFormatStore()
  const { reset: resetChanges } = useCellChangeStore()
  const { reset: resetConditionalFormats } = useConditionalFormatStore()
  const {
    sheet,
    hiddenFieldIds,
    selection,
    activeCell,
    undo,
    redo,
    deduplicateRows,
    pendingXlsxImport,
    confirmXlsxImport,
    cancelXlsxImport,
    loadSheet,
    loadTables,
    createTemplateBindingForSelection,
    insertTemplateBindingTargetForSelection,
    updateTemplateBinding,
    fillTemplateBindings,
    clearTemplateBindings,
    applyTemplateBindingDefaults,
    removeTemplateBindingTarget,
    templateBindingsAvailable,
  } = useExcelStore()
  const { canModifySchema, canEdit } = useAccessStore()

  const handlePrint = () => window.print()

  // Load persisted data on mount
  useEffect(() => {
    if (isEmbeddedNexcel) {
      // Sidecar stores in upstream Kasumi use global localStorage keys. Clear
      // them for each HASHI artefact so formatting or comments from another
      // workbook can never leak into this editor session.
      resetComments()
      resetFormats()
      resetChanges()
      resetConditionalFormats()
      return
    }

    // Default startup should behave like a brand-new workbook, not a rehydrated prior session.
    resetComments()
    resetFormats()
    resetChanges()
    resetConditionalFormats()
  }, [isEmbeddedNexcel, resetComments, resetFormats, resetChanges, resetConditionalFormats])

  useEffect(() => {
    if (!embedConfig || !selection || !sheet) return
    const adapter = new HashiNexcelAdapter(
      embedConfig.hostApi,
      embedConfig.artefactId,
      embedConfig.parentOrigin
    )
    const columnName = (index: number) => {
      let value = index + 1
      let output = ''
      while (value > 0) {
        value -= 1
        output = String.fromCharCode(65 + (value % 26)) + output
        value = Math.floor(value / 26)
      }
      return output
    }
    const startRow = Math.min(selection.startRow, selection.endRow)
    const endRow = Math.max(selection.startRow, selection.endRow)
    const startCol = Math.min(selection.startCol, selection.endCol)
    const endCol = Math.max(selection.startCol, selection.endCol)
    const activeRow = activeCell ? sheet.rows[activeCell.rowIndex] : undefined
    const activeField = activeCell
      ? getFieldByVisibleCol(sheet, hiddenFieldIds, activeCell.colIndex)
      : null
    const binding =
      activeRow && activeField
        ? getNexcelCellBindingProjection(sheet, activeRow, activeField)
        : null
    adapter.notifySelection({
      kind: 'range',
      sheet: sheet.tableName || 'Sheet1',
      range: `${columnName(startCol)}${startRow + 1}:${columnName(endCol)}${endRow + 1}`,
      ...(binding
        ? {
            template_binding: {
              binding_id: binding.bindingId,
              target_id: binding.targetId,
              status: binding.status,
              is_placeholder: binding.isPlaceholder,
            },
          }
        : {}),
    })
  }, [activeCell, embedConfig, hiddenFieldIds, selection, sheet])

  useEffect(() => {
    if (isEmbeddedNexcel) {
      // HASHI embed mode hydrates the source workbook's active worksheet;
      // loadTables also exposes hidden and very-hidden tabs for review.
      loadTables()
        .catch(() => {
          /* the store exposes the load error in its status surface */
        })
    }
  }, [isEmbeddedNexcel, loadSheet, loadTables])

  // ── Real-time MCP event sync ──────────────────────────────────────────────
  // When an AI agent mutates nexcelStore via MCP write tools, the server
  // broadcasts a WebSocket event. We reload the sheet from the API so the
  // grid reflects the change immediately.
  const activeTableId = sheet?.tableId
  useMcpEvents(
    useCallback(
      e => {
        switch (e.event) {
          case 'nexcel:cells_updated':
          case 'nexcel:rows_inserted':
          case 'nexcel:rows_deleted':
          case 'nexcel:sheet_sorted':
          case 'nexcel:format_updated':
          case 'nexcel:column_width_changed':
            // Reload current sheet from api-server (single source of truth)
            if (activeTableId) loadSheet(activeTableId)
            break
          case 'nexcel:sheet_reset':
            // Full reload including tables
            loadTables()
            break
          default:
            break
        }
      },
      [activeTableId, loadSheet, loadTables]
    ),
    !embedConfig
  )

  // Helper: convert current selection to cellRef strings
  const getSelectedCellRefs = (): string[] => {
    if (!sheet || !selection) return []
    const refs: string[] = []
    const minRow = Math.min(selection.startRow, selection.endRow)
    const maxRow = Math.max(selection.startRow, selection.endRow)
    const minCol = Math.min(selection.startCol, selection.endCol)
    const maxCol = Math.max(selection.startCol, selection.endCol)
    for (let r = minRow; r <= maxRow; r++) {
      for (let c = minCol; c <= maxCol; c++) {
        const row = sheet.rows[r]
        const field = getFieldByVisibleCol(sheet, hiddenFieldIds, c)
        if (row && field) refs.push(`${row.id}:${field.id}`)
      }
    }
    return refs
  }

  // Read localStorage settings for realtime
  const useMock = localStorage.getItem('kasumi_use_mock') !== 'false'
  const baseUrl = localStorage.getItem('kasumi_baserow_url') || 'http://localhost:8000'
  const token = localStorage.getItem('kasumi_baserow_token') || ''

  useRealtime({
    baseUrl,
    token,
    enabled: !useMock && !!token,
  })

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault()
        setShowHelp(h => !h)
      }
      if (e.key === 'Escape' && showHelp) {
        setShowHelp(false)
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undo()
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
        e.preventDefault()
        redo()
      }
      // Dev utility: Ctrl+Shift+D exports AI context to console
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'D') {
        e.preventDefault()
        if (process.env.NODE_ENV !== 'production') {
          console.warn('[NEXCEL:AIContext] exportForAI:', nexcelAIContext.exportForAI())
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [redo, showHelp, undo])

  return (
    <ErrorBoundary>
      <div
        data-testid="excel-shell"
        style={{
          display: 'flex',
          flexDirection: 'column',
          height: '100vh',
          backgroundColor: '#f3f2f1',
        }}
      >
        {/* Classic menu bar — functional dropdowns */}
        <div className="nexcel-no-print">
          <NexcelMenuBar
            onHelp={() => setShowHelp(true)}
            onToggleComments={() => setShowCommentPanel(p => !p)}
            onConditionalFormat={() => setShowConditionalFormat(true)}
            onPrint={handlePrint}
          />
        </div>
        <Ribbon
          onHelp={() => setShowHelp(true)}
          onToggleComments={() => setShowCommentPanel(p => !p)}
          showCommentPanel={showCommentPanel}
          onFormatSelection={fmt => setFormatRange(getSelectedCellRefs(), fmt)}
          onConditionalFormat={() => setShowConditionalFormat(true)}
          activeTab="Home"
          onPrint={handlePrint}
          onDeduplicate={deduplicateRows}
          onTemplateBindings={
            templateBindingsAvailable() ? () => setShowBindingInspector(value => !value) : undefined
          }
        />
        <div className="nexcel-no-print">
          <FormulaBar
            autoFocus={autoFocusTarget === 'formula-bar'}
            onSurfaceFocus={() => onSurfaceActivity?.('formula-bar')}
            onNavigateToGrid={() => {
              onSurfaceActivity?.('grid')
              setGridFocusSignal(signal => signal + 1)
            }}
          />
        </div>
        <div style={{ flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden' }}>
          <div style={{ flex: 1, position: 'relative', minWidth: 0, overflow: 'hidden' }}>
            <VirtualGrid
              autoFocus={autoFocusTarget === 'grid'}
              focusSignal={gridFocusSignal}
              onSurfaceFocus={() => onSurfaceActivity?.('grid')}
            />
          </div>
          {showBindingInspector && (
            <TemplateBindingInspector
              selectedBindingId={selectedBindingId}
              selectedTargetId={selectedBindingTargetId}
              onSelect={(bindingId, targetId) => {
                setSelectedBindingId(bindingId)
                setSelectedBindingTargetId(targetId ?? null)
              }}
              onCreate={async definition => {
                const inserted = await createTemplateBindingForSelection(definition)
                setSelectedBindingId(inserted.bindingId)
                setSelectedBindingTargetId(inserted.targetId)
              }}
              onUpdate={updateTemplateBinding}
              onFill={fillTemplateBindings}
              onClear={clearTemplateBindings}
              onApplyDefaults={applyTemplateBindingDefaults}
              onInsertTarget={async bindingId => {
                const inserted = await insertTemplateBindingTargetForSelection(bindingId)
                setSelectedBindingId(inserted.bindingId)
                setSelectedBindingTargetId(inserted.targetId)
              }}
              onRemoveTarget={removeTemplateBindingTarget}
              canModifyTemplate={canModifySchema}
              canFillBindings={canEdit}
              onClose={() => setShowBindingInspector(false)}
            />
          )}
        </div>
        <div className="nexcel-no-print">
          <SheetTabs />
        </div>
        <div className="nexcel-no-print">
          <StatusBar />
        </div>
        {showHelp && <ShortcutsHelp onClose={() => setShowHelp(false)} />}
        {pendingXlsxImport && (
          <WorksheetImportDialog
            names={pendingXlsxImport.names}
            onSelect={name => void confirmXlsxImport(name)}
            onCancel={cancelXlsxImport}
          />
        )}
        <CommentPanel isOpen={showCommentPanel} onClose={() => setShowCommentPanel(false)} />
        {(() => {
          const colIndex = activeCell?.colIndex ?? 0
          const field = getFieldByVisibleCol(sheet, hiddenFieldIds, colIndex)
          return (
            <ConditionalFormatDialog
              fieldId={field?.id ?? 0}
              fieldName={field?.name ?? 'Column'}
              isOpen={showConditionalFormat}
              onClose={() => setShowConditionalFormat(false)}
            />
          )
        })()}
      </div>
    </ErrorBoundary>
  )
}

export default ExcelShellRoute
