import React from 'react'
import { AlertTriangle, Plus } from 'lucide-react'
import { useExcelStore } from '../stores/useExcelStore'
import {
  interpolateNexcelText,
  nexcelWorkbookText,
} from '../../../platform/i18n/nexcelWorkbookText'

const SheetTabs = () => {
  const { tables, activeTableId, loadSheet } = useExcelStore()
  const messages = nexcelWorkbookText()

  return (
    <div style={{
      height: '36px',
      backgroundColor: '#f3f2f1',
      borderTop: '1px solid #e1dfdd',
      display: 'flex',
      alignItems: 'flex-end',
      paddingLeft: '32px',
      fontSize: '13px',
      gap: '2px',
      overflowX: 'auto',
    }}>
      {tables.map(table => (
        <button
          type="button"
          key={table.id}
          onClick={() => loadSheet(table.id)}
          aria-current={table.id === activeTableId ? 'page' : undefined}
          aria-label={
            table.visibility === 'very_hidden'
              ? interpolateNexcelText(messages.veryHiddenSheetAria, { name: table.name })
              : table.visibility === 'hidden'
                ? interpolateNexcelText(messages.hiddenSheetAria, { name: table.name })
                : table.name
          }
          style={{
            backgroundColor: table.id === activeTableId ? 'white' : 'transparent',
            padding: '6px 20px',
            border: '1px solid #e1dfdd',
            borderBottom: table.id === activeTableId ? 'none' : '1px solid #e1dfdd',
            color: table.id === activeTableId ? '#217346' : '#666',
            fontWeight: table.id === activeTableId ? 600 : 400,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            userSelect: 'none',
            fontFamily: 'inherit',
            fontSize: '13px',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <span>{table.name}</span>
          {table.visibility === 'hidden' || table.visibility === 'very_hidden' ? (
            <span
              data-testid={`worksheet-visibility-${table.id}`}
              style={{
                borderRadius: 999,
                padding: '1px 6px',
                backgroundColor: table.visibility === 'very_hidden' ? '#fde7e9' : '#fff4ce',
                color: table.visibility === 'very_hidden' ? '#a4262c' : '#8a5700',
                fontSize: 10,
                fontWeight: 700,
              }}
            >
              {table.visibility === 'very_hidden'
                ? messages.veryHiddenSheet
                : messages.hiddenSheet}
            </span>
          ) : null}
          {(table.diagnostic_ids?.length ?? 0) > 0 ? (
            <AlertTriangle
              data-testid={`worksheet-diagnostics-${table.id}`}
              aria-label={interpolateNexcelText(messages.diagnosticCount, {
                count: String(table.diagnostic_ids?.length ?? 0),
              })}
              size={12}
              color="#a15c00"
            />
          ) : null}
        </button>
      ))}
      <div style={{ padding: '8px', cursor: 'pointer', color: '#666', display: 'flex', alignItems: 'center' }}>
        <Plus size={16} />
      </div>
    </div>
  )
}

export default SheetTabs
