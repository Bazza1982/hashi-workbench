import { useEffect, useId, useRef } from 'react';

export default function CanvasConfirmDialog({
  busy = false,
  confirmLabel,
  danger = false,
  description,
  dialogRef,
  onCancel,
  onConfirm,
  title,
  text,
}) {
  const titleId = useId();
  const confirmRef = useRef(null);
  const localRef = dialogRef;

  useEffect(() => {
    confirmRef.current?.focus?.();
    const dialog = localRef?.current;
    if (!dialog) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel?.();
      }
    };
    dialog.addEventListener('keydown', onKeyDown);
    return () => dialog.removeEventListener('keydown', onKeyDown);
  }, [localRef, onCancel]);

  if (!title) return null;

  return (
    <div className="canvas-dialog-backdrop" role="presentation">
      <section
        ref={localRef}
        className="canvas-dialog canvas-confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header>
          <strong id={titleId}>{title}</strong>
          <button type="button" data-ui-variant="quiet" onClick={onCancel} disabled={busy} aria-label={text.close}>
            <span aria-hidden="true">×</span>
          </button>
        </header>
        {description ? <p className="canvas-import-warning">{description}</p> : null}
        <footer>
          <button type="button" data-ui-variant="quiet" onClick={onCancel} disabled={busy}>
            {text.cancel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            data-ui-variant={danger ? 'danger' : 'primary'}
            onClick={onConfirm}
            disabled={busy}
          >
            {confirmLabel || text.confirm}
          </button>
        </footer>
      </section>
    </div>
  );
}
