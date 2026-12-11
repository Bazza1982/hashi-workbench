import { useEffect, useId, useRef } from 'react';

import { formatCanvasText } from './canvasText.js';

export default function CanvasBlueboxImportDialog({
  dialogRef,
  onCancel,
  onConfirm,
  onModeChange,
  onTitleChange,
  preview,
  text,
}) {
  const titleId = useId();
  const titleInputRef = useRef(null);
  const busy = preview?.status === 'confirming';
  const mode = preview?.mode || preview?.default_mode || 'create';
  const allowed = new Set(preview?.allowed_modes || []);

  useEffect(() => {
    if (!preview) return undefined;
    (mode === 'create' ? titleInputRef.current : dialogRef?.current)?.focus?.();
    const element = dialogRef?.current;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onCancel?.();
      }
    };
    element?.addEventListener('keydown', onKeyDown);
    return () => element?.removeEventListener('keydown', onKeyDown);
  }, [busy, dialogRef, mode, onCancel, preview]);

  if (!preview) return null;
  const summary = preview.summary || {};
  const warningCount = Array.isArray(preview.warnings) ? preview.warnings.length : 0;

  return (
    <div className="canvas-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="canvas-dialog canvas-import-dialog canvas-bluebox-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header>
          <strong id={titleId}>{text.blueboxImportTitle}</strong>
          <button type="button" data-ui-variant="quiet" disabled={busy} onClick={onCancel}>
            {text.close}
          </button>
        </header>

        <div className="canvas-bluebox-import-identity">
          <span>{text.blueboxBadge} · v{summary.version}</span>
          <strong dir="auto">{summary.name}</strong>
          <code dir="ltr">{summary.reference}</code>
          {summary.purpose ? <p dir="auto">{summary.purpose}</p> : null}
        </div>
        <p className="canvas-import-summary" role="status">
          {formatCanvasText(text.blueboxImportSummary, {
            nodes: summary.node_count ?? 0,
            edges: summary.edge_count ?? 0,
          })}
        </p>

        <fieldset className="canvas-import-mode" disabled={busy}>
          <legend>{text.blueboxImportModeLabel}</legend>
          {allowed.has('insert') ? (
            <label>
              <input
                type="radio"
                name="bluebox-import-mode"
                value="insert"
                checked={mode === 'insert'}
                onChange={() => onModeChange?.('insert')}
              />
              <span>{text.blueboxImportInsert}</span>
            </label>
          ) : null}
          {allowed.has('create') ? (
            <label>
              <input
                type="radio"
                name="bluebox-import-mode"
                value="create"
                checked={mode === 'create'}
                onChange={() => onModeChange?.('create')}
              />
              <span>{text.blueboxImportCreate}</span>
            </label>
          ) : null}
        </fieldset>

        {mode === 'create' ? (
          <label>
            <span>{text.importTitleLabel}</span>
            <input
              ref={titleInputRef}
              type="text"
              maxLength={240}
              value={preview.title || ''}
              disabled={busy}
              onChange={(event) => onTitleChange?.(event.target.value)}
            />
          </label>
        ) : null}

        <p className="canvas-bluebox-import-boundary" role="status">
          {text.blueboxImportDetached}
        </p>
        {warningCount ? (
          <p className="canvas-import-warning" role="status">
            {formatCanvasText(text.importWarnings, { count: warningCount })}
          </p>
        ) : (
          <p className="canvas-import-ok" role="status">{text.importNoMissingRefs}</p>
        )}

        <footer>
          <button type="button" data-ui-variant="quiet" disabled={busy} onClick={onCancel}>
            {text.cancel}
          </button>
          <button
            type="button"
            data-ui-variant="primary"
            disabled={busy || (mode === 'create' && !String(preview.title || '').trim())}
            onClick={onConfirm}
          >
            {busy ? text.importConfirming : text.blueboxImportConfirm}
          </button>
        </footer>
      </section>
    </div>
  );
}
