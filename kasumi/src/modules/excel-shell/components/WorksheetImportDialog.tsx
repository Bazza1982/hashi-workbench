import React, { useEffect } from 'react'
import { templateBindingText } from '../../../platform/i18n/templateBindingText'

interface Props {
  names: string[]
  onSelect: (sheetName: string) => void
  onCancel: () => void
}

// Minimal application-level worksheet selector (Electron does not implement
// window.prompt). Reuses the inline overlay convention of the other Nexcel
// dialogs; choosing a row imports that worksheet, closing leaves data untouched.
export const WorksheetImportDialog = ({ names, onSelect, onCancel }: Props) => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  if (!names.length) return null
  const text = templateBindingText()
  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 5000,
        background: 'rgba(0,0,0,0.4)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
      onClick={onCancel}
    >
      <div
        style={{
          background: 'white', borderRadius: 8, padding: 20,
          width: 420, maxHeight: '80vh', overflowY: 'auto',
          boxShadow: '0 8px 32px rgba(0,0,0,0.2)',
        }}
        role="dialog"
        aria-modal="true"
        aria-label={text.selectWorksheet}
        onClick={event => event.stopPropagation()}
      >
        <h3 style={{ margin: '0 0 12px' }}>{text.selectWorksheet}</h3>
        <ul style={{ listStyle: 'none', margin: '0 0 16px', padding: 0 }}>
          {names.map(name => (
            <li key={name} style={{ marginBottom: 6 }}>
              <button
                type="button"
                style={{
                  width: '100%', textAlign: 'left', padding: '8px 10px',
                  border: '1px solid #d4d4d8', borderRadius: 6,
                  background: '#f8f8fa', cursor: 'pointer',
                }}
                onClick={() => onSelect(name)}
              >
                {name}
              </button>
            </li>
          ))}
        </ul>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            style={{
              padding: '6px 14px', borderRadius: 6,
              border: '1px solid #d4d4d8', background: '#fff', cursor: 'pointer',
            }}
            onClick={onCancel}
          >
            {text.cancel}
          </button>
        </div>
      </div>
    </div>
  )
}

export default WorksheetImportDialog
