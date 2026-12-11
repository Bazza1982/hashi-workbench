import React, { useEffect, useRef, useState } from 'react'
import { createLogger } from '../editor/logger'
import './docx-preview.css'

const log = createLogger('DocxPreviewSurface')

export const DOCX_PREVIEW_SECTION_ID = 'docx-preview-surface'

export type DocxPreviewRenderState = 'rendering' | 'ready' | 'error'

interface DocxPreviewSurfaceProps {
  file: Blob
  title?: string
  onSurfaceFocus?: (sectionId: string) => void
  onRenderStateChange?: (state: DocxPreviewRenderState) => void
  renderingLabel?: string
  failedLabel?: string
  unknownErrorLabel?: string
}

export const DocxPreviewSurface: React.FC<DocxPreviewSurfaceProps> = ({
  file,
  title = 'Word document',
  onSurfaceFocus,
  onRenderStateChange,
  renderingLabel,
  failedLabel = 'DOCX preview failed.',
  unknownErrorLabel = 'Unknown error',
}) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const [renderState, setRenderState] = useState<DocxPreviewRenderState>('rendering')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    async function renderPreview(): Promise<void> {
      const container = containerRef.current
      if (!container) return

      setRenderState('rendering')
      onRenderStateChange?.('rendering')
      setErrorMessage(null)
      container.innerHTML = ''

      try {
        const { renderAsync } = await import('docx-preview')

        await renderAsync(file, container, undefined, {
          className: 'wordo-docx-preview',
          inWrapper: false,
          hideWrapperOnPrint: true,
          breakPages: true,
          ignoreLastRenderedPageBreak: false,
          experimental: true,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          renderChanges: true,
          renderAltChunks: false,
          debug: process.env.NODE_ENV === 'development',
        })

        if (cancelled) return
        container.querySelectorAll('iframe, object, embed, script, form').forEach(element => {
          element.remove()
        })
        container.querySelectorAll<HTMLAnchorElement>('a[href]').forEach(anchor => {
          const href = anchor.getAttribute('href') || ''
          if (!href.startsWith('#')) {
            anchor.removeAttribute('href')
            anchor.setAttribute('aria-disabled', 'true')
          }
        })
        setRenderState('ready')
        onRenderStateChange?.('ready')
        log.info('docx-preview-rendered', { title, size: file.size })
      } catch (error) {
        if (cancelled) return
        const message = error instanceof Error ? error.message : unknownErrorLabel
        setRenderState('error')
        onRenderStateChange?.('error')
        setErrorMessage(message)
        container.innerHTML = ''
        log.error('docx-preview-render-failed', { title, message })
      }
    }

    renderPreview()

    return () => {
      cancelled = true
      if (containerRef.current) {
        containerRef.current.innerHTML = ''
      }
    }
  }, [file, onRenderStateChange, title, unknownErrorLabel])

  return (
    <div
      className="wordo-docx-preview-shell"
      data-testid="wordo-docx-preview-shell"
      data-section-id={DOCX_PREVIEW_SECTION_ID}
      onMouseDown={() => onSurfaceFocus?.(DOCX_PREVIEW_SECTION_ID)}
    >
      {renderState === 'rendering' && (
        <div className="wordo-docx-preview-status">
          {renderingLabel ?? `Rendering Word document: ${title}`}
        </div>
      )}

      {renderState === 'error' && (
        <div className="wordo-docx-preview-error">
          <strong>{failedLabel}</strong>
          <div>{errorMessage ?? unknownErrorLabel}</div>
        </div>
      )}

      <div
        ref={containerRef}
        className="wordo-docx-preview-host"
        data-testid="wordo-docx-preview-host"
      />
    </div>
  )
}
