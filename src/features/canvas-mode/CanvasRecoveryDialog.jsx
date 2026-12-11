import { useEffect, useId, useRef } from 'react';

/**
 * Used for:
 * - protected export: show issued recovery key once (copy acknowledge)
 * - protected import: enter recovery key when device wrap cannot unlock
 */
export default function CanvasRecoveryDialog({
  dialogRef,
  mode = 'import', // 'import' | 'export'
  onCancel,
  onChange,
  onConfirm,
  recoveryKey = '',
  recoveryHint = '',
  text,
  busy = false,
}) {
  const titleId = useId();
  const inputRef = useRef(null);
  const isExport = mode === 'export';

  useEffect(() => {
    const dialog = dialogRef?.current;
    const focusTarget = inputRef.current || dialog;
    focusTarget?.focus?.();
    if (!dialog) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel?.();
      }
    };
    dialog.addEventListener('keydown', onKeyDown);
    return () => dialog.removeEventListener('keydown', onKeyDown);
  }, [dialogRef, onCancel]);

  return (
    <div className="canvas-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="canvas-dialog canvas-recovery-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header>
          <strong id={titleId}>
            {isExport ? text.protectedExportTitle : text.protectedImportTitle}
          </strong>
          <button type="button" data-ui-variant="quiet" onClick={onCancel} disabled={busy}>
            {text.close}
          </button>
        </header>

        {isExport ? (
          <>
            <p className="canvas-import-warning" role="status">{text.protectedExportWarning}</p>
            <label>
              <span>{text.recoveryKeyLabel}</span>
              <textarea
                ref={inputRef}
                className="nodrag nopan nowheel"
                readOnly
                rows={3}
                value={recoveryKey}
                aria-describedby="canvas-recovery-export-hint"
              />
            </label>
            <p id="canvas-recovery-export-hint" className="canvas-import-ok">
              {text.protectedExportHint}
            </p>
            <p className="canvas-protected-badge" role="status">{text.protectedBadge}</p>
          </>
        ) : (
          <>
            <p className="canvas-import-warning" role="status">{text.protectedImportPrompt}</p>
            {recoveryHint ? (
              <p className="canvas-import-ok" role="status">
                {text.recoveryHintLabel}: {recoveryHint}
              </p>
            ) : null}
            <label>
              <span>{text.recoveryKeyLabel}</span>
              <input
                ref={inputRef}
                className="nodrag nopan nowheel"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={recoveryKey}
                disabled={busy}
                onChange={(event) => onChange?.(event.target.value)}
              />
            </label>
          </>
        )}

        <footer>
          <button type="button" data-ui-variant="quiet" onClick={onCancel} disabled={busy}>
            {isExport ? text.close : text.cancel}
          </button>
          <button
            type="button"
            data-ui-variant="primary"
            disabled={busy || (!isExport && !String(recoveryKey || '').trim())}
            onClick={onConfirm}
          >
            {isExport ? text.protectedExportAck : (busy ? text.importConfirming : text.importConfirm)}
          </button>
        </footer>
      </section>
    </div>
  );
}
