import { useEffect, useId, useRef } from 'react';

import { formatCanvasText } from './canvasText.js';

export default function CanvasImportDialog({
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
  const localDialogRef = dialogRef;

  useEffect(() => {
    if (!preview) return undefined;
    const dialog = localDialogRef?.current;
    const focusTarget = titleInputRef.current || dialog;
    focusTarget?.focus?.();

    if (!dialog) return undefined;
    const selector = [
      'button:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      'input:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    const focusable = () => [...dialog.querySelectorAll(selector)];
    const trapFocus = (event) => {
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items.at(-1);
      if (event.shiftKey && globalThis.document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && globalThis.document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel?.();
        return;
      }
      trapFocus(event);
    };
    dialog.addEventListener('keydown', onKeyDown);
    return () => dialog.removeEventListener('keydown', onKeyDown);
  }, [localDialogRef, onCancel, preview]);

  if (!preview) return null;

  const summary = preview.summary || {};
  const titleConflicts = Array.isArray(preview.title_conflicts) ? preview.title_conflicts : [];
  const warningCount = Array.isArray(preview.warnings) ? preview.warnings.length : 0;
  const busy = preview.status === 'confirming';
  const mode = preview.mode || 'create';

  return (
    <div className="canvas-dialog-backdrop" role="presentation">
      <section
        ref={localDialogRef}
        className="canvas-dialog canvas-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header>
          <strong id={titleId}>{text.importDialogTitle}</strong>
          <button type="button" data-ui-variant="quiet" onClick={onCancel} disabled={busy}>
            {text.close}
          </button>
        </header>

        <p className="canvas-import-summary" role="status">
          {formatCanvasText(text.importDialogSummary, {
            nodes: summary.node_count ?? 0,
            edges: summary.edge_count ?? 0,
          })}
        </p>

        <label>
          <span>{text.importTitleLabel}</span>
          <input
            ref={titleInputRef}
            className="nodrag nopan nowheel"
            type="text"
            maxLength={240}
            value={preview.title || ''}
            disabled={busy}
            onChange={(event) => onTitleChange?.(event.target.value)}
            aria-describedby={titleConflicts.length ? 'canvas-import-title-conflict' : undefined}
          />
        </label>
        {titleConflicts.length ? (
          <p id="canvas-import-title-conflict" className="canvas-import-warning" role="status">
            {formatCanvasText(text.importTitleConflict, {
              count: titleConflicts.length,
              title: preview.title || summary.title || '',
            })}
          </p>
        ) : null}

        <fieldset className="canvas-import-mode" disabled={busy}>
          <legend>{text.importModeLabel}</legend>
          <label>
            <input
              type="radio"
              name="canvas-import-mode"
              value="create"
              checked={mode === 'create'}
              onChange={() => onModeChange?.('create')}
            />
            <span>{text.importModeCreate}</span>
          </label>
          <label>
            <input
              type="radio"
              name="canvas-import-mode"
              value="replace"
              checked={mode === 'replace'}
              onChange={() => onModeChange?.('replace')}
            />
            <span>{text.importModeReplace}</span>
          </label>
        </fieldset>
        {mode === 'replace' ? (
          <p className="canvas-import-warning" role="status">{text.importReplaceWarning}</p>
        ) : null}

        {warningCount > 0 ? (
          <p className="canvas-import-warning" role="status">
            {formatCanvasText(text.importWarnings, { count: warningCount })}
          </p>
        ) : (
          <p className="canvas-import-ok" role="status">{text.importNoMissingRefs}</p>
        )}

        <footer>
          <button type="button" data-ui-variant="quiet" onClick={onCancel} disabled={busy}>
            {text.cancel}
          </button>
          <button
            type="button"
            data-ui-variant="primary"
            disabled={busy || !String(preview.title || '').trim()}
            onClick={onConfirm}
          >
            {busy ? text.importConfirming : text.importConfirm}
          </button>
        </footer>
      </section>
    </div>
  );
}
